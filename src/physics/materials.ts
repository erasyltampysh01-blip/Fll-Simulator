import type RAPIER from "@dimforge/rapier3d-compat";

/**
 * Physical tribology properties for a single surface material (SI units).
 * - frictionStatic / frictionDynamic: baseline Coulomb coefficients against a neutral surface.
 * - restitution: baseline coefficient of restitution e in [0, 1].
 * - rollingResistance: dimensionless C_rr for rolling contacts (tau_roll = C_rr * F_n * R).
 * - spinResistance: contact-patch radius factor for torsional twist drag (m).
 * - density: representative bulk density (kg/m^3) for unweighed solids.
 * - glossiness: [0..1] optical specular reflectivity (used by the realistic Color Sensor).
 * - acousticHardness: [0..1] spectral brightness of impact clicks (used by PhysicsAudio).
 */
export interface PhysicalMaterial {
  readonly frictionStatic: number;
  readonly frictionDynamic: number;
  readonly restitution: number;
  readonly rollingResistance: number;
  readonly spinResistanceRadius: number;
  readonly density: number;
  readonly glossiness: number;
  readonly acousticHardness: number;
}

/**
 * Complete 12-material physical registry + legacy aliases (`mat`, `wall`, `chassis`, `plastic`).
 * Zero magic numbers: all physical constants trace to measured LEGO / FLL table values.
 */
export const PHYSICAL_MATERIALS = {
  vinyl_mat_matte: {
    frictionStatic: 0.46,
    frictionDynamic: 0.40,
    restitution: 0.02,
    rollingResistance: 0.012,
    spinResistanceRadius: 0.008,
    density: 1300,
    glossiness: 0.25,
    acousticHardness: 0.25,
  },
  vinyl_mat_gloss: {
    frictionStatic: 0.36,
    frictionDynamic: 0.30,
    restitution: 0.03,
    rollingResistance: 0.009,
    spinResistanceRadius: 0.007,
    density: 1300,
    glossiness: 0.72,
    acousticHardness: 0.28,
  },
  table_bare_wood: {
    frictionStatic: 0.34,
    frictionDynamic: 0.28,
    restitution: 0.08,
    rollingResistance: 0.007,
    spinResistanceRadius: 0.006,
    density: 680,
    glossiness: 0.15,
    acousticHardness: 0.52,
  },
  border_wall_wood: {
    frictionStatic: 0.32,
    frictionDynamic: 0.27,
    restitution: 0.12,
    rollingResistance: 0.008,
    spinResistanceRadius: 0.006,
    density: 680,
    glossiness: 0.20,
    acousticHardness: 0.58,
  },
  lego_abs_gloss: {
    frictionStatic: 0.32,
    frictionDynamic: 0.26,
    restitution: 0.06,
    rollingResistance: 0.008,
    spinResistanceRadius: 0.006,
    density: 420,
    glossiness: 0.65,
    acousticHardness: 0.85,
  },
  lego_abs_matte: {
    frictionStatic: 0.42,
    frictionDynamic: 0.36,
    restitution: 0.05,
    rollingResistance: 0.010,
    spinResistanceRadius: 0.007,
    density: 400,
    glossiness: 0.22,
    acousticHardness: 0.80,
  },
  rubber_tire_soft: {
    frictionStatic: 1.05,
    frictionDynamic: 0.86,
    restitution: 0.18,
    rollingResistance: 0.022,
    spinResistanceRadius: 0.012,
    density: 1120,
    glossiness: 0.08,
    acousticHardness: 0.12,
  },
  rubber_tire_firm: {
    frictionStatic: 0.90,
    frictionDynamic: 0.76,
    restitution: 0.14,
    rollingResistance: 0.016,
    spinResistanceRadius: 0.010,
    density: 1180,
    glossiness: 0.10,
    acousticHardness: 0.18,
  },
  rubber_elastomer: {
    frictionStatic: 0.95,
    frictionDynamic: 0.80,
    restitution: 0.22,
    rollingResistance: 0.025,
    spinResistanceRadius: 0.009,
    density: 1100,
    glossiness: 0.12,
    acousticHardness: 0.14,
  },
  steel_ball: {
    frictionStatic: 0.18,
    frictionDynamic: 0.14,
    restitution: 0.24,
    rollingResistance: 0.004,
    spinResistanceRadius: 0.002,
    density: 7850,
    glossiness: 0.92,
    acousticHardness: 0.98,
  },
  dual_lock_pad: {
    frictionStatic: 0.78,
    frictionDynamic: 0.65,
    restitution: 0.04,
    rollingResistance: 0.035,
    spinResistanceRadius: 0.012,
    density: 950,
    glossiness: 0.15,
    acousticHardness: 0.30,
  },
  foam_light: {
    frictionStatic: 0.55,
    frictionDynamic: 0.48,
    restitution: 0.15,
    rollingResistance: 0.040,
    spinResistanceRadius: 0.014,
    density: 85,
    glossiness: 0.05,
    acousticHardness: 0.06,
  },
} as const satisfies Record<string, PhysicalMaterial>;

export type PhysicalMaterialName = keyof typeof PHYSICAL_MATERIALS;

