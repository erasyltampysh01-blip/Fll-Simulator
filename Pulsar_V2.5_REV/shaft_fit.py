"""Проверка: можно ли заменить каждый вал Pulsar V2.4 стандартными валами REV 75 / 90 / 135 мм без резки.
Берёт геометрию из export/v2/design.json (сборка Onshape) и ищет положения, где удлинённый вал
ни во что не упирается. Запуск: python shaft_fit.py <путь к design.json>
"""
import json, math, sys, itertools

D = json.load(open(sys.argv[1], encoding="utf-8"))
RS = 3.0          # радиус вала (шестигранник 5 мм по углам 2.9) + запас
STD = [75, 90, 135]
STEP = 0.5


def sub(a, b): return [a[i] - b[i] for i in range(3)]
def dot(a, b): return sum(a[i] * b[i] for i in range(3))
def cross(a, b): return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
def norm(a): return math.sqrt(dot(a, a))


def flat(poly):
    out = []
    for p in poly:
        out.append(tuple(p[:2]))
        if len(p) >= 4:
            out.append(tuple(p[2:4]))
    return out


def pip(pt, poly):
    x, y = pt
    ins = False
    j = len(poly) - 1
    for i in range(len(poly)):
        xi, yi = poly[i][:2]; xj, yj = poly[j][:2]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi + 1e-12) + xi:
            ins = not ins
        j = i
    return ins


def dist_poly(pt, poly):
    best = 1e9
    for i in range(len(poly)):
        a, b = poly[i][:2], poly[(i + 1) % len(poly)][:2]
        ab = (b[0] - a[0], b[1] - a[1]); ap = (pt[0] - a[0], pt[1] - a[1])
        t = max(0, min(1, (ap[0] * ab[0] + ap[1] * ab[1]) / (ab[0] ** 2 + ab[1] ** 2 + 1e-12)))
        q = (a[0] + t * ab[0] - pt[0], a[1] + t * ab[1] - pt[1])
        best = min(best, math.hypot(*q))
    return best


class Obst:
    def __init__(self, name, kind, data):
        self.name, self.kind, self.d = name, kind, data

    def hit(self, p, r=RS):
        d = self.d
        if self.kind == "cyl":
            a = sub(d["p1"], d["p0"]); L = norm(a)
            if L < 1e-9: return False
            u = [x / L for x in a]; v = sub(p, d["p0"]); t = dot(v, u)
            if t < -r or t > L + r: return False
            perp = norm(sub(v, [u[i] * t for i in range(3)]))
            return (-r <= t <= L + r) and perp < d["r"] + r
        if self.kind == "box":
            v = sub(p, d["c"])
            return all(abs(dot(v, d["ax"][i])) < d["h"][i] + r for i in range(3))
        if self.kind == "chain":
            if abs(p[0] - d["x"]) > 3.7 + r: return False
            return dist_poly((p[1], p[2]), d["pts"]) < 3.2 + r
        if self.kind == "sphere":
            return norm(sub(p, d["c"])) < d["r"] + r
        if self.kind == "plate":
            v = sub(p, d["o"]); w = dot(v, d["n"])
            if w < -r or w > d["t"] + r: return False
            uv = (dot(v, d["x"]), dot(v, d["y"]))
            if not pip(uv, d["outline"]):
                return dist_poly(uv, d["outline"]) < r and 0 <= w <= d["t"]
            for h in d["holes"]:
                if pip(uv, h) and dist_poly(uv, h) >= r - 0.6:  # проходит в отверстие
                    return False
            return True
        return False


