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
  /** A body's vertical elevation (y, meters) is within [min, max] (e.g. lifted off the mat). */
  | { kind: "inHeight"; model: string; body?: string; min?: number; max?: number }
  /** Two bodies/pieces are physically in contact or within tolerance (m). */
  | { kind: "touching"; modelA: string; bodyA?: string; modelB: string; bodyB?: string; tolerance?: number };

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
// BIOGLOW: the team's mat picture, driving practice only (no models, no missions).
// ---------------------------------------------------------------------------

/** The picture is 922 × 525; at the full table width that makes the mat this long. */
const BIOGLOW_MAT = { image: "/bioglow.webp", length: (1.143 * 922) / 525, width: 1.143 };
/** Launch areas: squares inside the quarter circles in the two south corners. */
const LAUNCH = 0.4;
const launchX = BIOGLOW_MAT.length / 2 - LAUNCH / 2;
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
  precisionPoints: [0, 5, 10, 15, 20, 25, 30],
  homes: {
    left: { id: "homeL", x: -launchX, z: HALF_W - LAUNCH / 2, w: LAUNCH, d: LAUNCH, color: "#f5503b", ru: "База", kk: "База" },
    right: { id: "homeR", x: launchX, z: HALF_W - LAUNCH / 2, w: LAUNCH, d: LAUNCH, color: "#3b6ff5", ru: "База", kk: "База" },
  },
  zones: [],
  models: [],
  missions: [
    {
      id: "M03",
      ru: "Скала (шарнир)",
      kk: "Жартас (топса)",
      items: [
        {
          id: "flip",
          ru: "Скала откинута (≥ 45°)",
          kk: "Жартас ашылған (≥ 45°)",
          check: { kind: "joint", model: "M03", joint: "rock", min: 45 },
          points: 20,
        },
      ],
    },
  ],
  // Where the photos show them (fractions of the mat picture; rot = degrees).
  decor: [
    at("M01", 0.4, 0.91),
    at("M02", 0.32, 0.54),
    at("M03", 0.05, 0.43, 0, { pieces: { rock: { limits: [0, 178] } } }),
    at("M04", 0.075, 0.17, 90),
    at("M05", 0.19, 0.08),
    at("M06", 0.77, 0.09),
    at("M07", 0.28, 0.1),
    at("M08", 0.39, 0.09),
    at("M09", 0.71, 0.45),
    // Forest Elder (mission 12), at the right wall.
    at("M10", 0.955, 0.34),
    at("M11", 0.955, 0.12, 90),
    at("M12", 0.5, 0.46),
    at("M13", 0.65, 0.93),
  ],
};

/** All built-in seasons available in the simulator. */
export const SEASONS: SeasonDef[] = [BIOGLOW_SEASON, PRACTICE_SEASON];
