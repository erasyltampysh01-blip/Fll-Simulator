"""
Prints the structure of a Studio .io mission model: every submodel instance
(and, inside them, the parts that let things move: smooth pins, axles,
turntables, hinges), with its box in the field's model frame (mm, x east,
y up from the model's lowest point, z south, centred on the footprint like
SeasonModels.loadDecor). Used to pick a model's moving pieces for
tools/models_rig.json.

    python -I tools/model_tree.py <model.io> <complete.zip> [extra.zip ...] [--parts]
"""
import sys
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bake_parts import Baker, Library, MAIN, IDENTITY, mul  # noqa: E402
from bake_models import Overlay, split_files  # noqa: E402

LDU_MM = 0.4
# Parts things turn or slide on: smooth pins, axles, axle pins, turntables, hinges.
MOVERS = {
    "3673.dat": "pin (smooth)", "43093.dat": "axle-pin (friction)", "6562.dat": "axle-pin (smooth)",
    "11214.dat": "axle-pin 3L (friction)", "18651.dat": "axle-pin 2L (friction)", "4274.dat": "pin 1/2",
    "32002.dat": "pin 3/4", "3749.dat": "axle pin", "6558.dat": "pin 3L (friction)", "2780.dat": "pin (friction)",
    "32054.dat": "pin 3L long+bush", "32556b.dat": "pin 3L (smooth)", "32556.dat": "pin 3L (smooth)",
    "4519.dat": "axle 3", "3705.dat": "axle 4", "32073.dat": "axle 5", "3706.dat": "axle 6", "44294.dat": "axle 7",
    "3707.dat": "axle 8", "60485.dat": "axle 9", "3737.dat": "axle 10", "23948.dat": "axle 11", "3708.dat": "axle 12",
    "32062.dat": "axle 2 notched", "24316.dat": "axle 3 stop", "87083.dat": "axle 4 stop", "15462.dat": "axle 5 stop",
    "6587.dat": "axle 3 stud", "99008.dat": "axle 4 stop", "11949.dat": "axle 3 stop",
    "3680.dat": "turntable", "61485.dat": "turntable 4x4", "18938.dat": "turntable 4x4 top", "99009.dat": "turntable",
    "3937.dat": "hinge base", "3938.dat": "hinge top", "2429.dat": "hinge plate", "2430.dat": "hinge plate",
    "44301.dat": "hinge plate", "44302.dat": "hinge plate", "4275.dat": "hinge plate", "4276.dat": "hinge plate",
    "30383.dat": "hinge click", "60470.dat": "plate clip", "4085d.dat": "plate clip", "48729b.dat": "bar holder clip",
    "57539k01.dat": "track", "87994.dat": "bar 3L", "63965.dat": "bar 6L", "30374.dat": "bar 4L",
}


class Box:
    def __init__(self):
        self.lo = [float("inf")] * 3
        self.hi = [float("-inf")] * 3

    def add(self, p):
        for a in range(3):
            self.lo[a] = min(self.lo[a], p[a])
            self.hi[a] = max(self.hi[a], p[a])

    def ok(self):
        return self.lo[0] <= self.hi[0]


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    show_parts = "--parts" in sys.argv
    io = Path(args[0])
    lib = Library(args[1:])
    z = zipfile.ZipFile(io)
    files, order = split_files(z.read("model.ldr").decode("utf-8", errors="replace"))
    extra = split_files(z.read("model2.ldr").decode("utf-8", errors="replace"))[0] if "model2.ldr" in z.namelist() else {}
    overlay = Overlay(files, lib, extra)

    def geometry(ref, m):
        b = Baker(overlay)
        b.tris, b.edges, b.conns = {}, [], []
        try:
            b.walk(ref, m, MAIN, False, 0, False)
        except FileNotFoundError:
            pass
        box = Box()
        for g in b.tris.values():
            for t in g:
                for p in t:
                    box.add(p)
        return box

    whole = geometry(order[0], IDENTITY)
    cx = (whole.lo[0] + whole.hi[0]) / 2
    cz = (whole.lo[2] + whole.hi[2]) / 2
    floor = whole.hi[1]

    def field(p):
        return ((p[0] - cx) * LDU_MM, (floor - p[1]) * LDU_MM, -(p[2] - cz) * LDU_MM)

    def fmt_box(box):
        a, b = field(box.lo), field(box.hi)
        lo = [min(a[i], b[i]) for i in range(3)]
        hi = [max(a[i], b[i]) for i in range(3)]
        c = [(lo[i] + hi[i]) / 2 for i in range(3)]
        s = [hi[i] - lo[i] for i in range(3)]
        return "c(%5.0f %5.0f %5.0f) s(%4.0f %4.0f %4.0f)" % (*c, *s)

    def axis(m):
        # The part's own y axis (LDraw pins/axles run along y or z; print both) in the field frame.
        def f(v):
            return (round(v[0], 2), round(-v[1], 2), round(-v[2], 2))
        return f((m[1], m[5], m[9])), f((m[2], m[6], m[10]))

    def walk(name, m, depth, path):
        lines = files.get(name, [])
        n = 0
        for raw in lines:
            p = raw.split()
            if not p or p[0] != "1":
                continue
            n += 1
            v = [float(x) for x in p[2:14]]
            x, y, zz, a, b, c, d, e, f, g, h, i = v
            cm = mul(m, (a, b, c, x, d, e, f, y, g, h, i, zz))
            ref = " ".join(p[14:]).strip().lower().replace("\\", "/")
            here = f"{path}/{n}"
            pad = "  " * depth
            if ref in files:
                box = geometry(ref, cm)
                print(f"{pad}[{here}] {ref}  {fmt_box(box)}")
                walk(ref, cm, depth + 1, here)
            elif show_parts or ref in MOVERS:
                pos = field((cm[3], cm[7], cm[11]))
                ay, az = axis(cm)
                label = MOVERS.get(ref, "")
                print(f"{pad}  {here} {ref:14s} {label:22s} at ({pos[0]:5.0f} {pos[1]:5.0f} {pos[2]:5.0f})  y{ay} z{az}")

    print(f"{io.stem}: whole {fmt_box(whole)}")
    walk(order[0], IDENTITY, 0, "")


if __name__ == "__main__":
    main()
