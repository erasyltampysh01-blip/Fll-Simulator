import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import type { PhysicsWorld, ContactForceRecord } from "./PhysicsWorld";
import { PIN_FRICTION_SPECS, type PinFrictionPreset, type PinFrictionSpec } from "./partPhysics";

const DEG = Math.PI / 180;

/**
 * Physical constants for articulated LEGO mechanism friction, binding & detents (SI units).
 */
export const MECHANISM_CONSTANTS = {
  /** Angular speed smoothing width for Coulomb tanh(w / wEps), rad/s. */
  coulombSmoothRadPerSec: 0.06,
  /** Linear speed smoothing width for slider Coulomb friction tanh(v / vEps), m/s. */
  sliderSmoothMps: 0.008,
  /** Minimum relative speed below which a purely friction-damped hinge snaps cleanly to rest, rad/s. */
  stictionLockRadPerSec: 0.04,
  /** Maximum fraction of relative momentum removed per step (strict passivity). */
  maxPassivityFraction: 0.9,
} as const;

export interface CoulombHingeConfig {
  bodyA: RAPIER.RigidBody;
  bodyB: RAPIER.RigidBody;
  /** Optional Rapier revolute joint for true implicit constraint-level Coulomb–Stribeck stiction. */
  joint?: RAPIER.RevoluteImpulseJoint;
  /** Local hinge axis in bodyA frame (unit vector). */
  axisLocalA: THREE.Vector3;
  /** Either a LEGO pin preset or custom Coulomb–Stribeck parameters. */
  spec: PinFrictionSpec;
  /** Optional mechanical detent / ratchet / toggle profile along hinge angle (deg). */
  detent?: DetentProfile;
}

export type DetentProfile =
  | { kind: "stops"; anglesDeg: number[]; strengthNm: number; widthDeg: number }
  | { kind: "ratchet"; direction: 1 | -1; stepDeg: number; clickTorqueNm: number; blockTorqueNm: number }
  | { kind: "toggle"; centerDeg: number; barrierTorqueNm: number; spanDeg: number };

export interface BindingSliderConfig {
  bodyA: RAPIER.RigidBody;
  bodyB: RAPIER.RigidBody;
  /** Local slide axis in bodyA frame (unit vector). */
  axisLocalA: THREE.Vector3;
  /** Anchor point in bodyA frame (center of the guide rail). */
  anchorLocalA: THREE.Vector3;
  /** Length of the sliding guide / sleeve along the rail (m). Shorter = jams easier! */
  guideLengthM: number;
  /** Rail plastic-on-plastic friction coefficient mu_rail (typically 0.25–0.38). */
  railMu: number;
  /** Baseline rail drag normal force (N) from brick weight / clip preload. */
  preloadNormalN: number;
}

/**
 * Unified runtime controller for realistic LEGO mechanisms:
 * 1. Coulomb–Stribeck hinge friction (holds levers still against gravity, stops spinners dead!)
 * 2. Cam detents, snap-in stops, over-center toggles & one-way ratchets
 * 3. Prismatic slider Drawer Binding (off-axis pushes create jamming moment M = F * e!)
 */
export class MechanismController {
  private readonly hinges: {
    cfg: CoulombHingeConfig;
    startRelQ: THREE.Quaternion;
    angleDeg: number;
    rawPrev: number;
    lastDetentIdx: number;
    stuck: boolean;
    holdAngleRad: number;
  }[] = [];

  private readonly sliders: {
    cfg: BindingSliderConfig;
    collidersB: Set<number>;
    eccentricTorqueNm: number;
    perpNormalN: number;
    isBound: boolean;
  }[] = [];

  private readonly clickListeners = new Set<(kind: "detent" | "ratchet" | "bind", intensity: number) => void>();
  private readonly unsubPre: () => void;
  private readonly unsubContact: () => void;

