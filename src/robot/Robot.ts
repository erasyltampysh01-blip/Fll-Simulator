import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import type { PhysicsWorld } from "../physics/PhysicsWorld";
import { withMaterial, type MaterialName } from "../physics/materials";
import { colliderForShape, eulerQuat, geometryForShape, GROUPS, halfExtentX, prismPoints } from "../physics/shapes";
import type { ShapeDef, Vec3 } from "../missions/types";
import { MOTOR_SPECS, type PassiveHingeDef, type PortDevice, type RobotConfig } from "./config";
import { voltageFactor, type SimConditions } from "../physics/conditions";
import { Arm } from "./Arm";
import type { Port } from "../editor/design";
import { DriveSim, type DriveTarget, type Pose } from "./DriveSim";
import { PartLibrary } from "../parts/PartLibrary";
import { PIN_FRICTION_SPECS, tireSpecForPart, type TireSpec } from "../physics/partPhysics";
import { solveTireContact } from "./TireModel";
import { computeCompoundInertia, type MassElement } from "../physics/inertia";
import { ImuSim } from "./ImuSim";

/** A point where the robot rests on the floor: a drive wheel, passive idler wheel, or caster ball. */
interface Contact {
  id: string;
  kind: "left" | "right" | "idler" | "caster";
  /** Center of the cast shape in the robot frame, at the top of the suspension travel. */
  origin: THREE.Vector3;
  /** The wheel disc or caster ball that is lowered onto whatever is below. */
  shape: RAPIER.Shape;
  /** Its orientation in the robot frame. */
  shapeRot: THREE.Quaternion;
  /** Radius of the cast shape, m. */
  castRadius: number;
  /** Tread width (m) for scrub torque on wheels. */
  width: number;
  /** Gear ratio from its driving motor (1.0 for direct drive). */
  gearRatio: number;
  /** Rolling drag coefficient for casters. */
  casterDrag: number;
  /** Tire SKU specification (for wheels). */
  tireSpec: TireSpec;
  /** Cast distance at which the spring holds exactly the static load. */
  restLength: number;
  compression: number;
  /** Low-pass filtered compression rate (m/s) to eliminate 240 Hz vertical contact buzz. */
  smoothRate: number;
  /** Normal force this step, N. */
  load: number;
  grounded: boolean;
  /** Wheel rim speed minus ground speed at the contact, m/s. */
  slip: number;
  /** True when tire exceeded Pacejka peak traction and is spinning out. */
  spinningOut: boolean;
  /** Last world contact point & force vector (for 3D X-Ray physics overlay). */
  worldPoint: THREE.Vector3;
  worldNormalForce: THREE.Vector3;
  worldTangentialForce: THREE.Vector3;
}

/** Public read-only snapshot of a single wheel/caster contact for X-Ray overlay & telemetry. */
export interface ContactTelemetry {
  id: string;
  kind: Contact["kind"];
  grounded: boolean;
  loadN: number;
  slipMps: number;
  spinningOut: boolean;
  point: { x: number; y: number; z: number };
  normalForce: { x: number; y: number; z: number };
  tangentialForce: { x: number; y: number; z: number };
}

/** One solid piece of the robot: becomes both a collider and an identical mesh. */
interface SolidPart {
  id: string;
  shape: ShapeDef | { kind: "ball"; radius: number };
  offset: Vec3;
  rotation?: Vec3;
  color: number;
  mass?: number;
  material?: MaterialName;
  rolling?: boolean;
  attachment?: boolean;
}

/** A passive unpowered hinged subassembly (gravity-drop hook, swinging scoop, bumper flap). */
class PassiveHinge {
  readonly body: RAPIER.RigidBody;
  readonly object = new THREE.Group();
  private readonly joint: RAPIER.RevoluteImpulseJoint;
  private readonly axis: THREE.Vector3;
  private readonly pinSpec;
  private readonly tmpQc = new THREE.Quaternion();
  private readonly tmpQa = new THREE.Quaternion();
  private readonly tmpAxisW = new THREE.Vector3();

