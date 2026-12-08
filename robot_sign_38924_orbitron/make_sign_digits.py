"""Двусторонняя табличка 245x80x2 c цифрами 38924 шрифтом Cyberform.
Карманы 0.6 мм на обеих гранях (на красной грани цифры зеркальны -> читаются после переворота),
белые вставки цифр. Запуск: python -I make_sign_digits.py <pylib> <font.otf> <outdir>"""
import sys, os, math, json
sys.path.insert(0, sys.argv[1])
FONT, OUT = sys.argv[2], sys.argv[3]
os.makedirs(OUT, exist_ok=True)
import numpy as np
from fontTools.ttLib import TTFont
from fontTools.pens.basePen import BasePen
from shapely.geometry import Polygon, box
from shapely import affinity
from shapely.ops import unary_union
import manifold3d as mf
import trimesh

W, H, T, R = 245.0, 80.0, 2.0, 3.0
SPLIT = 1.0          # красный 0..1, синий 1..2
DEPTH = 0.6          # глубина кармана
CLR = 0.1            # зазор вставки на сторону
DIGIT_H = 57.0       # высота цифр
WIN_W, WIN_H = 235.0, 70.0
MARGIN = 6.0
TEXT = "38924"


class FlatPen(BasePen):
    def __init__(self, gs):
        super().__init__(gs); self.rings = []; self.cur = []
    def _moveTo(self, p): self.cur = [p]
    def _lineTo(self, p): self.cur.append(p)
    def _curveToOne(self, p1, p2, p3):
        p0 = self.cur[-1]
        for i in range(1, 13):
            t = i / 12; u = 1 - t
            self.cur.append((u**3*p0[0]+3*u*u*t*p1[0]+3*u*t*t*p2[0]+t**3*p3[0],
                             u**3*p0[1]+3*u*u*t*p1[1]+3*u*t*t*p2[1]+t**3*p3[1]))
    def _qCurveToOne(self, p1, p2):
        p0 = self.cur[-1]
        for i in range(1, 9):
            t = i / 8; u = 1 - t
            self.cur.append((u*u*p0[0]+2*u*t*p1[0]+t*t*p2[0], u*u*p0[1]+2*u*t*p1[1]+t*t*p2[1]))
    def _closePath(self):
        if len(self.cur) >= 3: self.rings.append(self.cur)
        self.cur = []
    _endPath = _closePath


font = TTFont(FONT); gs = font.getGlyphSet(); cmap = font.getBestCmap(); hmtx = font["hmtx"]
shapes, x = [], 0.0
for ch in TEXT:
    g = cmap[ord(ch)]; pen = FlatPen(gs); gs[g].draw(pen)
    geom = None
    for ring in pen.rings:                      # even-odd: XOR колец
        p = Polygon(ring).buffer(0)
        geom = p if geom is None else geom.symmetric_difference(p)
    shapes.append(affinity.translate(geom, x, 0)); x += hmtx[g][0]
text = unary_union(shapes)
minx, miny, maxx, maxy = text.bounds
s = DIGIT_H / (maxy - miny)
max_w = WIN_W - 2 * MARGIN
if (maxx - minx) * s > max_w:                   # если не влезает по ширине - сжать по X
    sx = max_w / ((maxx - minx) * s)
else:
    sx = 1.0
text = affinity.scale(text, s * sx, s, origin=(0, 0))
minx, miny, maxx, maxy = text.bounds
text = affinity.translate(text, W / 2 - (minx + maxx) / 2, H / 2 - (miny + maxy) / 2)
blue_txt = text                                                   # читается на синей (верхней) грани
red_txt = affinity.scale(text, -1, 1, origin=(W / 2, H / 2))      # зеркально: читается снизу после переворота

plate = box(R, R, W - R, H - R).buffer(R, quad_segs=8)


def cs(geom):
    rings = []
    for p in getattr(geom, "geoms", [geom]):
        rings.append(np.array(p.exterior.coords[:-1]))
        rings += [np.array(h.coords[:-1]) for h in p.interiors]
    return mf.CrossSection(rings, mf.FillRule.EvenOdd)


def slab(geom, z0, z1):
    return mf.Manifold.extrude(cs(geom), z1 - z0).translate((0, 0, z0))


def save(m, name):
    me = m.to_mesh()
    tm = trimesh.Trimesh(me.vert_properties[:, :3], me.tri_verts, process=True)
    tm.export(os.path.join(OUT, name))
    return {"file": name, "watertight": bool(tm.is_watertight), "volume_mm3": round(float(tm.volume), 1),
            "size": [round(float(v), 2) for v in tm.extents], "z": [round(float(tm.bounds[0][2]), 2), round(float(tm.bounds[1][2]), 2)]}


body = slab(plate, 0, T) - slab(red_txt, -1, DEPTH) - slab(blue_txt, T - DEPTH, T + 1)
red = body ^ slab(plate.buffer(1), -1, SPLIT)
blue = body ^ slab(plate.buffer(1), SPLIT, T + 1)
dig_red = slab(red_txt, 0, DEPTH)
dig_blue = slab(blue_txt, T - DEPTH, T)
insert = affinity.scale(blue_txt.buffer(-CLR, join_style=2), -1, 1, origin=(W / 2, H / 2))  # лицом вниз -> зеркально
ins = slab(insert, 0, DEPTH)

rep = [save(body, "sign_38924_FULL_body_with_pockets.stl"),
       save(red, "sign_38924_part1_RED_z0-1.stl"),
       save(blue, "sign_38924_part2_BLUE_z1-2.stl"),
       save(dig_red, "sign_38924_part3_WHITE_digits_red_side.stl"),
       save(dig_blue, "sign_38924_part4_WHITE_digits_blue_side.stl"),
       save(ins, "sign_38924_WHITE_digit_insert_print_x2.stl")]

b = blue_txt.bounds
info = {"digit_box_mm": [round(b[2] - b[0], 2), round(b[3] - b[1], 2)], "x_squeeze": round(sx, 3),
        "margin_to_window_x": round((WIN_W - (b[2] - b[0])) / 2, 2), "margin_to_window_y": round((WIN_H - (b[3] - b[1])) / 2, 2),
        "lost_area_pct_features_under_0.9mm": round(100 * (1 - blue_txt.buffer(-0.45).buffer(0.45).area / blue_txt.area), 2),
        "files": rep}
print(json.dumps(info, ensure_ascii=False, indent=1))

# превью SVG
def path(geom, fill):
    d = ""
    for p in getattr(geom, "geoms", [geom]):
        for r in [p.exterior] + list(p.interiors):
            d += "M" + " L".join(f"{x:.2f},{H - y:.2f}" for x, y in r.coords) + "Z "
    return f'<path d="{d}" fill="{fill}" fill-rule="evenodd"/>'
svg = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="-5 -5 {W + 10} {2 * H + 25}" width="1000">',
       '<rect x="-5" y="-5" width="2000" height="2000" fill="#eee"/>',
       path(plate, "#0033a0"), path(blue_txt, "#fff"),
       f'<rect x="{(W - WIN_W) / 2}" y="{(H - WIN_H) / 2}" width="{WIN_W}" height="{WIN_H}" fill="none" stroke="#ff0" stroke-width="0.4" stroke-dasharray="2 2"/>',
       f'<g transform="translate(0,{H + 15})">', path(plate, "#c8102e"),
       path(affinity.scale(red_txt, -1, 1, origin=(W / 2, H / 2)), "#fff"), "</g></svg>"]
open(os.path.join(OUT, "preview.svg"), "w").write("\n".join(svg))
