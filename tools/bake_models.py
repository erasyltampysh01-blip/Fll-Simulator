"""
Bakes the season's mission models (BrickLink Studio .io files) into merged
meshes the field loads directly (public/models/<name>.bin + models.json).

    python -I tools/bake_models.py <folder with .io> <complete.zip> [extra.zip ...]

A Studio .io is a zip: model.ldr is the model (LDraw colours), model2.ldr also
packs the geometry of every part, used for parts the LDraw zips lack. Every model is flattened
into one mesh per colour (positions in LDU, LDraw axes, quantised to int16).

.bin layout (little endian):
    uint32 headerBytes, header JSON (utf-8, padded to 4 bytes), then per piece
    (header.pieces, "base" first): per colour group int16 positions (xyz, units
    of header.q LDU, from header.origin), padded to 4 bytes, then uint32
    indices; then the piece's physics: its convex hulls, vertices as int16 xyz
    like the positions (piece.hulls = vertex count of each), padded to 4 bytes.
    header.joints: the hinges between pieces (anchor, axis; LDraw axes, LDU).

A model's moving pieces come from tools/models_rig.json (see model_rig.py);
without a rig the whole model is one piece. Flags: -v lists the hinges between
the model's rigid clusters, --clusters bakes every cluster as its own piece
(look at them with the field's ?pieces URL).
"""
import json
import math
import re
import struct
import sys
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bake_parts import Baker, Library, MAIN, IDENTITY, apply, det, mul  # noqa: E402
from model_rig import Part, hinges, rig  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "models"
# Which submodels of each model move on their own (see tools/model_tree.py).
RIG = Path(__file__).resolve().parent / "models_rig.json"


# Technic pins sit hidden inside beams but have the most detailed geometry: left out.
HIDDEN = {"2780.dat", "6558.dat", "89678.dat", "4274.dat", "3673.dat", "4459.dat", "43093.dat",
          "11214.dat", "18651.dat", "32054.dat", "15100.dat", "3749.dat", "6562.dat", "32002.dat", "4519.dat"}


class Overlay:
    """
    The model and its submodels (model.ldr, LDraw colour codes), then the LDraw
    library, then the part geometry Studio packed into model2.ldr (whose colour
    codes are BrickLink's, so only used for parts LDraw doesn't have).
    """

    def __init__(self, files, lib, extra):
        self.files = files
        self.lib = lib
        self.extra = extra

    def read(self, ref):
        ref = ref.strip().lower().replace("\\", "/")
        # Round primitives in their 8-segment version: models are seen from afar.
        base = ref.split("/")[-1]
        if base in HIDDEN:
            return []
        if base[:1].isdigit() and "-" in base[:4]:
            try:
                return self.lib.read("8/" + base)
            except FileNotFoundError:
                pass
        own = self.files.get(ref)
        if own is not None:
            return own
        # Studio calls parts LDraw lacks "bl_<BrickLink id>".
        names = [ref, base[3:]] if base.startswith("bl_") else [ref]
        if base.startswith("3626c"):  # minifig head: LDraw "3626c", Studio "3626"
            names.append("3626" + base[5:])
        for name in names:
            try:
                return self.lib.read(name)
            except FileNotFoundError:
                pass
        for name in names + [base]:
            packed = self.extra.get(name)
            if packed is not None:
                return packed
        raise FileNotFoundError(ref)


def split_files(text):
    files = {}
    order = []
    cur = None
    for line in text.splitlines():
        s = line.lstrip("\ufeff")
        if s.startswith("0 FILE "):
            cur = s[7:].strip().lower()
            files[cur] = []
            order.append(cur)
        elif s.startswith("0 NOFILE"):
            cur = None
        elif cur is not None:
            files[cur].append(s)
    return files, order