  constructor(
    private readonly physics: PhysicsWorld,
    readonly def: PassiveHingeDef,
    chassis: RAPIER.RigidBody,
    custom: NonNullable<RobotConfig["custom"]>,
  ) {
    const R = physics.R;
    this.axis = new THREE.Vector3(...def.axis).normalize();
    this.pinSpec = PIN_FRICTION_SPECS[def.pinPreset ?? "free_grey"];

    const elements: MassElement[] = def.colliders.map((c) => {
      const q = eulerQuat(c.rotation);
      const size: [number, number, number] =
        c.shape.kind === "box" ? c.shape.size : [0.02, 0.02, 0.02];
      return { mass: Math.max(0.0005, c.mass), center: new THREE.Vector3(...c.offset), rotation: q, shape: { kind: "box", size } };
    });
    const inertia = computeCompoundInertia(elements);
    this.body = physics.world.createRigidBody(
      R.RigidBodyDesc.dynamic()
        .setAdditionalMassProperties(inertia.mass, inertia.com, inertia.principalInertia, inertia.principalFrame)
        .setCanSleep(false)
        .setCcdEnabled(true)
        .setAngularDamping(0.08),
    );
    for (const c of def.colliders) {
      const q = eulerQuat(c.rotation);
      const mat = c.material ?? "chassis";
      const desc = colliderForShape(R, c.shape)
        .setTranslation(...c.offset)
        .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
        .setDensity(0);
      const col = physics.world.createCollider(withMaterial(desc, mat), this.body);
      physics.registerCollider(col, mat, true);
    }
    const a = { x: def.anchor[0], y: def.anchor[1], z: def.anchor[2] };
    const data = R.JointData.revolute(a, a, { x: this.axis.x, y: this.axis.y, z: this.axis.z });
    this.joint = physics.world.createImpulseJoint(data, chassis, this.body, true) as RAPIER.RevoluteImpulseJoint;
    this.joint.setContactsEnabled(false);
    if (def.limits) {
      const DEG = Math.PI / 180;
      this.joint.setLimits(def.limits[0] * DEG, def.limits[1] * DEG);
    }

    const m = new THREE.Matrix4();
    for (const i of def.parts) {
      const p = custom.parts[i];
      const obj = PartLibrary.instantiate(p.part, p.color);
      m.fromArray(p.matrix).decompose(obj.position, obj.quaternion, obj.scale);
      this.object.add(obj);
    }
    physics.track(this.body, this.object);
  }

  /** Apply realistic Coulomb–Stribeck friction torque along the hinge axis. */
  prePhysics(dt: number, chassis: RAPIER.RigidBody) {
    const qc = chassis.rotation();
    this.tmpQc.set(qc.x, qc.y, qc.z, qc.w);
    this.tmpAxisW.copy(this.axis).applyQuaternion(this.tmpQc);
    const wc = chassis.angvel();
    const wb = this.body.angvel();
    const relW = (wb.x - wc.x) * this.tmpAxisW.x + (wb.y - wc.y) * this.tmpAxisW.y + (wb.z - wc.z) * this.tmpAxisW.z;
    const { staticTorqueNm: ts, kineticTorqueNm: tk, stribeckSpeedRadPerSec: ws, viscousDamping: cv } = this.pinSpec;
    const stribeck = tk + (ts - tk) * Math.exp(-((relW / ws) ** 2));
    const tau = -(stribeck * Math.tanh(relW / 0.08) + cv * relW);
    const imp = tau * dt;
    this.body.applyTorqueImpulse({ x: this.tmpAxisW.x * imp, y: this.tmpAxisW.y * imp, z: this.tmpAxisW.z * imp }, false);
    chassis.applyTorqueImpulse({ x: -this.tmpAxisW.x * imp, y: -this.tmpAxisW.y * imp, z: -this.tmpAxisW.z * imp }, false);
  }

  reset(chassis: RAPIER.RigidBody) {
    const t = chassis.translation();
    const r = chassis.rotation();
    this.body.setTranslation(t, true);
    this.body.setRotation(r, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.tmpQa.set(r.x, r.y, r.z, r.w);
  }

  dispose() {
    this.physics.unregisterBody(this.body);
    this.physics.untrack(this.body);
    this.physics.world.removeRigidBody(this.body);
    this.object.removeFromParent();
  }
}

/** A motor as the hub sees it, through its port. Degrees and deg/s, the motor's own sign. */
export interface HubMotor {
  readonly maxSpeed: number;
  readonly isDrive: boolean;
  angle(): number;
  speed(): number;
  stalled?: () => boolean;
  run(degPerSec: number): void;
  hold(): void;
}

const DEFAULT_PORTS: Partial<Record<Port, PortDevice>> = {
  A: { type: "motor", motor: "large", drive: "left", sign: -1 },
  B: { type: "motor", motor: "large", drive: "right", sign: 1 },
};

const UP = new THREE.Vector3(0, 1, 0);
const FWD = new THREE.Vector3(1, 0, 0);

/**
 * Full rigid-body LEGO robot with:
 * - Exact 3D Steiner compound inertia tensor (or fallback inertiaBox for default test robot)
 * - Arbitrary N ground contacts (2WD, 4WD, 6WD, passive idlers, multiple steel casters)
 * - 960 Hz electromechanical DC motors + shared battery bus voltage sag + gearbox backlash
 * - Nonlinear Pacejka/Brush tire traction with slip breakaway, friction ellipse & scrub torque
 * - FieldSurface integration (bare wood margins, ink gloss grip, vinyl mat undulations)
 * - Motor-driven geared arms AND passive Coulomb–Stribeck hinged attachments
 */
export class Robot {
  readonly drive: DriveSim;
  readonly imu: ImuSim;
  readonly object = new THREE.Group();
  readonly frontReach: number;
  readonly body: RAPIER.RigidBody;
  private readonly parts: SolidPart[];
  private readonly contacts: Contact[];
  private readonly spinWheels: (left: number, right: number) => void;
  private target: DriveTarget = { left: 0, right: 0, v: 0, omega: 0 };
  private slip = 0;
  readonly arms: Arm[] = [];
  private readonly passiveHinges: PassiveHinge[] = [];
  private matGrip = 1;
  private readonly leftWheelTorque: number;
  private readonly rightWheelTorque: number;
  private lastLoadLeftNm = 0;
  private lastLoadRightNm = 0;
  private lastGripCapLeftNm = 0;
  private lastGripCapRightNm = 0;
  private lastWheelSpeedLeftRad = 0;
  private lastWheelSpeedRightRad = 0;
  private hasWheelFeedback = false;
  // Pre-allocated scratch math objects (zero GC churn in 240 Hz loop)
  private readonly _pos = new THREE.Vector3();
  private readonly _q = new THREE.Quaternion();
  private readonly _up = new THREE.Vector3();
  private readonly _down = new THREE.Vector3();
  private readonly _fwd = new THREE.Vector3();
  private readonly _comV = new THREE.Vector3();
  private readonly _pf = new THREE.Quaternion();
  private readonly _toPrincipal = new THREE.Quaternion();
  private readonly _w = new THREE.Vector3();
  private readonly _origin = new THREE.Vector3();
  private readonly _rot = new THREE.Quaternion();
  private readonly _n = new THREE.Vector3();
  private readonly _point = new THREE.Vector3();
  private readonly _along = new THREE.Vector3();
  private readonly _side = new THREE.Vector3();
  private readonly _vel = new THREE.Vector3();
  private readonly _skip = new Set<number>();
  private readonly _pending: {
    ix: number;
    iy: number;
    iz: number;
    px: number;
    py: number;
    pz: number;
    scrubY: number;
    other: RAPIER.RigidBody | null;
  }[] = [];

