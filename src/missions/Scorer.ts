import * as THREE from "three";
import type { MissionModel } from "./MissionModel";
import type { Check, MissionDef, ScoreItem, SeasonDef, Zone } from "./season";
import type { Robot } from "../robot/Robot";
import type { SeasonDecor } from "../field/SeasonModels";

export interface ItemResult {
  item: ScoreItem;
  /** The condition holds. */
  met: boolean;
  /** Points it adds (0 when a better item of its group counts instead). */
  points: number;
}

export interface MissionResult {
  mission: MissionDef;
  items: ItemResult[];
  points: number;
  max: number;
  /** True when official "No Equipment Constraint" zeroes the mission because robot is touching it. */
  blockedByEquipment?: boolean;
  /** True when a critical mission rule (e.g. M04 katydid disturbed) zeroes the mission. */
  disqualified?: boolean;
}

export interface ScoreSheet {
  missions: MissionResult[];
  precision: { tokens: number; points: number; max: number };
  total: number;
  max: number;
}

const UP = new THREE.Vector3(0, 1, 0);
/** A thing counts as inside a zone line with this much tolerance, m. */
const EDGE = 0.003;

/** Scores the field as it is right now. */
export class Scorer {
  private zones = new Map<string, Zone>();
  private byId = new Map<string, MissionModel>();
  private starts = new Map<string, THREE.Vector3>();

  constructor(
    readonly season: SeasonDef,
    models: MissionModel[],
    private readonly decor?: SeasonDecor,
  ) {
    for (const z of [...season.zones, season.homes.left, season.homes.right]) this.zones.set(z.id, z);
    for (const m of models) this.byId.set(m.def.id, m);
    // Where every body starts (the models are built in their start pose).
    for (const m of models) for (const b of m.bodiesWithPictures()) this.starts.set(`${m.def.id}/${b.id}`, vec(b.body.translation()));
  }

  zone(id: string): Zone {
    const z = this.zones.get(id);
    if (!z) throw new Error(`no zone ${id}`);
    return z;
  }

  score(robot: Robot, tokens: number): ScoreSheet {
    const rBox = robotBox(robot);
    const missions = this.season.missions.map((mission) => {
      const blockedByEquipment = mission.noEquipment ? this.robotTouchesModel(rBox, mission.noEquipment) : false;
      const disqualified = mission.failIf ? this.safeCheck(mission.failIf, robot) : false;
      const playable = mission.modelled !== false;
      const items = mission.items.map((item) => ({
        item,
        met: playable && !blockedByEquipment && !disqualified && this.safeCheck(item.check, robot),
        points: 0,
      }));
      // Groups: only the best true item counts.
      const best = new Map<string, ItemResult>();
      for (const r of items) {
        if (!r.met) continue;
        if (!r.item.group) {
          r.points = r.item.points;
          continue;
        }
        const b = best.get(r.item.group);
        if (!b || r.item.points > b.item.points) best.set(r.item.group, r);
      }
      for (const r of best.values()) r.points = r.item.points;
      const max = maxPoints(mission.items);
      return {
        mission,
        items,
        points: items.reduce((s, r) => s + r.points, 0),
        max,
        blockedByEquipment,
        disqualified,
      };
    });
    const pp = this.season.precisionPoints;
    const precision = { tokens, points: pp[Math.max(0, Math.min(pp.length - 1, tokens))] ?? 0, max: Math.max(...pp) };
    const total = missions.reduce((s, m) => s + m.points, 0) + precision.points;
    const max = missions.reduce((s, m) => s + m.max, 0) + precision.max;
    return { missions, precision, total, max };
  }