def colour_of(code, colours):
    if code >= 0x2000000:
        return {"rgb": "%06X" % (code & 0xFFFFFF), "alpha": 255}
    info = colours.get(code)
    if not info:
        return {"rgb": "9BA19D", "alpha": 255}
    return {"rgb": info["rgb"], "alpha": info["alpha"], "metal": info["metal"]}


def _directions():
    import itertools
    import numpy as np

    d = np.array([v for v in itertools.product(range(-2, 3), repeat=3) if any(v)], dtype=np.float64)
    d /= np.linalg.norm(d, axis=1, keepdims=True)
    return np.unique(np.round(d, 6), axis=0)


def _filled(tris, v):
    """
    The part as voxels: its surface, plus every cell boxed in on at least five
    of its six sides (a brick's open underside, sealed insides) - but not the
    room inside an L, under an arch or in a frame, which stays open.
    """
    import numpy as np

    T = np.array(tris, dtype=np.float64)
    lo = T.reshape(-1, 3).min(0)
    hi = T.reshape(-1, 3).max(0)
    n = np.maximum(1, np.ceil((hi - lo) / v).astype(int))
    surf = np.zeros(n, dtype=bool)
    edges = np.stack([np.linalg.norm(T[:, 1] - T[:, 0], axis=1), np.linalg.norm(T[:, 2] - T[:, 1], axis=1),
                      np.linalg.norm(T[:, 0] - T[:, 2], axis=1)], 1).max(1)
    steps = np.maximum(1, np.ceil(edges / (v * 0.45))).astype(int)
    for k in np.unique(steps):
        sel = T[steps == k]
        w = np.array([(i, j, k - i - j) for i in range(k + 1) for j in range(k + 1 - i)], dtype=np.float64) / k
        pts = np.einsum("wk,tkc->twc", w, sel).reshape(-1, 3)
        idx = np.clip(np.floor((pts - lo) / v).astype(int), 0, n - 1)
        surf[idx[:, 0], idx[:, 1], idx[:, 2]] = True
    hits = np.zeros(n, dtype=np.int8)
    for a in range(3):
        fwd = np.maximum.accumulate(surf, axis=a)
        back = np.flip(np.maximum.accumulate(np.flip(surf, a), axis=a), a)
        hits += fwd.astype(np.int8) + back.astype(np.int8)
    return surf | (hits >= 5), lo


def _split(mask, depth, out):
    """Cut a voxel piece into nearly box-shaped pieces where that saves the most empty room."""
    import numpy as np

    nz = np.argwhere(mask)
    if not len(nz):
        return
    a0, a1 = nz.min(0), nz.max(0) + 1
    mask = mask[a0[0]:a1[0], a0[1]:a1[1], a0[2]:a1[2]]
    box = float(np.prod(a1 - a0))
    count = int(mask.sum())
    if depth >= 4 or count < 8 or count >= 0.6 * box:
        out.append((a0, mask))
        return
    best = None
    for ax in range(3):
        if mask.shape[ax] < 2:
            continue
        others = [o for o in range(3) if o != ax]
        sl = np.moveaxis(mask, ax, 0)  # slices along ax
        any_o = [sl.any(axis=(2 if k == 0 else 1)) for k in range(2)]  # per slice: which rows/cols are used
        for cut in range(1, mask.shape[ax]):
            vol = 0.0
            for part in (slice(0, cut), slice(cut, None)):
                used = [u[part].any(0) for u in any_o]
                if not all(u.any() for u in used):
                    vol = None
                    break
                ext = [np.flatnonzero(u) for u in used]
                rows = np.flatnonzero(sl[part].any(axis=(1, 2)))
                vol += (rows[-1] - rows[0] + 1) * np.prod([e[-1] - e[0] + 1 for e in ext])
            if vol is not None and (best is None or vol < best[0]):
                best = (vol, ax, cut)
    if best is None or best[0] > 0.85 * box:
        out.append((a0, mask))
        return
    _, ax, cut = best
    lo_part = np.zeros_like(mask)
    hi_part = np.zeros_like(mask)
    idx = [slice(None)] * 3
    idx[ax] = slice(0, cut)
    lo_part[tuple(idx)] = mask[tuple(idx)]
    idx[ax] = slice(cut, None)
    hi_part[tuple(idx)] = mask[tuple(idx)]
    for piece in (lo_part, hi_part):
        sub = []
        _split(piece, depth + 1, sub)
        out += [(a0 + o, m) for o, m in sub]


