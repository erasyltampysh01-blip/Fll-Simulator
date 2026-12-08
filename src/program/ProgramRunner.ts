import type { HubMotor, Robot } from "../robot/Robot";
import { PORTS, type Port } from "../editor/design";
import type { RobotSensors } from "../robot/Sensors";
import { SensorMissing } from "../robot/Sensors";

/**
 * Runs a robot program (JavaScript with await) in lockstep with the physics.
 *
 * Every blocking call (drive.straight, wait…) returns a promise that the runner
 * resolves right after the physics step in which it finished; main.ts then lets
 * the program run (a macrotask hop) before the next step. So a program reacts in
 * the very next 1/240 s step, whatever the frame rate — like a real hub loop.
 */

export type RunState = "idle" | "running" | "done" | "stopped" | "error";

export interface LogLine {
  t: number;
  text: string;
  kind: "out" | "err" | "info";
}

interface Waiter {
  done: () => boolean;
  resolve: () => void;
  reject: (e: unknown) => void;
}

/** A motor controller, run before every physics step until finished. */
interface Motion {
  /** Ports it drives (a new command on any of them replaces it). */
  ports: string[];
  /** Sets the motor speeds; returns true when the move is done. */
  control: (dt: number) => boolean;
  /** Called once when it ends by itself (stop and hold the motors). */
  end: () => void;
  waiter?: Waiter;
}

class StopSignal extends Error {
  constructor() {
    super("stopped");
  }
}

