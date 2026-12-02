"""Делает Pulsar V2.5 (версия под FTC Starter Kit V3.1 REV-45-3529) из Pulsar_V2.4_Manual.pdf.
Запуск: python make_manual.py [путь к V2.4.pdf]
"""
import math, re, sys, os
import pymupdf

SRC = sys.argv[1] if len(sys.argv) > 1 else r"C:\Users\erasy\Downloads\Pulsar_V2.4_Manual.pdf"
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "Pulsar_V2.5_REV_kit_Manual.pdf")

FD = r"C:\Windows\Fonts"
FONTS = {
    "r": os.path.join(FD, "segoeui.ttf"),
    "b": os.path.join(FD, "segoeuib.ttf"),
    "sb": os.path.join(FD, "seguisb.ttf"),
    "k": os.path.join(FD, "seguibl.ttf"),
    "sym": os.path.join(FD, "seguisym.ttf"),
}
FOBJ = {k: pymupdf.Font(fontfile=v) for k, v in FONTS.items()}
FMAP = {"SegoeUI": "r", "SegoeUI-Bold": "b", "SegoeUI-Semibold": "sb", "SegoeUIBlack": "k", "SegoeUISymbol": "sym"}
MM = 72 / 25.4
INK = (0.0667, 0.0667, 0.0667)
GRAY = (0.6, 0.6, 0.6)
YEL = (1.0, 0.8314, 0.0)
PURPLE = (0.4157, 0.2039, 0.8392)
ORANGE = (0.93, 0.42, 0.0)
ORANGE_BG = (1.0, 0.95, 0.88)
GREEN = (0.1176, 0.6196, 0.2)
GREEN_BG = (0.9333, 0.9765, 0.9333)
L, R = 31.5, 564.0  # поля страницы

doc = pymupdf.open(SRC)
assert doc.page_count == 106, doc.page_count
NEW_TOTAL = 109
UNMATCHED = []


def rgb(c):
    return ((c >> 16) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255)


def tw(text, f, size):
    return FOBJ[f].text_length(text, fontsize=size)


def put(page, x, y, text, f="r", size=10, color=INK, align="l"):
    """Текст с базовой линией y."""
    if align == "r":
        x -= tw(text, f, size)
    elif align == "c":
        x -= tw(text, f, size) / 2
    page.insert_text((x, y), text, fontname="F" + f, fontfile=FONTS[f], fontsize=size, color=color)
    return x + tw(text, f, size)


def wrap(text, f, size, width):
    out, cur = [], ""
    for word in text.split(" "):
        t = (cur + " " + word).strip() if cur else word
        if tw(t, f, size) <= width or not cur:
            cur = t
        else:
            out.append(cur)
            cur = word
    if cur:
        out.append(cur)
    return out


def para(page, x, y, text, width, f="r", size=10, color=INK, lh=None, indent=0):
    """Абзац; поддерживает **жирный** целыми словами-фрагментами. Возвращает y после абзаца."""
    lh = lh or size * 1.38
    parts = re.split(r"(\*\*.+?\*\*)", text)
    words = []
    for p in parts:
        bold = p.startswith("**")
        p = p.strip("*") if bold else p
        for w in p.split(" "):
            if w:
                words.append((w, "b" if bold and f == "r" else ("k" if bold else f)))
    line, lw, first = [], 0, True
    lines = []
    for w, ff in words:
        wl = tw(w + " ", ff, size)
        avail = width - (0 if first else indent)
        if line and lw + tw(w, ff, size) > avail:
            lines.append((line, first))
            line, lw, first = [], 0, False
        line.append((w, ff))
        lw += wl
    if line:
        lines.append((line, first))
    for ln, fst in lines:
        cx = x + (0 if fst else indent)
        for k, (w, ff) in enumerate(ln):
            nxt = ln[k + 1][0] if k + 1 < len(ln) else ""
            sep = "" if nxt[:1] in ".,:;!?)" else " "
            cx = put(page, cx, y, w + sep, ff, size, color)
        y += lh
    return y


# ---------------------------------------------------------------- поиск/замена текста в спанах
def spans(page):
    for b in page.get_text("dict")["blocks"]:
        if b["type"] != 0:
            continue
        for l in b["lines"]:
            for s in l["spans"]:
                yield s


def replace_spans(page, subs, maxx=R, record=True):
    """subs: [(old, new)]; заменяет подстроки внутри спанов, сохраняя шрифт/размер/цвет."""
    todo = []
    used = set()
    for s in spans(page):
        t = s["text"]
        nt = t
        for i, (o, n) in enumerate(subs):
            if o in nt:
                nt = nt.replace(o, n)
                used.add(i)
        if nt != t:
            todo.append((s, nt))
    if record:
        for i, (o, n) in enumerate(subs):
            if i not in used:
                UNMATCHED.append((page.number, o))
    if not todo:
        return
    for s, _ in todo:
        x0, y0, x1, y1 = s["bbox"]
        h = y1 - y0
        page.add_redact_annot(pymupdf.Rect(x0 + 0.6, y0 + h * 0.3, x1 - 0.6, y1 - h * 0.3), fill=False)
    page.apply_redactions(images=0, graphics=0, text=0)
    for s, nt in todo:
        f = FMAP.get(s["font"].split("+")[-1], "r")
        size = s["size"]
        ox, oy = s["origin"]
        while ox + tw(nt, f, size) > maxx and size > s["size"] * 0.72:
            size -= 0.2
        put(page, ox, oy, nt, f, size, rgb(s["color"]))


def wipe(page, rect, fill=(1, 1, 1)):
    """Убрать текст в прямоугольнике и закрасить."""
    page.add_redact_annot(rect, fill=False)
    page.apply_redactions(images=0, graphics=0, text=0)
    page.draw_rect(rect, color=None, fill=fill, width=0)


# ---------------------------------------------------------------- рисунки крепежа (натуральная величина)
def draw_letter(page, cx, cy, letter):
    page.draw_circle((cx, cy), 7.5, color=INK, fill=YEL, width=0.6)
    put(page, cx, cy + 3.3, letter, "k", 9, INK, "c")


def draw_screw(page, x, cy, length_mm, head="cap"):
    hw, hh, sh = 3.0 * MM, 5.5 * MM, 3.0 * MM
    if head == "cap":
        page.draw_rect(pymupdf.Rect(x, cy - hh / 2, x + hw, cy + hh / 2), color=INK, fill=GRAY, width=0.5)
        x0 = x + hw
    else:  # потай: длина считается вместе с головкой
        page.draw_polyline([(x, cy - hh / 2), (x + 1.7 * MM, cy - sh / 2), (x + 1.7 * MM, cy + sh / 2), (x, cy + hh / 2), (x, cy - hh / 2)],
                           color=INK, fill=GRAY, width=0.5)
        x0 = x + 1.7 * MM
        length_mm -= 1.7
    x1 = x0 + length_mm * MM
    page.draw_rect(pymupdf.Rect(x0, cy - sh / 2, x1, cy + sh / 2), color=INK, fill=(0.8, 0.8, 0.8), width=0.5)
    thread = length_mm if length_mm <= 30 else 18
    t = x1 - thread * MM + 0.7
    while t < x1 - 0.8:
        page.draw_line((t, cy - sh / 2 + 0.3), (t + 1.2, cy + sh / 2 - 0.3), color=(0.333, 0.333, 0.333), width=0.45)
        t += 0.75 * MM
    return x1


