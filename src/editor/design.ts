import * as THREE from "three";
import { LDU, PartLibrary } from "../parts/PartLibrary";

/**
 * A robot built in the editor: plain data, saved as JSON.
 *
 * Editor frame = robot frame: +X forward, +Y up, +Z to the robot's right,
 * y = 0 is the floor. Positions are in LDraw units (1 LDU = 0.4 mm, a Technic
 * hole pitch is 20 LDU), so snapping stays exact.
 */
export interface PlacedPart {
  uid: number;
  part: string;
  /** LDraw colour code of the main colour. */
  color: number;
  /** LDU, editor frame. */
  pos: [number, number, number];
  /** Quaternion x, y, z, w (editor frame). */
  rot: [number, number, number, number];
  /** Hub port the cable goes to (motors and sensors). null = deliberately unplugged. */
  port?: Port | null;
}

export type Port = "A" | "B" | "C" | "D" | "E" | "F";
export const PORTS: Port[] = ["A", "B", "C", "D", "E", "F"];

/** Motors and sensors plug into the hub. */
export function isDevice(part: string) {
  if (!PartLibrary.has(part)) return false;
  const role = PartLibrary.part(part).role;
  return role === "motor" || role === "sensor";
}

/** First hub port nobody uses yet. */
export function freePort(d: RobotDesign, skipUid?: number): Port | null {
  const used = new Set(d.parts.filter((p) => p.uid !== skipUid && p.port).map((p) => p.port));
  return PORTS.find((x) => !used.has(x)) ?? null;
}

/** Plug devices that were never connected (older designs) into free ports. */
export function autoPorts(d: RobotDesign) {
  for (const p of d.parts) {
    if (p.port === undefined && isDevice(p.part)) p.port = freePort(d, p.uid);
  }
}

export interface RobotDesign {
  version: 1;
  name: string;
  parts: PlacedPart[];
}

const STORAGE_KEY = "robotDesign.v1";

export function partMatrix(p: PlacedPart, target = new THREE.Matrix4()): THREE.Matrix4 {
  return target.compose(
    new THREE.Vector3(p.pos[0] * LDU, p.pos[1] * LDU, p.pos[2] * LDU),
    new THREE.Quaternion(...p.rot),
    new THREE.Vector3(1, 1, 1),
  );
}

export function cloneDesign(d: RobotDesign): RobotDesign {
  return JSON.parse(JSON.stringify(d));
}

export function nextUid(d: RobotDesign) {
  return d.parts.reduce((m, p) => Math.max(m, p.uid), 0) + 1;
}

export function loadDesign(): RobotDesign {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const d = parseDesign(raw);
      if (d) return d;
    }
  } catch {
    /* storage blocked or broken: fall back to the starter robot */
  }
  return championDesign();
}

export function saveDesign(d: RobotDesign) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(d));
  } catch {
    /* storage full or blocked: the design still lives in memory */
  }
}

export function parseDesign(text: string): RobotDesign | null {
  try {
    const d = JSON.parse(text);
    if (!d || !Array.isArray(d.parts)) return null;
    const parts: PlacedPart[] = [];
    for (const p of d.parts) {
      if (typeof p.part !== "string" || !Array.isArray(p.pos) || !Array.isArray(p.rot)) continue;
      parts.push({
        uid: 0,
        part: p.part,
        color: Number(p.color) || 0,
        pos: [Number(p.pos[0]) || 0, Number(p.pos[1]) || 0, Number(p.pos[2]) || 0],
        rot: [Number(p.rot[0]) || 0, Number(p.rot[1]) || 0, Number(p.rot[2]) || 0, Number(p.rot[3] ?? 1)],
        ...(p.port === null ? { port: null } : PORTS.includes(p.port) ? { port: p.port } : {}),
      });
    }
    parts.forEach((p, i) => (p.uid = i + 1));
    const design: RobotDesign = { version: 1, name: typeof d.name === "string" ? d.name : "Robot", parts };
    if (PartLibrary.catalog) autoPorts(design);
    return design;
  } catch {
    return null;
  }
}