  private readonly qA = new THREE.Quaternion();
  private readonly qB = new THREE.Quaternion();
  private readonly qRel = new THREE.Quaternion();
  private readonly axisW = new THREE.Vector3();

  constructor(private readonly physics: PhysicsWorld) {
    this.unsubPre = physics.addPreStepHook((dt) => this.step(dt));
    this.unsubContact = physics.onContactForce((ev) => this.onContact(ev));
  }

  addCoulombHinge(cfg: CoulombHingeConfig) {
    const qa = cfg.bodyA.rotation();
    const qb = cfg.bodyB.rotation();
    const startRelQ = new THREE.Quaternion(qa.x, qa.y, qa.z, qa.w)
      .invert()
      .multiply(new THREE.Quaternion(qb.x, qb.y, qb.z, qb.w));
    if (cfg.joint) {
      // Configure Rapier's implicit ForceBased motor for true stick-slip Coulomb–Stribeck stiction!
      cfg.joint.configureMotorModel(this.physics.R.MotorModel.ForceBased);
      cfg.joint.configureMotorPosition(0, 60.0, 4.0);
      cfg.joint.setMotorMaxForce(cfg.spec.staticTorqueNm);
    }
    this.hinges.push({
      cfg: { ...cfg, axisLocalA: cfg.axisLocalA.clone().normalize() },
      startRelQ,
      angleDeg: 0,
      rawPrev: 0,
      lastDetentIdx: -1,
      stuck: true,
      holdAngleRad: 0,
    });
  }

  addBindingSlider(cfg: BindingSliderConfig) {
    const collidersB = new Set<number>();
    for (let i = 0; i < cfg.bodyB.numColliders(); i++) {
      collidersB.add(cfg.bodyB.collider(i).handle);
    }
    this.sliders.push({
      cfg: {
        ...cfg,
        axisLocalA: cfg.axisLocalA.clone().normalize(),
        anchorLocalA: cfg.anchorLocalA.clone(),
      },
      collidersB,
      eccentricTorqueNm: 0,
      perpNormalN: 0,
      isBound: false,
    });
  }

  onMechanismEvent(cb: (kind: "detent" | "ratchet" | "bind", intensity: number) => void): () => void {
    this.clickListeners.add(cb);
    return () => this.clickListeners.delete(cb);
  }

  /** True if any registered binding slider is currently jammed from off-center pushing. */
  get anySliderBound(): boolean {
    return this.sliders.some((s) => s.isBound);
  }

  resetState() {
    for (const h of this.hinges) {
      h.angleDeg = 0;
      h.rawPrev = 0;
      h.lastDetentIdx = -1;
      h.stuck = true;
      h.holdAngleRad = 0;
      if (h.cfg.joint) {
        h.cfg.joint.configureMotorPosition(0, 60.0, 4.0);
        h.cfg.joint.setMotorMaxForce(h.cfg.spec.staticTorqueNm);
      }
    }
    for (const s of this.sliders) {
      s.eccentricTorqueNm = 0;
      s.perpNormalN = 0;
      s.isBound = false;
    }
  }

  clear() {
    this.hinges.length = 0;
    this.sliders.length = 0;
  }

  dispose() {
    this.unsubPre();
    this.unsubContact();
    this.clear();
    this.clickListeners.clear();
  }

