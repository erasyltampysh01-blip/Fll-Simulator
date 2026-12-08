import RAPIER from "@dimforge/rapier3d-compat";
import * as THREE from "three";
import { MAT, TABLE_MARGIN } from "../field/dimensions";
import { wallBoxes } from "../field/Field";
import { withMaterial, type MaterialName } from "./materials";
import { GROUPS } from "./shapes";
import { SeededRNG } from "./rng";
import { applySurfaceResistances, type BodySurfaceMeta, type GroundSupportLoad } from "./surfaceFriction";
import { FieldSurface } from "./FieldSurface";
import { DualLockManager } from "./DualLock";
import { MechanismController } from "./Mechanisms";
import { GearTrainSolver } from "./GearTrain";
import { SoftElementsManager } from "./SoftElements";

export type Rapier = typeof RAPIER;

/**
 * Central solver configuration — zero magic numbers scattered through physics files.
 * - Rigid-body integration runs at 240 Hz.
 * - Electromechanical & tire substepper runs at 960 Hz (4 substeps per rigid-body step).
 * - Higher solver iterations (12) eliminate spongy stacks & articulated joint drift.
 */
export const SOLVER_CONFIG = {
  dt: 1 / 240,
  electromechSubsteps: 4,
  maxStepsPerFrame: 16,
  /** Typical object scale (10 cm) so Rapier scales penetration/sleep tolerances for LEGO. */
  lengthUnit: 0.1,
  numSolverIterations: 14,
  numInternalPgsIterations: 4,
  maxCcdSubsteps: 4,
  /** Tiny contact skin (0.4 mm) eliminates visual interpenetration during hard pushes. */
  contactSkin: 0.0004,
  gravity: -9.81,
  /** Minimum contact force (N) to trigger a contact force event (5 mN catches even 1 g LEGO pieces). */
  contactForceThresholdN: 0.005,
} as const;

/** Physics runs at a fixed 240 Hz, whatever the screen refresh rate. */
export const PHYSICS_DT = SOLVER_CONFIG.dt;
/** At most this many steps per rendered frame (≈ 67 ms of simulated time). */
export const MAX_STEPS_PER_FRAME = SOLVER_CONFIG.maxStepsPerFrame;

export interface ContactForceRecord {
  collider1: number;
  collider2: number;
  totalForce: { x: number; y: number; z: number };
  totalForceMagnitude: number;
  maxForceDirection: { x: number; y: number; z: number };
  maxForceMagnitude: number;
}

export type ContactForceListener = (ev: ContactForceRecord) => void;
export type PhysicsStepHook = (dt: number) => void;

interface Tracked {
  body: RAPIER.RigidBody;
  object: THREE.Object3D;
  prevPos: THREE.Vector3;
  prevRot: THREE.Quaternion;
  curPos: THREE.Vector3;
  curRot: THREE.Quaternion;
  /** True once a sleeping or fixed body has already been synced to its Three.js transform. */
  settled: boolean;
}

export class PhysicsWorld {
  readonly world: RAPIER.World;
  readonly eventQueue: RAPIER.EventQueue;
  readonly ground: RAPIER.Collider;
  readonly wallColliders: RAPIER.Collider[] = [];
  /** Deterministic PRNG for this physics world (reseeded on reset / condition change). */
  readonly rng: SeededRNG;
  /** Spatial physical model of the FLL table surface (vinyl mat vs bare wood, gloss, micro-waves). */
  readonly surface = new FieldSurface();
  /** Breakaway 3M Dual Lock fastener manager for mission bases. */
  readonly dualLock: DualLockManager;
  /** Coulomb–Stribeck hinges, detents/ratchets & drawer-binding sliders. */
  readonly mechanisms: MechanismController;
  /** Physical gear-mesh constraint solver with efficiency, backlash & tooth-skipping. */
  readonly gears: GearTrainSolver;
  /** Flexible elements: hyperelastic rubber bands & XPBD ropes/hoses/cables. */
  readonly soft: SoftElementsManager;
  /** Colour of each model collider (hex), so the colour sensor can see objects. */
  readonly colliderColor = new Map<number, number>();
  /** Physical material tag for every registered collider (for pairwise tribology & audio). */
  readonly colliderMaterial = new Map<number, MaterialName>();
  /** Surface resistance metadata for dynamic rigid bodies. */
  readonly bodySurfaceMeta = new Map<number, BodySurfaceMeta>();
  /** Contact forces reported during the most recent physics step. */
  readonly lastContactForces: ContactForceRecord[] = [];
  /** Per-body vertical support normal load from floor/stack contacts (for limit-surface pushing friction). */
  private readonly bodyNormalLoads = new Map<number, GroundSupportLoad>();
  private readonly contactListeners = new Set<ContactForceListener>();
  private readonly preStepHooks = new Set<PhysicsStepHook>();
  private readonly postStepHooks = new Set<PhysicsStepHook>();
  private tracked: Tracked[] = [];
  private accumulator = 0;
  /** Smooth drawing between physics steps. Off: draw the exact physics state. */
  interpolation = true;

