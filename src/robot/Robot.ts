import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import type { PhysicsWorld } from "../physics/PhysicsWorld";
import { withMaterial } from "../physics/materials";
import { colliderForShape, eulerQuat, geometryForShape, GROUPS, halfExtentX, prismPoints } from "../physics/shapes";
import type { ShapeDef, Vec3 } from "../missions/types";
import type { PortDevice, RobotConfig } from "./config";
import { Arm } from "./Arm";
import type { Port } from "../editor/design";
import { DriveSim, type DriveTarget, type Pose } from "./DriveSim";
import { PartLibrary } from "../parts/PartLibrary";

/** A point where the robot rests on the floor: a drive wheel or the caster ball. */
interface Contact {
  kind: "left" | "right" | "caster";
  /** Center of the cast shape in the robot frame, at the top of the suspension travel. */
  origin: THREE.Vector3;
  /** The wheel disc or caster ball that is lowered onto whatever is below. */
  shape: RAPIER.Shape;
  /** Its orientation in the robot frame. */
  shapeRot: THREE.Quaternion;
  /** Radius of the cast shape, m. */
  castRadius: number;
  /** Cast distance at which the spring holds exactly the static load. */
  restLength: number;
  compression: number;
  /** Normal force this step, N. */
  load: number;
  grounded: boolean;
  /** Wheel rim speed minus ground speed at the contact, m/s. */
  slip: number;
}

/** One solid piece of the robot: it becomes both a collider and an identical mesh. */
interface SolidPart {
  id: string;
  shape: ShapeDef | { kind: "ball"; radius: number };
  offset: Vec3;
  rotation?: Vec3;
  color: number;
  /** Own mass (attachments). The base parts are covered by the robot's base mass. */
  mass?: number;
  /** Wheel or caster: bumps into things, but not into the floor collider. */
  rolling?: boolean;
  /** Counts for frontReach. */
  attachment?: boolean;
}

/** A motor as the hub sees it, through its port. Degrees and deg/s, the motor's own sign. */
export interface HubMotor {
  readonly maxSpeed: number;
  readonly isDrive: boolean;
  angle(): number;
  speed(): number;
  /** Run at this speed until told otherwise. */
  run(degPerSec: number): void;
  /** Stop (an arm motor holds its position). */
  hold(): void;
}

/** The plain test robot: drive motors in A (left) and B (right). */
const DEFAULT_PORTS: Partial<Record<Port, PortDevice>> = {
  A: { type: "motor", motor: "large", drive: "left", sign: -1 },
  B: { type: "motor", motor: "large", drive: "right", sign: 1 },
};

const UP = new THREE.Vector3(0, 1, 0);
const FWD = new THREE.Vector3(1, 0, 0);

/**
 * The robot is a free rigid body (it can pitch, roll, climb and tip) standing on
 * three contacts: two drive wheels and a caster ball. Each contact has a soft tire
 * spring. Each drive wheel pushes with a force limited by *its own* grip,
 * μ × the load on that wheel, so the center of mass decides how much the robot can
 * push, and a wheel that lifts off stops driving.
 *
 * Wheel rotation itself is not simulated (the "cart formula" trick): motor speed
 * gives the rim speed directly, which keeps driving stable and fast.
 *
 * Every solid part is defined once (solidParts) and becomes both its collider and
 * its mesh, so what you see is exactly what collides.
 */
export class Robot {
  readonly drive: DriveSim;
  readonly object = new THREE.Group();
  /** How far the robot reaches in front of its axle, including attachments, m. */
  readonly frontReach: number;
  /** Public for tests (geometry check); drive it through `drive`, not directly. */
  readonly body: RAPIER.RigidBody;
  private readonly parts: SolidPart[];
  private readonly contacts: Contact[];
  /** Turns the drawn wheels to the encoder angles (degrees). */
  private readonly spinWheels: (left: number, right: number) => void;
  private target: DriveTarget = { left: 0, right: 0, v: 0, omega: 0 };
  /** Smoothed wheel slip, m/s. */
  private slip = 0;
  /** Motor-driven arms (editor robots). */
  readonly arms: Arm[] = [];

