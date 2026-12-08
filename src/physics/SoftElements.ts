import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import type { PhysicsWorld } from "./PhysicsWorld";

export interface RubberBandConfig {
  id: string;
  bodyA: RAPIER.RigidBody;
  localAnchorA: THREE.Vector3;
  bodyB: RAPIER.RigidBody;
  localAnchorB: THREE.Vector3;
  /** Unstretched rest length, m. Generates zero force when L <= restLengthM (slack!). */
  restLengthM: number;
  /** Linear Hookean stiffness k1, N/m. */
  stiffnessNPerM: number;
  /** Hyperelastic cubic stiffening k3, N/m^3. */
  nonlinearK3?: number;
  /** Hysteresis damping c, N·s/m. */
  dampingNsPerM?: number;
  /** Maximum force clamp for solver stability, N. */
  maxForceN?: number;
  color?: number;
}

export interface RopeConfig {
  id: string;
  /** Number of segments (nodes = segments + 1). */
  segments: number;
  /** Total unstretched length, m. */
  lengthM: number;
  /** Total mass of rope/cable, kg. */
  massKg: number;
  /** Cross-sectional radius, m (e.g. 0.002 m for SPIKE cable, 0.0015 m for LEGO string). */
  radiusM: number;
  /** Bending resistance [0..1]: 0 = limp string, 0.35 = stiff SPIKE PVC cable. */
  bendStiffness: number;
  /** Optional rigid body attachment for start node. */
  startBody?: { body: RAPIER.RigidBody; localAnchor: THREE.Vector3 };
  /** Optional rigid body attachment for end node. */
  endBody?: { body: RAPIER.RigidBody; localAnchor: THREE.Vector3 };
  /** Initial world endpoints if not attached to bodies. */
  startPos: THREE.Vector3;
  endPos: THREE.Vector3;
  color?: number;
}

interface ActiveBand {
  cfg: Required<RubberBandConfig>;
  mesh: THREE.Mesh;
  currentTensionN: number;
}

interface ActiveRope {
  cfg: RopeConfig;
  pos: THREE.Vector3[];
  prev: THREE.Vector3[];
  invMass: number[];
  segLen: number;
  line: THREE.Line;
  positionsBuf: Float32Array;
}

const SOFT_CONSTANTS = {
  xpbdIterations: 6,
  ropeFloorFriction: 0.45,
  ropeAirDamping: 0.996,
  ropeCouplingStiffness: 180,
  bandBaseRadiusM: 0.0018,
} as const;

/**
 * Physically coupled flexible elements:
 * 1. Hyperelastic Rubber Bands (tension-only Mooney–Rivlin spring + damping + volume-preserving stretch visuals)
 * 2. XPBD Ropes, Mission Hoses & SPIKE Cables (distance + bend constraints + floor collision + two-way rigid body coupling)
 */
export class SoftElementsManager {
  readonly group = new THREE.Group();
  private readonly bands: ActiveBand[] = [];
  private readonly ropes: ActiveRope[] = [];
  private readonly unsub: () => void;
  private readonly pA = new THREE.Vector3();
  private readonly pB = new THREE.Vector3();
  private readonly qA = new THREE.Quaternion();
  private readonly qB = new THREE.Quaternion();
  private readonly diff = new THREE.Vector3();
  private readonly dir = new THREE.Vector3();
  private readonly upAxis = new THREE.Vector3(0, 1, 0);

  constructor(physics: PhysicsWorld) {
    this.group.name = "SoftElements";
    this.unsub = physics.addPreStepHook((dt) => this.step(dt));
  }

  addRubberBand(config: RubberBandConfig): string {
    const cfg: Required<RubberBandConfig> = {
      nonlinearK3: 0,
      dampingNsPerM: 0.25,
      maxForceN: 45,
      color: 0xf2cd37,
      ...config,
      localAnchorA: config.localAnchorA.clone(),
      localAnchorB: config.localAnchorB.clone(),
    };
    const geo = new THREE.CylinderGeometry(SOFT_CONSTANTS.bandBaseRadiusM, SOFT_CONSTANTS.bandBaseRadiusM, 1, 8);
    const mat = new THREE.MeshStandardMaterial({ color: cfg.color, roughness: 0.8 });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true;
    this.group.add(mesh);
    this.bands.push({ cfg, mesh, currentTensionN: 0 });
    return cfg.id;
  }

