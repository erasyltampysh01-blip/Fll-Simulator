import type { RobotConfig } from "./config";

const DEG = Math.PI / 180;

/** A motor with speed ramping and an encoder (degrees). */
export class Motor {
  target = 0; // deg/s
  speed = 0; // deg/s
  angle = 0; // encoder, deg

  constructor(private readonly maxSpeed: number, private readonly accel: number) {}

  setSpeed(degPerSec: number) {
    this.target = Math.max(-this.maxSpeed, Math.min(this.maxSpeed, degPerSec));
  }

  update(dt: number) {
    const dv = this.target - this.speed;
    const maxDv = this.accel * dt;
    this.speed += Math.abs(dv) <= maxDv ? dv : Math.sign(dv) * maxDv;
    this.angle += this.speed * dt;
  }

  reset() {
    this.target = this.speed = this.angle = 0;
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
  /** Rim speed of each wheel, m/s (with this robot's slip and noise). */
  left: number;
  right: number;
  /** The same as body motion: forward speed m/s, yaw rate rad/s counter-clockwise. */
  v: number;
  omega: number;
}

/**
 * Motors, encoders and gyro. Motor speeds (with slip and noise) give each wheel's
 * rim speed; Robot.ts turns that into grip-limited forces at each tire.
 */
export class DriveSim {
  readonly left: Motor;
  readonly right: Motor;
  pose: Pose = { x: 0, z: 0, theta: 0 };

  private slipL = 1;
  private slipR = 1;
  private gyroBias = 0;
  private gyroYaw = 0; // degrees, clockwise positive (like real hubs)
  private omega = 0; // rad/s, actual

  constructor(private cfg: RobotConfig) {
    this.left = new Motor(cfg.maxMotorSpeed, cfg.motorAccel);
    this.right = new Motor(cfg.maxMotorSpeed, cfg.motorAccel);
    this.randomizeImperfections();
  }

  randomizeImperfections() {
    const s = this.cfg.slipPercent / 100;
    this.slipL = 1 - Math.random() * s;
    this.slipR = 1 - Math.random() * s;
    this.gyroBias = (Math.random() * 2 - 1) * this.cfg.gyroDriftDegPerSec;
  }

  /** Advances the motors and returns the body velocity the wheels ask for. */
  step(dt: number): DriveTarget {
    this.left.update(dt);
    this.right.update(dt);
    const r = this.cfg.wheelDiameter / 2;
    const n = this.cfg.wheelNoisePercent / 100;
    const vl = this.left.speed * DEG * r * this.slipL * (1 + (Math.random() * 2 - 1) * n);
    const vr = this.right.speed * DEG * r * this.slipR * (1 + (Math.random() * 2 - 1) * n);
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

  reset(pose: Pose) {
    this.left.reset();
    this.right.reset();
    this.pose = { ...pose };
    this.gyroYaw = 0;
    this.omega = 0;
    this.randomizeImperfections();
  }
}
