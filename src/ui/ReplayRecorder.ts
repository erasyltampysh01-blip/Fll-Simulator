import type { Robot } from "../robot/Robot";

export interface ReplayFrame {
  t: number;
  x: number;
  y: number;
  z: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  leftAngle: number;
  rightAngle: number;
  busVoltageV: number;
  currentA: number;
  slipping: boolean;
}

const MAX_REPLAY_FRAMES = 900; // 15 seconds at 60 Hz

/**
 * Circular 15-second physics telemetry & pose replay recorder for slow-motion debugging.
 */
export class ReplayRecorder {
  private readonly frames: ReplayFrame[] = [];
  private simTime = 0;
  private active = true;

  record(robot: Robot, dt: number) {
    if (!this.active) return;
    this.simTime += dt;
    const p = robot.body.translation();
    const q = robot.body.rotation();
    const elec = robot.electricalTelemetry;
    this.frames.push({
      t: this.simTime,
      x: p.x,
      y: p.y,
      z: p.z,
      qx: q.x,
      qy: q.y,
      qz: q.z,
      qw: q.w,
      leftAngle: robot.drive.left.angle,
      rightAngle: robot.drive.right.angle,
      busVoltageV: elec.busVoltageV,
      currentA: elec.totalCurrentA,
      slipping: robot.isSlipping,
    });
    if (this.frames.length > MAX_REPLAY_FRAMES) this.frames.shift();
  }

  get length(): number {
    return this.frames.length;
  }

  get snapshot(): readonly ReplayFrame[] {
    return this.frames;
  }

  clear() {
    this.frames.length = 0;
    this.simTime = 0;
  }
}