const Q = (axis: "x" | "y" | "z", deg: number): [number, number, number, number] => {
  const q = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(axis === "x" ? 1 : 0, axis === "y" ? 1 : 0, axis === "z" ? 1 : 0),
    (deg * Math.PI) / 180,
  );
  return [round6(q.x), round6(q.y), round6(q.z), round6(q.w)];
};

export function round6(v: number) {
  return Math.round(v * 1e6) / 1e6;
}

/** Rotation taking the x, y, z axes to the given axes (each like "+y" or "-z"). */
const axes = (x: string, y: string, z: string): [number, number, number, number] => {
  const v = (s: string) => {
    const r = new THREE.Vector3();
    r.setComponent("xyz".indexOf(s[1]), s[0] === "-" ? -1 : 1);
    return r;
  };
  const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(v(x), v(y), v(z)));
  return [round6(q.x), round6(q.y), round6(q.z), round6(q.w)];
};

/**
 * A simple two-motor base to start from, held together the real way: each large
 * motor turns a 56 mm wheel through a 4-long axle, the frame is pinned on top of
 * the motors and the hub on the frame, and the ball caster hangs on two upright
 * beams pinned to the backs of the motors.
 */
export function starterDesign(): RobotDesign {
  const I: [number, number, number, number] = [0, 0, 0, 1];
  // Motors lie on their side, output outward, body toward the back.
  const motorR = axes("+y", "+z", "+x");
  const motorL = axes("-y", "-z", "+x");
  const alongZ = axes("+z", "+y", "-x"); // axles and pins: their length on Z
  const upright = axes("+y", "-x", "+z"); // pins standing up
  const beamUp = axes("+z", "+x", "+y"); // beam standing up, holes along X
  const parts: Omit<PlacedPart, "uid">[] = [];
  for (const s of [1, -1]) {
    parts.push(
      // Like most FLL robots: left drive motor in A, right in B.
      { part: "54675", color: 15, pos: [0, 70, 40 * s], rot: s > 0 ? motorR : motorL, port: s > 0 ? "B" : "A" },
      { part: "3705", color: 0, pos: [0, 70, 110 * s], rot: alongZ },
      { part: "39367p01", color: 71, pos: [0, 70, 130 * s], rot: s > 0 ? I : Q("y", 180) },
      // Frame pins in the motor's top holes.
      { part: "2780", color: 0, pos: [20, 120, 60 * s], rot: upright },
      { part: "2780", color: 0, pos: [-100, 120, 60 * s], rot: upright },
      // Hub pins in the frame's corner holes.
      { part: "2780", color: 0, pos: [20, 140, 100 * s], rot: upright },
      { part: "2780", color: 0, pos: [-100, 140, 100 * s], rot: upright },
      // Upright beam behind the motor, the caster pinned to it.
      { part: "32523", color: 71, pos: [-160, 90, 40 * s], rot: beamUp },
      { part: "2780", color: 0, pos: [-150, 110, 40 * s], rot: I },
      { part: "2780", color: 0, pos: [-170, 90, 40 * s], rot: I },
      { part: "2780", color: 0, pos: [-170, 70, 40 * s], rot: I },
    );
  }
  parts.push(
    { part: "39794", color: 15, pos: [-40, 130, 0], rot: I },
    { part: "45601p01", color: 15, pos: [-40, 140, 0], rot: I },
    { part: "39370c01", color: 15, pos: [-180, 70, 0], rot: I },
  );
  return { version: 1, name: "Robot", parts: parts.map((p, i) => ({ ...p, uid: i + 1 })) };
}

/**
 * Championship-grade FLL SPIKE Prime Pro robot ("Pulsar-FLL Pro"):
 * - Rigid twin-motor 56mm drivebase (Ports A/B) + low-drag rear steel ball caster
 * - Flat rear wall-squaring bumper + side chassis reinforcement rails (zero wall snagging)
 * - Wide front cargo containment scoop with side prongs (cradles 50mm cubes, seeds & rollers)
 * - Active Front Lifting/Flipping Arm on Port C (Medium Motor, yellow 7L beam)
 * - Active Rear Sweeper/Hook Arm on Port D (Medium Motor, orange 7L beam)
 * - Downward Color Sensor (Port E) + Forward Ultrasonic Sensor (Port F) + Hub IMU
 * - Compact footprint — passes FLL M00 Equipment Inspection (≤ 400×400×305 mm) & Practice Parking!
 */
