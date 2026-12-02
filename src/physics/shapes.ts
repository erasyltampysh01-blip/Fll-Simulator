import * as THREE from "three";
import { ConvexGeometry } from "three/examples/jsm/geometries/ConvexGeometry.js";
import type RAPIER from "@dimforge/rapier3d-compat";
import type { ShapeDef, Vec3 } from "../missions/types";

const DEG = Math.PI / 180;
const CYLINDER_SIDES = 24;

/**
 * Collider for a shape, centered on its local origin. Shared by mission models and
 * robot attachments so both behave the same way.
 */
export function colliderForShape(R: typeof RAPIER, s: ShapeDef): RAPIER.ColliderDesc {
  if (s.kind === "box") return R.ColliderDesc.cuboid(s.size[0] / 2, s.size[1] / 2, s.size[2] / 2);
  if (s.kind === "cylinder") {
    // Rapier's round cylinder creeps and rolls by itself on a flat floor (a contact
    // artifact), so physics uses a 24-sided prism: at rest it sits still on a flat,
    // and rolling over its edges gives natural rolling resistance.
    return R.ColliderDesc.convexHull(barrelPoints(s.radius, s.height, CYLINDER_SIDES))!;
  }
  const hull = R.ColliderDesc.convexHull(new Float32Array(s.points.flat()));
  if (!hull) throw new Error("invalid hull shape");
  return hull;
}

export function geometryForShape(s: ShapeDef): THREE.BufferGeometry {
  if (s.kind === "box") return new THREE.BoxGeometry(...s.size);
  if (s.kind === "cylinder") {
    // Same corners as the collider barrel (smooth-shaded, so it still looks round).
    const { r, taper } = barrelSize(s.radius);
    const h = s.height;
    const profile = [
      new THREE.Vector2(0, -h / 2),
      new THREE.Vector2(r - taper, -h / 2),
      new THREE.Vector2(r, -h / 4),
      new THREE.Vector2(r, h / 4),
      new THREE.Vector2(r - taper, h / 2),
      new THREE.Vector2(0, h / 2),
    ];
    const g = new THREE.LatheGeometry(profile, CYLINDER_SIDES, Math.PI / 2 - Math.PI / CYLINDER_SIDES, Math.PI * 2);
    g.computeVertexNormals();
    return g;
  }
  return new ConvexGeometry(s.points.map((p) => new THREE.Vector3(...p)));
}

/** Half-extent of a shape along its local X axis (for "how far forward does it reach"). */
export function halfExtentX(s: ShapeDef): number {
  if (s.kind === "box") return s.size[0] / 2;
  if (s.kind === "cylinder") return s.radius;
  return Math.max(...s.points.map((p) => Math.abs(p[0])));
}

/**
 * The physics prism for a cylinder, very slightly barrel-shaped: full radius over
 * its middle half, 0.3 mm less at the ends (invisible). Lying on its side, a flat
 * prism touches the floor only at its two ends, so the floor resists turning it
 * about the vertical twice as hard as a real cylinder, whose weight spreads along
 * its length (friction torque μ·N·L/4). With the contact at ±L/4 the torque comes
 * out right, so a roller pushed at one end swings around like a real one.
 */
export function barrelPoints(radius: number, height: number, sides = CYLINDER_SIDES): Float32Array {
  const { r, taper } = barrelSize(radius, sides);
  const rings: [number, number][] = [
    [-height / 2, r - taper],
    [-height / 4, r],
    [height / 4, r],
    [height / 2, r - taper],
  ];
  const pts: number[] = [];
  for (const [y, rr] of rings) {
    for (let i = 0; i < sides; i++) {
      const a = ((i + 0.5) / sides) * 2 * Math.PI;
      pts.push(rr * Math.cos(a), y, rr * Math.sin(a));
    }
  }
  return new Float32Array(pts);
}

function barrelSize(radius: number, sides = CYLINDER_SIDES) {
  return { r: radius / Math.cos(Math.PI / sides), taper: Math.min(0.001, radius * 0.05) };
}

/** Prism along Y whose flat faces touch the cylinder's radius. */
export function prismPoints(radius: number, height: number, sides = CYLINDER_SIDES): Float32Array {
  const r = radius / Math.cos(Math.PI / sides);
  const pts: number[] = [];
  for (let i = 0; i < sides; i++) {
    const a = ((i + 0.5) / sides) * 2 * Math.PI;
    pts.push(r * Math.cos(a), -height / 2, r * Math.sin(a), r * Math.cos(a), height / 2, r * Math.sin(a));
  }
  return new Float32Array(pts);
}

export function eulerQuat(r?: Vec3): THREE.Quaternion {
  const [x, y, z] = r ?? [0, 0, 0];
  return new THREE.Quaternion().setFromEuler(new THREE.Euler(x * DEG, y * DEG, z * DEG));
}

/**
 * Collision groups (membership << 16 | filter). Wheels never touch the ground
 * collider: the tire–mat contact is modeled by the suspension rays instead.
 */
export const GROUPS = {
  ground: (0x0001 << 16) | 0xffff,
  robotWheel: (0x0002 << 16) | 0xfffe,
};
