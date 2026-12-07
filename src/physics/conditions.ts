import type { Pose } from "../robot/DriveSim";
import { SeededRNG } from "./rng";

export type ConditionPreset = "ideal" | "tournament" | "stress" | "custom";
export type GraphicsQuality = "high" | "fast";

/**
 * Physical & competition environment parameters that turn an ideal sandbox into
 * a real FLL tournament table:
 * - batteryPercent: SPIKE Prime Li-ion state of charge (50..100%). Scales no-load
 *   speed, acceleration and stall torque via voltageFactor() and live battery sag.
 * - matGrip: Multiplier on tire friction (1.0 = clean vinyl mat, 0.72 = dusty table).
 * - slipPercent: Per-wheel constant mismatch / drift (%).
 * - wheelNoisePercent: Step-to-step wheel slip jitter (%).
 * - gyroDriftDegPerSec: Constant gyro bias range (±deg/s).
 * - launchJitterMm / launchJitterDeg: Human hand-placement tolerance inside home.
 * - seed: Deterministic RNG seed for reproducible runs & Monte Carlo A/B tests.
 * - matUndulationMm: Micro-waviness amplitude of the vinyl mat (0..1.0 mm).
 * - ambientLight: Arena overhead lighting intensity (0..1) affecting color sensor glare.
 * - dualLockBreakaway: Whether extreme impacts can shear/peel Dual Lock mission bases.
 * - partBreakaway: Whether single-pin weak robot joints can pop off under hard crashes.
 * - realisticSensors: Enable ultrasonic acoustic cone / oblique loss, color blur, 6-DoF IMU noise.
 * - motorBacklashDeg: SPIKE Prime planetary gearbox deadzone (0..8 deg).
 * - enableAudio: Enable procedural physics-driven Web Audio synthesis.
 * - simSpeed: Real-time multiplier (0.5, 1, 2, 4).
 * - quality: "high" (full shadows + HiDPI) or "fast" (optimized for competition laptops).
 */
export interface SimConditions {
  preset: ConditionPreset;
  batteryPercent: number;
  matGrip: number;
  slipPercent: number;
  wheelNoisePercent: number;
  gyroDriftDegPerSec: number;
  launchJitterMm: number;
  launchJitterDeg: number;
  seed: number;
  matUndulationMm: number;
  ambientLight: number;
  dualLockBreakaway: boolean;
  partBreakaway: boolean;
  realisticSensors: boolean;
  motorBacklashDeg: number;
  enableAudio: boolean;
  simSpeed: number;
  quality: GraphicsQuality;
}

const STORAGE_KEY = "fll.conditions.v2";

/** Voltage curve of a 2S SPIKE Prime Li-ion pack: 100% -> 1.00 (8.4V), 50% -> 0.78 (6.55V). */
const MIN_BATTERY = 50;
const MAX_BATTERY = 100;
const MIN_VOLTAGE_SCALE = 0.78;
const MAX_VOLTAGE_SCALE = 1.0;

export const CONDITION_PRESETS: Record<
  Exclude<ConditionPreset, "custom">,
  Omit<SimConditions, "simSpeed" | "quality" | "seed" | "enableAudio">
> = {
  ideal: {
    preset: "ideal",
    batteryPercent: 100,
    matGrip: 1.0,
    slipPercent: 0,
    wheelNoisePercent: 0,
    gyroDriftDegPerSec: 0,
    launchJitterMm: 0,
    launchJitterDeg: 0,
    matUndulationMm: 0,
    ambientLight: 0.25,
    dualLockBreakaway: false,
    partBreakaway: false,
    realisticSensors: false,
    motorBacklashDeg: 0,
  },
  tournament: {
    preset: "tournament",
    batteryPercent: 90,
    matGrip: 0.92,
    slipPercent: 1.2,
    wheelNoisePercent: 1.5,
    gyroDriftDegPerSec: 0.03,
    launchJitterMm: 2.5,
    launchJitterDeg: 1.2,
    matUndulationMm: 0.3,
    ambientLight: 0.55,
    dualLockBreakaway: true,
    partBreakaway: false,
    realisticSensors: true,
    motorBacklashDeg: 3.5,
  },
  stress: {
    preset: "stress",
    batteryPercent: 65,
    matGrip: 0.75,
    slipPercent: 2.5,
    wheelNoisePercent: 2.5,
    gyroDriftDegPerSec: 0.08,
    launchJitterMm: 5.0,
    launchJitterDeg: 2.5,
    matUndulationMm: 0.7,
    ambientLight: 0.85,
    dualLockBreakaway: true,
    partBreakaway: true,
    realisticSensors: true,
    motorBacklashDeg: 5.5,
  },
};

export const DEFAULT_CONDITIONS: SimConditions = {
  ...CONDITION_PRESETS.tournament,
  seed: 2026,
  enableAudio: true,
  simSpeed: 1,
  quality: "high",
};