  private constructor(readonly R: Rapier, seed = 2026) {
    this.rng = new SeededRNG(seed);
    this.world = new R.World({ x: 0, y: SOLVER_CONFIG.gravity, z: 0 });
    this.world.timestep = SOLVER_CONFIG.dt;
    this.world.lengthUnit = SOLVER_CONFIG.lengthUnit;
    this.world.numSolverIterations = SOLVER_CONFIG.numSolverIterations;
    this.world.numInternalPgsIterations = SOLVER_CONFIG.numInternalPgsIterations;
    this.world.maxCcdSubsteps = SOLVER_CONFIG.maxCcdSubsteps;
    this.eventQueue = new R.EventQueue(true);
    this.dualLock = new DualLockManager(this);
    this.mechanisms = new MechanismController(this);
    this.gears = new GearTrainSolver(this);
    this.soft = new SoftElementsManager(this);

    const groundBody = this.world.createRigidBody(R.RigidBodyDesc.fixed());
    this.ground = this.world.createCollider(
      withMaterial(
        R.ColliderDesc.cuboid(MAT.length / 2 + TABLE_MARGIN, 0.02, MAT.width / 2 + TABLE_MARGIN)
          .setTranslation(0, -0.02, 0)
          .setCollisionGroups(GROUPS.ground)
          .setRestitutionCombineRule(R.CoefficientCombineRule.Max)
          .setActiveEvents(R.ActiveEvents.CONTACT_FORCE_EVENTS)
          .setContactForceEventThreshold(SOLVER_CONFIG.contactForceThresholdN),
        "mat",
      ),
      groundBody,
    );
    this.colliderMaterial.set(this.ground.handle, "vinyl_mat_matte");

    for (const w of wallBoxes()) {
      const body = this.world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(w.x, w.y, w.z));
      const col = this.world.createCollider(
        withMaterial(
          R.ColliderDesc.cuboid(w.sx / 2, w.sy / 2, w.sz / 2)
            .setActiveEvents(R.ActiveEvents.CONTACT_FORCE_EVENTS)
            .setContactForceEventThreshold(SOLVER_CONFIG.contactForceThresholdN),
          "wall",
        ),
        body,
      );
      this.colliderMaterial.set(col.handle, "border_wall_wood");
      this.wallColliders.push(col);
    }
  }

  private static ready: Promise<void> | null = null;

  static async create(seed = 2026): Promise<PhysicsWorld> {
    PhysicsWorld.ready ??= RAPIER.init();
    await PhysicsWorld.ready;
    return new PhysicsWorld(RAPIER, seed);
  }

  /** Register a collider's physical material and enable contact force reporting on it. */
  registerCollider(col: RAPIER.Collider, material: MaterialName, reportForces = true) {
    this.colliderMaterial.set(col.handle, material);
    if (reportForces) {
      col.setActiveEvents(this.R.ActiveEvents.CONTACT_FORCE_EVENTS);
      col.setContactForceEventThreshold(SOLVER_CONFIG.contactForceThresholdN);
    }
  }

  /** Register a dynamic rigid body for physical rolling/spin friction & light-part aero drag. */
  registerDynamicSurface(body: RAPIER.RigidBody, meta: BodySurfaceMeta) {
    this.bodySurfaceMeta.set(body.handle, meta);
  }

  unregisterBody(body: RAPIER.RigidBody) {
    this.bodySurfaceMeta.delete(body.handle);
    this.bodyNormalLoads.delete(body.handle);
    for (let i = 0; i < body.numColliders(); i++) {
      const h = body.collider(i).handle;
      this.colliderColor.delete(h);
      this.colliderMaterial.delete(h);
    }
  }

  onContactForce(listener: ContactForceListener): () => void {
    this.contactListeners.add(listener);
    return () => this.contactListeners.delete(listener);
  }

  addPreStepHook(hook: PhysicsStepHook): () => void {
    this.preStepHooks.add(hook);
    return () => this.preStepHooks.delete(hook);
  }

  addPostStepHook(hook: PhysicsStepHook): () => void {
    this.postStepHooks.add(hook);
    return () => this.postStepHooks.delete(hook);
  }

  /** Free the WebAssembly memory of a world that is no longer used (tests). */
  dispose() {
    this.tracked = [];
    this.contactListeners.clear();
    this.preStepHooks.clear();
    this.postStepHooks.clear();
    this.bodySurfaceMeta.clear();
    this.bodyNormalLoads.clear();
    this.colliderColor.clear();
    this.colliderMaterial.clear();
    this.soft.dispose();
    this.gears.dispose();
    this.mechanisms.dispose();
    this.dualLock.dispose();
    this.eventQueue.free();
    this.world.free();
  }

  /** Make `object` follow `body` on screen, smoothly interpolated between physics steps. */
  track(body: RAPIER.RigidBody, object: THREE.Object3D) {
    const t: Tracked = {
      body,
      object,
      prevPos: new THREE.Vector3(),
      prevRot: new THREE.Quaternion(),
      curPos: new THREE.Vector3(),
      curRot: new THREE.Quaternion(),
      settled: false,
    };
    this.tracked.push(t);
    this.snap(t);
  }

  /** True if any dynamic tracked body (other than a fixed/sleeping one) is currently moving. */
  hasMovingDynamicBodies(): boolean {
    for (const t of this.tracked) {
      if (t.body.isDynamic() && !t.body.isSleeping()) {
        const v = t.body.linvel();
        const w = t.body.angvel();
        if (v.x * v.x + v.y * v.y + v.z * v.z > 1e-5 || w.x * w.x + w.y * w.y + w.z * w.z > 1e-4) {
          return true;
        }
      }
    }
    return false;
  }

  /** Stop drawing `body` (it is about to be removed). */
  untrack(body: RAPIER.RigidBody) {
    this.tracked = this.tracked.filter((t) => t.body !== body);
  }

  /** Call after teleporting bodies (reset) so they don't visibly slide to the new spot. */
  snapAll() {
    for (const t of this.tracked) this.snap(t);
  }

  /**
   * Advance by real elapsed time in fixed steps. `beforeStep` / `afterStep` run around
   * every physics step (robot drive, sensors, programs).
   */
  advance(frameSeconds: number, beforeStep: (dt: number) => void, afterStep: (dt: number) => void) {
    this.accumulator += frameSeconds;
    let steps = 0;
    while (this.accumulator >= PHYSICS_DT && steps < MAX_STEPS_PER_FRAME) {
      for (const t of this.tracked) {
        if (t.settled && (t.body.isFixed() || t.body.isSleeping())) continue;
        t.prevPos.copy(t.curPos);
        t.prevRot.copy(t.curRot);
      }
      beforeStep(PHYSICS_DT);
      this.step();
      afterStep(PHYSICS_DT);
      for (const t of this.tracked) {
        if (t.body.isFixed() || t.body.isSleeping()) {
          if (!t.settled) {
            this.read(t);
            t.prevPos.copy(t.curPos);
            t.prevRot.copy(t.curRot);
            t.object.position.copy(t.curPos);
            t.object.quaternion.copy(t.curRot);
            t.settled = true;
          }
          continue;
        }
        t.settled = false;
        this.read(t);
      }
      this.accumulator -= PHYSICS_DT;
      steps++;
    }
    if (steps === MAX_STEPS_PER_FRAME) this.accumulator = Math.min(this.accumulator, PHYSICS_DT);
    this.interpolate(this.interpolation ? this.accumulator / PHYSICS_DT : 1);
  }

  /**
   * advance(), but `afterStep` may return a promise (a robot program woke up): the
   * next step waits for it, so a program reacts in the very next physics step.
   */
  async advanceAsync(
    frameSeconds: number,
    beforeStep: (dt: number) => void,
    afterStep: (dt: number) => Promise<void> | void,
  ) {
    this.accumulator += frameSeconds;
    let steps = 0;
    while (this.accumulator >= PHYSICS_DT && steps < MAX_STEPS_PER_FRAME) {
      for (const t of this.tracked) {
        if (t.settled && (t.body.isFixed() || t.body.isSleeping())) continue;
        t.prevPos.copy(t.curPos);
        t.prevRot.copy(t.curRot);
      }
      beforeStep(PHYSICS_DT);
      this.step();
      const wait = afterStep(PHYSICS_DT);
      for (const t of this.tracked) {
        if (t.body.isFixed() || t.body.isSleeping()) {
          if (!t.settled) {
            this.read(t);
            t.prevPos.copy(t.curPos);
            t.prevRot.copy(t.curRot);
            t.object.position.copy(t.curPos);
            t.object.quaternion.copy(t.curRot);
            t.settled = true;
          }
          continue;
        }
        t.settled = false;
        this.read(t);
      }
      this.accumulator -= PHYSICS_DT;
      steps++;
      if (wait) await wait;
    }
    if (steps === MAX_STEPS_PER_FRAME) this.accumulator = Math.min(this.accumulator, PHYSICS_DT);
    this.interpolate(this.interpolation ? this.accumulator / PHYSICS_DT : 1);
  }

  /** Single deterministic physics step including pre-hooks, Rapier solve, contact force extraction, and surface resistances. */
  step() {
    for (const h of this.preStepHooks) h(PHYSICS_DT);
    if (this.bodySurfaceMeta.size > 0) {
      applySurfaceResistances(this.world, this.bodySurfaceMeta, this.bodyNormalLoads, PHYSICS_DT, this.surface);
    }

    this.world.step(this.eventQueue);

    // Drain contact forces and update per-body normal loads + notify listeners
    this.lastContactForces.length = 0;
    this.bodyNormalLoads.clear();
    this.eventQueue.drainContactForceEvents((ev) => {
      const f = ev.totalForce();
      const d = ev.maxForceDirection();
      const rec: ContactForceRecord = {
        collider1: ev.collider1(),
        collider2: ev.collider2(),
        totalForce: { x: f.x, y: f.y, z: f.z },
        totalForceMagnitude: ev.totalForceMagnitude(),
        maxForceDirection: { x: d.x, y: d.y, z: d.z },
        maxForceMagnitude: ev.maxForceMagnitude(),
      };
      this.lastContactForces.push(rec);

      const c1 = this.world.getCollider(rec.collider1);
      const c2 = this.world.getCollider(rec.collider2);
      const b1 = c1?.parent();
      const b2 = c2?.parent();
      const m1 = this.colliderMaterial.get(rec.collider1) ?? "plastic";
      const m2 = this.colliderMaterial.get(rec.collider2) ?? "plastic";
      const isGround1 = rec.collider1 === this.ground.handle;
      const isGround2 = rec.collider2 === this.ground.handle;
      // Extract ONLY vertical support reaction (floor or stacked underneath) so horizontal robot pushes
      // never pollute the normal load used by Coulomb–Stribeck planar friction!
      const fnVert = Math.abs(rec.totalForce.y);
      const isSupportContact = isGround1 || isGround2 || Math.abs(rec.maxForceDirection.y) > 0.45;
      if (isSupportContact && fnVert > 1e-4) {
        if (b1 && b1.isDynamic()) {
          const cur = this.bodyNormalLoads.get(b1.handle);
          if (!cur) {
            this.bodyNormalLoads.set(b1.handle, { fn: fnVert, otherMat: m2, onTable: isGround2 });
          } else {
            cur.fn += fnVert;
            if (isGround2) {
              cur.onTable = true;
              cur.otherMat = m2;
            }
          }
        }
        if (b2 && b2.isDynamic()) {
          const cur = this.bodyNormalLoads.get(b2.handle);
          if (!cur) {
            this.bodyNormalLoads.set(b2.handle, { fn: fnVert, otherMat: m1, onTable: isGround1 });
          } else {
            cur.fn += fnVert;
            if (isGround1) {
              cur.onTable = true;
              cur.otherMat = m1;
            }
          }
        }
      }

      for (const listener of this.contactListeners) listener(rec);
    });

    for (const h of this.postStepHooks) h(PHYSICS_DT);
  }

  private interpolate(alpha: number) {
    for (const t of this.tracked) {
      if (t.settled) continue;
      t.object.position.lerpVectors(t.prevPos, t.curPos, alpha);
      t.object.quaternion.slerpQuaternions(t.prevRot, t.curRot, alpha);
    }
  }

  private read(t: Tracked) {
    const p = t.body.translation();
    const q = t.body.rotation();
    t.curPos.set(p.x, p.y, p.z);
    t.curRot.set(q.x, q.y, q.z, q.w);
  }

  private snap(t: Tracked) {
    this.read(t);
    t.prevPos.copy(t.curPos);
    t.prevRot.copy(t.curRot);
    t.object.position.copy(t.curPos);
    t.object.quaternion.copy(t.curRot);
    t.settled = t.body.isFixed() || t.body.isSleeping();
  }
}
