import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import type { PhysicsWorld } from "../physics/PhysicsWorld";
import { withMaterial } from "../physics/materials";
import { colliderForShape, eulerQuat, geometryForShape } from "../physics/shapes";
import { resolvePinFriction } from "../physics/Mechanisms";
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

/**
 * Turns a ModelDef into physically rich Rapier bodies, joints, Coulomb–Stribeck hinges,
 * drawer-binding sliders, Dual Lock mounts, rolling/spin surface resistances, and rubber bands.
 */
export class MissionModel {
  readonly object = new THREE.Group();
  private bodies = new Map<string, BuiltBody>();
  private joints = new Map<string, BuiltJoint>();

  constructor(private readonly physics: PhysicsWorld, readonly def: ModelDef) {
    const R = physics.R;
    const modelRot = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), (def.rotationY ?? 0) * DEG);
    const origin = new THREE.Vector3(def.position[0], 0, def.position[1]);
    const jointedBodies = new Set<string>();
    for (const jd of def.joints ?? []) {
      jointedBodies.add(jd.a);
      jointedBodies.add(jd.b);
    }

    for (const bd of def.bodies) {
      const p = new THREE.Vector3(...(bd.position ?? [0, 0, 0])).applyQuaternion(modelRot).add(origin);
      const q = modelRot
        .clone()
        .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), (bd.rotationY ?? 0) * DEG));
      const desc = (
        bd.type === "fixed"
          ? R.RigidBodyDesc.fixed()
          : R.RigidBodyDesc.dynamic().setCcdEnabled(true).setAdditionalSolverIterations(4)
      )
        .setTranslation(p.x, p.y, p.z)
        .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
        .setLinearDamping(bd.linearDamping ?? 0.05)
        .setAngularDamping(bd.angularDamping ?? 0.1);
      const body = physics.world.createRigidBody(desc);

      const group = new THREE.Group();
      const colliders: RAPIER.Collider[] = [];
      let rollingRadius = 0;
      let footprintRadius = 0;
      let aeroArea = 0;
      let primaryMaterial: PartDef["material"] = "plastic";

      for (const part of bd.parts) {
        const mat = part.material ?? "plastic";
        primaryMaterial = mat;
        const isFreeFloorBox = bd.type === "dynamic" && !jointedBodies.has(bd.id);
        const col = physics.world.createCollider(this.colliderFor(part, bd.type === "dynamic", isFreeFloorBox), body);
        physics.registerCollider(col, mat, true);
        physics.colliderColor.set(col.handle, part.color);
        colliders.push(col);
        group.add(this.meshFor(part));

        if (part.shape.kind === "cylinder") {
          rollingRadius = Math.max(rollingRadius, part.shape.radius);
          footprintRadius = Math.max(footprintRadius, 0.5 * Math.max(part.shape.radius, part.shape.height * 0.5));
          aeroArea += 2 * part.shape.radius * part.shape.height;
        } else if (part.shape.kind === "box") {
          const [sx, sy, sz] = part.shape.size;
          footprintRadius = Math.max(footprintRadius, 0.62 * 0.5 * Math.hypot(sx, sz));
          aeroArea += Math.max(sx * sy, sy * sz, sx * sz);
        }
      }

      const startPos = { x: p.x, y: p.y, z: p.z };
      const startRot = { x: q.x, y: q.y, z: q.z, w: q.w };

      if (bd.type === "dynamic") {
        physics.registerDynamicSurface(body, {
          material: primaryMaterial,
          rollingRadius,
          footprintRadius: footprintRadius > 0 ? footprintRadius : undefined,
          aeroArea,
        });
      } else if (bd.dualLockForceN !== undefined) {
        physics.dualLock.register(`${def.id}/${bd.id}`, body, colliders, startPos, startRot, bd.dualLockForceN);
      }

      this.object.add(group);
      physics.track(body, group);
      this.bodies.set(bd.id, {
        def: bd,
        body,
        object: group,
        startPos,
        startRot,
      });
    }

    for (const jd of def.joints ?? []) this.buildJoint(jd);

    for (const rb of def.rubberBands ?? []) {
      const ba = this.bodies.get(rb.bodyA);
      const bb = this.bodies.get(rb.bodyB);
      if (ba && bb) {
        physics.soft.addRubberBand({
          id: `${def.id}/${rb.id}`,
          bodyA: ba.body,
          localAnchorA: new THREE.Vector3(...rb.localAnchorA),
          bodyB: bb.body,
          localAnchorB: new THREE.Vector3(...rb.localAnchorB),
          restLengthM: rb.restLengthM,
          stiffnessNPerM: rb.stiffnessNPerM,
          nonlinearK3: rb.nonlinearK3 ?? 0,
          dampingNsPerM: rb.dampingNsPerM ?? 0.3,
          color: rb.color ?? 0xf2cd37,
        });
      }
    }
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
    if (j.def.kind === "spherical") return 0;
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
    this.physics.mechanisms.resetState();
  }

  bodiesWithPictures(): { id: string; body: RAPIER.RigidBody; picture: THREE.Object3D }[] {
    return [...this.bodies.entries()].map(([id, b]) => ({ id, body: b.body, picture: b.object }));
  }

  dynamicBodies(): RAPIER.RigidBody[] {
    return [...this.bodies.values()].filter((b) => b.def.type === "dynamic").map((b) => b.body);
  }

  dispose() {
    for (const b of this.bodies.values()) {
      this.physics.unregisterBody(b.body);
      this.physics.untrack(b.body);
      this.physics.world.removeRigidBody(b.body);
    }
    this.bodies.clear();
    this.joints.clear();
    this.object.removeFromParent();
  }

  private buildJoint(jd: JointDef) {
    const R = this.physics.R;
    const a = this.bodies.get(jd.a);
    const b = this.bodies.get(jd.b);
    if (!a || !b) throw new Error(`${this.def.id}: joint "${jd.id}" refers to a missing body`);

    const anchor = new THREE.Vector3(...jd.anchor);
    const localA = anchor.clone().sub(new THREE.Vector3(...(a.def.position ?? [0, 0, 0])));
    const localB = anchor.clone().sub(new THREE.Vector3(...(b.def.position ?? [0, 0, 0])));
    const v = (x: THREE.Vector3) => ({ x: x.x, y: x.y, z: x.z });

    if (jd.kind === "spherical") {
      const data = R.JointData.spherical(v(localA), v(localB));
      const joint = this.physics.world.createImpulseJoint(data, a.body, b.body, true);
      joint.setContactsEnabled(false);
      this.joints.set(jd.id, { def: jd, joint, a, b, localA, localB, axis: new THREE.Vector3(0, 1, 0) });
      return;
    }

    const axis = new THREE.Vector3(...jd.axis).normalize();
    const data =
      jd.kind === "revolute"
        ? R.JointData.revolute(v(localA), v(localB), v(axis))
        : R.JointData.prismatic(v(localA), v(localB), v(axis));
    const joint = this.physics.world.createImpulseJoint(data, a.body, b.body, true) as RAPIER.RevoluteImpulseJoint;
    joint.setContactsEnabled(false);

    if (jd.limits) {
      const k = jd.kind === "revolute" ? DEG : 1;
      joint.setLimits(jd.limits[0] * k, jd.limits[1] * k);
    }

    joint.configureMotorModel(R.MotorModel.AccelerationBased);
    if (jd.spring) {
      const k = jd.kind === "revolute" ? DEG : 1;
      joint.configureMotorPosition(jd.spring.target * k, jd.spring.stiffness, jd.spring.damping);
    } else if (jd.kind === "revolute" && (jd.friction || jd.pinPreset || jd.detent)) {
      this.physics.mechanisms.addCoulombHinge({
        bodyA: a.body,
        bodyB: b.body,
        joint,
        axisLocalA: axis,
        spec: resolvePinFriction(jd.pinPreset, jd.friction),
        detent: jd.detent,
      });
    } else if (jd.friction) {
      joint.configureMotorVelocity(0, jd.friction);
    }

    if (jd.kind === "prismatic" && jd.guideLengthM) {
      this.physics.mechanisms.addBindingSlider({
        bodyA: a.body,
        bodyB: b.body,
        axisLocalA: axis,
        anchorLocalA: localA,
        guideLengthM: jd.guideLengthM,
        railMu: jd.railMu ?? 0.30,
        preloadNormalN: 0.15,
      });
    }

    this.joints.set(jd.id, { def: jd, joint, a, b, localA, localB, axis });
  }

  private colliderFor(part: PartDef, dynamic: boolean, freeFloorBox = false): RAPIER.ColliderDesc {
    const desc = colliderForShape(this.physics.R, part.shape, freeFloorBox);
    const [ox, oy, oz] = part.offset ?? [0, 0, 0];
    const q = eulerQuat(part.rotation);
    desc.setTranslation(ox, oy, oz).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w });
    if (dynamic) desc.setMass(part.mass ?? 0.02);
    return withMaterial(desc, part.material ?? "plastic");
  }

  private meshFor(part: PartDef): THREE.Mesh {
    const matName = part.material ?? "plastic";
    const isRubber = matName.includes("rubber") || matName.includes("tire");
    const isMetal = matName.includes("metal") || matName.includes("steel");
    const mesh = new THREE.Mesh(
      geometryForShape(part.shape),
      new THREE.MeshStandardMaterial({
        color: part.color,
        roughness: isMetal ? 0.24 : isRubber ? 0.84 : 0.36,
        metalness: isMetal ? 0.85 : 0.02,
        envMapIntensity: isMetal ? 1.1 : isRubber ? 0.22 : 0.48,
      }),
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
