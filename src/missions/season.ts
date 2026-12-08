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
  /**
   * A hinge has at some time during the match turned to at least `min` (or at
   * most `max`) degrees: a latch that stays tripped (a flag that drops for good).
   */
  | { kind: "jointReached"; model: string; joint: string; min?: number; max?: number }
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
  /**
   * false: the mission model has no working mechanism in the simulator yet, so the
   * mission cannot really be done and never scores (no points for just shoving the model).
   */
  modelled?: boolean;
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
  // Only the official mission models (baked from the LEGO building instructions, see `decor`).
  models: [],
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
      modelled: false,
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
      modelled: false,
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
          // The flag drops for good once the rock has rolled over (official video).
          check: { kind: "jointReached", model: "M03", joint: "rock", max: -150 },
          points: 20,
        },
        {
          id: "return",
          ru: "Бонус: камень возвращён в исходное положение",
          kk: "Бонус: тас бастапқы орнына қайтарылды",
          check: {
            kind: "all",
            checks: [
              { kind: "jointReached", model: "M03", joint: "rock", max: -150 },
              { kind: "joint", model: "M03", joint: "rock", min: -12, max: 12 },
            ],
          },
          points: 10,
        },
      ],
    },
    {
      id: "M04",
      modelled: false,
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
      // Arm angle from the start pose (south, horn down) towards north: 178 = fully over.
      noEquipment: "M05",
      items: [
        {
          id: "full",
          ru: "Корень полностью выдвинут",
          kk: "Тамыр толық созылды",
          check: { kind: "joint", model: "M05", joint: "arm", min: 150 },
          points: 20,
          group: "m05_root",
        },
        {
          id: "part",
          ru: "Корень частично выдвинут",
          kk: "Тамыр жартылай созылды",
          check: { kind: "joint", model: "M05", joint: "arm", min: 45 },
          points: 10,
          group: "m05_root",
        },
      ],
    },
    {
      id: "M06",
      modelled: false,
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
      modelled: false,
      ru: "Огромный гриб",
      kk: "Алып саңырауқұлақ",
      label: bgXY(0.82, 0.1),
      noEquipment: "M06",
      items: [
        {
          id: "extend",
          ru: "Мицелий полностью выдвинут",
          kk: "Мицелий толық созылды",
          check: { kind: "moved", model: "M06", body: "base", min: 0.08 },
          points: 20,
        },
      ],
    },
    {
      id: "M08",
      ru: "Опутанное дерево",
      kk: "Шырмалған ағаш",
      label: bgXY(0.27, 0.09),
      items: [
        {
          id: "vine",
          ru: "Лиана распутана и касается коврика",
          kk: "Лиана шешіліп кілемшеге тиді",
          // The vine tips over south from standing (~5°) and lies on the mat at ~95°.
          check: { kind: "joint", model: "M07", joint: "vine", min: 75 },
          points: 30,
        },
      ],
    },
    {
      id: "M09",
      modelled: false,
      ru: "Исследовательская платформа",
      kk: "Зерттеу платформасы",
      label: bgXY(0.33, 0.09),
      noEquipment: "M07",
      items: [
        {
          id: "plat",
          ru: "Исследовательская платформа поднята",
          kk: "Зерттеу платформасы көтерілді",
          check: { kind: "moved", model: "M07", body: "base", min: 0.05 },
          points: 10,
        },
        {
          id: "cam",
          ru: "Фотоловушка развёрнута",
          kk: "Фототұзақ ашылды",
          check: { kind: "moved", model: "M07", body: "base", min: 0.10 },
          points: 10,
        },
        {
          id: "seed",
          ru: "Семя больше не касается дерева",
          kk: "Тұқым ағашқа тимейді",
          check: { kind: "moved", model: "M07", body: "base", min: 0.15 },
          points: 10,
        },
      ],
    },
    {
      id: "M10",
      ru: "Хрупкие микросреды",
      kk: "Нәзік микроорталар",
      label: bgXY(0.45, 0.09),
      noEquipment: "M08",
      items: [
        {
          id: "spider",
          ru: "Среда паука на исходном месте",
          kk: "Өрмекші ортасы бастапқы орнында",
          check: { kind: "moved", model: "M08", body: "base#1", max: 0.02 },
          points: 10,
        },
        {
          id: "snail",
          ru: "Среда улитки на исходном месте",
          kk: "Ұлу ортасы бастапқы орнында",
          check: { kind: "moved", model: "M08", body: "base", max: 0.02 },
          points: 10,
        },
      ],
    },
    {
      id: "M11",
      modelled: false,
      ru: "Окно в прошлое",
      kk: "Өткенге терезе",
      label: bgXY(0.71, 0.45),
      items: [
        {
          id: "cover",
          ru: "Крышка корней опущена на коврик",
          kk: "Тамыр қақпағы кілемшеге түсірілді",
          check: { kind: "moved", model: "M09", body: "base", min: 0.03 },
          points: 20,
        },
      ],
    },
    {
      id: "M12",
      modelled: false,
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
      modelled: false,
      ru: "Ключевой вид (Док Шахта)",
      kk: "Негізгі түр (Шахта догы)",
      label: bgXY(0.945, 0.12),
      items: [
        {
          id: "restore",
          ru: "Деревья на платформе подняты",
          kk: "Платформадағы ағаштар көтерілді",
          check: { kind: "moved", model: "M11", body: "base#1", min: 0.05 },
          points: 30,
        },
      ],
    },
    {
      id: "M14",
      modelled: false,
      ru: "Семена обновления (Док Ферма)",
      kk: "Жаңару тұқымдары (Ферма догы)",
      items: [
        {
          id: "seeds",
          ru: "Семена в станции пересадки (5 за каждое)",
          kk: "Тұқымдар отырғызу станциясында (әрқайсысы 5)",
          check: { kind: "any", checks: [] },
          points: 15,
        },
        {
          id: "mat",
          ru: "Бонус: и касаются коврика (+5 за каждое)",
          kk: "Бонус: кілемшеге тиіп тұр (+5 әрқайсысы)",
          check: { kind: "any", checks: [] },
          points: 15,
        },
      ],
    },
    {
      id: "M15",
      modelled: false,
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
    at("M01", 0.4, 0.90, 0),
    at("M02", 0.32, 0.54, 0),
    // Flip the Rock (official video): pushed from the south, the rock rolls over to the
    // north on an axis about its middle, x along the model, and lies upside down.
    at("M03", 0.055, 0.43, 0, { dualLockForceN: 10, pieces: { rock: { limits: [-178, 0], pivot: [0, 32, -14], clearsMat: true, friction: 0.3 } } }),
    at("M04", 0.08, 0.17, 90),
    // Reaching Roots (M05): the arm turns on its axle; it starts pointing south, horn down,
    // and is lifted up and over to the north (extended).
    at("M05", 0.16, 0.085, -90, { pieces: { arm: { startAngle: 180, limits: [0, 178], friction: 0.3 } } }),
    at("M06", 0.77, 0.10, 0),
    // Big tree: M08 Tangled — the vine (axle chain) stands beside the trunk on its foot bar;
    // tipped south over the bar's edge (pivot), it falls over onto the mat.
    at("M07", 0.30, 0.11, 0, { pieces: { vine: { friction: 0.05, pivot: [60, 1, -10], limits: [-5, 100] } } }),
    // Fragile Microhabitats (M10): spider + snail habitats on Dual Lock; a hard hit breaks them loose.
    at("M08", 0.45, 0.09, 0, { dualLockForceN: 8 }),
    at("M09", 0.71, 0.45, 0),
    // Forest Elder (mission 12), at the right wall.
    at("M10", 0.95, 0.34, 0),
    // Interchangeable Dock 1 (Mine dock -> M13 Keystone Species)
    at("M11", 0.945, 0.12, 90),
    // Interchangeable Dock 2 (Farm dock -> M14 Seeds of Renewal)
    at("M12", 0.5, 0.46, 0),
    // Interchangeable Dock 3 (City dock -> M15 Biocentric Architecture)
    at("M13", 0.65, 0.915, 0),
  ],
};

/** All built-in seasons available in the simulator. */
export const SEASONS: SeasonDef[] = [BIOGLOW_SEASON, PRACTICE_SEASON];