def build():
    obs = []
    for c in D["cots"]:
        for e in c["env"]:
            obs.append(Obst(c["name"], e["type"], e))
    for q in D["data"]["plates"]:
        x = q["xDir"]; y = q["yDir"]; n = cross(x, y)
        obs.append(Obst(q["name"], "plate", {"o": q["origin"], "x": x, "y": y, "n": n, "t": float(q["t"]),
                                             "outline": flat(q["outline"]), "holes": [flat(h) for h in q["holes"]]}))
    for c in D["data"]["cyls"]:
        obs.append(Obst(c["name"], "cyl", c))
    for b in D["data"]["blocks"]:
        lo, hi = b["lo"], b["hi"]
        obs.append(Obst(b["name"], "box", {"c": [(lo[i] + hi[i]) / 2 for i in range(3)],
                                           "ax": [[1, 0, 0], [0, 1, 0], [0, 0, 1]], "h": [(hi[i] - lo[i]) / 2 for i in range(3)]}))
    for c in D["data"]["chains"]:
        obs.append(Obst(c["name"], "chain", {"x": float(c["x"]), "pts": [tuple(p) for p in c["pts"]]}))
    for s in D["data"]["testballs"]:
        obs.append(Obst(s["name"], "sphere", s))
    for h in D["data"]["hexs"]:
        ax = {"X": 0, "Y": 1, "Z": 2}[h["axis"]]
        p0 = list(h["c"]); p1 = list(h["c"]); p0[ax] = h["a0"]; p1[ax] = h["a1"]
        obs.append(Obst(h["name"], "cyl", {"p0": p0, "p1": p1, "r": 2.9}))
    return obs


OBS = build()


def own(h, o):
    """Препятствия, через которые вал проходит штатно (свои подшипники, колёса, звёздочки, сам вал)."""
    nm = o.name.lower()
    key = h["name"].replace("Hex shaft ", "").replace("Hex stub ", "").replace(" (5 mm)", "").lower()
    if o.name == h["name"]: return True
    if o.kind == "plate":
        return False
    return False


def mounted(h):
    """Детали, сидящие на этом валу: по совпадению оси (расстояние до оси < 0.5 мм, ось параллельна)."""
    ax = {"X": 0, "Y": 1, "Z": 2}[h["axis"]]
    c = h["c"]; res = set()
    for o in OBS:
        if o.kind == "cyl":
            p0, p1 = o.d["p0"], o.d["p1"]
            off = [i for i in range(3) if i != ax]
            if all(abs(p0[i] - c[i]) < 0.6 and abs(p1[i] - c[i]) < 0.6 for i in off):
                res.add(id(o))
    return res


def blocked(h, a0, a1, extra_ok=()):
    """Список препятствий, в которые упирается вал [a0, a1] (своё оборудование на оси пропускаем)."""
    ax = {"X": 0, "Y": 1, "Z": 2}[h["axis"]]
    mine = mounted(h)
    hits = {}
    lo, hi = min(a0, a1), max(a0, a1)
    o0, o1 = min(h["a0"], h["a1"]), max(h["a0"], h["a1"])
    t = lo
    while t <= hi + 1e-9:
        p = list(h["c"]); p[ax] = t
        inside_orig = o0 - 0.01 <= t <= o1 + 0.01
        if not inside_orig:
            for o in OBS:
                if id(o) in mine and o.kind == "cyl":
                    # своё на оси: мешает, только если это не вал и не подшипник этого вала
                    if "Hex shaft" in o.name or "Hex stub" in o.name:
                        continue
                    if not (o.name.startswith("Bearing") or o.name.startswith("Gecko") or "Sprocket" in o.name or "Gear" in o.name):
                        if o.hit(p, 0.0):
                            hits.setdefault(o.name, t)
                    continue
                if o.hit(p):
                    hits.setdefault(o.name, t)
        t += STEP
    return hits


if __name__ == "__main__" and "--long" not in sys.argv:
    for h in D["data"]["hexs"]:
        a0, a1 = sorted([h["a0"], h["a1"]])
        L0 = a1 - a0
        print(f"\n=== {h['name']}  [{a0:.1f} .. {a1:.1f}]  длина {L0:.1f}")
        for L in STD:
            if L < L0 - 0.01:
                continue
            ext = L - L0
            ok = []
            for k in range(int(ext / STEP) + 1):
                s = k * STEP
                b = blocked(h, a0 - s, a1 + (ext - s))
                if not b:
                    ok.append(s)
            if ok:
                print(f"  {L} мм: подходит, сдвиг влево {ok[0]:.1f}…{ok[-1]:.1f} мм (из {ext:.1f})")
            else:
                for s in (0, ext / 2, ext):
                    b = blocked(h, a0 - s, a1 + (ext - s))
                    print(f"  {L} мм, влево {s:.1f}: мешает {list(b.items())[:4]}")


