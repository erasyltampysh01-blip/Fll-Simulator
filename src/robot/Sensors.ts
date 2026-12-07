import * as THREE from "three";
import type { PhysicsWorld } from "../physics/PhysicsWorld";
import { MAT } from "../field/dimensions";
import { matPixels } from "../field/Field";
import type { SensorKind, SensorMount } from "./config";
import type { Robot } from "./Robot";
import { SeededRNG } from "../physics/rng";

/** Colours the SPIKE colour sensor reports. */
export type SpikeColor = "black" | "violet" | "blue" | "azure" | "green" | "yellow" | "red" | "white" | "none";

export interface ColorReading {
  /** 0…100 */
  reflection: number;
  color: SpikeColor;
  /** What the sensor sees, 0…255 each. */
  rgb: [number, number, number];
}

/** Physical constants of LEGO SPIKE Prime sensors (SI units). */
export const SENSOR_PHYSICS = {
  /** Color sensor optimal range & falloff (m). */
  colorClearM: 0.016,
  colorFadeM: 0.030,
  /** Color LED cone half-angle (rad, ~16°). */
  colorConeRad: (16 * Math.PI) / 180,
  /** Photodiode first-order low-pass time constant (s) -> blurs thin lines at high speed. */
  colorTauSec: 0.008,
  /** Ultrasonic maximum range & blind deadzone (m). */
  distanceMaxM: 2.0,
  distanceMinDeadzoneM: 0.040,
  /** Ultrasonic acoustic cone half-angle (rad, ~12.5° -> 25° full beamwidth). */
  ultrasonicHalfConeRad: (12.5 * Math.PI) / 180,
  /** Maximum specular incidence angle (deg) before acoustic echo reflects away from flat wall! */
  ultrasonicMaxIncidenceDeg: 32,
  /** Force sensor plunger spring stiffness (N/m), travel (m), activation threshold (N), max (N). */
  forceSpringNPerM: 1500,
  forceTravelM: 0.004,
  forceTriggerN: 1.5,
  forceMaxN: 10.0,
} as const;

const TABLE_RGB: [number, number, number] = [0x8a, 0x6a, 0x48];

/**
 * Physically grounded SPIKE Prime sensors:
 * - Color sensor (`37308`): multi-ray LED cone + specular vinyl glare from ambient light + photodiode blur
 * - Ultrasonic distance sensor (`37316`): 25° acoustic cone + specular oblique-angle echo dropout + 40mm deadzone
 * - Force sensor (`37312`): analog 0–10 N spring plunger (0.1 N resolution, 1.5 N press threshold, Newton's 3rd law pushback)
 */
export class RobotSensors {
  realistic = false;
  ambientLight = 0.4;
  private readonly rng: SeededRNG;
  private readonly filteredRgb = new Map<string, [number, number, number]>();

  constructor(
    private readonly physics: PhysicsWorld,
    private readonly robot: () => Robot,
  ) {
    this.rng = physics.rng.fork(707);
  }

  setEnvironment(realistic: boolean, ambientLight: number) {
    this.realistic = realistic;
    this.ambientLight = Math.max(0, Math.min(1, ambientLight));
  }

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
    const maxDist = SENSOR_PHYSICS.colorClearM + SENSOR_PHYSICS.colorFadeM;
    const hit = this.rayWithNormal(origin, dir, maxDist);
    if (!hit) return { reflection: 0, color: "none", rgb: [0, 0, 0] };

    const fade = Math.max(0, Math.min(1, 1 - (hit.toi - SENSOR_PHYSICS.colorClearM) / SENSOR_PHYSICS.colorFadeM));
    let rgb: [number, number, number];
    let glossiness = 0.25;

    if (hit.ground) {
      const p = origin.clone().addScaledVector(dir, hit.toi);
      const spotRadius = 0.004 + hit.toi * Math.tan(SENSOR_PHYSICS.colorConeRad);
      rgb = sampleMat(p.x, p.z, spotRadius);
      glossiness = this.physics.surface.sample(p.x, p.z).glossiness;
    } else {
      const c = new THREE.Color(hit.color ?? 0x808080);
      rgb = [c.r * 255, c.g * 255, c.b * 255];
      glossiness = 0.45;
    }