const DEG = Math.PI / 180;
/** Wall-clock time a program may run without awaiting anything, ms. */
const LOOP_LIMIT_MS = 600;
/** Calls that take time: the program gets `await` added in front of them if missing. */
const BLOCKING =
  /(?<!await\s*)(?<![\w$.])((?:drive\.(?:straight|turn|curve))|(?:motor\.(?:runForDegrees|runForTime|runToPosition))|wait|waitUntil)\s*\(/g;
/** Acceleration of an arm motor's moves, deg/s². */
const ARM_ACCEL = 8000;

export class ProgramRunner {
  state: RunState = "idle";
  /** Simulated seconds since the program started. */
  time = 0;
  log: LogLine[] = [];
  /** Currently executing Scratch block ID (when running a block-compiled program). */
  activeBlockId: string | null = null;
  onChange: () => void = () => {};
  onStep: (blockId: string | null) => void = () => {};

  private waiters: Waiter[] = [];
  private motions = new Map<string, Motion>();
  private posOffset: Record<string, number> = {};
  private woke = false;
  private sliceStart = 0;
  private runId = 0;
  private settings = { speed: 300, turnRate: 150, useGyro: false };
  private encOffset = { left: 0, right: 0 };
  private yawOffset = 0;
  private distOffset = 0;
  private channel = new MessageChannel();
  private hop: (() => void) | null = null;

  constructor(
    private readonly robot: () => Robot,
    private readonly sensors: RobotSensors,
  ) {
    this.channel.port1.onmessage = () => {
      const h = this.hop;
      this.hop = null;
      h?.();
    };
  }

  get running() {
    return this.state === "running";
  }

  /** Start `code` on the robot (the field should be reset first). */
  start(code: string) {
    this.stop(false);
    const id = ++this.runId;
    this.state = "running";
    this.time = 0;
    this.log = [];
    this.activeBlockId = null;
    this.onStep(null);
    this.settings = { speed: 300, turnRate: 150, useGyro: false };
    const d = this.robot().drive;
    this.encOffset = { left: d.left.angle, right: d.right.angle };
    this.yawOffset = d.heading;
    this.distOffset = 0;
    this.posOffset = {};
    this.sliceStart = performance.now();
    if (!this.robot().hasHub) {
      this.fail(new Error("nohub"), id, code);
      return;
    }

    let fn: (...args: unknown[]) => Promise<void>;
    const api = this.api(id);
    try {
      fn = new Function(...Object.keys(api), `"use strict";\nreturn (async () => {\n${prepare(code)}\n})();`) as typeof fn;
    } catch (e) {
      this.fail(e, id, code);
      return;
    }
    let p: Promise<void>;
    try {
      p = fn(...Object.values(api));
    } catch (e) {
      this.fail(e, id, code);
      return;
    }
    p.then(
      () => {
        if (id !== this.runId || this.state !== "running") return;
        this.halt();
        this.state = "done";
        this.activeBlockId = null;
        this.onStep(null);
        this.push("info", `✓ ${this.time.toFixed(2)} s`);
      },
      (e) => this.fail(e, id, code),
    );
    this.onChange();
  }

  /** Stop the program and the motors. */
  stop(report = true) {
    if (this.state !== "running") return;
    this.runId++;
    this.state = "stopped";
    this.activeBlockId = null;
    this.onStep(null);
    this.halt();
    for (const w of this.waiters.splice(0)) w.reject(new StopSignal());
    if (report) this.push("info", `■ ${this.time.toFixed(2)} s`);
    this.onChange();
  }

  /** Before a physics step: the active drive move sets the wheel speeds. */
  control(dt: number) {
    if (!this.running) return;
    this.sliceStart = performance.now();
    for (const [key, m] of [...this.motions]) {
      if (!m.control(dt)) continue;
      this.motions.delete(key);
      m.end();
      if (m.waiter) this.finish(m.waiter);
    }
  }

  /**
   * After a physics step: wake whatever finished. Returns a promise when the
   * program has to run before the next step.
   */
  afterStep(dt: number): Promise<void> | undefined {
    if (!this.running) return;
    this.time += dt;
    // Conditions checked here are the runner's work, not a stuck program loop.
    this.sliceStart = performance.now();
    for (const w of [...this.waiters]) {
      let done = false;
      try {
        done = w.done();
      } catch (e) {
        this.waiters.splice(this.waiters.indexOf(w), 1);
        w.reject(e);
        this.woke = true;
        continue;
      }
      if (done) this.finish(w);
    }
    if (!this.woke) return;
    this.woke = false;
    return new Promise((resolve) => {
      this.hop = () => {
        this.sliceStart = performance.now();
        resolve();
      };
      this.sliceStart = performance.now();
      this.channel.port2.postMessage(0);
    });
  }

  // ---------------------------------------------------------------------------

  private finish(w: Waiter) {
    const i = this.waiters.indexOf(w);
    if (i >= 0) this.waiters.splice(i, 1);
    w.resolve();
    this.woke = true;
  }

  private halt() {
    this.motions.clear();
    this.setWheels(0, 0);
    const r = this.robot();
    for (const port of PORTS) r.hubMotor(port)?.hold();
  }

  private fail(e: unknown, id: number, code = "") {
    if (id !== this.runId || e instanceof StopSignal) return;
    this.runId++;
    this.state = "error";
    this.activeBlockId = null;
    this.onStep(null);
    this.halt();
    for (const w of this.waiters.splice(0)) w.reject(new StopSignal());
    this.push("err", describeError(e, code.split(/\n/).length));
    this.onChange();
  }

  private push(kind: LogLine["kind"], text: string) {
    this.log.push({ t: this.time, text, kind });
    if (this.log.length > 300) this.log.splice(0, this.log.length - 300);
    this.onChange();
  }

  private setWheels(left: number, right: number) {
    const d = this.robot().drive;
    d.left.setSpeed(left);
    d.right.setSpeed(right);
  }

  /** mm/s at the tire → motor deg/s */
  private mmToDeg(mm: number) {
    return (mm / 1000 / (this.robot().cfg.wheelDiameter / 2)) / DEG;
  }

  private waitFor(id: number, done: () => boolean): Promise<void> {
    this.check(id);
    return new Promise((resolve, reject) => this.waiters.push({ done, resolve, reject }));
  }

  /** Every API call: is this run still alive, and is it not stuck in a loop? */
  private check(id: number) {
    if (id !== this.runId || this.state !== "running") throw new StopSignal();
    if (performance.now() - this.sliceStart > LOOP_LIMIT_MS) throw new LoopError();
  }

  /** Ports of the drive motors. */
  private drivePorts(): string[] {
    const ports = this.robot().ports;
    return PORTS.filter((p) => { const d = ports[p]; return d?.type === "motor" && "drive" in d; });
  }

  /** Cancel moves on these ports; a replaced move counts as finished. */
  private release(ports: string[]) {
    for (const [key, m] of [...this.motions]) {
      if (!m.ports.some((p) => ports.includes(p))) continue;
      this.motions.delete(key);
      if (m.waiter) this.finish(m.waiter);
    }
  }

  /** Start a move on `ports` (key: "drive" or a port). */
  private startMotion(
    id: number,
    key: string,
    ports: string[],
    control: Motion["control"],
    end: Motion["end"],
    blocking: boolean,
  ): Promise<void> | void {
    this.check(id);
    this.release(ports);
    const m: Motion = { ports, control, end };
    this.motions.set(key, m);
    if (!blocking) return;
    return new Promise((resolve, reject) => {
      m.waiter = { done: () => false, resolve, reject };
      this.waiters.push(m.waiter);
    });
  }

  private api(id: number) {
    const self = this;
    const robot = () => this.robot();
    const check = () => this.check(id);
    const enc = () => {
      const d = robot().drive;
      return { left: d.left.angle - this.encOffset.left, right: d.right.angle - this.encOffset.right };
    };
    const accel = () => robot().cfg.motorAccel * 0.85;
    const maxDeg = () => robot().cfg.maxMotorSpeed;
    /** Highest speed from which the motor can still stop within `remaining` degrees. */
    const brakeSpeed = (remaining: number) => Math.sqrt(2 * accel() * Math.max(0, remaining));
    const yaw = () => robot().drive.heading - this.yawOffset;
    const wheelRatio = () => robot().cfg.axleTrack / robot().cfg.wheelDiameter;

    const drive = {
      /** Speed for straight moves (mm/s) and turns (°/s); useGyro: hold the heading with the gyro. */
      settings(opts: { speed?: number; turnRate?: number; useGyro?: boolean } = {}) {
        check();
        if (opts.speed != null) self.settings.speed = Math.abs(Number(opts.speed));
        if (opts.turnRate != null) self.settings.turnRate = Math.abs(Number(opts.turnRate));
        if (opts.useGyro != null) self.settings.useGyro = !!opts.useGyro;
      },
      /** Drive straight `mm` (negative = back). */
      straight(mm: number, speed?: number) {
        const e0 = enc();
        const y0 = yaw();
        const target = self.mmToDeg(Number(mm));
        const vmax = Math.min(maxDeg(), self.mmToDeg(Math.abs(speed ?? self.settings.speed)));
        const gyro = self.settings.useGyro;
        let stalled = 0;
        let prevProg = 0;
        return self.startMotion(
          id,
          "drive",
          self.drivePorts(),
          (dt) => {
            const e = enc();
            const progress = (e.left - e0.left + (e.right - e0.right)) / 2;
            const remaining = target - progress;
            if (Math.abs(remaining) < 0.6) return true;
            const s = Math.sign(remaining) * Math.min(vmax, brakeSpeed(Math.abs(remaining)) + 8);
            // Physical stall detection (e.g., robot squared squarely against a border wall)
            const speedDeg = Math.abs(progress - prevProg) / Math.max(1e-5, dt);
            prevProg = progress;
            stalled = speedDeg < 12 && Math.abs(s) > 45 ? stalled + dt : 0;
            if (stalled > 1.35) return true;
            // Keep straight: wheel angle difference, or the gyro heading.
            const err = gyro ? -(yaw() - y0) * wheelRatio() : e.right - e0.right - (e.left - e0.left);
            const corr = Math.max(-vmax * 0.3, Math.min(vmax * 0.3, err * 6));
            self.setWheels(s + corr / 2, s - corr / 2);
            return false;
          },
          () => self.setWheels(0, 0),
          true,
        );
      },
      /** Turn in place `deg`: positive = clockwise (right), like the hub's yaw. */
      turn(deg: number, turnRate?: number) {
        const e0 = enc();
        const y0 = yaw();
        const ratio = wheelRatio();
        const target = Number(deg);
        const rate = Math.abs(turnRate ?? self.settings.turnRate);
        const vmax = Math.min(maxDeg(), rate * ratio);
        const gyro = self.settings.useGyro;
        let stalled = 0;
        let prevTurned = 0;
        return self.startMotion(
          id,
          "drive",
          self.drivePorts(),
          (dt) => {
            const e = enc();
            const turned = gyro ? yaw() - y0 : (e.left - e0.left - (e.right - e0.right)) / 2 / ratio;
            const remaining = (target - turned) * ratio; // wheel degrees
            if (Math.abs(remaining) < (gyro ? 0.8 * ratio : 0.6)) return true;
            const s = Math.sign(remaining) * Math.min(vmax, brakeSpeed(Math.abs(remaining)) + 8);
            // Jammed against a wall or model: give up instead of pushing forever.
            const rate = Math.abs(turned - prevTurned) / Math.max(1e-5, dt);
            prevTurned = turned;
            stalled = rate < 2 && Math.abs(s) > 45 ? stalled + dt : 0;
            if (stalled > 1.5) return true;
            self.setWheels(s, -s);
            return false;
          },
          () => self.setWheels(0, 0),
          true,
        );
      },
      /** Drive an arc: `radius` mm to the turn centre, `deg` of turn (positive = clockwise). */
      curve(radius: number, deg: number, speed?: number) {
        const e0 = enc();
        const track = robot().cfg.axleTrack * 1000;
        const R = Number(radius);
        const target = Number(deg);
        const sgn = Math.sign(target) || 1;
        // Outer and inner wheel paths (mm per degree of robot turn).
        const left = (R + (sgn * track) / 2) * DEG;
        const right = (R - (sgn * track) / 2) * DEG;
        const ratioDeg = (mmPerDeg: number) => self.mmToDeg(mmPerDeg);
        const lTot = ratioDeg(left) * Math.abs(target);
        const rTot = ratioDeg(right) * Math.abs(target);
        const big = Math.max(Math.abs(lTot), Math.abs(rTot)) || 1;
        const vmax = Math.min(maxDeg(), self.mmToDeg(Math.abs(speed ?? self.settings.speed)));
        return self.startMotion(
          id,
          "drive",
          self.drivePorts(),
          () => {
            const e = enc();
            const doneL = e.left - e0.left;
            const doneR = e.right - e0.right;
            // Progress along the longer wheel's path.
            const prog = Math.abs(lTot) >= Math.abs(rTot) ? doneL / lTot : doneR / rTot;
            const remaining = (1 - prog) * big;
            if (remaining < 0.6) return true;
            const s = Math.min(vmax, brakeSpeed(remaining) + 8);
            self.setWheels((s * lTot) / big, (s * rTot) / big);
            return false;
          },
          () => self.setWheels(0, 0),
          true,
        );
      },
      /** Keep driving at `speed` mm/s while turning `turnRate` °/s (clockwise +) until told otherwise. */
      drive(speed: number, turnRate = 0) {
        const v = self.mmToDeg(Number(speed));
        const w = Number(turnRate) * wheelRatio();
        self.startMotion(
          id,
          "drive",
          self.drivePorts(),
          () => {
            self.setWheels(v + w, v - w);
            return false;
          },
          () => self.setWheels(0, 0),
          false,
        );
      },
      /** Stop the wheels. */
      stop() {
        check();
        self.release(self.drivePorts());
        self.setWheels(0, 0);
      },
      /** mm driven since the start (or reset). */
      distance() {
        check();
        const e = enc();
        const deg = (e.left + e.right) / 2;
        return deg * DEG * (robot().cfg.wheelDiameter / 2) * 1000 - self.distOffset;
      },
      reset() {
        check();
        self.distOffset = 0;
        self.distOffset = drive.distance();
      },
    };

    const sideMotor = (side: "left" | "right") => ({
      /** Encoder, degrees. */
      angle() {
        check();
        return Math.round(enc()[side]);
      },
      resetAngle(value = 0) {
        check();
        self.encOffset[side] = robot().drive[side].angle - Number(value);
      },
      /** Current speed, °/s. */
      speed() {
        check();
        return Math.round(robot().drive[side].speed);
      },
    });

    const hub = {
      /** Heading, degrees, clockwise positive. */
      yaw() {
        check();
        return Math.round(yaw() * 10) / 10;
      },
      resetYaw(value = 0) {
        check();
        self.yawOffset = robot().drive.heading - Number(value);
      },
      /** Pitch and roll, degrees. */
      tilt() {
        check();
        const t = robot().tilt;
        return { pitch: Math.round(t.pitch * 10) / 10, roll: Math.round(t.roll * 10) / 10 };
      },
    };

    const sensors = this.sensors;
    const colorByIndex = (i: number) => ({
      /** 0…100 */
      reflection() {
        check();
        return sensors.color(i).reflection;
      },
      /** "black", "white", "red", "green", "blue", "yellow", "azure", "violet" or "none" */
      color() {
        check();
        return sensors.color(i).color;
      },
      rgb() {
        check();
        return sensors.color(i).rgb;
      },
    });
    const distanceByIndex = (i: number) => ({
      /** mm, or -1 when nothing is within 2 m. */
      distance() {
        check();
        return sensors.distance(i);
      },
    });
    const forceByIndex = (i: number) => ({
      pressed() {
        check();
        return sensors.pressed(i);
      },
    });

    // ---- Hub ports ----
    const portName = (p: unknown): Port => {
      const s = String(p).toUpperCase() as Port;
      if (!PORTS.includes(s)) throw new PortError(String(p), "bad");
      return s;
    };
    const hubMotor = (p: unknown): { port: Port; m: HubMotor } => {
      check();
      const port = portName(p);
      const m = robot().hubMotor(port);
      if (!m) throw new PortError(port, "motor");
      return { port, m };
    };
    const pos = (port: Port, m: HubMotor) => m.angle() - (self.posOffset[port] ?? 0);
    /** Move a motor to `target` (its position, deg) at up to `speed` deg/s, then hold. */
    const moveTo = (port: Port, m: HubMotor, target: number, speed: number) => {
      const vmax = Math.min(m.maxSpeed, Math.abs(Number(speed) || 0));
      const accel = m.isDrive ? robot().cfg.motorAccel * 0.85 : ARM_ACCEL;
      let stalled = 0;
      return self.startMotion(
        id,
        port,
        [port],
        (dt) => {
          const rem = target - pos(port, m);
          if (Math.abs(rem) < 1 || vmax === 0) return true;
          const v = Math.sign(rem) * Math.min(vmax, Math.sqrt(2 * accel * Math.abs(rem)) + 10);
          m.run(v);
          // Blocked (an arm against a stop): give up after a while, like a real motor.
          stalled = Math.abs(m.speed()) < 15 && Math.abs(v) > 60 ? stalled + dt : 0;
          return stalled > 0.8;
        },
        () => m.hold(),
        true,
      );
    };
    const motor = {
      /** Run at `speed` deg/s until another command. */
      run(port: unknown, speed: number) {
        const { port: p, m } = hubMotor(port);
        const v = Number(speed);
        self.startMotion(id, p, [p], () => (m.run(v), false), () => m.hold(), false);
      },
      /** Stop and hold. */
      stop(port: unknown) {
        const { port: p, m } = hubMotor(port);
        self.release([p]);
        m.hold();
      },
      /** Turn `degrees` (negative = backwards) at `speed` deg/s. */
      runForDegrees(port: unknown, degrees: number, speed = 500) {
        const { port: p, m } = hubMotor(port);
        const dir = Math.sign(Number(speed) || 1);
        return moveTo(p, m, pos(p, m) + dir * Number(degrees), speed);
      },
      /** Go to `position` degrees (as counted since the start or resetPosition). */
      runToPosition(port: unknown, position: number, speed = 500) {
        const { port: p, m } = hubMotor(port);
        return moveTo(p, m, Number(position), speed);
      },
      /** Run for `ms` milliseconds at `speed` deg/s, then hold. */
      runForTime(port: unknown, ms: number, speed = 500) {
        const { port: p, m } = hubMotor(port);
        const end = self.time + Math.max(0, Number(ms)) / 1000;
        const v = Number(speed);
        return self.startMotion(id, p, [p], () => (m.run(v), self.time >= end - 1e-9), () => m.hold(), true);
      },
      /** Encoder, degrees. */
      position(port: unknown) {
        const { port: p, m } = hubMotor(port);
        return Math.round(pos(p, m));
      },
      resetPosition(port: unknown, value = 0) {
        const { port: p, m } = hubMotor(port);
        self.posOffset[p] = m.angle() - Number(value);
      },
      /** Measured speed, deg/s. */
      speed(port: unknown) {
        return Math.round(hubMotor(port).m.speed());
      },
      /** True while motor is physically stalled under load. */
      stalled(port: unknown) {
        return !!hubMotor(port).m.stalled?.();
      },
    };
    const sensorAt = (p: unknown, kind: "color" | "distance" | "force") => {
      check();
      const port = portName(p);
      const m = sensors.atPort(port);
      if (!m || m.kind !== kind) throw new PortError(port, kind);
      return m;
    };
    const colorSensor = (p: unknown) => {
      const port = portName(p);
      return {
        reflection: () => sensors.color(sensorAt(port, "color")).reflection,
        color: () => sensors.color(sensorAt(port, "color")).color,
        rgb: () => sensors.color(sensorAt(port, "color")).rgb,
      };
    };
    const distanceSensor = (p: unknown) => {
      const port = portName(p);
      return { distance: () => sensors.distance(sensorAt(port, "distance")) };
    };
    const forceSensor = (p: unknown) => {
      const port = portName(p);
      return {
        pressed: () => sensors.pressed(sensorAt(port, "force")),
        force: () => sensors.force(sensorAt(port, "force")),
      };
    };
    const imu = {
      yaw: () => (check(), Math.round(robot().imu.reading.yaw * 10) / 10),
      pitch: () => (check(), Math.round(robot().imu.reading.pitch * 10) / 10),
      roll: () => (check(), Math.round(robot().imu.reading.roll * 10) / 10),
      accel: () => (check(), [...robot().imu.reading.accel]),
      batteryVoltage: () => (check(), Math.round(robot().drive.battery.voltageV * 100) / 100),
    };

    return {
      A: "A",
      B: "B",
      C: "C",
      D: "D",
      E: "E",
      F: "F",
      motor,
      colorSensor,
      distanceSensor,
      forceSensor,
      drive,
      motorL: sideMotor("left"),
      motorR: sideMotor("right"),
      hub,
      imu,
      color: colorByIndex(0),
      color2: colorByIndex(1),
      distance: distanceByIndex(0),
      distance2: distanceByIndex(1),
      force: forceByIndex(0),
      force2: forceByIndex(1),
      /** Pause, ms. */
      wait(ms: number) {
        const end = self.time + Math.max(0, Number(ms)) / 1000;
        return self.waitFor(id, () => self.time >= end - 1e-9);
      },
      /** Wait until `cond()` is true (checked every step). */
      waitUntil(cond: () => unknown, timeoutMs = Infinity) {
        const end = self.time + timeoutMs / 1000;
        return self.waitFor(id, () => !!cond() || self.time >= end);
      },
      /** Simulated time since the start, ms. */
      time() {
        check();
        return Math.round(self.time * 1000);
      },
      print(...args: unknown[]) {
        check();
        self.push("out", args.map(fmt).join(" "));
      },
      __loop: check,
      __step(blockId: string) {
        check();
        const next = typeof blockId === "string" ? blockId : null;
        if (self.activeBlockId !== next) {
          self.activeBlockId = next;
          self.onStep(next);
        }
      },
    };
  }
}

export class LoopError extends Error {}

/** Nothing (or the wrong thing) on that hub port. */
export class PortError extends Error {
  constructor(
    readonly port: string,
    readonly want: string,
  ) {
    super(`port ${port}: no ${want}`);
  }
}

/**
 * Small source fixes so beginners' programs work: `await` is added in front of
 * moves and waits, and every loop checks in (Stop works, a loop without await
 * reports an error instead of freezing the page).
 */
export function prepare(code: string): string {
  let out = code.replace(BLOCKING, (m) => `await ${m}`);
  // Loop guard: after `while (...) {`, `for (...) {`, `do {`.
  let res = "";
  let i = 0;
  const re = /\b(while|for)\s*\(|\bdo\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(out))) {
    if (m[0].startsWith("do")) {
      res += out.slice(i, m.index + m[0].length) + " __loop();";
      i = m.index + m[0].length;
      continue;
    }
    // Find the closing parenthesis.
    let depth = 1;
    let j = m.index + m[0].length;
    while (j < out.length && depth > 0) {
      if (out[j] === "(") depth++;
      else if (out[j] === ")") depth--;
      j++;
    }
    const rest = out.slice(j);
    const brace = /^\s*\{/.exec(rest);
    if (!brace) continue;
    const at = j + brace[0].length;
    res += out.slice(i, at) + " __loop();";
    i = at;
    re.lastIndex = at;
  }
  out = res + out.slice(i);
  return out;
}

/** Header lines added in front of the program by `new Function` + start(). */
const HEADER_LINES = 4;

function describeError(e: unknown, lines: number): string {
  if (e instanceof LoopError) return "loop";
  if (e instanceof PortError) return `port:${e.port}:${e.want}`;
  if (e instanceof Error && e.message === "nohub") return "nohub";
  if (e instanceof SensorMissing) return `sensor:${e.kind}:${e.index + 1}`;
  if (e instanceof Error) {
    const at = /<anonymous>:(\d+):(\d+)/.exec(e.stack ?? "");
    const line = at ? Number(at[1]) - HEADER_LINES : 0;
    return (line > 0 && line <= lines ? `line:${line}:` : "") + `${e.name}: ${e.message}`;
  }
  return String(e);
}

function fmt(v: unknown): string {
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : v.toFixed(2);
  if (typeof v === "string") return v;
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}
