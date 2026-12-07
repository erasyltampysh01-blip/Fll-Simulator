import { MAT } from "../field/dimensions";
import { matPixels } from "../field/Field";
import type { PhysicalMaterialName } from "./materials";

/** Physical constants of the FLL table & vinyl competition mat (SI units). */
export const FIELD_SURFACE_CONSTANTS = {
  /** Vinyl mat thickness above the bare table surface, m (0.4 mm). */
  matThicknessM: 0.0004,
  /** Transition ramp width at mat edge, m (2 mm). */
  matEdgeRampM: 0.002,
  /** Friction multiplier on bare plywood table relative to clean vinyl mat. */
  bareWoodGripMultiplier: 0.72,
  /** Slight friction reduction on high-ink dark glossy printed zones vs matte areas. */
  glossInkGripDrop: 0.08,
  /** Dominant spatial wavelengths of vinyl mat waviness (m). */
  waveLength1M: 0.42,
  waveLength2M: 0.19,
  /** Extra curl amplitude near the north/south/east/west mat edges (fraction). */
  edgeCurlGain: 0.45,
} as const;

export interface SurfaceSample {
  /** Whether (x, z) lies on the vinyl competition mat or on bare plywood table. */
  onMat: boolean;
  /** Physical material at (x, z). */
  material: PhysicalMaterialName;
  /** Local grip multiplier relative to nominal clean matte vinyl (1.0). */
  gripMultiplier: number;
  /** Micro-topography elevation offset above nominal y = 0 (m). */
  heightOffsetM: number;
  /** Local surface slope gradient (dh/dx, dh/dz) for normal perturbation. */
  slopeX: number;
  slopeZ: number;
  /** Surface glossiness [0..1] for realistic color sensor glare. */
  glossiness: number;
}

export interface MatRect {
  /** Printed mat physical dimensions (m), centered on X and aligned against south wall. */
  length: number;
  width: number;
}

/**
 * Spatial physical model of the FLL table surface:
 * - Distinguishes printed vinyl mat vs exposed bare wood table margins
 * - Models vinyl thickness lip (0.4 mm)
 * - Models local printed ink glossiness & grip variation
 * - Models gentle deterministic mat micro-undulation & edge curl (0 in ideal mode)
 */
export class FieldSurface {
  private matRect: MatRect = { length: MAT.length, width: MAT.width };
  private undulationM = 0;
  private phaseSeed = 0;

  setMatBounds(length: number, width: number) {
    this.matRect = {
      length: Math.max(0.5, Math.min(MAT.length, length)),
      width: Math.max(0.5, Math.min(MAT.width, width)),
    };
  }

  setUndulation(mm: number, seed = 2026) {
    this.undulationM = Math.max(0, mm) / 1000;
    this.phaseSeed = (seed % 1000) * 0.017;
  }

  sample(x: number, z: number): SurfaceSample {
    const C = FIELD_SURFACE_CONSTANTS;
    const halfL = this.matRect.length / 2;
    const zSouth = MAT.width / 2;
    const zNorth = zSouth - this.matRect.width;

    const dxEdge = halfL - Math.abs(x);
    const dzNorth = z - zNorth;
    const dzSouth = zSouth - z;
    const minEdgeDist = Math.min(dxEdge, dzNorth, dzSouth);
    const onMat = minEdgeDist >= 0;

    if (!onMat) {
      return {
        onMat: false,
        material: "table_bare_wood",
        gripMultiplier: C.bareWoodGripMultiplier,
        heightOffsetM: -C.matThicknessM,
        slopeX: 0,
        slopeZ: 0,
        glossiness: 0.15,
      };
    }

    // Estimate ink saturation/glossiness from mat pixels if loaded
    let glossiness = 0.28;
    let gripMultiplier = 1.0;
    if (matPixels.data) {
      const u = (x + MAT.length / 2) / MAT.length;
      const v = (z + MAT.width / 2) / MAT.width;
      if (u >= 0 && u < 1 && v >= 0 && v < 1) {
        const k = (Math.floor(v * matPixels.h) * matPixels.w + Math.floor(u * matPixels.w)) * 4;
        const r = matPixels.data[k] / 255;
        const g = matPixels.data[k + 1] / 255;
        const b = matPixels.data[k + 2] / 255;
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        // Heavy dark ink coatings on FLL vinyl mats are slightly slicker & glossier than matte light zones
        const inkCoverage = 1 - lum;
        glossiness = 0.22 + inkCoverage * 0.45;
        gripMultiplier = 1.0 - inkCoverage * C.glossInkGripDrop;
      }
    }

    // Mat thickness lip smoothly transitions over matEdgeRampM
    let heightOffsetM = 0;
    let slopeX = 0;
    let slopeZ = 0;
    if (minEdgeDist < C.matEdgeRampM) {
      const t = minEdgeDist / C.matEdgeRampM;
      heightOffsetM -= (1 - t) * C.matThicknessM;
    }

    // Smooth deterministic vinyl undulation + subtle edge curl
    if (this.undulationM > 1e-7) {
      const k1 = (2 * Math.PI) / C.waveLength1M;
      const k2 = (2 * Math.PI) / C.waveLength2M;
      const p1 = this.phaseSeed;
      const p2 = this.phaseSeed * 2.31 + 1.1;
      const edgeFactor = 1 + C.edgeCurlGain * Math.exp(-minEdgeDist / 0.09);
      const a1 = this.undulationM * 0.65 * edgeFactor;
      const a2 = this.undulationM * 0.35 * edgeFactor;

      const s1 = Math.sin(k1 * x + p1) * Math.cos(k1 * z * 0.8 + p2);
      const s2 = Math.sin(k2 * (x * 0.7 + z * 0.7) + p2);
      heightOffsetM += a1 * s1 + a2 * s2;

      slopeX += a1 * k1 * Math.cos(k1 * x + p1) * Math.cos(k1 * z * 0.8 + p2) + a2 * k2 * 0.7 * Math.cos(k2 * (x * 0.7 + z * 0.7) + p2);
      slopeZ += -a1 * k1 * 0.8 * Math.sin(k1 * x + p1) * Math.sin(k1 * z * 0.8 + p2) + a2 * k2 * 0.7 * Math.cos(k2 * (x * 0.7 + z * 0.7) + p2);
    }

    return {
      onMat: true,
      material: glossiness > 0.48 ? "vinyl_mat_gloss" : "vinyl_mat_matte",
      gripMultiplier,
      heightOffsetM,
      slopeX,
      slopeZ,
      glossiness,
    };
  }
}
