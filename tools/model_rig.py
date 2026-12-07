"""
Works out how a mission model moves: which of its parts hold together and
where the rest turn (used by bake_models.py).

Every part is a node. Parts lock together where a stud sits in another part,
where an axle sits in an axle hole, or where they share two pin/axle lines that
are not one line. What is left are rigid clusters joined by single lines: the
hinges. A model's rig (tools/models_rig.json) names the clusters that should
move, by any part inside them; every other hinge is locked, so the rest is one
base. All coordinates: the model file's (LDraw axes, LDU).
"""
import math

LINE = 1.0  # LDU: two segments on one line
PAR = 1e-3


def _norm(v):
    n = math.sqrt(sum(c * c for c in v)) or 1.0
    return [c / n for c in v]


def _dot(a, b):
    return sum(a[i] * b[i] for i in range(3))


def _proj(p, o, d):
    return _dot([p[i] - o[i] for i in range(3)], d)


def _dist(p, o, d):
    t = _proj(p, o, d)
    return math.sqrt(sum((p[i] - o[i] - d[i] * t) ** 2 for i in range(3)))


def same_line(l1, l2):
    (p1, d1), (p2, d2) = l1, l2
    return abs(abs(_dot(d1, d2)) - 1) < PAR and _dist(p2, p1, d1) < LINE


class Part:
    def __init__(self, path, ref, conns, hulls):
        self.path = path
        self.ref = ref
        self.conns = conns  # (kind, gender, a, b)
        self.hulls = hulls  # list of point lists
        self.boxes = []
        for h in hulls:
            lo = [min(p[i] for p in h) for i in range(3)]
            hi = [max(p[i] for p in h) for i in range(3)]
            self.boxes.append((lo, hi))


class DSU:
    """Union-find; parts given a label (a piece name) never join parts with another label."""

    def __init__(self, n, labels=None):
        self.p = list(range(n))
        self.label = dict(labels or {})

    def find(self, a):
        while self.p[a] != a:
            self.p[a] = self.p[self.p[a]]
            a = self.p[a]
        return a

    def union(self, a, b):
        a, b = self.find(a), self.find(b)
        if a == b:
            return False
        la, lb = self.label.get(a), self.label.get(b)
        if la is not None and lb is not None and la != lb:
            return False
        lo, hi = min(a, b), max(a, b)
        self.p[hi] = lo
        if la is not None or lb is not None:
            self.label[lo] = la if la is not None else lb
        return True


def links(parts):
    """
    (i, j, turns, line, where) for each male pin/axle of part i inside a hole of
    part j, and (i, j, False, None, where) for each stud of i inside part j.
    """
    out = []
    females = []
    for j, q in enumerate(parts):
        for k, g, c, e in q.conns:
            if g == "f" and k in "pa":
                females.append((j, k, c, _norm([e[t] - c[t] for t in range(3)]), e))
    for i, p in enumerate(parts):
        for kind, gender, a, b in p.conns:
            if gender != "m":
                continue
            d = _norm([b[t] - a[t] for t in range(3)])
            if kind == "s":
                # The stud's top, a little inside whatever sits on it.
                tip = [b[t] - d[t] * 1.5 for t in range(3)]
                tip2 = [a[t] + d[t] * 1.5 for t in range(3)]
                for j, q in enumerate(parts):
                    if j == i:
                        continue
                    for lo, hi in q.boxes:
                        if any(all(lo[t] + 0.5 < pt[t] < hi[t] - 0.5 for t in range(3)) for pt in (tip, tip2)):
                            out.append((i, j, False, None, tip))
                            break
                continue
            for j, k2, c, d2, e in females:
                if j == i or (kind == "p" and k2 == "a"):
                    continue
                if abs(abs(_dot(d, d2)) - 1) > PAR or _dist(c, a, d) > LINE:
                    continue
                t0, t1 = sorted((_proj(c, a, d), _proj(e, a, d)))
                m1 = _proj(b, a, d)
                ov0, ov1 = max(t0, min(0, m1)), min(t1, max(0, m1))
                if ov1 - ov0 < 2:
                    continue
                mid = [a[t] + d[t] * (ov0 + ov1) / 2 for t in range(3)]
                out.append((i, j, not (kind == "a" and k2 == "a"), (a, d), mid))
    return out


