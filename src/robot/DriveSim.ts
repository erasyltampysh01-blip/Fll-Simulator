import type { RobotConfig } from "./config";
import { SeededRNG } from "../physics/rng";
import { BatteryPack, ElectromechMotor, type MotorStopMode } from "./MotorPhysics";

const DEG = Math.PI / 180;

/**
 * A drive motor facade backed by the 960 Hz ElectromechMotor physics model.
 * Keeps 100% API compatibility with existing programs & tests (`target`, `speed`, `angle`, `setSpeed`)
 * while providing real stall feedback, gearbox backlash, current draw, and stop modes.
 */
export class Motor {
  readonly phys: ElectromechMotor;
  /** Live voltage scale (updated from BatteryPack / SimConditions). */
  powerScale = 1;
  private quantizeEncoder = false;

  constructor(private readonly maxSpeed: number, accel: number) {
    this.phys = new ElectromechMotor("large", maxSpeed, accel);
  }

  get target(): number {
    return this.phys.targetDegPerSec;
  }

  set target(v: number) {
    this.phys.targetDegPerSec = v;
  }

  /** Actual measured motor shaft speed (deg/s), reflecting load & stall. */
  get speed(): number {
    return this.phys.speedDeg();
  }

  /** Actual measured motor encoder angle (deg), halting if physically stalled! */
  get angle(): number {
    return this.phys.encoderDeg(this.quantizeEncoder);
  }

  get stalled(): boolean {
    return this.phys.stalled;
  }

  get currentA(): number {
    return this.phys.currentA;
  }

  get effectiveMaxSpeed(): number {
    return this.maxSpeed * this.powerScale;
  }

  setStopMode(mode: MotorStopMode) {
    this.phys.stopMode = mode;
  }

  setBacklash(deg: number) {
    this.phys.backlashDeg = Math.max(0, deg);
  }

  setQuantize(on: boolean) {
    this.quantizeEncoder = on;
  }

  setSpeed(degPerSec: number) {
    const cap = this.effectiveMaxSpeed;
    this.phys.targetDegPerSec = Math.max(-cap, Math.min(cap, degPerSec));
  }

  /** Substep electromechanical update (called by Robot at 960 Hz or standalone at 240 Hz). */
  update(
    dt: number,
    busVoltageV = 8.4 * this.powerScale,
    loadTorqueNm = 0,
    wheelSpeedRad?: number,
    tireGripTorqueCapNm?: number,
  ) {
    this.phys.step(dt, busVoltageV, loadTorqueNm, wheelSpeedRad, tireGripTorqueCapNm);
  }

  reset() {
    this.phys.reset();
  }
}

export interface Pose {
  x: number;
  z: number;
  /** Yaw in radians, counter-clockwise seen from above; 0 = facing +X. */
  theta: number;
}

/** What the wheels are trying to do this step. */
export interface DriveTarget {
  /** Rim speed of each primary side, m/s (with robot slip, noise, and gear ratio). */
  left: number;
  right: number;
  /** The same as body motion: forward speed m/s, yaw rate rad/s counter-clockwise. */
  v: number;
  omega: number;
}

/**
 * Motors, shared 2S battery pack, deterministic imperfections, encoders and gyro.
 * Motor speeds (coupled with real tire load feedback) drive each wheel's rim speed.
 */
export class DriveSim {
  readonly left: Motor;
  readonly right: Motor;
  readonly battery = new BatteryPack();
  pose: Pose = { x: 0, z: 0, theta: 0 };

  private readonly rng: SeededRNG;
  private slipL = 1;
  private slipR = 1;
  /** Smoothly correlated Ornstein-Uhlenbeck tire micro-slip noise (eliminates 240 Hz white-noise jitter!). */
  private smoothNoiseL = 0;
  private smoothNoiseR = 0;
  private gyroBias = 0;
  private gyroYaw = 0; // degrees, clockwise positive (like real hubs)
  private omega = 0; // rad/s, actual
  private slipPercent: number;
  private wheelNoisePercent: number;
  private gyroDriftDegPerSec: number;

  constructor(private cfg: RobotConfig, rng?: SeededRNG) {
    this.rng = rng ?? new SeededRNG(2026);
    this.left = new Motor(cfg.maxMotorSpeed, cfg.motorAccel);
    this.right = new Motor(cfg.maxMotorSpeed, cfg.motorAccel);
    this.slipPercent = cfg.slipPercent;
    this.wheelNoisePercent = cfg.wheelNoisePercent;
    this.gyroDriftDegPerSec = cfg.gyroDriftDegPerSec;
    this.randomizeImperfections();
  }