def draw_nut(page, x, cy):
    r = 5.5 * MM / math.sqrt(3)  # по углам
    pts = [(x + r + r * math.cos(math.radians(a)), cy + r * math.sin(math.radians(a))) for a in range(0, 361, 60)]
    page.draw_polyline(pts, color=INK, fill=(0.733, 0.733, 0.733), width=0.5)
    page.draw_circle((x + r, cy), 1.5 * MM, color=(0.1216, 0.3725, 0.8196), fill=(1, 1, 1), width=1.0)
    return x + 2 * r


def draw_washer(page, x, cy, od, idia=3.4, fill=(0.98, 0.75, 0.45)):
    r = od / 2 * MM
    page.draw_circle((x + r, cy), r, color=INK, fill=fill, width=0.5)
    page.draw_circle((x + r, cy), idia / 2 * MM, color=INK, fill=(1, 1, 1), width=0.4)
    return x + 2 * r


def draw_sleeve(page, x, cy, length_mm, od=5.0):
    h = od * MM
    page.draw_rect(pymupdf.Rect(x, cy - h / 2, x + length_mm * MM, cy + h / 2), color=INK, fill=(0.98, 0.75, 0.45), width=0.5)
    return x + length_mm * MM


def art_w(it, cap):
    kind = it[2]
    if kind in ("screw", "csk"):
        return (3.0 if kind == "screw" else 0) * MM + it[3] * MM
    if kind == "nut":
        return 2 * 5.5 * MM / math.sqrt(3)
    if kind == "washer":
        return min(it[3] * MM, cap)
    if kind == "sleeve":
        return it[3] * MM
    return -6


def item_w(it, cap, lsize=8.6):
    lead = 52 if (it[0] is not None) else 0
    return lead + art_w(it, cap) + 7 + tw(it[-1], "b", lsize) + 12


def draw_item(page, x, cy, it, cap=40, lsize=8.6):
    letter, cnt, kind = it[0], it[1], it[2]
    if letter:
        draw_letter(page, x + 7.5, cy, letter)
    if letter is not None and cnt:
        put(page, x + 20.6, cy + 4, f"×{cnt}", "k", 11, INK)
    ax = x + (52 if letter is not None else 0)
    if kind == "screw":
        end = draw_screw(page, ax, cy, it[3])
    elif kind == "csk":
        end = draw_screw(page, ax, cy, it[3], head="csk")
    elif kind == "nut":
        end = draw_nut(page, ax, cy)
    elif kind == "washer":
        end = draw_washer(page, ax, cy, min(it[3], cap / MM))
    elif kind == "sleeve":
        end = draw_sleeve(page, ax, cy, it[3])
    else:
        end = ax - 6
    put(page, end + 7, cy + 3, it[-1], "b", lsize, INK)


def badge(page, x1, y0, text="ЗАМЕНА · кит REV"):
    w = tw(text, "k", 7.2) + 12
    rc = pymupdf.Rect(x1 - w, y0, x1, y0 + 13)
    page.draw_rect(rc, color=(1, 1, 1), fill=ORANGE, width=1.0, radius=0.3)
    put(page, rc.x0 + w / 2, y0 + 9.4, text, "k", 7.2, (1, 1, 1), "c")
    return rc


def find_screw_frame(page, contains=None):
    yel = [d["rect"] for d in page.get_drawings() if d.get("fill") and all(abs(a - b) < 0.02 for a, b in zip(d["fill"], YEL))]
    for d in page.get_drawings():
        r = d["rect"]
        c = d.get("color")
        if d["type"] == "s" and c and abs(c[0] - 0.6) < 0.02 and r.width > 500 and 18 < r.height < 120:
            if contains is not None:
                if r.contains(pymupdf.Point(*contains)):
                    return r
            elif any(r.contains(y) for y in yel):
                return r
    raise RuntimeError(f"нет рамки винтов на стр. {page.number + 1}")


def rebuild_frame(page, items, contains=None, mark=True, rows=None):
    fr = find_screw_frame(page, contains)
    wipe(page, pymupdf.Rect(fr.x0 - 1.5, fr.y0 - 1.2, fr.x1 + 1.5, fr.y1 + 2.5))
    page.draw_rect(fr, color=GRAY, fill=None, width=0.75, radius=min(0.4, 4.0 / fr.height))
    n = len(items)
    rows = rows or max(1, min(n, round((fr.height - 3) / 22.5)))
    per = math.ceil(n / rows)
    cap = (fr.height - 5) if rows == 1 else 21
    avail = fr.x1 - fr.x0 - 12
    for r_ in range(rows):
        row = items[r_ * per:(r_ + 1) * per]
        if not row:
            continue
        cy = fr.y0 + 12.8 + r_ * 22.5 if rows > 1 else fr.y0 + fr.height / 2
        lsize = 8.6
        while sum(item_w(it, cap, lsize) for it in row) > avail and lsize > 6.4:
            lsize -= 0.2
        ws = [item_w(it, cap, lsize) for it in row]
        gap = min(40, max(0, (avail - sum(ws)) / max(1, len(row))))
        x = fr.x0 + 6
        for it, w in zip(row, ws):
            draw_item(page, x, cy, it, cap, lsize)
            x += w + gap
    if mark:
        badge(page, fr.x1 - 8, fr.y0 - 7.5)
    return fr


def parts_note(page, text, frame_index=0, size=8.2):
    """Оранжевая заметка в свободной правой части голубой рамки деталей."""
    frames = [d["rect"] for d in page.get_drawings()
              if d.get("fill") and all(abs(a - b) < 0.02 for a, b in zip(d["fill"], (0.9176, 0.949, 1.0))) and d["rect"].width > 400]
    fr = sorted(frames, key=lambda r: r.y0)[frame_index]
    used = fr.x0
    for b in page.get_text("dict")["blocks"]:
        bb = pymupdf.Rect(b["bbox"])
        if fr.contains(bb):
            used = max(used, bb.x1)
    x0 = max(used + 14, fr.x0 + 150)
    box = pymupdf.Rect(x0, fr.y0 + 5, fr.x1 - 6, fr.y1 - 5)
    page.draw_rect(box, color=ORANGE, fill=ORANGE_BG, width=1.0, radius=0.08)
    lines = wrap(text, "sb", size, box.width - 14)
    while len(lines) * size * 1.25 > box.height - 6 and size > 6:
        size -= 0.3
        lines = wrap(text, "sb", size, box.width - 14)
    y = box.y0 + (box.height - len(lines) * size * 1.25) / 2 + size
    for ln in lines:
        put(page, box.x0 + 7, y, ln, "sb", size, (0.35, 0.18, 0.0))
        y += size * 1.25


