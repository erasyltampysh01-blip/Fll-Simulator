import type { DriveSim } from "./DriveSim";

/** Smooth analog-feel keyboard input shaping constants (SI seconds). */
const INPUT_SMOOTH = {
  /** Forward/reverse throttle ramp time constant, s (snappy yet silky smooth). */
  throttleTauS: 0.09,
  /** Release decel ramp time constant, s (eliminates nose-dive jolt on key release). */
  releaseTauS: 0.11,
  /** Steering ramp time constant, s (smooth progressive turning). */
  turnTauS: 0.075,
  /** Arm speed ramp time constant, s. */
  armTauS: 0.06,
} as const;

/** Manual driving: arrows / WASD, Shift for slow precise moves, with silky exponential input shaping. */
export class KeyboardDriver {
  private keys = new Set<string>();
  private smoothFwd = 0;
  private smoothTurn = 0;
  enabled = true;

  constructor(target: Window = window) {
    target.addEventListener("keydown", (e) => {
      if (isTyping(e)) return;
      this.keys.add(e.code);
      if (e.code.startsWith("Arrow") || e.code === "Space") e.preventDefault();
    });
    target.addEventListener("keyup", (e) => this.keys.delete(e.code));
    target.addEventListener("blur", () => {
      this.keys.clear();
      this.smoothFwd = 0;
      this.smoothTurn = 0;
    });
  }

  apply(drive: DriveSim, maxSpeed: number, dt = 1 / 240) {
    if (!this.enabled) return;
    const k = this.keys;
    const rawFwd = +(k.has("KeyW") || k.has("ArrowUp")) - +(k.has("KeyS") || k.has("ArrowDown"));
    const rawTurn = +(k.has("KeyA") || k.has("ArrowLeft")) - +(k.has("KeyD") || k.has("ArrowRight"));
    const scale = k.has("ShiftLeft") || k.has("ShiftRight") ? 0.25 : 1;

    const targetFwd = rawFwd * scale;
    const targetTurn = rawTurn * scale;

    const tauF = Math.abs(targetFwd) > Math.abs(this.smoothFwd) ? INPUT_SMOOTH.throttleTauS : INPUT_SMOOTH.releaseTauS;
    const alphaF = 1 - Math.exp(-dt / tauF);
    const alphaT = 1 - Math.exp(-dt / INPUT_SMOOTH.turnTauS);

    this.smoothFwd += (targetFwd - this.smoothFwd) * alphaF;
    this.smoothTurn += (targetTurn - this.smoothTurn) * alphaT;
    if (Math.abs(this.smoothFwd) < 0.004 && targetFwd === 0) this.smoothFwd = 0;
    if (Math.abs(this.smoothTurn) < 0.004 && targetTurn === 0) this.smoothTurn = 0;

    const v = this.smoothFwd * maxSpeed * 0.6;
    const turnGain = Math.abs(this.smoothFwd) > 0.1 ? 0.25 : 0.4;
    const w = this.smoothTurn * maxSpeed * turnGain;
    drive.left.setSpeed(v - w);
    drive.right.setSpeed(v + w);
  }
}

/** Keys for the arm motors: first arm Q/E, second Z/X. */
const ARM_KEYS: [string, string][] = [
  ["KeyQ", "KeyE"],
  ["KeyZ", "KeyX"],
];

/** Manual control of the arm motors; smooth ramp on press, holds cleanly on release. */
export class ArmKeys {
  private keys = new Set<string>();
  private moving: boolean[] = [];
  private smoothDir: number[] = [];
  enabled = true;

  constructor(target: Window = window) {
    target.addEventListener("keydown", (e) => {
      if (!isTyping(e)) this.keys.add(e.code);
    });
    target.addEventListener("keyup", (e) => this.keys.delete(e.code));
    target.addEventListener("blur", () => {
      this.keys.clear();
      this.smoothDir.fill(0);
    });
  }

  apply(arms: { run(v: number): void; hold(): void; maxSpeed: number }[], dt = 1 / 240) {
    if (!this.enabled) return;
    const alpha = 1 - Math.exp(-dt / INPUT_SMOOTH.armTauS);
    arms.forEach((arm, i) => {
      const k = ARM_KEYS[i];
      if (!k) return;
      const dir = +this.keys.has(k[1]) - +this.keys.has(k[0]);
      const slow = this.keys.has("ShiftLeft") || this.keys.has("ShiftRight") ? 0.3 : 1;
      const cur = this.smoothDir[i] ?? 0;
      if (dir) {
        const next = cur + (dir * slow - cur) * alpha;
        this.smoothDir[i] = next;
        arm.run(next * arm.maxSpeed * 0.35);
        this.moving[i] = true;
      } else if (this.moving[i]) {
        this.smoothDir[i] = 0;
        arm.hold();
        this.moving[i] = false;
      }
    });
  }
}

function isTyping(e: KeyboardEvent) {
  const t = e.target as HTMLElement | null;
  return !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
}
