import type { ModelDef } from "./types";
import { DEMO_MODELS } from "./demoModels";
import type { DecorDef } from "../field/SeasonModels";

/**
 * A season: the mission models, the zones printed on the mat, and how a match is
 * scored. Everything is data, so a team can describe its real season here (and
 * drop the season's mat picture into public/mat.png).
 *
 * Mat frame: meters, origin in the middle of the mat, x to the east (right),
 * z to the south (toward the team standing at the home areas).
 */

/** A rectangle on the mat. */
export interface Zone {
  id: string;
  /** Center and size (x along the long side), m. */
  x: number;
  z: number;
  w: number;
  d: number;
  /** CSS colour it is printed in. */
  color: string;
  ru: string;
  kk: string;
}

/** What has to be true at the end of the match for the points. */
export type Check =
  /** A model's joint position (degrees for a hinge, meters for a slider) is within [min, max]. */
  | { kind: "joint"; model: string; joint: string; min?: number; max?: number }
  /** A model (its first moving body, or `body`) is in a zone: wholly, or with its center. */
  | { kind: "inZone"; model: string; body?: string; zone: string; whole?: boolean }
  /** A model leans more than `minDeg` from upright (knocked over). */
  | { kind: "tipped"; model: string; body?: string; minDeg: number }
  /** A model moved from where it started by at least `min` / at most `max` meters. */
  | { kind: "moved"; model: string; body?: string; min?: number; max?: number }
  /** The robot is in a zone: wholly, or partly. */
  | { kind: "robotInZone"; zone: string; whole?: boolean }
  /** Official FLL Equipment Inspection: robot fits inside Launch Area footprint and height limit (m). */
  | { kind: "robotInspection"; maxW: number; maxD: number; maxH: number }
  /** A body's vertical elevation (y, meters) is within [min, max] (e.g. lifted off the mat). */
  | { kind: "inHeight"; model: string; body?: string; min?: number; max?: number }
  /** Two bodies/pieces are physically in contact or within tolerance (m). */
  | { kind: "touching"; modelA: string; bodyA?: string; modelB: string; bodyB?: string; tolerance?: number }
  /** Horizontal center-to-center distance between two bodies/pieces is at most `maxDist` (m). */
  | { kind: "near"; modelA: string; bodyA?: string; modelB: string; bodyB?: string; maxDist: number }
  /** Logical AND of multiple checks (e.g., flag down AND rock returned, or coopertition link). */
  | { kind: "all"; checks: Check[] }
  /** Logical OR of multiple checks. */
  | { kind: "any"; checks: Check[] };

export interface ScoreItem {
  id: string;
  ru: string;
  kk: string;
  check: Check;
  points: number;
  /** Items sharing a group don't add up: only the best one that is true counts. */
  group?: string;
}

export interface MissionDef {
  id: string;
  ru: string;
  kk: string;
  items: ScoreItem[];
  /** Where its number is printed on the mat (x, z). */
  label?: [number, number];
  /**
   * Official FLL "No Equipment Constraint": if the robot touches this mission's model
   * at scoring time, the mission scores 0 points.
   */
  noEquipment?: string;
  /** Critical disqualifier (e.g. M04 katydid knocked out of habitat -> entire mission scores 0). */
  failIf?: Check;
}

export interface SeasonDef {
  id: string;
  ru: string;
  kk: string;
  models: ModelDef[];
  /**
   * The printed mat picture and its real size, m. It lies centred on the table
   * against the south wall; what it doesn't cover is bare table. Without it the
   * mat is drawn from the zones and lines below.
   */
  mat?: { image: string; length: number; width: number };
  /** Mission models shown on the field as they are, without physics yet. */
  decor?: DecorDef[];
  zones: Zone[];
  /** Launch areas: the robot starts and is handled only here. */
  homes: { left: Zone; right: Zone };
  missions: MissionDef[];
  /** Match length, s. */
  matchSeconds: number;
  /** Precision tokens at the start; one is lost for every interruption outside home. */
  precisionTokens: number;
  /** Points for the tokens left: index = tokens left. */
  precisionPoints: number[];
  /** Line paths printed on the mat (for line following), each a list of [x, z]. */
  lines?: { points: [number, number][]; closed?: boolean; width?: number; round?: number }[];
}