  constructor(private readonly physics: PhysicsWorld, readonly cfg: RobotConfig, public startPose: Pose) {
    const R = physics.R;
    this.drive = new DriveSim(cfg, physics.rng.fork(101));
    this.imu = new ImuSim(physics.rng.seed);

    const wheelTorque = (side: "left" | "right") => {
      const ports = cfg.custom ? (cfg.custom.ports ?? {}) : DEFAULT_PORTS;
      for (const dev of Object.values(ports)) {
        if (dev && dev.type === "motor" && "drive" in dev && dev.drive === side) {
          return MOTOR_SPECS[dev.motor].torque;
        }
      }
      return MOTOR_SPECS.large.torque;
    };
    const gL = Math.abs(cfg.driveGearRatio?.left ?? 1);
    const gR = Math.abs(cfg.driveGearRatio?.right ?? 1);
    this.leftWheelTorque = wheelTorque("left") / Math.max(0.05, gL);
    this.rightWheelTorque = wheelTorque("right") / Math.max(0.05, gR);

    const r = cfg.wheelDiameter / 2;
    const [L, W, H] = cfg.inertiaBox ?? [cfg.bodyLength, cfg.axleTrack + cfg.wheelWidth, cfg.clearance + cfg.bodyHeight + 0.032];
    const m = cfg.mass;

    const pInertia = cfg.principalInertia
      ? { x: cfg.principalInertia[0], y: cfg.principalInertia[1], z: cfg.principalInertia[2] }
      : { x: (m * (H * H + W * W)) / 12, y: (m * (L * L + W * W)) / 12, z: (m * (L * L + H * H)) / 12 };
    const pFrame = cfg.principalFrame
      ? { x: cfg.principalFrame[0], y: cfg.principalFrame[1], z: cfg.principalFrame[2], w: cfg.principalFrame[3] }
      : { x: 0, y: 0, z: 0, w: 1 };

    this.body = physics.world.createRigidBody(
      R.RigidBodyDesc.dynamic()
        .setTranslation(startPose.x, 0, startPose.z)
        .setRotation(quatY(startPose.theta))
        .setAdditionalMassProperties(
          m,
          { x: cfg.centerOfMass.x, y: cfg.centerOfMass.y, z: cfg.centerOfMass.z ?? 0 },
          pInertia,
          pFrame,
        )
        .setCanSleep(false)
        .setCcdEnabled(true)
        .setAdditionalSolverIterations(4),
    );

    this.parts = this.solidParts();
    let reach = cfg.bodyFrontOffset;
    for (const part of this.parts) {
      const q = eulerQuat(part.rotation);
      const mat: MaterialName = part.material ?? "chassis";
      let desc = (part.shape.kind === "ball" ? R.ColliderDesc.ball(part.shape.radius) : colliderForShape(R, part.shape))
        .setTranslation(...part.offset)
        .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w });
      desc = part.mass ? desc.setMass(part.mass) : desc.setDensity(0);
      if (part.rolling) desc = desc.setCollisionGroups(GROUPS.robotWheel);
      const col = physics.world.createCollider(withMaterial(desc, mat), this.body);
      physics.registerCollider(col, mat, true);
      if (part.attachment && part.shape.kind !== "ball") reach = Math.max(reach, part.offset[0] + halfExtentX(part.shape));
    }
    this.frontReach = reach;

    // Static load distribution across primary wheels, extra wheels, and casters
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

