import * as THREE from "three";
import { MAT } from "../field/dimensions";
import { t } from "../i18n";

const MAX_TRAIL_POINTS = 4096;
const MIN_STEP_SQ = 0.004 * 0.004; // record a sample every 4 mm
const TRAIL_Y = 0.0025;
const RULER_Y = 0.004;

const COLOR_GRIP = new THREE.Color(0x3ecf8e);
const COLOR_SLIP = new THREE.Color(0xff5a50);
const GHOST_COLORS = [0xf5b301, 0x5ac8fa, 0xaf52de, 0x34c759, 0xff9f0a];

export interface TrailSample {
  x: number;
  z: number;
  slip: boolean;
}

/**
 * Draws the robot's actual driven path on the mat, colour-coded by traction
 * (green = clean grip, red = wheel slip), plus optional ghost trails from
 * multi-run reliability stress tests.
 * Uses a pre-allocated Float32Array buffer (zero per-frame allocations).
 */
export class TrajectoryTrail {
  readonly group = new THREE.Group();
  private readonly positions = new Float32Array(MAX_TRAIL_POINTS * 3);
  private readonly colors = new Float32Array(MAX_TRAIL_POINTS * 3);
  private readonly geo = new THREE.BufferGeometry();
  private readonly line: THREE.Line;
  private readonly ghosts = new THREE.Group();
  private count = 0;
  private lastX = Infinity;
  private lastZ = Infinity;
  enabled = true;

  constructor(scene: THREE.Scene) {
    this.geo.setAttribute("position", new THREE.BufferAttribute(this.positions, 3));
    this.geo.setAttribute("color", new THREE.BufferAttribute(this.colors, 3));
    this.geo.setDrawRange(0, 0);
    const mat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.92, depthWrite: false });
    this.line = new THREE.Line(this.geo, mat);
    this.line.frustumCulled = false;
    this.line.renderOrder = 3;
    this.group.add(this.line, this.ghosts);
    scene.add(this.group);
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    this.group.visible = on;
  }

  toggle() {
    this.setEnabled(!this.enabled);
  }

  /** Record current robot position if it moved at least 4 mm since last sample. */
  record(x: number, z: number, slipping: boolean) {
    if (!this.enabled) return;
    const dx = x - this.lastX;
    const dz = z - this.lastZ;
    if (this.count > 0 && dx * dx + dz * dz < MIN_STEP_SQ) return;
    if (this.count >= MAX_TRAIL_POINTS) return;
    const i = this.count * 3;
    this.positions[i] = x;
    this.positions[i + 1] = TRAIL_Y;
    this.positions[i + 2] = z;
    const c = slipping ? COLOR_SLIP : COLOR_GRIP;
    this.colors[i] = c.r;
    this.colors[i + 1] = c.g;
    this.colors[i + 2] = c.b;
    this.count++;
    this.lastX = x;
    this.lastZ = z;
    (this.geo.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.getAttribute("color") as THREE.BufferAttribute).needsUpdate = true;
    this.geo.setDrawRange(0, this.count);
  }

  /** Show overlaid trajectories from a batch reliability test. */
  setGhosts(runs: TrailSample[][]) {
    this.clearGhosts();
    runs.forEach((pts, idx) => {
      if (pts.length < 2) return;
      const arr = new Float32Array(pts.length * 3);
      for (let i = 0; i < pts.length; i++) {
        arr[i * 3] = pts[i].x;
        arr[i * 3 + 1] = TRAIL_Y + 0.0005 * (idx + 1);
        arr[i * 3 + 2] = pts[i].z;
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(arr, 3));
      const m = new THREE.LineBasicMaterial({
        color: GHOST_COLORS[idx % GHOST_COLORS.length],
        transparent: true,
        opacity: 0.72,
        depthWrite: false,
      });
      const l = new THREE.Line(g, m);
      l.frustumCulled = false;
      l.renderOrder = 4;
      this.ghosts.add(l);
    });
  }

  clearGhosts() {
    for (const c of [...this.ghosts.children]) {
      const l = c as THREE.Line;
      l.geometry.dispose();
      (l.material as THREE.Material).dispose();
      this.ghosts.remove(l);
    }
  }

  clear(keepGhosts = false) {
    this.count = 0;
    this.lastX = Infinity;
    this.lastZ = Infinity;
    this.geo.setDrawRange(0, 0);
    if (!keepGhosts) this.clearGhosts();
  }
}

/**
 * Interactive 3D tape measure & protractor on the mat:
 * click point A -> move/click point B to get exact mm, ΔX/ΔY, heading° and copyable code.
 */
export class MatRuler {
  enabled = false;
  private readonly group = new THREE.Group();
  private readonly lineGeo = new THREE.BufferGeometry();
  private readonly linePos = new Float32Array(6);
  private readonly line: THREE.Line;
  private readonly pinA: THREE.Mesh;
  private readonly pinB: THREE.Mesh;
  private readonly badge = document.createElement("div");
  private readonly raycaster = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  private readonly plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly hit = new THREE.Vector3();
  private pA: THREE.Vector3 | null = null;
  private pB: THREE.Vector3 | null = null;
  private locked = false;
  private downAt: { x: number; y: number } | null = null;

