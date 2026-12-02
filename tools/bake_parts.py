"""
Bakes the LDraw parts listed in tools/catalog.json into small binary meshes the
robot editor loads directly (public/parts/<id>.bin + public/parts/catalog.json).

    python -I tools/bake_parts.py <complete.zip> [extra.zip ...]

The zips are read in place (the LDraw library is ~550 MB unpacked). Later zips
are only used for files the first one does not have (unofficial parts).

.bin layout (little endian):
    uint32 headerBytes, header JSON (utf-8, padded to 4 bytes),
    then per group: float32 positions (xyz, LDU, LDraw axes), uint32 indices;
    then edges: float32 line-segment endpoints.
"""
import json
import math
import re
import struct
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CATALOG = ROOT / "tools" / "catalog.json"
OUT = ROOT / "public" / "parts"


class Library:
    def __init__(self, zips):
        self.index = []  # list of (zipfile, {lowercase path: real name})
        for z in zips:
            zf = zipfile.ZipFile(z)
            names = {}
            for n in zf.namelist():
                low = n.lower().replace("\\", "/")
                # Strip the top folder ("ldraw/", "official/", "unofficial/").
                for prefix in ("ldraw/", "official/", "unofficial/"):
                    if low.startswith(prefix):
                        low = low[len(prefix):]
                        break
                names.setdefault(low, n)
            self.index.append((zf, names))
        self.cache = {}

    def read(self, ref):
        ref = ref.strip().lower().replace("\\", "/")
        if ref in self.cache:
            return self.cache[ref]
        for zf, names in self.index:
            for folder in ("parts/", "p/", "models/", ""):
                real = names.get(folder + ref)
                if real:
                    text = zf.read(real).decode("utf-8", errors="replace")
                    self.cache[ref] = text.splitlines()
                    return self.cache[ref]
        raise FileNotFoundError(ref)

    def colours(self):
        out = {}
        for line in self.read("ldconfig.ldr"):
            p = line.split()
            if len(p) < 4 or p[0] != "0" or p[1] != "!COLOUR":
                continue
            name = p[2]
            kv = {}
            i = 3
            while i < len(p):
                key = p[i]
                if key in ("CODE", "VALUE", "EDGE", "ALPHA", "LUMINANCE") and i + 1 < len(p):
                    kv[key] = p[i + 1]
                    i += 2
                else:
                    kv[key] = True
                    i += 1
            code = int(kv["CODE"])
            out[code] = {
                "name": name.replace("_", " "),
                "rgb": kv["VALUE"].lstrip("#").upper(),
                "edge": str(kv.get("EDGE", "#333333")).lstrip("#").upper(),
                "alpha": int(kv.get("ALPHA", 255)),
                "metal": bool(kv.get("CHROME") or kv.get("METAL") or kv.get("PEARLESCENT")),
            }
        return out


def mul(m, n):
    """3x4 affine matrices as (a..l) tuples: [a b c x; d e f y; g h i z]."""
    a, b, c, x, d, e, f, y, g, h, i, z = m
    A, B, C, X, D, E, F, Y, G, H, I, Z = n
    return (
        a * A + b * D + c * G, a * B + b * E + c * H, a * C + b * F + c * I, a * X + b * Y + c * Z + x,
        d * A + e * D + f * G, d * B + e * E + f * H, d * C + e * F + f * I, d * X + e * Y + f * Z + y,
        g * A + h * D + i * G, g * B + h * E + i * H, g * C + h * F + i * I, g * X + h * Y + i * Z + z,
    )


def det(m):
    a, b, c, _, d, e, f, _, g, h, i, _ = m
    return a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)


def apply(m, x, y, z):
    a, b, c, X, d, e, f, Y, g, h, i, Z = m
    return (a * x + b * y + c * z + X, d * x + e * y + f * z + Y, g * x + h * y + i * z + Z)


IDENTITY = (1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0)
MAIN = 16


# Connection primitives. Each runs along its own Y axis through its origin; its
# extent along Y comes from its geometry. Kind: p = round pin/hole, a = axle, s = stud.
CONN_FAMILIES = [
    ("p", "f", re.compile(r"^(peghole\d*|connhol\w*|beamhol\w*)\.dat$")),
    ("p", "m", re.compile(r"^(connect\w*|confric\w*)\.dat$")),
    ("a", "m", re.compile(r"^axleend\w*\.dat$")),
    # Axle-shaped surfaces: a hole in most parts, the axle itself in axles and pins.
    ("a", "?", re.compile(r"^(axlehol\w*|axlehole|axl\dhol\w*|axl\dho\w*)\.dat$")),
    ("s", "m", re.compile(r"^stud2?\.dat$")),
]


def conn_family(name):
    for kind, gender, rx in CONN_FAMILIES:
        if rx.match(name):
            return kind, gender
    return None


