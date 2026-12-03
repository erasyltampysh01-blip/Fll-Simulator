"""
Bakes the season's mission models (BrickLink Studio .io files) into merged
meshes the field loads directly (public/models/<name>.bin + models.json).

    python -I tools/bake_models.py <folder with .io> <complete.zip> [extra.zip ...]

A Studio .io is a zip: model.ldr is the model (LDraw colours), model2.ldr also
packs the geometry of every part, used for parts the LDraw zips lack. Every model is flattened
into one mesh per colour (positions in LDU, LDraw axes, quantised to int16).

.bin layout (little endian):
    uint32 headerBytes, header JSON (utf-8, padded to 4 bytes),
    then per group: int16 positions (xyz, units of header.q LDU, from header.origin),
    padded to 4 bytes, then uint32 indices;
    then the physics: one convex hull per part, its vertices as int16 xyz like
    the positions (header.hulls = vertex count of each), padded to 4 bytes.
"""
import json
import struct
import sys
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bake_parts import Baker, Library, MAIN, IDENTITY  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "models"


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


def hulls_of(parts):
    """
    Points spanning the convex hull of every part (LDU, LDraw axes): its extreme
    vertex along ~100 directions. The field builds the hull from them (Rapier).
    Tiny parts are left out.
    """
    import itertools
    import numpy as np

    d = np.array([v for v in itertools.product(range(-2, 3), repeat=3) if any(v)], dtype=np.float64)
    d /= np.linalg.norm(d, axis=1, keepdims=True)
    d = np.unique(np.round(d, 6), axis=0)
    hulls = []
    for pts in parts:
        P = np.unique(np.round(np.array(pts, dtype=np.float64), 2), axis=0)
        if len(P) < 4 or (P.max(0) - P.min(0)).max() < 6:
            continue
        idx = np.unique((P @ d.T).argmax(0))
        hulls.append(P[idx].tolist())
    return hulls


def pack(name, tris, colours, hulls=()):
    lo = [float("inf")] * 3
    hi = [float("-inf")] * 3
    for triangles in tris.values():
        for tri in triangles:
            for p in tri:
                for a in range(3):
                    lo[a] = min(lo[a], p[a])
                    hi[a] = max(hi[a], p[a])
    q = max(max(hi[a] - lo[a] for a in range(3)) / 65000, 0.05)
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
    keys = [int(round((p[a] - lo[a]) / q)) - 32500 for hull in hulls for p in hull for a in range(3)]
    hb_ = struct.pack("<%dh" % len(keys), *keys)
    blobs.append(hb_ + b"\0" * ((4 - len(hb_) % 4) % 4))
    header = {"name": name, "box": [lo, hi], "origin": [lo[a] + 32500 * q for a in range(3)], "q": q, "groups": groups,
              "hulls": [len(h) for h in hulls]}
    hb = json.dumps(header, separators=(",", ":")).encode()
    hb += b" " * ((4 - len(hb) % 4) % 4)
    return struct.pack("<I", len(hb)) + hb + b"".join(blobs), header


MAIN_GREY = 71


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(1)
    folder = Path(sys.argv[1])
    lib = Library(sys.argv[2:])
    colours = lib.colours()
    OUT.mkdir(parents=True, exist_ok=True)
    index = {}
    total = 0
    for io in sorted(folder.glob("*.io")):
        z = zipfile.ZipFile(io)
        files, order = split_files(z.read("model.ldr").decode("utf-8", errors="replace"))
        extra = split_files(z.read("model2.ldr").decode("utf-8", errors="replace"))[0] if "model2.ldr" in z.namelist() else {}
        baker = Baker(Overlay(files, lib, extra))
        missing = set()
        orig_walk = baker.walk

        def walk(ref, m, colour, invert, depth, record=True, _w=orig_walk, _miss=missing):
            try:
                _w(ref, m, colour, invert, depth, record)
            except FileNotFoundError as e:
                _miss.add(str(e))

        # Every part (not a submodel) becomes one convex hull for the physics.
        parts = []
        inside = [False]

        def walk_part(ref, m, colour, invert, depth, record=True, _w=walk, _files=files):
            key = ref.strip().lower().replace("\\", "/")
            if inside[0] or key in _files:
                return _w(ref, m, colour, invert, depth, record)
            before = {c: len(t) for c, t in baker.tris.items()}
            inside[0] = True
            try:
                _w(ref, m, colour, invert, depth, record)
            finally:
                inside[0] = False
            pts = [p for c, t in baker.tris.items() for tri in t[before.get(c, 0):] for p in tri]
            if pts:
                parts.append(pts)

        baker.walk = walk_part
        baker.tris, baker.edges, baker.conns = {}, [], []
        baker.walk(order[0], IDENTITY, MAIN, False, 0, False)
        name = io.stem
        data, header = pack(name, baker.tris, colours, hulls_of(parts))
        (OUT / f"{name}.bin").write_bytes(data)
        total += len(data)
        ntri = sum(g["indices"] for g in header["groups"]) // 3
        lo, hi = header["box"]
        size = [round((hi[a] - lo[a]) * 0.4) for a in range(3)]
        print(f"{name}: {ntri:7d} tris {len(data) / 1024:7.0f} KB  size {size} mm  hulls {len(header['hulls'])}  missing {sorted(missing)[:8]}")
        index[name] = {"box": header["box"], "tris": ntri}
    (OUT / "models.json").write_text(json.dumps(index, indent=1), encoding="utf-8")
    print(f"total {total / 1024 / 1024:.2f} MB")


if __name__ == "__main__":
    main()