def rewrite_steps(page, lines, check):
    """Переписать блок «1. … 2. …» и строку проверки внизу страницы."""
    ss = [s for s in spans(page) if s["font"].endswith("Semibold") and abs(s["size"] - 10.6) < 0.3 and s["bbox"][1] > 500]
    top = min(s["bbox"][1] for s in ss)
    chk = [d["rect"] for d in page.get_drawings()
           if d.get("fill") and all(abs(a - b) < 0.02 for a, b in zip(d["fill"], GREEN_BG)) and d["rect"].y0 > top]
    bottom = max(r.y1 for r in chk)
    wipe(page, pymupdf.Rect(L - 0.5, top - 0.5, R + 0.5, bottom + 0.8))
    size, lh = 10.6, 15.0
    y = top + 11.2
    for i, t in enumerate(lines, 1):
        wl = wrap(t, "sb", size, R - L - 22)
        for j, w in enumerate(wl):
            put(page, 36.8 + (0 if j == 0 else 12.5), y, (f"{i}. " if j == 0 else "") + w, "sb", size, INK)
            y += lh
    y += 2
    page.draw_rect(pymupdf.Rect(L, y, R, y + 16.4), color=None, fill=GREEN_BG, width=0)
    page.draw_rect(pymupdf.Rect(L, y, L + 3, y + 16.4), color=None, fill=GREEN, width=0)
    x = put(page, 39.8, y + 11.6, "✓", "sym", 9.5, GREEN)
    put(page, x + 2, y + 11.7, check, "r", 9.5, INK)
    assert y + 16.4 < 812, f"не влезло на стр. {page.number + 1}"


# ================================================================= ЗАМЕНЫ ПО ВСЕМУ ДОКУМЕНТУ
GLOBAL = [
    ("Pulsar V2.4 · Собираем робота по шагам", "Pulsar V2.5 (кит REV) · Собираем робота по шагам"),
    ("3 распорки 60 мм + 3 винта M3×75", "3 распорки K01 + 6 винтов M3×16"),
    ("3 распорки 67 мм + 3 винта M3×80", "3 распорки K02 + 6 винтов M3×16"),
    ("8 винтов M4×10 + гайки", "8 винтов M3×20 + шайбы K03 + гайки M3"),
    ("8 винтов M4×12 + гайки", "8 винтов M3×20 + шайбы K03 + гайки M3"),
    ("6 потайных винтов M3×10 сверху", "6 винтов M3×8 сверху, в цековки"),
    ("8 болтов M4×25 + гайки снизу", "8 винтов M3×35 + шайбы K03 + гайки"),
    ("M3×25 снизу", "M3×20 снизу"),
    ("9 × M3×12 + гайки", "9 × M3×16 + гайки"),
    ("винта M3×12 + гайки", "винта M3×16 + гайки"),
    ("6 винтов M3×12 снаружи", "6 винтов M3×8 снаружи"),
    ("винта M3×10", "винта M3×8"),
    ("болт M5 — ось", "винт M3 во втулке K05 — ось"),
    ("распорки 67 →", "распорки K02 →"),
    ("T07 → F4-06, 2 винта M3×12", "T07 → F4-06, 2 винта M3×8"),
    ("P10 → F4-07 + F4-08, 2 винта M3×12", "P10 → F4-07 + F4-08, 2 винта M3×16"),
    ("Распорка 60 мм", "Распорка K01"),
    ("M04-60", "K01 · 60 мм"),
    ("Распорка 67 мм", "Распорка K02"),
    ("M04-67", "K02 · 67 мм"),
    ("Зенкуй деку F4-05 и поставь мотор турели снизу", "Цековки в деке F4-05, мотор турели снизу"),
    ("Винт M4 и гайка с нейлоном.", "Винт M3×20, шайба K03 и гайка с нейлоном."),
    ("2 болта кольца", "2 винта кольца"),
    ("2 из этих болтов", "2 из этих винтов"),
    ("болты поставишь", "винты поставишь"),
    ("8 болтов", "8 винтов"),
    ("Два правых болта", "Два правых винта"),
]

# по страницам (номер в V2.4, с 1)
PAGE_SUBS = {
    1: [("Pulsar V2.4 — для билдеров", "Pulsar V2.5 — версия под стартер-кит REV")],
    2: [("Что за винты", "Что за винты — все из стартер-кита REV")],
    8: [("6 прутков,", "валы набора,")],
    9: [("P07–P09", "P07–P09, новые K01–K06 (стр. 12)")],
    13: [("Вкрути 6 винтов.", "Вкрути 6 винтов M3×8 — каждый не меньше 6 оборотов (стр. 3).")],
    14: [("Вкрути 6 винтов.", "Вкрути 6 винтов M3×8 — каждый не меньше 6 оборотов (стр. 3).")],
    21: [("двумя короткими винтами", "винтами A, под головки — проставки B (K04)")],
    26: [("Шайба M3", "Шайба K03"), ("Снизу поставь шайбу и вкрути", "Снизу поставь шайбу K03 и вкрути")],
    31: [("5. На деке F4-05 зенковать сверху 6 отверстий вокруг подшипника.",
          "5. На деке F4-05 сверху 6 цековок: сверло Ø7, глубина 2.5 мм, вокруг подшипника.")],
    49: [("Вал Hex 76 мм", "Вал Hex 75 мм"), ("ВАЛ 76", "REV-41-1347"), ("Вал 76 мм", "Вал 75 мм"),
         ("короткий вал 76 мм", "вал 75 мм из набора (резать не нужно)")],
    51: [("×12", "×8")],
    55: [("3. Вставь 8 винтов A сверху в боковые отверстия.", "3. Вставь 8 винтов A сверху в боковые отверстия, под головку — шайба C.")],
    59: [("1. Зенкуй сверху 6 маленьких отверстий вокруг отверстия подшипника (чтобы головки утонули).",
          "1. Сверху 6 цековок вокруг отверстия подшипника: сверло Ø7, глубина 2.5 мм."),
         ("4. Вкрути 6 потайных винтов A сверху.", "4. Вкрути 6 винтов A (M3×8) сверху, без большой силы."),
         ("Головки не выступают над декой.", "Головки утоплены (не выше 0.5 мм), шестерня T04 их не задевает.")],
    60: [("Шайба M3", "Шайба K03"), ("4. Сверху шайба и винт M3×8 в торец вала.", "4. Сверху шайба K03 (печать) и винт M3×8 в торец вала.")],
    62: [("2. Вставь 8 винтов A сверху через обойму.", "2. Вставь 8 винтов A сверху через обойму, под головку — шайба C."),
         ("4. Снизу накрути 8 гаек B.", "4. Снизу на каждый винт: шайба C и гайка B. Хвост не задевает затвор.")],
    63: [("винты A (M3×25)", "винты A (M3×20)"), ("винты B (M3×12)", "винты B (M3×16)")],
    70: [("1. Один держит 3 распорки 67 мм напротив отверстий внутренней пластины (кусочек скотча поможет).",
          "1. Сначала прикрути 3 распорки K02 к F4-03: винт M3×16 изнутри (из щели у стенки) в гайку K02.")],
    71: [("2. Вставь 8 винтов A снаружи в швеллер.", "2. Вставь 8 винтов A снаружи в швеллер, под головку — шайба C.")],
    81: [("2. Пропусти болт B (M5) через рычаг F4-12, кронштейн и боковину.",
          "2. Втулку D (K05) — в рычаг F4-12, кронштейн и боковину; винт B с шайбой E — сквозь втулку."),
         ("3. Накрути гайку C снаружи. Не перетягивай: рычаг должен качаться.",
          "3. Снаружи шайба E и гайка C. Втулка на 0.5 мм длиннее пакета — затягивай до упора.")],
    83: [("2. Закрепи скотчем 3 распорки 67 мм напротив отверстий правой внутренней пластины.",
          "2. Прикрути 3 распорки K02 к F4-04 винтами M3×16 изнутри, как в шаге 55.")],
    84: [("1. Вставь 8 винтов A снаружи в «ножки» боковины.", "1. Вставь 8 винтов A снаружи в «ножки» боковины, под головку — шайба C.")],
    103: [("2 винта M3×12", "2 винта M3×8")],
    105: [("2 винта M3×12", "2 винта M3×16"), ("3. Вкрути вместо них 2 винта A (M3×12).", "3. Вкрути вместо них 2 винта A (M3×16). Упёрся раньше, чем прижал, — шайба K03.")],
}