    const wheelRot = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);
    const baseTireSpec = tireSpecForPart(cfg.wheelPartId, cfg.wheelDiameter);
    // Respect custom tireGrip override in RobotConfig (e.g. DEFAULT_ROBOT or tests)
    const primaryTireSpec: TireSpec = { ...baseTireSpec, peakGrip: cfg.tireGrip };

    const makeContact = (
      id: string,
      kind: Contact["kind"],
      x: number,
      z: number,
      radius: number,
      width: number,
      shape: RAPIER.Shape,
      shapeRot: THREE.Quaternion,
      staticLoad: number,
      tireSpec: TireSpec,
      gearRatio = 1,
      casterDrag = cfg.casterDrag,
    ): Contact => ({
      id,
      kind,
      origin: new THREE.Vector3(x, radius + travel, z),
      shape,
      shapeRot,
      castRadius: radius,
      width,
      gearRatio,
      casterDrag,
      tireSpec,
      restLength: travel + staticLoad / cfg.suspension.stiffness,
      compression: 0,
      smoothRate: 0,
      load: 0,
      grounded: false,
      slip: 0,
      spinningOut: false,
      worldPoint: new THREE.Vector3(),
      worldNormalForce: new THREE.Vector3(),
      worldTangentialForce: new THREE.Vector3(),
    });

    const wheelShape = new R.ConvexPolyhedron(prismPoints(r, cfg.wheelWidth), null);
    const cr = cfg.caster.radius;
    const extraWheels = cfg.extraWheels ?? [];
    const extraCasters = cfg.extraCasters ?? [];
    const totalWheelCount = 2 + extraWheels.length;
    const totalCasterCount = 1 + extraCasters.length;
    const wheelLoad = (weight * (1 - casterShare)) / totalWheelCount;
    const casterLoad = (weight * casterShare) / totalCasterCount;

    this.contacts = [
      makeContact("left", "left", 0, -cfg.axleTrack / 2, r, cfg.wheelWidth, wheelShape, wheelRot, wheelLoad, primaryTireSpec, cfg.driveGearRatio?.left ?? 1),
      makeContact("right", "right", 0, cfg.axleTrack / 2, r, cfg.wheelWidth, wheelShape, wheelRot, wheelLoad, primaryTireSpec, cfg.driveGearRatio?.right ?? 1),
      makeContact("caster", "caster", cfg.caster.x, cfg.caster.z ?? 0, cr, cr * 2, new R.Ball(cr), new THREE.Quaternion(), casterLoad, primaryTireSpec, 1, cfg.casterDrag),
    ];

    for (const ew of extraWheels) {
      const ewSpec = tireSpecForPart(ew.partId, ew.radius * 2);
      const ewShape = new R.ConvexPolyhedron(prismPoints(ew.radius, ew.width), null);
      this.contacts.push(
        makeContact(ew.id, ew.side, ew.x, ew.z, ew.radius, ew.width, ewShape, wheelRot, wheelLoad, ewSpec, ew.gearRatio ?? 1),
      );
    }
    for (let i = 0; i < extraCasters.length; i++) {
      const ec = extraCasters[i];
      this.contacts.push(
        makeContact(`caster_${i + 1}`, "caster", ec.x, ec.z, ec.radius, ec.radius * 2, new R.Ball(ec.radius), new THREE.Quaternion(), casterLoad, primaryTireSpec, 1, ec.drag),
      );
    }

    for (let i = 0; i < this.contacts.length; i++) {
      this._pending.push({ ix: 0, iy: 0, iz: 0, px: 0, py: 0, pz: 0, scrubY: 0, other: null });
    }

    for (const def of cfg.custom?.arms ?? []) this.arms.push(new Arm(physics, def, this.body, cfg.custom!));
    for (const def of cfg.custom?.passiveHinges ?? []) this.passiveHinges.push(new PassiveHinge(physics, def, this.body, cfg.custom!));
    this.spinWheels = cfg.custom && cfg.custom.parts.length > 0 ? this.buildCustomModel() : this.buildModel();
    this.addContactShadow();
    physics.track(this.body, this.object);
    this.reset();
  }

  /** Teleport back to the start pose and clear motors / sensors / passive hinges. */
  reset(pose: Pose = this.startPose) {
    this.drive.reset(pose);
    this.imu.reset(0);
    this.body.setTranslation({ x: pose.x, y: 0, z: pose.z }, true);
    this.body.setRotation(quatY(pose.theta), true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    for (const c of this.contacts) {
      c.compression = 0;
      c.smoothRate = 0;
      c.load = 0;
      c.grounded = false;
      c.slip = 0;
      c.spinningOut = false;
      c.worldNormalForce.set(0, 0, 0);
      c.worldTangentialForce.set(0, 0, 0);
    }
    this.slip = 0;
    this.lastLoadLeftNm = 0;
    this.lastLoadRightNm = 0;
    this.lastGripCapLeftNm = 0;
    this.lastGripCapRightNm = 0;
    this.lastWheelSpeedLeftRad = 0;
    this.lastWheelSpeedRightRad = 0;
    this.hasWheelFeedback = false;
    for (const a of this.arms) a.reset(this.body);
    for (const ph of this.passiveHinges) ph.reset(this.body);
    this.physics.snapAll();
    this.syncWheels();
  }

  /** True while the wheels clearly spin faster than the robot moves (pushing a wall, too heavy a load). */
  get isSlipping() {
    return this.slip > 0.04;
  }

  /** Normal force on primary contacts, N. */
  get loads() {
    const [l, r, c] = this.contacts;
    return { left: l.load, right: r.load, caster: c.load };
  }

  /** Full contact force & slip snapshot for X-Ray 3D physics overlay. */
  get contactTelemetry(): ContactTelemetry[] {
    return this.contacts.map((c) => ({
      id: c.id,
      kind: c.kind,
      grounded: c.grounded,
      loadN: c.load,
      slipMps: c.slip,
      spinningOut: c.spinningOut,
      point: { x: c.worldPoint.x, y: c.worldPoint.y, z: c.worldPoint.z },
      normalForce: { x: c.worldNormalForce.x, y: c.worldNormalForce.y, z: c.worldNormalForce.z },
      tangentialForce: { x: c.worldTangentialForce.x, y: c.worldTangentialForce.y, z: c.worldTangentialForce.z },
    }));
  }

  /** Live electromechanical telemetry (battery voltage, current, stall state, world CoM). */
  get electricalTelemetry() {
    const com = this.body.worldCom();
    return {
      busVoltageV: this.drive.battery.voltageV,
      batteryPercent: this.drive.battery.percent,
      totalCurrentA: this.drive.battery.currentA,
      leftStalled: this.drive.left.stalled,
      rightStalled: this.drive.right.stalled,
      worldCom: { x: com.x, y: com.y, z: com.z },
    };
  }

  /** Pitch (nose up +) and roll, degrees. */
  get tilt() {
    const q = this.quat();
    const f = FWD.clone().applyQuaternion(q);
    const right = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
    return { pitch: (Math.asin(Math.max(-1, Math.min(1, f.y))) * 180) / Math.PI, roll: (Math.asin(Math.max(-1, Math.min(1, -right.y))) * 180) / Math.PI };
  }

  /** Apply live competition environment conditions (battery, mat grip, slip, gyro drift, backlash). */
  applyConditions(cond: SimConditions) {
    const vf = voltageFactor(cond.batteryPercent);
    this.matGrip = cond.matGrip;
    this.physics.surface.setUndulation(cond.matUndulationMm, cond.seed);
    this.physics.dualLock.enabled = cond.dualLockBreakaway;
    this.drive.setEnvironment({
      powerScale: vf,
      batteryPercent: cond.batteryPercent,
      slipPercent: cond.slipPercent,
      wheelNoisePercent: cond.wheelNoisePercent,
      gyroDriftDegPerSec: cond.gyroDriftDegPerSec,
      motorBacklashDeg: cond.motorBacklashDeg,
      realisticSensors: cond.realisticSensors,
      seed: cond.seed,
    });
    this.imu.configure(cond.realisticSensors, cond.gyroDriftDegPerSec, cond.seed);
    for (const a of this.arms) a.setPowerScale(vf);
  }

  /** Before the physics step: 960 Hz DC motors + Pacejka tire springs + passive hinges. */
  prePhysics(dt: number) {
    if (!this.body.isEnabled()) this.body.setEnabled(true);

    const busScale = this.drive.battery.busScale;
    let armCurrentSum = 0;
    for (const a of this.arms) {
      a.prePhysics(dt, busScale);
      armCurrentSum += Math.abs(a.currentA);
    }
    for (const ph of this.passiveHinges) ph.prePhysics(dt, this.body);

    // 960 Hz electromechanical motor step with real load torque & static grip cap feedback
    this.target = this.drive.step(
      dt,
      this.lastLoadLeftNm,
      this.lastLoadRightNm,
      this.hasWheelFeedback ? this.lastWheelSpeedLeftRad : undefined,
      this.hasWheelFeedback ? this.lastWheelSpeedRightRad : undefined,
      armCurrentSum,
      this.hasWheelFeedback ? this.lastGripCapLeftNm : undefined,
      this.hasWheelFeedback ? this.lastGripCapRightNm : undefined,
    );

    const R = this.physics.R;
    const world = this.physics.world;
    const cfg = this.cfg;
    const t = this.body.translation();
    const pos = this._pos.set(t.x, t.y, t.z);
    const qr = this.body.rotation();
    const q = this._q.set(qr.x, qr.y, qr.z, qr.w);
    const up = this._up.copy(UP).applyQuaternion(q);
    const down = this._down.copy(up).negate();
    const fwd = this._fwd.copy(FWD).applyQuaternion(q);
    const m = this.body.mass();
    // Rapier defers committing additionalMassProperties until the body's first world.step().
    // Skip suspension impulses on that single 4 ms birth tick so hot-spawning a robot never launches it.
    if (m < cfg.mass * 0.25) return;
    const { stiffness: k, damping: d } = cfg.suspension;
    const yawRate = this.body.angvel().y;

    const com = this.body.worldCom();
    const comV = this._comV.set(com.x, com.y, com.z);
    const I = this.body.principalInertia();
    const pf = this.body.principalInertiaLocalFrame();
    this._pf.set(pf.x, pf.y, pf.z, pf.w);
    const toPrincipal = this._toPrincipal.copy(q).multiply(this._pf).invert();
    const wVec = this._w;
    const effMass = (point: THREE.Vector3, dir: THREE.Vector3) => {
      wVec.subVectors(point, comV).cross(dir).applyQuaternion(toPrincipal);
      return 1 / (1 / m + (wVec.x * wVec.x) / I.x + (wVec.y * wVec.y) / I.y + (wVec.z * wVec.z) / I.z);
    };

    const activeWheelCount = this.contacts.filter((c) => c.kind !== "caster").length;
    const liveBusScale = this.drive.battery.busScale;

    let pendingCount = 0;
    let slipSum = 0;
    let slipN = 0;
    let loadLeftNmSum = 0;
    let loadRightNmSum = 0;
    let gripCapLeftNmSum = 0;
    let gripCapRightNmSum = 0;
    let speedLeftRad = 0;
    let speedRightRad = 0;
    let leftCount = 0;
    let rightCount = 0;

    // Pass 1: measure every contact against the exact same rigid-body state
    for (const c of this.contacts) {
      const origin = this._origin.copy(c.origin).applyQuaternion(q).add(pos);
      const rot = this._rot.copy(q).multiply(c.shapeRot);
      this._skip.clear();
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
          this._skip.size ? (col) => !this._skip.has(col.handle) : undefined,
        );
        if (!hit) break;
        const facing = hit.normal1.x * up.x + hit.normal1.y * up.y + hit.normal1.z * up.z;
        if (facing > 0.35) break;
        this._skip.add(hit.collider.handle);
        hit = null;
      }

      if (!hit) {
        c.compression = 0;
        c.smoothRate = 0;
        c.load = 0;
        c.grounded = false;
        c.slip = 0;
        c.spinningOut = false;
        c.worldNormalForce.set(0, 0, 0);
        c.worldTangentialForce.set(0, 0, 0);
        continue;
      }

      const isGroundHit = hit.collider.handle === this.physics.ground.handle;
      const surfaceSample = isGroundHit ? this.physics.surface.sample(origin.x, origin.z) : null;
      const effectiveToi = hit.time_of_impact - (surfaceSample ? surfaceSample.heightOffsetM : 0);

      if (effectiveToi >= c.restLength) {
        c.compression = 0;
        c.smoothRate = 0;
        c.load = 0;
        c.grounded = false;
        c.slip = 0;
        c.spinningOut = false;
        c.worldNormalForce.set(0, 0, 0);
        c.worldTangentialForce.set(0, 0, 0);
        continue;
      }

      const n = this._n.set(hit.normal1.x, hit.normal1.y, hit.normal1.z);
      if (surfaceSample && (surfaceSample.slopeX !== 0 || surfaceSample.slopeZ !== 0)) {
        n.x -= surfaceSample.slopeX;
        n.z -= surfaceSample.slopeZ;
        n.normalize();
      }

      const point = this._point.copy(origin).addScaledVector(down, effectiveToi).addScaledVector(n, -c.castRadius);
      c.worldPoint.copy(point);

      const compression = c.restLength - effectiveToi;
      const rawRate = (compression - c.compression) / dt;
      c.smoothRate += (rawRate - c.smoothRate) * 0.4;
      const rate = c.smoothRate;
      c.compression = compression;
      c.grounded = true;

      const maxDamp = (0.5 * effMass(point, up) * Math.abs(rate)) / dt;
      const damp = Math.max(-maxDamp, Math.min(maxDamp, d * rate));
      const load = Math.max(0, k * compression + damp);
      c.load = load;

      const along = this._along.copy(fwd).addScaledVector(n, -fwd.dot(n)).normalize();
      const side = this._side.crossVectors(along, n);
      const v = this.body.velocityAtPoint({ x: point.x, y: point.y, z: point.z });
      const vel = this._vel.set(v.x, v.y, v.z);
      const vAlong = vel.dot(along);
      const vSide = vel.dot(side);

      let jAlong = 0;
      let jSide = 0;
      let jScrubY = 0;

      if (c.kind === "caster") {
        const dragScale = surfaceSample && !surfaceSample.onMat ? 0.85 : 1.0;
        const drag = c.casterDrag * dragScale * load * dt;
        const speed = Math.hypot(vAlong, vSide);
        const mShare = m / Math.max(2, activeWheelCount);
        const j = Math.min(drag, speed * mShare * 0.5);
        jAlong = speed > 1e-6 ? (-vAlong / speed) * j : 0;
        jSide = speed > 1e-6 ? (-vSide / speed) * j : 0;
        c.slip = 0;
        c.spinningOut = false;
      } else {
        const surfaceGrip = this.matGrip * (surfaceSample ? surfaceSample.gripMultiplier : 0.85);
        const rim =
          c.kind === "left"
            ? this.target.left * (c.castRadius / (cfg.wheelDiameter / 2))
            : c.kind === "right"
              ? this.target.right * (c.castRadius / (cfg.wheelDiameter / 2))
              : 0;
        const maxMotorTorque =
          c.kind === "left"
            ? this.leftWheelTorque * liveBusScale
            : c.kind === "right"
              ? this.rightWheelTorque * liveBusScale
              : 0;

        const tireRes = solveTireContact({
          spec: c.tireSpec,
          tireWidthM: c.width,
          normalLoadN: load,
          surfaceGripScale: surfaceGrip,
          rimSpeedMps: rim,
          vLongMps: vAlong,
          vLatMps: vSide,
          effMassLongKg: effMass(point, along),
          effMassLatKg: effMass(point, side),
          wheelShareCount: activeWheelCount,
          maxMotorForceN: maxMotorTorque / Math.max(0.005, c.castRadius),
          isIdler: c.kind === "idler",
          yawRateRadPerSec: yawRate,
          dt,
        });

        jAlong = tireRes.jLong;
        jSide = tireRes.jLat;
        jScrubY = tireRes.jScrubTorque;
        c.slip = tireRes.slipMps;
        c.spinningOut = tireRes.spinningOut;

        if (c.kind === "left") {
          loadLeftNmSum += (jAlong / dt) * c.castRadius;
          gripCapLeftNmSum += c.tireSpec.peakGrip * surfaceGrip * load * c.castRadius;
          speedLeftRad += vAlong / Math.max(0.005, c.castRadius);
          leftCount++;
          slipSum += Math.abs(c.slip);
          slipN++;
        } else if (c.kind === "right") {
          loadRightNmSum += (jAlong / dt) * c.castRadius;
          gripCapRightNmSum += c.tireSpec.peakGrip * surfaceGrip * load * c.castRadius;
          speedRightRad += vAlong / Math.max(0.005, c.castRadius);
          rightCount++;
          slipSum += Math.abs(c.slip);
          slipN++;
        }
      }

      const nImp = load * dt;
      c.worldNormalForce.copy(up).multiplyScalar(load);
      c.worldTangentialForce.copy(along).multiplyScalar(jAlong / dt).addScaledVector(side, jSide / dt);

      const slot = this._pending[pendingCount++];
      slot.ix = up.x * nImp + along.x * jAlong + side.x * jSide;
      slot.iy = up.y * nImp + along.y * jAlong + side.y * jSide;
      slot.iz = up.z * nImp + along.z * jAlong + side.z * jSide;
      slot.px = point.x;
      slot.py = point.y;
      slot.pz = point.z;
      slot.scrubY = jScrubY;
      const other = hit.collider.parent();
      slot.other = other && other.isDynamic() ? other : null;
    }

    // Pass 2: apply equal & opposite impulses (Newton's 3rd Law) + contact-patch scrub torque
    let totalScrubY = 0;
    for (let i = 0; i < pendingCount; i++) {
      const s = this._pending[i];
      const pt = { x: s.px, y: s.py, z: s.pz };
      this.body.applyImpulseAtPoint({ x: s.ix, y: s.iy, z: s.iz }, pt, true);
      s.other?.applyImpulseAtPoint({ x: -s.ix, y: -s.iy, z: -s.iz }, pt, true);
      totalScrubY += s.scrubY;
    }
    if (totalScrubY !== 0) {
      this.body.applyTorqueImpulse({ x: 0, y: totalScrubY, z: 0 }, false);
    }

    // Save reaction torque, static traction capacity & actual wheel rim speeds for next 960 Hz motor substep
    this.lastLoadLeftNm = loadLeftNmSum;
    this.lastLoadRightNm = loadRightNmSum;
    this.lastGripCapLeftNm = gripCapLeftNmSum;
    this.lastGripCapRightNm = gripCapRightNmSum;
    if (leftCount > 0 && rightCount > 0) {
      this.lastWheelSpeedLeftRad = speedLeftRad / leftCount;
      this.lastWheelSpeedRightRad = speedRightRad / rightCount;
      this.hasWheelFeedback = true;
    } else {
      this.hasWheelFeedback = false;
    }

    const avgSlip = slipN ? slipSum / slipN : 0;
    this.slip += (avgSlip - this.slip) * Math.min(1, dt * 8);
  }

  /** After the physics step: read real motion back into odometry, gyro, and arms. */
  postPhysics(dt: number) {
    const p = this.body.translation();
    const qr = this.body.rotation();
    this._q.set(qr.x, qr.y, qr.z, qr.w);
    const f = this._fwd.copy(FWD).applyQuaternion(this._q);
    const theta = Math.atan2(-f.z, f.x);
    this.drive.commit({ x: p.x, z: p.z, theta }, this.body.angvel().y, dt);
    this.imu.step(this.body, dt);
    for (const a of this.arms) a.postPhysics(dt, this.body);
  }

  addTo(scene: THREE.Object3D) {
    scene.add(this.object);
    for (const a of this.arms) scene.add(a.object);
    for (const ph of this.passiveHinges) scene.add(ph.object);
  }

  get ports(): Partial<Record<Port, PortDevice>> {
    return this.cfg.custom ? (this.cfg.custom.ports ?? {}) : DEFAULT_PORTS;
  }

  get hasHub() {
    return this.cfg.custom ? !!this.cfg.custom.hub : true;
  }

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
        stalled: () => m.stalled,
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
      stalled: () => arm.stalled,
      run: (v) => arm.run(v),
      hold: () => arm.hold(),
    };
  }

  syncWheels() {
    this.spinWheels(this.drive.left.angle, this.drive.right.angle);
  }

  dispose() {
    for (const a of this.arms) a.dispose();
    for (const ph of this.passiveHinges) ph.dispose();
    this.physics.unregisterBody(this.body);
    this.physics.untrack(this.body);
    this.physics.world.removeRigidBody(this.body);
    this.object.removeFromParent();
  }

  private quat() {
    const q = this.body.rotation();
    return new THREE.Quaternion(q.x, q.y, q.z, q.w);
  }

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
      material: "rubber_tire_soft",
      rolling: true,
    });
    const attachments = cfg.attachments.map((a) => ({ ...a, attachment: true }));
    const caster: SolidPart = {
      id: "caster",
      shape: { kind: "ball", radius: cfg.caster.radius },
      offset: [cfg.caster.x, cfg.caster.radius, cfg.caster.z ?? 0],
      color: 0x222222,
      material: "steel_ball",
      rolling: true,
    };
    if (cfg.custom && cfg.custom.parts.length > 0) return [wheel("wheelL", -cfg.axleTrack / 2), wheel("wheelR", cfg.axleTrack / 2), caster, ...attachments];
    return [
      {
        id: "chassis",
        shape: { kind: "box", size: [cfg.bodyLength, cfg.bodyHeight, cfg.bodyWidth] },
        offset: [chassisX, cfg.clearance + cfg.bodyHeight / 2, 0],
        color: 0xf2f2f2,
        material: "lego_abs_gloss",
      },
      {
        id: "hub",
        shape: { kind: "box", size: [0.088, 0.032, 0.056] },
        offset: [chassisX - 0.01, top + 0.016, 0],
        color: 0xffc400,
        material: "lego_abs_gloss",
      },
      wheel("wheelL", -cfg.axleTrack / 2),
      wheel("wheelR", cfg.axleTrack / 2),
      caster,
      ...attachments,
    ];
  }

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
      m.fromArray(def.matrix).premultiply(new THREE.Matrix4().makeTranslation(0, -r, -z));
      m.decompose(obj.position, obj.quaternion, obj.scale);
      pivot.add(obj);
    }
    const separate = new Set([
      ...(custom.arms ?? []).flatMap((a) => a.parts),
      ...(custom.passiveHinges ?? []).flatMap((ph) => ph.parts),
    ]);
    custom.parts.forEach((def, i) => {
      if (i === custom.wheels.left || i === custom.wheels.right || separate.has(i)) return;
      const obj = PartLibrary.instantiate(def.part, def.color);
      m.fromArray(def.matrix).decompose(obj.position, obj.quaternion, obj.scale);
      this.object.add(obj);
    });
    const DEG = Math.PI / 180;
    const gL = this.cfg.driveGearRatio?.left ?? 1;
    const gR = this.cfg.driveGearRatio?.right ?? 1;
    return (left: number, right: number) => {
      pivots[0].rotation.z = -left * gL * DEG;
      pivots[1].rotation.z = -right * gR * DEG;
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

    const decal = (w: number, d: number, color: number) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, 0.0005, d), new THREE.MeshStandardMaterial({ color, roughness: 0.4 }));
      mesh.userData.decal = true;
      return mesh;
    };
    const hub = meshes.get("hub")!;
    const screen = decal(0.03, 0.03, 0x222222);
    screen.position.set(hub.position.x, hub.position.y + 0.016 + 0.00025, 0);
    g.add(screen);
    const arrowShape = new THREE.Shape([new THREE.Vector2(0, 0.012), new THREE.Vector2(0.02, 0), new THREE.Vector2(0, -0.012)]);
    const arrow = new THREE.Mesh(
      new THREE.ShapeGeometry(arrowShape),
      new THREE.MeshStandardMaterial({ color: 0xffc400, side: THREE.DoubleSide }),
    );
    arrow.userData.decal = true;
    arrow.rotation.x = -Math.PI / 2;
    arrow.position.set(cfg.bodyFrontOffset - 0.03, cfg.clearance + cfg.bodyHeight + 0.0003, 0);
    g.add(arrow);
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

  /** Soft radial ambient-occlusion contact shadow under the chassis to visually ground the robot on the mat. */
  private addContactShadow() {
    if (typeof document === "undefined") return;
    const tex = contactShadowTexture();
    const L = Math.max(0.14, this.cfg.bodyLength * 1.25);
    const W = Math.max(0.14, (this.cfg.axleTrack + this.cfg.wheelWidth) * 1.28);
    const centerX = this.cfg.bodyFrontOffset - this.cfg.bodyLength * 0.5;
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(L, W),
      new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        opacity: 0.44,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
      }),
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(centerX, 0.0012, 0);
    mesh.renderOrder = 1;
    mesh.userData.decal = true;
    this.object.add(mesh);
  }
}

let cachedContactTex: THREE.CanvasTexture | null = null;
function contactShadowTexture(): THREE.CanvasTexture {
  if (cachedContactTex) return cachedContactTex;
  const size = 128;
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  const g = c.getContext("2d")!;
  const grad = g.createRadialGradient(size / 2, size / 2, size * 0.08, size / 2, size / 2, size * 0.48);
  grad.addColorStop(0, "rgba(0,0,0,0.85)");
  grad.addColorStop(0.55, "rgba(0,0,0,0.38)");
  grad.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  cachedContactTex = new THREE.CanvasTexture(c);
  return cachedContactTex;
}

function quatY(theta: number) {
  return { x: 0, y: Math.sin(theta / 2), z: 0, w: Math.cos(theta / 2) };
}