// ---------------------------------------------------------------------------
// The practice season: original missions built on typical Robot Game mechanics.
// ---------------------------------------------------------------------------

const HALF_L = 2.362 / 2;
const HALF_W = 1.143 / 2;

/** A demo model moved to a new spot (and renamed). */
function place(id: string, x: number, z: number, name: string, rotationY = 0): ModelDef {
  const def = DEMO_MODELS.find((m) => m.id === id);
  if (!def) throw new Error(`no demo model ${id}`);
  return { ...structuredClone(def), name, position: [x, z], rotationY };
}

const cargo = (id: string, x: number, z: number, color: number): ModelDef => ({
  id,
  name: "Груз",
  position: [x, z],
  bodies: [{ id: "body", type: "dynamic", position: [0, 0.025, 0], parts: [{ shape: { kind: "box", size: [0.05, 0.05, 0.05] }, mass: 0.06, color }] }],
});

export const PRACTICE_SEASON: SeasonDef = {
  id: "practice",
  ru: "Тренировочный сезон",
  kk: "Жаттығу маусымы",
  matchSeconds: 150,
  precisionTokens: 6,
  precisionPoints: [0, 5, 10, 15, 20, 25, 30],
  homes: {
    left: { id: "homeL", x: -HALF_L + 0.2, z: HALF_W - 0.3, w: 0.4, d: 0.6, color: "#3b6ff5", ru: "База", kk: "База" },
    right: { id: "homeR", x: HALF_L - 0.2, z: HALF_W - 0.3, w: 0.4, d: 0.6, color: "#f5503b", ru: "База", kk: "База" },
  },
  zones: [
    { id: "market", x: 0.3, z: 0.44, w: 0.3, d: 0.2, color: "#2a9d3f", ru: "Рынок", kk: "Базар" },
    { id: "hole", x: 0.62, z: 0.04, w: 0.12, d: 0.12, color: "#1d4ed8", ru: "Лунка", kk: "Шұңқыр" },
    { id: "parking", x: -0.3, z: 0.46, w: 0.3, d: 0.22, color: "#f2c200", ru: "Стоянка", kk: "Тұрақ" },
  ],
  lines: [
    {
      points: [
        [-0.581, -0.3215],
        [0.581, -0.3215],
        [0.581, 0.2715],
        [-0.581, 0.2715],
      ],
      closed: true,
      width: 0.02,
      round: 0.15,
    },
  ],
  models: [
    place("lever", -0.3, -0.44, "Рычаг"),
    { ...place("door", 0.2, -0.53, "Ворота") },
    place("spinner", 0.6, -0.2, "Вертушка"),
    place("tower", -0.12, -0.1, "Башня"),
    place("roller", 0.18, 0.04, "Ролик"),
    place("crate_heavy", 0.02, 0.1, "Хрупкий ящик"),
    cargo("cargo1", -0.62, 0.12, 0xc8102e),
    cargo("cargo2", -0.62, 0.42, 0x0055bf),
    cargo("cargo3", -0.45, 0.0, 0xf2cd37),
  ],
  missions: [
    {
      id: "M01",
      ru: "Рычаг",
      kk: "Иінтірек",
      label: [-0.3, -0.33],
      items: [{ id: "down", ru: "Рычаг опущен", kk: "Иінтірек түсірілген", check: { kind: "joint", model: "lever", joint: "hinge", max: -60 }, points: 20 }],
    },
    {
      id: "M02",
      ru: "Ворота",
      kk: "Қақпа",
      label: [0.1, -0.5],
      items: [{ id: "open", ru: "Ворота открыты (≥ 60°)", kk: "Қақпа ашық (≥ 60°)", check: { kind: "joint", model: "door", joint: "hinge", min: 60 }, points: 20 }],
    },
    {
      id: "M03",
      ru: "Вертушка",
      kk: "Айналмалы",
      label: [0.6, -0.08],
      items: [
        { id: "half", ru: "Повёрнута на 180°", kk: "180°-қа бұрылған", check: { kind: "joint", model: "spinner", joint: "axle", min: 170 }, points: 25, group: "spin" },
        { id: "half-", ru: "Повёрнута на 180°", kk: "180°-қа бұрылған", check: { kind: "joint", model: "spinner", joint: "axle", max: -170 }, points: 25, group: "spin" },
        { id: "quarter", ru: "Повёрнута на 90°", kk: "90°-қа бұрылған", check: { kind: "joint", model: "spinner", joint: "axle", min: 80 }, points: 10, group: "spin" },
        { id: "quarter-", ru: "Повёрнута на 90°", kk: "90°-қа бұрылған", check: { kind: "joint", model: "spinner", joint: "axle", max: -80 }, points: 10, group: "spin" },
      ],
    },
    {
      id: "M04",
      ru: "Груз на рынок",
      kk: "Жүкті базарға",
      label: [-0.5, 0.2],
      items: [
        { id: "c1", ru: "Красный груз на рынке", kk: "Қызыл жүк базарда", check: { kind: "inZone", model: "cargo1", zone: "market", whole: true }, points: 10 },
        { id: "c2", ru: "Синий груз на рынке", kk: "Көк жүк базарда", check: { kind: "inZone", model: "cargo2", zone: "market", whole: true }, points: 10 },
        { id: "c3", ru: "Жёлтый груз на рынке", kk: "Сары жүк базарда", check: { kind: "inZone", model: "cargo3", zone: "market", whole: true }, points: 10 },
      ],
    },
    {
      id: "M05",
      ru: "Башня",
      kk: "Мұнара",
      label: [-0.2, -0.18],
      items: [{ id: "down", ru: "Башня повалена", kk: "Мұнара құлатылған", check: { kind: "tipped", model: "tower", minDeg: 45 }, points: 15 }],
    },
    {
      id: "M06",
      ru: "Ролик в лунку",
      kk: "Роликті шұңқырға",
      label: [0.62, 0.15],
      items: [{ id: "in", ru: "Ролик в лунке", kk: "Ролик шұңқырда", check: { kind: "inZone", model: "roller", zone: "hole" }, points: 20 }],
    },
    {
      id: "M07",
      ru: "Хрупкий ящик",
      kk: "Нәзік жәшік",
      label: [0.02, 0.2],
      items: [{ id: "still", ru: "Ящик не сдвинут (≤ 2 см)", kk: "Жәшік қозғалмаған (≤ 2 см)", check: { kind: "moved", model: "crate_heavy", max: 0.02 }, points: 10 }],
    },
    {
      id: "M08",
      ru: "Стоянка",
      kk: "Тұрақ",
      label: [-0.3, 0.32],
      items: [
        { id: "full", ru: "Робот целиком на стоянке", kk: "Робот толығымен тұрақта", check: { kind: "robotInZone", zone: "parking", whole: true }, points: 25, group: "park" },
        { id: "part", ru: "Робот частично на стоянке", kk: "Робот жартылай тұрақта", check: { kind: "robotInZone", zone: "parking" }, points: 10, group: "park" },
      ],
    },
  ],
};

