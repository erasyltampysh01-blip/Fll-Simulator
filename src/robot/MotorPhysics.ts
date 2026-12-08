import { MOTOR_SPECS, type ElectromechMotorSpec, type MotorSize } from "./config";
import { openCircuitVoltage, voltageFactor } from "../physics/conditions";

const DEG = Math.PI / 180;

export type MotorStopMode = "hold" | "brake" | "coast";

/** Shared 2S Li-Ion SPIKE Prime battery pack constants (SI units). */
export const BATTERY_CONSTANTS = {
  nominalVoltageV: 8.4,
  /** Internal pack + connector + H-bridge resistance, Ohm. */
  internalResistanceOhm: 0.16,
  /** Pack capacity in Ampere-seconds (2100 mAh = 7560 A·s). */
  capacityAs: 7560,
  /** Minimum brownout clamp voltage, V. */
  minBusVoltageV: 5.5,
  /** Idle hub electronics quiescent draw, A. */
  hubQuiescentA: 0.08,
} as const;

/**
 * Shared 2S Li-Ion SPIKE Prime battery pack.
 * Models state-of-charge voltage curve + real-time bus voltage sag under simultaneous motor load:
 *   V_bus = V_oc(SoC) - R_int * (I_hub + sum(|I_motor|))
 */
export class BatteryPack {
  private socPercent = 100;
  private busVoltageV: number = BATTERY_CONSTANTS.nominalVoltageV;
  private totalCurrentA: number = BATTERY_CONSTANTS.hubQuiescentA;

  setPercent(percent: number) {
    this.socPercent = Math.max(50, Math.min(100, percent));
    this.busVoltageV = openCircuitVoltage(this.socPercent);
  }

  get percent(): number {
    return this.socPercent;
  }

  get openCircuitV(): number {
    return openCircuitVoltage(this.socPercent);
  }

  get voltageV(): number {
    return this.busVoltageV;
  }

  get currentA(): number {
    return this.totalCurrentA;
  }

  get busScale(): number {
    return this.busVoltageV / BATTERY_CONSTANTS.nominalVoltageV;
  }

  get nominalScale(): number {
    return voltageFactor(this.socPercent);
  }

  update(motorCurrentSumA: number, dt: number) {
    const I = BATTERY_CONSTANTS.hubQuiescentA + Math.max(0, motorCurrentSumA);
    this.totalCurrentA = I;
    const voc = openCircuitVoltage(this.socPercent);
    this.busVoltageV = Math.max(BATTERY_CONSTANTS.minBusVoltageV, voc - I * BATTERY_CONSTANTS.internalResistanceOhm);
    const dSoc = ((I * dt) / BATTERY_CONSTANTS.capacityAs) * 100;
    this.socPercent = Math.max(50, this.socPercent - dSoc);
  }
}

/**
 * Electromechanical DC Motor + True Kinematic Play Gearbox Backlash + Closed-Loop SPIKE Hub PID.
 *
 * Physics (960 Hz = 4 substeps per 240 Hz rigid-body step):
 * 1. Armature circuit: I = (u * V_bus - K_e * omega_m) / R_m
 * 2. Electromagnetic + gearbox friction torque:
 *      tau_shaft = eta * K_t * I - tau_cog * tanh(omega_m / w_eps) - b_m * omega_m
 * 3. True mechanical backlash play operator (half-play h = backlashDeg / 2):
 *    - When |theta_m - theta_out| < h: teeth are disengaged (inBacklash = true, zero load, zero drive)
 *    - When |theta_m - theta_out| >= h: teeth engage cleanly (theta_out tracks theta_m -/+ h),
 *      transmitting full wheel drive speed & feeling real external tire reaction torque!
 * 4. Static grip lock / real wall stall:
 *    - When tire grip torque exceeds available motor torque (tau_grip > |tau_drive|) and wheel is pinned
 *      against an obstacle, the shaft locks to the physical wheel speed -> rotor & encoder HALT,
 *      current spikes to I_stall, and `stalled` flips true!
 */
export class ElectromechMotor {
  readonly spec: ElectromechMotorSpec;
  targetDegPerSec = 0;
  rotorSpeedRad = 0;
  rotorAngleRad = 0;
  outputAngleRad = 0;
  outputSpeedRad = 0;
  stopMode: MotorStopMode = "brake";
  backlashDeg = 0;
  pwm = 0;
  currentA = 0;
  outputTorqueNm = 0;
  stalled = false;
  private stallTimer = 0;
  private pidIntegral = 0;
  private readonly maxSpeedOverrideDeg: number;
  private readonly accelOverrideDeg: number;
  private rampedTargetDeg = 0;
  private readonly ke: number;
  private readonly kt: number;
  private _inBacklash = false;

