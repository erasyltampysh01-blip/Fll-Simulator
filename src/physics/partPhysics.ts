import type { MaterialName } from "./materials";

/**
 * Physical tire specification per LEGO wheel SKU (all SI units).
 * - peakGrip: Pacejka peak friction coefficient D on clean matte vinyl.
 * - slideGripFraction: ratio of deep-slip kinetic friction to peak static grip (< 1 => realistic breakaway!).
 * - pacejkaB / pacejkaC / pacejkaE: Magic Formula shape factors.
 * - corneringStiffnessScale: lateral vs longitudinal stiffness ratio.
 * - radialStiffness / radialDamping: carcass compliance (N/m, N·s/m).
 * - rollingResistance: C_rr on vinyl mat.
 * - material: physical surface material for side-wall collisions.
 */
export interface TireSpec {
  readonly id: string;
  readonly peakGrip: number;
  readonly slideGripFraction: number;
  readonly pacejkaB: number;
  readonly pacejkaC: number;
  readonly pacejkaE: number;
  readonly corneringStiffnessScale: number;
  readonly radialStiffness: number;
  readonly radialDamping: number;
  readonly rollingResistance: number;
  readonly material: MaterialName;
}

/**
 * Measured LEGO SPIKE Prime / Technic wheel profiles.
 * - 39367p01 (56mm SPIKE Prime teal/black balloon tire): high grip, soft carcass, wide patch.
 * - 49295p01 (88mm SPIKE Prime large narrow tire): slightly firmer rubber, low scrub torque, crisp turns.
 * - 65834p01 (44mm compact wide tire): very stiff sidewall, compact diameter, higher scrub per radius.
 */
export const TIRE_CATALOG: Record<string, TireSpec> = {
  "39367p01": {
    id: "39367p01",
    peakGrip: 0.96,
    slideGripFraction: 0.80,
    pacejkaB: 10.5,
    pacejkaC: 1.55,
    pacejkaE: 0.35,
    corneringStiffnessScale: 1.05,
    radialStiffness: 3400,
    radialDamping: 48,
    rollingResistance: 0.020,
    material: "rubber_tire_soft",
  },
  "49295p01": {
    id: "49295p01",
    peakGrip: 0.90,
    slideGripFraction: 0.82,
    pacejkaB: 12.0,
    pacejkaC: 1.50,
    pacejkaE: 0.28,
    corneringStiffnessScale: 1.15,
    radialStiffness: 4200,
    radialDamping: 55,
    rollingResistance: 0.015,
    material: "rubber_tire_firm",
  },
  "65834p01": {
    id: "65834p01",
    peakGrip: 0.92,
    slideGripFraction: 0.81,
    pacejkaB: 11.5,
    pacejkaC: 1.52,
    pacejkaE: 0.30,
    corneringStiffnessScale: 1.0,
    radialStiffness: 4600,
    radialDamping: 58,
    rollingResistance: 0.018,
    material: "rubber_tire_firm",
  },
};

export const DEFAULT_TIRE_SPEC: TireSpec = {
  id: "default",
  peakGrip: 0.92,
  slideGripFraction: 0.82,
  pacejkaB: 11.0,
  pacejkaC: 1.52,
  pacejkaE: 0.32,
  corneringStiffnessScale: 1.05,
  radialStiffness: 3500,
  radialDamping: 50,
  rollingResistance: 0.018,
  material: "rubber_tire_soft",
};

/**
 * Physical gear metadata per LEGO Technic gear part ID.
 * LEGO standard gear module m = 1 mm -> pitch radius R_pitch = (teeth * 0.001) / 2.
 */
export interface GearSpec {
  readonly teeth: number;
  readonly pitchRadiusM: number;
  readonly efficiency: number;
  /** Inter-tooth angular backlash (degrees). */
  readonly backlashDeg: number;
  /** Maximum torque before teeth flex and skip (N·m). */
  readonly skipTorqueNm: number;
  readonly bevel?: boolean;
}

