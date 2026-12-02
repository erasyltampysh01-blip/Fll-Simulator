import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import type { PhysicsWorld } from "../physics/PhysicsWorld";
import { withMaterial } from "../physics/materials";
import { colliderForShape, eulerQuat, geometryForShape } from "../physics/shapes";
import type { BodyDef, JointDef, ModelDef, PartDef } from "./types";

const DEG = Math.PI / 180;

interface BuiltBody {
  def: BodyDef;
  body: RAPIER.RigidBody;
  object: THREE.Group;
  startPos: RAPIER.Vector;
  startRot: RAPIER.Rotation;
}

interface BuiltJoint {
  def: JointDef;
  joint: RAPIER.ImpulseJoint;
  a: BuiltBody;
  b: BuiltBody;
  localA: THREE.Vector3;
  localB: THREE.Vector3;
  axis: THREE.Vector3;
}

/** Turns a ModelDef into Rapier bodies/joints and a 3D object, and can reset or measure it. */
export class MissionModel {
  readonly object = new THREE.Group();
  private bodies = new Map<string, BuiltBody>();
  private joints = new Map<string, BuiltJoint>();

  constructor(private readonly physics: PhysicsWorld, readonly def: ModelDef) {
    const R = physics.R;
    const modelRot = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), (def.rotationY ?? 0) * DEG);
    const origin = new THREE.Vector3(def.position[0], 0, def.position[1]);

    for (const bd of def.bodies) {
      const p = new THREE.Vector3(...(bd.position ?? [0, 0, 0])).applyQuaternion(modelRot).add(origin);
      const q = modelRot
        .clone()
        .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), (bd.rotationY ?? 0) * DEG));
      const desc = (bd.type === "fixed" ? R.RigidBodyDesc.fixed() : R.RigidBodyDesc.dynamic().setCcdEnabled(true))
        .setTranslation(p.x, p.y, p.z)
        .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
        .setLinearDamping(bd.linearDamping ?? 0.05)
        .setAngularDamping(bd.angularDamping ?? 0.1);
      const body = physics.world.createRigidBody(desc);

      const group = new THREE.Group();
      for (const part of bd.parts) {
        const col = physics.world.createCollider(this.colliderFor(part, bd.type === "dynamic"), body);
        physics.colliderColor.set(col.handle, part.color);
        group.add(this.meshFor(part));
      }
      this.object.add(group);
      physics.track(body, group);
      this.bodies.set(bd.id, {
        def: bd,
        body,
        object: group,
        startPos: { x: p.x, y: p.y, z: p.z },
        startRot: { x: q.x, y: q.y, z: q.z, w: q.w },
      });
    }

    for (const jd of def.joints ?? []) this.buildJoint(jd);
  }

  body(id: string): RAPIER.RigidBody {
    const b = this.bodies.get(id);
    if (!b) throw new Error(`${this.def.id}: no body "${id}"`);
    return b.body;
  }

  /** Joint position since the start: degrees for revolute, meters for prismatic. */
  jointPosition(id: string): number {
    const j = this.joints.get(id);
    if (!j) throw new Error(`${this.def.id}: no joint "${id}"`);
    const qa = toQuat(j.a.body.rotation());
    const qb = toQuat(j.b.body.rotation());
    if (j.def.kind === "revolute") {
      const rel = qa.clone().invert().multiply(qb);
      const s = rel.x * j.axis.x + rel.y * j.axis.y + rel.z * j.axis.z;
      return (2 * Math.atan2(s, rel.w)) / DEG;
    }
    const wa = j.localA.clone().applyQuaternion(qa).add(toVec(j.a.body.translation()));
    const wb = j.localB.clone().applyQuaternion(qb).add(toVec(j.b.body.translation()));
    return wb.sub(wa).applyQuaternion(qa.clone().invert()).dot(j.axis);
  }

  reset() {
    for (const b of this.bodies.values()) {
      b.body.setTranslation(b.startPos, true);
      b.body.setRotation(b.startRot, true);
      if (b.def.type === "dynamic") {
        b.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        b.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      }
    }
  }

  /** All dynamic bodies, for tests (are they at rest? did they move?). */
  /** Every body with the 3D object drawn for it (tests compare the two). */
  bodiesWithPictures(): { id: string; body: RAPIER.RigidBody; picture: THREE.Object3D }[] {
    return [...this.bodies.entries()].map(([id, b]) => ({ id, body: b.body, picture: b.object }));
  }

  dynamicBodies(): RAPIER.RigidBody[] {
    return [...this.bodies.values()].filter((b) => b.def.type === "dynamic").map((b) => b.body);
  }

  private buildJoint(jd: JointDef) {
    const R = this.physics.R;
    const a = this.bodies.get(jd.a);
    const b = this.bodies.get(jd.b);
    if (!a || !b) throw new Error(`${this.def.id}: joint "${jd.id}" refers to a missing body`);
    // Bodies in a jointed model share the model orientation, so model-frame offsets
    // are body-local offsets.
    const anchor = new THREE.Vector3(...jd.anchor);
    const localA = anchor.clone().sub(new THREE.Vector3(...(a.def.position ?? [0, 0, 0])));
    const localB = anchor.clone().sub(new THREE.Vector3(...(b.def.position ?? [0, 0, 0])));
    const axis = new THREE.Vector3(...jd.axis).normalize();
    const v = (x: THREE.Vector3) => ({ x: x.x, y: x.y, z: x.z });

    const data =
      jd.kind === "revolute"
        ? R.JointData.revolute(v(localA), v(localB), v(axis))
        : R.JointData.prismatic(v(localA), v(localB), v(axis));
    const joint = this.physics.world.createImpulseJoint(data, a.body, b.body, true) as RAPIER.RevoluteImpulseJoint;
    // The pin passes through both parts: they must not collide with each other.
    joint.setContactsEnabled(false);
    if (jd.limits) {
      const k = jd.kind === "revolute" ? DEG : 1;
      joint.setLimits(jd.limits[0] * k, jd.limits[1] * k);
    }
    // Acceleration-based motors behave the same whatever the part weighs.
    joint.configureMotorModel(R.MotorModel.AccelerationBased);
    if (jd.spring) {
      const k = jd.kind === "revolute" ? DEG : 1;
      joint.configureMotorPosition(jd.spring.target * k, jd.spring.stiffness, jd.spring.damping);
    } else if (jd.friction) {
      joint.configureMotorVelocity(0, jd.friction);
    }
    this.joints.set(jd.id, { def: jd, joint, a, b, localA, localB, axis });
  }

  private colliderFor(part: PartDef, dynamic: boolean): RAPIER.ColliderDesc {
    const desc = colliderForShape(this.physics.R, part.shape);
    const [ox, oy, oz] = part.offset ?? [0, 0, 0];
    const q = eulerQuat(part.rotation);
    desc.setTranslation(ox, oy, oz).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w });
    if (dynamic) desc.setMass(part.mass ?? 0.02);
    return withMaterial(desc, part.material ?? "plastic");
  }

  private meshFor(part: PartDef): THREE.Mesh {
    const mesh = new THREE.Mesh(
      geometryForShape(part.shape),
      new THREE.MeshStandardMaterial({ color: part.color, roughness: 0.55 }),
    );
    mesh.position.set(...(part.offset ?? [0, 0, 0]));
    mesh.quaternion.copy(eulerQuat(part.rotation));
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }
}

function toQuat(q: RAPIER.Rotation) {
  return new THREE.Quaternion(q.x, q.y, q.z, q.w);
}

function toVec(v: RAPIER.Vector) {
  return new THREE.Vector3(v.x, v.y, v.z);
}