# рамки винтов: (буква, кол-во, вид, [длина], подпись)
S = lambda l, n, L_, lab=None: (l, n, "screw", L_, lab or f"M3×{L_}")
NUT = lambda l, n, lab="Гайка M3 nyloc": (l, n, "nut", lab)
K03 = lambda l, n: (l, n, "washer", 9.0, "Шайба K03")
FRAMES = {
    13: [S("A", 6, 8)], 14: [S("A", 6, 8)], 20: [S("A", 4, 8)], 22: [S("A", 4, 8)], 25: [S("A", 4, 8)],
    21: [S("A", 2, 8), ("B", 2, "washer", 6.8, "Проставка K04, 2 мм (печать)")],
    34: [S("A", 6, 16), NUT("B", 6, "Гайка M3 nyloc — уже в торцах K01")],
    36: [S("A", 6, 16), NUT("B", 6, "Гайка M3 nyloc — уже в торцах K01")],
    50: [S("A", 6, 8)],
    55: [S("A", 8, 20), NUT("B", 8), K03("C", 8)],
    59: [S("A", 6, 8, "M3×8 — в цековку Ø7 × 2.5 мм")],
    62: [S("A", 8, 35), NUT("B", 8), K03("C", 16)],
    63: [S("A", 2, 20), S("B", 9, 16), NUT("C", 9)],
    68: [S("A", 3, 16), NUT("B", 3)],
    71: [S("A", 8, 20), NUT("B", 8), K03("C", 8)],
    72: [S("A", 3, 16), (None, 0, "text", "Гайки уже сидят в распорках K02")],
    80: [S("A", 2, 16), NUT("B", 2)],
    81: [S("A", 2, 8), S("B", 1, 20, "M3×20 (или M3×35)"), NUT("C", 1), ("D", 1, "sleeve", 14, "Втулка K05"), K03("E", 2)],
    84: [S("A", 8, 20), NUT("B", 8), K03("C", 8)],
    85: [S("A", 3, 16), (None, 0, "text", "Гайки уже сидят в распорках K02")],
    92: [S("A", 2, 16), NUT("B", 2)],
    96: [S("A", 4, 8)], 100: [S("A", 4, 8)], 103: [S("A", 2, 8)], 105: [S("A", 2, 16)],
}

STEP_REWRITE = {
    34: ([
        "Заранее: в оба торца каждой распорки K01 вдави гайку B (всего 6 гаек на 3 распорки).",
        "Поставь пластину F4-03 на ребро.",
        "Со стороны подшипниковых бортиков (слева) вкрути 3 винта A сквозь пластину в распорки.",
        "Надень стенку F4-15 на распорки и вкрути ещё 3 винта A со стороны стенки.",
        "Затягивай до касания и ещё чуть-чуть: гайка в гнезде не крутится, ключ не нужен. На рисунке — старый длинный винт.",
    ], "Стенка стоит параллельно пластине: между ними везде 60 мм."),
    36: ([
        "Это зеркало шага со стенкой F4-15. Гайки B заранее вдави в торцы распорок K01.",
        "Вкрути 3 винта A справа (со стороны бортиков) сквозь пластину F4-04 в распорки.",
        "Надень стенку F4-16 (открытые вырезы — сверху) и вкрути 3 винта A со стороны стенки.",
        "Затяни до касания и ещё чуть-чуть.",
    ], "Стенка параллельна пластине. Вырезы под затвор смотрят вверх."),
    72: ([
        "Распорки K02 уже прикручены к пластине F4-03 в шаге 55 (по винту изнутри).",
        "Вкрути 3 винта A снаружи: сквозь боковину в гайку на наружном торце распорки.",
        "Не попадает — пошевели боковину, не дави на винт.",
        "Затяни до касания и ещё четверть оборота: не раздави распорку.",
    ], "Валы T5 и T6 крутятся свободно, пластины параллельны."),
    85: ([
        "Распорки K02 уже прикручены к пластине F4-04 в шаге 66.",
        "Вкрути 3 винта A снаружи: сквозь боковину в гайку на торце распорки.",
        "Задняя нижняя распорка справа ниже и ближе к переду, чем слева, — так задумано.",
        "Затяни и проверь все валы.",
    ], "Интейк крутится от мотора рукой свободно."),
}

NOTES = {  # (номер стр. V2.4, индекс голубой рамки, текст)
    21: (0, "ЗАМЕНА: качалок 41-1828 в наборе 2, а нужно 3. Для затвора возьми двойной рычаг 41-1820 из набора "
            "или пластиковую качалку из коробки серво; 2 отверстия в T16 досверли по месту Ø3.2."),
    33: (0, "ЗАМЕНА: коротких подшипников 41-1326 в наборе 24, а нужно 27. Здесь поставь 3 коротких + 3 длинных 41-1329. "
            "Длинная часть — внутрь; потом проверь, что колёса Gecko её не задевают."),
    43: (0, "Кит без докупки: вал T1 составной — 135 мм + 112.5 мм в муфте K06, на концах 2 стопорных кольца 41-1327 "
            "(стр. 14). Левый кусок с колёсами вставляй слева, правый — справа."),
    44: (0, "Кит без докупки: вал T2 составной — 135 мм + 128 мм в муфте K06, на концах 2 стопорных кольца 41-1327 "
            "(стр. 14). Стык не должен попасть под колесо."),
    51: (0, "ЗАМЕНА: 10T в наборе 8 шт. Цепи T2–T3 и T3–T4 ставь на 15T (41-1339, в наборе 4): по 2 на цепь, "
            "в той же плоскости. Остальные 8 звёздочек — 10T. Передача не меняется."),
    52: (0, "ЗАМЕНА: цепи T2–T3 и T3–T4 (на 15T) — на 5 звеньев длиннее, чем были бы на 10T. "
            "Замков в наборе 5 на 6 цепей: одну цепь соедини выжимкой REV-42-1442 без замка."),
}