def part_pieces(tris):
    """
    A part (its own LDraw axes, LDU) as convex pieces: points spanning each
    piece's hull. Straight parts stay one piece; an L-beam, arch or frame is cut
    into nearly box-shaped pieces so its inside corner stays open.
    """
    import numpy as np

    T = np.array(tris, dtype=np.float64)
    size = (T.reshape(-1, 3).max(0) - T.reshape(-1, 3).min(0)).max()
    if size < 6:
        return []
    v = max(2.0, size / 96)
    solid, lo = _filled(tris, v)
    pieces = []
    _split(solid, 0, pieces)
    d = _directions()
    out = []
    for off, mask in pieces:
        c = (np.argwhere(mask) + off + 0.5) * v + lo  # voxel centres
        ext = c[np.unique((c @ d.T).argmax(0))]
        # Grow to the voxels' outer faces: the centres alone are half a voxel short.
        corners = np.array([[sx, sy, sz] for sx in (-1, 1) for sy in (-1, 1) for sz in (-1, 1)]) * (v / 2)
        pts = (ext[:, None, :] + corners[None]).reshape(-1, 3)
        pts = pts[np.unique((pts @ d.T).argmax(0))]
        out.append(pts)
    return out


def _mesh(tris, colours, lo, q):
    """One piece's mesh: per colour, int16 positions + uint32 indices."""
    blobs = []
    groups = []
    for code, triangles in sorted(tris.items()):
        index = {}
        positions = []
        indices = []
        for tri in triangles:
            ks = []
            for p in tri:
                key = tuple(int(round((p[a] - lo[a]) / q)) - 32500 for a in range(3))
                k = index.get(key)
                if k is None:
                    k = index[key] = len(positions)
                    positions.append(key)
                ks.append(k)
            if ks[0] != ks[1] and ks[1] != ks[2] and ks[0] != ks[2]:
                indices += ks
        if not indices:
            continue
        pos = struct.pack("<%dh" % (3 * len(positions)), *[v for p in positions for v in p])
        pos += b"\0" * ((4 - len(pos) % 4) % 4)
        idx = struct.pack("<%dI" % len(indices), *indices)
        groups.append({**colour_of(MAIN_GREY if code == MAIN else code, colours), "vertices": len(positions), "indices": len(indices)})
        blobs += [pos, idx]
    return groups, blobs


def pack(name, pieces, colours, joints=()):
    """
    pieces: [(piece name, {colour: triangles}, hulls)]. The header lists them in
    order, each with its colour groups and hull sizes; the blobs follow piece by
    piece (its meshes, then its hull points). All share one quantisation.
    """
    lo = [float("inf")] * 3
    hi = [float("-inf")] * 3
    for _, tris, _ in pieces:
        for triangles in tris.values():
            for tri in triangles:
                for p in tri:
                    for a in range(3):
                        lo[a] = min(lo[a], p[a])
                        hi[a] = max(hi[a], p[a])
    q = max(max(hi[a] - lo[a] for a in range(3)) / 65000, 0.05)
    blobs = []
    head = []
    for pname, tris, hulls in pieces:
        groups, b = _mesh(tris, colours, lo, q)
        blobs += b
        keys = [int(round((p[a] - lo[a]) / q)) - 32500 for hull in hulls for p in hull for a in range(3)]
        hb_ = struct.pack("<%dh" % len(keys), *keys)
        blobs.append(hb_ + b"\0" * ((4 - len(hb_) % 4) % 4))
        head.append({"name": pname, "groups": groups, "hulls": [len(h) for h in hulls]})
    header = {"name": name, "box": [lo, hi], "origin": [lo[a] + 32500 * q for a in range(3)], "q": q,
              "pieces": head, "joints": list(joints)}
    hb = json.dumps(header, separators=(",", ":")).encode()
    hb += b" " * ((4 - len(hb) % 4) % 4)
    return struct.pack("<I", len(hb)) + hb + b"".join(blobs), header


