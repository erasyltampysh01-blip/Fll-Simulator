import type RAPIER from "@dimforge/rapier3d-compat";
import { contactPairProps, type MaterialName } from "./materials";
import type { FieldSurface } from "./FieldSurface";

/**
 * Physical constants for Limit-Surface Coulomb–Stribeck pushing & surface resistance (SI units).
 * Based on the Goyal–Ruina–Papadopoulos (1991) planar sliding limit surface for rigid bodies:
 *   (F_t / F_max)^2 + (tau_y / tau_max)^2 = 1
 * coupled with Stribeck static-to-kinetic breakaway and real per-object footprint radii.
 */
export const SURFACE_FRICTION_CONSTANTS = {
  /** Air density at 20°C sea level, kg/m^3. */
  airDensity: 1.204,
  /** Approximate drag coefficient for small LEGO geometries. */
  dragCoeff: 1.05,
  /** Bodies heavier than this (kg) have negligible aero drag at FLL speeds. */
  aeroMassCutoffKg: 0.04,
  /** Characteristic Stribeck breakaway velocity (m/s) where static friction transitions to kinetic. */
  stribeckSpeedMps: 0.045,
  /** Velocity regularization epsilon (m/s) for smooth C^1 limit-surface normal near rest. */
  limitSurfaceEpsMps: 0.008,
  /** Minimum horizontal speed below which micro-creep cleanly sticks to zero (m/s). */
  stickVelocityMps: 0.0025,
  /** Minimum angular speed below which micro-spin cleanly sticks to zero (rad/s). */
  minRollRadPerSec: 1e-4,
  /** Geometric factor converting bounding half-diagonal to effective planar friction radius. */
  footprintRadiusFactor: 0.62,
  /** Baseline Rapier average friction already solved by the contact solver (mat≈0.45, abs≈0.36..0.40). */
  rapierBaselineMu: 0.40,
  /** Maximum fraction of momentum removed in a single step (guarantees strict numerical passivity). */
  maxStepDampingFraction: 0.85,
} as const;

export interface BodySurfaceMeta {
  material: MaterialName;
  /** Characteristic rolling radius (m) for cylindrical/spherical parts; 0 for flat-bottom solids. */
  rollingRadius: number;
  /** Equivalent planar support footprint radius (m) for coupled slide+spin limit-surface friction. */
  footprintRadius?: number;
  /** Approximate cross-sectional area (m^2) for light-part aerodynamic drag. */
  aeroArea: number;
  /** Whether this body is controlled externally by custom wheel contacts (skip extra floor drag). */
  skipSurfaceSpin?: boolean;
}

export interface GroundSupportLoad {
  /** True vertical normal support force against the table/mat floor (N). */
  fn: number;
  /** Surface material reported by the contact (overridden by FieldSurface when resting on table). */
  otherMat: MaterialName;
  /** True when the contact is directly with the FLL table/mat collider. */
  onTable: boolean;
}

/**
 * Applies physically honest pushing & contact resistance:
 * 1. Exact Limit-Surface coupled planar friction (Goyal–Ruina–Papadopoulos):
 *    - Stribeck static breakaway (mu_s -> mu_k) on the local FieldSurface (matte vinyl / gloss / bare wood).
 *    - Coupled slide + yaw spin resistance scaled by each object's true support `footprintRadius`
 *      so eccentric edge pushes realistically pivot around the distant center of friction!
 * 2. Rolling resistance torque for cylindrical/spherical pieces: tau_roll = -C_rr * F_n * R.
 * 3. Quadratic aerodynamic drag for ultra-light pieces (< 40 g).
 *
 * Strictly passive: every impulse is clamped so it can never inject energy or reverse velocity.
 */