// ---------------------------------------------------------------------------
// BIOGLOW (2026–2027 Founders Edition): official 15-mission Robot Game rules.
// ---------------------------------------------------------------------------

/** The picture is 922 × 525; at the full table width that makes the mat this long. */
const BIOGLOW_MAT = { image: "/bioglow.webp", length: (1.143 * 922) / 525, width: 1.143 };
/** Launch areas: squares inside the quarter circles in the two south corners. */
const LAUNCH = 0.4;
const launchX = BIOGLOW_MAT.length / 2 - LAUNCH / 2;
const bgXY = (fx: number, fy: number): [number, number] => [
  (fx - 0.5) * BIOGLOW_MAT.length,
  (fy - 0.5) * BIOGLOW_MAT.width,
];
/** A spot given as a fraction of the mat picture: 0..1 from the left, 0..1 from the top. */
const at = (file: string, fx: number, fy: number, rot = 0, more: Partial<DecorDef> = {}): DecorDef => ({
  file,
  x: (fx - 0.5) * BIOGLOW_MAT.length,
  z: (fy - 0.5) * BIOGLOW_MAT.width,
  rot,
  ...more,
});

const bioglowSeed = (id: string, x: number, z: number): ModelDef => ({
  id,
  name: "Семя обновления",
  position: [x, z],
  bodies: [
    {
      id: "body",
      type: "dynamic",
      position: [0, 0.015, 0],
      parts: [
        {
          shape: { kind: "cylinder", radius: 0.016, height: 0.03 },
          mass: 0.022,
          color: 0x38d9a9,
          material: "lego_abs_matte",
        },
      ],
    },
  ],
});