MAIN_GREY = 71

# A part is "male" (its axle-shaped surface is an axle, not an axle hole) when
# LDraw calls it a Technic pin or axle.
MALE_DESC = re.compile(r"^0\s+~?(technic\s+)?(axle|pin)\b(?!.*(connector|joiner|hub|hole|hose))", re.I)


def is_male(lines):
    for raw in lines[:3]:
        if raw.startswith("0"):
            return bool(MALE_DESC.match(raw.strip()))
    return False


def main():
    """
    -v: print every hinge between the model's rigid clusters (with a part path
    in each), --clusters: bake every cluster as its own piece (to look at them).
    """
    flags = {a for a in sys.argv[1:] if a.startswith("-")}
    args = [a for a in sys.argv[1:] if not a.startswith("-")]
    if len(args) < 2:
        print(__doc__)
        sys.exit(1)
    folder = Path(args[0])
    lib = Library(args[1:])
    colours = lib.colours()
    rigs = json.loads(RIG.read_text(encoding="utf-8")) if RIG.exists() else {}
    OUT.mkdir(parents=True, exist_ok=True)
    index_path = OUT / "models.json"
    index = json.loads(index_path.read_text(encoding="utf-8")) if index_path.exists() else {}
    total = 0
    pieces_cache = {}
    conns_cache = {}
    for io in sorted(folder.glob("*.io")):
        z = zipfile.ZipFile(io)
        files, order = split_files(z.read("model.ldr").decode("utf-8", errors="replace"))
        extra = split_files(z.read("model2.ldr").decode("utf-8", errors="replace"))[0] if "model2.ldr" in z.namelist() else {}
        overlay = Overlay(files, lib, extra)
        name = io.stem
        spec = rigs.get(name, {})
        missing = set()

        def part_conns(ref):
            # A part's pins, axles, holes and studs in its own axes (also for the
            # pins left out of the picture).
            if ref not in conns_cache:
                b = Baker(lib)
                b.tris, b.edges, b.conns = {}, [], []
                try:
                    lines = lib.read(ref)
                    b.walk(ref, IDENTITY, MAIN, False, 0, True)
                    male = is_male(lines)
                except FileNotFoundError:
                    male = False
                conns_cache[ref] = [(k, ("m" if male else "f") if g == "?" else g, a, e) for k, g, a, e in b.conns
                                    if k in "pa" or (k == "s" and g == "m")]
            return conns_cache[ref]

        def part_hulls(ref):
            if ref not in pieces_cache:
                sub = Baker(overlay)
                sub.tris, sub.edges, sub.conns = {}, [], []
                try:
                    sub.walk(ref, IDENTITY, MAIN, False, 0, False)
                except FileNotFoundError:
                    pass
                tris = [t for gg in sub.tris.values() for t in gg]
                pieces_cache[ref] = [h.tolist() for h in part_pieces(tris)] if tris else []
            return pieces_cache[ref]

        # Every part of the model, with where it sits.
        placed = []  # (path, ref, matrix, colour, invert)
        parts = []

        def visit(file, m, colour, invert, path):
            n = 0
            for raw in files.get(file, []):
                p = raw.split()
                if not p or p[0] != "1":
                    continue
                n += 1
                try:
                    c = int(p[1], 16) if p[1].lower().startswith("0x") else int(p[1])
                except ValueError:
                    c = MAIN
                resolved = colour if c == MAIN else c
                x, y, zz, a, b, cc, d, e, f, g, h, i = [float(v) for v in p[2:14]]
                child = (a, b, cc, x, d, e, f, y, g, h, i, zz)
                cm = mul(m, child)
                inv = invert ^ (det(child) < 0)
                ref = " ".join(p[14:]).strip().lower().replace("\\", "/")
                here = f"{path}/{n}"
                # A submodel holding its own triangles (Studio's flexible ropes and
                # hoses) counts as one part.
                if ref in files and not any(ln[:2] in ("3 ", "4 ") for ln in files[ref]):
                    visit(ref, cm, resolved, inv, here)
                    continue
                placed.append((here, ref, cm, resolved, inv))
                conns = [(k, gd, apply(cm, *pa), apply(cm, *pb)) for k, gd, pa, pb in part_conns(ref)]
                hulls = [[apply(cm, *pt) for pt in h] for h in part_hulls(ref)]
                parts.append(Part(here, ref, conns, hulls))

        visit(order[0], IDENTITY, MAIN, False, "")
        pieces, joints, dsu, ls = rig(parts, spec)
        if "--clusters" in flags:
            pieces = {}
            for i in range(len(parts)):
                pieces.setdefault(f"c{dsu.find(i)}", []).append(i)
            big = max(pieces, key=lambda k: len(pieces[k]))
            pieces = {"base": pieces.pop(big), **pieces}
            joints = []
        if "-v" in flags or "--clusters" in flags:
            hs = hinges(parts, ls, dsu)
            members = {}
            for i in range(len(parts)):
                members.setdefault(dsu.find(i), []).append(i)

            def label(root):
                ms = members[root]
                return f"c{root}[{len(ms)} parts {parts[ms[0]].path}]"
            print(f"{name}: {len(members)} clusters")
            for (a, b), L in sorted(hs.items()):
                (o, d), mid = L[0]
                f = (mid[0] * 0.4, -mid[1] * 0.4, -mid[2] * 0.4)
                print(f"   {label(a)} ~ {label(b)}: axis {[round(v, 2) for v in (d[0], -d[1], -d[2])]} at LDraw mm ({f[0]:.0f} {f[1]:.0f} {f[2]:.0f}) via {parts[ls[0][0]].ref}")

        out_pieces = []
        for pname, idx in pieces.items():
            bk = Baker(overlay)
            bk.tris, bk.edges, bk.conns = {}, [], []
            hl = []
            for i in idx:
                path, ref, cm, colour, inv = placed[i]
                try:
                    bk.walk(ref, cm, colour, inv, 1, False)
                except FileNotFoundError as err:
                    missing.add(str(err))
                hl += parts[i].hulls
            out_pieces.append((pname, bk.tris, hl))
        data, header = pack(name, out_pieces, colours, [j for j in joints])
        (OUT / f"{name}.bin").write_bytes(data)
        total += len(data)
        ntri = sum(gr["indices"] for pc in header["pieces"] for gr in pc["groups"]) // 3
        lo, hi = header["box"]
        size = [round((hi[a] - lo[a]) * 0.4) for a in range(3)]
        print(f"{name}: {ntri:7d} tris {len(data) / 1024:7.0f} KB  size {size} mm  pieces {[(k, len(v)) for k, v in pieces.items()]}  missing {sorted(missing)[:8]}")
        for j in joints:
            if j["kind"] == "revolute":
                print(f"   joint {j['a']} - {j['b']}: axis {j['axis']} at {j['anchor']}")
            else:
                print(f"   !! {j['a']} and {j['b']} are stuck together ({j['lines']} lines, {j['locks']} locks)")
        index[name] = {"box": header["box"], "tris": ntri}
    index_path.write_text(json.dumps(index, indent=1), encoding="utf-8")
    print(f"total {total / 1024 / 1024:.2f} MB")


if __name__ == "__main__":
    main()
