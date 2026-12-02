import * as THREE from "three";
import type { PhysicsWorld } from "../physics/PhysicsWorld";
import { MAT } from "../field/dimensions";
import { matPixels } from "../field/Field";
import type { SensorKind, SensorMount } from "./config";
import type { Robot } from "./Robot";

/** Colours the SPIKE colour sensor reports. */
export type SpikeColor = "black" | "violet" | "blue" | "azure" | "green" | "yellow" | "red" | "white" | "none";

export interface ColorReading {
  /** 0…100 */
  reflection: number;
  color: SpikeColor;
  /** What the sensor sees, 0…255 each. */
  rgb: [number, number, number];
}

/** The colour sensor sees well up to about this far, m; further on the light fades. */
const COLOR_CLEAR = 0.016;
const COLOR_FADE = 0.03;
/** The distance sensor's range, m. */
const DISTANCE_MAX = 2.0;
const TABLE_RGB: [number, number, number] = [0x8a, 0x6a, 0x48];

/**
 * Sensor readings, measured on demand from where the robot stands right now:
 * colour sensor → the mat picture (or the colour of a model) under its face,
 * distance sensor → a ray, force sensor → whether anything touches its button.
 */
export class RobotSensors {
  constructor(
    private readonly physics: PhysicsWorld,
    private readonly robot: () => Robot,
  ) {}

  /** Plugged-in sensors of one kind on the current robot, in design order. */
  mounts(kind: SensorKind): SensorMount[] {
    return (this.robot().cfg.custom?.sensors ?? []).filter((s) => s.kind === kind && s.port);
  }

  /** The sensor on a hub port (any kind), or null. */
  atPort(port: string): SensorMount | null {
    return (this.robot().cfg.custom?.sensors ?? []).find((s) => s.port === port) ?? null;
  }

  count(kind: SensorKind) {
    return this.mounts(kind).length;
  }

  color(index: number | SensorMount = 0): ColorReading {
    const m = this.mount("color", index);
    const { origin, dir } = this.place(m);
    const hit = this.ray(origin, dir, COLOR_CLEAR + COLOR_FADE);
    if (!hit) return { reflection: 0, color: "none", rgb: [0, 0, 0] };
    const fade = Math.max(0, Math.min(1, 1 - (hit.toi - COLOR_CLEAR) / COLOR_FADE));
    let rgb: [number, number, number];
    if (hit.ground) {
      const p = origin.clone().addScaledVector(dir, hit.toi);
      // The light spot grows a little with distance.
      rgb = sampleMat(p.x, p.z, 0.004 + hit.toi * 0.2);
    } else {
      const c = new THREE.Color(hit.color ?? 0x808080);
      rgb = [c.r * 255, c.g * 255, c.b * 255];
    }
    const seen: [number, number, number] = [rgb[0] * fade, rgb[1] * fade, rgb[2] * fade];
    const lum = (0.299 * seen[0] + 0.587 * seen[1] + 0.114 * seen[2]) / 255;
    return {
      reflection: Math.round(Math.min(100, lum * 100)),
      color: fade < 0.4 ? "none" : classify(seen),
      rgb: [Math.round(seen[0]), Math.round(seen[1]), Math.round(seen[2])],
    };
  }

  /** mm to the nearest thing in front of the distance sensor, or -1 if nothing within 2 m. */
  distance(index: number | SensorMount = 0): number {
    const { origin, dir } = this.place(this.mount("distance", index));
    const hit = this.ray(origin, dir, DISTANCE_MAX);
    return hit ? Math.round(hit.toi * 1000) : -1;
  }

  /** True while something presses the force sensor's button. */
  pressed(index: number | SensorMount = 0): boolean {
    const { origin, dir } = this.place(this.mount("force", index));
    const R = this.physics.R;
    const p = origin.addScaledVector(dir, 0.002);
    const hit = this.physics.world.intersectionWithShape(
      { x: p.x, y: p.y, z: p.z },
      { x: 0, y: 0, z: 0, w: 1 },
      new R.Ball(0.0035),
      R.QueryFilterFlags.EXCLUDE_SENSORS,
      undefined,
      undefined,
      this.robot().body,
      this.notArm(),
    );
    return !!hit;
  }