  /** True if the robot's bounding box touches any piece of `modelId` (No Equipment Constraint). */
  private robotTouchesModel(rBox: THREE.Box3, modelId: string): boolean {
    if (rBox.isEmpty()) return false;
    const padded = rBox.clone().expandByScalar(0.004);
    if (this.byId.has(modelId)) {
      for (const b of this.model(modelId).bodiesWithPictures()) {
        if (padded.intersectsBox(worldBox(b.picture))) return true;
      }
      return false;
    }
    if (this.decor) {
      for (const p of this.decor.pieces) {
        if (p.model === modelId && padded.intersectsBox(worldBox(p.group))) return true;
      }
    }
    return false;
  }

  /** The robot stands wholly inside `zone`. */
  robotWhollyIn(robot: Robot, zoneId: string) {
    return boxIn(robotBox(robot), this.zone(zoneId), true);
  }

  private safeCheck(c: Check, robot: Robot): boolean {
    try {
      return this.check(c, robot);
    } catch (e) {
      console.warn("score check:", e);
      return false;
    }
  }

  private check(c: Check, robot: Robot): boolean {
    switch (c.kind) {
      case "joint": {
        let v: number;
        if (this.byId.has(c.model)) {
          v = this.model(c.model).jointPosition(c.joint);
        } else if (this.decor) {
          const piece = this.decor.findPiece(c.model, c.joint);
          if (!piece) return false;
          v = this.decor.angle(c.model, c.joint);
        } else {
          return false;
        }
        return (c.min === undefined || v >= c.min) && (c.max === undefined || v <= c.max);
      }
      case "jointReached": {
        if (!this.decor?.findPiece(c.model, c.joint)) return false;
        const [lo, hi] = this.decor.reached(c.model, c.joint);
        return (c.min === undefined || hi >= c.min) && (c.max === undefined || lo <= c.max);
      }
      case "inZone": {
        const target = this.bodyOrDecor(c.model, c.body);
        if (!target) return false;
        const z = this.zone(c.zone);
        if (c.whole) return boxIn(worldBox(target.picture), z, true);
        const p = target.body.translation();
        return pointIn(p.x, p.z, z);
      }
      case "tipped": {
        const target = this.bodyOrDecor(c.model, c.body);
        if (!target) return false;
        const r = target.body.rotation();
        const up = UP.clone().applyQuaternion(new THREE.Quaternion(r.x, r.y, r.z, r.w));
        return (Math.acos(Math.max(-1, Math.min(1, up.y))) * 180) / Math.PI >= c.minDeg;
      }
      case "moved": {
        const target = this.bodyOrDecor(c.model, c.body);
        if (!target) return false;
        const d = vec(target.body.translation()).distanceTo(target.start);
        return (c.min === undefined || d >= c.min) && (c.max === undefined || d <= c.max);
      }
      case "robotInZone":
        return boxIn(robotBox(robot), this.zone(c.zone), !!c.whole);
      case "robotInspection": {
        const b = robotBox(robot);
        if (b.isEmpty()) return false;
        const size = b.getSize(new THREE.Vector3());
        // Check footprint against launch area limits AND height <= 305 mm (12 inches), plus <= 4 motors rule
        const motorCount = Object.values(robot.ports).filter((p) => p?.type === "motor").length;
        return (
          size.x <= c.maxW + EDGE &&
          size.z <= c.maxD + EDGE &&
          b.max.y <= c.maxH + EDGE &&
          motorCount <= 4
        );
      }
      case "inHeight": {
        const target = this.bodyOrDecor(c.model, c.body);
        if (!target) return false;
        const y = target.body.translation().y;
        return (c.min === undefined || y >= c.min) && (c.max === undefined || y <= c.max);
      }
      case "touching": {
        const a = this.bodyOrDecor(c.modelA, c.bodyA);
        const b = this.bodyOrDecor(c.modelB, c.bodyB);
        if (!a || !b) return false;
        const tol = c.tolerance ?? 0.004;
        const boxA = worldBox(a.picture).expandByScalar(tol);
        const boxB = worldBox(b.picture);
        return boxA.intersectsBox(boxB);
      }
      case "near": {
        const a = this.bodyOrDecor(c.modelA, c.bodyA);
        const b = this.bodyOrDecor(c.modelB, c.bodyB);
        if (!a || !b) return false;
        const ca = worldBox(a.picture).getCenter(new THREE.Vector3());
        const cb = worldBox(b.picture).getCenter(new THREE.Vector3());
        return Math.hypot(ca.x - cb.x, ca.z - cb.z) <= c.maxDist;
      }
      case "all":
        return c.checks.every((sub) => this.safeCheck(sub, robot));
      case "any":
        return c.checks.some((sub) => this.safeCheck(sub, robot));
    }
  }

