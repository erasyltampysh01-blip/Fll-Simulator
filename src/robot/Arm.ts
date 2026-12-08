import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import type { PhysicsWorld } from "../physics/PhysicsWorld";
import { withMaterial } from "../physics/materials";
import { colliderForShape, eulerQuat } from "../physics/shapes";
import { MOTOR_SPECS, type ArmDef, type CustomBody } from "./config";
import { PartLibrary } from "../parts/PartLibrary";
import { computeCompoundInertia, type MassElement } from "../physics/inertia";

const DEG = Math.PI / 180;
/** How hard the motor's speed controller pushes toward the target speed, N·m per rad/s. */
const VELOCITY_GAIN = 0.04;
/** Holding: target speed per degree of position error, deg/s. */
const HOLD_GAIN = 12;

/**
 * A motor turning part of the robot (arm, lift, geared attachment).
 * Features:
 * - Exact 3D Steiner inertia tensor of all carried arm parts
 * - External gear train ratio & mechanical efficiency (e.g. 12T -> 36T triples torque & cuts speed 3x!)
 * - Real battery bus voltage scaling, current draw estimation, and stall detection
 * - Optional breakaway torque for weak single-pin stress testing
 */
export class Arm {
  readonly body: RAPIER.RigidBody;
  readonly object = new THREE.Group();
  readonly maxSpeed: number;
  readonly gearRatio: number;
  readonly gearEfficiency: number;
  private readonly baseTorque: number;
  private powerScale = 1;
  private joint: RAPIER.RevoluteImpulseJoint | null;
  private readonly axis: THREE.Vector3;
  private readonly tmpQc = new THREE.Quaternion();
  private readonly tmpQa = new THREE.Quaternion();
  private cmd = 0;
  private target = 0;
  private holdAt: number | null = 0;
  private rawPrev = 0;
  /** Encoder: measured motor angle (deg, unwrapped). */
  angle = 0;
  /** Measured speed (deg/s). */
  speed = 0;
  /** Estimated live electrical current (A) for shared BatteryPack sag. */
  currentA = 0;
  /** True while arm is stalled against an obstacle or heavy load. */
  stalled = false;
  /** True if weak joint broke away during an extreme crash. */
  detached = false;
  private stallTimer = 0;

  constructor(
    private readonly physics: PhysicsWorld,
    readonly def: ArmDef,
    chassis: RAPIER.RigidBody,
    custom: CustomBody,
  ) {
    const R = physics.R;
    const spec = MOTOR_SPECS[def.motor];
    this.gearRatio = def.gearRatio && Math.abs(def.gearRatio) > 1e-4 ? def.gearRatio : 1;
    this.gearEfficiency = def.gearEfficiency ?? 1;
    // Output speed scales by |gearRatio|; output stall torque scales by efficiency / |gearRatio|!
    const absRatio = Math.abs(this.gearRatio);
    this.maxSpeed = spec.maxSpeed * absRatio;
    this.baseTorque = (spec.torque * this.gearEfficiency) / absRatio;
    this.axis = new THREE.Vector3(...def.axis).normalize();

    const elements: MassElement[] = def.colliders.map((c) => {
      const q = eulerQuat(c.rotation);
      const size: [number, number, number] =
        c.shape.kind === "box"
          ? c.shape.size
          : c.shape.kind === "cylinder"
            ? [c.shape.radius * 2, c.shape.height, c.shape.radius * 2]
            : [0.02, 0.02, 0.02];
      return {
        mass: Math.max(0.0005, c.mass),
        center: new THREE.Vector3(...c.offset),
        rotation: q,
        shape: { kind: "box", size },
      };
    });
    const inertia = computeCompoundInertia(elements);

    this.body = physics.world.createRigidBody(
      R.RigidBodyDesc.dynamic()
        .setAdditionalMassProperties(inertia.mass, inertia.com, inertia.principalInertia, inertia.principalFrame)
        .setCanSleep(false)
        .setCcdEnabled(true)
        .setAdditionalSolverIterations(4)
        .setAngularDamping(0.35),
    );
    for (const c of def.colliders) {
      const q = eulerQuat(c.rotation);
      const mat = c.material ?? "chassis";
      const desc = colliderForShape(R, c.shape)
        .setTranslation(...c.offset)
        .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
        .setDensity(0);
      const col = physics.world.createCollider(withMaterial(desc, mat), this.body);
      physics.registerCollider(col, mat, true);
    }

    this.joint = this.createHinge(chassis);

    const m = new THREE.Matrix4();
    for (const i of def.parts) {
      const p = custom.parts[i];
      const obj = PartLibrary.instantiate(p.part, p.color);
      m.fromArray(p.matrix).decompose(obj.position, obj.quaternion, obj.scale);
      this.object.add(obj);
    }
    physics.track(this.body, this.object);
  }

