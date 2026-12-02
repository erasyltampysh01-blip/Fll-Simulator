import * as THREE from "three";
import {
  DEFAULT_ROBOT,
  type ArmDef,
  type AttachmentDef,
  type MotorSize,
  type PortDevice,
  type RobotConfig,
  type SensorKind,
  type SensorMount,
} from "../robot/config";
import { LDU, PartLibrary } from "../parts/PartLibrary";
import type { StringKey } from "../i18n";
import { partMatrix, PORTS, type Port, type RobotDesign } from "./design";
import { analyzeConnections, localConns } from "./connections";

export interface DesignIssue {
  key: StringKey;
  args?: Record<string, string | number>;
  /** Parts the issue is about (uids), to highlight them. */
  uids?: number[];
}

export interface DesignReport {
  /** Null when the design cannot drive (no wheel pair). */
  config: RobotConfig | null;
  errors: DesignIssue[];
  warnings: DesignIssue[];
  stats: {
    mass: number;
    parts: number;
    wheelDiameter?: number;
    axleTrack?: number;
    size: [number, number, number];
    /** Parts not attached to the robot (left out of it). */
    loose: number;
  };
}

/** Parts below this height are trimmed so they don't scrape the floor collider, m. */
const FLOOR_GAP = 0.002;
/** ABS density × how much of a part's bounding box is actually plastic. */
const FILL_DENSITY = 1050 * 0.22;

interface Measured {
  uid: number;
  part: string;
  color: number;
  role?: string;
  cat: string;
  m: THREE.Matrix4;
  q: THREE.Quaternion;
  local: THREE.Box3;
  center: THREE.Vector3;
  aabb: THREE.Box3;
  mass: number;
  port: Port | null;
}

/**
 * Turns an editor design into the simulator's robot: drive wheels, caster, mass and
 * center of mass from the real parts, a box collider per part, and the parts
 * themselves as the robot's look. Catalog bounding boxes are enough, so this works
 * before any part geometry is loaded.
 */