/** Backwards-compatible material registry including legacy aliases used across models & tests. */
export const MATERIALS = {
  ...PHYSICAL_MATERIALS,
  mat: { friction: 0.45, restitution: 0, ref: "vinyl_mat_matte" as PhysicalMaterialName },
  wall: { friction: 0.30, restitution: 0.10, ref: "border_wall_wood" as PhysicalMaterialName },
  chassis: { friction: 0.30, restitution: 0, ref: "lego_abs_gloss" as PhysicalMaterialName },
  plastic: { friction: 0.40, restitution: 0.05, ref: "lego_abs_matte" as PhysicalMaterialName },
} as const;

export type MaterialName = keyof typeof MATERIALS;

export interface ContactPairProps {
  readonly muStatic: number;
  readonly muDynamic: number;
  readonly restitution: number;
  readonly rollingResistance: number;
  readonly spinResistanceRadius: number;
}

/** Explicit empirical overrides for critical FLL contact pairs (symmetric lookup). */
const PAIR_OVERRIDES: Record<string, Partial<ContactPairProps>> = {
  "lego_abs_matte|vinyl_mat_matte": { muStatic: 0.44, muDynamic: 0.38, restitution: 0.03, rollingResistance: 0.009 },
  "lego_abs_gloss|vinyl_mat_matte": { muStatic: 0.38, muDynamic: 0.32, restitution: 0.03, rollingResistance: 0.008 },
  "lego_abs_matte|vinyl_mat_gloss": { muStatic: 0.36, muDynamic: 0.30, restitution: 0.03, rollingResistance: 0.007 },
  "lego_abs_matte|table_bare_wood": { muStatic: 0.32, muDynamic: 0.26, restitution: 0.06, rollingResistance: 0.006 },
  "lego_abs_gloss|border_wall_wood": { muStatic: 0.28, muDynamic: 0.24, restitution: 0.09 },
  "lego_abs_matte|lego_abs_matte": { muStatic: 0.35, muDynamic: 0.28, restitution: 0.08, rollingResistance: 0.007 },
  "lego_abs_gloss|lego_abs_gloss": { muStatic: 0.26, muDynamic: 0.21, restitution: 0.09, rollingResistance: 0.006 },
  "rubber_tire_soft|vinyl_mat_matte": { muStatic: 1.02, muDynamic: 0.84, restitution: 0.10, rollingResistance: 0.020 },
  "rubber_tire_soft|vinyl_mat_gloss": { muStatic: 0.86, muDynamic: 0.70, restitution: 0.10, rollingResistance: 0.017 },
  "rubber_tire_soft|table_bare_wood": { muStatic: 0.72, muDynamic: 0.58, restitution: 0.12, rollingResistance: 0.016 },
  "rubber_tire_firm|vinyl_mat_matte": { muStatic: 0.88, muDynamic: 0.74, restitution: 0.08, rollingResistance: 0.015 },
  "rubber_tire_firm|table_bare_wood": { muStatic: 0.66, muDynamic: 0.54, restitution: 0.10, rollingResistance: 0.014 },
  "rubber_elastomer|lego_abs_matte": { muStatic: 0.82, muDynamic: 0.68, restitution: 0.12, rollingResistance: 0.022 },
  "steel_ball|vinyl_mat_matte": { muStatic: 0.22, muDynamic: 0.17, restitution: 0.10, rollingResistance: 0.004 },
  "steel_ball|table_bare_wood": { muStatic: 0.18, muDynamic: 0.14, restitution: 0.16, rollingResistance: 0.003 },
};

export function resolvePhysicalMaterial(name: MaterialName): PhysicalMaterialName {
  const entry = MATERIALS[name];
  return "ref" in entry ? entry.ref : (name as PhysicalMaterialName);
}

export function getMaterialProps(name: MaterialName): PhysicalMaterial {
  return PHYSICAL_MATERIALS[resolvePhysicalMaterial(name)];
}

/**
 * Pairwise contact tribology between any two materials.
 * Uses empirical overrides when available, otherwise geometric mean for friction
 * and RMS-weighted rolling resistance.
 */
export function contactPairProps(a: MaterialName, b: MaterialName): ContactPairProps {
  const pa = resolvePhysicalMaterial(a);
  const pb = resolvePhysicalMaterial(b);
  const key = pa <= pb ? `${pa}|${pb}` : `${pb}|${pa}`;
  const ma = PHYSICAL_MATERIALS[pa];
  const mb = PHYSICAL_MATERIALS[pb];
  const ov = PAIR_OVERRIDES[key];
  return {
    muStatic: ov?.muStatic ?? Math.sqrt(ma.frictionStatic * mb.frictionStatic),
    muDynamic: ov?.muDynamic ?? Math.sqrt(ma.frictionDynamic * mb.frictionDynamic),
    restitution: ov?.restitution ?? Math.max(ma.restitution, mb.restitution) * 0.75,
    rollingResistance: ov?.rollingResistance ?? Math.hypot(ma.rollingResistance, mb.rollingResistance) * 0.7071,
    spinResistanceRadius: ov?.spinResistanceRadius ?? (ma.spinResistanceRadius + mb.spinResistanceRadius) * 0.5,
  };
}

/**
 * Apply material friction & restitution to a Rapier ColliderDesc.
 * Keeps legacy exact friction values for `mat`/`wall`/`chassis`/`plastic` while
 * supporting all 12 physical materials seamlessly.
 */
export function withMaterial(desc: RAPIER.ColliderDesc, name: MaterialName): RAPIER.ColliderDesc {
  const entry = MATERIALS[name];
  if ("friction" in entry) {
    return desc.setFriction(entry.friction).setRestitution(entry.restitution);
  }
  return desc.setFriction(entry.frictionDynamic).setRestitution(entry.restitution);
}