const fragileHabitat = (id: string, name: string, x: number, z: number, accentColor: number): ModelDef => ({
  id,
  name,
  position: [x, z],
  bodies: [
    {
      id: "body",
      type: "dynamic",
      position: [0, 0.024, 0],
      parts: [
        { shape: { kind: "box", size: [0.058, 0.016, 0.058] }, offset: [0, -0.016, 0], mass: 0.025, color: 0x4b5563, material: "lego_abs_matte" },
        { shape: { kind: "box", size: [0.044, 0.032, 0.044] }, offset: [0, 0.008, 0], mass: 0.025, color: accentColor, material: "lego_abs_matte" },
      ],
    },
  ],
});

/** M11: Window to the Past — hinged Root Cover that tips down onto the mat (>= 65°). */
const WINDOW_TO_PAST_MODEL: ModelDef = {
  id: "window_past",
  name: "Окно в прошлое",
  position: [0.22, -0.34],
  bodies: [
    {
      id: "base",
      type: "fixed",
      parts: [
        { shape: { kind: "box", size: [0.045, 0.02, 0.10] }, offset: [0, 0.01, 0], color: 0x5c4033, material: "lego_abs_matte" },
      ],
    },
    {
      id: "cover",
      type: "dynamic",
      position: [0, 0.02, 0],
      parts: [
        { shape: { kind: "box", size: [0.014, 0.085, 0.088] }, offset: [0, 0.0425, 0], mass: 0.042, color: 0x2f9e44, material: "lego_abs_matte" },
      ],
    },
  ],
  joints: [
    {
      id: "hinge",
      kind: "revolute",
      a: "base",
      b: "cover",
      anchor: [0, 0.02, 0],
      axis: [0, 0, 1],
      limits: [-88, 88],
      friction: 0.6,
    },
  ],
};

/** M13: Team's Keystone Species piece (starts near Left Launch Area, delivered to Restoration Platform). */
const KEYSTONE_SPECIES_MODEL: ModelDef = {
  id: "keystone_piece",
  name: "Модель ключевого вида",
  position: [-0.66, 0.42],
  bodies: [
    {
      id: "body",
      type: "dynamic",
      position: [0, 0.024, 0],
      parts: [
        { shape: { kind: "box", size: [0.048, 0.048, 0.048] }, mass: 0.055, color: 0xf59f00, material: "lego_abs_matte" },
      ],
    },
  ],
};