/**
 * Effective motor voltage factor k_V(B) in [0.78, 1.00].
 * Scales motor max speed, acceleration, and stall torque proportionally.
 */
export function voltageFactor(batteryPercent: number): number {
  const b = Math.max(MIN_BATTERY, Math.min(MAX_BATTERY, batteryPercent));
  const t = (b - MIN_BATTERY) / (MAX_BATTERY - MIN_BATTERY);
  return MIN_VOLTAGE_SCALE + (MAX_VOLTAGE_SCALE - MIN_VOLTAGE_SCALE) * t;
}

/** Open-circuit pack voltage (2S Li-Ion, V) corresponding to state of charge. */
export function openCircuitVoltage(batteryPercent: number): number {
  return 8.4 * voltageFactor(batteryPercent);
}

/** Apply deterministic (or random) uniform hand-placement error to a launch pose (meters / radians). */
export function jitterLaunchPose(
  pose: Pose,
  cond: Pick<SimConditions, "launchJitterMm" | "launchJitterDeg">,
  rng?: SeededRNG,
): Pose {
  const dxy = cond.launchJitterMm / 1000;
  const dth = (cond.launchJitterDeg * Math.PI) / 180;
  if (dxy <= 0 && dth <= 0) return { ...pose };
  const rand = rng ? () => rng.signed() : () => Math.random() * 2 - 1;
  return {
    x: pose.x + rand() * dxy,
    z: pose.z + rand() * dxy,
    theta: pose.theta + rand() * dth,
  };
}

export function loadConditions(): SimConditions {
  try {
    const raw = localStorage.getItem(STORAGE_KEY) ?? localStorage.getItem("fll.conditions.v1");
    if (!raw) return { ...DEFAULT_CONDITIONS };
    const p = JSON.parse(raw) as Partial<SimConditions>;
    return sanitizeConditions(p);
  } catch {
    return { ...DEFAULT_CONDITIONS };
  }
}

export function saveConditions(c: SimConditions) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(c));
  } catch {
    /* storage blocked */
  }
}

export function sanitizeConditions(p: Partial<SimConditions>): SimConditions {
  const clamp = (v: unknown, lo: number, hi: number, fallback: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fallback;
  };
  const preset: ConditionPreset =
    p.preset === "ideal" || p.preset === "tournament" || p.preset === "stress" || p.preset === "custom"
      ? p.preset
      : DEFAULT_CONDITIONS.preset;
  const simSpeed = [0.5, 1, 2, 4].includes(Number(p.simSpeed)) ? Number(p.simSpeed) : 1;
  const quality: GraphicsQuality = p.quality === "fast" ? "fast" : "high";
  const bool = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);
  return {
    preset,
    batteryPercent: clamp(p.batteryPercent, MIN_BATTERY, MAX_BATTERY, DEFAULT_CONDITIONS.batteryPercent),
    matGrip: clamp(p.matGrip, 0.5, 1.15, DEFAULT_CONDITIONS.matGrip),
    slipPercent: clamp(p.slipPercent, 0, 5, DEFAULT_CONDITIONS.slipPercent),
    wheelNoisePercent: clamp(p.wheelNoisePercent, 0, 5, DEFAULT_CONDITIONS.wheelNoisePercent),
    gyroDriftDegPerSec: clamp(p.gyroDriftDegPerSec, 0, 0.25, DEFAULT_CONDITIONS.gyroDriftDegPerSec),
    launchJitterMm: clamp(p.launchJitterMm, 0, 10, DEFAULT_CONDITIONS.launchJitterMm),
    launchJitterDeg: clamp(p.launchJitterDeg, 0, 5, DEFAULT_CONDITIONS.launchJitterDeg),
    seed: Math.floor(clamp(p.seed, 1, 0x7fffffff, DEFAULT_CONDITIONS.seed)),
    matUndulationMm: clamp(p.matUndulationMm, 0, 1.2, DEFAULT_CONDITIONS.matUndulationMm),
    ambientLight: clamp(p.ambientLight, 0, 1, DEFAULT_CONDITIONS.ambientLight),
    dualLockBreakaway: bool(p.dualLockBreakaway, DEFAULT_CONDITIONS.dualLockBreakaway),
    partBreakaway: bool(p.partBreakaway, DEFAULT_CONDITIONS.partBreakaway),
    realisticSensors: bool(p.realisticSensors, DEFAULT_CONDITIONS.realisticSensors),
    motorBacklashDeg: clamp(p.motorBacklashDeg, 0, 8, DEFAULT_CONDITIONS.motorBacklashDeg),
    enableAudio: bool(p.enableAudio, DEFAULT_CONDITIONS.enableAudio),
    simSpeed,
    quality,
  };
}