class Baker:
    def __init__(self, lib):
        self.lib = lib
        self.extent_cache = {}

    def bake(self, ref):
        self.tris = {}  # colour -> list of (p0, p1, p2)
        self.edges = []
        self.conns = []  # (kind, gender, a, b) in part coordinates
        self.walk(ref, IDENTITY, MAIN, False, 0)
        return self.tris, self.edges

    def y_extent(self, ref):
        """Min/max local Y of a primitive's vertices (recursively)."""
        if ref not in self.extent_cache:
            sub = Baker(self.lib)
            sub.tris, sub.edges, sub.conns = {}, [], []
            sub.walk(ref, IDENTITY, MAIN, False, 0, record=False)
            ys = [pt[1] for tris in sub.tris.values() for tri in tris for pt in tri] + [pt[1] for e in sub.edges for pt in e]
            self.extent_cache[ref] = (min(ys), max(ys)) if ys else (0.0, 0.0)
        return self.extent_cache[ref]

    def walk(self, ref, m, colour, invert, depth, record=True):
        if depth > 40:
            raise RecursionError(ref)
        lines = self.lib.read(ref)
        ccw = True
        certified = False
        invert_next = False
        for raw in lines:
            p = raw.split()
            if not p:
                continue
            t = p[0]
            if t == "0":
                if len(p) >= 3 and p[1] == "BFC":
                    words = p[2:]
                    if "NOCERTIFY" in words:
                        certified = False
                    if "CERTIFY" in words:
                        certified = True
                    if "CW" in words:
                        ccw = False
                    if "CCW" in words:
                        ccw = True
                    if "INVERTNEXT" in words:
                        invert_next = True
                continue
            if t not in ("1", "2", "3", "4"):
                continue
            try:
                c = int(p[1], 16) if p[1].lower().startswith("0x") else int(p[1])
            except ValueError:
                c = MAIN
            resolved = colour if c == MAIN else c
            nums = p[2:]
            if t == "1":
                v = [float(n) for n in nums[:12]]
                x, y, z, a, b, cc, d, e, f, g, h, i = v
                child = (a, b, cc, x, d, e, f, y, g, h, i, z)
                cm = mul(m, child)
                inv = invert ^ (det(child) < 0) ^ invert_next
                name = " ".join(nums[12:]).strip().lower().replace("\\", "/")
                fam = conn_family(name) if record else None
                if fam:
                    y0, y1 = self.y_extent(name)
                    self.conns.append((fam[0], fam[1], apply(cm, 0, y0, 0), apply(cm, 0, y1, 0)))
                self.walk(name, cm, resolved, inv, depth + 1, record and not fam)
                invert_next = False
                continue
            invert_next = False
            pts = [apply(m, *map(float, nums[k:k + 3])) for k in range(0, 3 * int({"2": 2, "3": 3, "4": 4}[t]), 3)]
            if t == "2":
                self.edges.append(pts)
                continue
            polys = [pts] if t == "3" else [[pts[0], pts[1], pts[2]], [pts[0], pts[2], pts[3]]]
            flip = certified and ((not ccw) ^ invert)
            group = self.tris.setdefault(resolved, [])
            for tri in polys:
                group.append((tri[0], tri[2], tri[1]) if flip else tuple(tri))


VOXEL = 2.0  # LDU


