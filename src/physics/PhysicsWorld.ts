import RAPIER from "@dimforge/rapier3d-compat";
import * as THREE from "three";
import { MAT, TABLE_MARGIN } from "../field/dimensions";
import { wallBoxes } from "../field/Field";
import { withMaterial } from "./materials";
import { GROUPS } from "./shapes";

export type Rapier = typeof RAPIER;

/** Physics runs at a fixed 240 Hz, whatever the screen refresh rate. */
export const PHYSICS_DT = 1 / 240;
/**
 * At most this many steps per rendered frame (≈ 67 ms of simulated time).
 * On a PC too slow to keep up, the simulation slows down instead of freezing
 * in an ever-growing backlog ("spiral of death").
 */
export const MAX_STEPS_PER_FRAME = 16;
/** Typical object size, m. Rapier scales its internal tolerances by this. */
const LENGTH_UNIT = 0.1;

interface Tracked {
  body: RAPIER.RigidBody;
  object: THREE.Object3D;
  prevPos: THREE.Vector3;
  prevRot: THREE.Quaternion;
  curPos: THREE.Vector3;
  curRot: THREE.Quaternion;
}

export class PhysicsWorld {
  readonly world: RAPIER.World;
  readonly ground: RAPIER.Collider;
  /** Colour of each model collider (hex), so the colour sensor can see objects. */
  readonly colliderColor = new Map<number, number>();
  private tracked: Tracked[] = [];
  private accumulator = 0;
  /** Smooth drawing between physics steps. Off: draw the exact physics state. */
  interpolation = true;

  private constructor(readonly R: Rapier) {
    this.world = new R.World({ x: 0, y: -9.81, z: 0 });
    this.world.timestep = PHYSICS_DT;
    // Objects here are 5–20 cm, not human-sized: tighten contact tolerances,
    // prediction distance and sleep thresholds accordingly.
    this.world.lengthUnit = LENGTH_UNIT;
    this.world.numSolverIterations = 4;

    const groundBody = this.world.createRigidBody(R.RigidBodyDesc.fixed());
    this.ground = this.world.createCollider(
      withMaterial(
        R.ColliderDesc.cuboid(MAT.length / 2 + TABLE_MARGIN, 0.02, MAT.width / 2 + TABLE_MARGIN)
          .setTranslation(0, -0.02, 0)
          .setCollisionGroups(GROUPS.ground),
        "mat",
      ),
      groundBody,
    );

    for (const w of wallBoxes()) {
      const body = this.world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(w.x, w.y, w.z));
      this.world.createCollider(withMaterial(R.ColliderDesc.cuboid(w.sx / 2, w.sy / 2, w.sz / 2), "wall"), body);
    }
  }

  private static ready: Promise<void> | null = null;

  static async create(): Promise<PhysicsWorld> {
    PhysicsWorld.ready ??= RAPIER.init();
    await PhysicsWorld.ready;
    return new PhysicsWorld(RAPIER);
  }

  /** Free the WebAssembly memory of a world that is no longer used (tests). */
  dispose() {
    this.tracked = [];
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
    };
    this.tracked.push(t);
    this.snap(t);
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
        t.prevPos.copy(t.curPos);
        t.prevRot.copy(t.curRot);
      }
      beforeStep(PHYSICS_DT);
      this.world.step();
      afterStep(PHYSICS_DT);
      for (const t of this.tracked) this.read(t);
      this.accumulator -= PHYSICS_DT;
      steps++;
    }
    // Too far behind: drop the backlog rather than trying to catch up forever.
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
        t.prevPos.copy(t.curPos);
        t.prevRot.copy(t.curRot);
      }
      beforeStep(PHYSICS_DT);
      this.world.step();
      const wait = afterStep(PHYSICS_DT);
      for (const t of this.tracked) this.read(t);
      this.accumulator -= PHYSICS_DT;
      steps++;
      if (wait) await wait;
    }
    if (steps === MAX_STEPS_PER_FRAME) this.accumulator = Math.min(this.accumulator, PHYSICS_DT);
    this.interpolate(this.interpolation ? this.accumulator / PHYSICS_DT : 1);
  }

  /** Single step without interpolation bookkeeping (tests, headless runs). */
  step() {
    this.world.step();
  }

  private interpolate(alpha: number) {
    for (const t of this.tracked) {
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
  }
}
