import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import { getLang, onLangChange, t, tf } from "../i18n";
import { LDU, PartLibrary, type CatalogPart } from "../parts/PartLibrary";
import type { RobotConfig } from "../robot/config";
import { icon } from "../ui/icons";
import {
  cloneDesign,
  freePort,
  isDevice,
  loadDesign,
  PORTS,
  type Port,
  nextUid,
  parseDesign,
  partMatrix,
  round6,
  saveDesign,
  starterDesign,
  championDesign,
  type PlacedPart,
  type RobotDesign,
} from "./design";
import { designToConfig, type DesignIssue, type DesignReport } from "./designToConfig";
import { analyzeConnections, jointedWith, snapPart, type ConnReport, type Snap } from "./connections";
import { allCollisions, collisionsWith } from "./collisions";
import { Thumbnailer } from "./Thumbnailer";

export interface EditorHost {
  /** "Test on the field" with a robot built from the design. */
  onTest(config: RobotConfig): void;
}

/** Grid step for placing and moving parts: half a Technic hole pitch (4 mm). */
const STEP = 10;
const FINE = 2;
const HISTORY_MAX = 100;

type Hit = { point: THREE.Vector3; normal: THREE.Vector3; uid: number | null };

interface Placing {
  part: string;
  color: number;
  rot: THREE.Quaternion;
  obj: THREE.Group | null;
  hit: Hit | null;
  /** Which of the part's fitting pins/holes takes the connection (Tab cycles). */
  pick: number;
  /** Moving this existing part instead of adding a new one. */
  moveUid: number | null;
  snap: Snap | null;
  /** Parts the ghost runs into where it is now (can't be placed there). */
  blocked: number[];
}

type Pose = Pick<PlacedPart, "part" | "pos" | "rot">;
const BLOCKED = new THREE.Color(0xff4a3d);

/**
 * The robot editor: pick LEGO parts from the palette, place them with a click,
 * move/rotate them with a gizmo or the keyboard, then test the robot on the field.
 * Editor frame = robot frame (+X forward, +Z right, y = 0 floor).
 */
export class Editor {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(38, 1, 0.005, 20);
  private readonly controls: OrbitControls;
  private readonly gizmo: TransformControls;
  private readonly root = new THREE.Group();
  /** Port letters floating over motors and sensors. */
  private readonly portLabels = new THREE.Group();
  private labelCache = new Map<string, THREE.SpriteMaterial>();
  private readonly floor: THREE.Mesh;
  private readonly selBox = new THREE.Box3Helper(new THREE.Box3(), 0xf5b301);
  private readonly issueBoxes = new THREE.Group();
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private readonly objects = new Map<number, THREE.Group>();
  private pickables: THREE.Mesh[] = [];
  private design: RobotDesign;
  private report!: DesignReport;
  private selected: number | null = null;
  private placing: Placing | null = null;
  private conn: ConnReport | null = null;
  private readonly snapMarker: THREE.Mesh;
  private readonly hoverBox = new THREE.Box3Helper(new THREE.Box3(), 0x7cc4ff);
  private hovered: number | null = null;
  /** Camera flight in progress (focus, views). */
  private fly: { p0: THREE.Vector3; t0: THREE.Vector3; p1: THREE.Vector3; t1: THREE.Vector3; start: number; dur: number } | null = null;
  private framedOnce = false;
  private clipboard: PlacedPart | null = null;
  private recent: string[] = loadRecent();
  private helpOpen = false;
  private readonly blockBoxes = new THREE.Group();
  private blockTimer = 0;
  private toastTimer = 0;
  /** Pose of the selected part when a gizmo drag started. */
  private dragStart: Pose | null = null;
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private dragBefore: string | null = null;
  private downAt: { x: number; y: number } | null = null;
  private rightDownAt: { x: number; y: number } | null = null;
  /** Part under the left button when it went down (dragging it moves it). */
  private downUid: number | null = null;
  /** The part being placed follows a left-button drag: letting go drops it. */
  private dragPlacing = false;
  private active = false;
  private thumbs: Thumbnailer | null = null;
  private search = "";

  private readonly el: HTMLElement;
  private palette!: HTMLElement;
  private inspector!: HTMLElement;