def voxelize(tris):
    """Solid occupancy of a part for the editor's "parts can't pass through each
    other" check, as axis-aligned boxes of voxels (LDraw units and axes).

    The surface is sampled into a grid, the outside is flood-filled from the
    border (holes and slots are open, so they stay outside), the rest is solid.
    The solid is then shrunk by one voxel so parts that touch flush, or a pin in
    its hole, do not count as overlapping. Very thin parts (axles) keep their full
    solid so they still collide.
    """
    import numpy as np

    T = np.array([tri for group in tris.values() for tri in group], dtype=np.float64)
    if not len(T):
        return None
    lo = T.reshape(-1, 3).min(0) - VOXEL
    hi = T.reshape(-1, 3).max(0) + VOXEL
    n = np.ceil((hi - lo) / VOXEL).astype(int) + 1
    surf = np.zeros(n, dtype=bool)
    edges = np.stack([np.linalg.norm(T[:, 1] - T[:, 0], axis=1), np.linalg.norm(T[:, 2] - T[:, 1], axis=1), np.linalg.norm(T[:, 0] - T[:, 2], axis=1)], 1).max(1)
    steps = np.maximum(1, np.ceil(edges / (VOXEL * 0.45))).astype(int)
    for k in np.unique(steps):
        sel = T[steps == k]
        w = np.array([(i, j, k - i - j) for i in range(k + 1) for j in range(k + 1 - i)], dtype=np.float64) / k
        pts = np.einsum("wk,tkc->twc", w, sel).reshape(-1, 3)
        idx = np.floor((pts - lo) / VOXEL).astype(int)
        idx = np.clip(idx, 0, n - 1)
        surf[idx[:, 0], idx[:, 1], idx[:, 2]] = True
    # Flood the outside in from the border, never through the surface.
    free = ~surf
    out = np.zeros(n, dtype=bool)
    out[0, :, :] = out[-1, :, :] = out[:, 0, :] = out[:, -1, :] = out[:, :, 0] = out[:, :, -1] = True
    out &= free
    while True:
        grown = out.copy()
        grown[1:] |= out[:-1]
        grown[:-1] |= out[1:]
        grown[:, 1:] |= out[:, :-1]
        grown[:, :-1] |= out[:, 1:]
        grown[:, :, 1:] |= out[:, :, :-1]
        grown[:, :, :-1] |= out[:, :, 1:]
        grown &= free
        if grown.sum() == out.sum():
            break
        out = grown
    solid = ~out
    # Shrink by one voxel: a cell stays only if all six neighbours are solid.
    core = solid.copy()
    core[1:] &= solid[:-1]
    core[:-1] &= solid[1:]
    core[:, 1:] &= solid[:, :-1]
    core[:, :-1] &= solid[:, 1:]
    core[:, :, 1:] &= solid[:, :, :-1]
    core[:, :, :-1] &= solid[:, :, 1:]
    core[0, :, :] = core[-1, :, :] = core[:, 0, :] = core[:, -1, :] = core[:, :, 0] = core[:, :, -1] = False
    if core.sum() < 0.15 * solid.sum():
        core = solid
    boxes = greedy_boxes(core)
    return {"v": VOXEL, "o": [round(float(v), 3) for v in lo], "n": [int(v) for v in n], "b": [int(v) for b in boxes for v in b]}


def greedy_boxes(grid):
    """Covers the filled cells with as few axis-aligned boxes as a greedy pass finds."""
    filled = grid.copy()
    nx, ny, nz = filled.shape
    boxes = []
    for z in range(nz):
        for y in range(ny):
            x = 0
            while x < nx:
                row = filled[x:, y, z]
                hits = row.nonzero()[0]
                if not len(hits):
                    break
                x0 = x + int(hits[0])
                x1 = x0
                while x1 < nx and filled[x1, y, z]:
                    x1 += 1
                y1 = y + 1
                while y1 < ny and filled[x0:x1, y1, z].all():
                    y1 += 1
                z1 = z + 1
                while z1 < nz and filled[x0:x1, y:y1, z1].all():
                    z1 += 1
                filled[x0:x1, y:y1, z:z1] = False
                boxes.append((x0, y, z, x1, y1, z1))
                x = x1
    return boxes


def merge_conns(raw, male_part):
    """Joins connection pieces that lie on one line into segments.

    Returns [kind, gender, ax, ay, az, bx, by, bz] lists (LDraw units and axes).
    """
    groups = []  # {kind, gender, p, dir, spans: [[t0, t1]]}
    for kind, gender, a, b in raw:
        if gender == "?":
            gender = "m" if male_part else "f"
        d = [b[i] - a[i] for i in range(3)]
        n = math.sqrt(sum(v * v for v in d))
        if n < 1e-6:
            continue
        d = [v / n for v in d]
        for g in groups:
            if g["kind"] == kind and g["gender"] == gender and abs(abs(sum(g["dir"][i] * d[i] for i in range(3))) - 1) < 1e-3 and dist_to_line(a, g["p"], g["dir"]) < 0.6:
                t = sorted((proj(a, g["p"], g["dir"]), proj(b, g["p"], g["dir"])))
                g["spans"].append(t)
                break
        else:
            groups.append({"kind": kind, "gender": gender, "p": a, "dir": d, "spans": [[0.0, n]]})
    out = []
    for g in groups:
        spans = sorted(g["spans"])
        runs = [list(spans[0])]
        for t0, t1 in spans[1:]:
            # Pieces further apart are two holes on one line.
            if t0 > runs[-1][1] + 17:
                runs.append([t0, t1])
            else:
                runs[-1][1] = max(runs[-1][1], t1)
        for t0, t1 in runs:
            a = [g["p"][i] + g["dir"][i] * t0 for i in range(3)]
            b = [g["p"][i] + g["dir"][i] * t1 for i in range(3)]
            out.append([g["kind"], g["gender"]] + [round(v, 2) + 0.0 for v in a + b])
    return out


