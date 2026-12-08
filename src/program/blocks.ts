import { getLang } from "../i18n";
import { buildBioglowFullScratch, buildPracticeFullScratch } from "./scratchAutopilots";

export type BlockCategory = "motion" | "nav" | "motor" | "control" | "sensor" | "events";

export type BlockKind =
  | "move_straight"
  | "turn"
  | "curve"
  | "drive_settings"
  | "drive_continuous"
  | "drive_stop"
  | "nav_init"
  | "nav_goto"
  | "nav_turn_to"
  | "nav_sync_wall"
  | "motor_deg"
  | "motor_pos"
  | "motor_time"
  | "motor_stop"
  | "wait_sec"
  | "repeat"
  | "while_sensor"
  | "wait_sensor"
  | "if_sensor"
  | "drive_to_line"
  | "follow_line"
  | "drive_to_wall"
  | "reset_yaw"
  | "mission_banner"
  | "print_text"
  | "log_sensors";

export interface ScratchBlock {
  id: string;
  kind: BlockKind;
  params: Record<string, string | number>;
  /** Nested child blocks for C-shaped control blocks (`repeat`, `while_sensor`, `if_sensor`). */
  children?: ScratchBlock[];
  /** When true, block is muted/skipped during compilation (great for step-by-step debugging). */
  disabled?: boolean;
}

export interface BlockProgram {
  version: 1;
  name: string;
  blocks: ScratchBlock[];
}

export type ParamSpec =
  | {
      name: string;
      type: "number";
      default: number;
      min?: number;
      max?: number;
      step?: number;
      width?: number;
    }
  | {
      name: string;
      type: "text";
      default: string;
      width?: number;
    }
  | {
      name: string;
      type: "select";
      default: string;
      options: { value: string; ru: string; kk: string }[];
    };

export interface BlockSpec {
  kind: BlockKind;
  category: BlockCategory;
  /** True for C-shaped container blocks (`repeat`, `while_sensor`, `if_sensor`). */
  isContainer?: boolean;
  /** Template tokens: plain text or `{paramName}`. */
  ru: string;
  kk: string;
  params: ParamSpec[];
}

export const BLOCK_CATEGORIES: { id: BlockCategory; color: string; border: string; ru: string; kk: string }[] = [
  { id: "motion", color: "#d63b82", border: "#a82461", ru: "Движение", kk: "Қозғалыс" },
  { id: "nav", color: "#7c3aed", border: "#5b21b6", ru: "Навигация", kk: "Навигация" },
  { id: "motor", color: "#2d7ff9", border: "#1a5cc7", ru: "Моторы", kk: "Моторлар" },
  { id: "control", color: "#e68a19", border: "#b8680a", ru: "Управление", kk: "Басқару" },
  { id: "sensor", color: "#0ea5b7", border: "#0a7c8a", ru: "Датчики", kk: "Датчиктер" },
  { id: "events", color: "#cfa015", border: "#9e7708", ru: "Хаб", kk: "Хаб" },
];

const PORT_OPTS = ["A", "B", "C", "D", "E", "F"].map((p) => ({ value: p, ru: p, kk: p }));

const DIR_FWD_BACK = [
  { value: "fwd", ru: "вперёд", kk: "алға" },
  { value: "back", ru: "назад", kk: "артқа" },
];

const DIR_LR = [
  { value: "right", ru: "направо", kk: "оңға" },
  { value: "left", ru: "налево", kk: "солға" },
];

const ON_OFF = [
  { value: "on", ru: "вкл", kk: "қосулы" },
  { value: "off", ru: "выкл", kk: "өшірулі" },
];

const WALL_OPTS = [
  { value: "north", ru: "Север (−Z)", kk: "Солтүстік (−Z)" },
  { value: "south", ru: "Юг (+Z)", kk: "Оңтүстік (+Z)" },
  { value: "west", ru: "Запад (−X)", kk: "Батыс (−X)" },
  { value: "east", ru: "Восток (+X)", kk: "Шығыс (+X)" },
];

const SENSOR_COND_OPTS = [
  { value: "dist_lt", ru: "расстояние <", kk: "қашықтық <" },
  { value: "dist_gt", ru: "расстояние >", kk: "қашықтық >" },
  { value: "refl_lt", ru: "отражение <", kk: "шағылыс <" },
  { value: "refl_gt", ru: "отражение >", kk: "шағылыс >" },
  { value: "force_pressed", ru: "кнопка нажата", kk: "батырма басылған" },
];