export function applySurfaceResistances(
  world: RAPIER.World,
  bodyMeta: Map<number, BodySurfaceMeta>,
  groundNormalLoads: Map<number, GroundSupportLoad>,
  dt: number,
  surface?: FieldSurface,
) {
  const C = SURFACE_FRICTION_CONSTANTS;

  for (const [bodyHandle, meta] of bodyMeta) {
    const body = world.getRigidBody(bodyHandle);
    if (!body || !body.isDynamic() || body.isSleeping()) continue;

    const mass = body.mass();
    if (mass <= 0) continue;

    const v = body.linvel();

    // 1. Light-part aerodynamic drag (F = -0.5 * rho * Cd * A * |v| * v)
    if (mass < C.aeroMassCutoffKg && meta.aeroArea > 0) {
      const speed = Math.hypot(v.x, v.y, v.z);
      if (speed > 0.02) {
        const dragForce = 0.5 * C.airDensity * C.dragCoeff * meta.aeroArea * speed;
        const maxDrag = (mass * C.maxStepDampingFraction) / dt;
        const k = Math.min(dragForce, maxDrag) * dt;
        body.applyImpulse({ x: -v.x * k, y: -v.y * k, z: -v.z * k }, false);
      }
    }

    // 2. Contact-derived ground support (strictly vertical floor load, never polluted by robot side hits)
    const support = groundNormalLoads.get(bodyHandle);
    if (!support || support.fn <= 1e-4) continue;

    // Resolve local table surface material (matte vinyl mat vs gloss print vs bare wood border)
    let groundMat: MaterialName = support.otherMat;
    if (support.onTable && surface) {
      const pos = body.translation();
      groundMat = surface.sample(pos.x, pos.z).material;
    }

    const pair = contactPairProps(meta.material, groundMat);
    const w = body.angvel();
    const I = body.principalInertia();
    const Iavg = Math.max(1e-7, (I.x + I.y + I.z) / 3);
    const Iy = Math.max(1e-7, I.y);

    // 2a. Rolling resistance acts on horizontal angular velocity (wx, wz) for curved bodies (rollers/balls)
    if (meta.rollingRadius > 0) {
      const wHoriz = Math.hypot(w.x, w.z);
      if (wHoriz > C.minRollRadPerSec) {
        const tauRoll = pair.rollingResistance * support.fn * meta.rollingRadius;
        const maxTau = (Iavg * wHoriz * C.maxStepDampingFraction) / dt;
        const mag = Math.min(tauRoll, maxTau);
        body.applyTorqueImpulse(
          { x: -(w.x / wHoriz) * mag * dt, y: 0, z: -(w.z / wHoriz) * mag * dt },
          false,
        );
      }
      // Small torsional pivot drag for a roller spinning around vertical axis
      if (!meta.skipSurfaceSpin && Math.abs(w.y) > C.minRollRadPerSec) {
        const rFoot = meta.footprintRadius ?? pair.spinResistanceRadius;
        const tauSpin = (2 / 3) * pair.muStatic * support.fn * rFoot * Math.tanh(w.y / 0.25);
        const maxTauY = (Iy * Math.abs(w.y) * C.maxStepDampingFraction) / dt;
        const magY = Math.min(Math.abs(tauSpin), maxTauY);
        body.applyTorqueImpulse({ x: 0, y: -Math.sign(w.y) * magY * dt, z: 0 }, false);
      }
      continue;
    }

    // 2b. Flat-bottom solids: Goyal–Ruina–Papadopoulos Limit Surface + Stribeck breakaway
    if (meta.skipSurfaceSpin) continue;

    const vHoriz = Math.hypot(v.x, v.z);
    const rFoot = Math.max(pair.spinResistanceRadius, meta.footprintRadius ?? pair.spinResistanceRadius);
    const rEff = (2 / 3) * rFoot;
    const wSpinSpeed = rEff * Math.abs(w.y);
    const combinedSpeed = Math.hypot(vHoriz, wSpinSpeed);

    // Stribeck transition: high static grip at breakaway (v -> 0), smooth drop to kinetic mu_k when sliding
    const stribeckBlend = Math.exp(-((combinedSpeed / C.stribeckSpeedMps) ** 2));
    const muEff = pair.muDynamic + (pair.muStatic - pair.muDynamic) * stribeckBlend;

    // Limit-surface denominator couples linear sliding and vertical-axis spinning naturally
    const denom = Math.hypot(vHoriz, wSpinSpeed, C.limitSurfaceEpsMps);

    // Additional Stribeck/surface differential linear & spin friction above Rapier's constant
    // multi-point manifold baseline mu (avoids double-counting 4-corner box spin torque!).
    // On vinyl mat (mu_s=0.50), this produces authentic static breakaway & crisp non-icy stopping
    // while keeping natural eccentric edge-push pivoting around the distant center of friction!
    const extraMu = Math.max(0, muEff - C.rapierBaselineMu);
    if (extraMu > 1e-4 && vHoriz > C.stickVelocityMps) {
      const fSlide = extraMu * support.fn * (vHoriz / denom);
      const maxImp = mass * vHoriz * C.maxStepDampingFraction;
      const imp = Math.min(fSlide * dt, maxImp);
      body.applyImpulse({ x: -(v.x / vHoriz) * imp, y: 0, z: -(v.z / vHoriz) * imp }, false);
    }

    // Coupled torsional spin differential (only the Stribeck excess + tiny single-point patch term
    // so multi-point flat boxes never get double-counted rotational lock during eccentric pushes)
    if (Math.abs(w.y) > C.minRollRadPerSec) {
      const spinMu = extraMu + 0.12 * pair.muDynamic * (pair.spinResistanceRadius / rFoot);
      const tauMax = (2 / 3) * spinMu * support.fn * rFoot;
      const tauSpin = tauMax * (wSpinSpeed / denom);
      const maxTauImp = Iy * Math.abs(w.y) * C.maxStepDampingFraction;
      const tauImp = Math.min(tauSpin * dt, maxTauImp);
      body.applyTorqueImpulse({ x: 0, y: -Math.sign(w.y) * tauImp, z: 0 }, false);
    }
  }
}

/** Suppress unused warning while keeping signature ready for per-collider overrides. */
export type ColliderMaterialMap = Map<number, MaterialName>;
export { contactPairProps };
