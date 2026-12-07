import type { MaterialName } from "../physics/materials";
import type { PinFrictionPreset } from "../physics/partPhysics";
import type { DetentProfile } from "../physics/Mechanisms";

/**
 * Mission models are plain data (meters, kilograms, degrees).
 * Model frame: Y up, origin on the mat surface.
 */

export type Vec3 = [number, number, number];

export type ShapeDef =
  | { kind: "box"; size: Vec3 }
  /** Cylinder along its local Y axis; rotate the part to lay it down. */
  | { kind: "cylinder"; radius: number; height: number }
  /** Any convex shape from its corner points. */
  | { kind: "hull"; points: Vec3[] };

export interface PartDef {
  shape: ShapeDef;
  /** Position of the part's center in the body frame. */
  offset?: Vec3;
  /** Euler rotation, degrees (XYZ). */
  rotation?: Vec3;
  /** kg. Ignored for fixed bodies. The body's center of mass follows from its parts. */
  mass?: number;
  material?: MaterialName;
  color: number;
}

export interface BodyDef {
  id: string;
  /** fixed = bolted to the mat (Dual Lock), dynamic = moves. */
  type: "fixed" | "dynamic";
  /** Body origin in the model frame. */
  position?: Vec3;
  /** Extra yaw for this body, degrees. Keep 0 for bodies joined by a joint. */
  rotationY?: number;
  parts: PartDef[];
  /** How quickly free motion dies out (air, rolling resistance). Default small. */
  linearDamping?: number;
  angularDamping?: number;
  /** Optional Dual Lock breakaway force threshold (N) for fixed bases. */
  dualLockForceN?: number;
}

interface JointBase {
  id: string;
  /** Usually the fixed base. */
  a: string;
  /** The moving part. */
  b: string;
  /** Pivot point in the model frame (bodies share the model's orientation). */
  anchor: Vec3;
  /** Axis in the model frame. */
  axis: Vec3;
  /**
   * Resistance to motion (hinge friction), 1/s. 0 = frictionless,
   * ~1 = a typical LEGO pin, ~10 = stiff.
   */
  friction?: number;
  /** Explicit LEGO pin Coulomb–Stribeck friction preset. */
  pinPreset?: PinFrictionPreset;
  /** Optional cam detent, snap stops, toggle, or one-way ratchet profile. */
  detent?: DetentProfile;
  /** Pulls back to `target` (rubber band / spring). */
  spring?: { target: number; stiffness: number; damping: number };
}

export interface RevoluteJointDef extends JointBase {
  kind: "revolute";
  /** Degrees, relative to the starting pose. */
  limits?: [number, number];
}

export interface PrismaticJointDef extends JointBase {
  kind: "prismatic";
  /** Meters, relative to the starting pose. */
  limits?: [number, number];
  /** Rail guide length (m) for physical drawer-binding / self-locking on off-center pushes. */
  guideLengthM?: number;
  /** Rail friction coefficient mu_rail (default 0.30). */
  railMu?: number;
}

export interface SphericalJointDef {
  id: string;
  kind: "spherical";
  a: string;
  b: string;
  anchor: Vec3;
}

export type JointDef = RevoluteJointDef | PrismaticJointDef | SphericalJointDef;

export interface RubberBandDef {
  id: string;
  bodyA: string;
  localAnchorA: Vec3;
  bodyB: string;
  localAnchorB: Vec3;
  /** Unstretched rest length, m. Pulls only when stretched beyond restLengthM. */
  restLengthM: number;
  /** Linear Hookean stiffness k1, N/m. */
  stiffnessNPerM: number;
  /** Nonlinear hyperelastic cubic stiffness k3, N/m^3. */
  nonlinearK3?: number;
  /** Hysteresis damping c, N·s/m. */
  dampingNsPerM?: number;
  color?: number;
}

export interface ModelDef {
  id: string;
  name: string;
  /** Where the model origin sits on the mat (x, z), m. */
  position: [number, number];
  /** Model yaw on the mat, degrees. */
  rotationY?: number;
  bodies: BodyDef[];
  joints?: JointDef[];
  /** Physical rubber bands spanning bodies of this mission model. */
  rubberBands?: RubberBandDef[];
}
