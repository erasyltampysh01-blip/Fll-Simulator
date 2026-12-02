import type { ShapeDef, Vec3 } from "../missions/types";
import type { Port } from "../editor/design";

/**
 * A rigid part bolted to the robot: bumper, arm, scoop, extra weight.
 * Position is in the robot frame: origin on the ground under the middle of the
 * drive axle, +X forward, +Y up, +Z to the robot's right.
 */
export interface AttachmentDef {
  id: string;
  shape: ShapeDef;
  offset: Vec3;
  /** Euler rotation, degrees (XYZ). */
  rotation?: Vec3;
  /** kg. Shifts the robot's center of mass, and so how much grip each wheel has. */
  mass: number;
  color: number;
  /** Rolls or slides over the floor (wheel, caster ball): collides with objects, not with the floor. */
  rolling?: boolean;
}

export type SensorKind = "color" | "distance" | "force";

/** Where a sensor looks from (robot frame, m) and which way (unit vector). */
export interface SensorMount {
  kind: SensorKind;
  pos: Vec3;
  dir: Vec3;
  /** Hub port, null when unplugged (then it reads nothing). */
  port: Port | null;
}

export type MotorSize = "large" | "medium" | "small";

/** Speed and strength of the SPIKE motors (no-load deg/s, stall torque N·m). */
export const MOTOR_SPECS: Record<MotorSize, { maxSpeed: number; torque: number }> = {
  large: { maxSpeed: 1050, torque: 0.25 },
  medium: { maxSpeed: 1110, torque: 0.15 },
  small: { maxSpeed: 1000, torque: 0.06 },
};

/**
 * A motor that turns part of the robot (arm, lift, gear): its output and the parts
 * it carries become their own body on a motor-driven hinge.
 */
export interface ArmDef {
  port: Port | null;
  motor: MotorSize;
  /** A point on the output axis and the axis itself (positive = the motor's positive turn), robot frame. */
  anchor: Vec3;
  axis: Vec3;
  /** Solid pieces of the arm, robot frame, each with its share of the arm's mass. */
  colliders: AttachmentDef[];
  /** Indices into CustomBody.parts drawn on the arm. */
  parts: number[];
}

/** What is plugged into each hub port. */
export type PortDevice =
  | { type: "motor"; motor: MotorSize; drive: "left" | "right"; sign: 1 | -1 }
  | { type: "motor"; motor: MotorSize; arm: number }
  | { type: "sensor"; kind: SensorKind; sensor: number };

/** A robot built from real LEGO parts in the editor: drawn from those parts. */
export interface CustomBody {
  /** Each part with its placement in the robot frame (column-major 4×4, meters). */
  parts: { part: string; color: number; matrix: number[] }[];
  /** Sensors on the robot, in design order. */
  sensors?: SensorMount[];
  /** Motor-driven arms. */
  arms?: ArmDef[];
  /** Devices by hub port. */
  ports?: Partial<Record<Port, PortDevice>>;
  /** The robot has a hub (programs need one). */
  hub?: boolean;
  /** Which of `parts` are the drive wheels (they spin). */
  wheels: { left: number; right: number };
}

/** Robot setup (the editor builds one from LEGO parts). Meters / kilograms / degrees. */
export interface RobotConfig {
  /** Wheel diameter, m. */
  wheelDiameter: number;
  /** Wheel width (tire), m. */
  wheelWidth: number;
  /** Distance between the two wheel contact points, m. */
  axleTrack: number;
  /** Chassis box between the wheels, m. Drawn and collided exactly at this size. */
  bodyLength: number;
  bodyWidth: number;
  bodyHeight: number;
  /** How far the chassis extends in front of the drive axle, m. */
  bodyFrontOffset: number;
  /** Gap between chassis and floor when standing still, m. */
  clearance: number;

  /** Base robot mass without attachments (hub, motors, frame, wheels), kg. */
  mass: number;
  /** Where that mass is centered: x forward of the axle (negative = toward the caster), y height, m. */
  centerOfMass: { x: number; y: number };

  /** Rear support ball. */
  caster: { x: number; radius: number };

  /** Tires are slightly soft; this is their springiness. */
  suspension: {
    /** How far a wheel can move up, m. */
    travel: number;
    /** N/m per contact. */
    stiffness: number;
    /** N·s/m per contact. */
    damping: number;
  };

  attachments: AttachmentDef[];

  /** Built in the editor: no default chassis/hub, the parts are the look; attachments are the colliders. */
  custom?: CustomBody;
  /** Outer size used for the rotational inertia (length, width, height), m. */
  inertiaBox?: [number, number, number];

  /** Motor max speed, deg/s (wheel shaft). */
  maxMotorSpeed: number;
  /** Motor acceleration, deg/s². */
  motorAccel: number;
  /** Tire grip on the mat (friction coefficient). */
  tireGrip: number;
  /** Rolling resistance of the caster ball (fraction of its load). */
  casterDrag: number;

  /** Imperfections. */
  slipPercent: number; // per-wheel constant mismatch, ±%
  wheelNoisePercent: number; // per-step random noise, %
  gyroDriftDegPerSec: number; // max |bias|
}

export const DEFAULT_ROBOT: RobotConfig = {
  wheelDiameter: 0.056,
  wheelWidth: 0.014,
  axleTrack: 0.112,
  bodyLength: 0.18,
  // Fits between the wheels (their inner faces are at ±49 mm).
  bodyWidth: 0.09,
  bodyHeight: 0.05,
  bodyFrontOffset: 0.11,
  clearance: 0.006,

  mass: 0.9,
  // A bit behind the axle, like most two-wheel + caster robots: the caster carries ~25%.
  centerOfMass: { x: -0.012, y: 0.045 },
  caster: { x: -0.05, radius: 0.008 },
  suspension: { travel: 0.006, stiffness: 3500, damping: 50 },

  attachments: [
    {
      // A LEGO beam across the front at 50 mm: what the robot touches things with.
      id: "bumper",
      shape: { kind: "box", size: [0.008, 0.008, 0.14] },
      offset: [0.114, 0.05, 0],
      mass: 0.01,
      color: 0x3e3c39,
    },
  ],

  maxMotorSpeed: 1000,
  motorAccel: 4000,
  tireGrip: 0.9,
  casterDrag: 0.02,
  slipPercent: 1.0,
  wheelNoisePercent: 1.5,
  gyroDriftDegPerSec: 0.02,
};
