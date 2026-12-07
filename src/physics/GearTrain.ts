import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import type { PhysicsWorld } from "./PhysicsWorld";

const DEG = Math.PI / 180;

export interface GearPairDef {
  id: string;
  bodyA: RAPIER.RigidBody;
  bodyB: RAPIER.RigidBody;
  /** Local rotation axis of gear A (unit vector in bodyA frame). */
  axisA: THREE.Vector3;
  /** Local rotation axis of gear B (unit vector in bodyB frame). */
  axisB: THREE.Vector3;
  /** Tooth count of gear A and gear B (ratio g = -teethA / teethB). */
  teethA: number;
  teethB: number;
  /** Mechanical meshing efficiency in (0, 1], typically 0.93–0.97. */
  efficiency?: number;
  /** Angular inter-tooth deadzone (degrees), typically 1.5–3.5 deg. */
  backlashDeg?: number;
  /** Overload torque on gear B (N·m) above which teeth flex and skip by 1 tooth! */
  skipTorqueNm?: number;
}

export interface GearSkipEvent {
  id: string;
  torqueNm: number;
}

/**
 * Physical gear-mesh constraint coupling two rigid bodies (works for both robot gearboxes
 * and geared mission models).
 *
 * Enforces kinematic ratio: omega_B = g * omega_A (where g = -zA / zB)
 * with realistic meshing efficiency eta, angular backlash deadband, and tooth-skipping
 * under overload torque (emitting an event for procedural audio & telemetry).
 */
export class GearTrainSolver {
  private readonly pairs: {
    def: Required<GearPairDef>;
    ratio: number;
    angleA: number;
    angleB: number;
    toothOffsetRad: number;
    lastTorqueNm: number;
  }[] = [];
  private readonly listeners = new Set<(ev: GearSkipEvent) => void>();
  private readonly unsub: () => void;
  private readonly qA = new THREE.Quaternion();
  private readonly qB = new THREE.Quaternion();
  private readonly wAxA = new THREE.Vector3();
  private readonly wAxB = new THREE.Vector3();

  constructor(physics: PhysicsWorld) {
    this.unsub = physics.addPreStepHook((dt) => this.step(dt));
  }

  addPair(def: GearPairDef) {
    const full: Required<GearPairDef> = {
      efficiency: 0.95,
      backlashDeg: 2.2,
      skipTorqueNm: 0.6,
      ...def,
    };
    this.pairs.push({
      def: full,
      ratio: -(full.teethA / full.teethB),
      angleA: 0,
      angleB: 0,
      toothOffsetRad: 0,
      lastTorqueNm: 0,
    });
  }

  onToothSkip(cb: (ev: GearSkipEvent) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  clear() {
    this.pairs.length = 0;
  }

  dispose() {
    this.unsub();
    this.clear();
    this.listeners.clear();
  }

  private step(dt: number) {
    for (const p of this.pairs) {
      const { bodyA, bodyB, axisA, axisB, efficiency, backlashDeg, skipTorqueNm, teethB } = p.def;
      if (!bodyA.isDynamic() && !bodyB.isDynamic()) continue;

      const qa = bodyA.rotation();
      const qb = bodyB.rotation();
      this.qA.set(qa.x, qa.y, qa.z, qa.w);
      this.qB.set(qb.x, qb.y, qb.z, qb.w);
      this.wAxA.copy(axisA).applyQuaternion(this.qA).normalize();
      this.wAxB.copy(axisB).applyQuaternion(this.qB).normalize();

      const wa = bodyA.angvel();
      const wb = bodyB.angvel();
      const omegaA = wa.x * this.wAxA.x + wa.y * this.wAxA.y + wa.z * this.wAxA.z;
      const omegaB = wb.x * this.wAxB.x + wb.y * this.wAxB.y + wb.z * this.wAxB.z;

      p.angleA += omegaA * dt;
      p.angleB += omegaB * dt;

      // Kinematic phase error with gear ratio g = -zA/zB
      const errPos = p.angleB - (p.ratio * p.angleA + p.toothOffsetRad);
      const errVel = omegaB - p.ratio * omegaA;
      const halfDead = (backlashDeg * DEG) * 0.5;

      if (Math.abs(errPos) <= halfDead) {
        p.lastTorqueNm = 0;
        continue;
      }

      const pen = errPos > 0 ? errPos - halfDead : errPos + halfDead;
      // Effective inverse rotational inertia along each gear's axis
      const ia = bodyA.isDynamic() ? Math.max(1e-6, bodyA.principalInertia().y) : Infinity;
      const ib = bodyB.isDynamic() ? Math.max(1e-6, bodyB.principalInertia().y) : Infinity;
      const invEff = (p.ratio * p.ratio) / ia + 1 / ib;
      if (invEff <= 1e-12) continue;

      // Stabilized Baumgarte + velocity impulse constraint
      const kPos = 0.25 / dt;
      const desiredImpulseB = -(errVel + kPos * pen) / invEff;
      const torqueB = desiredImpulseB / dt;

      // Tooth skipping under overload!
      if (Math.abs(torqueB) > skipTorqueNm) {
        const toothPitchRad = (2 * Math.PI) / teethB;
        p.toothOffsetRad += Math.sign(errPos) * toothPitchRad;
        const clampedImp = Math.sign(desiredImpulseB) * skipTorqueNm * dt;
        this.applyPairImpulses(bodyA, bodyB, this.wAxA, this.wAxB, clampedImp, p.ratio, efficiency);
        p.lastTorqueNm = Math.sign(torqueB) * skipTorqueNm;
        for (const cb of this.listeners) cb({ id: p.def.id, torqueNm: Math.abs(torqueB) });
        continue;
      }

      p.lastTorqueNm = torqueB;
      this.applyPairImpulses(bodyA, bodyB, this.wAxA, this.wAxB, desiredImpulseB, p.ratio, efficiency);
    }
  }

  private applyPairImpulses(
    bodyA: RAPIER.RigidBody,
    bodyB: RAPIER.RigidBody,
    axA: THREE.Vector3,
    axB: THREE.Vector3,
    impB: number,
    ratio: number,
    efficiency: number,
  ) {
    // Power conservation with efficiency loss: |tauA * omegaA| >= |tauB * omegaB|
    const impA = (-impB * ratio) / Math.max(0.5, efficiency);
    if (bodyB.isDynamic()) {
      bodyB.applyTorqueImpulse({ x: axB.x * impB, y: axB.y * impB, z: axB.z * impB }, true);
    }
    if (bodyA.isDynamic()) {
      bodyA.applyTorqueImpulse({ x: axA.x * impA, y: axA.y * impA, z: axA.z * impA }, true);
    }
  }
}