  private onContact(ev: ContactForceRecord) {
    if (!this.sliders.length) return;
    for (const s of this.sliders) {
      const hit1 = s.collidersB.has(ev.collider1);
      const hit2 = s.collidersB.has(ev.collider2);
      if (!hit1 && !hit2) continue;

      const otherHandle = hit1 ? ev.collider2 : ev.collider1;
      if (otherHandle === this.physics.ground.handle) continue;

      const qa = s.cfg.bodyA.rotation();
      this.qA.set(qa.x, qa.y, qa.z, qa.w);
      this.axisW.copy(s.cfg.axisLocalA).applyQuaternion(this.qA).normalize();

      const f = ev.totalForce;
      const fAlong = f.x * this.axisW.x + f.y * this.axisW.y + f.z * this.axisW.z;
      const fxPerp = f.x - fAlong * this.axisW.x;
      const fyPerp = f.y - fAlong * this.axisW.y;
      const fzPerp = f.z - fAlong * this.axisW.z;
      s.perpNormalN += Math.hypot(fxPerp, fyPerp, fzPerp);

      // Estimate eccentricity from the colliding object's center relative to slider CoM perpendicular to slide axis
      const otherCol = this.physics.world.getCollider(otherHandle);
      if (otherCol) {
        const ptOther = otherCol.translation();
        const comB = s.cfg.bodyB.worldCom();
        const rx = ptOther.x - comB.x;
        const ry = ptOther.y - comB.y;
        const rz = ptOther.z - comB.z;
        const rDotA = rx * this.axisW.x + ry * this.axisW.y + rz * this.axisW.z;
        const ePerp = Math.hypot(rx - rDotA * this.axisW.x, ry - rDotA * this.axisW.y, rz - rDotA * this.axisW.z);
        s.eccentricTorqueNm += Math.abs(fAlong) * ePerp;
      }
    }
  }

  private step(dt: number) {
    this.stepHinges(dt);
    this.stepSliders(dt);
  }

  private stepHinges(dt: number) {
    const C = MECHANISM_CONSTANTS;
    for (const h of this.hinges) {
      const { bodyA, bodyB, axisLocalA, spec, detent } = h.cfg;
      if (!bodyB.isDynamic() || (bodyB.isSleeping() && !bodyA.isDynamic())) continue;

      const qa = bodyA.rotation();
      const qb = bodyB.rotation();
      this.qA.set(qa.x, qa.y, qa.z, qa.w);
      this.qB.set(qb.x, qb.y, qb.z, qb.w);
      this.axisW.copy(axisLocalA).applyQuaternion(this.qA).normalize();

      // Update unwrapped hinge angle (degrees)
      this.qRel.copy(this.qA).invert().multiply(this.qB);
      const qFromStart = h.startRelQ.clone().invert().multiply(this.qRel);
      const s = qFromStart.x * axisLocalA.x + qFromStart.y * axisLocalA.y + qFromStart.z * axisLocalA.z;
      const raw = 2 * Math.atan2(s, qFromStart.w);
      let dRaw = raw - h.rawPrev;
      if (dRaw > Math.PI) dRaw -= 2 * Math.PI;
      if (dRaw < -Math.PI) dRaw += 2 * Math.PI;
      h.rawPrev = raw;
      h.angleDeg += dRaw / DEG;

      const wa = bodyA.angvel();
      const wb = bodyB.angvel();
      const relW = (wb.x - wa.x) * this.axisW.x + (wb.y - wa.y) * this.axisW.y + (wb.z - wa.z) * this.axisW.z;

      // Effective rotational inertia about the hinge axis for passivity clamping
      const ib = bodyB.principalInertia();
      const iEff = Math.max(1e-6, (ib.x + ib.y + ib.z) / 3);

      // 1. Coulomb + Stribeck friction torque
      let tau = 0;
      const stribeck =
        spec.kineticTorqueNm +
        (spec.staticTorqueNm - spec.kineticTorqueNm) * Math.exp(-((relW / spec.stribeckSpeedRadPerSec) ** 2));

      if (h.cfg.joint) {
        // True stick-slip Coulomb–Stribeck state machine inside Rapier's implicit ForceBased motor:
        // - STUCK: holds exact resting angle with static torque cap tau_s (0° creep under gravity!)
        // - SLIPPING: switches to velocity brake with Stribeck kinetic torque cap tau_k until stopped!
        const angleRad = h.angleDeg * DEG;
        if (h.stuck) {
          if (Math.abs(relW) > 0.18 || Math.abs(angleRad - h.holdAngleRad) > 0.04) {
            h.stuck = false;
            h.cfg.joint.configureMotorVelocity(0, 8.0);
            h.cfg.joint.setMotorMaxForce(stribeck + spec.viscousDamping * Math.abs(relW));
          } else {
            h.cfg.joint.configureMotorPosition(h.holdAngleRad, 60.0, 4.0);
            h.cfg.joint.setMotorMaxForce(spec.staticTorqueNm);
          }
        } else {
          if (Math.abs(relW) < 0.04) {
            h.stuck = true;
            h.holdAngleRad = angleRad;
            h.cfg.joint.configureMotorPosition(h.holdAngleRad, 60.0, 4.0);
            h.cfg.joint.setMotorMaxForce(spec.staticTorqueNm);
          } else {
            h.cfg.joint.configureMotorVelocity(0, 8.0);
            h.cfg.joint.setMotorMaxForce(stribeck + spec.viscousDamping * Math.abs(relW));
          }
        }
      } else if (Math.abs(relW) > 1e-5) {
        let tauF = -(stribeck * Math.tanh(relW / C.coulombSmoothRadPerSec) + spec.viscousDamping * relW);
        const maxPassiveTau = (iEff * Math.abs(relW) * C.maxPassivityFraction) / dt;
        if (Math.abs(tauF) > maxPassiveTau) tauF = Math.sign(tauF) * maxPassiveTau;
        tau += tauF;
      }

      // 2. Optional detent / ratchet / over-center toggle torque
      if (detent) {
        tau += this.evalDetent(detent, h, relW);
      }

      if (tau !== 0) {
        const imp = tau * dt;
        bodyB.applyTorqueImpulse({ x: this.axisW.x * imp, y: this.axisW.y * imp, z: this.axisW.z * imp }, false);
        if (bodyA.isDynamic()) {
          bodyA.applyTorqueImpulse({ x: -this.axisW.x * imp, y: -this.axisW.y * imp, z: -this.axisW.z * imp }, false);
        }
      }
    }
  }