def part_conns(entry, raw, box):
    male = entry["cat"] == "pins" and not entry.get("femaleOnly")
    conn = merge_conns(raw, male)
    # Studs: the matching anti-stud sits under each stud at the part's bottom.
    bottom = box[1][1]
    for c in list(conn):
        if c[0] == "s":
            x, z = c[2], c[4]
            conn.append(["s", "f", x, bottom - 4, z, x, bottom, z])
    if entry.get("role") == "motor":
        # The output: the motor's axle hole, plus pin holes on the turning disc
        # around it (parallel and close to the axle line).
        axles = [c for c in conn if c[0] == "a"]
        if axles:
            o = axles[0]
            a, b = o[2:5], o[5:8]
            d = [b[i] - a[i] for i in range(3)]
            n = math.sqrt(sum(v * v for v in d)) or 1
            d = [v / n for v in d]
            for c in conn:
                ca, cb = c[2:5], c[5:8]
                cd = [cb[i] - ca[i] for i in range(3)]
                cn = math.sqrt(sum(v * v for v in cd)) or 1
                par = abs(sum(cd[i] * d[i] for i in range(3)) / cn) > 0.999
                if c[0] == "a" and dist_to_line(ca, a, d) < 0.6 or c[0] == "p" and par and dist_to_line(ca, a, d) < 26:
                    c.append("rotor")
    return conn


def proj(p, o, d):
    return sum((p[i] - o[i]) * d[i] for i in range(3))


def dist_to_line(p, o, d):
    t = proj(p, o, d)
    return math.sqrt(sum((p[i] - o[i] - d[i] * t) ** 2 for i in range(3)))


def pack(part_id, name, tris, edges, colours):
    blobs = []
    groups = []
    lo = [float("inf")] * 3
    hi = [float("-inf")] * 3
    for code, triangles in sorted(tris.items(), key=lambda kv: kv[0]):
        index = {}
        positions = []
        indices = []
        for tri in triangles:
            for pnt in tri:
                key = (round(pnt[0], 3), round(pnt[1], 3), round(pnt[2], 3))
                k = index.get(key)
                if k is None:
                    k = index[key] = len(positions)
                    positions.append(key)
                    for ax in range(3):
                        lo[ax] = min(lo[ax], key[ax])
                        hi[ax] = max(hi[ax], key[ax])
                indices.append(k)
        if code == MAIN:
            colour = {"main": True}
        elif code >= 0x2000000:
            colour = {"rgb": "%06X" % (code & 0xFFFFFF), "alpha": 255}
        else:
            info = colours.get(code)
            colour = {"rgb": info["rgb"], "alpha": info["alpha"], "metal": info["metal"]} if info else {"main": True}
        pos = struct.pack("<%df" % (3 * len(positions)), *[v for pnt in positions for v in pnt])
        idx = struct.pack("<%dI" % len(indices), *indices)
        groups.append({"code": code, **colour, "vertices": len(positions), "indices": len(indices)})
        blobs += [pos, idx]
    seg = [v for e in edges for pnt in e for v in pnt]
    blobs.append(struct.pack("<%df" % len(seg), *seg))
    header = {
        "id": part_id,
        "name": name,
        "box": [lo, hi],
        "groups": groups,
        "edges": len(edges),
        "vox": voxelize(tris),
    }
    hb = json.dumps(header, separators=(",", ":")).encode()
    hb += b" " * ((4 - len(hb) % 4) % 4)
    return struct.pack("<I", len(hb)) + hb + b"".join(blobs), header


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)
    lib = Library(sys.argv[1:])
    colours = lib.colours()
    catalog = json.loads(CATALOG.read_text(encoding="utf-8"))
    OUT.mkdir(parents=True, exist_ok=True)
    baker = Baker(lib)
    parts = []
    total = 0
    for entry in catalog["parts"]:
        pid = entry["id"]
        title = lib.read(pid + ".dat")[0][2:].strip()
        tris, edges = baker.bake(pid + ".dat")
        data, header = pack(pid, title, tris, edges, colours)
        conn = part_conns(entry, baker.conns, header["box"])
        (OUT / (pid + ".bin")).write_bytes(data)
        total += len(data)
        ntri = sum(len(v) for v in tris.values())
        print(f"{pid:12s} {ntri:7d} tris {len(data) / 1024:8.1f} KB  {title}")
        parts.append({**entry, "ldrawName": title, "box": header["box"], "conn": conn})
    # Colours the editor offers in its picker (solid, common LEGO Technic/SPIKE colours).
    palette = [0, 15, 71, 72, 4, 14, 1, 2, 25, 26, 27, 70, 191, 322, 85, 5, 19, 28, 73, 212]
    out = {
        "categories": catalog["categories"],
        "parts": parts,
        "colours": {str(c): colours[c] for c in sorted(set(palette) | {24}) if c in colours},
        "palette": [c for c in palette if c in colours],
    }
    (OUT / "catalog.json").write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"{len(parts)} parts, {total / 1024 / 1024:.2f} MB")


if __name__ == "__main__":
    main()
