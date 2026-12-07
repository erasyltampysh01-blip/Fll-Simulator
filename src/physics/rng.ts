/**
 * Deterministic Pseudo-Random Number Generator (Xoshiro128** seeded by SplitMix32).
 * Ensures bit-for-bit reproducible physics runs, sensor noise, and Monte Carlo batches
 * for any given integer seed.
 */
export class SeededRNG {
  private s0 = 0;
  private s1 = 0;
  private s2 = 0;
  private s3 = 0;
  private spareGaussian: number | null = null;
  readonly seed: number;

  constructor(seed = 1337) {
    this.seed = seed >>> 0;
    this.reseed(this.seed);
  }

  /** Reset internal state to a deterministic sequence for `seed`. */
  reseed(seed: number) {
    let z = (seed >>> 0) || 0x9e3779b9;
    const next32 = () => {
      z = (z + 0x9e3779b9) >>> 0;
      let t = z ^ (z >>> 16);
      t = Math.imul(t, 0x85ebca6b) >>> 0;
      t ^= t >>> 13;
      t = Math.imul(t, 0xc2b2ae35) >>> 0;
      return (t ^ (t >>> 16)) >>> 0;
    };
    this.s0 = next32();
    this.s1 = next32();
    this.s2 = next32();
    this.s3 = next32();
    this.spareGaussian = null;
  }

  /** Uniform float in [0, 1). */
  next(): number {
    const result = Math.imul(rotl(Math.imul(this.s1, 5) >>> 0, 7), 9) >>> 0;
    const t = (this.s1 << 9) >>> 0;
    this.s2 ^= this.s0;
    this.s3 ^= this.s1;
    this.s1 ^= this.s2;
    this.s0 ^= this.s3;
    this.s2 ^= t;
    this.s3 = rotl(this.s3, 11);
    return result / 0x100000000;
  }

  /** Uniform float in [min, max). */
  range(min: number, max: number): number {
    return min + this.next() * (max - min);
  }

  /** Uniform float in [-1, 1). */
  signed(): number {
    return this.next() * 2 - 1;
  }

  /** Standard normal N(0, 1) via Box-Muller transform. */
  gaussian(): number {
    if (this.spareGaussian !== null) {
      const v = this.spareGaussian;
      this.spareGaussian = null;
      return v;
    }
    let u = 0;
    let v = 0;
    while (u <= 1e-12) u = this.next();
    v = this.next();
    const mag = Math.sqrt(-2 * Math.log(u));
    const angle = 2 * Math.PI * v;
    this.spareGaussian = mag * Math.sin(angle);
    return mag * Math.cos(angle);
  }

  /** Fork an independent child stream (so subsystems do not perturb each other's sequence). */
  fork(salt: number): SeededRNG {
    return new SeededRNG((this.seed ^ Math.imul(salt | 0, 0x9e3779b1)) >>> 0);
  }
}

function rotl(x: number, k: number): number {
  return ((x << k) | (x >>> (32 - k))) >>> 0;
}
