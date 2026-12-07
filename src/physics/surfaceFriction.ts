import type RAPIER from "@dimforge/rapier3d-compat";
import { contactPairProps, type MaterialName } from "./materials";

/** Physical constants for surface resistance & light-part air drag (SI units). */
export const SURFACE_FRICTION_CONSTANTS = {
  /** Air density at 20°C sea level, kg/m^3. */
  airDensity: 1.204,
  /** Approximate drag coefficient for small LEGO geometries. */
  dragCoeff: 1.05,
  /** Bodies heavier than this (kg) have negligible aero drag at FLL speeds. */
  aeroMassCutoffKg: 0.04,
  /** Angular speed smoothing threshold for spin friction tanh(w / w0), rad/s. */
  spinSmoothRadPerSec: 0.25,
  /** Minimum speed below which rolling torque zeroes out cleanly, rad/s. */
  minRollRadPerSec: 1e-4,
  /** Maximum fraction of angular momentum removed in a single step (guarantees passivity). */
  maxStepDampingFraction: 0.85,
} as const;

export interface BodySurfaceMeta {
  material: MaterialName;
  /** Characteristic rolling radius (m) for cylindrical/spherical parts; 0 for flat boxes. */
  rollingRadius: number;
  /** Approximate cross-sectional area (m^2) for light-part aerodynamic drag. */
  aeroArea: number;
  /** Whether this body is controlled externally by custom wheel contacts (skip extra floor spin). */
  skipSurfaceSpin?: boolean;
}

/**
 * Applies physically honest:
 * 1. Rolling resistance torque: tau_roll = -C_rr * F_n * R * (omega_t / |omega_t|)
 * 2. Torsional (spin) contact-patch friction: tau_spin = -(2/3) * mu_s * F_n * a * tanh(omega_n / w0)
 * 3. Quadratic aerodynamic drag for very light pieces (flags, leaves, foam).
 *
 * Strictly passive: impulses are clamped so they can never reverse angular or linear velocity.
 */
export function applySurfaceResistances(
  world: RAPIER.World,
  bodyMeta: Map<number, BodySurfaceMeta>,
  contactNormalLoad: Map<number, { fn: number; otherMat: MaterialName }>,
  dt: number,
) {
  const C = SURFACE_FRICTION_CONSTANTS;

  for (const [bodyHandle, meta] of bodyMeta) {
    const body = world.getRigidBody(bodyHandle);
    if (!body || !body.isDynamic() || body.isSleeping()) continue;

    const mass = body.mass();
    if (mass <= 0) continue;

    // 1. Light-part aerodynamic drag (F = -0.5 * rho * Cd * A * |v| * v)
    if (mass < C.aeroMassCutoffKg && meta.aeroArea > 0) {
      const v = body.linvel();
      const speed = Math.hypot(v.x, v.y, v.z);
      if (speed > 0.02) {
        const dragForce = 0.5 * C.airDensity * C.dragCoeff * meta.aeroArea * speed;
        const maxDrag = (mass * C.maxStepDampingFraction) / dt;
        const k = Math.min(dragForce, maxDrag) * dt;
        body.applyImpulse({ x: -v.x * k, y: -v.y * k, z: -v.z * k }, false);
      }
    }

    // 2. Contact-derived rolling & spin friction
    const contact = contactNormalLoad.get(bodyHandle);
    if (!contact || contact.fn <= 1e-4) continue;

    const pair = contactPairProps(meta.material, contact.otherMat);
    const w = body.angvel();
    const I = body.principalInertia();
    const Iavg = Math.max(1e-7, (I.x + I.y + I.z) / 3);

    let tx = 0;
    let ty = 0;
    let tz = 0;

    // Rolling resistance acts on horizontal angular velocity (wx, wz) for curved bodies
    if (meta.rollingRadius > 0) {
      const wHoriz = Math.hypot(w.x, w.z);
      if (wHoriz > C.minRollRadPerSec) {
        const tauRoll = pair.rollingResistance * contact.fn * meta.rollingRadius;
        const maxTau = (Iavg * wHoriz * C.maxStepDampingFraction) / dt;
        const mag = Math.min(tauRoll, maxTau);
        tx -= (w.x / wHoriz) * mag;
        tz -= (w.z / wHoriz) * mag;
      }
    }

    // Torsional spin friction resists twisting in place around vertical normal (wy)
    if (!meta.skipSurfaceSpin && Math.abs(w.y) > C.minRollRadPerSec) {
      const a = pair.spinResistanceRadius;
      const tauSpin = (2 / 3) * pair.muStatic * contact.fn * a * Math.tanh(w.y / C.spinSmoothRadPerSec);
      const maxTauY = (Math.max(1e-7, I.y) * Math.abs(w.y) * C.maxStepDampingFraction) / dt;
      ty -= Math.sign(w.y) * Math.min(Math.abs(tauSpin), maxTauY);
    }

    if (tx !== 0 || ty !== 0 || tz !== 0) {
      body.applyTorqueImpulse({ x: tx * dt, y: ty * dt, z: tz * dt }, false);
    }
  }
}

/** Suppress unused warning while keeping signature ready for per-collider overrides. */
export type ColliderMaterialMap = Map<number, MaterialName>;
export { contactPairProps };
