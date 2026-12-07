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

  /** Normalized voltage scale relative to nominal 8.4V. */
  get busScale(): number {
    return this.busVoltageV / BATTERY_CONSTANTS.nominalVoltageV;
  }

  /** Nominal scale based on SoC alone (without transient sag). */
  get nominalScale(): number {
    return voltageFactor(this.socPercent);
  }

  /** Update instantaneous bus voltage from the sum of motor currents over dt. */
  update(motorCurrentSumA: number, dt: number) {
    const I = BATTERY_CONSTANTS.hubQuiescentA + Math.max(0, motorCurrentSumA);
    this.totalCurrentA = I;
    const voc = openCircuitVoltage(this.socPercent);
    this.busVoltageV = Math.max(BATTERY_CONSTANTS.minBusVoltageV, voc - I * BATTERY_CONSTANTS.internalResistanceOhm);
    // Gentle real coulomb counting over match duration
    const dSoc = (I * dt / BATTERY_CONSTANTS.capacityAs) * 100;
    this.socPercent = Math.max(50, this.socPercent - dSoc);
  }
}

/**
 * Electromechanical DC Motor + Planetary Gearbox Backlash + Closed-Loop SPIKE Hub PID.
 *
 * Equations (run at 960 Hz = 4 substeps per 240 Hz physics tick):
 *   I = (u * V_bus - K_e * omega_m) / R_m
 *   tau_shaft = eta * K_t * I - tau_cog * tanh(omega_m / w_eps) - b_m * omega_m
 *   J_eq * d(omega_m)/dt = tau_shaft - tau_gear_load
 *   tau_gear_load = backlashSpring(theta_m - theta_out, backlashDeg)
 *
 * When a wheel hits a wall with high grip, tau_gear_load rises up to stall torque,
 * physically halting the motor rotor and encoder instead of letting the encoder spin open-loop!
 */
export class ElectromechMotor {
  readonly spec: ElectromechMotorSpec;
  /** Commanded target speed (deg/s). */
  targetDegPerSec = 0;
  /** Internal motor rotor speed (rad/s) and angle (rad). */
  rotorSpeedRad = 0;
  rotorAngleRad = 0;
  /** Output shaft angle (rad) & speed (rad/s) after planetary gearbox backlash. */
  outputAngleRad = 0;
  outputSpeedRad = 0;
  /** Active stop behavior when targetDegPerSec === 0. */
  stopMode: MotorStopMode = "brake";
  /** Gearbox backlash deadzone (deg); 0 in ideal mode, ~3.5-5.5 deg in tournament/stress. */
  backlashDeg = 0;
  /** Live PWM duty cycle [-1, 1]. */
  pwm = 0;
  /** Live electrical current (A). */
  currentA = 0;
  /** Live torque delivered at the output shaft (N·m). */
  outputTorqueNm = 0;
  /** True when motor is stalled under heavy load. */
  stalled = false;
  /** Continuous stall timer (s). */
  private stallTimer = 0;
  /** PID integral accumulator for speed control. */
  private pidIntegral = 0;
  /** Effective max speed cap override (deg/s) from RobotConfig. */
  private readonly maxSpeedOverrideDeg: number;
  private readonly accelOverrideDeg: number;
  /** Smoothed speed command (deg/s) for trapezoidal ramp. */
  private rampedTargetDeg = 0;
  /** Computed motor constants K_e (V·s/rad) and K_t (N·m/A). */
  private readonly ke: number;
  private readonly kt: number;

  constructor(size: MotorSize, maxSpeedDeg?: number, accelDeg = 4000) {
    this.spec = MOTOR_SPECS[size];
    this.maxSpeedOverrideDeg = maxSpeedDeg ?? this.spec.maxSpeed;
    this.accelOverrideDeg = accelDeg;
    const wNoLoad = this.maxSpeedOverrideDeg * DEG;
    // Calibrate K_e so no-load speed at V_nom matches maxSpeedOverrideDeg,
    // and K_t so stall torque at V_nom matches spec.torque!
    this.ke = this.spec.nominalVoltage / Math.max(1e-3, wNoLoad);
    const iStall = this.spec.nominalVoltage / this.spec.resistanceOhm;
    this.kt = this.spec.torque / Math.max(1e-3, iStall * this.spec.gearboxEfficiency);
  }

  /** Effective voltage-scaled max speed (deg/s). */
  effectiveMaxSpeed(busScale: number): number {
    return this.maxSpeedOverrideDeg * busScale;
  }