export function designToConfig(design: RobotDesign): DesignReport {
  const errors: DesignIssue[] = [];
  const warnings: DesignIssue[] = [];
  const parts: Measured[] = [];
  const all = new THREE.Box3();
  // Only parts that really hold together make the robot; loose ones stay behind.
  const conn = analyzeConnections(design.parts);
  for (const p of design.parts) {
    if (!PartLibrary.has(p.part) || !conn.attached.has(p.uid)) continue;
    const info = PartLibrary.part(p.part);
    const m = partMatrix(p);
    const local = PartLibrary.localBox(p.part);
    const size = local.getSize(new THREE.Vector3());
    const mass = info.mass ?? Math.max(0.0005, size.x * size.y * size.z * FILL_DENSITY);
    const aabb = local.clone().applyMatrix4(m);
    all.union(aabb);
    parts.push({
      uid: p.uid,
      part: p.part,
      color: p.color,
      role: info.role,
      cat: info.cat,
      m,
      q: new THREE.Quaternion(...p.rot),
      local,
      center: local.getCenter(new THREE.Vector3()).applyMatrix4(m),
      aabb,
      mass,
      port: p.port ?? null,
    });
  }
  const totalMass = parts.reduce((s, p) => s + p.mass, 0);
  const allSize = parts.length ? all.getSize(new THREE.Vector3()) : new THREE.Vector3();
  const stats: DesignReport["stats"] = { mass: totalMass, parts: parts.length, size: [allSize.x, allSize.y, allSize.z], loose: conn.loose.length };

  const hasHub = parts.some((p) => p.role === "hub");
  if (!hasHub) errors.push({ key: "e_noHub" });

  // ---- Cables: every motor and sensor goes to its own hub port ----
  const devices = parts.filter((p) => p.role === "motor" || p.role === "sensor");
  const unplugged = devices.filter((p) => !p.port).map((p) => p.uid);
  if (unplugged.length) warnings.push({ key: "w_unplugged", args: { n: unplugged.length }, uids: unplugged });
  for (const port of PORTS) {
    const on = devices.filter((p) => p.port === port);
    if (on.length > 1) errors.push({ key: "e_portTwice", args: { port }, uids: on.map((p) => p.uid) });
  }
  if (conn.loose.length) errors.push({ key: "e_loose", args: { n: conn.loose.length }, uids: conn.loose });
  if (conn.jammed.length) errors.push({ key: "e_jammed", uids: conn.jammed });

  // ---- Drive wheels: two wheels on one lateral axis ----
  const wheels = parts
    .filter((p) => p.role === "wheel")
    .map((p) => {
      const axis = new THREE.Vector3(0, 0, 1).applyQuaternion(p.q);
      const size = p.local.getSize(new THREE.Vector3());
      return { p, axisOk: Math.abs(axis.z) > 0.95, radius: size.x / 2, width: size.z };
    });
  for (const w of wheels) if (!w.axisOk) warnings.push({ key: "w_wheelAxis", uids: [w.p.uid] });
  type W = (typeof wheels)[number];
  /** Two wheels on one lateral axis; with `drive`, each turned by its own motor. */
  const findPair = (drive: boolean): [W, W] | null => {
    let pair: [W, W] | null = null;
    let best = 0;
    for (let i = 0; i < wheels.length; i++) {
      for (let j = i + 1; j < wheels.length; j++) {
        const a = wheels[i];
        const b = wheels[j];
        if (!a.axisOk || !b.axisOk) continue;
        if (drive) {
          const ma = conn.driven.get(a.p.uid);
          const mb = conn.driven.get(b.p.uid);
          if (ma === undefined || mb === undefined || ma === mb) continue;
        }
        const d = new THREE.Vector3().subVectors(a.p.center, b.p.center);
        if (Math.abs(d.x) > 0.006 || Math.abs(d.y) > 0.006 || Math.abs(d.z) < 0.04) continue;
        const score = Math.abs(d.z) + (a.radius + b.radius);
        if (score > best) {
          best = score;
          pair = a.p.center.z < b.p.center.z ? [a, b] : [b, a];
        }
      }
    }
    return pair;
  };
  const pair = findPair(true);
  if (!pair) {
    const geo = findPair(false);
    if (!geo) {
      errors.push({ key: wheels.length < 2 ? "e_needWheels" : "e_wheelPair" });
    } else {
      // The wheels stand right, but the motors don't turn them.
      const idle = geo.filter((w) => !conn.driven.has(w.p.uid)).map((w) => w.p.uid);
      if (idle.length) errors.push({ key: "e_notDriven", uids: idle });
      else errors.push({ key: "e_sameMotor", uids: geo.map((w) => w.p.uid) });
    }
    return { config: null, errors, warnings, stats };
  }
  const [wl, wr] = pair;
  if (Math.abs(wl.radius - wr.radius) > 0.001) warnings.push({ key: "w_wheelMismatch", uids: [wl.p.uid, wr.p.uid] });
  const r = (wl.radius + wr.radius) / 2;
  const track = wr.p.center.z - wl.p.center.z;
  // Robot origin: on the floor under the middle of the drive axle.
  const origin = new THREE.Vector3(
    (wl.p.center.x + wr.p.center.x) / 2,
    (wl.p.center.y + wr.p.center.y) / 2 - r,
    (wl.p.center.z + wr.p.center.z) / 2,
  );
  stats.wheelDiameter = 2 * r;
  stats.axleTrack = track;
  const drive = new Set([wl.p.uid, wr.p.uid]);
  const motorL = parts.find((p) => p.uid === conn.driven.get(wl.p.uid))!;
  const motorR = parts.find((p) => p.uid === conn.driven.get(wr.p.uid))!;
  const idleDrive = [motorL, motorR].filter((m) => !m.port).map((m) => m.uid);
  if (idleDrive.length) errors.push({ key: "e_drivePort", uids: idleDrive });

  // ---- Arms: other motors turn whatever hangs on their output ----
  const armOf = new Map<number, number>();
  const armMotors: { motor: Measured; parts: Measured[] }[] = [];
  for (const m of parts) {
    if (m.role !== "motor" || m === motorL || m === motorR) continue;
    const carried = (conn.rotorParts.get(m.uid) ?? [])
      .map((uid) => parts.find((p) => p.uid === uid))
      .filter((p): p is Measured => !!p && !drive.has(p.uid) && !armOf.has(p.uid) && p !== motorL && p !== motorR);
    if (!carried.length) continue;
    for (const p of carried) armOf.set(p.uid, armMotors.length);
    armMotors.push({ motor: m, parts: carried });
  }
  const extraWheels = wheels.filter((w) => !drive.has(w.p.uid));
  if (extraWheels.length) warnings.push({ key: "w_extraWheels", uids: extraWheels.map((w) => w.p.uid) });

  // ---- Mass and center of mass ----
  // The arms are bodies of their own; the chassis carries the rest.
  const com = new THREE.Vector3();
  let bodyMass = 0;
  for (const p of parts) {
    if (armOf.has(p.uid)) continue;
    com.addScaledVector(p.center, p.mass);
    bodyMass += p.mass;
  }
  com.divideScalar(bodyMass).sub(origin);
  if (Math.abs(com.z) > 0.012) warnings.push({ key: "w_comSide", args: { mm: Math.round(com.z * 1000) } });

  // ---- Caster ----
  let caster: { x: number; radius: number };
  let casterDrag = DEFAULT_ROBOT.casterDrag;
  const balls = parts
    .filter((p) => p.role === "caster" && PartLibrary.part(p.part).ball)
    .map((p) => {
      const [bx, by, bz, br] = PartLibrary.part(p.part).ball!;
      const c = new THREE.Vector3(bx * LDU, -by * LDU, -bz * LDU).applyMatrix4(p.m).sub(origin);
      return { p, c, radius: br * LDU };
    })
    .sort((a, b) => Math.abs(b.c.x) - Math.abs(a.c.x));
  if (balls.length) {
    const b = balls[0];
    caster = { x: b.c.x, radius: b.radius };
    const gap = b.c.y - b.radius;
    if (Math.abs(gap) > 0.003) warnings.push({ key: gap > 0 ? "w_casterHigh" : "w_casterLow", args: { mm: Math.abs(gap * 1000).toFixed(0) }, uids: [b.p.uid] });
  } else {
    // No ball: the robot drags its lowest end along the floor.
    const back = com.x < 0;
    let x = 0;
    for (const p of parts) {
      if (drive.has(p.uid)) continue;
      x = back ? Math.min(x, p.aabb.min.x - origin.x) : Math.max(x, p.aabb.max.x - origin.x);
    }
    caster = { x: x + (back ? 0.006 : -0.006), radius: 0.005 };
    casterDrag = 0.35;
    warnings.push({ key: "w_noCaster" });
  }
  if (Math.abs(caster.x) < 0.02) {
    errors.push({ key: "e_casterOnAxle" });
  } else if (com.x / caster.x < -0.02 || com.x / caster.x > 1.02) {
    warnings.push({ key: "w_tips" });
  }

  // ---- Colliders: a box per part (wheels and the caster ball don't touch the floor collider) ----
  const attachments: AttachmentDef[] = [];
  const DEG = 180 / Math.PI;
  const floorParts: number[] = [];
  for (const p of parts) {
    if (drive.has(p.uid) || p.cat === "pins" || armOf.has(p.uid)) continue;
    const rolling = p.role === "caster" || p.role === "wheel";
    const size = p.local.getSize(new THREE.Vector3());
    if (p.role === "wheel") {
      const wheelExtra = extraWheels.find((w) => w.p.uid === p.uid)!;
      if (wheelExtra.axisOk) {
        attachments.push({
          id: `p${p.uid}`,
          shape: { kind: "cylinder", radius: wheelExtra.radius, height: wheelExtra.width },
          offset: p.center.clone().sub(origin).toArray() as [number, number, number],
          rotation: [90, 0, 0],
          mass: 0,
          color: 0,
          rolling: true,
        });
        continue;
      }
    }
    if (isAxisAligned(p.q)) {
      const box = p.aabb.clone().translate(origin.clone().negate());
      if (!rolling && box.min.y < FLOOR_GAP) {
        if (box.min.y < -0.0005 || box.max.y - box.min.y > 0.004) floorParts.push(p.uid);
        box.min.y = FLOOR_GAP;
        if (box.max.y - box.min.y < 0.001) continue;
      }
      const s = box.getSize(new THREE.Vector3());
      const c = box.getCenter(new THREE.Vector3());
      attachments.push({ id: `p${p.uid}`, shape: { kind: "box", size: [s.x, s.y, s.z] }, offset: [c.x, c.y, c.z], mass: 0, color: 0, rolling });
    } else {
      if (!rolling && p.aabb.min.y - origin.y < FLOOR_GAP) floorParts.push(p.uid);
      const e = new THREE.Euler().setFromQuaternion(p.q, "XYZ");
      attachments.push({
        id: `p${p.uid}`,
        shape: { kind: "box", size: [size.x, size.y, size.z] },
        offset: p.center.clone().sub(origin).toArray() as [number, number, number],
        rotation: [e.x * DEG, e.y * DEG, e.z * DEG],
        mass: 0,
        color: 0,
        rolling,
      });
    }
  }
  if (floorParts.length) warnings.push({ key: "w_floor", uids: floorParts });

  // ---- Overall size (for rotational inertia) ----
  const body = new THREE.Box3();
  for (const p of parts) if (!drive.has(p.uid)) body.union(p.aabb);
  body.translate(origin.clone().negate());
  const L = Math.max(0.05, all.max.x - all.min.x);
  const W = Math.max(0.05, all.max.z - all.min.z);
  const H = Math.max(0.03, all.max.y - origin.y);
  const toRobot = new THREE.Matrix4().makeTranslation(-origin.x, -origin.y, -origin.z);

  // ---- Arms and ports ----
  const arms: ArmDef[] = armMotors.map(({ motor, parts: carried }) => {
    const out = motorOutput(motor, origin);
    const armMass = carried.reduce((s, p) => s + p.mass, 0);
    const solid = carried.filter((p) => p.cat !== "pins");
    const vol = (p: Measured) => {
      const s = p.local.getSize(new THREE.Vector3());
      return s.x * s.y * s.z;
    };
    const volSum = solid.reduce((s, p) => s + vol(p), 0) || 1;
    return {
      port: motor.port,
      motor: motorSize(motor.part),
      anchor: out.at,
      axis: out.axis,
      colliders: solid.map((p) => ({ ...partCollider(p, origin), mass: (armMass * vol(p)) / volSum })),
      parts: carried.map((p) => parts.indexOf(p)),
    };
  });
  const ports: Partial<Record<Port, PortDevice>> = {};
  for (const [side, m] of [["left", motorL], ["right", motorR]] as const) {
    if (!m.port) continue;
    // A motor turns clockwise (seen from its output) for positive speeds; the left
    // motor faces the other way, so on it "forward" is negative, as on a real robot.
    const sign = motorOutput(m, origin).axis[2] < 0 ? 1 : -1;
    ports[m.port] = { type: "motor", motor: motorSize(m.part), drive: side, sign };
  }
  armMotors.forEach(({ motor }, i) => {
    if (motor.port) ports[motor.port] = { type: "motor", motor: motorSize(motor.part), arm: i };
  });
  const sensorParts = parts.filter((p) => SENSOR_FACES[p.part]);
  sensorParts.forEach((p, i) => {
    if (p.port) ports[p.port] = { type: "sensor", kind: SENSOR_FACES[p.part].kind, sensor: i };
  });

  const config: RobotConfig = {
    ...DEFAULT_ROBOT,
    wheelDiameter: 2 * r,
    wheelWidth: (wl.width + wr.width) / 2,
    axleTrack: track,
    bodyLength: L,
    bodyWidth: W,
    bodyHeight: Math.max(0.01, body.max.y - Math.max(0, body.min.y)),
    bodyFrontOffset: all.max.x - origin.x,
    clearance: Math.max(FLOOR_GAP, body.min.y),
    mass: bodyMass,
    centerOfMass: { x: com.x, y: Math.max(0.01, com.y) },
    caster,
    casterDrag,
    attachments,
    inertiaBox: [L, W, H],
    custom: {
      parts: parts.map((p) => ({
        part: p.part,
        color: p.color,
        matrix: toRobot.clone().multiply(p.m).toArray(),
      })),
      wheels: { left: parts.indexOf(wl.p), right: parts.indexOf(wr.p) },
      sensors: sensorMounts(parts, toRobot),
      arms,
      ports,
      hub: hasHub,
    },
  };
  return { config: errors.length ? null : config, errors, warnings, stats };
}