export const BIOGLOW_SEASON: SeasonDef = {
  id: "bioglow",
  ru: "BIOGLOW",
  kk: "BIOGLOW",
  mat: BIOGLOW_MAT,
  matchSeconds: 150,
  precisionTokens: 6,
  // Official BIOGLOW Precision Tokens scale: 6->50, 5->50, 4->35, 3->25, 2->15, 1->10, 0->0
  precisionPoints: [0, 10, 15, 25, 35, 50, 50],
  homes: {
    left: { id: "homeL", x: -launchX, z: HALF_W - LAUNCH / 2, w: LAUNCH, d: LAUNCH, color: "#f5503b", ru: "База", kk: "База" },
    right: { id: "homeR", x: launchX, z: HALF_W - LAUNCH / 2, w: LAUNCH, d: LAUNCH, color: "#3b6ff5", ru: "База", kk: "База" },
  },
  zones: [],
  models: [
    fragileHabitat("spider_habitat", "Среда паука", -0.56, 0.25, 0x7048e8),
    fragileHabitat("snail_habitat", "Среда улитки", 0.54, 0.24, 0xe8590c),
    WINDOW_TO_PAST_MODEL,
    KEYSTONE_SPECIES_MODEL,
    bioglowSeed("seed1", -0.44, 0.34),
    bioglowSeed("seed2", -0.22, 0.20),
    bioglowSeed("seed3", 0.22, 0.20),
    bioglowSeed("seed4", 0.44, 0.12),
  ],
  missions: [
    {
      id: "M00",
      ru: "Инспекция оборудования",
      kk: "Жабдықты тексеру",
      items: [
        {
          id: "fit",
          ru: "Робот в зоне запуска и высота ≤ 305 мм",
          kk: "Робот базаға сыяды, биіктігі ≤ 305 мм",
          check: { kind: "robotInspection", maxW: 0.4, maxD: 0.4, maxH: 0.305 },
          points: 20,
        },
      ],
    },
    {
      id: "M01",
      ru: "Обзор с дрона",
      kk: "Дронмен шолу",
      label: bgXY(0.4, 0.9),
      noEquipment: "M01",
      items: [
        {
          id: "drone",
          ru: "Дрон запущен (не касается коврика)",
          kk: "Дрон ұшырылды (кілемшеге тимейді)",
          check: { kind: "moved", model: "M01", body: "base#1", min: 0.06 },
          points: 20,
        },
        {
          id: "lidar",
          ru: "Бонус: карта LiDAR перевёрнута в зоне обзора",
          kk: "Бонус: LiDAR картасы аударылған",
          check: {
            kind: "all",
            checks: [
              { kind: "moved", model: "M01", body: "base#1", min: 0.06 },
              { kind: "moved", model: "M01", body: "base", min: 0.06 },
            ],
          },
          points: 10,
        },
      ],
    },
    {
      id: "M02",
      ru: "Взрывающиеся семена",
      kk: "Жарылатын тұқымдар",
      label: bgXY(0.32, 0.54),
      items: [
        {
          id: "s3",
          ru: "Все 3 семени не касаются стебля",
          kk: "Барлық 3 тұқым сабақтан бөлінді",
          check: { kind: "moved", model: "M02", body: "base", min: 0.15 },
          points: 30,
          group: "m02_seeds",
        },
        {
          id: "s2",
          ru: "2 семени не касаются стебля",
          kk: "2 тұқым сабақтан бөлінді",
          check: { kind: "moved", model: "M02", body: "base", min: 0.09 },
          points: 20,
          group: "m02_seeds",
        },
        {
          id: "s1",
          ru: "1 семя не касается стебля",
          kk: "1 тұқым сабақтан бөлінді",
          check: { kind: "moved", model: "M02", body: "base", min: 0.04 },
          points: 10,
          group: "m02_seeds",
        },
      ],
    },
    {
      id: "M03",
      ru: "Перевернуть камень",
      kk: "Тасты аудару",
      label: bgXY(0.055, 0.43),
      items: [
        {
          id: "flag",
          ru: "Исследовательский флажок опущен",
          kk: "Зерттеу жалауы түсірілген",
          check: {
            kind: "any",
            checks: [
              { kind: "joint", model: "M03", joint: "rock", min: 45 },
              { kind: "moved", model: "M03", body: "flag", min: 0.025 },
            ],
          },
          points: 20,
        },
        {
          id: "return",
          ru: "Бонус: камень возвращён в исходное положение",
          kk: "Бонус: тас бастапқы орнына қайтарылды",
          check: {
            kind: "all",
            checks: [
              { kind: "moved", model: "M03", body: "flag", min: 0.025 },
              { kind: "joint", model: "M03", joint: "rock", min: -12, max: 12 },
            ],
          },
          points: 10,
        },
      ],
    },
    {
      id: "M04",
      ru: "Счастливые листья",
      kk: "Бақытты жапырақтар",
      label: bgXY(0.08, 0.17),
      // Critical rulebook rule: if katydid (nest base) is knocked out of leaf habitat (> 8 cm), entire mission scores 0!
      failIf: { kind: "moved", model: "M04", body: "base", min: 0.08 },
      items: [
        {
          id: "leaf1",
          ru: "Лист 1 полностью извлечён из гнезда",
          kk: "1-жапырақ ұядан толық алынды",
          check: { kind: "moved", model: "M04", body: "base#1", min: 0.07 },
          points: 10,
        },
        {
          id: "leaf2",
          ru: "Бонус: лист 2 извлечён, кузнечик на месте",
          kk: "Бонус: 2-жапырақ алынды, шегіртке орнында",
          check: {
            kind: "all",
            checks: [
              { kind: "moved", model: "M04", body: "base#1", min: 0.07 },
              { kind: "moved", model: "M04", body: "base#2", min: 0.07 },
              { kind: "moved", model: "M04", body: "base", max: 0.04 },
            ],
          },
          points: 20,
        },
      ],
    },
    {
      id: "M05",
      ru: "Тянущиеся корни",
      kk: "Созылған тамырлар",
      label: bgXY(0.16, 0.085),
      items: [
        {
          id: "full",
          ru: "Корень полностью выдвинут (≥ 14 см)",
          kk: "Тамыр толық созылды (≥ 14 см)",
          check: { kind: "moved", model: "M05", body: "base", min: 0.14 },
          points: 20,
          group: "m05_root",
        },
        {
          id: "part",
          ru: "Корень частично выдвинут (≥ 5 см)",
          kk: "Тамыр жартылай созылды (≥ 5 см)",
          check: { kind: "moved", model: "M05", body: "base", min: 0.05 },
          points: 10,
          group: "m05_root",
        },
      ],
    },
    {
      id: "M06",
      ru: "Безумие муравьёв-листорезов",
      kk: "Жапырақ кескіш құмырсқалар",
      label: bgXY(0.77, 0.1),
      items: [
        {
          id: "f4",
          ru: "Муравей у гнезда: 4 фрагмента листьев",
          kk: "Құмырсқа ұяда: 4 жапырақ бөлігі",
          check: { kind: "moved", model: "M06", body: "base", min: 0.16 },
          points: 40,
          group: "m06_ant",
        },
        {
          id: "f3",
          ru: "Муравей у гнезда: 3 фрагмента листьев",
          kk: "Құмырсқа ұяда: 3 жапырақ бөлігі",
          check: { kind: "moved", model: "M06", body: "base", min: 0.12 },
          points: 30,
          group: "m06_ant",
        },
        {
          id: "f2",
          ru: "Муравей у гнезда: 2 фрагмента листьев",
          kk: "Құмырсқа ұяда: 2 жапырақ бөлігі",
          check: { kind: "moved", model: "M06", body: "base", min: 0.08 },
          points: 20,
          group: "m06_ant",
        },
        {
          id: "f1",
          ru: "Муравей у гнезда: 1 фрагмент листа",
          kk: "Құмырсқа ұяда: 1 жапырақ бөлігі",
          check: { kind: "moved", model: "M06", body: "base", min: 0.04 },
          points: 10,
          group: "m06_ant",
        },
      ],
    },
    {
      id: "M07",
      ru: "Огромный гриб",
      kk: "Алып саңырауқұлақ",
      label: bgXY(0.3, 0.11),
      noEquipment: "M07",
      items: [
        {
          id: "extend",
          ru: "Мицелий полностью выдвинут",
          kk: "Мицелий толық созылды",
          check: { kind: "moved", model: "M07", body: "base", min: 0.08 },
          points: 20,
        },
        {
          id: "link",
          ru: "Бонус: связь мицелия и выдвинутого корня",
          kk: "Бонус: мицелий мен тамыр байланысы",
          check: {
            kind: "all",
            checks: [
              { kind: "moved", model: "M07", body: "base", min: 0.08 },
              { kind: "moved", model: "M05", body: "base", min: 0.14 },
            ],
          },
          points: 10,
        },
      ],
    },
    {
      id: "M08",
      ru: "Опутанное дерево",
      kk: "Шырмалған ағаш",
      label: bgXY(0.45, 0.09),
      items: [
        {
          id: "vine",
          ru: "Лиана распутана и касается коврика",
          kk: "Лиана шешіліп кілемшеге тиді",
          check: {
            kind: "any",
            checks: [
              { kind: "moved", model: "M08", body: "base#1", min: 0.08 },
              { kind: "tipped", model: "M08", body: "base#1", minDeg: 35 },
            ],
          },
          points: 30,
        },
      ],
    },
    {
      id: "M09",
      ru: "Исследовательская платформа",
      kk: "Зерттеу платформасы",
      label: bgXY(0.71, 0.45),
      noEquipment: "M09",
      items: [
        {
          id: "plat",
          ru: "Исследовательская платформа поднята",
          kk: "Зерттеу платформасы көтерілді",
          check: { kind: "moved", model: "M09", body: "base", min: 0.05 },
          points: 10,
        },
        {
          id: "cam",
          ru: "Фотоловушка развёрнута",
          kk: "Фототұзақ ашылды",
          check: { kind: "moved", model: "M09", body: "base", min: 0.10 },
          points: 10,
        },
        {
          id: "seed",
          ru: "Семя больше не касается дерева",
          kk: "Тұқым ағашқа тимейді",
          check: { kind: "moved", model: "M09", body: "base", min: 0.15 },
          points: 10,
        },
      ],
    },
    {
      id: "M10",
      ru: "Хрупкие микросреды",
      kk: "Нәзік микроорталар",
      label: [-0.56, 0.25],
      items: [
        {
          id: "spider",
          ru: "Среда паука на исходном месте (≤ 2.5 см)",
          kk: "Өрмекші ортасы бастапқы орнында",
          check: { kind: "moved", model: "spider_habitat", max: 0.025 },
          points: 10,
        },
        {
          id: "snail",
          ru: "Среда улитки на исходном месте (≤ 2.5 см)",
          kk: "Ұлу ортасы бастапқы орнында",
          check: { kind: "moved", model: "snail_habitat", max: 0.025 },
          points: 10,
        },
      ],
    },
    {
      id: "M11",
      ru: "Окно в прошлое",
      kk: "Өткенге терезе",
      label: [0.22, -0.34],
      items: [
        {
          id: "cover",
          ru: "Крышка корней опущена на коврик",
          kk: "Тамыр қақпағы кілемшеге түсірілді",
          check: {
            kind: "any",
            checks: [
              { kind: "joint", model: "window_past", joint: "hinge", min: 65 },
              { kind: "joint", model: "window_past", joint: "hinge", max: -65 },
            ],
          },
          points: 20,
        },
      ],
    },
    {
      id: "M12",
      ru: "Старейшина леса",
      kk: "Орман ақсақалы",
      label: bgXY(0.95, 0.34),
      noEquipment: "M10",
      items: [
        {
          id: "cane",
          ru: "Опора (трость) поднята и касается дерева",
          kk: "Тірек таяғы көтеріліп ағашқа тиді",
          check: { kind: "moved", model: "M10", body: "base#1", min: 0.05 },
          points: 20,
        },
        {
          id: "tie",
          ru: "Поддерживающая стяжка надета на столбик",
          kk: "Тірек байламы бағанға кигізілді",
          check: { kind: "moved", model: "M10", body: "base", min: 0.05 },
          points: 10,
        },
      ],
    },
    {
      id: "M13",
      ru: "Ключевой вид (Док Шахта)",
      kk: "Негізгі түр (Шахта догы)",
      label: bgXY(0.945, 0.12),
      items: [
        {
          id: "restore",
          ru: "Ключевой вид на платформе и деревья подняты",
          kk: "Негізгі түр платформада, ағаштар көтерілді",
          check: {
            kind: "all",
            checks: [
              { kind: "near", modelA: "keystone_piece", modelB: "M11", bodyB: "base", maxDist: 0.24 },
              { kind: "moved", model: "M11", body: "base#1", min: 0.05 },
            ],
          },
          points: 30,
        },
      ],
    },
    {
      id: "M14",
      ru: "Семена обновления (Док Ферма)",
      kk: "Жаңару тұқымдары (Ферма догы)",
      label: bgXY(0.5, 0.46),
      items: [
        {
          id: "seed1_in",
          ru: "Семя 1 в станции пересадки",
          kk: "1-тұқым отырғызу станциясында",
          check: { kind: "near", modelA: "seed1", modelB: "M12", bodyB: "base", maxDist: 0.22 },
          points: 5,
        },
        {
          id: "seed1_mat",
          ru: "Семя 1 касается коврика в станции",
          kk: "1-тұқым станцияда кілемшеге тиеді",
          check: {
            kind: "all",
            checks: [
              { kind: "near", modelA: "seed1", modelB: "M12", bodyB: "base", maxDist: 0.22 },
              { kind: "inHeight", model: "seed1", max: 0.035 },
            ],
          },
          points: 5,
        },
        {
          id: "seed2_in",
          ru: "Семя 2 в станции пересадки",
          kk: "2-тұқым отырғызу станциясында",
          check: { kind: "near", modelA: "seed2", modelB: "M12", bodyB: "base", maxDist: 0.22 },
          points: 5,
        },
        {
          id: "seed2_mat",
          ru: "Семя 2 касается коврика в станции",
          kk: "2-тұқым станцияда кілемшеге тиеді",
          check: {
            kind: "all",
            checks: [
              { kind: "near", modelA: "seed2", modelB: "M12", bodyB: "base", maxDist: 0.22 },
              { kind: "inHeight", model: "seed2", max: 0.035 },
            ],
          },
          points: 5,
        },
        {
          id: "seed3_in",
          ru: "Семя 3 в станции пересадки",
          kk: "3-тұқым отырғызу станциясында",
          check: { kind: "near", modelA: "seed3", modelB: "M12", bodyB: "base", maxDist: 0.22 },
          points: 5,
        },
        {
          id: "seed3_mat",
          ru: "Семя 3 касается коврика в станции",
          kk: "3-тұқым станцияда кілемшеге тиеді",
          check: {
            kind: "all",
            checks: [
              { kind: "near", modelA: "seed3", modelB: "M12", bodyB: "base", maxDist: 0.22 },
              { kind: "inHeight", model: "seed3", max: 0.035 },
            ],
          },
          points: 5,
        },
        {
          id: "seed4_in",
          ru: "Семя 4 в станции пересадки",
          kk: "4-тұқым отырғызу станциясында",
          check: { kind: "near", modelA: "seed4", modelB: "M12", bodyB: "base", maxDist: 0.22 },
          points: 5,
        },
        {
          id: "seed4_mat",
          ru: "Семя 4 касается коврика в станции",
          kk: "4-тұқым станцияда кілемшеге тиеді",
          check: {
            kind: "all",
            checks: [
              { kind: "near", modelA: "seed4", modelB: "M12", bodyB: "base", maxDist: 0.22 },
              { kind: "inHeight", model: "seed4", max: 0.035 },
            ],
          },
          points: 5,
        },
      ],
    },
    {
      id: "M15",
      ru: "Биоцентрическая архитектура (Док Город)",
      kk: "Биоорталық сәулет (Қала догы)",
      label: bgXY(0.65, 0.915),
      items: [
        {
          id: "canopy",
          ru: "Навес для гнездования поднят",
          kk: "Ұя салу қалқасы көтерілді",
          check: { kind: "moved", model: "M13", body: "base", min: 0.05 },
          points: 10,
        },
        {
          id: "skylight",
          ru: "Световой люк сада задвинут внутрь",
          kk: "Бақша жарық люгі толық кіргізілді",
          check: { kind: "moved", model: "M13", body: "base#1", min: 0.05 },
          points: 10,
        },
        {
          id: "compost",
          ru: "Люк компоста открыт и касается коврика",
          kk: "Компост люгі ашылып кілемшеге тиді",
          check: { kind: "moved", model: "M13", body: "base", min: 0.12 },
          points: 10,
        },
        {
          id: "ecobonus",
          ru: "Эко-бонус дока «Город»: световой люк задвинут",
          kk: "«Қала» догы эко-бонусы: жарық люгі",
          check: { kind: "moved", model: "M13", body: "base#1", min: 0.05 },
          points: 10,
        },
      ],
    },
  ],
  // Real weighted LEGO models placed cleanly with zero wall/model overlaps.
  decor: [
    at("M01", 0.4, 0.90, 0, { loose: true }),
    at("M02", 0.32, 0.54, 0, { loose: true }),
    at("M03", 0.055, 0.43, 0, { dualLockForceN: 10, pieces: { rock: { limits: [0, 178] } } }),
    at("M04", 0.08, 0.17, 90, { loose: true }),
    at("M05", 0.16, 0.085, 0, { loose: true }),
    at("M06", 0.77, 0.10, 0, { loose: true }),
    at("M07", 0.30, 0.11, 0, { loose: true }),
    at("M08", 0.45, 0.09, 0, { loose: true }),
    at("M09", 0.71, 0.45, 0, { loose: true }),
    // Forest Elder (mission 12), at the right wall.
    at("M10", 0.95, 0.34, 0, { loose: true }),
    // Interchangeable Dock 1 (Mine dock -> M13 Keystone Species)
    at("M11", 0.945, 0.12, 90, { loose: true }),
    // Interchangeable Dock 2 (Farm dock -> M14 Seeds of Renewal)
    at("M12", 0.5, 0.46, 0, { loose: true }),
    // Interchangeable Dock 3 (City dock -> M15 Biocentric Architecture)
    at("M13", 0.65, 0.915, 0, { loose: true }),
  ],
};

/** All built-in seasons available in the simulator. */
export const SEASONS: SeasonDef[] = [BIOGLOW_SEASON, PRACTICE_SEASON];
