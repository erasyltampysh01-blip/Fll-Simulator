import type * as THREE from "three";

/**
 * Dynamic resolution: the frame cost is mostly per-pixel (PBR shading, soft shadows, MSAA), so when
 * the frame rate stays low the render resolution steps down toward 1 CSS pixel = 1 render pixel.
 * It only ever lowers it; reset() (quality change, window resize) restores the full pixel ratio.
 */
export class AdaptiveResolution {
  /** Below this sustained frame rate the resolution steps down. */
  static readonly MIN_FPS = 55;
  /** Under this the tab is throttled (hidden / background), not GPU-bound: ignore the window. */
  private static readonly THROTTLED_FPS = 12;
  private static readonly WINDOW_S = 1.5;
  private static readonly STEP = 0.125;
  /** Never render coarser than this pixel ratio. */
  private static readonly FLOOR = 1;

  private ceiling = 1;
  private current = 1;
  private frames = 0;
  private time = 0;
  private slowWindows = 0;
  private grace = 4;

  constructor(private renderer: THREE.WebGLRenderer) {
    this.reset(renderer.getPixelRatio());
  }

  /**
   * Back to full resolution and measure afresh. Pass `fullRatio` when the quality setting has just
   * set the renderer's pixel ratio; without it the last full ratio is restored (window resize).
   */
  reset(fullRatio?: number) {
    if (fullRatio !== undefined) this.ceiling = fullRatio;
    if (this.renderer.getPixelRatio() !== this.ceiling) this.renderer.setPixelRatio(this.ceiling);
    this.current = this.ceiling;
    this.frames = 0;
    this.time = 0;
    this.slowWindows = 0;
    this.grace = 3;
  }

  frame(frameSeconds: number) {
    if (document.hidden) {
      this.frames = 0;
      this.time = 0;
      return;
    }
    if (this.grace > 0) {
      this.grace -= frameSeconds;
      return;
    }
    this.frames++;
    this.time += frameSeconds;
    if (this.time < AdaptiveResolution.WINDOW_S) return;
    const fps = this.frames / this.time;
    this.frames = 0;
    this.time = 0;
    if (fps < AdaptiveResolution.THROTTLED_FPS || fps >= AdaptiveResolution.MIN_FPS) {
      this.slowWindows = 0;
      return;
    }
    // Two slow windows in a row: a sustained load, not a one-off hitch (model streaming, GC).
    if (++this.slowWindows < 2) return;
    this.slowWindows = 0;
    const floor = Math.min(AdaptiveResolution.FLOOR, this.ceiling);
    if (this.current <= floor) return;
    this.current = Math.max(floor, this.current - AdaptiveResolution.STEP);
    this.renderer.setPixelRatio(this.current);
    this.grace = 1;
  }
}