  constructor(size: MotorSize, maxSpeedDeg?: number, accelDeg = 4000) {
    this.spec = MOTOR_SPECS[size];
    this.maxSpeedOverrideDeg = maxSpeedDeg ?? this.spec.maxSpeed;
    this.accelOverrideDeg = accelDeg;
    const wNoLoad = this.maxSpeedOverrideDeg * DEG;
    this.ke = this.spec.nominalVoltage / Math.max(1e-3, wNoLoad);
    const iStall = this.spec.nominalVoltage / this.spec.resistanceOhm;
    this.kt = this.spec.torque / Math.max(1e-3, iStall * this.spec.gearboxEfficiency);
  }

  effectiveMaxSpeed(busScale: number): number {
    return this.maxSpeedOverrideDeg * busScale;
  }

  /**
   * Advance motor electromechanical state by one substep `dt` (typically 1/960 s).
   * - `externalLoadTorqueNm`: actual longitudinal tire reaction torque pushed back from the wheel (N·m).
   * - `wheelSpeedRad`: actual physical angular velocity of the wheel on the mat (v_along / R).
   * - `tireGripTorqueCapNm`: maximum torque the tire can support on the mat before breaking traction (mu * N * R).
   */
  step(
    dt: number,
    busVoltageV: number,
    externalLoadTorqueNm: number,
    wheelSpeedRad?: number,
    tireGripTorqueCapNm?: number,
  ) {
    const busScale = busVoltageV / this.spec.nominalVoltage;
    const capDeg = this.maxSpeedOverrideDeg * busScale;
    const clampedTarget = Math.max(-capDeg, Math.min(capDeg, this.targetDegPerSec));

    // Trapezoidal acceleration profile
    const maxDv = this.accelOverrideDeg * busScale * dt;
    const dv = clampedTarget - this.rampedTargetDeg;
    this.rampedTargetDeg += Math.abs(dv) <= maxDv ? dv : Math.sign(dv) * maxDv;

    const targetRad = this.rampedTargetDeg * DEG;
    const w = this.rotorSpeedRad;

    // SPIKE Hub closed-loop speed controller
    if (Math.abs(this.targetDegPerSec) < 0.5 && this.stopMode === "coast") {
      this.pwm = 0;
      this.pidIntegral = 0;
    } else if (Math.abs(this.targetDegPerSec) < 0.5 && this.stopMode === "brake" && Math.abs(w) < 0.05) {
      this.pwm = 0;
      this.pidIntegral *= 0.8;
    } else {
      const err = targetRad - w;
      const ff = (targetRad * this.ke) / Math.max(1, busVoltageV);
      const kp = 0.28;
      const ki = 2.2;
      this.pidIntegral = Math.max(-0.55, Math.min(0.55, this.pidIntegral + err * ki * dt));
      this.pwm = Math.max(-1, Math.min(1, ff + kp * err + this.pidIntegral));
    }

    // Electrical armature equation
    const backEmf = this.ke * w;
    const vApplied = this.pwm * busVoltageV;
    const current =
      Math.abs(this.targetDegPerSec) < 0.5 && this.stopMode === "coast"
        ? 0
        : (vApplied - backEmf) / this.spec.resistanceOhm;
    this.currentA = current;

    // Electromagnetic + internal gearbox friction torque
    const tauElec = this.kt * current * this.spec.gearboxEfficiency;
    const tauCog = this.spec.coggingTorqueNm * Math.tanh(w / 0.35);
    const tauVisc = this.spec.viscousDamping * w;
    const tauNetDrive = tauElec - tauCog - tauVisc;

    // True play-operator gearbox backlash with smooth engagement (zero square-wave chatter!):
    // Rotor moves freely inside [-halfDead, +halfDead] relative to outputAngleRad.
    // Once contact is established on either flank, teeth stay smoothly engaged while driving
    // in that direction, and only disengage when reversing across the deadzone!
    const halfDead = (this.backlashDeg * DEG) * 0.5;
    const relPos = this.rotorAngleRad - this.outputAngleRad;
    const tol = 1e-4;
    let engaged = halfDead <= 1e-6;
    if (!engaged) {
      if (relPos >= halfDead - tol && (tauNetDrive >= -0.002 || this.rotorSpeedRad > 0.05)) engaged = true;
      else if (relPos <= -halfDead + tol && (tauNetDrive <= 0.002 || this.rotorSpeedRad < -0.05)) engaged = true;
    }
    this._inBacklash = !engaged;

    // Compute physical reaction torque from the driven wheel:
    // If the tire is pinned with static grip exceeding motor torque (tau_grip > |tau_drive|),
    // the tire cannot slip — it locks the rotor toward the actual physical wheel speed (true stall!).
    let tauLoad = 0;
    let gripLocked = false;
    if (engaged) {
      if (
        wheelSpeedRad !== undefined &&
        tireGripTorqueCapNm !== undefined &&
        tireGripTorqueCapNm > Math.abs(tauNetDrive) * 1.02 &&
        Math.abs(wheelSpeedRad) < Math.abs(this.rampedTargetDeg * DEG) * 0.25 &&
        Math.abs(this.rampedTargetDeg) > 15
      ) {
        // Static tire traction exceeds motor stall torque: physical wall/obstacle stall!
        gripLocked = true;
        const jEff = this.spec.reflectedInertia;
        const tauLock = tauNetDrive + ((this.rotorSpeedRad - wheelSpeedRad) * jEff) / Math.max(dt * 2, 1e-4);
        tauLoad = Math.max(-tireGripTorqueCapNm, Math.min(tireGripTorqueCapNm, tauLock));
      } else {
        tauLoad = externalLoadTorqueNm;
      }
      this.outputTorqueNm = tauLoad;
    } else {
      this.outputTorqueNm = 0;
    }

    // Integrate rotor velocity
    const jEff = this.spec.reflectedInertia;
    const alpha = (tauNetDrive - tauLoad) / jEff;
    this.rotorSpeedRad += alpha * dt;

    if (gripLocked && wheelSpeedRad !== undefined && Math.abs(this.rotorSpeedRad - wheelSpeedRad) < 0.3) {
      this.rotorSpeedRad = wheelSpeedRad;
    }

    if (
      Math.abs(this.targetDegPerSec) < 0.5 &&
      this.stopMode === "brake" &&
      Math.abs(this.rotorSpeedRad) < 0.08 &&
      Math.abs(tauLoad) < this.spec.coggingTorqueNm * 1.5
    ) {
      this.rotorSpeedRad = 0;
    }

    const maxW = this.maxSpeedOverrideDeg * DEG * busScale * 1.05;
    if (Math.abs(this.rotorSpeedRad) > maxW) this.rotorSpeedRad = Math.sign(this.rotorSpeedRad) * maxW;

    this.rotorAngleRad += this.rotorSpeedRad * dt;

    // Advance output shaft smoothly through the play operator (no step-to-step zero dropouts!)
    if (halfDead <= 1e-6) {
      this.outputAngleRad = this.rotorAngleRad;
      this.outputSpeedRad = this.rotorSpeedRad;
    } else {
      const nextDiff = this.rotorAngleRad - this.outputAngleRad;
      if (nextDiff > halfDead) {
        this.outputAngleRad = this.rotorAngleRad - halfDead;
        this.outputSpeedRad = this.rotorSpeedRad;
        this._inBacklash = false;
      } else if (nextDiff < -halfDead) {
        this.outputAngleRad = this.rotorAngleRad + halfDead;
        this.outputSpeedRad = this.rotorSpeedRad;
        this._inBacklash = false;
      } else {
        // Inside backlash deadzone: output shaft smoothly coasts down instead of snapping to 0
        this.outputSpeedRad *= Math.exp(-dt * 25);
        this._inBacklash = true;
      }
    }

    // Stall detector (mirrors real SPIKE Hub stall flag)
    const stallCurrentThreshold = (busVoltageV / this.spec.resistanceOhm) * 0.65;
    const isTryingToMove = Math.abs(this.targetDegPerSec) > 15;
    if (isTryingToMove && Math.abs(this.currentA) > stallCurrentThreshold && Math.abs(this.rotorSpeedRad) < 0.35) {
      this.stallTimer += dt;
    } else {
      this.stallTimer = Math.max(0, this.stallTimer - dt * 3);
    }
    this.stalled = this.stallTimer > 0.08;
  }

