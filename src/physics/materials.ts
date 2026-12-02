import type RAPIER from "@dimforge/rapier3d-compat";

/**
 * Surface materials in one place. Rapier combines two touching colliders by
 * averaging (default rule), so a value here is "how grippy this surface is".
 *
 * Rough real-world references: LEGO ABS on a vinyl mat μ ≈ 0.35–0.45,
 * plastic on painted wood ≈ 0.3, rubber tire on the mat ≈ 0.9 (used in Robot.ts
 * as tireGrip, not here, because wheels are not colliders).
 */
export const MATERIALS = {
  mat: { friction: 0.45, restitution: 0 },
  wall: { friction: 0.3, restitution: 0.1 },
  /** Robot chassis and attachments (LEGO). */
  chassis: { friction: 0.3, restitution: 0 },
  /** Mission models and loose game pieces (LEGO). */
  plastic: { friction: 0.4, restitution: 0.05 },
} as const;

export type MaterialName = keyof typeof MATERIALS;

export function withMaterial(desc: RAPIER.ColliderDesc, name: MaterialName): RAPIER.ColliderDesc {
  const m = MATERIALS[name];
  return desc.setFriction(m.friction).setRestitution(m.restitution);
}