export const GEAR_CATALOG: Record<string, GearSpec> = {
  "3647": { teeth: 8, pitchRadiusM: 0.004, efficiency: 0.93, backlashDeg: 3.5, skipTorqueNm: 0.35 },
  "32270": { teeth: 12, pitchRadiusM: 0.006, efficiency: 0.95, backlashDeg: 2.8, skipTorqueNm: 0.45, bevel: true },
  "32269": { teeth: 20, pitchRadiusM: 0.010, efficiency: 0.96, backlashDeg: 2.2, skipTorqueNm: 0.65, bevel: true },
  "32498": { teeth: 36, pitchRadiusM: 0.018, efficiency: 0.97, backlashDeg: 1.6, skipTorqueNm: 0.90 },
  // Common additional LDraw Technic gears (supported automatically if present in models/editor)
  "4019": { teeth: 16, pitchRadiusM: 0.008, efficiency: 0.96, backlashDeg: 2.2, skipTorqueNm: 0.55 },
  "3648": { teeth: 24, pitchRadiusM: 0.012, efficiency: 0.97, backlashDeg: 1.8, skipTorqueNm: 0.75 },
  "3649": { teeth: 40, pitchRadiusM: 0.020, efficiency: 0.97, backlashDeg: 1.5, skipTorqueNm: 1.0 },
};

/** Pin friction specifications (Coulomb static & kinetic torque in N·m). */
export interface PinFrictionSpec {
  readonly staticTorqueNm: number;
  readonly kineticTorqueNm: number;
  readonly stribeckSpeedRadPerSec: number;
  readonly viscousDamping: number;
}

export const PIN_FRICTION_SPECS = {
  /** Grey / tan frictionless Technic pin or free axle in round hole. */
  free_grey: { staticTorqueNm: 0.0005, kineticTorqueNm: 0.0003, stribeckSpeedRadPerSec: 0.3, viscousDamping: 0.0001 },
  /** Standard black 2L friction pin (2780). */
  friction_black: { staticTorqueNm: 0.012, kineticTorqueNm: 0.008, stribeckSpeedRadPerSec: 0.5, viscousDamping: 0.0004 },
  /** Blue 3L friction pin (6558) / axle-pin (43093). */
  friction_blue: { staticTorqueNm: 0.018, kineticTorqueNm: 0.012, stribeckSpeedRadPerSec: 0.5, viscousDamping: 0.0006 },
  /** Stiff turntable / tight Technic hinge. */
  stiff_technic: { staticTorqueNm: 0.042, kineticTorqueNm: 0.030, stribeckSpeedRadPerSec: 0.6, viscousDamping: 0.0012 },
} as const satisfies Record<string, PinFrictionSpec>;

export type PinFrictionPreset = keyof typeof PIN_FRICTION_SPECS;

/** Map any LEGO catalog part ID + category to its true physical surface material. */
export function materialForPart(partId: string, cat?: string, role?: string): MaterialName {
  if (TIRE_CATALOG[partId]) return TIRE_CATALOG[partId].material;
  if (role === "caster" || partId === "39370c01") return "steel_ball";
  if (role === "wheel" || cat === "wheels") return "rubber_tire_soft";
  if (cat === "bricks" || cat === "electronics") return "lego_abs_gloss";
  return "lego_abs_matte";
}

/** Look up tire spec by LEGO wheel part ID (or approximate by diameter). */
export function tireSpecForPart(partId?: string, wheelDiameterM?: number): TireSpec {
  if (partId && TIRE_CATALOG[partId]) return TIRE_CATALOG[partId];
  if (wheelDiameterM !== undefined) {
    if (wheelDiameterM > 0.072) return TIRE_CATALOG["49295p01"];
    if (wheelDiameterM < 0.049) return TIRE_CATALOG["65834p01"];
    return TIRE_CATALOG["39367p01"];
  }
  return DEFAULT_TIRE_SPEC;
}
