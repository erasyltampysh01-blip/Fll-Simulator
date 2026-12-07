import type { TireSpec } from "../physics/partPhysics";

/** Constants for the Pacejka / Brush tire contact solver (SI units). */
export const TIRE_MODEL_CONSTANTS = {
  /** Minimum denominator velocity to avoid slip ratio singularity at standstill, m/s. */
  slipDenominatorFloor: 0.035,
  /** Yaw rate smoothing threshold for turning scrub torque tanh(wy / ws), rad/s. */
  scrubSmoothRadPerSec: 0.25,
  /** Optimum slip ratio where rubber reaches peak traction before breaking away. */
  optimalSlipRatio: 0.14,
} as const;

export interface TireForcesInput {
  /** Tire SKU specification (durometer, Pacejka shape, rolling resistance). */
  spec: TireSpec;
  /** Tire tread width, m (drives turning scrub torque). */
  tireWidthM: number;
  /** Normal vertical load on this tire contact, N. */
  normalLoadN: number;
  /** Combined surface friction multiplier (matGrip * local surface gripMultiplier). */
  surfaceGripScale: number;
  /** Tire rim tangential speed along heading (omega * R), m/s. */
  rimSpeedMps: number;
  /** Ground contact velocity along tire heading, m/s. */
  vLongMps: number;
  /** Ground contact velocity perpendicular to tire heading (lateral slide), m/s. */
  vLatMps: number;
  /** Effective mass of the robot at this contact point along heading, kg. */
  effMassLongKg: number;
  /** Effective mass of the robot at this contact point laterally, kg. */
  effMassLatKg: number;
  /** Number of wheels sharing longitudinal/lateral correction (2 for 2WD, 4 for 4WD). */
  wheelShareCount: number;
  /** Maximum force the motor shaft can deliver at the rim (tau_max / R), N. */
  maxMotorForceN: number;
  /** Whether this is a freely rolling passive idler wheel (no motor drive). */
  isIdler: boolean;
  /** Robot vertical yaw rate (rad/s) for contact-patch scrub torque. */
  yawRateRadPerSec: number;
  /** Physics timestep, s. */
  dt: number;
}

export interface TireForcesResult {
  /** Longitudinal impulse to apply to the robot body along tire forward axis, N·s. */
  jLong: number;
  /** Lateral impulse to apply to the robot body perpendicular to heading, N·s. */
  jLat: number;
  /** Turning scrub torque impulse around surface normal (resists pivoting wide tires), N·m·s. */
  jScrubTorque: number;
  /** Slip velocity (rimSpeed - vLong), m/s. */
  slipMps: number;
  /** Normalized kinematic slip ratio kappa in [-1, 1]. */
  slipRatio: number;
  /** Effective traction coefficient currently active (captures peak -> slide drop!). */
  effectiveMu: number;
  /** True if tire is beyond peak grip (breaking traction / spinning out). */
  spinningOut: boolean;
}

/**
 * Evaluates a normalized Pacejka Magic Formula curve with realistic peak-then-drop breakaway.
 * Peak equals 1.0 at optimal slip; deep slip drops smoothly toward `slideFraction` (~0.80).
 */
export function pacejkaNormalized(slip: number, B: number, C: number, E: number, slideFraction: number): number {
  const s = Math.abs(slip);
  if (s < 1e-6) return 0;
  const bx = B * s;
  const raw = Math.sin(C * Math.atan(bx - E * (bx - Math.atan(bx))));
  // Blend smoothly into kinetic slide plateau at extreme slip ratios (|s| > 0.4)
  const slideBlend = Math.min(1, Math.max(0, (s - 0.35) / 0.45));
  const value = raw * (1 - slideBlend) + slideFraction * slideBlend;
  return Math.max(0, Math.min(1.0, value));
}

/**
 * Solves nonlinear longitudinal + lateral tire contact impulses with:
 * 1. Pacejka traction curve (static peak -> kinetic drop during wheelspin!)
 * 2. Combined friction ellipse (longitudinal + lateral forces share total rubber grip)
 * 3. Rolling resistance on passive idler wheels
 * 4. Contact-patch turning scrub torque (wide tires resist pivot turns more than narrow tires)
 */