  /**
   * Advance the motor electromechanical dynamics by one substep `dt` (typically 1/960 s).
   * `externalLoadTorqueNm` is the physical reaction torque pushed back from the wheel/arm (N·m).
   * `externalOutputSpeedRad` is the actual physical speed of the driven wheel rim / arm (rad/s).
   * `coupledToBody` indicates whether externalOutputSpeedRad is mechanically locked to the wheel.
   */
  step(
    dt: number,
    busVoltageV: number,
    externalLoadTorqueNm: number,
    externalOutputSpeedRad?: number,
    coupledToBody = false,
  ) {
    const busScale = busVoltageV / this.spec.nominalVoltage;
    const capDeg = this.maxSpeedOverrideDeg * busScale;
    const clampedTarget = Math.max(-capDeg, Math.min(capDeg, this.targetDegPerSec));

    // Trapezoidal acceleration limiter (like SPIKE hub firmware motion profile)
    const maxDv = this.accelOverrideDeg * busScale * dt;
    const dv = clampedTarget - this.rampedTargetDeg;
    this.rampedTargetDeg += Math.abs(dv) <= maxDv ? dv : Math.sign(dv) * maxDv;

    const targetRad = this.rampedTargetDeg * DEG;
    const w = this.rotorSpeedRad;

    // Hub firmware closed-loop controller
    if (Math.abs(this.targetDegPerSec) < 0.5 && this.stopMode === "coast") {
      this.pwm = 0;
      this.pidIntegral = 0;
    } else if (Math.abs(this.targetDegPerSec) < 0.5 && this.stopMode === "brake" && Math.abs(w) < 0.05) {
      this.pwm = 0;
      this.pidIntegral *= 0.8;
    } else {
      const err = targetRad - w;
      const ff = (targetRad * this.ke) / Math.max(1, busVoltageV);
      const kp = 0.24;
      const ki = 1.8;
      this.pidIntegral = Math.max(-0.45, Math.min(0.45, this.pidIntegral + err * ki * dt));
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

    // Shaft electromagnetic + gearbox friction torque
    const tauElec = this.kt * current * this.spec.gearboxEfficiency;
    const tauCog = this.spec.coggingTorqueNm * Math.tanh(w / 0.35);
    const tauVisc = this.spec.viscousDamping * w;
    const tauNetDrive = tauElec - tauCog - tauVisc;

    // Gearbox backlash coupling between rotor and output shaft
    const halfDead = (this.backlashDeg * DEG) * 0.5;
    let tauLoad = externalLoadTorqueNm;

    if (halfDead > 1e-6 && coupledToBody && externalOutputSpeedRad !== undefined) {
      this.outputSpeedRad = externalOutputSpeedRad;
      this.outputAngleRad += this.outputSpeedRad * dt;
      const diff = this.rotorAngleRad - this.outputAngleRad;
      const relW = this.rotorSpeedRad - this.outputSpeedRad;
      if (Math.abs(diff) <= halfDead) {
        // Inside backlash deadzone: rotor spins freely without transmitting torque to wheel!
        tauLoad = 0;
        this.outputTorqueNm = 0;
      } else {
        const pen = diff > 0 ? diff - halfDead : diff + halfDead;
        const kGear = 18.0; // N·m/rad tooth stiffness
        const cGear = 0.12; // N·m·s/rad gear contact damping
        const tauMesh = kGear * pen + cGear * relW;
        const maxT = this.spec.torque * busScale;
        tauLoad = Math.max(-maxT, Math.min(maxT, tauMesh));
        this.outputTorqueNm = tauLoad;
      }
    } else {
      this.outputTorqueNm = tauNetDrive;
    }

    // Integrate rotor angular velocity (clamped to physical no-load + stall stability)
    const jEff = this.spec.reflectedInertia;
    const alpha = (tauNetDrive - tauLoad) / jEff;
    this.rotorSpeedRad += alpha * dt;

    // Prevent unphysical reverse runaway when braking
    if (Math.abs(this.targetDegPerSec) < 0.5 && this.stopMode === "brake" && Math.abs(this.rotorSpeedRad) < 0.08 && Math.abs(tauLoad) < this.spec.coggingTorqueNm * 1.5) {
      this.rotorSpeedRad = 0;
    }

    // Clamp rotor speed cleanly to mechanical no-load ceiling
    const maxW = this.maxSpeedOverrideDeg * DEG * busScale * 1.05;
    if (Math.abs(this.rotorSpeedRad) > maxW) this.rotorSpeedRad = Math.sign(this.rotorSpeedRad) * maxW;

    this.rotorAngleRad += this.rotorSpeedRad * dt;
    if (halfDead <= 1e-6 || !coupledToBody) {
      this.outputAngleRad = this.rotorAngleRad;
      this.outputSpeedRad = this.rotorSpeedRad;
    }

    // Stall detector (mirrors real SPIKE hub stall flag)
    const stallCurrentThreshold = (busVoltageV / this.spec.resistanceOhm) * 0.68;
    const isTryingToMove = Math.abs(this.targetDegPerSec) > 15;
    if (isTryingToMove && Math.abs(this.currentA) > stallCurrentThreshold && Math.abs(this.rotorSpeedRad) < 0.25) {
      this.stallTimer += dt;
    } else {
      this.stallTimer = Math.max(0, this.stallTimer - dt * 3);
    }
    this.stalled = this.stallTimer > 0.08;
  }

  /** Maximum torque currently available at the output shaft (N·m). */
  availableTorqueNm(busVoltageV: number): number {
    const busScale = busVoltageV / this.spec.nominalVoltage;
    const wMax = Math.max(1e-3, this.maxSpeedOverrideDeg * DEG * busScale);
    const speedFrac = Math.min(0.95, Math.abs(this.rotorSpeedRad) / wMax);
    // Real DC motor torque-speed droop + stall torque limit
    const droop = Math.max(0.18, 1 - 0.72 * speedFrac);
    return this.spec.torque * busScale * droop;
  }

  /** True if the gearbox is currently inside its angular backlash deadzone. */
  get inBacklash(): boolean {
    if (this.backlashDeg <= 0) return false;
    return Math.abs(this.rotorAngleRad - this.outputAngleRad) < (this.backlashDeg * DEG) * 0.48;
  }

  /** Quantized SPIKE Prime encoder angle (1° resolution in realistic mode, exact otherwise). */
  encoderDeg(quantize = false): number {
    const deg = this.rotorAngleRad / DEG;
    return quantize ? Math.round(deg) : deg;
  }

  /** Measured shaft speed (deg/s). */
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
  }
}