  private bodyOrDecor(model: string, bodyId?: string) {
    if (this.byId.has(model)) {
      const b = this.body(model, bodyId);
      return { body: b.body, picture: b.picture, start: this.starts.get(`${model}/${b.id}`)! };
    }
    if (this.decor) {
      const p = this.decor.findPiece(model, bodyId ?? "base");
      if (!p) return null;
      return { body: p.body, picture: p.group, start: vec(p.start) };
    }
    return null;
  }

  private model(id: string) {
    const m = this.byId.get(id);
    if (!m) throw new Error(`no model ${id}`);
    return m;
  }

  /** A model's body: the named one, or its first moving one. */
  private body(model: string, bodyId?: string) {
    const m = this.model(model);
    const all = m.bodiesWithPictures();
    const dynamic = new Set(m.dynamicBodies());
    const b = bodyId ? all.find((x) => x.id === bodyId) : (all.find((x) => dynamic.has(x.body)) ?? all[0]);
    if (!b) throw new Error(`${model}: no body ${bodyId ?? ""}`);
    return b;
  }
}

function maxPoints(items: ScoreItem[]) {
  const groups = new Map<string, number>();
  let sum = 0;
  for (const i of items) {
    if (i.group) groups.set(i.group, Math.max(groups.get(i.group) ?? 0, i.points));
    else sum += i.points;
  }
  for (const v of groups.values()) sum += v;
  return sum;
}

function vec(v: { x: number; y: number; z: number }) {
  return new THREE.Vector3(v.x, v.y, v.z);
}

function pointIn(x: number, z: number, zone: Zone) {
  return Math.abs(x - zone.x) <= zone.w / 2 + EDGE && Math.abs(z - zone.z) <= zone.d / 2 + EDGE;
}

/** Box over the zone (seen from above): wholly inside, or overlapping at all. */
function boxIn(b: THREE.Box3, zone: Zone, whole: boolean) {
  if (b.isEmpty()) return false;
  const x0 = zone.x - zone.w / 2 - EDGE;
  const x1 = zone.x + zone.w / 2 + EDGE;
  const z0 = zone.z - zone.d / 2 - EDGE;
  const z1 = zone.z + zone.d / 2 + EDGE;
  if (whole) return b.min.x >= x0 && b.max.x <= x1 && b.min.z >= z0 && b.max.z <= z1;
  return b.max.x >= x0 && b.min.x <= x1 && b.max.z >= z0 && b.min.z <= z1;
}

/** The robot's outline seen from above (chassis and arms). */
export function robotBox(robot: Robot) {
  const box = partsBox(robot.object);
  for (const a of robot.arms) box.union(partsBox(a.object));
  return box;
}

/** Box of the robot's real parts: the soft contact-shadow decal under it is not part of the robot. */
function partsBox(o: THREE.Object3D) {
  o.updateMatrixWorld(true);
  const box = new THREE.Box3();
  const part = new THREE.Box3();
  o.traverse((c) => {
    const mesh = c as THREE.Mesh;
    if (!mesh.isMesh || mesh.userData.decal || !mesh.geometry) return;
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    part.copy(mesh.geometry.boundingBox!).applyMatrix4(mesh.matrixWorld);
    box.union(part);
  });
  return box;
}

/** Bounding box where the object is now (not where it was last drawn). */
function worldBox(o: THREE.Object3D) {
  o.updateMatrixWorld(true);
  return new THREE.Box3().setFromObject(o);
}