/** True when the rotation only swaps/flips axes (multiples of 90°). */
function isAxisAligned(q: THREE.Quaternion) {
  const m = new THREE.Matrix4().makeRotationFromQuaternion(q).elements;
  for (const i of [0, 1, 2, 4, 5, 6, 8, 9, 10]) {
    const a = Math.abs(m[i]);
    if (a > 0.001 && a < 0.999) return false;
  }
  return true;
}

/**
 * Where each sensor looks from, in LDraw units and axes of the part: the colour and
 * distance sensors look out of their front face (+Z in LDraw, the cable leaves at
 * the back); the force sensor's button sticks out at -Z.
 */
const SENSOR_FACES: Record<string, { kind: SensorKind; at: [number, number, number]; dir: [number, number, number] }> = {
  "37308": { kind: "color", at: [0, 0, 10], dir: [0, 0, 1] },
  "37316": { kind: "distance", at: [0, 0, 10], dir: [0, 0, 1] },
  "37312": { kind: "force", at: [0, 0, -70], dir: [0, 0, -1] },
};

function sensorMounts(parts: Measured[], toRobot: THREE.Matrix4): SensorMount[] {
  const out: SensorMount[] = [];
  for (const p of parts) {
    const face = SENSOR_FACES[p.part];
    if (!face) continue;
    const m = toRobot.clone().multiply(p.m);
    // LDraw → our axes: y and z flip.
    const at = new THREE.Vector3(face.at[0] * LDU, -face.at[1] * LDU, -face.at[2] * LDU).applyMatrix4(m);
    const dir = new THREE.Vector3(face.dir[0], -face.dir[1], -face.dir[2]).transformDirection(m);
    const r = (v: number) => Math.round(v * 1e5) / 1e5;
    out.push({ kind: face.kind, pos: [r(at.x), r(at.y), r(at.z)], dir: [r(dir.x), r(dir.y), r(dir.z)], port: p.port });
  }
  return out;
}

