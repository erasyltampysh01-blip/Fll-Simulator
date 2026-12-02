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
  return starterDesign();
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