  availableTorqueNm(busVoltageV: number): number {
    const busScale = busVoltageV / this.spec.nominalVoltage;
    const wMax = Math.max(1e-3, this.maxSpeedOverrideDeg * DEG * busScale);
    const speedFrac = Math.min(0.95, Math.abs(this.rotorSpeedRad) / wMax);
    const droop = Math.max(0.18, 1 - 0.72 * speedFrac);
    return this.spec.torque * busScale * droop;
  }

  /** True if the gearbox is currently inside its angular backlash deadzone. */
  get inBacklash(): boolean {
    return this._inBacklash;
  }

  encoderDeg(quantize = false): number {
    const deg = this.rotorAngleRad / DEG;
    return quantize ? Math.round(deg) : deg;
  }

  speedDeg(): number {
    return this.rotorSpeedRad / DEG;
  }

  reset() {
    this.targetDegPerSec = 0;
    this.rampedTargetDeg = 0;
    this.rotorSpeedRad = 0;
    this.rotorAngleRad = 0;
    this.outputAngleRad = 0;
    this.outputSpeedRad = 0;
    this.pwm = 0;
    this.currentA = 0;
    this.outputTorqueNm = 0;
    this.stalled = false;
    this.stallTimer = 0;
    this.pidIntegral = 0;
    this._inBacklash = false;
  }
}