    let r = rgb[0] * fade;
    let g = rgb[1] * fade;
    let b = rgb[2] * fade;

    if (this.realistic) {
      // Specular glare on glossy vinyl + ambient light bleed when sensor sits high above mat
      const incidence = Math.abs(dir.dot(hit.normal));
      const heightBleed = Math.max(0, (hit.toi - 0.012) / 0.025);
      const glare = this.ambientLight * (glossiness * incidence * 28 + heightBleed * 22);
      const noise = this.rng.gaussian() * 2.2;
      r = Math.max(0, Math.min(255, r + glare + noise));
      g = Math.max(0, Math.min(255, g + glare + noise));
      b = Math.max(0, Math.min(255, b + glare + noise));

      // Photodiode temporal smoothing (motion blur across fast black lines)
      const key = `${m.port ?? "x"}_${m.pos.join(",")}`;
      const prev = this.filteredRgb.get(key);
      if (prev) {
        const alpha = 0.45;
        r = prev[0] + (r - prev[0]) * alpha;
        g = prev[1] + (g - prev[1]) * alpha;
        b = prev[2] + (b - prev[2]) * alpha;
      }
      this.filteredRgb.set(key, [r, g, b]);
    }

    const seen: [number, number, number] = [r, g, b];
    const lum = (0.299 * seen[0] + 0.587 * seen[1] + 0.114 * seen[2]) / 255;
    return {
      reflection: Math.round(Math.min(100, lum * 100)),
      color: fade < 0.4 ? "none" : classify(seen),
      rgb: [Math.round(seen[0]), Math.round(seen[1]), Math.round(seen[2])],
    };
  }

  /**
   * mm to the nearest acoustic reflector in front of the ultrasonic sensor, or -1 if no valid echo.
   * In realistic mode: casts a 9-ray 25° acoustic cone, drops echoes hitting flat walls past 32°
   * specular incidence, enforces 40 mm deadzone, and adds calibrated ultrasonic noise.
   */
  distance(index: number | SensorMount = 0): number {
    const { origin, dir } = this.place(this.mount("distance", index));
    if (!this.realistic) {
      const hit = this.rayWithNormal(origin, dir, SENSOR_PHYSICS.distanceMaxM);
      return hit ? Math.round(hit.toi * 1000) : -1;
    }

    const coneRays = buildConeDirections(dir, SENSOR_PHYSICS.ultrasonicHalfConeRad);
    const cosCutoff = Math.cos((SENSOR_PHYSICS.ultrasonicMaxIncidenceDeg * Math.PI) / 180);
    let bestToi = Infinity;

    for (const rDir of coneRays) {
      const hit = this.rayWithNormal(origin, rDir, SENSOR_PHYSICS.distanceMaxM);
      if (!hit) continue;
      // Specular acoustic reflection check: steep oblique hits bounce ultrasonic pulse away!
      const cosInc = Math.abs(rDir.dot(hit.normal));
      if (cosInc < cosCutoff) continue;
      if (hit.toi < bestToi) bestToi = hit.toi;
    }

    if (!Number.isFinite(bestToi)) return -1;
    if (bestToi < SENSOR_PHYSICS.distanceMinDeadzoneM) return -1; // blind zone < 40 mm

    const noiseMm = this.rng.gaussian() * (1.8 + bestToi * 5);
    return Math.max(40, Math.min(2000, Math.round(bestToi * 1000 + noiseMm)));
  }

  /**
   * Continuous analog force on the SPIKE Force Sensor plunger (0.0 – 10.0 N, step 0.1 N).
   * Models real 4 mm plunger spring compression (1500 N/m):
   * - Free/untouched -> 0.0 N
   * - Light loose brick -> small compression proportional to resistance (< 1.5 N)
   * - Solid wall or heavy model -> high compression (up to 10.0 N)
   */
  force(index: number | SensorMount = 0): number {
    const { origin, dir } = this.place(this.mount("force", index));
    const travel = SENSOR_PHYSICS.forceTravelM;
    // Cast backwards from the tip of the extended plunger toward the housing to measure compression
    const hit = this.rayWithNormal(origin, dir, travel + 0.002);
    if (!hit) {
      // Fallback small sphere check right at plunger face
      const R = this.physics.R;
      const p = origin.clone().addScaledVector(dir, 0.002);
      const ov = this.physics.world.intersectionWithShape(
        { x: p.x, y: p.y, z: p.z },
        { x: 0, y: 0, z: 0, w: 1 },
        new R.Ball(0.0035),
        R.QueryFilterFlags.EXCLUDE_SENSORS,
        undefined,
        undefined,
        this.robot().body,
        this.notArm(),
      );
      if (!ov) return 0;
      const body = ov.parent();
      if (body && body.isDynamic() && body.mass() < 0.08) {
        // Light object offers inertial/friction resistance ~ mu * m * g
        return Math.round(Math.min(1.2, body.mass() * 9.81 * 0.5) * 10) / 10;
      }
      return 3.2;
    }

    const compressionM = Math.max(0, travel + 0.002 - hit.toi);
    let fN = compressionM * SENSOR_PHYSICS.forceSpringNPerM;
    // Cap reaction force by what a light dynamic object can actually push back against the plunger!
    if (hit.body && hit.body.isDynamic()) {
      const maxPushbackN = Math.max(0.1, hit.body.mass() * 9.81 * 0.6 + 0.25);
      if (hit.body.mass() < 0.15) fN = Math.min(fN, maxPushbackN);
    }
    fN = Math.max(0, Math.min(SENSOR_PHYSICS.forceMaxN, fN));
    return Math.round(fN * 10) / 10;
  }

  /** True while the force sensor button is pressed (F >= 1.5 N in realistic mode, or any touch in ideal). */
  pressed(index: number | SensorMount = 0): boolean {
    if (this.realistic) return this.force(index) >= SENSOR_PHYSICS.forceTriggerN;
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
  place(m: SensorMount) {
    const body = this.robot().body;
    const t = body.translation();
    const r = body.rotation();
    const q = new THREE.Quaternion(r.x, r.y, r.z, r.w);
    const origin = new THREE.Vector3(...m.pos).applyQuaternion(q).add(new THREE.Vector3(t.x, t.y, t.z));
    const dir = new THREE.Vector3(...m.dir).applyQuaternion(q).normalize();
    return { origin, dir };
  }

  private notArm() {
    const arms = this.robot().arms.map((a) => a.body.handle);
    if (!arms.length) return undefined;
    return (col: { parent(): { handle: number } | null }) => !arms.includes(col.parent()?.handle ?? -1);
  }

  private rayWithNormal(origin: THREE.Vector3, dir: THREE.Vector3, max: number) {
    const R = this.physics.R;
    const hit = this.physics.world.castRayAndGetNormal(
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
    return {
      toi: hit.timeOfImpact,
      ground,
      normal: new THREE.Vector3(hit.normal.x, hit.normal.y, hit.normal.z).normalize(),
      color: this.physics.colliderColor.get(hit.collider.handle),
      body: hit.collider.parent(),
    };
  }
}

/** Generate a 9-ray cone (center + 4 inner ring + 4 outer ring) around `dir`. */
function buildConeDirections(dir: THREE.Vector3, halfAngleRad: number): THREE.Vector3[] {
  const up = Math.abs(dir.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const u = new THREE.Vector3().crossVectors(dir, up).normalize();
  const v = new THREE.Vector3().crossVectors(dir, u).normalize();
  const out: THREE.Vector3[] = [dir.clone()];
  for (const [ringFrac, count, offset] of [
    [0.5, 4, 0],
    [1.0, 4, Math.PI / 4],
  ] as const) {
    const a = halfAngleRad * ringFrac;
    const s = Math.sin(a);
    const c = Math.cos(a);
    for (let i = 0; i < count; i++) {
      const phi = offset + (i / count) * 2 * Math.PI;
      out.push(
        dir
          .clone()
          .multiplyScalar(c)
          .addScaledVector(u, s * Math.cos(phi))
          .addScaledVector(v, s * Math.sin(phi))
          .normalize(),
      );
    }
  }
  return out;
}

export class SensorMissing extends Error {
  constructor(
    readonly kind: SensorKind,
    readonly index: number,
  ) {
    super(`no ${kind} sensor #${index + 1}`);
  }
}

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