# ================================================================= НОВЫЕ СТРАНИЦЫ
def page_frame(page, title, pno):
    put(page, L - 0.3, 33.9, "Pulsar V2.5 (кит REV) · Собираем робота по шагам", "r", 8.5, (0.4, 0.4, 0.4))
    page.draw_rect(pymupdf.Rect(L, 39.8, R, 40.5), color=None, fill=(0.733, 0.733, 0.733), width=0)
    put(page, L - 0.3, 64.5, title, "b", 18, INK)
    put(page, L - 0.3, 827.6, "Team Pulsar #38924", "r", 8, (0.467, 0.467, 0.467))
    put(page, R, 827.6, f"Стр. {pno} из {NEW_TOTAL}", "r", 8, (0.467, 0.467, 0.467), "r")


def table(page, x, y, widths, header, rows, size=8.6, hsize=8.8, pad=4, bold_first=True):
    """Таблица с переносами. Возвращает y низа."""
    def row_h(cells, f, sz):
        return max(len(wrap(str(c), "b" if (i == 0 and bold_first) or f == "b" else f, sz, w - 2 * pad))
                   for i, (c, w) in enumerate(zip(cells, widths))) * sz * 1.3 + 2 * pad

    h = row_h(header, "b", hsize)
    cx = x
    for w in widths:
        page.draw_rect(pymupdf.Rect(cx, y, cx + w, y + h), color=None, fill=(0.9333, 0.9333, 0.9333), width=0)
        cx += w
    cx = x
    for c, w in zip(header, widths):
        yy = y + pad + hsize
        for ln in wrap(c, "b", hsize, w - 2 * pad):
            put(page, cx + pad, yy, ln, "sym" if ln in ("☐", "✓") else "b", hsize)
            yy += hsize * 1.3
        cx += w
    y += h
    page.draw_rect(pymupdf.Rect(x, y - 0.8, x + sum(widths), y), color=None, fill=INK, width=0)
    for row in rows:
        fill = None
        if isinstance(row, dict):
            fill, row = row.get("fill"), row["cells"]
        h = row_h(row, "r", size)
        if fill:
            page.draw_rect(pymupdf.Rect(x, y, x + sum(widths), y + h), color=None, fill=fill, width=0)
        cx = x
        for i, (c, w) in enumerate(zip(row, widths)):
            f = "b" if (i == 0 and bold_first) else "r"
            if str(c) in ("☐", "✓"):
                f = "sym"
            yy = y + pad + size
            for ln in wrap(str(c), f, size, w - 2 * pad):
                put(page, cx + pad, yy, ln, f, size)
                yy += size * 1.3
            cx += w
        y += h
        page.draw_rect(pymupdf.Rect(x, y - 0.6, x + sum(widths), y), color=None, fill=(0.8, 0.8, 0.8), width=0)
    return y


def box(page, y, title, lines, color=ORANGE, bg=ORANGE_BG, size=9.2, x0=L, x1=R):
    """Цветная рамка с заголовком и строками-пунктами. Возвращает y низа."""
    est = 0
    for t in lines:
        est += len(wrap(t.replace("**", ""), "sb", size, x1 - x0 - 34)) * size * 1.38
    h = est + 28
    page.draw_rect(pymupdf.Rect(x0, y, x1, y + h), color=color, fill=bg, width=1.0, radius=0.03)
    put(page, x0 + 9, y + 15, title, "k", 10, color)
    yy = y + 31
    for t in lines:
        put(page, x0 + 11, yy, "•", "b", size, color)
        yy = para(page, x0 + 21, yy, t, x1 - x0 - 30, "r", size)
    return y + h


def new_change_page_1(doc):
    p = doc.new_page(2, width=594.96, height=841.92)  # станет стр. 3
    page_frame(p, "Что изменилось в V2.5: всё из стартер-кита REV", 3)
    y = para(p, L, 86, "Винты, гайки, валы и железо REV берём из **FTC Starter Kit V3.1 (REV-45-3529).** Каких винтов нет "
             "в наборе (M3×6, ×10, ×12, ×25, ×75, ×80, потай, все M4 и M5, шайбы) — больше не нужны. Взамен печатаем "
             "6 простых деталей **K01–K06** (стр. 12). Каждая изменённая страница помечена оранжевой меткой **ЗАМЕНА.**",
             R - L, "r", 10.2)
    rows = [
        ["M3×6 ×2", "M3×8 + проставка K04 под головку", "11"],
        ["M3×10 ×34", "M3×8", "1, 3, 9, 12, 15, 64, 77, 81"],
        ["M3×10 потай ×6", "M3×8 в цековку Ø7, глубина 2.5 мм", "45"],
        ["M3×12 + гайка ×16", "M3×16 + гайка", "49, 53, 63, 73"],
        ["M3×12 без гайки ×10", "M3×8 (шаги 38, 83) · M3×16 (шаг 85)", "38, 83, 85"],
        ["M3×25 ×2", "M3×20", "49"],
        ["M3×75 + распорка 60 мм ×6", "распорка K01 (гайки в торцах) + 2 винта M3×16", "23, 25"],
        ["M3×80 + распорка 67 мм ×6", "распорка K02 (гайки в торцах) + 2 винта M3×16", "55, 57, 66, 68"],
        ["M4×10, M4×12 + гайка M4 ×24", "M3×20 + шайба K03 + гайка M3", "42, 56, 67"],
        ["M4×25 полукругл. + гайка M4 ×8", "M3×35 + 2 шайбы K03 + гайка M3", "48"],
        ["M5×25 + гайка M5 ×1 (ось)", "втулка K05 + M3×20 (или M3×35) + 2 шайбы K03 + гайка M3", "64"],
        ["Шайба M3 ×2", "шайба K03", "16, 46"],
        ["Вал 76 мм (паразитный)", "вал 75 мм из набора, без резки", "37"],
        ["Валы 54.7 / 42.2 / 31 / 28 / 17.5 / 10.5", "режем из валов 75 и 90 мм набора", "стр. 14"],
        ["Валы 124 и 107 мм", "режем из валов 135 мм набора", "стр. 14"],
    ]
    y = table(p, L, y + 6, [150, 290, R - L - 440], ["Было в V2.4", "Стало (кит REV)", "Шаги"], rows, size=8.7)
    y = box(p, y + 12, "Правило: короткий винт в пластик или в мотор", [
        "Где M3×8 встал вместо M3×10 или M3×12 — закрути рукой. Если до прижима головки меньше **6 оборотов** — "
        "рассверли в печатной детали гнездо под головку: сверло **Ø7, глубина 2 мм** (на сверло — флажок из скотча).",
        "Где винт стоит с гайкой, длиннее — не страшно: хвост 3–8 мм после гайки — норма. Мешает — укороти (стр. 12).",
        "Резьбу в пластике не срывать: затянул до упора и ещё чуть-чуть, как в правиле 4.",
    ], color=GREEN, bg=GREEN_BG)
    y = box(p, y + 10, "Проверь заранее, что у вас именно этот набор", [
        "Расчёт сделан по официальному списку FTC Starter Kit V3.1 (REV-45-3529). Если у вас V3 (REV-45-1883) "
        "или набор собран вручную — сверь количества по таблице на стр. 4, прежде чем резать валы.",
    ])
    return p