  constructor(private readonly canvas: HTMLCanvasElement, stage: HTMLElement, private readonly host: EditorHost) {
    this.design = loadDesign();
    this.report = designToConfig(this.design);

    // ---- Scene ----
    this.scene.background = new THREE.Color(0x1d2128);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x444455, 1.5));
    const sun = new THREE.DirectionalLight(0xffffff, 1.7);
    sun.position.set(0.5, 1.2, 0.35);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -0.35, right: 0.35, top: 0.35, bottom: -0.35, near: 0.1, far: 3 });
    sun.shadow.bias = -0.0004;
    this.scene.add(sun);
    const fill = new THREE.DirectionalLight(0xffffff, 0.5);
    fill.position.set(-0.6, 0.4, -0.5);
    this.scene.add(fill);

    this.floor = new THREE.Mesh(new THREE.PlaneGeometry(3, 3), new THREE.ShadowMaterial({ opacity: 0.28 }));
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.receiveShadow = true;
    this.scene.add(this.floor);
    // 8 mm grid (one stud) and a 40 mm grid on top.
    const fine = new THREE.GridHelper(0.48, 60, 0x2b3038, 0x2b3038);
    const coarse = new THREE.GridHelper(0.48, 12, 0x3d444f, 0x3d444f);
    fine.position.y = 0.0002;
    coarse.position.y = 0.0003;
    this.scene.add(fine, coarse, this.forwardMarker());
    this.scene.add(this.root, this.selBox, this.issueBoxes, this.hoverBox, this.blockBoxes);
    this.selBox.visible = false;
    this.hoverBox.visible = false;
    // Ring that shows where the part being placed connects.
    this.snapMarker = new THREE.Mesh(
      new THREE.TorusGeometry(8 * LDU, 1.2 * LDU, 8, 32),
      new THREE.MeshBasicMaterial({ color: 0x3ddc84, depthTest: false, transparent: true, opacity: 0.95 }),
    );
    this.snapMarker.renderOrder = 10;
    this.snapMarker.visible = false;
    this.scene.add(this.snapMarker);

    this.camera.position.set(0.3, 0.24, 0.34);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.target.set(0, 0.04, 0);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.14;
    this.controls.minDistance = 0.05;
    this.controls.maxDistance = 1.6;
    this.controls.maxPolarAngle = Math.PI - 0.05;
    // The left button is for parts only (pick, place, drag). The right button turns
    // the camera, the wheel button slides it, the wheel zooms toward the cursor.
    this.controls.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
    this.controls.zoomToCursor = true;
    this.controls.screenSpacePanning = true;
    this.controls.zoomSpeed = 1.2;
    this.controls.addEventListener("start", () => (this.fly = null));
    this.controls.enabled = false;
    this.controls.update();

    this.gizmo = new TransformControls(this.camera, canvas);
    this.gizmo.setTranslationSnap(STEP * LDU);
    this.gizmo.setRotationSnap(THREE.MathUtils.degToRad(15));
    this.gizmo.setSize(0.8);
    this.gizmo.enabled = false;
    this.scene.add(this.gizmo.getHelper());
    this.gizmo.addEventListener("dragging-changed", (e) => {
      this.controls.enabled = this.active && !e.value;
      const sel = this.selected !== null ? this.findPart(this.selected) : undefined;
      this.dragStart = e.value && sel ? { part: sel.part, pos: [...sel.pos], rot: [...sel.rot] } : null;
      if (!e.value) (this.selBox.material as THREE.LineBasicMaterial).color.set(0xf5b301);
      if (e.value) this.dragBefore = JSON.stringify(this.design);
      else if (this.dragBefore) {
        const before = this.dragBefore;
        this.dragBefore = null;
        if (before !== JSON.stringify(this.design)) this.pushUndo(before);
        this.afterChange();
      }
    });
    this.gizmo.addEventListener("objectChange", () => this.readGizmo());

    // ---- DOM ----
    this.el = document.createElement("div");
    this.el.id = "editor";
    this.el.className = "hidden";
    stage.appendChild(this.el);
    this.renderUi();
    onLangChange(() => this.renderUi());

    canvas.addEventListener("pointerdown", (e) => this.onPointerDown(e));
    canvas.addEventListener("pointermove", (e) => this.onPointerMove(e));
    canvas.addEventListener("pointerup", (e) => this.onPointerUp(e));
    canvas.addEventListener("pointerleave", () => this.setHover(null));
    canvas.addEventListener("dblclick", (e) => this.onDoubleClick(e));
    // No browser autoscroll on a wheel-button press: it pans the camera here.
    canvas.addEventListener("mousedown", (e) => e.button === 1 && e.preventDefault());
    canvas.addEventListener("auxclick", (e) => e.preventDefault());
    window.addEventListener("keydown", (e) => this.onKey(e));

    void PartLibrary.loadAll(this.design.parts.map((p) => p.part)).then(() => this.afterChange(false));
  }

  get isActive() {
    return this.active;
  }

  /** The current design as a simulator robot (null if it cannot drive). */
  currentConfig(): RobotConfig | null {
    return designToConfig(this.design).config;
  }

  /** Clone of the current robot design (for full project export). */
  exportDesign(): RobotDesign {
    const d = cloneDesign(this.design);
    return { ...d, parts: d.parts.map((p) => ({ ...p })) };
  }

  /** Replace the current robot design (used by project import & drag-and-drop). */
  importDesign(d: RobotDesign): boolean {
    const known = d.parts.filter((p) => PartLibrary.has(p.part));
    if (!known.length && d.parts.length) return false;
    this.select(null);
    this.change((cur) => {
      cur.name = d.name;
      cur.parts = known;
    });
    return true;
  }

  /** Identifies the current design (changes whenever the robot does). */
  designKey() {
    return JSON.stringify(this.design.parts);
  }

  async loadPartsForDesign() {
    await PartLibrary.loadAll(this.design.parts.map((p) => p.part));
  }

  setActive(on: boolean) {
    this.active = on;
    this.el.classList.toggle("hidden", !on);
    this.controls.enabled = on;
    this.gizmo.enabled = on;
    if (on) {
      this.thumbs ??= new Thumbnailer();
      this.fillThumbnails();
      this.afterChange(false);
      if (!this.framedOnce && this.design.parts.length) {
        this.framedOnce = true;
        this.frameAll(true);
      }
    } else {
      this.stopPlacing();
      this.setHover(null);
    }
  }

  resize(w: number, h: number) {
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  frame() {
    const f = this.fly;
    if (f) {
      const k = Math.min(1, (performance.now() - f.start) / f.dur);
      const e = 1 - Math.pow(1 - k, 3);
      this.camera.position.lerpVectors(f.p0, f.p1, e);
      this.controls.target.lerpVectors(f.t0, f.t1, e);
      if (k >= 1) this.fly = null;
    }
    this.controls.update();
  }

  // =====================================================================
  // Camera
  // =====================================================================

  /** Move the camera smoothly so it looks at `target` from `dir`, `dist` away. */
  private flyTo(target: THREE.Vector3, dir: THREE.Vector3, dist: number, instant = false) {
    const p1 = target.clone().addScaledVector(dir.clone().normalize(), dist);
    if (instant) {
      this.fly = null;
      this.camera.position.copy(p1);
      this.controls.target.copy(target);
      this.controls.update();
      return;
    }
    this.fly = { p0: this.camera.position.clone(), t0: this.controls.target.clone(), p1, t1: target.clone(), start: performance.now(), dur: 380 };
  }

  /** Distance at which a box fills the view comfortably. */
  private fitDistance(box: THREE.Box3) {
    const r = Math.max(0.012, box.getBoundingSphere(new THREE.Sphere()).radius);
    const fov = THREE.MathUtils.degToRad(this.camera.fov) / 2;
    const fovX = Math.atan(Math.tan(fov) * this.camera.aspect);
    return THREE.MathUtils.clamp((r / Math.sin(Math.min(fov, fovX))) * 1.1, this.controls.minDistance, this.controls.maxDistance);
  }

  private robotBox() {
    const box = new THREE.Box3();
    for (const p of this.design.parts) if (PartLibrary.has(p.part)) box.union(PartLibrary.localBox(p.part).applyMatrix4(partMatrix(p)));
    if (box.isEmpty()) box.setFromCenterAndSize(new THREE.Vector3(0, 0.04, 0), new THREE.Vector3(0.16, 0.08, 0.16));
    return box;
  }

  private viewDir() {
    return new THREE.Vector3().subVectors(this.camera.position, this.controls.target);
  }

  /** Show the whole robot (Home). */
  private frameAll(instant = false) {
    const box = this.robotBox();
    this.flyTo(box.getCenter(new THREE.Vector3()), this.viewDir(), this.fitDistance(box), instant);
  }

  /** Bring a part to the middle of the view and close up. */
  private focusPart(uid: number) {
    const p = this.findPart(uid);
    if (!p) return;
    const box = PartLibrary.localBox(p.part).applyMatrix4(partMatrix(p));
    this.flyTo(box.getCenter(new THREE.Vector3()), this.viewDir(), Math.max(0.09, this.fitDistance(box) * 1.3));
  }

  /** Standard views: front, side, top, 3D. */
  private setView(v: "front" | "side" | "top" | "iso") {
    const dir = {
      front: new THREE.Vector3(1, 0.12, 0),
      side: new THREE.Vector3(0, 0.12, 1),
      // Straight down, robot's front pointing up the screen.
      top: new THREE.Vector3(-0.001, 1, 0),
      iso: new THREE.Vector3(0.75, 0.6, 0.85),
    }[v];
    const box = this.robotBox();
    this.flyTo(box.getCenter(new THREE.Vector3()), dir, this.fitDistance(box));
  }

  private setHover(uid: number | null) {
    if (uid === this.selected || this.placing) uid = null;
    this.hovered = uid;
    const p = uid !== null ? this.findPart(uid) : undefined;
    this.hoverBox.visible = !!p;
    if (p) this.hoverBox.box.copy(PartLibrary.localBox(p.part).applyMatrix4(partMatrix(p))).expandByScalar(0.0006);
  }

  // =====================================================================
  // Design changes
  // =====================================================================

  private change(fn: (d: RobotDesign) => void) {
    const before = JSON.stringify(this.design);
    fn(this.design);
    if (JSON.stringify(this.design) === before) return;
    this.pushUndo(before);
    this.afterChange();
  }

  private pushUndo(before: string) {
    this.undoStack.push(before);
    if (this.undoStack.length > HISTORY_MAX) this.undoStack.shift();
    this.redoStack = [];
  }

  private undo() {
    const prev = this.undoStack.pop();
    if (!prev) return;
    this.redoStack.push(JSON.stringify(this.design));
    this.design = JSON.parse(prev);
    if (this.selected !== null && !this.findPart(this.selected)) this.select(null);
    this.afterChange();
  }

  private redo() {
    const next = this.redoStack.pop();
    if (!next) return;
    this.undoStack.push(JSON.stringify(this.design));
    this.design = JSON.parse(next);
    if (this.selected !== null && !this.findPart(this.selected)) this.select(null);
    this.afterChange();
  }

  private afterChange(save = true) {
    if (save) saveDesign(this.design);
    void PartLibrary.loadAll(this.design.parts.map((p) => p.part)).then(() => {
      this.syncObjects();
      this.refreshReport();
      this.updateInspector();
    });
    this.refreshReport();
    this.updateInspector();
  }

  private refreshReport() {
    if (!PartLibrary.catalog) return;
    this.report = designToConfig(this.design);
    this.conn = analyzeConnections(this.design.parts);
    // Parts passing through each other (only once every part's shape is loaded).
    if (this.design.parts.every((p) => !PartLibrary.has(p.part) || PartLibrary.isLoaded(p.part))) {
      const pairs = allCollisions(this.design.parts, this.conn.links);
      if (pairs.length) this.report.warnings.unshift({ key: "w_overlap", args: { n: pairs.length }, uids: [...new Set(pairs.flat())] });
    }
  }

  /**
   * Parts that `pose` (of part `uid`, or a new part) would run into. With `before`,
   * only parts it does not already overlap there count, so a part that is stuck
   * can still be moved out.
   */
  private blockers(uid: number | null, pose: Pose, before?: Pose): number[] {
    const parts = this.design.parts;
    const now = collisionsWith(pose, parts, uid, jointedWith(pose, parts, uid));
    if (!now.length || !before) return now;
    const old = new Set(collisionsWith(before, parts, uid, jointedWith(before, parts, uid)));
    return now.filter((u) => !old.has(u));
  }

  private partName(uid: number) {
    const p = this.findPart(uid);
    return p ? this.name(PartLibrary.part(p.part)) : "";
  }

  /** "Can't go there": a message and the parts in the way flash red. */
  private refuse(uids: number[]) {
    this.toast(tf("ed_blocked", { name: this.partName(uids[0]) }));
    this.blockBoxes.clear();
    for (const u of uids) {
      const p = this.findPart(u);
      if (p) this.blockBoxes.add(new THREE.Box3Helper(PartLibrary.localBox(p.part).applyMatrix4(partMatrix(p)).expandByScalar(0.001), 0xff4a3d));
    }
    clearTimeout(this.blockTimer);
    this.blockTimer = window.setTimeout(() => this.blockBoxes.clear(), 900);
  }

  private toast(text: string) {
    const el = this.el.querySelector<HTMLElement>(".ed-toast");
    if (!el) return;
    el.textContent = text;
    el.classList.add("show");
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => el.classList.remove("show"), 1800);
  }

  /** Change one part's pose unless that runs it into another part. */
  private movePart(uid: number, pos: PlacedPart["pos"], rot: PlacedPart["rot"]) {
    const p = this.findPart(uid);
    if (!p) return;
    const hit = this.blockers(uid, { part: p.part, pos, rot }, p);
    if (hit.length) return this.refuse(hit);
    this.change((d) => {
      const q = d.parts.find((x) => x.uid === uid)!;
      q.pos = pos;
      q.rot = rot;
    });
  }

  private findPart(uid: number) {
    return this.design.parts.find((p) => p.uid === uid);
  }

  /** Make the 3D objects match the design. */
  private syncObjects() {
    const seen = new Set<number>();
    for (const p of this.design.parts) {
      if (!PartLibrary.has(p.part) || !PartLibrary.isLoaded(p.part)) continue;
      seen.add(p.uid);
      let obj = this.objects.get(p.uid);
      if (obj && (obj.userData.color !== p.color || obj.userData.partId !== p.part)) {
        if (this.gizmo.object === obj) this.gizmo.detach();
        obj.removeFromParent();
        obj = undefined;
      }
      if (!obj) {
        obj = PartLibrary.instantiate(p.part, p.color);
        obj.userData.uid = p.uid;
        obj.userData.color = p.color;
        this.root.add(obj);
        this.objects.set(p.uid, obj);
      }
      partMatrix(p).decompose(obj.position, obj.quaternion, obj.scale);
      obj.visible = this.placing?.moveUid !== p.uid;
    }
    for (const [uid, obj] of this.objects) {
      if (seen.has(uid)) continue;
      if (this.gizmo.object === obj) this.gizmo.detach();
      obj.removeFromParent();
      this.objects.delete(uid);
    }
    this.pickables = [];
    for (const obj of this.objects.values()) obj.traverse((o) => o instanceof THREE.Mesh && this.pickables.push(o));
    this.updatePortLabels();
    this.attachGizmo();
    this.updateSelBox();
    this.updateIssueBoxes();
    if (this.hovered !== null) this.setHover(this.findPart(this.hovered) ? this.hovered : null);
  }

  /** A letter over every motor and sensor: which hub port its cable goes to. */
  private updatePortLabels() {
    if (!this.portLabels.parent) this.scene.add(this.portLabels);
    this.portLabels.clear();
    for (const p of this.design.parts) {
      if (!isDevice(p.part) || !PartLibrary.isLoaded(p.part)) continue;
      if (this.placing?.moveUid === p.uid) continue;
      const box = PartLibrary.localBox(p.part).applyMatrix4(partMatrix(p));
      const sprite = new THREE.Sprite(this.labelMaterial(p.port ?? "–"));
      sprite.position.set((box.min.x + box.max.x) / 2, box.max.y + 0.009, (box.min.z + box.max.z) / 2);
      sprite.scale.setScalar(0.014);
      sprite.renderOrder = 10;
      this.portLabels.add(sprite);
    }
  }

  private labelMaterial(text: string) {
    let m = this.labelCache.get(text);
    if (!m) {
      const c = document.createElement("canvas");
      c.width = c.height = 64;
      const g = c.getContext("2d")!;
      const off = text === "–";
      g.fillStyle = off ? "#5b626c" : "#f5b301";
      g.beginPath();
      g.arc(32, 32, 28, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = off ? "#e7e9ec" : "#1a1500";
      g.font = "bold 38px Segoe UI, system-ui, sans-serif";
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(text, 32, 34);
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      m = new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true });
      this.labelCache.set(text, m);
    }
    return m;
  }

  /** Plug a device into `port` (null = unplug). A device already there swaps places. */
  private setPort(uid: number, port: Port | null) {
    this.change((d) => {
      const me = d.parts.find((p) => p.uid === uid);
      if (!me) return;
      const other = port ? d.parts.find((p) => p.uid !== uid && p.port === port) : undefined;
      if (other) other.port = me.port ?? null;
      me.port = port;
    });
    this.updateInspector();
  }

  /** The hub's six ports and what is plugged into each. */
  private hubPortsHtml() {
    const rows = PORTS.map((port) => {
      const p = this.design.parts.find((x) => x.port === port && isDevice(x.part));
      const name = p ? this.name(PartLibrary.part(p.part)) : t("ed_portFree");
      return `<button class="ed-hubport${p ? " used" : ""}" ${p ? `data-uid="${p.uid}"` : "disabled"}><b>${port}</b><span>${name}</span></button>`;
    });
    return `<div class="ed-hubports">${rows.join("")}</div>`;
  }

  private select(uid: number | null) {
    this.selected = uid;
    if (uid !== null && uid === this.hovered) this.setHover(null);
    this.attachGizmo();
    this.updateSelBox();
    this.updateInspector();
  }

  private attachGizmo() {
    const obj = this.selected !== null ? this.objects.get(this.selected) : undefined;
    if (obj && this.gizmo.object !== obj) this.gizmo.attach(obj);
    if (!obj) this.gizmo.detach();
  }

  private updateSelBox() {
    const obj = this.selected !== null ? this.objects.get(this.selected) : undefined;
    const p = this.selected !== null ? this.findPart(this.selected) : undefined;
    this.selBox.visible = !!(obj && p);
    if (obj && p) this.selBox.box.copy(PartLibrary.localBox(p.part).applyMatrix4(partMatrix(p))).expandByScalar(0.0008);
  }

  private updateIssueBoxes() {
    this.issueBoxes.clear();
    const uids = new Set<number>();
    for (const i of [...this.report.errors, ...this.report.warnings]) for (const u of i.uids ?? []) uids.add(u);
    for (const uid of uids) {
      const p = this.findPart(uid);
      if (!p) continue;
      const box = PartLibrary.localBox(p.part).applyMatrix4(partMatrix(p)).expandByScalar(0.0015);
      this.issueBoxes.add(new THREE.Box3Helper(box, 0xff7a45));
    }
  }

  /** Gizmo moved the selected object: write it back to the design (snapped). */
  private readGizmo() {
    const obj = this.gizmo.object;
    const p = this.selected !== null ? this.findPart(this.selected) : undefined;
    if (!obj || !p) return;
    const pos = [obj.position.x / LDU, obj.position.y / LDU, obj.position.z / LDU].map((v) => Math.round(v * 2) / 2) as PlacedPart["pos"];
    const rot = [obj.quaternion.x, obj.quaternion.y, obj.quaternion.z, obj.quaternion.w].map(round6) as PlacedPart["rot"];
    // Running into another part: the part stops where it last was free.
    const hit = this.blockers(p.uid, { part: p.part, pos, rot }, this.dragStart ?? p);
    const box = (this.selBox.material as THREE.LineBasicMaterial).color;
    if (hit.length) {
      partMatrix(p).decompose(obj.position, obj.quaternion, obj.scale);
      box.copy(BLOCKED);
      if (!this.blockBoxes.children.length) this.refuse(hit);
      return;
    }
    box.set(0xf5b301);
    p.pos = pos;
    p.rot = rot;
    this.updateSelBox();
    this.updatePositionInputs();
  }

  private rotateSelected(axis: "x" | "y" | "z", sign: number) {
    const q = axisQuat(axis, sign * 90);
    if (this.placing) {
      this.placing.rot.premultiply(q);
      this.updateGhost();
      return;
    }
    const p = this.selected !== null ? this.findPart(this.selected) : undefined;
    if (!p) return;
    const r = new THREE.Quaternion(...p.rot).premultiply(q);
    this.movePart(p.uid, [...p.pos], [r.x, r.y, r.z, r.w].map(round6) as PlacedPart["rot"]);
  }

  private moveSelected(dx: number, dy: number, dz: number) {
    const p = this.selected !== null ? this.findPart(this.selected) : undefined;
    if (!p) return;
    this.movePart(p.uid, [p.pos[0] + dx, p.pos[1] + dy, p.pos[2] + dz], [...p.rot]);
  }

  private deleteSelected() {
    const uid = this.selected;
    if (uid === null) return;
    this.select(null);
    this.change((d) => (d.parts = d.parts.filter((p) => p.uid !== uid)));
  }

  private duplicateSelected() {
    const p = this.selected !== null ? this.findPart(this.selected) : undefined;
    if (!p) return;
    void this.startPlacing(p.part, p.color, new THREE.Quaternion(...p.rot));
  }

  private setColour(code: number) {
    if (this.placing) {
      this.placing.color = code;
      void this.startPlacing(this.placing.part, code, this.placing.rot);
      return;
    }
    const uid = this.selected;
    if (uid === null) return;
    this.change((d) => (d.parts.find((p) => p.uid === uid)!.color = code));
  }

  // =====================================================================
  // Placing new parts
  // =====================================================================

  private async startPlacing(part: string, color?: number, rot?: THREE.Quaternion, moveUid: number | null = null) {
    const info = PartLibrary.part(part);
    const hit = this.placing?.hit ?? null;
    // A colour change while moving a part keeps moving it.
    const keepMove = this.placing?.part === part ? this.placing.moveUid : null;
    if (moveUid === null && keepMove === null) this.useRecent(part);
    this.stopPlacing();
    this.select(null);
    this.setHover(null);
    this.placing = { part, color: color ?? info.color, rot: rot?.clone() ?? new THREE.Quaternion(), obj: null, hit, pick: 0, moveUid: moveUid ?? keepMove, snap: null, blocked: [] };
    this.syncObjects();
    this.updateInspector();
    this.markTile();
    await PartLibrary.load(part);
    if (!this.placing || this.placing.part !== part) return;
    const obj = PartLibrary.instantiate(part, this.placing.color);
    obj.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        const m = (o.material as THREE.MeshStandardMaterial).clone();
        m.userData.base = m.color.clone();
        m.transparent = true;
        m.opacity = 0.62;
        m.depthWrite = false;
        o.material = m;
        o.castShadow = false;
      }
    });
    obj.visible = !!hit;
    this.placing.obj = obj;
    this.scene.add(obj);
    this.updateGhost();
  }

  private stopPlacing() {
    const moved = this.placing?.moveUid ?? null;
    if (this.placing?.obj) {
      this.placing.obj.traverse((o) => o instanceof THREE.Mesh && (o.material as THREE.Material).dispose());
      this.placing.obj.removeFromParent();
    }
    this.placing = null;
    this.snapMarker.visible = false;
    if (moved !== null) this.syncObjects();
    this.markTile();
  }

  /** Pick up the selected part and put it somewhere else (G). */
  private grabSelected() {
    const p = this.selected !== null ? this.findPart(this.selected) : undefined;
    if (!p) return;
    void this.startPlacing(p.part, p.color, new THREE.Quaternion(...p.rot), p.uid);
  }

  private updateGhost() {
    const pl = this.placing;
    if (!pl?.obj) return;
    if (!pl.hit) {
      pl.obj.visible = false;
      this.snapMarker.visible = false;
      return;
    }
    const { pos, rot, snap } = this.ghostPose(pl);
    const was = `${!!pl.snap}/${pl.blocked[0] ?? ""}`;
    pl.snap = snap;
    pl.blocked = this.blockers(pl.moveUid, { part: pl.part, pos, rot: [rot.x, rot.y, rot.z, rot.w] });
    const red = pl.blocked.length > 0;
    pl.obj.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      const m = o.material as THREE.MeshStandardMaterial;
      m.color.copy(red ? BLOCKED : m.userData.base);
      m.emissive.set(red ? 0x5a0d08 : 0x000000);
    });
    (this.snapMarker.material as THREE.MeshBasicMaterial).color.set(red ? 0xff4a3d : 0x3ddc84);
    pl.obj.visible = true;
    pl.obj.position.set(pos[0] * LDU, pos[1] * LDU, pos[2] * LDU);
    pl.obj.quaternion.copy(rot);
    this.snapMarker.visible = !!snap;
    if (snap) {
      this.snapMarker.position.copy(snap.at).multiplyScalar(LDU);
      this.snapMarker.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), snap.axis);
    }
    if (was !== `${!!snap}/${pl.blocked[0] ?? ""}`) this.updateInspector();
  }

  /**
   * Where the part being placed goes: into the nearest pin/hole/axle connection that
   * fits, or (nothing fits nearby) resting on the surface under the cursor.
   */
  private ghostPose(pl: Placing): { pos: [number, number, number]; rot: THREE.Quaternion; snap: Snap | null } {
    const hit = pl.hit!;
    if (hit.uid !== null) {
      const others = this.design.parts.filter((p) => p.uid !== pl.moveUid);
      const snap = snapPart(pl.part, pl.rot, hit.point.clone().divideScalar(LDU), hit.normal, others, pl.pick);
      if (snap) return { pos: snap.pos, rot: snap.rot, snap };
    }
    return { pos: this.ghostPosition(hit, pl.part, pl.rot), rot: pl.rot.clone(), snap: null };
  }

  /**
   * Where a new part goes for a surface point under the cursor: resting against that
   * surface (along its normal), snapped to the grid along the surface.
   */
  private ghostPosition(hit: Hit, part: string, rot: THREE.Quaternion): [number, number, number] {
    const rb = PartLibrary.localBox(part).applyMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(rot));
    const n = hit.normal;
    const ax = Math.abs(n.x) > Math.abs(n.y) ? (Math.abs(n.x) > Math.abs(n.z) ? 0 : 2) : Math.abs(n.y) > Math.abs(n.z) ? 1 : 2;
    const sign = Math.sign(n.getComponent(ax)) || 1;
    const P = hit.point.clone().divideScalar(LDU);
    const pos: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      if (i === ax) {
        const v = sign > 0 ? P.getComponent(i) - rb.min.getComponent(i) / LDU : P.getComponent(i) - rb.max.getComponent(i) / LDU;
        pos[i] = Math.round(v * 2) / 2;
      } else {
        pos[i] = Math.round(P.getComponent(i) / STEP) * STEP;
      }
    }
    return pos;
  }

  private placeGhost(keepPlacing: boolean) {
    const pl = this.placing;
    if (!pl?.obj?.visible || !pl.hit) return;
    const { pos, rot } = this.ghostPose(pl);
    const r = [rot.x, rot.y, rot.z, rot.w].map(round6) as PlacedPart["rot"];
    const moveUid = pl.moveUid;
    const hit = this.blockers(moveUid, { part: pl.part, pos, rot: r });
    if (hit.length) return this.refuse(hit);
    if (moveUid !== null) {
      this.stopPlacing();
      this.change((d) => {
        const p = d.parts.find((x) => x.uid === moveUid);
        if (p) Object.assign(p, { pos, rot: r, color: pl.color });
      });
      this.select(moveUid);
      return;
    }
    const uid = nextUid(this.design);
    const part: PlacedPart = { uid, part: pl.part, color: pl.color, pos, rot: r };
    // A new motor or sensor gets its cable plugged into the next free port.
    if (isDevice(pl.part)) part.port = freePort(this.design);
    this.change((d) => d.parts.push(part));
    if (!keepPlacing) {
      this.stopPlacing();
      this.select(uid);
    }
  }

  // =====================================================================
  // Pointer and keyboard
  // =====================================================================

  private setPointer(e: PointerEvent) {
    const r = this.canvas.getBoundingClientRect();
    this.pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
  }

  private pick(withFloor: boolean): Hit | null {
    const moving = this.placing?.moveUid;
    const own = moving != null ? this.objects.get(moving) : undefined;
    const meshes = own ? this.pickables.filter((m) => !isInside(m, own)) : this.pickables;
    const targets: THREE.Object3D[] = withFloor ? [...meshes, this.floor] : meshes;
    const hits = this.raycaster.intersectObjects(targets, false);
    const h = hits[0];
    if (!h) return null;
    const normal = h.face ? h.face.normal.clone().transformDirection(h.object.matrixWorld) : new THREE.Vector3(0, 1, 0);
    if (h.object === this.floor) normal.set(0, 1, 0);
    // Parts are drawn double-sided: make the normal face the camera.
    if (normal.dot(this.raycaster.ray.direction) > 0) normal.negate();
    let uid: number | null = null;
    for (let o: THREE.Object3D | null = h.object; o; o = o.parent) {
      if (o.userData.uid !== undefined) {
        uid = o.userData.uid;
        break;
      }
    }
    return { point: h.point.clone(), normal, uid };
  }

  private onPointerDown(e: PointerEvent) {
    if (!this.active) return;
    if (e.button === 2) this.rightDownAt = { x: e.clientX, y: e.clientY };
    if (e.button !== 0) return;
    // A press on the gizmo belongs to the gizmo.
    this.downAt = this.gizmo.axis ? null : { x: e.clientX, y: e.clientY };
    this.setPointer(e);
    this.downUid = this.downAt && !this.placing ? (this.pick(false)?.uid ?? null) : null;
  }

  private onPointerMove(e: PointerEvent) {
    if (!this.active) return;
    this.setPointer(e);
    // Left-button drag on a part: pick it up and carry it.
    if (this.downAt && this.downUid !== null && !this.placing && e.buttons & 1) {
      if (Math.hypot(e.clientX - this.downAt.x, e.clientY - this.downAt.y) > 5) {
        const p = this.findPart(this.downUid);
        this.downUid = null;
        this.downAt = null;
        if (p) {
          this.dragPlacing = true;
          void this.startPlacing(p.part, p.color, new THREE.Quaternion(...p.rot), p.uid);
        }
      }
      return;
    }
    if (this.placing) {
      const hit = this.pick(true);
      this.placing.hit = hit;
      this.updateGhost();
      this.canvas.style.cursor = "crosshair";
    } else if (!this.gizmo.dragging && !(e.buttons & 7)) {
      const hit = this.pick(false);
      this.canvas.style.cursor = hit ? "pointer" : "";
      this.setHover(hit?.uid ?? null);
    }
  }

  private onPointerUp(e: PointerEvent) {
    if (!this.active) return;
    if (e.button === 2 && this.rightDownAt) {
      // A right click (not a drag): cancel placing, or drop the selection.
      const moved = Math.hypot(e.clientX - this.rightDownAt.x, e.clientY - this.rightDownAt.y);
      this.rightDownAt = null;
      if (moved <= 5) this.cancel();
      return;
    }
    if (e.button === 0 && this.dragPlacing) {
      // End of a drag: drop the part here, or (blocked, off the floor) put it back.
      this.dragPlacing = false;
      if (!this.placing) return;
      this.setPointer(e);
      this.placing.hit = this.pick(true);
      this.updateGhost();
      const uid = this.placing.moveUid;
      if (this.placing.blocked.length || !this.placing.obj?.visible) {
        if (this.placing.blocked.length) this.refuse(this.placing.blocked);
        this.cancel();
      } else this.placeGhost(false);
      if (uid !== null && !this.placing) this.select(uid);
      return;
    }
    if (e.button !== 0 || !this.downAt) return;
    const moved = Math.hypot(e.clientX - this.downAt.x, e.clientY - this.downAt.y);
    this.downAt = null;
    this.downUid = null;
    if (moved > 5) return;
    this.setPointer(e);
    if (this.placing) {
      this.placing.hit = this.pick(true);
      this.updateGhost();
      this.placeGhost(!e.shiftKey);
      return;
    }
    this.select(this.pick(false)?.uid ?? null);
  }

  private onDoubleClick(e: MouseEvent) {
    if (!this.active || this.placing) return;
    this.setPointer(e as PointerEvent);
    const uid = this.pick(false)?.uid ?? null;
    if (uid !== null) this.focusPart(uid);
    else this.frameAll();
  }

  /** Esc / right click: stop placing (a moved part goes back), or deselect. */
  private cancel() {
    const moved = this.placing?.moveUid ?? null;
    if (this.placing) this.stopPlacing();
    else this.select(null);
    if (moved !== null) this.select(moved);
    this.updateInspector();
  }

  private copySelected() {
    const p = this.selected !== null ? this.findPart(this.selected) : undefined;
    if (p) this.clipboard = JSON.parse(JSON.stringify(p));
  }

  private paste() {
    const c = this.clipboard;
    if (c && PartLibrary.has(c.part)) void this.startPlacing(c.part, c.color, new THREE.Quaternion(...c.rot));
  }

  private onKey(e: KeyboardEvent) {
    if (!this.active) return;
    const tgt = e.target as HTMLElement;
    if (tgt.tagName === "INPUT" || tgt.tagName === "TEXTAREA") return;
    const ctrl = e.ctrlKey || e.metaKey;
    const step = e.shiftKey ? FINE : STEP;
    if (ctrl && e.code === "KeyZ") {
      e.shiftKey ? this.redo() : this.undo();
    } else if (ctrl && e.code === "KeyY") {
      this.redo();
    } else if (ctrl && e.code === "KeyD") {
      this.duplicateSelected();
    } else if (ctrl && e.code === "KeyC") {
      this.copySelected();
    } else if (ctrl && e.code === "KeyV") {
      this.paste();
    } else if (ctrl) {
      return;
    } else if (e.code === "Escape") {
      if (this.helpOpen) this.toggleHelp(false);
      else this.cancel();
    } else if (e.code === "Home" || e.code === "KeyH") {
      this.frameAll();
    } else if (e.code === "Period" || e.code === "NumpadDecimal") {
      if (this.selected !== null) this.focusPart(this.selected);
      else this.frameAll();
    } else if (e.code === "Digit1" || e.code === "Numpad1") {
      this.setView("front");
    } else if (e.code === "Digit2" || e.code === "Numpad3") {
      this.setView("side");
    } else if (e.code === "Digit3" || e.code === "Numpad7") {
      this.setView("top");
    } else if (e.code === "Digit4" || e.code === "Numpad5") {
      this.setView("iso");
    } else if (e.key === "?" || e.code === "F1") {
      this.toggleHelp();
    } else if (e.code === "KeyG") {
      this.grabSelected();
    } else if (e.code === "Tab") {
      if (!this.placing) return;
      this.placing.pick += e.shiftKey ? -1 : 1;
      this.updateGhost();
    } else if (e.code === "Delete" || e.code === "Backspace") {
      this.deleteSelected();
    } else if (e.code === "KeyR") {
      this.rotateSelected("y", e.shiftKey ? -1 : 1);
    } else if (e.code === "KeyT") {
      this.rotateSelected("x", e.shiftKey ? -1 : 1);
    } else if (e.code === "KeyF") {
      this.rotateSelected("z", e.shiftKey ? -1 : 1);
    } else if (e.code === "KeyW") {
      this.setGizmoMode("translate");
    } else if (e.code === "KeyE") {
      this.setGizmoMode("rotate");
    } else if (e.code === "PageUp") {
      this.moveSelected(0, step, 0);
    } else if (e.code === "PageDown") {
      this.moveSelected(0, -step, 0);
    } else if (e.code.startsWith("Arrow")) {
      // Arrows move along the floor axis closest to where the camera looks.
      const f = new THREE.Vector3().subVectors(this.controls.target, this.camera.position).setY(0);
      const fwd = Math.abs(f.x) > Math.abs(f.z) ? new THREE.Vector3(Math.sign(f.x), 0, 0) : new THREE.Vector3(0, 0, Math.sign(f.z));
      const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
      const d = { ArrowUp: fwd, ArrowDown: fwd.clone().negate(), ArrowRight: right, ArrowLeft: right.clone().negate() }[e.code];
      if (!d) return;
      this.moveSelected(d.x * step, 0, d.z * step);
    } else {
      return;
    }
    e.preventDefault();
  }

  private setGizmoMode(mode: "translate" | "rotate") {
    this.gizmo.setMode(mode);
    this.gizmo.setSpace(mode === "rotate" ? "local" : "world");
    this.el.querySelectorAll<HTMLElement>("[data-gizmo]").forEach((b) => b.classList.toggle("on", b.dataset.gizmo === mode));
  }

  // =====================================================================
  // UI
  // =====================================================================

  private name(p: CatalogPart) {
    return getLang() === "kk" ? p.kk : p.ru;
  }

  private renderUi() {
    if (!PartLibrary.catalog) {
      this.el.innerHTML = `<div class="ed-loading panel">${t("ed_loading")}</div>`;
      void PartLibrary.init().then(() => this.renderUi());
      return;
    }
    const cat = PartLibrary.catalog;
    const lang = getLang();
    this.el.innerHTML = `
      <aside class="ed-palette panel">
        <div class="ed-title">${t("ed_parts")}</div>
        <input class="ed-search" type="search" placeholder="${t("ed_search")}" value="${escapeAttr(this.search)}">
        <div class="ed-cats">
          <section class="ed-recent" ${this.recent.length ? "" : "hidden"}>
            <h4>${t("ed_recent")}</h4>
            <div class="ed-grid">${this.recentTiles()}</div>
          </section>
          ${cat.categories
            .map(
              (c) => `
            <section data-cat="${c.id}">
              <h4>${lang === "kk" ? c.kk : c.ru}</h4>
              <div class="ed-grid">
                ${cat.parts
                  .filter((p) => p.cat === c.id)
                  .map(
                    (p) => `<button class="ed-tile" data-part="${p.id}" title="${escapeAttr(this.name(p))} · ${p.id}">
                      <span class="ed-thumb">${this.thumbs?.cached(p.id) ? `<img src="${this.thumbs.cached(p.id)}" alt="">` : ""}</span>
                      <span class="ed-tname">${this.name(p)}</span>
                    </button>`,
                  )
                  .join("")}
              </div>
            </section>`,
            )
            .join("")}
        </div>
      </aside>
      <div class="ed-toolbar panel">
        <button class="tb icon" data-act="palette" data-tip="${t("ed_togglePalette")}">${icon("panelLeft")}</button>
        <button class="tb icon" data-act="undo" data-tip="${t("ed_undo")}">${icon("undo")}</button>
        <button class="tb icon" data-act="redo" data-tip="${t("ed_redo")}">${icon("redo")}</button>
        <span class="vsep"></span>
        <button class="tb icon on" data-gizmo="translate" data-tip="${t("ed_move")}">${icon("move")}</button>
        <button class="tb icon" data-gizmo="rotate" data-tip="${t("ed_rotateMode")}">${icon("rotate")}</button>
        <span class="vsep"></span>
        <button class="tb icon" data-act="starter" data-tip="${t("ed_new")}">${icon("starter")}</button>
        <button class="tb" data-act="champion" data-tip="Загрузить готового робота «Чемпион FLL Pro» (ковш + рука C + датчики E/F)">★ Pro</button>
        <button class="tb icon" data-act="clear" data-tip="${t("ed_clear")}">${icon("trash")}</button>
        <span class="vsep"></span>
        <button class="tb icon" data-act="open" data-tip="${t("ed_open")}">${icon("open")}</button>
        <button class="tb icon" data-act="save" data-tip="${t("ed_save")}">${icon("save")}</button>
        <input type="file" accept=".json,application/json" hidden>
        <span class="vsep"></span>
        <button class="tb icon" data-act="frame" data-tip="${t("ed_frame")}">${icon("frame")}</button>
        <button class="tb" data-view="front" data-tip="${t("ed_viewFront")}">${t("v_front")}</button>
        <button class="tb" data-view="side" data-tip="${t("ed_viewSide")}">${t("v_side")}</button>
        <button class="tb" data-view="top" data-tip="${t("ed_viewTop")}">${t("v_top")}</button>
        <button class="tb" data-view="iso" data-tip="${t("ed_viewIso")}">3D</button>
        <span class="vsep"></span>
        <button class="tb icon" data-act="help" data-tip="${t("ed_help")}">${icon("help")}</button>
        <button class="tb icon tip-end" data-act="inspector" data-tip="${t("ed_toggleInspector")}">${icon("panelRight")}</button>
      </div>
      <div class="ed-help panel${this.helpOpen ? "" : " hidden"}">${this.helpHtml()}</div>
      <aside class="ed-inspector panel"></aside>
      <div class="ed-toast panel"></div>
      <div class="ed-hint panel">
        <span><kbd>${t("k_lmb")}</kbd> ${t("m_parts")}</span>
        <span><kbd>${t("k_rmb")}</kbd> ${t("m_orbit")}</span>
        <span><kbd>${t("k_mmb")}</kbd> ${t("m_pan")}</span>
        <span><kbd>${t("k_wheel")}</kbd> ${t("m_zoom")}</span>
        <span><kbd>?</kbd> ${t("m_help")}</span>
      </div>
    `;
    this.palette = this.el.querySelector(".ed-palette")!;
    this.inspector = this.el.querySelector(".ed-inspector")!;

    // One handler for every tile, including the "recent" ones that get redrawn.
    this.palette.addEventListener("click", (ev) => {
      const b = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-part]");
      if (!b) return;
      if (this.placing && this.placing.part === b.dataset.part && this.placing.moveUid === null) this.stopPlacing();
      else void this.startPlacing(b.dataset.part!);
      this.updateInspector();
      b.blur();
    });
    const search = this.palette.querySelector<HTMLInputElement>(".ed-search")!;
    search.addEventListener("input", () => {
      this.search = search.value;
      this.applySearch();
    });
    this.applySearch();

    const tb = this.el.querySelector<HTMLElement>(".ed-toolbar")!;
    const on = (act: string, fn: () => void) => tb.querySelector(`[data-act="${act}"]`)!.addEventListener("click", fn);
    for (const name of ["palette", "inspector"]) {
      const btn = tb.querySelector<HTMLElement>(`[data-act="${name}"]`)!;
      const key = `editor.hide.${name}`;
      const show = (hidden: boolean) => {
        this.el.classList.toggle(`no-${name}`, hidden);
        btn.classList.toggle("on", !hidden);
      };
      show(localStorage.getItem(key) === "1");
      on(name, () => {
        const hidden = !this.el.classList.contains(`no-${name}`);
        localStorage.setItem(key, hidden ? "1" : "0");
        show(hidden);
      });
    }
    on("undo", () => this.undo());
    on("redo", () => this.redo());
    on("starter", () => {
      if (!confirm(t("ed_confirmNew"))) return;
      this.select(null);
      this.change((d) => (d.parts = starterDesign().parts));
    });
    on("champion", () => {
      this.select(null);
      const pro = championDesign();
      void PartLibrary.loadAll(pro.parts.map((p) => p.part)).then(() => {
        this.change((d) => {
          d.name = pro.name;
          d.parts = pro.parts;
        });
        this.frameAll();
      });
    });
    on("clear", () => {
      if (!confirm(t("ed_confirmClear"))) return;
      this.select(null);
      this.change((d) => (d.parts = []));
    });
    on("save", () => this.download());
    on("frame", () => this.frameAll());
    on("help", () => this.toggleHelp());
    tb.querySelectorAll<HTMLElement>("[data-view]").forEach((b) =>
      b.addEventListener("click", () => this.setView(b.dataset.view as "front" | "side" | "top" | "iso")),
    );
    this.el.querySelector(".ed-help")!.addEventListener("click", (ev) => {
      if ((ev.target as HTMLElement).closest("[data-close]")) this.toggleHelp(false);
    });
    const file = tb.querySelector<HTMLInputElement>('input[type="file"]')!;
    on("open", () => file.click());
    file.addEventListener("change", async () => {
      const f = file.files?.[0];
      file.value = "";
      if (!f) return;
      const d = parseDesign(await f.text());
      if (!d) return alert(t("ed_badFile"));
      const known = d.parts.filter((p) => PartLibrary.has(p.part));
      this.select(null);
      this.change((cur) => {
        cur.name = d.name;
        cur.parts = known;
      });
    });
    tb.querySelectorAll<HTMLElement>("[data-gizmo]").forEach((b) =>
      b.addEventListener("click", () => this.setGizmoMode(b.dataset.gizmo as "translate" | "rotate")),
    );
    this.el.querySelectorAll("button").forEach((b) => b.addEventListener("mouseup", () => b.blur()));
    this.setGizmoMode(this.gizmo.mode === "rotate" ? "rotate" : "translate");
    this.markTile();
    this.updateInspector();
    if (this.active) this.fillThumbnails();
  }

  private applySearch() {
    const q = this.search.trim().toLowerCase();
    this.palette.querySelector<HTMLElement>(".ed-recent")?.classList.toggle("searching", !!q);
    this.palette.querySelectorAll<HTMLElement>("section:not(.ed-recent)").forEach((sec) => {
      let any = false;
      sec.querySelectorAll<HTMLElement>("[data-part]").forEach((tile) => {
        const p = PartLibrary.part(tile.dataset.part!);
        const hit = !q || [p.ru, p.kk, p.id, p.ldrawName].some((s) => s.toLowerCase().includes(q));
        tile.hidden = !hit;
        any ||= hit;
      });
      sec.hidden = !any;
    });
  }

  private markTile() {
    this.palette?.querySelectorAll<HTMLElement>("[data-part]").forEach((b) => b.classList.toggle("on", b.dataset.part === this.placing?.part));
  }

  private fillThumbnails() {
    const thumbs = this.thumbs;
    if (!thumbs || !PartLibrary.catalog) return;
    void thumbs.renderAll(PartLibrary.catalog.parts.map((p) => p.id), (id, url) => {
      this.el.querySelectorAll<HTMLElement>(`[data-part="${id}"] .ed-thumb`).forEach((el) => {
        if (!el.firstChild) el.innerHTML = `<img src="${url}" alt="">`;
      });
    });
  }

  private colourSwatches(current: number) {
    const cat = PartLibrary.catalog;
    return `<div class="ed-swatches">${cat.palette
      .map(
        (c) =>
          `<button class="ed-sw${c === current ? " on" : ""}" data-colour="${c}" style="--sw:${PartLibrary.colourHex(c)}" title="${escapeAttr(PartLibrary.colourName(c))}"></button>`,
      )
      .join("")}</div>`;
  }

  private updateInspector() {
    if (!this.inspector || !PartLibrary.catalog) return;
    const rep = this.report;
    const sel = this.selected !== null ? this.findPart(this.selected) : undefined;
    const pl = this.placing;
    let top: string;
    if (pl) {
      const info = PartLibrary.part(pl.part);
      top = `
        <div class="ed-title">${t("ed_placing")}</div>
        <div class="ed-pname">${this.name(info)}<small>${info.id}</small></div>
        <div class="ed-snap ${pl.blocked.length ? "off" : pl.snap ? "on" : "off"}">${pl.blocked.length ? tf("ed_blocked", { name: this.partName(pl.blocked[0]) }) : pl.snap ? t("ed_snapped") : t("ed_free")}</div>
        <div class="ed-label">${t("ed_color")}</div>
        ${this.colourSwatches(pl.color)}
        <div class="ed-label">${t("ed_rotate")}</div>
        ${this.rotateButtons()}
        ${pl.moveUid === null ? `<div class="ed-label">${t("ed_multi")}</div>` : ""}
        <div class="ed-row"><button class="ed-btn" data-do="cancel">${icon("close")}${t(pl.moveUid === null ? "ed_done" : "eh_cancel")} <kbd>Esc</kbd></button></div>`;
    } else if (sel) {
      const info = PartLibrary.part(sel.part);
      const mm = (v: number) => (v * LDU * 1000).toFixed(1).replace(/\.0$/, "");
      const links = this.conn?.links.get(sel.uid)?.size ?? 0;
      const held = this.conn?.attached.has(sel.uid) ?? true;
      top = `
        <div class="ed-title">${t("ed_selected")}</div>
        <div class="ed-pname">${this.name(info)}<small>${info.id}</small></div>
        <div class="ed-snap ${held && links ? "on" : "off"}">${links ? tf("ed_links", { n: links }) : t("ed_noLinks")}</div>
        ${
          isDevice(sel.part)
            ? `<div class="ed-label">${t("ed_port")}</div>
        <div class="ed-portpick">
          ${PORTS.map((port) => {
            const busy = this.design.parts.find((x) => x.uid !== sel.uid && x.port === port);
            return `<button class="ed-port${sel.port === port ? " on" : ""}${busy ? " busy" : ""}" data-port="${port}" title="${busy ? escapeAttr(this.name(PartLibrary.part(busy.part))) : ""}">${port}</button>`;
          }).join("")}
          <button class="ed-port none${!sel.port ? " on" : ""}" data-port="" title="${t("ed_unplug")}">✕</button>
        </div>
        <div class="ed-porthint">${sel.port ? tf("ed_portOn", { port: sel.port }) : t("ed_portOff")}</div>`
            : ""
        }
        <div class="ed-label">${t("ed_color")}</div>
        ${this.colourSwatches(sel.color)}
        <div class="ed-label">${t("ed_position")}</div>
        <div class="ed-xyz">
          ${(["x", "y", "z"] as const)
            .map((a, i) => `<label><span>${a.toUpperCase()}</span><input type="number" step="4" data-axis="${i}" value="${mm(sel.pos[i])}"></label>`)
            .join("")}
        </div>
        <div class="ed-label">${t("ed_rotate")}</div>
        ${this.rotateButtons()}
        <div class="ed-row">
          <button class="ed-btn" data-do="copy">${icon("copy")}${t("ed_duplicate")}</button>
          <button class="ed-btn danger" data-do="delete">${icon("trash")}${t("ed_delete")}</button>
        </div>`;
    } else {
      top = `<div class="ed-title">${t("ed_selected")}</div><p class="ed-empty">${t("ed_noSel")}</p>`;
    }

    const s = rep.stats;
    const mm = (v?: number) => (v === undefined ? "–" : (v * 1000).toFixed(0));
    const issue = (i: DesignIssue, cls: string) =>
      `<li class="${cls}" ${i.uids?.length ? `data-uid="${i.uids[0]}"` : ""}>${tf(i.key, i.args)}</li>`;
    const ok = !!rep.config;
    this.inspector.innerHTML = `
      <section class="ed-sel">${top}</section>
      <section class="ed-robot">
        <div class="ed-title">${t("ed_robot")}</div>
        <div class="ed-stats">
          <div><span>${t("ed_mass")}</span><b>${(s.mass * 1000).toFixed(0)} г</b></div>
          <div><span>${t("ed_partsCount")}</span><b>${s.parts}</b></div>
          <div><span>${t("ed_wheel")}</span><b>${mm(s.wheelDiameter)} мм</b></div>
          <div><span>${t("ed_track")}</span><b>${mm(s.axleTrack)} мм</b></div>
          <div class="wide"><span>${t("ed_size")}</span><b>${mm(s.size[0])} × ${mm(s.size[2])} × ${mm(s.size[1])}</b></div>
        </div>
        <div class="ed-label">${t("ed_hub")}</div>
        ${this.hubPortsHtml()}
        <ul class="ed-issues">
          ${rep.errors.map((i) => issue(i, "err")).join("")}
          ${rep.warnings.map((i) => issue(i, "warn")).join("")}
          ${!rep.errors.length && !rep.warnings.length ? `<li class="good">${t("ed_ready")}</li>` : ""}
        </ul>
        <button class="ed-test" data-do="test" ${ok ? "" : "disabled"}>${icon("play")}${t("ed_test")}</button>
      </section>`;

    const ins = this.inspector;
    ins.querySelectorAll<HTMLElement>("[data-colour]").forEach((b) => b.addEventListener("click", () => this.setColour(Number(b.dataset.colour))));
    ins.querySelectorAll<HTMLElement>("[data-rot]").forEach((b) =>
      b.addEventListener("click", () => {
        const [axis, sign] = b.dataset.rot!.split(":");
        this.rotateSelected(axis as "x" | "y" | "z", Number(sign));
      }),
    );
    ins.querySelectorAll<HTMLInputElement>("[data-axis]").forEach((inp) =>
      inp.addEventListener("change", () => {
        const uid = this.selected;
        const v = Number(inp.value);
        if (uid === null || !Number.isFinite(v)) return;
        const axis = Number(inp.dataset.axis);
        const p = this.findPart(uid);
        if (!p) return;
        const pos = [...p.pos] as PlacedPart["pos"];
        pos[axis] = Math.round((v / (LDU * 1000)) * 2) / 2;
        this.movePart(uid, pos, [...p.rot]);
        this.updatePositionInputs();
      }),
    );
    ins.querySelector('[data-do="cancel"]')?.addEventListener("click", () => {
      this.stopPlacing();
      this.updateInspector();
    });
    ins.querySelectorAll<HTMLElement>("[data-port]").forEach((b) =>
      b.addEventListener("click", () => {
        if (this.selected !== null) this.setPort(this.selected, (b.dataset.port || null) as Port | null);
      }),
    );
    ins.querySelector('[data-do="copy"]')?.addEventListener("click", () => this.duplicateSelected());
    ins.querySelector('[data-do="delete"]')?.addEventListener("click", () => this.deleteSelected());
    ins.querySelector('[data-do="test"]')?.addEventListener("click", () => {
      if (this.report.config) this.host.onTest(this.report.config);
    });
    ins.querySelectorAll<HTMLElement>("[data-uid]").forEach((li) =>
      li.addEventListener("click", () => {
        this.stopPlacing();
        this.select(Number(li.dataset.uid));
      }),
    );
    ins.querySelectorAll("button").forEach((b) => b.addEventListener("mouseup", () => b.blur()));
    this.updateIssueBoxes();
  }

  private updatePositionInputs() {
    const sel = this.selected !== null ? this.findPart(this.selected) : undefined;
    if (!sel) return;
    this.inspector.querySelectorAll<HTMLInputElement>("[data-axis]").forEach((inp) => {
      if (document.activeElement !== inp) inp.value = (sel.pos[Number(inp.dataset.axis)] * LDU * 1000).toFixed(1).replace(/\.0$/, "");
    });
  }

  private rotateButtons() {
    const b = (axis: string, sign: number, label: string, key: string) =>
      `<button class="ed-btn" data-rot="${axis}:${sign}" title="${key}">${icon("rotate")}${label}</button>`;
    return `<div class="ed-row three">${b("y", 1, "↻ Y", "R")}${b("x", 1, "↻ X", "T")}${b("z", 1, "↻ Z", "F")}</div>`;
  }

  private tile(id: string) {
    const p = PartLibrary.part(id);
    const img = this.thumbs?.cached(id);
    return `<button class="ed-tile" data-part="${id}" title="${escapeAttr(this.name(p))} · ${id}">
      <span class="ed-thumb">${img ? `<img src="${img}" alt="">` : ""}</span>
      <span class="ed-tname">${this.name(p)}</span>
    </button>`;
  }

  private recentTiles() {
    return this.recent.filter((id) => PartLibrary.has(id)).map((id) => this.tile(id)).join("");
  }

  /** Remember a part as recently used and redraw the "recent" row. */
  private useRecent(id: string) {
    this.recent = [id, ...this.recent.filter((x) => x !== id)].slice(0, 6);
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify(this.recent));
    } catch {
      /* storage blocked: keep it for this session */
    }
    const sec = this.palette?.querySelector<HTMLElement>(".ed-recent");
    if (!sec) return;
    sec.hidden = false;
    sec.querySelector(".ed-grid")!.innerHTML = this.recentTiles();
    this.markTile();
  }

  private toggleHelp(open = !this.helpOpen) {
    this.helpOpen = open;
    this.el.querySelector(".ed-help")?.classList.toggle("hidden", !open);
    this.el.querySelector('[data-act="help"]')?.classList.toggle("on", open);
  }

  private helpHtml() {
    const row = (keys: string[], text: string) =>
      `<div class="hk"><span>${keys.map((k) => `<kbd>${k}</kbd>`).join("")}</span><span>${text}</span></div>`;
    return `
      <div class="ed-help-head"><b>${t("ed_help")}</b><button class="tb icon" data-close>${icon("close")}</button></div>
      <div class="ed-help-cols">
        <div>
          <h5>${t("hh_camera")}</h5>
          ${row([t("k_rmb")], t("m_orbit"))}
          ${row([t("k_mmb")], t("m_pan"))}
          ${row([t("k_wheel")], t("m_zoom"))}
          ${row([t("k_dbl")], t("hh_dbl"))}
          ${row(["Home"], t("hh_home"))}
          ${row(["1", "2", "3", "4"], t("hh_views"))}
          <h5>${t("hh_place")}</h5>
          ${row([t("k_lmb")], t("hh_click"))}
          ${row(["Shift", t("k_lmb")], t("hh_shiftClick"))}
          ${row(["Esc"], t("hh_stopPlace"))}
          ${row(["Tab"], t("eh_cycle"))}
          ${row([t("k_rmb"), "Esc"], t("eh_cancel"))}
        </div>
        <div>
          <h5>${t("hh_part")}</h5>
          ${row([t("k_lmb")], t("hh_select"))}
          ${row([t("k_drag")], t("hh_drag"))}
          ${row(["G"], t("eh_grab"))}
          ${row(["R", "T", "F"], t("hh_rotate"))}
          ${row(["←", "→", "↑", "↓"], t("eh_nudge"))}
          ${row(["PgUp", "PgDn"], t("eh_updown"))}
          ${row(["Shift"], t("hh_fine"))}
          ${row(["W", "E"], t("hh_gizmo"))}
          ${row(["."], t("hh_focus"))}
          ${row(["Ctrl", "C", "V"], t("hh_copy"))}
          ${row(["Ctrl", "D"], t("eh_copy"))}
          ${row(["Del"], t("eh_delete"))}
          ${row(["Ctrl", "Z", "Y"], t("hh_undo"))}
        </div>
      </div>`;
  }

  private download() {
    const d = cloneDesign(this.design);
    const blob = new Blob([JSON.stringify({ ...d, parts: d.parts.map(({ uid: _uid, ...rest }) => rest) }, null, 1)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${d.name || "robot"}.robot.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  /** Arrow and label on the floor in front of the robot: which way is forward. */
  private forwardMarker() {
    const g = new THREE.Group();
    const shape = new THREE.Shape([
      new THREE.Vector2(0, 0.012),
      new THREE.Vector2(0.03, 0.012),
      new THREE.Vector2(0.03, 0.024),
      new THREE.Vector2(0.056, 0),
      new THREE.Vector2(0.03, -0.024),
      new THREE.Vector2(0.03, -0.012),
      new THREE.Vector2(0, -0.012),
    ]);
    const arrow = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({ color: 0xf5b301, transparent: true, opacity: 0.55 }));
    arrow.rotation.x = -Math.PI / 2;
    arrow.position.set(0.17, 0.0005, 0);
    g.add(arrow);
    const c = document.createElement("canvas");
    c.width = 256;
    c.height = 64;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#f5b301";
    ctx.font = "600 40px Segoe UI, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(t("ed_forward"), 128, 34);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const label = new THREE.Mesh(new THREE.PlaneGeometry(0.08, 0.02), new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.8 }));
    label.rotation.set(-Math.PI / 2, 0, -Math.PI / 2);
    label.position.set(0.245, 0.0005, 0);
    g.add(label);
    onLangChange(() => {
      ctx.clearRect(0, 0, 256, 64);
      ctx.fillText(t("ed_forward"), 128, 34);
      tex.needsUpdate = true;
    });
    return g;
  }
}

function axisQuat(axis: "x" | "y" | "z", deg: number) {
  const v = new THREE.Vector3(axis === "x" ? 1 : 0, axis === "y" ? 1 : 0, axis === "z" ? 1 : 0);
  return new THREE.Quaternion().setFromAxisAngle(v, THREE.MathUtils.degToRad(deg));
}

const RECENT_KEY = "editor.recentParts";

function loadRecent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string").slice(0, 6) : [];
  } catch {
    return [];
  }
}

function isInside(o: THREE.Object3D, root: THREE.Object3D) {
  for (let x: THREE.Object3D | null = o; x; x = x.parent) if (x === root) return true;
  return false;
}

function escapeAttr(s: string) {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}