/**
 * The champion robot fitted for the BIOGLOW demo run: the two red scoop forks
 * (32316) become longer 40490 beams set further forward, so the keystone stays
 * in the scoop on the way to the Forest Elder.
 */
export function bioglowDemoDesign(): RobotDesign {
  // The champion robot for M03 Flip the Rock: no low front forks (they hit the rock
  // below its pivot and tear the model off its Dual Lock), and a 15L arm on port C
  // whose tip flicks the rock's south side up.
  const d = championDesign();
  const fork = (p: PlacedPart) =>
    p.part === "55615" ||
    (p.part === "32316" && p.color === 4) ||
    (p.part === "2780" && p.pos[1] === 50 && Math.abs(p.pos[2]) === 110);
  return {
    ...d,
    name: "★ BIOGLOW демо",
    parts: d.parts
      .filter((p) => !fork(p))
      .map((p) => (p.part === "32524" && p.color === 14 ? { ...p, part: "32278", pos: [190, 190, 50] } : p)),
  };
}

export function championDesign(): RobotDesign {
  const I: [number, number, number, number] = [0, 0, 0, 1];
  const motorR = axes("+y", "+z", "+x");
  const motorL = axes("-y", "-z", "+x");
  const alongZ = axes("+z", "+y", "-x");
  const upright = axes("+y", "-x", "+z");
  const beamUp = axes("+z", "+x", "+y"); // length along Y, holes along X
  const beamCross = axes("+y", "-x", "+z"); // length along Z, holes along X
  const beamFwdZ = axes("+y", "+z", "+x"); // length along X, holes along Z
  const cornerFwd = axes("+z", "+y", "-x"); // 55615 male pins pointing -X into front bar
  const colorDown = axes("+x", "-z", "+y"); // 37308 sensor face (-Z) pointing -Y (down)
  const distFwd = axes("+z", "+y", "-x"); // 37316 sensor face (-Z) pointing +X (forward)
  const armMotorFwd = axes("+x", "+z", "-y"); // 54696p01 front rotor along +Z, mounting holes along X
  const armMotorRear = axes("-x", "+z", "+y"); // 54696p01 rear rotor along -Z, mounting holes along X

  const parts: Omit<PlacedPart, "uid">[] = [];
  for (const s of [1, -1]) {
    parts.push(
      // Core drivebase (Ports A = left, B = right)
      { part: "54675", color: 15, pos: [0, 70, 40 * s], rot: s > 0 ? motorR : motorL, port: s > 0 ? "B" : "A" },
      { part: "3705", color: 0, pos: [0, 70, 110 * s], rot: alongZ },
      { part: "39367p01", color: 71, pos: [0, 70, 130 * s], rot: s > 0 ? I : Q("y", 180) },
      { part: "2780", color: 0, pos: [20, 120, 60 * s], rot: upright },
      { part: "2780", color: 0, pos: [-100, 120, 60 * s], rot: upright },
      { part: "2780", color: 0, pos: [20, 140, 100 * s], rot: upright },
      { part: "2780", color: 0, pos: [-100, 140, 100 * s], rot: upright },
      // Rear caster support columns + wall-squaring bumper pins
      { part: "32523", color: 71, pos: [-160, 90, 40 * s], rot: beamUp },
      { part: "2780", color: 0, pos: [-150, 110, 40 * s], rot: I },
      { part: "2780", color: 0, pos: [-170, 110, 40 * s], rot: I },
      { part: "2780", color: 0, pos: [-170, 90, 40 * s], rot: I },
      { part: "2780", color: 0, pos: [-170, 70, 40 * s], rot: I },
      // Front rigid bumper columns pinned to 7x11 frame via 3L blue pins
      { part: "6558", color: 1, pos: [40, 130, 80 * s], rot: I },
      { part: "32316", color: 71, pos: [40, 90, 80 * s], rot: beamUp },
      { part: "2780", color: 0, pos: [50, 90, 80 * s], rot: I },
      { part: "2780", color: 0, pos: [50, 50, 80 * s], rot: I },
      // Front cargo scoop side containment forks (keeps cubes, seeds & roller centered!)
      { part: "55615", color: 71, pos: [80, 50, 100 * s], rot: cornerFwd },
      { part: "2780", color: 0, pos: [80, 50, 110 * s], rot: alongZ },
      { part: "2780", color: 0, pos: [120, 50, 110 * s], rot: alongZ },
      { part: "32316", color: 4, pos: [100, 50, 120 * s], rot: beamFwdZ },
    );
  }

  parts.push(
    // Main chassis frame, SPIKE Prime Hub, and steel ball caster
    { part: "39794", color: 15, pos: [-40, 130, 0], rot: I },
    { part: "45601p01", color: 15, pos: [-40, 140, 0], rot: I },
    { part: "39370c01", color: 15, pos: [-180, 70, 0], rot: I },
    // Flat rear wall-squaring bumper (aligns perfectly perpendicular to any FLL border wall!)
    { part: "32525", color: 0, pos: [-180, 110, 0], rot: beamCross },
    // Front multi-height push bars (Y=130 levers/doors, Y=90 mid, Y=50 low cubes/roller/seeds)
    { part: "32525", color: 71, pos: [60, 130, 0], rot: beamCross },
    { part: "32525", color: 71, pos: [60, 90, 0], rot: beamCross },
    { part: "32525", color: 0, pos: [60, 50, 0], rot: beamCross },
    // Downward Color Sensor (Port E)
    { part: "2780", color: 0, pos: [70, 90, 20], rot: I },
    { part: "2780", color: 0, pos: [70, 90, -20], rot: I },
    { part: "37308", color: 15, pos: [90, 90, 0], rot: colorDown, port: "E" },
    // Forward Ultrasonic Distance Sensor (Port F)
    { part: "2780", color: 0, pos: [70, 130, 60], rot: I },
    { part: "2780", color: 0, pos: [70, 130, -60], rot: I },
    { part: "37316", color: 15, pos: [80, 130, 0], rot: distFwd, port: "F" },
    // Active Motorized Front Arm (Port C: Medium Motor + yellow lifting flipper beam)
    { part: "2780", color: 0, pos: [50, 130, 20], rot: I },
    { part: "2780", color: 0, pos: [50, 130, -20], rot: I },
    { part: "32523", color: 71, pos: [40, 150, 20], rot: beamUp },
    { part: "32523", color: 71, pos: [40, 150, -20], rot: beamUp },
    { part: "2780", color: 0, pos: [50, 170, 20], rot: I },
    { part: "2780", color: 0, pos: [50, 170, -20], rot: I },
    { part: "54696p01", color: 15, pos: [70, 190, 0], rot: armMotorFwd, port: "C" },
    { part: "2780", color: 0, pos: [50, 190, 40], rot: alongZ },
    { part: "2780", color: 0, pos: [90, 190, 40], rot: alongZ },
    { part: "32524", color: 14, pos: [110, 190, 50], rot: beamFwdZ },
    // Active Motorized Rear Sweeper/Hook Arm (Port D: Medium Motor + compact vertical-stowed blue 7L beam)
    // Starts stowed vertically inside the robot footprint (zero wall snagging); swings down via motor D!
    { part: "2780", color: 0, pos: [-170, 110, 20], rot: I },
    { part: "2780", color: 0, pos: [-170, 110, -20], rot: I },
    { part: "32316", color: 71, pos: [-160, 150, 20], rot: beamUp },
    { part: "32316", color: 71, pos: [-160, 150, -20], rot: beamUp },
    { part: "2780", color: 0, pos: [-170, 170, 20], rot: I },
    { part: "2780", color: 0, pos: [-170, 170, -20], rot: I },
    { part: "54696p01", color: 15, pos: [-190, 190, 0], rot: armMotorRear, port: "D" },
    { part: "2780", color: 0, pos: [-190, 170, -40], rot: alongZ },
    { part: "2780", color: 0, pos: [-190, 210, -40], rot: alongZ },
    { part: "32524", color: 1, pos: [-190, 230, -50], rot: armMotorRear },
  );

  return { version: 1, name: "Pulsar-FLL Pro", parts: parts.map((p, i) => ({ ...p, uid: i + 1 })) };
}