def H(name):
    return next(h for h in D["data"]["hexs"] if h["name"].startswith(name))


def probe(name, a0, a1, r=RS, skip=()):
    h = H(name)
    ax = {"X": 0, "Y": 1, "Z": 2}[h["axis"]]
    out = {}
    t = a0
    while t <= a1:
        p = list(h["c"]); p[ax] = t
        for o in OBS:
            if o.name == h["name"] or any(s in o.name for s in skip):
                continue
            if o.hit(p, r):
                out.setdefault(o.name, [t, t])[1] = t
        t += 0.5
    return out


def composite(name, joints_ok_in_wheel=True, ext_max=40, nmax=3):
    """Длинный вал из 2–3 стандартных кусков: стык внутри колеса Gecko (по 9 мм с каждой стороны)
    или в свободном месте под муфту K06 (Ø13 × 40)."""
    h = H(name)
    a0, a1 = sorted([h["a0"], h["a1"]])
    L0 = a1 - a0
    wheels = []
    for o in OBS:
        if o.name.startswith("Gecko") and o.kind == "cyl" and abs(o.d["p0"][1] - h["c"][1]) < 0.6 and abs(o.d["p0"][2] - h["c"][2]) < 0.6:
            wheels.append(tuple(sorted([o.d["p0"][0], o.d["p1"][0]])))
    wheels.sort()
    res = []
    for n in range(2, nmax + 1):
        for combo in itertools.product(STD, repeat=n):
            Lt = sum(combo)
            if Lt < L0 or Lt > L0 + ext_max:
                continue
            ext = Lt - L0
            k = 0
            while k * 0.5 <= ext:
                s = k * 0.5; k += 1
                lo = a0 - s; hi = lo + Lt
                joints = list(itertools.accumulate(combo))[:-1]
                joints = [lo + j for j in joints]
                kinds = []
                good = True
                for j in joints:
                    inw = [w for w in wheels if w[0] + 9 <= j <= w[1] - 9]
                    if inw and joints_ok_in_wheel:
                        kinds.append("колесо")
                        continue
                    if probe_ok(h, j - 20, j + 20, 6.5):
                        kinds.append("муфта")
                        continue
                    good = False; break
                if not good:
                    continue
                if blocked(h, lo, hi):
                    continue
                res.append((n, combo, lo, hi, kinds))
    return wheels, res


def probe_ok(h, a0, a1, r):
    ax = {"X": 0, "Y": 1, "Z": 2}[h["axis"]]
    t = a0
    while t <= a1:
        p = list(h["c"]); p[ax] = t
        for o in OBS:
            if o.name == h["name"]: continue
            if o.hit(p, r): return False
        t += 1.0
    return True


if "--long" in sys.argv:
    names = [a for a in sys.argv if a.startswith("Hex")] or ["Hex shaft T1", "Hex shaft T2", "Hex shaft T3", "Hex shaft T4", "Hex shaft T5", "Hex shaft T6"]
    EXT = float(next((a.split("=")[1] for a in sys.argv if a.startswith("ext=")), 40))
    NM = int(next((a.split("=")[1] for a in sys.argv if a.startswith("n=")), 3))
    for nm in names:
        w, r = composite(nm, ext_max=EXT, nmax=NM)
        print("==", nm, "колёса:", w)
        seen = set()
        for n, combo, lo, hi, kinds in r:
            key = (combo, tuple(kinds))
            if key in seen: continue
            seen.add(key)
            print(f"   {combo} = {sum(combo)}  от {lo:.1f} до {hi:.1f}  стыки: {kinds}")