def new_change_page_2(doc):
    p = doc.new_page(3, width=594.96, height=841.92)  # станет стр. 4
    page_frame(p, "Чего в наборе не хватает — и как обойтись", 4)
    rows = [
        ["Пруток 5 мм Hex 400 мм (41-1362)", "6", "4",
         "Валы T1 и T2 — составные: 135 мм + отрезок, соединяем муфтой K06, на концах стопорные кольца 41-1327 (стр. 14)."],
        ["Звёздочка 10T (41-1338)", "12", "8",
         "Цепи T2–T3 и T3–T4 — на звёздочки 15T (41-1339, в наборе 4). Каждая такая цепь на 5 звеньев длиннее. "
         "Передача 1:1 не меняется. Проверь: 15T ни за что не цепляется."],
        ["Подшипник короткий (41-1326)", "27", "24",
         "3 штуки — длинные 41-1329 (в наборе 24), в левую пластину F4-03, шаг 22. Колёса не должны их задевать."],
        ["Качалка серво алюм. (41-1828)", "3", "2",
         "Для затвора (шаги 10–11): двойной рычаг 41-1820 из набора или пластиковая качалка из коробки серво."],
        ["Замок цепи #25 (41-1366)", "6", "5", "Одну цепь соединяем выжимкой REV-42-1442 без замка."],
        ["Винт M3×16 (41-1360)", "76", "100", "Хватает, запас 24 — не теряйте. M3×8: нужно 60 из ~500."],
        ["Винт M3×20 (41-1124)", "до 27", "100", "Хватает."],
        ["Винт M3×35 (41-1125)", "до 13", "50", "Хватает."],
        ["Гайка M3 nyloc (41-1361)", "85", "500", "Хватает."],
    ]
    y = table(p, L, 84, [150, 42, 52, R - L - 244], ["Деталь", "Нужно", "В наборе", "Что делаем"], rows, size=8.6)
    y = box(p, y + 12, "Этого в стартер-ките нет и не было (как и в V2.4)", [
        "Шасси Strafer, Control Hub 31-1595, Expansion Hub 31-1153, выключатель 31-1387, камера C270.",
        "90 стальных шариков Ø6, силикон 30A для колёс Gecko, фанера, клей ПВА D3, эпоксидка, суперклей или VHB, Velcro 20 мм.",
    ], color=(0.36, 0.42, 0.51), bg=(0.95, 0.96, 0.98))
    y = box(p, y + 10, "Если всё-таки можно докупить — станет проще (по желанию)", [
        "**REV-41-1362-PK4** (прутки 400 мм) или 2 стальных шестигранника 5 мм ≥ 300 мм — валы T1, T2 целые, муфты K06 не нужны.",
        "**REV-41-1338-PK4** — все 12 звёздочек 10T, как в V2.4.",
        "**6 потайных M3×10** (DIN 7991, любой хозмаг) — шаг 45 без цековок.",
        "**1 качалка REV-41-1828** — затвор как в V2.4.",
    ])
    y = box(p, y + 10, "Что из набора идёт в робота (сверь с коробкой)", [
        "Валы 5 мм Hex: 400 мм ×4, 135 мм ×4, 90 мм ×2 (из 12), 75 мм ×2 (из 8).",
        "Моторы UltraPlanetary 41-1600 ×3 (картриджи 3:1 и 4:1 + 5:1), Core Hex 41-1300, серво ×3, кронштейн 41-1621.",
        "Шестерни 60T ×6 (из 8), 90T ×2 (из 4), Grip Wheel 90 мм ×2 (из 4), стойки M3 40 мм ×4, стопорные кольца 41-1327 ×4.",
        "Подшипники 41-1326 ×24 и 41-1329 ×3, цепь #25 (10 ft), звёздочки 10T ×8 и 15T ×4, выжимка цепи, батарея 31-1302.",
    ], color=GREEN, bg=GREEN_BG)
    return p


def k_sketch(page, x, y, kind, L_, od):
    """Чертёж детали в натуральную величину, вид сбоку (горизонтально)."""
    if kind == "spacer":
        h = od * MM
        rc = pymupdf.Rect(x, y, x + L_ * MM, y + h)
        page.draw_rect(rc, color=INK, fill=(0.85, 0.85, 0.85), width=0.6)
        nd = 4.3 * MM
        for xx in (x, x + L_ * MM - nd):
            page.draw_rect(pymupdf.Rect(xx, y + h / 2 - 3.3 * MM, xx + nd, y + h / 2 + 3.3 * MM), color=INK, fill=(1, 1, 1), width=0.4, dashes="[1.5] 0")
        page.draw_line((x + nd, y + h / 2), (x + L_ * MM - nd, y + h / 2), color=(0.4, 0.4, 0.4), width=0.4, dashes="[3 2] 0")
        return rc
    if kind == "ring":
        return pymupdf.Rect(x, y, draw_washer(page, x, y + od * MM / 2, od, 3.4), y + od * MM)
    if kind == "coupler":
        h = od * MM
        rc = pymupdf.Rect(x, y, x + L_ * MM, y + h)
        page.draw_rect(rc, color=INK, fill=(0.98, 0.75, 0.45), width=0.6)
        page.draw_line((x, y + h / 2), (x + L_ * MM, y + h / 2), color=(0.4, 0.4, 0.4), width=0.4, dashes="[3 2] 0")
        # торец с шестигранником
        cx, cy, r = x + L_ * MM + 10 + h / 2, y + h / 2, h / 2
        page.draw_circle((cx, cy), r, color=INK, fill=(0.98, 0.75, 0.45), width=0.6)
        rr = 5.15 * MM / math.sqrt(3)
        page.draw_polyline([(cx + rr * math.cos(math.radians(a)), cy + rr * math.sin(math.radians(a))) for a in range(0, 361, 60)],
                           color=INK, fill=(1, 1, 1), width=0.5)
        return pymupdf.Rect(x, y, cx + r, y + h)
    if kind == "sleeve":
        return pymupdf.Rect(x, y, draw_sleeve(page, x, y + od * MM / 2, L_, od), y + od * MM)


