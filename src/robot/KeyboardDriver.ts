import type { DriveSim } from "./DriveSim";

/** Manual driving: arrows / WASD, Shift for slow precise moves. */
export class KeyboardDriver {
  private keys = new Set<string>();
  enabled = true;

  constructor(target: Window = window) {
    target.addEventListener("keydown", (e) => {
      if (isTyping(e)) return;
      this.keys.add(e.code);
      if (e.code.startsWith("Arrow") || e.code === "Space") e.preventDefault();
    });
    target.addEventListener("keyup", (e) => this.keys.delete(e.code));
    target.addEventListener("blur", () => this.keys.clear());
  }

  apply(drive: DriveSim, maxSpeed: number) {
    if (!this.enabled) return;
    const k = this.keys;
    const fwd = +(k.has("KeyW") || k.has("ArrowUp")) - +(k.has("KeyS") || k.has("ArrowDown"));
    const turn = +(k.has("KeyA") || k.has("ArrowLeft")) - +(k.has("KeyD") || k.has("ArrowRight"));
    const scale = k.has("ShiftLeft") || k.has("ShiftRight") ? 0.25 : 1;
    const v = fwd * maxSpeed * 0.6 * scale;
    const w = turn * maxSpeed * (fwd ? 0.25 : 0.4) * scale;
    drive.left.setSpeed(v - w);
    drive.right.setSpeed(v + w);
  }
}

function isTyping(e: KeyboardEvent) {
  const t = e.target as HTMLElement | null;
  return !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
}