  private createHinge(chassis: RAPIER.RigidBody): RAPIER.RevoluteImpulseJoint {
    const R = this.physics.R;
    const a = { x: this.def.anchor[0], y: this.def.anchor[1], z: this.def.anchor[2] };
    const data = R.JointData.revolute(a, a, { x: this.axis.x, y: this.axis.y, z: this.axis.z });
    const j = this.physics.world.createImpulseJoint(data, chassis, this.body, true) as RAPIER.RevoluteImpulseJoint;
    j.setContactsEnabled(false);
    j.configureMotorModel(R.MotorModel.ForceBased);
    j.setMotorMaxForce(this.baseTorque * this.powerScale);
    return j;
  }

  /** Scale speed and stall torque by live battery bus voltage factor. */
  setPowerScale(scale: number) {
    this.powerScale = Math.max(0.5, Math.min(1.2, scale));
    this.joint?.setMotorMaxForce(this.baseTorque * this.powerScale);
  }

  /** Run at `degPerSec` until told otherwise. */
  run(degPerSec: number) {
    this.holdAt = null;
    const cap = this.maxSpeed * this.powerScale;
    this.target = Math.max(-cap, Math.min(cap, degPerSec));
  }

  /** Stop and actively hold the current angle. */
  hold() {
    this.holdAt = this.angle;
    this.target = 0;
  }

  /** Put the arm back in its built position, at rest (re-attaching if it broke off). */
  reset(chassis: RAPIER.RigidBody) {
    if (this.detached || !this.joint) {
      this.detached = false;
      this.joint = this.createHinge(chassis);
    }
    const t = chassis.translation();
    const r = chassis.rotation();
    this.body.setTranslation(t, true);
    this.body.setRotation(r, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.angle = this.speed = this.cmd = this.target = this.rawPrev = 0;
    this.currentA = 0;
    this.stalled = false;
    this.stallTimer = 0;
    this.holdAt = 0;
  }

  /** Before a physics step: the motor's speed controller. */
  prePhysics(dt: number, busScale = this.powerScale) {
    if (!this.body.isEnabled()) this.body.setEnabled(true);
    if (this.detached || !this.joint) {
      this.currentA = 0;
      this.stalled = false;
      return;
    }
    const effScale = Math.max(0.5, Math.min(1.2, busScale));
    this.joint.setMotorMaxForce(this.baseTorque * effScale);

    const cap = this.maxSpeed * effScale;
    const want =
      this.holdAt !== null
        ? Math.max(-cap, Math.min(cap, (this.holdAt - this.angle) * HOLD_GAIN))
        : Math.max(-cap, Math.min(cap, this.target));
    const maxDv = 20000 * effScale * dt;
    this.cmd += Math.max(-maxDv, Math.min(maxDv, want - this.cmd));
    this.joint.configureMotorVelocity(this.cmd * DEG, VELOCITY_GAIN / Math.max(0.2, Math.abs(this.gearRatio)));

    // Estimate motor current from speed error (feeds back into shared BatteryPack)
    const spec = MOTOR_SPECS[this.def.motor];
    const iStall = (spec.nominalVoltage * effScale) / spec.resistanceOhm;
    const speedErrFrac = Math.min(1, Math.abs(want - this.speed) / Math.max(100, cap));
    this.currentA = iStall * speedErrFrac;

    if (Math.abs(want) > 20 && Math.abs(this.speed) < 8) {
      this.stallTimer += dt;
    } else {
      this.stallTimer = Math.max(0, this.stallTimer - dt * 3);
    }
    this.stalled = this.stallTimer > 0.1;
  }

  /** After a physics step: read the real physical encoder angle & speed. */
  postPhysics(dt: number, chassis: RAPIER.RigidBody) {
    if (this.detached) return;
    const qc = chassis.rotation();
    const qa = this.body.rotation();
    this.tmpQc.set(qc.x, qc.y, qc.z, qc.w).invert();
    this.tmpQa.set(qa.x, qa.y, qa.z, qa.w);
    const rel = this.tmpQc.multiply(this.tmpQa);
    const raw = 2 * Math.atan2(rel.x * this.axis.x + rel.y * this.axis.y + rel.z * this.axis.z, rel.w);
    let d = raw - this.rawPrev;
    if (d > Math.PI) d -= 2 * Math.PI;
    if (d < -Math.PI) d += 2 * Math.PI;
    this.rawPrev = raw;
    this.angle += d / DEG;
    this.speed += (d / DEG / dt - this.speed) * 0.2;
  }

  /** Trigger structural breakaway if an extreme impact exceeds pin shear capacity. */
  breakOff() {
    if (this.detached || !this.joint) return;
    this.physics.world.removeImpulseJoint(this.joint, true);
    this.joint = null;
    this.detached = true;
    this.currentA = 0;
  }

  dispose() {
    this.physics.unregisterBody(this.body);
    this.physics.untrack(this.body);
    this.physics.world.removeRigidBody(this.body);
    this.object.removeFromParent();
  }
}