def clusters(parts, ls, joined=(), labels=None):
    """
    Rigid clusters: DSU over parts. joined: extra pairs of part indices to weld;
    labels: {part index: piece name} for parts that must stay in that piece.
    """
    dsu = DSU(len(parts), labels)
    for i, j, turns, line, _ in ls:
        if not turns:
            dsu.union(i, j)
    for i, j in joined:
        dsu.union(i, j)
    # Pins: a pin alone turns in its holes; it goes with the part it sits in
    # first (its own cluster would be a loose crumb).
    while True:
        changed = False
        # Lines between each pair of clusters.
        pair_lines = {}
        for i, j, turns, line, _ in ls:
            if not turns:
                continue
            a, b = dsu.find(i), dsu.find(j)
            if a == b:
                continue
            key = (min(a, b), max(a, b))
            L = pair_lines.setdefault(key, [])
            if not any(same_line(line, m) for m in L):
                L.append(line)
        for (a, b), L in pair_lines.items():
            if len(L) > 1 and dsu.union(a, b):
                changed = True
        # A closed loop of hinges is a frame, not a mechanism: weld it.
        for a, b in loop_edges(list(pair_lines)):
            if dsu.union(a, b):
                changed = True
        if not changed:
            break
    sizes = {}
    for i in range(len(parts)):
        sizes.setdefault(dsu.find(i), []).append(i)
    # Pins and other crumbs (one part, only turning links) join their first neighbour.
    for root, members in list(sizes.items()):
        if len(members) == 1 and is_pin(parts[members[0]]):
            for i, j, turns, line, _ in ls:
                if i == members[0] and dsu.find(j) != root:
                    dsu.union(i, j)
                    break
    # Parts joined to nothing (held by clips, bars, friction in real life) go
    # with the part they overlap most.
    linked = {dsu.find(i) for i, j, *_ in ls} | {dsu.find(j) for i, j, *_ in ls}
    groups = {}
    for i in range(len(parts)):
        groups.setdefault(dsu.find(i), []).append(i)
    for root, members in groups.items():
        if root in linked:
            continue
        best, where = 0.0, None
        for i in members:
            for j, q in enumerate(parts):
                if dsu.find(j) == root:
                    continue
                v = overlap(parts[i].boxes, q.boxes)
                if v > best:
                    best, where = v, j
        if where is not None:
            dsu.union(members[0], where)
    return dsu


def overlap(boxes1, boxes2, grow=1.0):
    """Volume shared by two parts' boxes (grown a little, so touching counts)."""
    v = 0.0
    for lo1, hi1 in boxes1:
        for lo2, hi2 in boxes2:
            s = 1.0
            for t in range(3):
                d = min(hi1[t], hi2[t]) - max(lo1[t], lo2[t]) + 2 * grow
                if d <= 0:
                    s = 0
                    break
                s *= d
            v += s
    return v


def loop_edges(edges):
    """The edges that lie on a cycle (all but the bridges) of an undirected graph."""
    adj = {}
    for k, (a, b) in enumerate(edges):
        adj.setdefault(a, []).append((b, k))
        adj.setdefault(b, []).append((a, k))
    disc, low, bridges = {}, {}, set()
    t = [0]
    for s in adj:
        if s in disc:
            continue
        stack = [(s, -1, iter(adj[s]))]
        disc[s] = low[s] = t[0]
        t[0] += 1
        while stack:
            v, pe, it = stack[-1]
            for w, k in it:
                if k == pe:
                    continue
                if w in disc:
                    low[v] = min(low[v], disc[w])
                else:
                    disc[w] = low[w] = t[0]
                    t[0] += 1
                    stack.append((w, k, iter(adj[w])))
                    break
            else:
                stack.pop()
                if stack:
                    u = stack[-1][0]
                    low[u] = min(low[u], low[v])
                    if low[v] > disc[u]:
                        bridges.add(pe)
    return [e for k, e in enumerate(edges) if k not in bridges]