function motorSize(part: string): MotorSize {
  return part === "54696p01" ? "medium" : part === "68488" ? "small" : "large";
}

/**
 * A motor's output axle, robot frame: a point on it and the axis of its positive
 * turn. SPIKE motors turn clockwise for positive speeds when you look at the
 * output, i.e. about the axis pointing *into* the motor.
 */
function motorOutput(m: Measured, origin: THREE.Vector3): { at: [number, number, number]; axis: [number, number, number] } {
  const c = localConns(m.part).find((x) => x.rotor && x.kind === "a") ?? localConns(m.part).find((x) => x.rotor);
  if (!c) return { at: m.center.clone().sub(origin).toArray() as [number, number, number], axis: [0, 0, 1] };
  const a = c.a.clone().multiplyScalar(LDU).applyMatrix4(m.m);
  const b = c.b.clone().multiplyScalar(LDU).applyMatrix4(m.m);
  const mid = a.clone().add(b).multiplyScalar(0.5);
  const dir = b.clone().sub(a).normalize();
  // Outward: from the motor body toward its output.
  const out = mid.clone().sub(m.center).dot(dir) >= 0 ? dir : dir.clone().negate();
  const axis = out.negate();
  const r = (v: number) => Math.round(v * 1e5) / 1e5;
  const at = mid.sub(origin);
  return { at: [r(at.x), r(at.y), r(at.z)], axis: [r(axis.x), r(axis.y), r(axis.z)] };
}

/** One box per part, robot frame (an arm part: no trimming at the floor). */
function partCollider(p: Measured, origin: THREE.Vector3): AttachmentDef {
  const DEG = 180 / Math.PI;
  if (isAxisAligned(p.q)) {
    const box = p.aabb.clone().translate(origin.clone().negate());
    const s = box.getSize(new THREE.Vector3());
    const c = box.getCenter(new THREE.Vector3());
    return { id: `p${p.uid}`, shape: { kind: "box", size: [s.x, s.y, s.z] }, offset: [c.x, c.y, c.z], mass: 0, color: 0 };
  }
  const size = p.local.getSize(new THREE.Vector3());
  const e = new THREE.Euler().setFromQuaternion(p.q, "XYZ");
  return {
    id: `p${p.uid}`,
    shape: { kind: "box", size: [size.x, size.y, size.z] },
    offset: p.center.clone().sub(origin).toArray() as [number, number, number],
    rotation: [e.x * DEG, e.y * DEG, e.z * DEG],
    mass: 0,
    color: 0,
  };
}
