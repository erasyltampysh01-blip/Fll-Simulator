import type RAPIER from "@dimforge/rapier3d-compat";
import type { ContactForceRecord, PhysicsWorld } from "./PhysicsWorld";

/**
 * Physical constants for 3M SJ3550 Dual Lock reclosable fasteners used on FLL tables.
 * A typical 2×2 cm Dual Lock square holds ~18–28 N in shear and ~10–16 N in peel.
 * Mission models mounted on 2–4 pads break free if rammed violently or pried under leverage.
 */
export const DUAL_LOCK_CONSTANTS = {
  /** Default breakaway force threshold (N) for a standard 2-pad mission base. */
  defaultBreakForceN: 26,
  /** Minimum sustained / peak impact force that starts damaging pad engagement (N). */
  peelStartFraction: 0.65,
  /** Cumulative damage impulse (N·s) above peelStart that pops the fastener open. */
  peelImpulseThresholdNs: 0.22,
} as const;

export interface DualLockBond {
  readonly id: string;
  readonly body: RAPIER.RigidBody;
  readonly colliders: Set<number>;
  readonly breakForceN: number;
  readonly startPos: { x: number; y: number; z: number };
  readonly startRot: { x: number; y: number; z: number; w: number };
  /** Accumulated peel impulse (N·s) from repeated heavy rams. */
  damageNs: number;
  /** True once the Dual Lock pad has ripped free from the mat. */
  detached: boolean;
}

export type DualLockEventListener = (bond: DualLockBond, peakForceN: number) => void;

/**
 * Manages breakaway 3M Dual Lock mounts for mission model bases.
 * When `enabled` is true, violent crashes or prying above `breakForceN` peel the base
 * off the mat (switching it from Fixed -> Dynamic with realistic reaction velocity).
 * Calling `resetAll()` re-fastens every bond back to its starting Dual Lock pad.
 */
export class DualLockManager {
  enabled = false;
  private readonly bonds = new Map<string, DualLockBond>();
  private readonly colliderToBond = new Map<number, DualLockBond>();
  private readonly listeners = new Set<DualLockEventListener>();
  private readonly unsubContact: () => void;

  constructor(private readonly physics: PhysicsWorld) {
    this.unsubContact = physics.onContactForce((ev) => this.handleContact(ev));
  }

  register(
    id: string,
    body: RAPIER.RigidBody,
    colliders: RAPIER.Collider[],
    startPos: { x: number; y: number; z: number },
    startRot: { x: number; y: number; z: number; w: number },
    breakForceN: number = DUAL_LOCK_CONSTANTS.defaultBreakForceN,
  ) {
    const colSet = new Set<number>();
    for (const c of colliders) {
      colSet.add(c.handle);
    }
    const bond: DualLockBond = {
      id,
      body,
      colliders: colSet,
      breakForceN,
      startPos: { ...startPos },
      startRot: { ...startRot },
      damageNs: 0,
      detached: false,
    };
    this.bonds.set(id, bond);
    for (const h of colSet) this.colliderToBond.set(h, bond);
  }

  clear() {
    this.bonds.clear();
    this.colliderToBond.clear();
  }

  onDetached(listener: DualLockEventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get detachedIds(): string[] {
    const out: string[] = [];
    for (const b of this.bonds.values()) if (b.detached) out.push(b.id);
    return out;
  }

  resetAll() {
    const R = this.physics.R;
    for (const bond of this.bonds.values()) {
      bond.damageNs = 0;
      if (bond.detached) {
        bond.detached = false;
        bond.body.setBodyType(R.RigidBodyType.Fixed, true);
      }
      bond.body.setTranslation(bond.startPos, true);
      bond.body.setRotation(bond.startRot, true);
    }
  }

  dispose() {
    this.unsubContact();
    this.clear();
    this.listeners.clear();
  }

  private handleContact(ev: ContactForceRecord) {
    if (!this.enabled) return;
    const b1 = this.colliderToBond.get(ev.collider1);
    const b2 = this.colliderToBond.get(ev.collider2);
    const bond = b1 ?? b2;
    if (!bond || bond.detached) return;

    // Ignore ground-only resting contact
    const otherHandle = bond === b1 ? ev.collider2 : ev.collider1;
    if (otherHandle === this.physics.ground.handle) return;

    const fMag = ev.totalForceMagnitude;
    const startThreshold = bond.breakForceN * DUAL_LOCK_CONSTANTS.peelStartFraction;
    if (fMag < startThreshold) return;

    const dt = this.physics.world.timestep;
    bond.damageNs += (fMag - startThreshold) * dt;

    if (fMag >= bond.breakForceN || bond.damageNs >= DUAL_LOCK_CONSTANTS.peelImpulseThresholdNs) {
      this.detach(bond, ev, fMag);
    }
  }

  private detach(bond: DualLockBond, ev: ContactForceRecord, peakForceN: number) {
    const R = this.physics.R;
    bond.detached = true;
    bond.body.setBodyType(R.RigidBodyType.Dynamic, true);
    bond.body.enableCcd(true);
    bond.body.setLinearDamping(0.15);
    bond.body.setAngularDamping(0.25);

    // Give a small physical pop-up + shear impulse along contact direction so the release is felt cleanly
    const sign = bond.colliders.has(ev.collider1) ? 1 : -1;
    const fx = ev.maxForceDirection.x * sign;
    const fz = ev.maxForceDirection.z * sign;
    const m = Math.max(0.05, bond.body.mass());
    const popSpeed = 0.08;
    bond.body.setLinvel({ x: fx * popSpeed, y: 0.04, z: fz * popSpeed }, true);
    bond.body.applyTorqueImpulse({ x: -fz * m * 0.002, y: 0, z: fx * m * 0.002 }, true);

    for (const listener of this.listeners) listener(bond, peakForceN);
  }
}