  /** Update live tournament realism parameters without rebuilding the robot. */
  setEnvironment(env: {
    powerScale: number;
    batteryPercent?: number;
    slipPercent: number;
    wheelNoisePercent: number;
    gyroDriftDegPerSec: number;
    motorBacklashDeg?: number;
    realisticSensors?: boolean;
    seed?: number;
  }) {
    this.left.powerScale = env.powerScale;
    this.right.powerScale = env.powerScale;
    if (env.batteryPercent !== undefined) this.battery.setPercent(env.batteryPercent);
    if (env.motorBacklashDeg !== undefined) {
      this.left.setBacklash(env.motorBacklashDeg);
      this.right.setBacklash(env.motorBacklashDeg);
    }
    if (env.realisticSensors !== undefined) {
      this.left.setQuantize(env.realisticSensors);
      this.right.setQuantize(env.realisticSensors);
    }
    if (env.seed !== undefined) this.rng.reseed(env.seed);

    const changed =
      this.slipPercent !== env.slipPercent ||
      this.wheelNoisePercent !== env.wheelNoisePercent ||
      this.gyroDriftDegPerSec !== env.gyroDriftDegPerSec;
    this.slipPercent = env.slipPercent;
    this.wheelNoisePercent = env.wheelNoisePercent;
    this.gyroDriftDegPerSec = env.gyroDriftDegPerSec;
    if (changed) this.randomizeImperfections();
  }

  randomizeImperfections() {
    const s = this.slipPercent / 100;
    this.slipL = 1 - this.rng.next() * s;
    this.slipR = 1 - this.rng.next() * s;
    this.gyroBias = this.rng.signed() * this.gyroDriftDegPerSec;
  }

  /**
   * Advances both drive motors through 4 electromechanical substeps (960 Hz)
   * with real reaction torque feedback from the tires and live battery bus sag!
   */
  step(
    dt: number,
    loadLeftNm = 0,
    loadRightNm = 0,
    wheelSpeedLeftRad?: number,
    wheelSpeedRightRad?: number,
    extraCurrentA = 0,
    gripCapLeftNm?: number,
    gripCapRightNm?: number,
  ): DriveTarget {
    const substeps = 4;
    const subDt = dt / substeps;
    const gL = this.cfg.driveGearRatio?.left ?? 1;
    const gR = this.cfg.driveGearRatio?.right ?? 1;

    for (let i = 0; i < substeps; i++) {
      const vBus = this.battery.voltageV;
      const coupled = wheelSpeedLeftRad !== undefined && wheelSpeedRightRad !== undefined;
      this.left.update(
        subDt,
        vBus,
        loadLeftNm * Math.abs(gL),
        coupled ? wheelSpeedLeftRad! / gL : undefined,
        gripCapLeftNm !== undefined ? gripCapLeftNm * Math.abs(gL) : undefined,
      );
      this.right.update(
        subDt,
        vBus,
        loadRightNm * Math.abs(gR),
        coupled ? wheelSpeedRightRad! / gR : undefined,
        gripCapRightNm !== undefined ? gripCapRightNm * Math.abs(gR) : undefined,
      );
      const iSum = Math.abs(this.left.currentA) + Math.abs(this.right.currentA) + Math.abs(extraCurrentA);
      this.battery.update(iSum, subDt);
    }

    const r = this.cfg.wheelDiameter / 2;
    const n = this.wheelNoisePercent / 100;
    // Temporally correlated low-pass slip fluctuation (tau = 0.08 s): realistic surface variation without 240 Hz hammer jitter
    const alphaNoise = 1 - Math.exp(-dt / 0.08);
    this.smoothNoiseL += (this.rng.signed() * n - this.smoothNoiseL) * alphaNoise;
    this.smoothNoiseR += (this.rng.signed() * n - this.smoothNoiseR) * alphaNoise;
    const wOutL = this.left.phys.outputSpeedRad * gL;
    const wOutR = this.right.phys.outputSpeedRad * gR;
    const vl = wOutL * r * this.slipL * (1 + this.smoothNoiseL);
    const vr = wOutR * r * this.slipR * (1 + this.smoothNoiseR);
    return { left: vl, right: vr, v: (vl + vr) / 2, omega: (vr - vl) / this.cfg.axleTrack };
  }

  /** Feed back the pose and yaw rate the physics actually produced. */
  commit(pose: Pose, omega: number, dt: number) {
    this.pose = pose;
    this.omega = omega;
    this.gyroYaw += (-omega / DEG + this.gyroBias) * dt;
  }

  /** Gyro yaw in degrees, clockwise positive, unbounded. */
  get heading() {
    return this.gyroYaw;
  }

  /** Gyro angular rate, deg/s, clockwise positive. */
  get angularRate() {
    return -this.omega / DEG + this.gyroBias;
  }

  resetGyro(value = 0) {
    this.gyroYaw = value;
  }

  reset(pose: Pose, seed?: number) {
    if (seed !== undefined) this.rng.reseed(seed);
    this.left.reset();
    this.right.reset();
    this.pose = { ...pose };
    this.gyroYaw = 0;
    this.omega = 0;
    this.smoothNoiseL = 0;
    this.smoothNoiseR = 0;
    this.randomizeImperfections();
  }
}