  addRope(cfg: RopeConfig): string {
    const n = Math.max(2, cfg.segments) + 1;
    const pos: THREE.Vector3[] = [];
    const prev: THREE.Vector3[] = [];
    const invMass: number[] = [];
    const nodeMass = Math.max(0.0002, cfg.massKg / n);
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      const p = new THREE.Vector3().lerpVectors(cfg.startPos, cfg.endPos, t);
      pos.push(p);
      prev.push(p.clone());
      invMass.push(1 / nodeMass);
    }
    const positionsBuf = new Float32Array(n * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positionsBuf, 3));
    const mat = new THREE.LineBasicMaterial({ color: cfg.color ?? 0x222222 });
    const line = new THREE.Line(geo, mat);
    line.frustumCulled = false;
    this.group.add(line);
    this.ropes.push({
      cfg,
      pos,
      prev,
      invMass,
      segLen: cfg.lengthM / (n - 1),
      line,
      positionsBuf,
    });
    this.syncVisuals();
    return cfg.id;
  }

  bandTension(id: string): number {
    return this.bands.find((b) => b.cfg.id === id)?.currentTensionN ?? 0;
  }

  /** Sync 3D visual meshes of rubber bands and ropes to current physics positions. */
  syncVisuals() {
    for (const b of this.bands) {
      this.worldAnchor(b.cfg.bodyA, b.cfg.localAnchorA, this.pA);
      this.worldAnchor(b.cfg.bodyB, b.cfg.localAnchorB, this.pB);
      this.diff.subVectors(this.pB, this.pA);
      const len = Math.max(1e-4, this.diff.length());
      b.mesh.position.copy(this.pA).addScaledVector(this.diff, 0.5);
      this.dir.copy(this.diff).divideScalar(len);
      b.mesh.quaternion.setFromUnitVectors(this.upAxis, this.dir);
      // Volume conservation of incompressible elastomer: radius scales with sqrt(L0 / L)
      const stretch = Math.max(1, len / Math.max(1e-4, b.cfg.restLengthM));
      const radialScale = 1 / Math.sqrt(stretch);
      b.mesh.scale.set(radialScale, len, radialScale);
    }

    for (const r of this.ropes) {
      for (let i = 0; i < r.pos.length; i++) {
        r.positionsBuf[i * 3] = r.pos[i].x;
        r.positionsBuf[i * 3 + 1] = r.pos[i].y;
        r.positionsBuf[i * 3 + 2] = r.pos[i].z;
      }
      (r.line.geometry.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
    }
  }

  clear() {
    for (const b of this.bands) {
      b.mesh.geometry.dispose();
      (b.mesh.material as THREE.Material).dispose();
      b.mesh.removeFromParent();
    }
    for (const r of this.ropes) {
      r.line.geometry.dispose();
      (r.line.material as THREE.Material).dispose();
      r.line.removeFromParent();
    }
    this.bands.length = 0;
    this.ropes.length = 0;
  }

  dispose() {
    this.unsub();
    this.clear();
    this.group.removeFromParent();
  }

  private worldAnchor(body: RAPIER.RigidBody, local: THREE.Vector3, out: THREE.Vector3) {
    const t = body.translation();
    const r = body.rotation();
    this.qA.set(r.x, r.y, r.z, r.w);
    out.copy(local).applyQuaternion(this.qA).add(this.pB.set(t.x, t.y, t.z));
  }

  private step(dt: number) {
    this.stepBands(dt);
    this.stepRopes(dt);
  }

  private stepBands(dt: number) {
    for (const b of this.bands) {
      const { bodyA, bodyB, localAnchorA, localAnchorB, restLengthM, stiffnessNPerM, nonlinearK3, dampingNsPerM, maxForceN } = b.cfg;
      const ta = bodyA.translation();
      const ra = bodyA.rotation();
      this.qA.set(ra.x, ra.y, ra.z, ra.w);
      this.pA.copy(localAnchorA).applyQuaternion(this.qA);
      this.pA.x += ta.x;
      this.pA.y += ta.y;
      this.pA.z += ta.z;

      const tb = bodyB.translation();
      const rb = bodyB.rotation();
      this.qB.set(rb.x, rb.y, rb.z, rb.w);
      this.pB.copy(localAnchorB).applyQuaternion(this.qB);
      this.pB.x += tb.x;
      this.pB.y += tb.y;
      this.pB.z += tb.z;

      this.diff.subVectors(this.pB, this.pA);
      const len = this.diff.length();
      if (len <= restLengthM || len < 1e-6) {
        b.currentTensionN = 0;
        continue;
      }

      this.dir.copy(this.diff).divideScalar(len);
      const ext = len - restLengthM;

      const va = bodyA.velocityAtPoint({ x: this.pA.x, y: this.pA.y, z: this.pA.z });
      const vb = bodyB.velocityAtPoint({ x: this.pB.x, y: this.pB.y, z: this.pB.z });
      const relSpeed = (vb.x - va.x) * this.dir.x + (vb.y - va.y) * this.dir.y + (vb.z - va.z) * this.dir.z;

      // Tension-only hyperelastic Mooney–Rivlin force: F = max(0, k1*x + k3*x^3 + c*v)
      const fRaw = stiffnessNPerM * ext + nonlinearK3 * ext * ext * ext + dampingNsPerM * relSpeed;
      const f = Math.max(0, Math.min(maxForceN, fRaw));
      b.currentTensionN = f;

      if (f > 0) {
        const j = f * dt;
        const jx = this.dir.x * j;
        const jy = this.dir.y * j;
        const jz = this.dir.z * j;
        if (bodyA.isDynamic()) {
          bodyA.applyImpulseAtPoint({ x: jx, y: jy, z: jz }, { x: this.pA.x, y: this.pA.y, z: this.pA.z }, true);
        }
        if (bodyB.isDynamic()) {
          bodyB.applyImpulseAtPoint({ x: -jx, y: -jy, z: -jz }, { x: this.pB.x, y: this.pB.y, z: this.pB.z }, true);
        }
      }
    }
  }

  private stepRopes(dt: number) {
    if (!this.ropes.length) return;
    const g = -9.81;
    const C = SOFT_CONSTANTS;
    const dt2 = dt * dt;
    const anchorStart = new THREE.Vector3();
    const anchorEnd = new THREE.Vector3();

    const computeAnchor = (attach: { body: RAPIER.RigidBody; localAnchor: THREE.Vector3 }, out: THREE.Vector3) => {
      const t = attach.body.translation();
      const q = attach.body.rotation();
      this.qA.set(q.x, q.y, q.z, q.w);
      out.copy(attach.localAnchor).applyQuaternion(this.qA);
      out.x += t.x;
      out.y += t.y;
      out.z += t.z;
    };

    for (const r of this.ropes) {
      const n = r.pos.length;
      const floorY = r.cfg.radiusM;
      const hasStart = !!r.cfg.startBody;
      const hasEnd = !!r.cfg.endBody;

      // 1. Sync attached endpoints to current rigid-body world anchors; Verlet-integrate free nodes
      if (hasStart) computeAnchor(r.cfg.startBody!, anchorStart);
      if (hasEnd) computeAnchor(r.cfg.endBody!, anchorEnd);

      for (let i = 0; i < n; i++) {
        if (i === 0 && hasStart) {
          r.prev[0].copy(anchorStart);
          r.pos[0].copy(anchorStart);
          continue;
        }
        if (i === n - 1 && hasEnd) {
          r.prev[n - 1].copy(anchorEnd);
          r.pos[n - 1].copy(anchorEnd);
          continue;
        }
        const p = r.pos[i];
        const pr = r.prev[i];
        const vx = (p.x - pr.x) * C.ropeAirDamping;
        const vy = (p.y - pr.y) * C.ropeAirDamping;
        const vz = (p.z - pr.z) * C.ropeAirDamping;
        pr.copy(p);
        p.x += vx;
        p.y += vy + g * dt2;
        p.z += vz;
      }

      const wStart = hasStart ? (r.cfg.startBody!.body.isDynamic() ? 1 / Math.max(0.01, r.cfg.startBody!.body.mass()) : 0) : r.invMass[0];
      const wEnd = hasEnd ? (r.cfg.endBody!.body.isDynamic() ? 1 / Math.max(0.01, r.cfg.endBody!.body.mass()) : 0) : r.invMass[n - 1];

      // 2. XPBD distance + bending constraints + floor collision (letting attached dynamic endpoints move by their real invMass!)
      for (let iter = 0; iter < C.xpbdIterations; iter++) {
        for (let i = 0; i < n - 1; i++) {
          const a = r.pos[i];
          const b = r.pos[i + 1];
          this.diff.subVectors(b, a);
          const d = this.diff.length();
          if (d < 1e-7) continue;
          const err = (d - r.segLen) / d;
          const w0 = i === 0 ? wStart : r.invMass[i];
          const w1 = i + 1 === n - 1 ? wEnd : r.invMass[i + 1];
          const wSum = w0 + w1;
          if (wSum <= 0) continue;
          a.addScaledVector(this.diff, err * (w0 / wSum));
          b.addScaledVector(this.diff, -err * (w1 / wSum));
        }

        if (r.cfg.bendStiffness > 0.01) {
          const rest2 = r.segLen * 2;
          const kBend = r.cfg.bendStiffness * 0.25;
          for (let i = 0; i < n - 2; i++) {
            const a = r.pos[i];
            const b = r.pos[i + 2];
            this.diff.subVectors(b, a);
            const d = this.diff.length();
            if (d < 1e-7 || d >= rest2) continue;
            const err = ((d - rest2) / d) * kBend;
            const w0 = i === 0 ? wStart : 0.5;
            const w2 = i + 2 === n - 1 ? wEnd : 0.5;
            const wSum = w0 + w2;
            if (wSum <= 0) continue;
            a.addScaledVector(this.diff, err * (w0 / wSum));
            b.addScaledVector(this.diff, -err * (w2 / wSum));
          }
        }

        for (let i = 0; i < n; i++) {
          if (r.pos[i].y < floorY) {
            r.pos[i].y = floorY;
            r.prev[i].x += (r.pos[i].x - r.prev[i].x) * C.ropeFloorFriction;
            r.prev[i].z += (r.pos[i].z - r.prev[i].z) * C.ropeFloorFriction;
          }
        }
      }

      // 3. True two-way unilateral tension transfer onto attached rigid bodies (Newton's 3rd Law)
      if (hasStart && hasEnd) {
        this.diff.subVectors(anchorEnd, anchorStart);
        const span = this.diff.length();
        if (span > r.cfg.lengthM && span > 1e-6) {
          const ext = span - r.cfg.lengthM;
          this.dir.copy(this.diff).divideScalar(span);
          const va = r.cfg.startBody!.body.velocityAtPoint({ x: anchorStart.x, y: anchorStart.y, z: anchorStart.z });
          const vb = r.cfg.endBody!.body.velocityAtPoint({ x: anchorEnd.x, y: anchorEnd.y, z: anchorEnd.z });
          const relSpeed = (vb.x - va.x) * this.dir.x + (vb.y - va.y) * this.dir.y + (vb.z - va.z) * this.dir.z;
          // Stiff unilateral rope tension F = max(0, k * ext + c * v_rel)
          const fTension = Math.max(0, Math.min(35, ext * 420 + relSpeed * 3.5));
          if (fTension > 0) {
            const j = fTension * dt;
            const jx = this.dir.x * j;
            const jy = this.dir.y * j;
            const jz = this.dir.z * j;
            if (r.cfg.startBody!.body.isDynamic()) {
              r.cfg.startBody!.body.applyImpulseAtPoint({ x: jx, y: jy, z: jz }, { x: anchorStart.x, y: anchorStart.y, z: anchorStart.z }, true);
            }
            if (r.cfg.endBody!.body.isDynamic()) {
              r.cfg.endBody!.body.applyImpulseAtPoint({ x: -jx, y: -jy, z: -jz }, { x: anchorEnd.x, y: anchorEnd.y, z: anchorEnd.z }, true);
            }
          }
        }
      }

      // Snap visual endpoints cleanly to their anchors after force transfer
      if (hasStart) r.pos[0].copy(anchorStart);
      if (hasEnd) r.pos[n - 1].copy(anchorEnd);
    }
  }
}