  private mount(kind: SensorKind, index: number | SensorMount): SensorMount {
    if (typeof index !== "number") return index;
    const m = this.mounts(kind)[index];
    if (!m) throw new SensorMissing(kind, index);
    return m;
  }

  /** Sensor face position and direction in the world. */
  private place(m: SensorMount) {
    const body = this.robot().body;
    const t = body.translation();
    const r = body.rotation();
    const q = new THREE.Quaternion(r.x, r.y, r.z, r.w);
    const origin = new THREE.Vector3(...m.pos).applyQuaternion(q).add(new THREE.Vector3(t.x, t.y, t.z));
    const dir = new THREE.Vector3(...m.dir).applyQuaternion(q).normalize();
    return { origin, dir };
  }

  /** Sensors don't see the robot's own arms. */
  private notArm() {
    const arms = this.robot().arms.map((a) => a.body.handle);
    if (!arms.length) return undefined;
    return (col: { parent(): { handle: number } | null }) => !arms.includes(col.parent()?.handle ?? -1);
  }

  private ray(origin: THREE.Vector3, dir: THREE.Vector3, max: number) {
    const R = this.physics.R;
    const hit = this.physics.world.castRay(
      new R.Ray({ x: origin.x, y: origin.y, z: origin.z }, { x: dir.x, y: dir.y, z: dir.z }),
      max,
      true,
      R.QueryFilterFlags.EXCLUDE_SENSORS,
      undefined,
      undefined,
      this.robot().body,
      this.notArm(),
    );
    if (!hit) return null;
    const ground = hit.collider.handle === this.physics.ground.handle;
    return { toi: hit.timeOfImpact, ground, color: this.physics.colliderColor.get(hit.collider.handle) };
  }
}

export class SensorMissing extends Error {
  constructor(
    readonly kind: SensorKind,
    readonly index: number,
  ) {
    super(`no ${kind} sensor #${index + 1}`);
  }
}

/** Average mat colour in a small disc around (x, z), 0…255. */
function sampleMat(x: number, z: number, radius: number): [number, number, number] {
  const { data, w, h } = matPixels;
  if (!data) return [240, 240, 235];
  let r = 0, g = 0, b = 0, n = 0;
  const steps = 3;
  for (let i = -steps; i <= steps; i++) {
    for (let j = -steps; j <= steps; j++) {
      if (i * i + j * j > steps * steps) continue;
      const px = x + (i / steps) * radius;
      const pz = z + (j / steps) * radius;
      const u = (px + MAT.length / 2) / MAT.length;
      const v = (pz + MAT.width / 2) / MAT.width;
      if (u < 0 || u >= 1 || v < 0 || v >= 1) {
        r += TABLE_RGB[0]; g += TABLE_RGB[1]; b += TABLE_RGB[2];
      } else {
        const k = (Math.floor(v * h) * w + Math.floor(u * w)) * 4;
        r += data[k]; g += data[k + 1]; b += data[k + 2];
      }
      n++;
    }
  }
  return [r / n, g / n, b / n];
}

/** Nearest SPIKE colour, from hue / saturation / brightness. */
export function classify([r8, g8, b8]: [number, number, number]): SpikeColor {
  const r = r8 / 255, g = g8 / 255, b = b8 / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const v = max;
  const s = max > 0 ? (max - min) / max : 0;
  if (v < 0.16) return "black";
  if (s < 0.28) return v > 0.55 ? "white" : v < 0.3 ? "black" : "none";
  let hue: number;
  const d = max - min;
  if (max === r) hue = 60 * (((g - b) / d) % 6);
  else if (max === g) hue = 60 * ((b - r) / d + 2);
  else hue = 60 * ((r - g) / d + 4);
  if (hue < 0) hue += 360;
  if (hue < 22 || hue >= 330) return "red";
  if (hue < 75) return "yellow";
  if (hue < 165) return "green";
  if (hue < 200) return "azure";
  if (hue < 260) return "blue";
  return "violet";
}
