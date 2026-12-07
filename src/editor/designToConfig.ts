import * as THREE from "three";
import {
  DEFAULT_ROBOT,
  type ArmDef,
  type AttachmentDef,
  type ExtraCasterDef,
  type ExtraWheelDef,
  type MotorSize,
  type PassiveHingeDef,
  type PortDevice,
  type RobotConfig,
  type SensorKind,
  type SensorMount,
} from "../robot/config";
import { LDU, PartLibrary, type PartVoxels } from "../parts/PartLibrary";
import type { StringKey } from "../i18n";
import { partMatrix, PORTS, type Port, type RobotDesign } from "./design";
import { analyzeConnections, localConns } from "./connections";
import { computeCompoundInertia, type MassElement } from "../physics/inertia";
import { materialForPart, tireSpecForPart } from "../physics/partPhysics";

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

/** Tiny clearance tolerance (0.5 mm) to flag truly floor-scraping parts without hiding real scrapes. */
const FLOOR_WARN_GAP = 0.0005;
/** ABS density × average hollow fill factor for unweighed Technic parts. */
const FILL_DENSITY = 1050 * 0.22;
/** Hollow / concave parts that MUST use voxel sub-box decomposition so openings stay physically open. */
const HOLLOW_PARTS = new Set([
  "64179", // Frame 5x7
  "39794", // Frame 7x11
  "39790", // Frame 11x15
  "32140", // L-beam 2x4
  "32526", // L-beam 3x5
  "60484", // T-beam 3x3
  "32271", // Bent 3x7
  "6629",  // Bent 4x6
  "32009", // Double bent
  "99773", // Triangle
  "55615", // Corner 3x3
]);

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
 * Turns an editor design into a physically faithful simulator RobotConfig:
 * - Exact 3D Steiner compound inertia tensor from every individual LEGO part
 * - Multi-box voxel colliders for hollow frames & L/bent beams (open interiors!)
 * - Real per-part physical materials (rubber tires, steel caster, glossy/matte ABS)
 * - Supports 2WD, 4WD, 6WD, extra passive idler wheels, multiple casters, geared trains & passive hinges
 */