  constructor(
    scene: THREE.Scene,
    private readonly canvas: HTMLCanvasElement,
    stage: HTMLElement,
    private readonly camera: () => THREE.Camera,
    private readonly isSimMode: () => boolean,
  ) {
    this.lineGeo.setAttribute("position", new THREE.BufferAttribute(this.linePos, 3));
    this.line = new THREE.Line(
      this.lineGeo,
      new THREE.LineBasicMaterial({ color: 0xf5b301, depthTest: false, transparent: true, opacity: 0.95 }),
    );
    this.line.renderOrder = 10;
    this.line.visible = false;

    const pinGeo = new THREE.CylinderGeometry(0.008, 0.008, 0.004, 16);
    const pinMat = new THREE.MeshBasicMaterial({ color: 0xf5b301, depthTest: false });
    this.pinA = new THREE.Mesh(pinGeo, pinMat);
    this.pinB = new THREE.Mesh(pinGeo, pinMat);
    this.pinA.renderOrder = this.pinB.renderOrder = 11;
    this.pinA.visible = this.pinB.visible = false;

    this.group.add(this.line, this.pinA, this.pinB);
    this.group.visible = false;
    scene.add(this.group);

    this.badge.id = "ruler-badge";
    this.badge.className = "hidden";
    stage.appendChild(this.badge);

    this.badge.addEventListener("click", (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-ruler-act]");
      if (!btn) return;
      if (btn.dataset.rulerAct === "clear") {
        this.reset();
      } else if (btn.dataset.rulerAct === "copy" && this.pA && this.pB) {
        const distMm = Math.round(this.pA.distanceTo(this.pB) * 1000);
        const snippet = `await drive.straight(${distMm})`;
        void navigator.clipboard?.writeText(snippet);
        btn.textContent = "✓";
        setTimeout(() => this.updateBadge(), 900);
      }
    });

    canvas.addEventListener("pointerdown", (e) => {
      if (!this.enabled || !this.isSimMode() || e.button !== 0) return;
      this.downAt = { x: e.clientX, y: e.clientY };
    });

    canvas.addEventListener("pointerup", (e) => {
      if (!this.enabled || !this.isSimMode() || e.button !== 0 || !this.downAt) return;
      const moved = Math.hypot(e.clientX - this.downAt.x, e.clientY - this.downAt.y);
      this.downAt = null;
      if (moved > 5) return; // orbit drag, not a click
      const pt = this.pickMat(e);
      if (!pt) return;
      if (!this.pA || this.locked) {
        this.pA = pt.clone();
        this.pB = pt.clone();
        this.locked = false;
      } else {
        this.pB = pt.clone();
        this.locked = true;
      }
      this.syncVisuals();
      this.updateBadge();
    });

    canvas.addEventListener("pointermove", (e) => {
      if (!this.enabled || !this.isSimMode() || !this.pA || this.locked) return;
      const pt = this.pickMat(e);
      if (!pt) return;
      this.pB = pt.clone();
      this.syncVisuals();
      this.updateBadge();
    });
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    this.group.visible = on;
    this.canvas.classList.toggle("ruler-cursor", on);
    if (!on) {
      this.badge.classList.add("hidden");
    } else {
      this.updateBadge();
    }
  }

  toggle() {
    this.setEnabled(!this.enabled);
  }

  reset() {
    this.pA = null;
    this.pB = null;
    this.locked = false;
    this.syncVisuals();
    this.updateBadge();
  }

  private pickMat(e: PointerEvent): THREE.Vector3 | null {
    const rect = this.canvas.getBoundingClientRect();
    this.ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.ndc, this.camera());
    if (!this.raycaster.ray.intersectPlane(this.plane, this.hit)) return null;
    const halfL = MAT.length / 2;
    const halfW = MAT.width / 2;
    this.hit.x = Math.max(-halfL, Math.min(halfL, this.hit.x));
    this.hit.z = Math.max(-halfW, Math.min(halfW, this.hit.z));
    this.hit.y = 0;
    return this.hit;
  }

  private syncVisuals() {
    if (!this.pA) {
      this.line.visible = this.pinA.visible = this.pinB.visible = false;
      return;
    }
    this.pinA.position.set(this.pA.x, RULER_Y, this.pA.z);
    this.pinA.visible = true;
    if (!this.pB) {
      this.line.visible = this.pinB.visible = false;
      return;
    }
    this.pinB.position.set(this.pB.x, RULER_Y, this.pB.z);
    this.pinB.visible = true;
    this.linePos[0] = this.pA.x;
    this.linePos[1] = RULER_Y;
    this.linePos[2] = this.pA.z;
    this.linePos[3] = this.pB.x;
    this.linePos[4] = RULER_Y;
    this.linePos[5] = this.pB.z;
    (this.lineGeo.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
    this.line.visible = true;
  }

  private updateBadge() {
    if (!this.enabled) {
      this.badge.classList.add("hidden");
      return;
    }
    this.badge.classList.remove("hidden");
    if (!this.pA || !this.pB) {
      this.badge.innerHTML = `<span class="rl-hint">${t("rl_pick")}</span>`;
      return;
    }
    const dx = (this.pB.x - this.pA.x) * 1000;
    const dy = -(this.pB.z - this.pA.z) * 1000; // north (+Y in FLL telemetry)
    const dist = Math.hypot(dx, dy);
    // Bearing clockwise from +X (matches hub yaw convention)
    const deg = (Math.atan2(-dy, dx) * 180) / Math.PI;
    this.badge.innerHTML = `
      <b>${Math.round(dist)} мм</b>
      <span>ΔX ${Math.round(dx)} · ΔY ${Math.round(dy)}</span>
      <span>${deg.toFixed(1)}°</span>
      <button class="rl-btn" data-ruler-act="copy" title="drive.straight(${Math.round(dist)})">${t("rl_copy")}</button>
      <button class="rl-btn" data-ruler-act="clear">×</button>
    `;
  }
}