  private evalDetent(
    detent: DetentProfile,
    h: { angleDeg: number; lastDetentIdx: number },
    relW: number,
  ): number {
    if (detent.kind === "stops") {
      let tau = 0;
      let nearestIdx = -1;
      for (let i = 0; i < detent.anglesDeg.length; i++) {
        const diff = h.angleDeg - detent.anglesDeg[i];
        if (Math.abs(diff) < detent.widthDeg) {
          nearestIdx = i;
          // Smooth potential well U = -A * cos(pi * diff / width) -> tau = -dU/dtheta
          tau -= detent.strengthNm * Math.sin((Math.PI * diff) / detent.widthDeg);
        }
      }
      if (nearestIdx !== -1 && nearestIdx !== h.lastDetentIdx) {
        h.lastDetentIdx = nearestIdx;
        for (const cb of this.clickListeners) cb("detent", Math.min(1, detent.strengthNm * 20));
      } else if (nearestIdx === -1) {
        h.lastDetentIdx = -1;
      }
      return tau;
    }

    if (detent.kind === "ratchet") {
      // One-way pawl: clicks forward in `direction`, strongly blocks reverse motion!
      const toothIdx = Math.floor(h.angleDeg / detent.stepDeg);
      if (toothIdx !== h.lastDetentIdx) {
        if (h.lastDetentIdx !== -1) {
          for (const cb of this.clickListeners) cb("ratchet", 0.7);
        }
        h.lastDetentIdx = toothIdx;
      }
      if (relW * detent.direction < -0.01) {
        return detent.direction * detent.blockTorqueNm;
      }
      const phase = (((h.angleDeg % detent.stepDeg) + detent.stepDeg) % detent.stepDeg) / detent.stepDeg;
      return -detent.direction * detent.clickTorqueNm * Math.sin(phase * 2 * Math.PI);
    }

    // Over-center toggle: pushes away from `centerDeg` toward ±spanDeg
    const diff = h.angleDeg - detent.centerDeg;
    if (Math.abs(diff) < detent.spanDeg) {
      return detent.barrierTorqueNm * Math.sin((Math.PI * diff) / detent.spanDeg);
    }
    return 0;
  }