  constructor(private readonly physics: PhysicsWorld, readonly cfg: RobotConfig, public startPose: Pose) {
    const R = physics.R;
    this.drive = new DriveSim(cfg);
    const r = cfg.wheelDiameter / 2;
    // Inertia from the robot's outer size: motors and wheels sit at the sides,
    // so the narrow chassis box alone would make the robot far too easy to roll.
    const [L, W, H] = cfg.inertiaBox ?? [cfg.bodyLength, cfg.axleTrack + cfg.wheelWidth, cfg.clearance + cfg.bodyHeight + 0.032];
    const m = cfg.mass;

    this.body = physics.world.createRigidBody(
      R.RigidBodyDesc.dynamic()
        .setAdditionalMassProperties(
          m,
          { x: cfg.centerOfMass.x, y: cfg.centerOfMass.y, z: 0 },
          { x: (m * (H * H + W * W)) / 12, y: (m * (L * L + W * W)) / 12, z: (m * (L * L + H * H)) / 12 },
          { x: 0, y: 0, z: 0, w: 1 },
        )
        .setCanSleep(false)
        .setCcdEnabled(true),
    );

    this.parts = this.solidParts();
    let reach = cfg.bodyFrontOffset;
    for (const part of this.parts) {
      const q = eulerQuat(part.rotation);
      let desc = (part.shape.kind === "ball" ? R.ColliderDesc.ball(part.shape.radius) : colliderForShape(R, part.shape))
        .setTranslation(...part.offset)
        .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w });
      // The base mass is set on the body above; only attachments add their own.
      desc = part.mass ? desc.setMass(part.mass) : desc.setDensity(0);
      // Wheels and caster never touch the floor collider: the tire springs handle the floor.
      if (part.rolling) desc = desc.setCollisionGroups(GROUPS.robotWheel);
      physics.world.createCollider(withMaterial(desc, "chassis"), this.body);
      if (part.attachment && part.shape.kind !== "ball") reach = Math.max(reach, part.offset[0] + halfExtentX(part.shape));
    }
    this.frontReach = reach;

    // Static load on each contact from where the center of mass is, so the springs
    // can be pre-loaded: standing still, the robot sits level at its real clearance
    // (otherwise the lightly loaded caster would leave it nose-down).
    let totalMass = m;
    let comX = m * cfg.centerOfMass.x;
    for (const a of cfg.attachments) {
      totalMass += a.mass;
      comX += a.mass * a.offset[0];
    }
    comX /= totalMass;
    const casterShare = Math.min(1, Math.max(0, comX / cfg.caster.x));
    const weight = totalMass * 9.81;
    const travel = cfg.suspension.travel;
    // The floor is found by lowering the exact wheel and ball shapes (not a thin ray),
    // so a tire feels the edge of a sill before its center gets there and climbs it.
    const wheelRot = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);
    const contact = (
      kind: Contact["kind"],
      x: number,
      z: number,
      radius: number,
      shape: RAPIER.Shape,
      shapeRot: THREE.Quaternion,
      staticLoad: number,
    ): Contact => ({
      kind,
      origin: new THREE.Vector3(x, radius + travel, z),
      shape,
      shapeRot,
      castRadius: radius,
      restLength: travel + staticLoad / cfg.suspension.stiffness,
      compression: 0,
      load: 0,
      grounded: false,
      slip: 0,
    });
    const wheelShape = new R.ConvexPolyhedron(prismPoints(r, cfg.wheelWidth), null);
    const cr = cfg.caster.radius;
    const wheelLoad = (weight * (1 - casterShare)) / 2;
    this.contacts = [
      contact("left", 0, -cfg.axleTrack / 2, r, wheelShape, wheelRot, wheelLoad),
      contact("right", 0, cfg.axleTrack / 2, r, wheelShape, wheelRot, wheelLoad),
      contact("caster", cfg.caster.x, 0, cr, new R.Ball(cr), new THREE.Quaternion(), weight * casterShare),
    ];

    for (const def of cfg.custom?.arms ?? []) this.arms.push(new Arm(physics, def, this.body, cfg.custom!));
    this.spinWheels = cfg.custom ? this.buildCustomModel() : this.buildModel();
    physics.track(this.body, this.object);
    this.reset();
  }

  /** Teleport back to the start pose and clear motors / sensors. */
  reset(pose: Pose = this.startPose) {
    this.drive.reset(pose);
    this.body.setTranslation({ x: pose.x, y: 0, z: pose.z }, true);
    this.body.setRotation(quatY(pose.theta), true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    for (const c of this.contacts) Object.assign(c, { compression: 0, load: 0, grounded: false, slip: 0 });
    this.slip = 0;
    for (const a of this.arms) a.reset(this.body);
    this.physics.snapAll();
    this.syncWheels();
  }

  /** True while the wheels clearly spin faster than the robot moves (pushing a wall, too heavy a load). */
  get isSlipping() {
    return this.slip > 0.04;
  }

  /** Normal force on each contact, N (for tests and a future debug view). */
  get loads() {
    const [l, r, c] = this.contacts;
    return { left: l.load, right: r.load, caster: c.load };
  }

  /** Pitch (nose up +) and roll, degrees. */
  get tilt() {
    const q = this.quat();
    const f = FWD.clone().applyQuaternion(q);
    const right = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
    return { pitch: (Math.asin(f.y) * 180) / Math.PI, roll: (Math.asin(-right.y) * 180) / Math.PI };
  }

  /** Before the physics step: tire springs and grip-limited wheel forces. */
  prePhysics(dt: number) {
    // Rapier can leave a body created in the slot of a just-removed one (robot
    // rebuilt from the editor) disabled after its first step: switch it back on.
    if (!this.body.isEnabled()) this.body.setEnabled(true);
    for (const a of this.arms) a.prePhysics(dt);
    this.target = this.drive.step(dt);
    const R = this.physics.R;
    const world = this.physics.world;
    const cfg = this.cfg;
    const t = this.body.translation();
    const pos = new THREE.Vector3(t.x, t.y, t.z);
    const q = this.quat();
    const up = UP.clone().applyQuaternion(q);
    const down = up.clone().negate();
    const fwd = FWD.clone().applyQuaternion(q);
    const mShare = this.body.mass() / 2;
    const { stiffness: k, damping: d } = cfg.suspension;
    // How hard it is to change the velocity of a point of the body along a direction.
    // A push at the tire, far below the center of mass, also rolls/pitches the robot,
    // so the point "feels lighter" than the whole mass. Using the bare mass here
    // over-corrects and makes the robot rock from side to side every step.
    const m = this.body.mass();
    const com = this.body.worldCom();
    const comV = new THREE.Vector3(com.x, com.y, com.z);
    const I = this.body.principalInertia();
    const pf = this.body.principalInertiaLocalFrame();
    const toPrincipal = q.clone().multiply(new THREE.Quaternion(pf.x, pf.y, pf.z, pf.w)).invert();
    const effMass = (point: THREE.Vector3, dir: THREE.Vector3) => {
      const w = new THREE.Vector3().subVectors(point, comV).cross(dir).applyQuaternion(toPrincipal);
      return 1 / (1 / m + (w.x * w.x) / I.x + (w.y * w.y) / I.y + (w.z * w.z) / I.z);
    };

    // Pass 1: measure every contact against the same body state. Applying one
    // wheel's impulse before measuring the next would bias the robot to one side.
    const pending: { impulse: THREE.Vector3; point: RAPIER.Vector; other: RAPIER.RigidBody | null }[] = [];
    let slipSum = 0;
    let slipN = 0;
    for (const c of this.contacts) {
      const origin = c.origin.clone().applyQuaternion(q).add(pos);
      const rot = q.clone().multiply(c.shapeRot);
      // Something merely touching the tire from the side is not something to stand on:
      // skip hits whose surface faces sideways and look again below.
      const skip = new Set<number>();
      let hit: RAPIER.ColliderShapeCastHit | null = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        hit = world.castShape(
          { x: origin.x, y: origin.y, z: origin.z },
          { x: rot.x, y: rot.y, z: rot.z, w: rot.w },
          { x: down.x, y: down.y, z: down.z },
          c.shape,
          0,
          c.restLength + 0.01,
          true,
          R.QueryFilterFlags.EXCLUDE_SENSORS,
          undefined,
          undefined,
          this.body,
          (col) => !skip.has(col.handle),
        );
        if (!hit) break;
        const facing = hit.normal1.x * up.x + hit.normal1.y * up.y + hit.normal1.z * up.z;
        if (facing > 0.35) break;
        skip.add(hit.collider.handle);
        hit = null;
      }
      if (!hit || hit.time_of_impact >= c.restLength) {
        Object.assign(c, { compression: 0, load: 0, grounded: false, slip: 0 });
        continue;
      }
      // Contact point: straight from the disc center toward the surface. (The cast's own
      // witness point can sit at either edge of a flat tire, which would push the robot sideways.)
      const n = new THREE.Vector3(hit.normal1.x, hit.normal1.y, hit.normal1.z);
      const point = origin.clone().addScaledVector(down, hit.time_of_impact).addScaledVector(n, -c.castRadius);

      const compression = c.restLength - hit.time_of_impact;
      const rate = (compression - c.compression) / dt;
      c.compression = compression;
      c.grounded = true;
      // The damper may at most stop the compression motion in one step, never reverse
      // it: an over-strong damper on a light robot makes it rock every step.
      const maxDamp = (0.5 * effMass(point, up) * Math.abs(rate)) / dt;
      const damp = Math.max(-maxDamp, Math.min(maxDamp, d * rate));
      const load = Math.max(0, k * compression + damp);
      c.load = load;
      // Tire directions on the surface it stands on.
      const along = fwd.clone().addScaledVector(n, -fwd.dot(n)).normalize();
      const side = new THREE.Vector3().crossVectors(along, n);
      const v = this.body.velocityAtPoint({ x: point.x, y: point.y, z: point.z });
      const vel = new THREE.Vector3(v.x, v.y, v.z);
      const vAlong = vel.dot(along);
      const vSide = vel.dot(side);

      let jAlong: number;
      let jSide: number;
      let limit: number;
      if (c.kind === "caster") {
        // A ball rolls any way; it only adds a little rolling resistance.
        const drag = cfg.casterDrag * load * dt;
        const speed = Math.hypot(vAlong, vSide);
        const j = Math.min(drag, speed * mShare * 0.5);
        jAlong = speed > 1e-6 ? (-vAlong / speed) * j : 0;
        jSide = speed > 1e-6 ? (-vSide / speed) * j : 0;
        limit = Infinity;
      } else {
        const rim = c.kind === "left" ? this.target.left : this.target.right;
        c.slip = rim - vAlong;
        // Two wheels correct together, so each takes half.
        jAlong = 0.5 * c.slip * effMass(point, along);
        jSide = -0.5 * vSide * effMass(point, side); // tires resist sliding sideways
        limit = cfg.tireGrip * load * dt;
        slipSum += Math.abs(c.slip);
        slipN++;
      }
      const mag = Math.hypot(jAlong, jSide);
      if (mag > limit) {
        jAlong *= limit / mag;
        jSide *= limit / mag;
      }
      const impulse = up
        .clone()
        .multiplyScalar(load * dt)
        .addScaledVector(along, jAlong)
        .addScaledVector(side, jSide);
      const other = hit.collider.parent();
      pending.push({ impulse, point: { x: point.x, y: point.y, z: point.z }, other: other && other.isDynamic() ? other : null });
    }

    // Pass 2: apply. Whatever a tire stands on gets pushed the other way.
    for (const { impulse, point, other } of pending) {
      this.body.applyImpulseAtPoint({ x: impulse.x, y: impulse.y, z: impulse.z }, point, true);
      other?.applyImpulseAtPoint({ x: -impulse.x, y: -impulse.y, z: -impulse.z }, point, true);
    }
    const avgSlip = slipN ? slipSum / slipN : 0;
    this.slip += (avgSlip - this.slip) * Math.min(1, dt * 8);
  }

  /** After the physics step: read the real motion back into odometry and the gyro. */
  postPhysics(dt: number) {
    const p = this.body.translation();
    const f = FWD.clone().applyQuaternion(this.quat());
    const theta = Math.atan2(-f.z, f.x);
    this.drive.commit({ x: p.x, z: p.z, theta }, this.body.angvel().y, dt);
    for (const a of this.arms) a.postPhysics(dt, this.body);
  }

  /** Put the robot (and its arms, which are drawn on their own) into the scene. */
  addTo(scene: THREE.Object3D) {
    scene.add(this.object);
    for (const a of this.arms) scene.add(a.object);
  }

  /** What is plugged into each hub port. */
  get ports(): Partial<Record<Port, PortDevice>> {
    return this.cfg.custom ? (this.cfg.custom.ports ?? {}) : DEFAULT_PORTS;
  }

  /** The robot has a hub to run programs on. */
  get hasHub() {
    return this.cfg.custom ? !!this.cfg.custom.hub : true;
  }

  /** The motor on `port`, or null. */
  hubMotor(port: Port): HubMotor | null {
    const dev = this.ports[port];
    if (!dev || dev.type !== "motor") return null;
    if ("drive" in dev) {
      const m = dev.drive === "left" ? this.drive.left : this.drive.right;
      const s = dev.sign;
      return {
        maxSpeed: this.cfg.maxMotorSpeed,
        isDrive: true,
        angle: () => s * m.angle,
        speed: () => s * m.speed,
        run: (v) => m.setSpeed(s * v),
        hold: () => m.setSpeed(0),
      };
    }
    const arm = this.arms[dev.arm];
    if (!arm) return null;
    return {
      maxSpeed: arm.maxSpeed,
      isDrive: false,
      angle: () => arm.angle,
      speed: () => arm.speed,
      run: (v) => arm.run(v),
      hold: () => arm.hold(),
    };
  }

  /** Body position/rotation are drawn by PhysicsWorld (interpolated); only the wheel spin is ours. */
  syncWheels() {
    this.spinWheels(this.drive.left.angle, this.drive.right.angle);
  }

  /** Take the robot out of the world (before building a new one). */
  dispose() {
    for (const a of this.arms) a.dispose();
    this.physics.untrack(this.body);
    this.physics.world.removeRigidBody(this.body);
    this.object.removeFromParent();
  }

  private quat() {
    const q = this.body.rotation();
    return new THREE.Quaternion(q.x, q.y, q.z, q.w);
  }

  /** Solid parts in the robot frame (origin on the floor under the middle of the axle). */
  private solidParts(): SolidPart[] {
    const cfg = this.cfg;
    const r = cfg.wheelDiameter / 2;
    const chassisX = cfg.bodyFrontOffset - cfg.bodyLength / 2;
    const top = cfg.clearance + cfg.bodyHeight;
    const wheel = (id: string, z: number): SolidPart => ({
      id,
      shape: { kind: "cylinder", radius: r, height: cfg.wheelWidth },
      offset: [0, r, z],
      rotation: [90, 0, 0],
      color: 0x222222,
      rolling: true,
    });
    const attachments = cfg.attachments.map((a) => ({ ...a, attachment: true }));
    const caster: SolidPart = {
      id: "caster",
      shape: { kind: "ball", radius: cfg.caster.radius },
      offset: [cfg.caster.x, cfg.caster.radius, 0],
      color: 0x222222,
      rolling: true,
    };
    // A robot from the editor brings its own body: every part is an attachment.
    if (cfg.custom) return [wheel("wheelL", -cfg.axleTrack / 2), wheel("wheelR", cfg.axleTrack / 2), caster, ...attachments];
    return [
      {
        id: "chassis",
        shape: { kind: "box", size: [cfg.bodyLength, cfg.bodyHeight, cfg.bodyWidth] },
        offset: [chassisX, cfg.clearance + cfg.bodyHeight / 2, 0],
        color: 0xf2f2f2,
      },
      {
        id: "hub",
        shape: { kind: "box", size: [0.088, 0.032, 0.056] },
        offset: [chassisX - 0.01, top + 0.016, 0],
        color: 0xffc400,
      },
      wheel("wheelL", -cfg.axleTrack / 2),
      wheel("wheelR", cfg.axleTrack / 2),
      caster,
      ...attachments,
    ];
  }

  /**
   * The robot drawn from its LEGO parts (geometry must already be loaded). The two
   * drive wheels hang on pivots at the axle so they can spin.
   */
  private buildCustomModel() {
    const custom = this.cfg.custom!;
    const r = this.cfg.wheelDiameter / 2;
    const m = new THREE.Matrix4();
    const pivots: THREE.Group[] = [];
    for (const [side, z] of [["left", -this.cfg.axleTrack / 2], ["right", this.cfg.axleTrack / 2]] as const) {
      const pivot = new THREE.Group();
      pivot.position.set(0, r, z);
      this.object.add(pivot);
      pivots.push(pivot);
      const idx = custom.wheels[side];
      const def = custom.parts[idx];
      const obj = PartLibrary.instantiate(def.part, def.color);
      // Wheel placement relative to its pivot.
      m.fromArray(def.matrix).premultiply(new THREE.Matrix4().makeTranslation(0, -r, -z));
      m.decompose(obj.position, obj.quaternion, obj.scale);
      pivot.add(obj);
    }
    const onArm = new Set((custom.arms ?? []).flatMap((a) => a.parts));
    custom.parts.forEach((def, i) => {
      if (i === custom.wheels.left || i === custom.wheels.right || onArm.has(i)) return;
      const obj = PartLibrary.instantiate(def.part, def.color);
      m.fromArray(def.matrix).decompose(obj.position, obj.quaternion, obj.scale);
      this.object.add(obj);
    });
    const DEG = Math.PI / 180;
    // Rolling forward (+X) turns a wheel clockwise about +Z.
    return (left: number, right: number) => {
      pivots[0].rotation.z = -left * DEG;
      pivots[1].rotation.z = -right * DEG;
    };
  }

  private buildModel() {
    const g = this.object;
    const cfg = this.cfg;
    const meshes = new Map<string, THREE.Mesh>();
    for (const part of this.parts) {
      const geometry =
        part.shape.kind === "ball" ? new THREE.SphereGeometry(part.shape.radius, 40, 28) : geometryForShape(part.shape);
      const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: part.color, roughness: 0.55 }));
      mesh.position.set(...part.offset);
      mesh.quaternion.copy(eulerQuat(part.rotation));
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      g.add(mesh);
      meshes.set(part.id, mesh);
    }

    // Decals: paper-thin markings lying on surfaces, no collision on purpose.
    const decal = (w: number, d: number, color: number) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, 0.0005, d), new THREE.MeshStandardMaterial({ color, roughness: 0.4 }));
      mesh.userData.decal = true;
      return mesh;
    };
    const hub = meshes.get("hub")!;
    const screen = decal(0.03, 0.03, 0x222222);
    screen.position.set(hub.position.x, hub.position.y + 0.016 + 0.00025, 0);
    g.add(screen);
    // Front arrow on the chassis top
    const arrowShape = new THREE.Shape([new THREE.Vector2(0, 0.012), new THREE.Vector2(0.02, 0), new THREE.Vector2(0, -0.012)]);
    const arrow = new THREE.Mesh(
      new THREE.ShapeGeometry(arrowShape),
      new THREE.MeshStandardMaterial({ color: 0xffc400, side: THREE.DoubleSide }),
    );
    arrow.userData.decal = true;
    arrow.rotation.x = -Math.PI / 2;
    arrow.position.set(cfg.bodyFrontOffset - 0.03, cfg.clearance + cfg.bodyHeight + 0.0003, 0);
    g.add(arrow);
    // A spoke painted on the outer face of each tire, so the spin is visible
    for (const [id, sign] of [["wheelL", -1], ["wheelR", 1]] as const) {
      const spoke = decal(cfg.wheelDiameter * 0.8, 0.006, 0xffc400);
      spoke.position.y = sign * (cfg.wheelWidth / 2 + 0.00025);
      meshes.get(id)!.add(spoke);
    }

    const wheelL = meshes.get("wheelL")!;
    const wheelR = meshes.get("wheelR")!;
    const DEG = Math.PI / 180;
    return (left: number, right: number) => {
      wheelL.rotation.y = -left * DEG;
      wheelR.rotation.y = -right * DEG;
    };
  }
}

function quatY(theta: number) {
  return { x: 0, y: Math.sin(theta / 2), z: 0, w: Math.cos(theta / 2) };
}