export function solveTireContact(inp: TireForcesInput): TireForcesResult {
  const {
    spec,
    tireWidthM,
    normalLoadN,
    surfaceGripScale,
    rimSpeedMps,
    vLongMps,
    vLatMps,
    effMassLongKg,
    effMassLatKg,
    wheelShareCount,
    maxMotorForceN,
    isIdler,
    yawRateRadPerSec,
    dt,
  } = inp;

  if (normalLoadN <= 1e-5) {
    return { jLong: 0, jLat: 0, jScrubTorque: 0, slipMps: 0, slipRatio: 0, effectiveMu: 0, spinningOut: false };
  }

  const share = 1 / Math.max(1, wheelShareCount);
  const peakMu = spec.peakGrip * surfaceGripScale;

  // Compute longitudinal slip velocity & normalized slip ratio kappa
  const slipMps = isIdler ? 0 : rimSpeedMps - vLongMps;
  const denom = Math.max(Math.abs(rimSpeedMps), Math.abs(vLongMps), TIRE_MODEL_CONSTANTS.slipDenominatorFloor);
  const slipRatio = isIdler ? 0 : Math.max(-1, Math.min(1, slipMps / denom));

  // Lateral slip angle alpha
  const slipAngle = Math.atan2(vLatMps, Math.abs(vLongMps) + TIRE_MODEL_CONSTANTS.slipDenominatorFloor);

  // Longitudinal traction limit from Pacejka curve:
  // When slip exceeds optimalSlipRatio (~14%), rubber breaks away from peak static grip down to kinetic grip!
  const absKappa = Math.abs(slipRatio);
  const spinningOut = !isIdler && absKappa > TIRE_MODEL_CONSTANTS.optimalSlipRatio * 1.4 && Math.abs(slipMps) > 0.04;
  let effectiveMuLong = peakMu;
  if (absKappa > TIRE_MODEL_CONSTANTS.optimalSlipRatio) {
    const pFactor = pacejkaNormalized(absKappa, spec.pacejkaB, spec.pacejkaC, spec.pacejkaE, spec.slideGripFraction);
    effectiveMuLong = peakMu * Math.max(spec.slideGripFraction, pFactor);
  }
  const effectiveMuLat = peakMu * spec.corneringStiffnessScale * (spinningOut ? spec.slideGripFraction : 1.0);

  // Desired corrective impulses (strictly passive: never overshoot target velocity in one step)
  let jLong: number;
  if (isIdler) {
    // Passive idler wheel rolls freely along heading, only adding realistic rolling resistance
    const dragJ = spec.rollingResistance * normalLoadN * dt;
    const maxStopJ = Math.abs(vLongMps) * effMassLongKg * share;
    jLong = Math.abs(vLongMps) > 1e-5 ? -Math.sign(vLongMps) * Math.min(dragJ, maxStopJ) : 0;
  } else {
    jLong = share * slipMps * effMassLongKg;
    const maxMotorJ = maxMotorForceN * dt;
    if (Math.abs(jLong) > maxMotorJ) jLong = Math.sign(jLong) * maxMotorJ;
  }

  // Lateral impulse resists side-slipping (modulated by slip angle)
  const latGain = Math.min(1, 0.75 + 0.25 * Math.abs(Math.sin(slipAngle)));
  let jLat = -share * vLatMps * effMassLatKg * latGain;

  // Combined longitudinal + lateral friction ellipse: (Fx / Fx_max)^2 + (Fy / Fy_max)^2 <= 1
  const limitLong = Math.max(1e-6, effectiveMuLong * normalLoadN * dt);
  const limitLat = Math.max(1e-6, effectiveMuLat * normalLoadN * dt);
  const ellipseNorm = Math.hypot(jLong / limitLong, jLat / limitLat);
  if (ellipseNorm > 1) {
    jLong /= ellipseNorm;
    jLat /= ellipseNorm;
  }

  // Turning scrub torque from contact patch width w: tau_scrub = -(1/4) * mu * N * w * tanh(wy / ws)
  const jScrubTorque =
    -0.25 * peakMu * normalLoadN * tireWidthM * Math.tanh(yawRateRadPerSec / TIRE_MODEL_CONSTANTS.scrubSmoothRadPerSec) * dt;

  return {
    jLong,
    jLat,
    jScrubTorque,
    slipMps,
    slipRatio,
    effectiveMu: effectiveMuLong,
    spinningOut,
  };
}