def new_k_page(doc):
    p = doc.new_page(11, width=594.96, height=841.92)  # станет стр. 12
    page_frame(p, "Новые печатные детали K01–K06", 12)
    y = para(p, L, 86, "Печатать на Bambu Lab A1 из папки **stl/** (файлы K01…K06). Чертежи ниже — в натуральную величину: "
             "приложи напечатанную деталь к рисунку. Пластик PETG (можно PLA), слой 0.2 мм, 4 периметра.", R - L, "r", 10)
    parts = [
        ("K01", "Распорка 60 мм с гнёздами под гайку", "6 (+1)", "Ø10 × 60, отверстие Ø3.4, шестигранные гнёзда 5.75 под ключ × 4.3 мм в обоих торцах",
         "23, 25", "стоя, заполнение 40 %", ("spacer", 60, 10)),
        ("K02", "Распорка 67 мм с гнёздами под гайку", "6 (+1)", "Ø10 × 67, как K01", "55, 57, 66, 68", "стоя, 40 %", ("spacer", 67, 10)),
        ("K03", "Шайба", "50", "Ø9 × 1.5, отверстие Ø3.4", "16, 42, 46, 48, 56, 64, 67", "плашмя, 100 %", ("ring", 0, 9)),
        ("K04", "Проставка 2 мм", "2 (+2)", "Ø6.8 × 2, отверстие Ø3.4", "11", "плашмя, 100 %", ("ring", 0, 6.8)),
        ("K05", "Втулка оси Garden", "1 (+1)", "Ø5 × 20, отверстие Ø3.4. Сточи до толщины пакета + 0.5 мм", "64", "стоя, 100 %",
         ("sleeve", 20, 5)),
        ("K06", "Муфта вала 5 мм Hex", "2 (+1)", "Ø12 × 36, шестигранник 5.15 под ключ насквозь. Вал входит туго",
         "31, 32 (составные T1, T2)", "стоя, 100 %, PETG", ("coupler", 36, 12)),
    ]
    rows = [[a, b, c, d, e, f] for a, b, c, d, e, f, _ in parts]
    y = table(p, L, y + 4, [34, 112, 40, 168, 86, R - L - 440], ["Код", "Деталь", "Шт.", "Размеры, мм", "Шаги", "Как печатать"], rows, size=8.3)
    y += 14
    put(p, L, y, "Чертежи 1:1", "k", 11)
    y += 10
    x = L
    col_y = y
    for code, name, *_rest, sk in parts:
        kind, L_, od = sk
        rc = k_sketch(p, x + 30, col_y, kind, L_, od)
        put(p, x, col_y + (rc.height / 2) + 4, code, "k", 10, PURPLE)
        put(p, rc.x1 + 8, col_y + rc.height / 2 + 3, name, "r", 8.5)
        col_y = rc.y1 + 12
    y = col_y + 4
    y = box(p, y, "Как с ними работать", [
        "**Гайка в K01/K02:** вдави гайку M3 nyloc в гнездо торца нейлоном внутрь. Не лезет — затяни её винтом M3×16 через "
        "шайбу K03, потом винт выкрути. Болтается — капля суперклея по краю гнезда (не в резьбу).",
        "**Укоротить винт:** накрути гайку, отпили ножовкой, свинти гайку — она поправит резьбу. Так M3×35 делается любой длины.",
        "**Цековка:** сверло Ø7, сверлить сверху на 2–2.5 мм — гнездо, в котором прячется головка винта.",
        "**K06:** если вал входит слишком туго — пройди шестигранник надфилем; если свободно — напечатай с шестигранником 5.05.",
    ], color=GREEN, bg=GREEN_BG, size=8.8)
    return p


BAGS = [
    ("A", "Моторы шутера", "M3×8 × 12"),
    ("D", "Затвор", "M3×8 × 6, проставка K04 × 2"),
    ("E", "Серво Garden", "M3×8 × 4"),
    ("F", "Камера", "M3×8 × 4"),
    ("G", "Привод турели (заготовка)", "M3×8 × 1, шайба K03 × 1"),
    ("J", "Сердце интейка: две половины", "M3×16 × 12, гайка M3 nyloc × 12, распорка K01 × 6"),
    ("K", "Валы, мотор и цепи", "M3×8 × 6; кит без докупки: муфта K06 × 2, стопорное кольцо 41-1327 × 4"),
    ("L", "Низ робота на шасси", "M3×20 × 8, гайка M3 nyloc × 8, шайба K03 × 8"),
    ("M", "Дека турели", "M3×8 × 7, M3×16 × 9, M3×20 × 2, M3×35 × 8, гайка M3 nyloc × 17, шайба K03 × 17"),
    ("N", "Левая боковина", "M3×8 × 4, M3×16 × 15, M3×20 × 8, гайка M3 nyloc × 21, распорка K02 × 3, шайба K03 × 8"),
    ("O", "Задняя рама с хабами", "M3×16 × 8"),
    ("P", "Правая боковина", "M3×8 × 2, M3×16 × 16, M3×20 × 9 (+1 M3×35 для оси, если M3×20 короток), гайка M3 nyloc × 21, "
                             "распорка K02 × 3, шайба K03 × 10, втулка K05 × 1"),
    ("Q", "Garden и провода", "M3×16 × 4"),
    ("R", "Шутер (на столе)", "M3×8 × 12, M3×16 × 2, M3×35 × 4, гайка M3 nyloc × 6"),
    ("S", "Турель на робота", "M3×8 × 2, M3×16 × 10"),
]


def new_bags_page(doc):
    p = doc.new_page(12, width=594.96, height=841.92)  # станет стр. 13
    page_frame(p, "Пакеты крепежа — как в LEGO", 13)
    y = para(p, L, 86, "Один модуль = один подписанный пакет. Берите запас 2–3 штуки каждого размера. "
             "Все винты и гайки — из стартер-кита REV, детали K — напечатанные (стр. 12).", R - L, "r", 10)
    rows = [[f"Пакет {a}", b, c, "☐"] for a, b, c in BAGS]
    y = table(p, L, y + 4, [60, 140, R - L - 230, 30], ["Пакет", "Модуль", "Что положить", "✓"], rows, size=8.8)
    tot = ("M3×8 × 60, M3×16 × 76, M3×20 × 27 (M3×35 вместо одного — для оси), M3×35 × 12, гайка M3 nyloc × 85; "
           "печать: K01 × 6, K02 × 6, K03 × 44, K04 × 2, K05 × 1, K06 × 2")
    y = table(p, L, y, [60, R - L - 60], ["ВСЕГО", tot], [], size=8.8, hsize=8.8)
    y = para(p, L, y + 14, "Дополнительно: винты из наборов REV (кронштейн 41-1621, центральные винты серво), клей ПВА D3, "
             "эпоксидка, суперклей или VHB, Velcro 20 мм, стяжки. Для формы колёс Gecko: по 4 винта M3×16 с гайками.", R - L, "r", 9)
    return p


def chip(page, x, y, big, small, fill=(1, 1, 1), color=INK):
    w = max(tw(big, "k", 9.5), tw(small, "r", 7.5)) + 12
    page.draw_rect(pymupdf.Rect(x, y, x + w, y + 28), color=color, fill=fill, width=0.8, radius=0.15)
    put(page, x + w / 2, y + 11.5, big, "k", 9.5, INK, "c")
    put(page, x + w / 2, y + 23.5, small, "r", 7.5, INK, "c")
    return x + w + 6