export const BLOCK_SPECS: BlockSpec[] = [
  // ---- Motion (Movement) ----
  {
    kind: "move_straight",
    category: "motion",
    ru: "ехать {dir} на {dist} мм",
    kk: "{dir} {dist} мм жүру",
    params: [
      { name: "dir", type: "select", default: "fwd", options: DIR_FWD_BACK },
      { name: "dist", type: "number", default: 250, min: 1, max: 3000, step: 10, width: 54 },
    ],
  },
  {
    kind: "turn",
    category: "motion",
    ru: "повернуть {dir} на {deg} °",
    kk: "{dir} {deg} ° бұрылу",
    params: [
      { name: "dir", type: "select", default: "right", options: DIR_LR },
      { name: "deg", type: "number", default: 90, min: 1, max: 720, step: 5, width: 48 },
    ],
  },
  {
    kind: "curve",
    category: "motion",
    ru: "дуга радиусом {radius} мм на {deg} °",
    kk: "{radius} мм доғамен {deg} ° бұрылу",
    params: [
      { name: "radius", type: "number", default: 160, min: 20, max: 1500, step: 10, width: 52 },
      { name: "deg", type: "number", default: 90, min: -360, max: 360, step: 5, width: 48 },
    ],
  },
  {
    kind: "drive_settings",
    category: "motion",
    ru: "скорость {speed} мм/с, поворот {turnRate} °/с, гиро {gyro}",
    kk: "жылдамдық {speed} мм/с, бұрылу {turnRate} °/с, гиро {gyro}",
    params: [
      { name: "speed", type: "number", default: 280, min: 30, max: 600, step: 10, width: 50 },
      { name: "turnRate", type: "number", default: 140, min: 20, max: 360, step: 10, width: 48 },
      { name: "gyro", type: "select", default: "on", options: ON_OFF },
    ],
  },
  {
    kind: "drive_continuous",
    category: "motion",
    ru: "начать ехать: скор. {speed} руль {turn}",
    kk: "жүруді бастау: жылд. {speed} рөл {turn}",
    params: [
      { name: "speed", type: "number", default: 200, min: -500, max: 500, step: 10, width: 50 },
      { name: "turn", type: "number", default: 0, min: -300, max: 300, step: 10, width: 44 },
    ],
  },
  {
    kind: "drive_stop",
    category: "motion",
    ru: "остановить движение",
    kk: "қозғалысты тоқтату",
    params: [],
  },

  // ---- Navigation (Closed-loop FLL Odometry + Gyro + Wall Sync) ----
  {
    kind: "nav_init",
    category: "nav",
    ru: "старт поля: X {x} мм, Z {z} мм, курс {yaw} °",
    kk: "алаң старты: X {x} мм, Z {z} мм, бағыт {yaw} °",
    params: [
      { name: "x", type: "number", default: -981, min: -1200, max: 1200, step: 10, width: 58 },
      { name: "z", type: "number", default: 272, min: -600, max: 600, step: 10, width: 54 },
      { name: "yaw", type: "number", default: 0, min: -180, max: 180, step: 5, width: 46 },
    ],
  },
  {
    kind: "nav_goto",
    category: "nav",
    ru: "ехать в X {x} мм, Z {z} мм ({dir})",
    kk: "X {x} мм, Z {z} мм нүктесіне ({dir})",
    params: [
      { name: "x", type: "number", default: 0, min: -1200, max: 1200, step: 10, width: 56 },
      { name: "z", type: "number", default: 0, min: -600, max: 600, step: 10, width: 54 },
      { name: "dir", type: "select", default: "fwd", options: DIR_FWD_BACK },
    ],
  },
  {
    kind: "nav_turn_to",
    category: "nav",
    ru: "повернуть на курс {deg} ° (гиро)",
    kk: "{deg} ° бағытына бұрылу (гиро)",
    params: [{ name: "deg", type: "number", default: 0, min: -180, max: 180, step: 5, width: 48 }],
  },
  {
    kind: "nav_sync_wall",
    category: "nav",
    ru: "калибровать {wall} по УЗ ({port})",
    kk: "{wall} қабырғасын УЗ ({port}) калибрлеу",
    params: [
      { name: "wall", type: "select", default: "west", options: WALL_OPTS },
      { name: "port", type: "select", default: "F", options: PORT_OPTS },
    ],
  },

  // ---- Motors (Arm / Attachments) ----
  {
    kind: "motor_deg",
    category: "motor",
    ru: "мотор {port} повернуть на {deg} ° со скор. {speed}",
    kk: "{port} моторын {deg} ° бұру ({speed} °/с)",
    params: [
      { name: "port", type: "select", default: "C", options: PORT_OPTS },
      { name: "deg", type: "number", default: 90, min: -1080, max: 1080, step: 10, width: 48 },
      { name: "speed", type: "number", default: 400, min: 30, max: 900, step: 25, width: 50 },
    ],
  },
  {
    kind: "motor_pos",
    category: "motor",
    ru: "мотор {port} в позицию {pos} ° со скор. {speed}",
    kk: "{port} моторын {pos} ° күйіне ({speed} °/с)",
    params: [
      { name: "port", type: "select", default: "C", options: PORT_OPTS },
      { name: "pos", type: "number", default: 0, min: -360, max: 360, step: 10, width: 46 },
      { name: "speed", type: "number", default: 400, min: 30, max: 900, step: 25, width: 50 },
    ],
  },
  {
    kind: "motor_time",
    category: "motor",
    ru: "мотор {port} крутить {sec} сек со скор. {speed}",
    kk: "{port} моторын {sec} сек айналдыру ({speed})",
    params: [
      { name: "port", type: "select", default: "C", options: PORT_OPTS },
      { name: "sec", type: "number", default: 0.5, min: 0.05, max: 10, step: 0.1, width: 44 },
      { name: "speed", type: "number", default: 300, min: -900, max: 900, step: 25, width: 50 },
    ],
  },
  {
    kind: "motor_stop",
    category: "motor",
    ru: "мотор {port} остановить",
    kk: "{port} моторын тоқтату",
    params: [{ name: "port", type: "select", default: "C", options: PORT_OPTS }],
  },

  // ---- Control ----
  {
    kind: "wait_sec",
    category: "control",
    ru: "ждать {sec} сек",
    kk: "{sec} сек күту",
    params: [{ name: "sec", type: "number", default: 0.5, min: 0.05, max: 30, step: 0.1, width: 46 }],
  },
  {
    kind: "repeat",
    category: "control",
    isContainer: true,
    ru: "повторить {times} раз",
    kk: "{times} рет қайталау",
    params: [{ name: "times", type: "number", default: 4, min: 1, max: 100, step: 1, width: 42 }],
  },
  {
    kind: "while_sensor",
    category: "control",
    isContainer: true,
    ru: "пока порт {port}: {cond} {val}",
    kk: "{port} порты {cond} {val} болғанша",
    params: [
      { name: "port", type: "select", default: "F", options: PORT_OPTS },
      { name: "cond", type: "select", default: "dist_gt", options: SENSOR_COND_OPTS },
      { name: "val", type: "number", default: 120, min: 0, max: 2000, step: 10, width: 50 },
    ],
  },
  {
    kind: "if_sensor",
    category: "control",
    isContainer: true,
    ru: "если порт {port}: {cond} {val}",
    kk: "егер {port} порты {cond} {val}",
    params: [
      { name: "port", type: "select", default: "F", options: PORT_OPTS },
      { name: "cond", type: "select", default: "dist_lt", options: SENSOR_COND_OPTS },
      { name: "val", type: "number", default: 150, min: 0, max: 2000, step: 10, width: 50 },
    ],
  },
  {
    kind: "wait_sensor",
    category: "control",
    ru: "ждать пока порт {port}: {cond} {val}",
    kk: "{port} порты {cond} {val} болғанша күту",
    params: [
      { name: "port", type: "select", default: "F", options: PORT_OPTS },
      { name: "cond", type: "select", default: "dist_lt", options: SENSOR_COND_OPTS },
      { name: "val", type: "number", default: 120, min: 0, max: 2000, step: 10, width: 50 },
    ],
  },

  // ---- Sensors (High-level LEGO SPIKE helper blocks!) ----
  {
    kind: "drive_to_wall",
    category: "sensor",
    ru: "ехать со скор. {speed} до стены < {mm} мм (порт {port})",
    kk: "{speed} жылд. кедергіге < {mm} мм дейін ({port})",
    params: [
      { name: "speed", type: "number", default: 200, min: 40, max: 450, step: 10, width: 48 },
      { name: "mm", type: "number", default: 120, min: 45, max: 1500, step: 10, width: 48 },
      { name: "port", type: "select", default: "F", options: PORT_OPTS },
    ],
  },
  {
    kind: "drive_to_line",
    category: "sensor",
    ru: "ехать со скор. {speed} до чёрной линии (порт {port})",
    kk: "{speed} жылд. қара сызыққа дейін ({port})",
    params: [
      { name: "speed", type: "number", default: 150, min: 40, max: 350, step: 10, width: 48 },
      { name: "port", type: "select", default: "E", options: PORT_OPTS },
    ],
  },
  {
    kind: "follow_line",
    category: "sensor",
    ru: "ехать по линии {sec} сек со скор. {speed} (порт {port})",
    kk: "сызықпен {sec} сек жүру, жылд. {speed} ({port})",
    params: [
      { name: "sec", type: "number", default: 2.0, min: 0.2, max: 30, step: 0.2, width: 44 },
      { name: "speed", type: "number", default: 120, min: 40, max: 280, step: 10, width: 48 },
      { name: "port", type: "select", default: "E", options: PORT_OPTS },
    ],
  },
  {
    kind: "log_sensors",
    category: "sensor",
    ru: "показать датчики: цвет {cPort}, УЗ {dPort}, гиро",
    kk: "датчиктерді көрсету: түс {cPort}, УЗ {dPort}, гиро",
    params: [
      { name: "cPort", type: "select", default: "E", options: PORT_OPTS },
      { name: "dPort", type: "select", default: "F", options: PORT_OPTS },
    ],
  },

  // ---- Events / Hub ----
  {
    kind: "mission_banner",
    category: "events",
    ru: "🏁 Этап: {label}",
    kk: "🏁 Кезең: {label}",
    params: [{ name: "label", type: "text", default: "M01 Миссия", width: 145 }],
  },
  {
    kind: "reset_yaw",
    category: "events",
    ru: "сбросить гироскоп в 0°",
    kk: "гироскопты 0°-қа нөлдеу",
    params: [],
  },
  {
    kind: "print_text",
    category: "events",
    ru: "вывести в лог «{text}»",
    kk: "логқа жазу «{text}»",
    params: [{ name: "text", type: "text", default: "Готово!", width: 110 }],
  },
];