export function designToConfig(design: RobotDesign): DesignReport {
  const errors: DesignIssue[] = [];
  const warnings: DesignIssue[] = [];
  const parts: Measured[] = [];
  const all = new THREE.Box3();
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
  const stats: DesignReport["stats"] = {
    mass: totalMass,
    parts: parts.length,
    size: [allSize.x, allSize.y, allSize.z],
    loose: conn.loose.length,
  };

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

  // ---- Drive wheels: primary pair on one lateral axis ----
  const wheels = parts
    .filter((p) => p.role === "wheel")
    .map((p) => {
      const axis = new THREE.Vector3(0, 0, 1).applyQuaternion(p.q);
      const size = p.local.getSize(new THREE.Vector3());
      return { p, axisOk: Math.abs(axis.z) > 0.95, radius: size.x / 2, width: size.z };
    });
  for (const w of wheels) if (!w.axisOk) warnings.push({ key: "w_wheelAxis", uids: [w.p.uid] });
  type W = (typeof wheels)[number];

  const findPair = (requireDrive: boolean): [W, W] | null => {
    let pair: [W, W] | null = null;
    let best = 0;
    for (let i = 0; i < wheels.length; i++) {
      for (let j = i + 1; j < wheels.length; j++) {
        const a = wheels[i];
        const b = wheels[j];
        if (!a.axisOk || !b.axisOk) continue;
        if (requireDrive) {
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

  // ---- Arms: auxiliary motors + geared outputs ----
  const armOf = new Map<number, number>();
  const armMotors: { motor: Measured; parts: Measured[]; gearRatio: number; gearEfficiency: number }[] = [];
  for (const m of parts) {
    if (m.role !== "motor" || m === motorL || m === motorR) continue;
    const carried = (conn.rotorParts.get(m.uid) ?? [])
      .map((uid) => parts.find((p) => p.uid === uid))
      .filter((p): p is Measured => !!p && !drive.has(p.uid) && !armOf.has(p.uid) && p !== motorL && p !== motorR);
    if (!carried.length) continue;
    for (const p of carried) armOf.set(p.uid, armMotors.length);
    const ratioInfo = conn.gearRatios?.get(m.uid) ?? { ratio: 1, efficiency: 1 };
    armMotors.push({ motor: m, parts: carried, gearRatio: ratioInfo.ratio, gearEfficiency: ratioInfo.efficiency });
  }

  // ---- Passive hinged subassemblies (gravity hooks, flaps, unpowered linkages) ----
  const passiveOf = new Map<number, number>();
  const passiveHinges: PassiveHingeDef[] = [];
  for (const ph of conn.passiveHinges ?? []) {
    const carried = ph.parts
      .map((uid) => parts.find((p) => p.uid === uid))
      .filter((p): p is Measured => !!p && !drive.has(p.uid) && !armOf.has(p.uid) && !passiveOf.has(p.uid));
    if (!carried.length) continue;
    const idx = passiveHinges.length;
    for (const p of carried) passiveOf.set(p.uid, idx);
    const solid = carried.filter((p) => p.cat !== "pins");
    const totalPassiveMass = carried.reduce((s, p) => s + p.mass, 0);
    const vol = (p: Measured) => {
      const s = p.local.getSize(new THREE.Vector3());
      return s.x * s.y * s.z;
    };
    const volSum = solid.reduce((s, p) => s + vol(p), 0) || 1;
    passiveHinges.push({
      id: `passive_${idx}`,
      anchor: [
        ph.anchor.x * LDU - origin.x,
        ph.anchor.y * LDU - origin.y,
        ph.anchor.z * LDU - origin.z,
      ],
      axis: [ph.axis.x, ph.axis.y, ph.axis.z],
      pinPreset: ph.frictionPin ? "friction_black" : "free_grey",
      colliders: solid.flatMap((p) => partColliders(p, origin, (totalPassiveMass * vol(p)) / volSum, false)),
      parts: carried.map((p) => parts.indexOf(p)),
    });
  }

  // ---- Extra wheels (4WD / 6WD driven OR passive floor-rolling idlers!) ----
  const extraWheelParts = wheels.filter((w) => !drive.has(w.p.uid));
  const extraWheels: ExtraWheelDef[] = [];
  for (const ew of extraWheelParts) {
    if (!ew.axisOk) continue;
    const c = ew.p.center.clone().sub(origin);
    const drvMotor = conn.driven.get(ew.p.uid);
    let side: ExtraWheelDef["side"] = "idler";
    if (drvMotor === motorL.uid) side = "left";
    else if (drvMotor === motorR.uid) side = "right";
    else if (drvMotor !== undefined) side = c.z < 0 ? "left" : "right";
    extraWheels.push({
      id: `ew_${ew.p.uid}`,
      side,
      x: c.x,
      z: c.z,
      radius: ew.radius,
      width: ew.width,
      partId: ew.p.part,
      gearRatio: conn.wheelGearRatio?.get(ew.p.uid) ?? 1,
    });
  }

  // ---- Exact 3D Steiner Mass & Compound Inertia Tensor ----
  const massElements: MassElement[] = [];
  for (const p of parts) {
    if (armOf.has(p.uid) || passiveOf.has(p.uid)) continue;
    const relCenter = p.center.clone().sub(origin);
    const size = p.local.getSize(new THREE.Vector3());
    if (p.role === "wheel") {
      massElements.push({
        mass: p.mass,
        center: relCenter,
        rotation: p.q.clone().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2)),
        shape: { kind: "cylinder", radius: size.x / 2, height: size.z },
      });
    } else if (p.role === "caster") {
      massElements.push({
        mass: p.mass,
        center: relCenter,
        shape: { kind: "ball", radius: Math.max(0.008, Math.min(size.x, size.y, size.z) / 2) },
      });
    } else {
      massElements.push({
        mass: p.mass,
        center: relCenter,
        rotation: p.q,
        shape: { kind: "box", size: [size.x, size.y, size.z] },
      });
    }
  }
  const compound = computeCompoundInertia(massElements);
  const com = new THREE.Vector3(compound.com.x, compound.com.y, compound.com.z);
  const bodyMass = compound.mass;
  if (Math.abs(com.z) > 0.012) warnings.push({ key: "w_comSide", args: { mm: Math.round(com.z * 1000) } });

  // ---- Casters (supports 1 or more steel caster balls!) ----
  let caster: { x: number; z: number; radius: number };
  let casterDrag = DEFAULT_ROBOT.casterDrag;
  const extraCasters: ExtraCasterDef[] = [];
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
    caster = { x: b.c.x, z: b.c.z, radius: b.radius };
    const gap = b.c.y - b.radius;
    if (Math.abs(gap) > 0.003) {
      warnings.push({ key: gap > 0 ? "w_casterHigh" : "w_casterLow", args: { mm: Math.abs(gap * 1000).toFixed(0) }, uids: [b.p.uid] });
    }
    for (let i = 1; i < balls.length; i++) {
      extraCasters.push({ x: balls[i].c.x, z: balls[i].c.z, radius: balls[i].radius, drag: DEFAULT_ROBOT.casterDrag });
    }
  } else if (extraWheels.some((ew) => Math.abs(ew.x) > 0.025)) {
    // A 4WD/6WD robot with extra wheels off the primary axle does not need a caster ball!
    const far = extraWheels.reduce((best, ew) => (Math.abs(ew.x) > Math.abs(best.x) ? ew : best), extraWheels[0]);
    caster = { x: far.x, z: 0, radius: 0.004 };
    casterDrag = 0.01;
  } else {
    const back = com.x < 0;
    let x = 0;
    for (const p of parts) {
      if (drive.has(p.uid)) continue;
      x = back ? Math.min(x, p.aabb.min.x - origin.x) : Math.max(x, p.aabb.max.x - origin.x);
    }
    caster = { x: x + (back ? 0.006 : -0.006), z: 0, radius: 0.005 };
    casterDrag = 0.35;
    warnings.push({ key: "w_noCaster" });
  }
  if (Math.abs(caster.x) < 0.02) {
    errors.push({ key: "e_casterOnAxle" });
  } else if (!extraWheels.length && (com.x / caster.x < -0.02 || com.x / caster.x > 1.02)) {
    warnings.push({ key: "w_tips" });
  }

  // ---- Colliders: multi-box voxel decomposition for hollow frames & L-beams, exact per-part materials ----
  const attachments: AttachmentDef[] = [];
  const floorParts: number[] = [];
  for (const p of parts) {
    if (drive.has(p.uid) || p.cat === "pins" || armOf.has(p.uid) || passiveOf.has(p.uid)) continue;
    const rolling = p.role === "caster" || p.role === "wheel";
    if (p.role === "wheel") {
      const wheelExtra = extraWheelParts.find((w) => w.p.uid === p.uid);
      if (wheelExtra?.axisOk) {
        attachments.push({
          id: `p${p.uid}`,
          shape: { kind: "cylinder", radius: wheelExtra.radius, height: wheelExtra.width },
          offset: p.center.clone().sub(origin).toArray() as [number, number, number],
          rotation: [90, 0, 0],
          mass: 0,
          color: 0,
          material: materialForPart(p.part, p.cat, p.role),
          rolling: true,
        });
        continue;
      }
    }
    if (!rolling && p.aabb.min.y - origin.y < FLOOR_WARN_GAP) floorParts.push(p.uid);
    const cols = partColliders(p, origin, 0, rolling);
    attachments.push(...cols);
  }
  if (floorParts.length) warnings.push({ key: "w_floor", uids: floorParts });

  // ---- Overall size & frames ----
  const body = new THREE.Box3();
  for (const p of parts) if (!drive.has(p.uid)) body.union(p.aabb);
  body.translate(origin.clone().negate());
  const L = Math.max(0.05, all.max.x - all.min.x);
  const W = Math.max(0.05, all.max.z - all.min.z);
  const H = Math.max(0.03, all.max.y - origin.y);
  const toRobot = new THREE.Matrix4().makeTranslation(-origin.x, -origin.y, -origin.z);

  // ---- Arms and ports ----
  const arms: ArmDef[] = armMotors.map(({ motor, parts: carried, gearRatio, gearEfficiency }) => {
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
      gearRatio,
      gearEfficiency,
      colliders: solid.flatMap((p) => partColliders(p, origin, (armMass * vol(p)) / volSum, false)),
      parts: carried.map((p) => parts.indexOf(p)),
    };
  });

  const ports: Partial<Record<Port, PortDevice>> = {};
  for (const [side, m] of [["left", motorL], ["right", motorR]] as const) {
    if (!m.port) continue;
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

  const tireSpec = tireSpecForPart(wl.p.part, 2 * r);
  const driveRatioL = conn.wheelGearRatio?.get(wl.p.uid) ?? 1;
  const driveRatioR = conn.wheelGearRatio?.get(wr.p.uid) ?? 1;

  const config: RobotConfig = {
    ...DEFAULT_ROBOT,
    wheelDiameter: 2 * r,
    wheelWidth: (wl.width + wr.width) / 2,
    wheelPartId: wl.p.part,
    axleTrack: track,
    bodyLength: L,
    bodyWidth: W,
    bodyHeight: Math.max(0.01, body.max.y - Math.max(0, body.min.y)),
    bodyFrontOffset: all.max.x - origin.x,
    clearance: Math.max(0.001, body.min.y),
    mass: bodyMass,
    centerOfMass: { x: com.x, y: Math.max(0.01, com.y), z: com.z },
    caster,
    casterDrag,
    extraWheels: extraWheels.length ? extraWheels : undefined,
    extraCasters: extraCasters.length ? extraCasters : undefined,
    driveGearRatio: { left: driveRatioL, right: driveRatioR },
    suspension: {
      travel: DEFAULT_ROBOT.suspension.travel,
      stiffness: tireSpec.radialStiffness,
      damping: tireSpec.radialDamping,
    },
    tireGrip: tireSpec.peakGrip,
    attachments,
    inertiaBox: [L, W, H],
    principalInertia: [compound.principalInertia.x, compound.principalInertia.y, compound.principalInertia.z],
    principalFrame: [compound.principalFrame.x, compound.principalFrame.y, compound.principalFrame.z, compound.principalFrame.w],
    custom: {
      parts: parts.map((p) => ({
        part: p.part,
        color: p.color,
        matrix: toRobot.clone().multiply(p.m).toArray(),
      })),
      wheels: { left: parts.indexOf(wl.p), right: parts.indexOf(wr.p) },
      sensors: sensorMounts(parts, toRobot),
      arms,
      passiveHinges: passiveHinges.length ? passiveHinges : undefined,
      ports,
      hub: hasHub,
    },
  };
  return { config: errors.length ? null : config, errors, warnings, stats };
}

/**
 * Generates accurate collider(s) for a LEGO part:
 * - For hollow frames, L-beams, bent beams & triangles: decomposes loaded PartVoxels into
 *   sub-boxes so holes & inner corners stay physically open!
 * - For convex/solid parts: single oriented box with exact physical material.
 */
function partColliders(p: Measured, origin: THREE.Vector3, totalMass: number, rolling: boolean): AttachmentDef[] {
  const mat = materialForPart(p.part, p.cat, p.role);
  const vox = HOLLOW_PARTS.has(p.part) ? PartLibrary.voxels(p.part) : null;
  if (vox && vox.b.length >= 12) {
    const subBoxes = voxelSubBoxes(vox);
    if (subBoxes.length > 1 && subBoxes.length <= 20) {
      const DEG = 180 / Math.PI;
      const e = new THREE.Euler().setFromQuaternion(p.q, "XYZ");
      const rot: [number, number, number] = [e.x * DEG, e.y * DEG, e.z * DEG];
      const volSum = subBoxes.reduce((s, b) => s + b.size[0] * b.size[1] * b.size[2], 0) || 1;
      return subBoxes.map((b, idx) => {
        const worldCenter = new THREE.Vector3(...b.center).applyMatrix4(p.m).sub(origin);
        const subVol = b.size[0] * b.size[1] * b.size[2];
        return {
          id: `p${p.uid}_${idx}`,
          shape: { kind: "box", size: b.size },
          offset: [worldCenter.x, worldCenter.y, worldCenter.z],
          rotation: rot,
          mass: totalMass > 0 ? (totalMass * subVol) / volSum : 0,
          color: 0,
          material: mat,
          rolling,
        };
      });
    }
  }
  return [singleBoxCollider(p, origin, totalMass, rolling, mat)];
}

/** Convert baked LDraw PartVoxels into local-frame sub-boxes (meters, Y-up, Z-flipped). */
function voxelSubBoxes(vox: PartVoxels): { center: [number, number, number]; size: [number, number, number] }[] {
  const out: { center: [number, number, number]; size: [number, number, number] }[] = [];
  const { v, o, b } = vox;
  for (let i = 0; i < b.length; i += 6) {
    const x0 = (o[0] + b[i] * v) * LDU;
    const x1 = (o[0] + b[i + 3] * v) * LDU;
    // LDraw Y and Z invert in local frame
    const y0 = -(o[1] + b[i + 4] * v) * LDU;
    const y1 = -(o[1] + b[i + 1] * v) * LDU;
    const z0 = -(o[2] + b[i + 5] * v) * LDU;
    const z1 = -(o[2] + b[i + 2] * v) * LDU;
    const sx = Math.max(0.001, x1 - x0);
    const sy = Math.max(0.001, y1 - y0);
    const sz = Math.max(0.001, z1 - z0);
    out.push({
      center: [(x0 + x1) * 0.5, (y0 + y1) * 0.5, (z0 + z1) * 0.5],
      size: [sx, sy, sz],
    });
  }
  return out;
}

function singleBoxCollider(
  p: Measured,
  origin: THREE.Vector3,
  mass: number,
  rolling: boolean,
  material: AttachmentDef["material"],
): AttachmentDef {
  const DEG = 180 / Math.PI;
  if (isAxisAligned(p.q)) {
    const box = p.aabb.clone().translate(origin.clone().negate());
    const s = box.getSize(new THREE.Vector3());
    const c = box.getCenter(new THREE.Vector3());
    return {
      id: `p${p.uid}`,
      shape: { kind: "box", size: [Math.max(0.001, s.x), Math.max(0.001, s.y), Math.max(0.001, s.z)] },
      offset: [c.x, c.y, c.z],
      mass,
      color: 0,
      material,
      rolling,
    };
  }
  const size = p.local.getSize(new THREE.Vector3());
  const e = new THREE.Euler().setFromQuaternion(p.q, "XYZ");
  return {
    id: `p${p.uid}`,
    shape: { kind: "box", size: [size.x, size.y, size.z] },
    offset: p.center.clone().sub(origin).toArray() as [number, number, number],
    rotation: [e.x * DEG, e.y * DEG, e.z * DEG],
    mass,
    color: 0,
    material,
    rolling,
  };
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

function motorOutput(m: Measured, origin: THREE.Vector3): { at: [number, number, number]; axis: [number, number, number] } {
  const c = localConns(m.part).find((x) => x.rotor && x.kind === "a") ?? localConns(m.part).find((x) => x.rotor);
  if (!c) return { at: m.center.clone().sub(origin).toArray() as [number, number, number], axis: [0, 0, 1] };
  const a = c.a.clone().multiplyScalar(LDU).applyMatrix4(m.m);
  const b = c.b.clone().multiplyScalar(LDU).applyMatrix4(m.m);
  const mid = a.clone().add(b).multiplyScalar(0.5);
  const dir = b.clone().sub(a).normalize();
  const out = mid.clone().sub(m.center).dot(dir) >= 0 ? dir : dir.clone().negate();
  const axis = out.negate();
  const r = (v: number) => Math.round(v * 1e5) / 1e5;
  const at = mid.sub(origin);
  return { at: [r(at.x), r(at.y), r(at.z)], axis: [r(axis.x), r(axis.y), r(axis.z)] };
}
