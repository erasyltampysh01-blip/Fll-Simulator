import type { PhysicsWorld, ContactForceRecord } from "../physics/PhysicsWorld";
import { getMaterialProps } from "../physics/materials";
import type { Robot } from "../robot/Robot";

/**
 * Procedural Web Audio API synthesizer driven purely by live physics signals:
 * - DC motor PWM whine (frequency proportional to speed, gain proportional to current draw & stall!)
 * - Impact clicks/clacks scaled by real collision force & material acoustic hardness (ABS vs wood vs rubber)
 * - Dual Lock rip burst & mechanical ratchet/detent clicks
 *
 * Strictly zero external audio assets; lazily unlocks on first user gesture.
 */
export class PhysicsAudio {
  enabled = false;
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private motorOsc: OscillatorNode | null = null;
  private motorGain: GainNode | null = null;
  private lastImpactAt = 0;
  private unsubContact: (() => void) | null = null;
  private unsubDualLock: (() => void) | null = null;
  private unsubMech: (() => void) | null = null;
  private unsubGear: (() => void) | null = null;

  constructor(private readonly physics: PhysicsWorld) {
    this.unsubContact = physics.onContactForce((ev) => this.onContact(ev));
    this.unsubDualLock = physics.dualLock.onDetached(() => this.playDualLockRip());
    this.unsubMech = physics.mechanisms.onMechanismEvent((kind, intensity) => this.playMechanismClick(kind, intensity));
    this.unsubGear = physics.gears.onToothSkip(() => this.playMechanismClick("ratchet", 0.95));
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    if (!on && this.motorGain && this.ctx) {
      this.motorGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.04);
    }
  }

  /** Must be called inside a user gesture handler (click/keydown) to unlock browser AudioContext. */
  unlock() {
    if (typeof window === "undefined" || this.ctx) return;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    try {
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0.18;
      this.masterGain.connect(this.ctx.destination);

      this.motorOsc = this.ctx.createOscillator();
      this.motorOsc.type = "triangle";
      this.motorOsc.frequency.value = 180;
      const filter = this.ctx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.value = 650;
      filter.Q.value = 2.2;
      this.motorGain = this.ctx.createGain();
      this.motorGain.gain.value = 0;
      this.motorOsc.connect(filter);
      filter.connect(this.motorGain);
      this.motorGain.connect(this.masterGain);
      this.motorOsc.start();
    } catch {
      this.ctx = null;
    }
  }

  /** Update continuous motor servo hum from live robot motor speed & current draw. */
  update(robot: Robot) {
    if (!this.enabled || !this.ctx || !this.motorOsc || !this.motorGain) return;
    if (this.ctx.state === "suspended") return;
    const now = this.ctx.currentTime;
    const avgSpeed = (Math.abs(robot.drive.left.speed) + Math.abs(robot.drive.right.speed)) * 0.5;
    const current = Math.abs(robot.drive.left.currentA) + Math.abs(robot.drive.right.currentA);
    const stalled = robot.drive.left.stalled || robot.drive.right.stalled;
    const freq = stalled ? 145 : 170 + avgSpeed * 0.52;
    const vol = Math.min(0.32, (avgSpeed / 1200) * 0.14 + current * 0.045);
    this.motorOsc.frequency.setTargetAtTime(freq, now, 0.03);
    this.motorGain.gain.setTargetAtTime(vol > 0.01 ? vol : 0, now, 0.03);
  }

  private onContact(ev: ContactForceRecord) {
    if (!this.enabled || !this.ctx || !this.masterGain || this.ctx.state !== "running") return;
    if (ev.totalForceMagnitude < 4.5) return;
    const now = performance.now();
    if (now - this.lastImpactAt < 45) return;
    this.lastImpactAt = now;

    const m1 = getMaterialProps(this.physics.colliderMaterial.get(ev.collider1) ?? "plastic");
    const m2 = getMaterialProps(this.physics.colliderMaterial.get(ev.collider2) ?? "plastic");
    const hardness = (m1.acousticHardness + m2.acousticHardness) * 0.5;
    const intensity = Math.min(1, (ev.totalForceMagnitude - 4.0) / 28);

    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = "sine";
    const baseFreq = 260 + hardness * 980;
    osc.frequency.setValueAtTime(baseFreq, t);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.42, t + 0.045);
    gain.gain.setValueAtTime(intensity * 0.35, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.055);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(t);
    osc.stop(t + 0.06);
  }

  private playMechanismClick(kind: "detent" | "ratchet" | "bind", intensity: number) {
    if (!this.enabled || !this.ctx || !this.masterGain || this.ctx.state !== "running") return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = kind === "bind" ? "sawtooth" : "square";
    osc.frequency.setValueAtTime(kind === "bind" ? 190 : 1250, t);
    osc.frequency.exponentialRampToValueAtTime(kind === "bind" ? 120 : 480, t + 0.025);
    gain.gain.setValueAtTime(Math.min(0.28, intensity * 0.25), t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.03);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(t);
    osc.stop(t + 0.035);
  }

  private playDualLockRip() {
    if (!this.enabled || !this.ctx || !this.masterGain || this.ctx.state !== "running") return;
    const t = this.ctx.currentTime;
    const len = Math.floor(this.ctx.sampleRate * 0.14);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (len * 0.35));
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const filter = this.ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = 1800;
    const gain = this.ctx.createGain();
    gain.gain.value = 0.5;
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(t);
  }

  dispose() {
    this.unsubContact?.();
    this.unsubDualLock?.();
    this.unsubMech?.();
    this.unsubGear?.();
    try {
      this.motorOsc?.stop();
      void this.ctx?.close();
    } catch {
      /* ignore */
    }
    this.ctx = null;
  }
}
