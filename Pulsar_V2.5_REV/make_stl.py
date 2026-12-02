"""Генератор STL для новых печатных деталей K01–K06 (Pulsar V2.5, версия под стартер-кит REV).
Запуск: python make_stl.py  -> папка stl/ рядом со скриптом. Только стандартная библиотека Python.
Все размеры в мм.
"""
import math, os, struct

N = 96  # точек по окружности (кратно 6, чтобы попасть в вершины шестигранника)


def circle(r):
    return [(r * math.cos(2 * math.pi * i / N), r * math.sin(2 * math.pi * i / N)) for i in range(N)]


def hexagon(af):
    """Шестигранник «под ключ» af, вершины на углах 0°, 60°, ... Точки на тех же углах, что и у circle()."""
    a = af / 2
    pts = []
    for i in range(N):
        t = 2 * math.pi * i / N
        loc = (t % (math.pi / 3)) - math.pi / 6
        r = a / math.cos(loc)
        pts.append((r * math.cos(t), r * math.sin(t)))
    return pts


def solid(segments):
    """segments: [(z0, z1, outer_pts, inner_pts)] снизу вверх, внешний контур у всех одинаковый."""
    tris = []

    def quad(a, b, c, d):  # a,b,c,d против часовой, если смотреть снаружи
        tris.append((a, b, c))
        tris.append((a, c, d))

    for z0, z1, out, inn in segments:
        for i in range(N):
            j = (i + 1) % N
            # внешняя стенка (нормаль наружу)
            quad((*out[i], z0), (*out[j], z0), (*out[j], z1), (*out[i], z1))
            # внутренняя стенка (нормаль внутрь отверстия)
            quad((*inn[j], z0), (*inn[i], z0), (*inn[i], z1), (*inn[j], z1))
    # нижний торец
    z0, _, out, inn = segments[0]
    for i in range(N):
        j = (i + 1) % N
        quad((*out[j], z0), (*out[i], z0), (*inn[i], z0), (*inn[j], z0))
    # верхний торец
    _, z1, out, inn = segments[-1]
    for i in range(N):
        j = (i + 1) % N
        quad((*out[i], z1), (*out[j], z1), (*inn[j], z1), (*inn[i], z1))
    # уступы между участками с разным отверстием
    for (a0, a1, _, ia), (b0, b1, _, ib) in zip(segments, segments[1:]):
        z = a1
        if ia is ib:
            continue
        # площадь: какой контур больше
        ra = sum(math.hypot(*p) for p in ia)
        rb = sum(math.hypot(*p) for p in ib)
        if ra > rb:  # снизу отверстие шире -> уступ смотрит вниз
            big, small, up = ia, ib, False
        else:
            big, small, up = ib, ia, True
        for i in range(N):
            j = (i + 1) % N
            if up:
                quad((*big[i], z), (*big[j], z), (*small[j], z), (*small[i], z))
            else:
                quad((*big[j], z), (*big[i], z), (*small[i], z), (*small[j], z))
    return tris


def save(name, tris, folder):
    path = os.path.join(folder, name)
    with open(path, "wb") as f:
        f.write(name.encode("ascii")[:80].ljust(80, b" "))
        f.write(struct.pack("<I", len(tris)))
        for a, b, c in tris:
            ux, uy, uz = (b[k] - a[k] for k in range(3))
            vx, vy, vz = (c[k] - a[k] for k in range(3))
            n = (uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
            l = math.sqrt(sum(x * x for x in n)) or 1.0
            f.write(struct.pack("<3f", *(x / l for x in n)))
            for p in (a, b, c):
                f.write(struct.pack("<3f", *p))
            f.write(b"\0\0")
    vol = sum(
        (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6
        for a, b, c in tris
    )
    print(f"{name:32s} треугольников {len(tris):5d}  объём {vol:8.1f} мм3")
    assert vol > 0, "неправильная ориентация"


def spacer(L, od=10.0, bore=3.4, nut_af=5.75, nut_depth=4.3):
    """Распорка с шестигранными гнёздами под гайку M3 nyloc в обоих торцах."""
    o, b, h = circle(od / 2), circle(bore / 2), hexagon(nut_af)
    return solid([(0, nut_depth, o, h), (nut_depth, L - nut_depth, o, b), (L - nut_depth, L, o, h)])


def ring(od, idia, t):
    return solid([(0, t, circle(od / 2), circle(idia / 2))])


def coupler(L=36.0, od=12.0, hex_af=5.15):
    return solid([(0, L, circle(od / 2), hexagon(hex_af))])


if __name__ == "__main__":
    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "stl")
    os.makedirs(out, exist_ok=True)
    save("K01_raspork_60mm_x6.stl", spacer(60.0), out)
    save("K02_raspork_67mm_x6.stl", spacer(67.0), out)
    save("K03_shaiba_9x3.4x1.5_x50.stl", ring(9.0, 3.4, 1.5), out)
    save("K04_prostavka_6.8x3.4x2_x2.stl", ring(6.8, 3.4, 2.0), out)
    save("K05_vtulka_osi_5x3.4x20_x1.stl", ring(5.0, 3.4, 20.0), out)
    save("K06_mufta_vala_hex5_36mm_x2.stl", coupler(), out)