const SPEC_MAP = new Map<BlockKind, BlockSpec>(BLOCK_SPECS.map((s) => [s.kind, s]));

export function getBlockSpec(kind: BlockKind): BlockSpec {
  const s = SPEC_MAP.get(kind);
  if (!s) throw new Error(`Unknown Scratch block kind: ${kind}`);
  return s;
}

export function getCategoryColor(cat: BlockCategory): { color: string; border: string } {
  const c = BLOCK_CATEGORIES.find((x) => x.id === cat) ?? BLOCK_CATEGORIES[0];
  return { color: c.color, border: c.border };
}

let uidSeq = 1;
export function nextBlockId(): string {
  return `b_${Date.now().toString(36)}_${(uidSeq++).toString(36)}`;
}

/** Create a new ScratchBlock with default parameter values from its spec. */
export function createBlock(
  kind: BlockKind,
  overrides?: Record<string, string | number>,
  children?: ScratchBlock[],
): ScratchBlock {
  const spec = getBlockSpec(kind);
  const params: Record<string, string | number> = {};
  for (const p of spec.params) params[p.name] = p.default;
  if (overrides) Object.assign(params, overrides);
  return {
    id: nextBlockId(),
    kind,
    params,
    ...(spec.isContainer ? { children: children ?? [] } : {}),
  };
}