def is_pin(p):
    return any(k in "pa" and g == "m" for k, g, *_ in p.conns)


def hinges(parts, ls, dsu):
    """{(cluster a, cluster b): [(line, where)]} for clusters joined by one line."""
    out = {}
    for i, j, turns, line, mid in ls:
        if not turns:
            continue
        a, b = dsu.find(i), dsu.find(j)
        if a == b:
            continue
        out.setdefault((min(a, b), max(a, b)), []).append((line, mid))
    return out


def rig(parts, spec):
    """
    The model's pieces: {piece name: [part indices]} ("base" holds the rest) and
    joints between pieces. spec: {"pieces": {name: [part path, ...]},
    "join": [[path, path], ...]} - a piece is the clusters holding those parts.
    """
    by_path = {p.path: i for i, p in enumerate(parts)}

    def find_path(path):
        if path in by_path:
            return by_path[path]
        for i, p in enumerate(parts):
            if p.path.startswith(path + "/"):
                return i
        raise KeyError(f"no part at {path}")

    ls = links(parts)
    joined = [(find_path(a), find_path(b)) for a, b in spec.get("join", [])]
    # Parts named in the spec (and everything under a submodel path) keep to their piece.
    labels = {}
    named = dict(spec.get("pieces", {}))
    if "base" in spec:
        named["base"] = spec["base"]
    for name, paths in named.items():
        for path in paths:
            for i, p in enumerate(parts):
                if p.path == path or p.path.startswith(path + "/"):
                    labels[i] = name
    dsu = clusters(parts, ls, joined, labels)
    owner = {}
    for i, name in labels.items():
        owner[dsu.find(i)] = name
    for name, paths in spec.get("pieces", {}).items():
        for path in paths:
            owner.setdefault(dsu.find(find_path(path)), name)
    pieces = {"base": []}
    for i in range(len(parts)):
        pieces.setdefault(owner.get(dsu.find(i), "base"), []).append(i)
    piece_of = {i: n for n, idx in pieces.items() for i in idx}
    joints = []
    pair = {}
    for i, j, turns, line, mid in ls:
        a, b = piece_of[i], piece_of[j]
        if a == b:
            continue
        key = tuple(sorted((a, b)))
        pair.setdefault(key, []).append((turns, line, mid))
    # "hinge": {piece: pin path} - the piece turns on that pin's line, whatever
    # else touches the piece it hangs on.
    forced = {}
    for name, path in spec.get("hinge", {}).items():
        part = parts[find_path(path)]
        seg = next((c for c in part.conns if c[1] == "m" and c[0] in "pa"), None)
        if seg is None:
            raise KeyError(f"{path} is no pin or axle")
        _, _, a, b = seg
        forced[name] = ((a, _norm([b[t] - a[t] for t in range(3)])), [(a[t] + b[t]) / 2 for t in range(3)])
    for (a, b), L in sorted(pair.items()):
        # The hinge is forced between a piece and what it hangs on ("on", default the base).
        f = None
        for piece, other in ((a, b), (b, a)):
            if piece in forced and spec.get("on", {}).get(piece, "base") == other:
                f = forced[piece]
        if f is not None:
            (o, d), mid = f
            joints.append({"a": a, "b": b, "kind": "revolute", "anchor": [round(v, 2) for v in mid],
                           "axis": [round(v, 4) for v in d]})
            continue
        lines = []
        for turns, line, mid in L:
            if line is not None and not any(same_line(line, m[0]) for m in lines):
                lines.append((line, []))
            if line is not None:
                next(m for m in lines if same_line(line, m[0]))[1].append(mid)
        ok = all(t for t, *_ in L) and len(lines) == 1
        if ok:
            (o, d), mids = lines[0]
            anchor = [sum(m[t] for m in mids) / len(mids) for t in range(3)]
            joints.append({"a": a, "b": b, "kind": "revolute", "anchor": [round(v, 2) for v in anchor],
                           "axis": [round(v, 4) for v in d]})
        else:
            joints.append({"a": a, "b": b, "kind": "rigid", "lines": len(lines),
                           "locks": sum(1 for t, *_ in L if not t)})
    return pieces, joints, dsu, ls
