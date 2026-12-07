import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { SeededRNG } from "../physics/rng";

const DEG = Math.PI / 180;

/** Physical specifications of the SPIKE Prime 6-axis IMU (LSM6DS3TR-C). */
export const IMU_CONSTANTS = {
  /** Hardware polling rate (Hz) -> 10 ms sample latency. */
  sampleRateHz: 100,
  /** Angle random walk white noise std dev (deg/s per sqrt(Hz) equivalent per sample). */
  gyroWhiteNoiseDegPerSec: 0.14,
  /** Bias random walk step std dev (deg/s per sqrt(s)). */
  biasWalkDegPerSecSqrtS: 0.015,
  /** Accelerometer white noise std dev (m/s^2). */
  accelNoiseMps2: 0.04,
  /** Scale factor calibration tolerance (±1.2%). */
  scaleErrorRange: 0.012,
  /** Gyro ADC resolution (deg/s). */
  gyroQuantDegPerSec: 0.07,
} as const;

export interface ImuSample {
  /** Unwrapped yaw (deg, clockwise positive like SPIKE Hub). */
  yaw: number;
  /** Pitch (deg, nose up positive). */
  pitch: number;
  /** Roll (deg, right side down positive). */
  roll: number;
  /** 3-axis angular rate in hub frame (deg/s). */
  gyro: [number, number, number];
  /** 3-axis specific force (linear accel - gravity) in hub frame (m/s^2). */
  accel: [number, number, number];
}

/**
 * Full 6-DoF SPIKE Prime IMU model:
 * - 3-axis gyroscope with bias random walk, white noise, scale factor error & 100 Hz latency
 * - 3-axis accelerometer measuring true world acceleration minus gravity in hub frame
 *   (captures real impact G-spikes when hitting walls or thresholds!)
 */
export class ImuSim {
  private readonly rng: SeededRNG;
  private realistic = false;
  private sampleAccum = 0;
  private biasX = 0;
  private biasY = 0;
  private biasZ = 0;
  private scaleY = 1;
  private prevVel = new THREE.Vector3();
  private curVel = new THREE.Vector3();
  private worldAccel = new THREE.Vector3();
  private hubAccel = new THREE.Vector3();
  private qInv = new THREE.Quaternion();
  private fwd = new THREE.Vector3();
  private right = new THREE.Vector3();

  readonly reading: ImuSample = {
    yaw: 0,
    pitch: 0,
    roll: 0,
    gyro: [0, 0, 0],
    accel: [0, 9.81, 0],
  };

  constructor(seed = 2026) {
    this.rng = new SeededRNG(seed ^ 0x51a7);
    this.randomizeCalibration(0);
  }

  configure(realistic: boolean, maxDriftDegPerSec: number, seed?: number) {
    this.realistic = realistic;
    if (seed !== undefined) this.rng.reseed(seed ^ 0x51a7);
    this.randomizeCalibration(maxDriftDegPerSec);
  }

  private randomizeCalibration(maxDriftDegPerSec: number) {
    this.biasX = this.rng.signed() * maxDriftDegPerSec;
    this.biasY = this.rng.signed() * maxDriftDegPerSec;
    this.biasZ = this.rng.signed() * maxDriftDegPerSec;
    this.scaleY = this.realistic ? 1 + this.rng.signed() * IMU_CONSTANTS.scaleErrorRange : 1;
  }

  step(body: RAPIER.RigidBody, dt: number) {
    const v = body.linvel();
    this.curVel.set(v.x, v.y, v.z);
    this.worldAccel.subVectors(this.curVel, this.prevVel).divideScalar(Math.max(1e-6, dt));
    this.prevVel.copy(this.curVel);

    const samplePeriod = 1 / IMU_CONSTANTS.sampleRateHz;
    this.sampleAccum += dt;
    if (this.realistic && this.sampleAccum < samplePeriod) return;
    const stepDt = this.realistic ? this.sampleAccum : dt;
    this.sampleAccum = 0;

    const r = body.rotation();
    const q = new THREE.Quaternion(r.x, r.y, r.z, r.w);
    this.qInv.copy(q).invert();

    // Specific force in hub frame: a_hub = R^T * (a_world - g_world)
    this.hubAccel.set(this.worldAccel.x, this.worldAccel.y + 9.81, this.worldAccel.z).applyQuaternion(this.qInv);
    if (this.realistic) {
      const n = IMU_CONSTANTS.accelNoiseMps2;
      this.hubAccel.x += this.rng.gaussian() * n;
      this.hubAccel.y += this.rng.gaussian() * n;
      this.hubAccel.z += this.rng.gaussian() * n;
    }

    // Gyroscope rates in deg/s
    const w = body.angvel();
    let gx = w.x / DEG + this.biasX;
    let gy = (-w.y / DEG) * this.scaleY + this.biasY; // clockwise positive yaw
    let gz = w.z / DEG + this.biasZ;

    if (this.realistic) {
      // Bias random walk
      const walk = IMU_CONSTANTS.biasWalkDegPerSecSqrtS * Math.sqrt(stepDt);
      this.biasX += this.rng.gaussian() * walk;
      this.biasY += this.rng.gaussian() * walk;
      this.biasZ += this.rng.gaussian() * walk;

      const wn = IMU_CONSTANTS.gyroWhiteNoiseDegPerSec;
      const quant = IMU_CONSTANTS.gyroQuantDegPerSec;
      gx = Math.round((gx + this.rng.gaussian() * wn) / quant) * quant;
      gy = Math.round((gy + this.rng.gaussian() * wn) / quant) * quant;
      gz = Math.round((gz + this.rng.gaussian() * wn) / quant) * quant;
    }

    this.reading.yaw += gy * stepDt;
    this.fwd.set(1, 0, 0).applyQuaternion(q);
    this.right.set(0, 0, 1).applyQuaternion(q);
    this.reading.pitch = (Math.asin(Math.max(-1, Math.min(1, this.fwd.y))) * 180) / Math.PI;
    this.reading.roll = (Math.asin(Math.max(-1, Math.min(1, -this.right.y))) * 180) / Math.PI;
    this.reading.gyro[0] = gx;
    this.reading.gyro[1] = gy;
    this.reading.gyro[2] = gz;
    this.reading.accel[0] = this.hubAccel.x;
    this.reading.accel[1] = this.hubAccel.y;
    this.reading.accel[2] = this.hubAccel.z;
  }

  reset(yaw = 0) {
    this.sampleAccum = 0;
    this.prevVel.set(0, 0, 0);
    this.reading.yaw = yaw;
    this.reading.pitch = 0;
    this.reading.roll = 0;
    this.reading.gyro = [0, 0, 0];
    this.reading.accel = [0, 9.81, 0];
  }
}