/** Deep clone a block (or block tree) assigning fresh IDs. */
export function cloneBlock(b: ScratchBlock): ScratchBlock {
  return {
    id: nextBlockId(),
    kind: b.kind,
    params: { ...b.params },
    ...(b.disabled ? { disabled: true } : {}),
    ...(b.children ? { children: b.children.map(cloneBlock) } : {}),
  };
}

export function cloneProgram(p: BlockProgram): BlockProgram {
  return { version: 1, name: p.name, blocks: p.blocks.map(cloneBlock) };
}

function num(v: string | number | undefined, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function portLit(v: string | number | undefined, fallback = "C"): string {
  const s = String(v ?? fallback).toUpperCase();
  return ["A", "B", "C", "D", "E", "F"].includes(s) ? s : fallback;
}

function sensorConditionExpr(port: string, cond: string, val: number): string {
  const p = portLit(port, "F");
  if (cond === "dist_lt") return `(() => { const _d = distanceSensor(${p}).distance(); return _d > 0 && _d < ${val}; })()`;
  if (cond === "dist_gt") return `(() => { const _d = distanceSensor(${p}).distance(); return _d < 0 || _d > ${val}; })()`;
  if (cond === "refl_lt") return `colorSensor(${p}).reflection() < ${val}`;
  if (cond === "refl_gt") return `colorSensor(${p}).reflection() > ${val}`;
  if (cond === "force_pressed") return `forceSensor(${p}).pressed()`;
  return "false";
}

function hasNavBlocks(blocks: ScratchBlock[]): boolean {
  for (const b of blocks) {
    if (!b.disabled && (b.kind === "nav_init" || b.kind === "nav_goto" || b.kind === "nav_turn_to" || b.kind === "nav_sync_wall")) {
      return true;
    }
    if (b.children && hasNavBlocks(b.children)) return true;
  }
  return false;
}

const NAV_RUNTIME_PREAMBLE = `// Автопилот-навигация (одометрия + гироскоп + УЗ-калибровка бортов)
const _DEG = Math.PI / 180
const _WALL_X = 1181
const _WALL_Z = 571.5
const _SENSOR_FWD = 36
let _rx = -981, _rz = 271.5, _yawBias = 0
const _norm = (a) => ((a + 180) % 360 + 360) % 360 - 180
const _heading = () => _norm(hub.yaw() + _yawBias)
const _turnTo = async (deg) => {
  const err = _norm(deg - _heading())
  if (Math.abs(err) > 1.2) await drive.turn(err)
}
const _move = async (distMm) => {
  const d0 = drive.distance()
  await drive.straight(distMm)
  const actual = drive.distance() - d0
  const rad = _heading() * _DEG
  _rx += actual * Math.cos(rad)
  _rz += actual * Math.sin(rad)
}
const _goTo = async (tx, tz, rev = false) => {
  const dx = tx - _rx, dz = tz - _rz
  const dist = Math.hypot(dx, dz)
  if (dist < 6) return
  let targetDeg = Math.atan2(dz, dx) / _DEG
  if (rev) targetDeg = _norm(targetDeg + 180)
  await _turnTo(targetDeg)
  await _move(rev ? -dist : dist)
}
const _syncWall = async (wall, port) => {
  const eyes = distanceSensor(port)
  const ang = wall === "north" ? -90 : wall === "south" ? 90 : wall === "west" ? 180 : 0
  await _turnTo(ang)
  await wait(40)
  const d = eyes.distance()
  // Outlier-rejection gate (±360mm): rejects close mission models while correcting real tire-slip drift!
  if (wall === "north" && d > 45 && d < 1100) {
    const est = -_WALL_Z + d + _SENSOR_FWD
    if (Math.abs(est - _rz) < 360) _rz = est
  } else if (wall === "south" && d > 45 && d < 1100) {
    const est = _WALL_Z - d - _SENSOR_FWD
    if (Math.abs(est - _rz) < 360) _rz = est
  } else if (wall === "west" && d > 45 && d < 1800) {
    const est = -_WALL_X + d + _SENSOR_FWD
    if (Math.abs(est - _rx) < 360) _rx = est
  } else if (wall === "east" && d > 45 && d < 1800) {
    const est = _WALL_X - d - _SENSOR_FWD
    if (Math.abs(est - _rx) < 360) _rx = est
  }
}
`;

function compileList(blocks: ScratchBlock[], indent: string, useNav: boolean): string[] {
  const lines: string[] = [];
  for (const b of blocks) {
    if (b.disabled) {
      lines.push(`${indent}// [пропущено: ${b.kind}]`);
      continue;
    }
    const p = b.params;
    lines.push(`${indent}if (typeof __step === "function") __step(${JSON.stringify(b.id)})`);
    switch (b.kind) {
      case "move_straight": {
        const d = Math.abs(num(p.dist, 200));
        const signed = p.dir === "back" ? -d : d;
        lines.push(useNav ? `${indent}await _move(${signed})` : `${indent}await drive.straight(${signed})`);
        break;
      }
      case "turn": {
        const deg = Math.abs(num(p.deg, 90));
        const signed = p.dir === "left" ? -deg : deg;
        lines.push(`${indent}await drive.turn(${signed})`);
        break;
      }
      case "curve": {
        lines.push(`${indent}await drive.curve(${num(p.radius, 160)}, ${num(p.deg, 90)})`);
        break;
      }
      case "nav_init": {
        lines.push(`${indent}hub.resetYaw(); _rx = ${num(p.x, -981)}; _rz = ${num(p.z, 271.5)}; _yawBias = ${num(p.yaw, 0)}`);
        break;
      }
      case "nav_goto": {
        lines.push(`${indent}await _goTo(${num(p.x, 0)}, ${num(p.z, 0)}, ${p.dir === "back"})`);
        break;
      }
      case "nav_turn_to": {
        lines.push(`${indent}await _turnTo(${num(p.deg, 0)})`);
        break;
      }
      case "nav_sync_wall": {
        const wall = String(p.wall ?? "west");
        lines.push(`${indent}await _syncWall(${JSON.stringify(wall)}, ${portLit(p.port, "F")})`);
        break;
      }
      case "mission_banner": {
        lines.push(`${indent}print("▸", ${JSON.stringify(String(p.label ?? "Этап"))})`);
        break;
      }
      case "drive_settings": {
        const useGyro = p.gyro !== "off";
        lines.push(
          `${indent}drive.settings({ speed: ${num(p.speed, 280)}, turnRate: ${num(p.turnRate, 140)}, useGyro: ${useGyro} })`,
        );
        break;
      }
      case "drive_continuous": {
        lines.push(`${indent}drive.drive(${num(p.speed, 200)}, ${num(p.turn, 0)})`);
        break;
      }
      case "drive_stop": {
        lines.push(`${indent}drive.stop()`);
        break;
      }
      case "motor_deg": {
        lines.push(
          `${indent}await motor.runForDegrees(${portLit(p.port, "C")}, ${num(p.deg, 90)}, ${Math.abs(num(p.speed, 400))})`,
        );
        break;
      }
      case "motor_pos": {
        lines.push(
          `${indent}await motor.runToPosition(${portLit(p.port, "C")}, ${num(p.pos, 0)}, ${Math.abs(num(p.speed, 400))})`,
        );
        break;
      }
      case "motor_time": {
        const ms = Math.max(20, Math.round(num(p.sec, 0.5) * 1000));
        lines.push(`${indent}await motor.runForTime(${portLit(p.port, "C")}, ${ms}, ${num(p.speed, 300)})`);
        break;
      }
      case "motor_stop": {
        lines.push(`${indent}motor.stop(${portLit(p.port, "C")})`);
        break;
      }
      case "wait_sec": {
        const ms = Math.max(10, Math.round(num(p.sec, 0.5) * 1000));
        lines.push(`${indent}await wait(${ms})`);
        break;
      }
      case "repeat": {
        const times = Math.max(1, Math.min(200, Math.round(num(p.times, 4))));
        const idxVar = `_i${indent.length}`;
        lines.push(`${indent}for (let ${idxVar} = 0; ${idxVar} < ${times}; ${idxVar}++) {`);
        const inner = compileList(b.children ?? [], indent + "  ", useNav);
        if (inner.length) lines.push(...inner);
        else lines.push(`${indent}  await wait(20)`);
        lines.push(`${indent}}`);
        break;
      }
      case "while_sensor": {
        const expr = sensorConditionExpr(String(p.port ?? "F"), String(p.cond ?? "dist_gt"), num(p.val, 120));
        lines.push(`${indent}while (${expr}) {`);
        const inner = compileList(b.children ?? [], indent + "  ", useNav);
        if (inner.length) lines.push(...inner);
        lines.push(`${indent}  await wait(15)`);
        lines.push(`${indent}}`);
        break;
      }
      case "if_sensor": {
        const expr = sensorConditionExpr(String(p.port ?? "F"), String(p.cond ?? "dist_lt"), num(p.val, 150));
        lines.push(`${indent}if (${expr}) {`);
        const inner = compileList(b.children ?? [], indent + "  ", useNav);
        if (inner.length) lines.push(...inner);
        lines.push(`${indent}}`);
        break;
      }
      case "wait_sensor": {
        const expr = sensorConditionExpr(String(p.port ?? "F"), String(p.cond ?? "dist_lt"), num(p.val, 120));
        lines.push(`${indent}await waitUntil(() => ${expr})`);
        break;
      }
      case "drive_to_wall": {
        const spd = num(p.speed, 200);
        const mm = num(p.mm, 120);
        const port = portLit(p.port, "F");
        lines.push(`${indent}drive.drive(${spd})`);
        lines.push(`${indent}await waitUntil(() => { const _d = distanceSensor(${port}).distance(); return _d > 0 && _d < ${mm}; })`);
        lines.push(`${indent}drive.stop()`);
        break;
      }
      case "drive_to_line": {
        const spd = num(p.speed, 150);
        const port = portLit(p.port, "E");
        lines.push(`${indent}drive.drive(${spd})`);
        lines.push(`${indent}await waitUntil(() => colorSensor(${port}).reflection() < 45)`);
        lines.push(`${indent}drive.stop()`);
        break;
      }
      case "follow_line": {
        const ms = Math.max(100, Math.round(num(p.sec, 2) * 1000));
        const spd = num(p.speed, 120);
        const port = portLit(p.port, "E");
        const tVar = `_t${indent.length}`;
        lines.push(`${indent}{`);
        lines.push(`${indent}  const ${tVar} = time()`);
        lines.push(`${indent}  while (time() - ${tVar} < ${ms}) {`);
        lines.push(`${indent}    const _err = colorSensor(${port}).reflection() - 50`);
        lines.push(`${indent}    drive.drive(${spd}, _err * 1.5)`);
        lines.push(`${indent}    await wait(10)`);
        lines.push(`${indent}  }`);
        lines.push(`${indent}  drive.stop()`);
        lines.push(`${indent}}`);
        break;
      }
      case "reset_yaw": {
        lines.push(`${indent}hub.resetYaw()`);
        break;
      }
      case "print_text": {
        lines.push(`${indent}print(${JSON.stringify(String(p.text ?? ""))})`);
        break;
      }
      case "log_sensors": {
        const cp = portLit(p.cPort, "E");
        const dp = portLit(p.dPort, "F");
        lines.push(
          `${indent}print("Гиро:", hub.yaw(), "° | Цвет:", colorSensor(${cp}).reflection(), "| УЗ:", distanceSensor(${dp}).distance(), "мм")`,
        );
        break;
      }
    }
  }
  return lines;
}

/** Compile a Scratch BlockProgram into clean, readable async JavaScript for ProgramRunner. */
export function compileBlocksToJs(program: BlockProgram): string {
  const header = `// 🧩 ${program.name || "Scratch программа"} (собрано из блоков)`;
  const useNav = hasNavBlocks(program.blocks);
  const body = compileList(program.blocks, "", useNav);
  if (!body.length) return `${header}\nprint("Добавьте блоки слева и нажмите Запуск!")\n`;
  return `${header}\n${useNav ? NAV_RUNTIME_PREAMBLE : ""}${body.join("\n")}\n`;
}

/** Built-in Scratch presets so players can start experimenting immediately. */
export interface ScratchPreset {
  id: string;
  ru: string;
  kk: string;
  build: () => BlockProgram;
}

export const SCRATCH_PRESETS: ScratchPreset[] = [
  {
    id: "scratch_bioglow_full",
    ru: "★ Автопилот BIOGLOW (Полный маршрут)",
    kk: "★ Автопилот BIOGLOW (Толық бағыт)",
    build: () => buildBioglowFullScratch(),
  },
  {
    id: "scratch_practice_full",
    ru: "★ Автопилот Тренировочное поле (195/195)",
    kk: "★ Автопилот Жаттығу алаңы (195/195)",
    build: () => buildPracticeFullScratch(),
  },
  {
    id: "scratch_start",
    ru: "🧩 Быстрый старт (ехать и повернуть)",
    kk: "🧩 Жылдам бастау (жүру және бұрылу)",
    build: () => ({
      version: 1,
      name: "Быстрый старт",
      blocks: [
        createBlock("reset_yaw"),
        createBlock("drive_settings", { speed: 280, turnRate: 140, gyro: "on" }),
        createBlock("move_straight", { dir: "fwd", dist: 350 }),
        createBlock("turn", { dir: "right", deg: 90 }),
        createBlock("move_straight", { dir: "fwd", dist: 200 }),
        createBlock("motor_deg", { port: "C", deg: -45, speed: 400 }),
        createBlock("wait_sec", { sec: 0.3 }),
        createBlock("motor_pos", { port: "C", pos: 0, speed: 400 }),
        createBlock("print_text", { text: "Маршрут выполнен!" }),
      ],
    }),
  },
  {
    id: "scratch_square",
    ru: "🧩 Квадрат по гироскопу (цикл 4×)",
    kk: "🧩 Гироскоппен шаршы (4× цикл)",
    build: () => ({
      version: 1,
      name: "Квадрат по гироскопу",
      blocks: [
        createBlock("reset_yaw"),
        createBlock("drive_settings", { speed: 260, turnRate: 130, gyro: "on" }),
        createBlock("repeat", { times: 4 }, [
          createBlock("move_straight", { dir: "fwd", dist: 250 }),
          createBlock("turn", { dir: "right", deg: 90 }),
        ]),
        createBlock("print_text", { text: "Квадрат готов!" }),
      ],
    }),
  },
  {
    id: "scratch_wall",
    ru: "🧩 Стоп перед препятствием (УЗ-датчик F)",
    kk: "🧩 Кедергі алдында тоқтау (УЗ F)",
    build: () => ({
      version: 1,
      name: "Стоп перед препятствием",
      blocks: [
        createBlock("drive_settings", { speed: 220, turnRate: 130, gyro: "on" }),
        createBlock("drive_to_wall", { speed: 200, mm: 130, port: "F" }),
        createBlock("motor_deg", { port: "C", deg: -40, speed: 450 }),
        createBlock("wait_sec", { sec: 0.3 }),
        createBlock("motor_pos", { port: "C", pos: 0, speed: 450 }),
        createBlock("move_straight", { dir: "back", dist: 150 }),
        createBlock("log_sensors", { cPort: "E", dPort: "F" }),
      ],
    }),
  },
  {
    id: "scratch_line",
    ru: "🧩 Езда по чёрной линии (датчик E)",
    kk: "🧩 Қара сызықпен жүру (E датчигі)",
    build: () => ({
      version: 1,
      name: "Езда по линии",
      blocks: [
        createBlock("reset_yaw"),
        createBlock("drive_settings", { speed: 240, turnRate: 130, gyro: "on" }),
        createBlock("turn", { dir: "left", deg: 90 }),
        createBlock("move_straight", { dir: "fwd", dist: 340 }),
        createBlock("turn", { dir: "right", deg: 90 }),
        createBlock("drive_to_line", { speed: 130, port: "E" }),
        createBlock("move_straight", { dir: "fwd", dist: 30 }),
        createBlock("turn", { dir: "left", deg: 90 }),
        createBlock("follow_line", { sec: 2.5, speed: 110, port: "E" }),
        createBlock("print_text", { text: "Финиш по линии!" }),
      ],
    }),
  },
  {
    id: "scratch_cargo",
    ru: "🧩 Миссия: доставить синий груз на рынок",
    kk: "🧩 Миссия: көк жүкті базарға жеткізу",
    build: () => ({
      version: 1,
      name: "Доставка груза M04",
      blocks: [
        createBlock("reset_yaw"),
        createBlock("drive_settings", { speed: 280, turnRate: 140, gyro: "on" }),
        createBlock("turn", { dir: "right", deg: 34 }),
        createBlock("move_straight", { dir: "fwd", dist: 266 }),
        createBlock("turn", { dir: "left", deg: 34 }),
        createBlock("move_straight", { dir: "fwd", dist: 1075 }),
        createBlock("move_straight", { dir: "back", dist: 150 }),
        createBlock("print_text", { text: "Синий груз на рынке (+10)!" }),
      ],
    }),
  },
];

export function specLabel(spec: BlockSpec): string {
  return getLang() === "kk" ? spec.kk : spec.ru;
}