  private stepSliders(dt: number) {
    const C = MECHANISM_CONSTANTS;
    for (const s of this.sliders) {
      const { bodyA, bodyB, axisLocalA, guideLengthM, railMu, preloadNormalN } = s.cfg;
      if (!bodyB.isDynamic()) continue;

      const qa = bodyA.rotation();
      this.qA.set(qa.x, qa.y, qa.z, qa.w);
      this.axisW.copy(axisLocalA).applyQuaternion(this.qA).normalize();

      const va = bodyA.linvel();
      const vb = bodyB.linvel();
      const relV = (vb.x - va.x) * this.axisW.x + (vb.y - va.y) * this.axisW.y + (vb.z - va.z) * this.axisW.z;

      // Drawer-binding equation: N_bind = 2 * |M_eccentric| / L_guide
      const nGravity = bodyB.mass() * 9.81 * Math.sqrt(Math.max(0, 1 - this.axisW.y * this.axisW.y));
      const nBind = (2 * s.eccentricTorqueNm) / Math.max(0.008, guideLengthM);
      const totalNormal = preloadNormalN + nGravity + s.perpNormalN + nBind;
      const frictionForce = railMu * totalNormal;

      // Detect self-locking jam condition
      const wasBound = s.isBound;
      s.isBound = nBind > 1.5 * Math.max(0.2, nGravity + preloadNormalN) && frictionForce > 1.2;
      if (s.isBound && !wasBound) {
        for (const cb of this.clickListeners) cb("bind", Math.min(1, frictionForce / 10));
      }

      if (Math.abs(relV) > 1e-5) {
        const mass = bodyB.mass();
        const fApply = frictionForce * Math.tanh(relV / C.sliderSmoothMps);
        const maxPassiveJ = mass * Math.abs(relV) * C.maxPassivityFraction;
        const j = -Math.sign(relV) * Math.min(Math.abs(fApply) * dt, maxPassiveJ);
        bodyB.applyImpulse({ x: this.axisW.x * j, y: this.axisW.y * j, z: this.axisW.z * j }, false);
        if (bodyA.isDynamic()) {
          bodyA.applyImpulse({ x: -this.axisW.x * j, y: -this.axisW.y * j, z: -this.axisW.z * j }, false);
        }
      } else if (s.isBound) {
        // Under jam at near-zero speed, zero residual creep velocity along rail
        const jStop = -relV * bodyB.mass();
        bodyB.applyImpulse({ x: this.axisW.x * jStop, y: this.axisW.y * jStop, z: this.axisW.z * jStop }, false);
      }

      // Decay per-step contact accumulators for next step
      s.eccentricTorqueNm *= 0.25;
      s.perpNormalN *= 0.25;
    }
  }
}

/**
 * Helper to derive a calibrated PinFrictionSpec from a legacy scalar friction value (0..10)
 * or explicit preset name.
 */
export function resolvePinFriction(preset?: PinFrictionPreset, legacyScalar?: number): PinFrictionSpec {
  if (preset) return PIN_FRICTION_SPECS[preset];
  const f = legacyScalar ?? 1.0;
  if (f <= 0.05) return { staticTorqueNm: 0, kineticTorqueNm: 0, stribeckSpeedRadPerSec: 0.3, viscousDamping: 0 };
  // Calibrated so legacy friction=1.0 stops a 90g LEGO spinner cleanly within ~1.5-2.5s
  // while still turning easily (>45 deg) when hit by the robot!
  const tauK = 0.0022 * f;
  const tauS = tauK * 1.45;
  return {
    staticTorqueNm: tauS,
    kineticTorqueNm: tauK,
    stribeckSpeedRadPerSec: 0.45,
    viscousDamping: 0.00025 * f,
  };
}