def new_cut_page(doc):
    p = doc.new_page(13, width=594.96, height=841.92)  # станет стр. 14
    page_frame(p, "Резка валов 5 мм Hex — из валов набора", 14)
    y = para(p, L, 86, "В наборе: **400 мм ×4, 135 мм ×4, 90 мм ×12, 75 мм ×8.** Размечай маркером, режь ножовкой по металлу "
             "в тисках, торец зачисти напильником. На каждый рез +2 мм.", R - L, "r", 10)
    plan = [
        ("400 мм №1", [("300 мм", "T5")], "98 мм — запас"),
        ("400 мм №2", [("300 мм", "T6")], "98 мм — запас"),
        ("400 мм №3", [("263 мм", "T3"), ("112.5 мм", "T1, левая часть")], "20 мм"),
        ("400 мм №4", [("263 мм", "T4"), ("128 мм", "T2, левая часть")], "5 мм"),
        ("135 мм №1", [("135 мм", "T1, правая часть · целиком")], "—"),
        ("135 мм №2", [("135 мм", "T2, правая часть · целиком")], "—"),
        ("135 мм №3", [("124 мм", "маховики")], "9 мм"),
        ("135 мм №4", [("107 мм", "подача")], "26 мм"),
        ("90 мм №1", [("42.2 мм", "мотор интейка"), ("31 мм", "мотор П"), ("10.5 мм", "капюшон П")], "2 мм"),
        ("90 мм №2", [("31 мм", "мотор Л"), ("28 мм", "промежуточный"), ("17.5 мм", "капюшон Л")], "9 мм"),
        ("75 мм №1", [("54.7 мм", "шестерня турели")], "18 мм"),
        ("75 мм №2", [("75 мм", "паразитный · без резки")], "—"),
    ]
    # шапка
    y += 6
    hy = y
    for x0, w, t in ((L, 92, "Вал набора"), (L + 92, 300, "Отрежь по порядку"), (L + 392, 90, "Остаток"), (L + 482, R - L - 482, "Готово")):
        p.draw_rect(pymupdf.Rect(x0, hy, x0 + w, hy + 20), color=None, fill=(0.9333, 0.9333, 0.9333), width=0)
        put(p, x0 + 4, hy + 14, t, "b", 9.4)
    y = hy + 20
    p.draw_rect(pymupdf.Rect(L, y - 0.8, R, y), color=None, fill=INK, width=0)
    for name, cuts, rest in plan:
        put(p, L + 4, y + 20, name, "r", 9.4)
        x = L + 98
        for big, small in cuts:
            composite = "часть" in small
            x = chip(p, x, y + 4, big, small, fill=ORANGE_BG if composite else (1, 1, 1), color=ORANGE if composite else INK)
        put(p, L + 396, y + 20, rest, "r", 9.4)
        put(p, L + 490, y + 20, "☐", "sym", 9.6)
        y += 36
        p.draw_rect(pymupdf.Rect(L, y - 0.6, R, y), color=None, fill=(0.8, 0.8, 0.8), width=0)
    y = box(p, y + 10, "Составные валы T1 и T2 (оранжевые) — только если не докупили прутки", [
        "**T1 = 135 + 112.5 мм, T2 = 135 + 128 мм.** Концы встречаются внутри муфты K06 (по 18 мм в каждую сторону).",
        "Стык не должен попасть под колесо Gecko. Попадает — поменяй длины кусков, сумма та же (например 120 + 127.5).",
        "Шаги 31–32: левый кусок с муфтой и своими колёсами — слева через левый подшипник, правый — справа. "
        "Снаружи пластин на оба конца — стопорное кольцо 41-1327 (справа — за звёздочкой).",
        "**Докупили 2 прутка 400 мм?** Тогда T1 = 247.5 мм и T2 = 263 мм режь целыми, муфты и кольца не нужны.",
    ], size=8.8)
    y = box(p, y + 8, "Важно", [
        "Каждый отрезок сразу подпиши кусочком скотча: название и длина.",
        "**Вал «шестерня турели» 54.7 мм** нужен с резьбой M3 в обоих торцах: оставь тот торец вала 75 мм, где резьба уже есть "
        "(проверь винтом), второй торец нарежет наставник метчиком M3.",
        "Измерь два раза, режь один раз. Допуск ±0.5 мм.",
    ], color=GREEN, bg=GREEN_BG, size=8.8)
    assert y < 812, y
    return p


# ================================================================= ОБРАБОТКА
def main():
    # 1) правки старых страниц (нумерация V2.4)
    for i in range(doc.page_count):
        page = doc[i]
        n = i + 1
        if n in (10, 11):
            continue  # эти страницы заменяем целиком
        if n in FRAMES:
            rebuild_frame(page, FRAMES[n])
        if n in STEP_REWRITE:
            rewrite_steps(page, *STEP_REWRITE[n])
        subs = [s for s in GLOBAL if any(s[0] in sp["text"] for sp in spans(page))]
        if subs:
            replace_spans(page, subs, record=False)
        if n in PAGE_SUBS:
            replace_spans(page, PAGE_SUBS[n])
        if n in NOTES:
            idx, text = NOTES[n]
            parts_note(page, text, idx)
    # легенда винтов на стр. 2
    p2 = doc[1]
    fr = find_screw_frame(p2, contains=(300, 712))
    rebuild_frame(p2, [S("", 1, 8), S("", 1, 16), S("", 1, 20), S("", 1, 35), NUT("", 1),
                       K03("", 1), ("", 1, "washer", 6.8, "Проставка K04"), ("", 1, "sleeve", 14, "Втулка K05")],
                  contains=(300, 712), mark=False, rows=3)
    # 2) убираем старые стр. 10–11, вставляем новые
    doc.delete_pages(9, 10)  # V2.4 стр. 10 и 11 (индексы 9..10)
    new_change_page_1(doc)   # индекс 2
    new_change_page_2(doc)   # индекс 3
    new_k_page(doc)          # индекс 11 (после V2.4 стр. 9, которая теперь индекс 10)
    new_bags_page(doc)       # индекс 12
    new_cut_page(doc)        # индекс 13
    assert doc.page_count == NEW_TOTAL, doc.page_count
    # 3) нумерация «Стр. N из 109» на старых страницах
    for i in range(doc.page_count):
        page = doc[i]
        subs = []
        for s in spans(page):
            m = re.fullmatch(r"Стр\. (\d+) из 106", s["text"].strip())
            if m:
                subs.append((s["text"].strip(), f"Стр. {i + 1} из {NEW_TOTAL}"))
        if subs:
            replace_spans(page, subs, record=False)
    doc.set_metadata({"title": "Pulsar V2.5 — версия под стартер-кит REV", "author": "Team Pulsar #38924"})
    doc.save(OUT, garbage=3, deflate=True)
    print("OK:", OUT, doc.page_count, "стр.")
    for pn, o in UNMATCHED:
        print("НЕ НАЙДЕНО на стр. V2.4", pn + 1, ":", o)


if __name__ == "__main__":
    main()
