import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import type { PhysicsWorld } from "../physics/PhysicsWorld";
import { withMaterial } from "../physics/materials";
import { colliderForShape, eulerQuat } from "../physics/shapes";
import { MOTOR_SPECS, type ArmDef } from "./config";
import { PartLibrary } from "../parts/PartLibrary";
import type { CustomBody } from "./config";

const DEG = Math.PI / 180;
/** How hard the motor's speed controller pushes toward the target speed, N·m per rad/s. */
const VELOCITY_GAIN = 0.04;
/** Holding: target speed per degree of position error, deg/s. */
const HOLD_GAIN = 12;

/**
 * A motor turning part of the robot. The output and everything on it is its own
 * rigid body on a hinge, driven by a speed-controlled joint motor with the real
 * motor's stall torque: it lifts, pushes and stalls like the real thing, and its
 * encoder reads the angle the arm really has.
 */
export class Arm {
  readonly body: RAPIER.RigidBody;
  readonly object = new THREE.Group();
  readonly maxSpeed: number;
  private readonly joint: RAPIER.RevoluteImpulseJoint;
  private readonly axis: THREE.Vector3;
  /** Commanded speed after acceleration limiting, deg/s. */
  private cmd = 0;
  /** Requested speed, deg/s. */
  private target = 0;
  /** Hold this angle (deg) instead of running at `target`. */
  private holdAt: number | null = 0;
  private rawPrev = 0;
  /** Encoder: measured angle, deg, unwrapped. */
  angle = 0;
  /** Measured speed, deg/s. */
  speed = 0;

  constructor(
    private readonly physics: PhysicsWorld,
    readonly def: ArmDef,
    chassis: RAPIER.RigidBody,
    custom: CustomBody,
  ) {
    const R = physics.R;
    const spec = MOTOR_SPECS[def.motor];
    this.maxSpeed = spec.maxSpeed;
    this.axis = new THREE.Vector3(...def.axis).normalize();
    this.body = physics.world.createRigidBody(
      R.RigidBodyDesc.dynamic().setCanSleep(false).setCcdEnabled(true).setAngularDamping(0.5),
    );
    for (const c of def.colliders) {
      const q = eulerQuat(c.rotation);
      const desc = colliderForShape(R, c.shape)
        .setTranslation(...c.offset)
        .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
        .setMass(Math.max(0.0005, c.mass));
      physics.world.createCollider(withMaterial(desc, "chassis"), this.body);
    }
    const a = { x: def.anchor[0], y: def.anchor[1], z: def.anchor[2] };
    const data = R.JointData.revolute(a, a, { x: this.axis.x, y: this.axis.y, z: this.axis.z });
    this.joint = physics.world.createImpulseJoint(data, chassis, this.body, true) as RAPIER.RevoluteImpulseJoint;
    this.joint.setContactsEnabled(false);
    this.joint.configureMotorModel(R.MotorModel.ForceBased);
    this.joint.setMotorMaxForce(spec.torque);

    const m = new THREE.Matrix4();
    for (const i of def.parts) {
      const p = custom.parts[i];
      const obj = PartLibrary.instantiate(p.part, p.color);
      m.fromArray(p.matrix).decompose(obj.position, obj.quaternion, obj.scale);
      this.object.add(obj);
    }
    physics.track(this.body, this.object);
  }

  /** Run at `degPerSec` until told otherwise. */
  run(degPerSec: number) {
    this.holdAt = null;
    this.target = Math.max(-this.maxSpeed, Math.min(this.maxSpeed, degPerSec));
  }

  /** Stop and actively hold the current angle. */
  hold() {
    this.holdAt = this.angle;
    this.target = 0;
  }

  /** Put the arm back in its built position, at rest (the chassis has just been reset). */
  reset(chassis: RAPIER.RigidBody) {
    const t = chassis.translation();
    const r = chassis.rotation();
    this.body.setTranslation(t, true);
    this.body.setRotation(r, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.angle = this.speed = this.cmd = this.target = this.rawPrev = 0;
    this.holdAt = 0;
  }

  /** Before a physics step: the motor's speed controller. */
  prePhysics(dt: number) {
    if (!this.body.isEnabled()) this.body.setEnabled(true);
    const want =
      this.holdAt !== null
        ? Math.max(-this.maxSpeed, Math.min(this.maxSpeed, (this.holdAt - this.angle) * HOLD_GAIN))
        : this.target;
    // The motor's own acceleration limit.
    const maxDv = 20000 * dt;
    this.cmd += Math.max(-maxDv, Math.min(maxDv, want - this.cmd));
    this.joint.configureMotorVelocity(this.cmd * DEG, VELOCITY_GAIN);
  }

  /** After a physics step: read the encoder. */
  postPhysics(dt: number, chassis: RAPIER.RigidBody) {
    const qc = chassis.rotation();
    const qa = this.body.rotation();
    const rel = new THREE.Quaternion(qc.x, qc.y, qc.z, qc.w).invert().multiply(new THREE.Quaternion(qa.x, qa.y, qa.z, qa.w));
    const raw = 2 * Math.atan2(rel.x * this.axis.x + rel.y * this.axis.y + rel.z * this.axis.z, rel.w);
    let d = raw - this.rawPrev;
    if (d > Math.PI) d -= 2 * Math.PI;
    if (d < -Math.PI) d += 2 * Math.PI;
    this.rawPrev = raw;
    this.angle += d / DEG;
    this.speed += (d / DEG / dt - this.speed) * 0.2;
  }

  dispose() {
    this.physics.untrack(this.body);
    this.physics.world.removeRigidBody(this.body);
    this.object.removeFromParent();
  }
}
