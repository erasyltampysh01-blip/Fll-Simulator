import type RAPIER from "@dimforge/rapier3d-compat";
import * as THREE from "three";
import { LDU } from "../parts/PartLibrary";
import type { PhysicsWorld } from "../physics/PhysicsWorld";
import { withMaterial, type MaterialName } from "../physics/materials";
import { resolvePinFriction, type DetentProfile } from "../physics/Mechanisms";
import type { PinFrictionPreset } from "../physics/partPhysics";

/** How one moving piece of a model behaves (all optional). */
export interface PieceDef {
  /**
   * Hinge range, degrees from the start pose (the sign follows the hinge axis
   * the bake found: tools/bake_models.py prints it).
   */
  limits?: [number, number];
  /** Hinge friction, 1/s: 0 = free, ~1 = a LEGO pin (default), ~10 = stiff. */
  friction?: number;
  /** Pulled back to its start angle (rubber band): stiffness, damping (acceleration based). */
  spring?: [number, number];
  /** Not on a hinge but bolted down (with Dual Lock) like the base. */
  fixed?: boolean;
  /** Stands somewhere else on the mat than in the model file (a model file holding two models). */
  place?: { x: number; z: number; rot?: number };
  /** Heavier or lighter than LEGO plastic of its outline, kg/m³. */
  density?: number;
  /** Physical material override for this piece. */
  material?: MaterialName;
  /** Explicit LEGO pin Coulomb–Stribeck friction preset. */
  pinPreset?: PinFrictionPreset;
  /** Optional cam detent / ratchet / over-center toggle profile. */
  detent?: DetentProfile;
  /** Prismatic rail guide length (m) for drawer-binding self-locking. */
  guideLengthM?: number;
}

/** A mission model baked from its Studio file (tools/bake_models.py), placed on the mat. */
export interface DecorDef {
  /** File in public/models without .bin. */
  file: string;
  /** Name the scoring uses; default: the file name. */
  id?: string;
  /** Centre on the mat, m (x east, z south). */
  x: number;
  z: number;
  /** Turn around the vertical, degrees (counter-clockwise seen from above). */
  rot?: number;
  /** The base is not bolted down: it slides when pushed. */
  loose?: boolean;
  /** Dual Lock breakaway force threshold (N) when fixed to the mat (default 28 N). */
  dualLockForceN?: number;
  /** Settings for the model's moving pieces, by the names in tools/models_rig.json. */
  pieces?: Record<string, PieceDef>;
}

interface GroupHeader {
  rgb: string;
  alpha: number;
  metal?: boolean;
  vertices: number;
  indices: number;
}

interface JointHeader {
  a: string;
  b: string;
  kind: "revolute" | "prismatic" | "rigid";
  /** LDraw axes, LDU. */
  anchor?: number[];
  axis?: number[];
}

interface Header {
  box: [number[], number[]];
  origin: number[];
  q: number;
  pieces: { name: string; groups: GroupHeader[]; hulls: number[] }[];
  joints: JointHeader[];
}

/** One rigid piece of a model: its picture and convex hulls, in the model frame (m). */
export interface DecorPiece {
  name: string;
  group: THREE.Group;
  hulls: { points: Float32Array; color: number }[];
}

/** A joint between two pieces, in the model frame (m). */
export interface DecorJoint {
  a: string;
  b: string;
  kind: "revolute" | "prismatic";
  anchor: THREE.Vector3;
  axis: THREE.Vector3;
}

/** A loaded model: its pieces ("base" first) and the hinges between them. */
export interface DecorModel {
  pieces: DecorPiece[];
  joints: DecorJoint[];
}

/**
 * Effective density of LEGO models, kg/m³. Parts are hollow: a 2×4 brick
 * weighs 2.3 g for 5.7 cm³ of outline, so ~400.
 */
const LEGO_DENSITY = 400;

const LOOK = typeof location !== "undefined" && new URLSearchParams(location.search).has("pieces");

const materials = new Map<string, THREE.Material>();
function material(rgb: string, alpha: number, metal?: boolean) {
  const key = `${rgb}/${alpha}/${metal ? 1 : 0}`;
  let m = materials.get(key);
  if (!m) {
    m = new THREE.MeshStandardMaterial({
      color: new THREE.Color(`#${rgb}`),
      roughness: metal ? 0.35 : 0.55,
      metalness: metal ? 0.6 : 0,
      // Studio parts don't always wind their faces the same way.
      side: THREE.DoubleSide,
      flatShading: true,
      transparent: alpha < 255,
      opacity: alpha / 255,
    });
    materials.set(key, m);
  }
  return m;
}

/** One model: standing on the floor, centred on its footprint, robot axes. */
export async function loadDecor(file: string): Promise<DecorModel> {
  const buf = await (await fetch(`/models/${file}.bin`)).arrayBuffer();
  const hlen = new DataView(buf).getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, hlen))) as Header;
  let off = 4 + hlen;
  const [lo, hi] = header.box;
  const cx = (lo[0] + hi[0]) / 2;
  const cz = (lo[2] + hi[2]) / 2;
  // LDraw: -Y is up, LDU. Ours: +Y up, metres, floor at the model's lowest point.
  const point = (x: number, y: number, z: number) => new THREE.Vector3((x - cx) * LDU, (hi[1] - y) * LDU, -(z - cz) * LDU);
  const toField = (raw: Int16Array, out: Float32Array) => {
    for (let i = 0; i < raw.length; i += 3) {
      out[i] = (header.origin[0] + raw[i] * header.q - cx) * LDU;
      out[i + 1] = (hi[1] - (header.origin[1] + raw[i + 1] * header.q)) * LDU;
      out[i + 2] = -(header.origin[2] + raw[i + 2] * header.q - cz) * LDU;
    }
    return out;
  };

  const pieces: DecorPiece[] = [];
  for (const ph of header.pieces) {
    const group = new THREE.Group();
    group.name = `${file}/${ph.name}`;
    for (const g of ph.groups) {
      const raw = new Int16Array(buf, off, g.vertices * 3);
      off += Math.ceil((g.vertices * 6) / 4) * 4;
      const index = new Uint32Array(buf, off, g.indices);
      off += g.indices * 4;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(toField(raw, new Float32Array(raw.length)), 3));
      // Mirroring z flips the winding; the material is double sided anyway.
      geo.setIndex(new THREE.BufferAttribute(index, 1));
      geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, material(g.rgb, g.alpha, g.metal));
      mesh.castShadow = g.alpha === 255;
      mesh.receiveShadow = true;
      group.add(mesh);
    }
    const hulls: DecorPiece["hulls"] = [];
    const total = ph.hulls.reduce((a, n) => a + n, 0) * 3;
    const all = new Int16Array(buf, off, total);
    off += Math.ceil((total * 2) / 4) * 4;
    let at = 0;
    for (const n of ph.hulls) {
      const raw = all.subarray(at, at + n * 3);
      at += n * 3;
      hulls.push({ points: toField(raw, new Float32Array(raw.length)), color: 0x9ba19d });
    }
    colourHulls(group, hulls);
    pieces.push({ name: ph.name, group, hulls });
  }
  const joints: DecorJoint[] = [];
  for (const j of header.joints) {
    if ((j.kind !== "revolute" && j.kind !== "prismatic") || !j.anchor || !j.axis) {
      console.warn(`${file}: pieces ${j.a} and ${j.b} are stuck together (see tools/models_rig.json)`);
      continue;
    }
    const [x, y, z] = j.anchor;
    joints.push({
      a: j.a,
      b: j.b,
      kind: j.kind,
      anchor: point(x, y, z),
      axis: new THREE.Vector3(j.axis[0], -j.axis[1], -j.axis[2]).normalize(),
    });
  }
  return { pieces, joints };
}

/** Each hull takes the colour of the mesh vertex nearest its centre (for the colour sensor). */
function colourHulls(group: THREE.Group, hulls: DecorPiece["hulls"]) {
  const centres = hulls.map((h) => {
    const c = [0, 0, 0];
    for (let i = 0; i < h.points.length; i++) c[i % 3] += h.points[i];
    return c.map((v) => (v * 3) / h.points.length);
  });
  const best = hulls.map(() => Infinity);
  for (const m of group.children as THREE.Mesh[]) {
    const pos = m.geometry.getAttribute("position").array as Float32Array;
    const rgb = (m.material as THREE.MeshStandardMaterial).color.getHex();
    // Every 7th vertex is plenty to tell a part's colour.
    for (let i = 0; i < pos.length; i += 21) {
      for (let k = 0; k < centres.length; k++) {
        const c = centres[k];
        const d = (pos[i] - c[0]) ** 2 + (pos[i + 1] - c[1]) ** 2 + (pos[i + 2] - c[2]) ** 2;
        if (d < best[k]) {
          best[k] = d;
          hulls[k].color = rgb;
        }
      }
    }
  }
}

/** A piece standing on the field: its body and where it started. */
export interface PlacedPiece {
  model: string;
  name: string;
  body: RAPIER.RigidBody;
  colliders: RAPIER.Collider[];
  group: THREE.Group;
  start: { x: number; y: number; z: number };
  rot: { x: number; y: number; z: number; w: number };
  /** The hinge it turns on (to the piece it hangs on), model frame axis. */
  hinge?: { other: PlacedPiece; axis: THREE.Vector3; joint: RAPIER.ImpulseJoint };
}

/**
 * The season's models on the field. Each model's base is bolted to the mat
 * (Dual Lock) unless it is loose; its moving pieces are their own bodies on
 * hinges (or free, like loose seeds). All are made of convex pieces (one per
 * straight part, a few for an L-beam, arch or frame), so the robot pushes them,
 * tips them over, and its sensors see them. reset() puts them all back.
 */
export class SeasonDecor {
  private placed: PlacedPiece[] = [];
  private byKey = new Map<string, PlacedPiece>();
  private loadGen = 0;
  private fastShadows = false;
  /** Runs when every model has loaded. */
  readonly ready: Promise<void>;
  private resolveReady!: () => void;

  constructor(private readonly scene: THREE.Scene, private readonly physics?: PhysicsWorld) {
    this.ready = new Promise((r) => (this.resolveReady = r));
  }

  async load(decor: DecorDef[]) {
    const gen = ++this.loadGen;
    await Promise.all(
      decor.map(async (d) => {
        try {
          const loaded = await loadDecor(d.file);
          if (gen !== this.loadGen) return;
          this.place(d, loaded);
        } catch (e) {
          console.warn("model", d.file, e);
        }
      }),
    );
    if (gen !== this.loadGen) return;
    if (this.fastShadows) this.setFastShadows(true);
    if (LOOK) this.tint(true);
    this.resolveReady();
  }

  /** Remove every loaded model from the scene and physics world (when switching seasons). */
  clear() {
    this.loadGen++;
    for (const p of this.placed) {
      if (this.physics) {
        this.physics.unregisterBody(p.body);
        this.physics.untrack(p.body);
        this.physics.world.removeRigidBody(p.body);
      }
      p.group.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) m.geometry.dispose();
      });
      p.group.removeFromParent();
    }
    this.placed = [];
    this.byKey.clear();
  }

  /** In fast graphics mode, disable expensive shadow-casting on high-poly static mission models. */
  setFastShadows(fast: boolean) {
    this.fastShadows = fast;
    for (const p of this.placed) {
      p.group.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        const mat = m.material as THREE.MeshStandardMaterial;
        m.castShadow = !fast && !mat.transparent;
      });
    }
  }

  private place(d: DecorDef, model: DecorModel) {
    const id = d.id ?? d.file;
    const physics = this.physics;
    const pose = (x: number, z: number, rotDeg: number) => {
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), (rotDeg * Math.PI) / 180);
      return { pos: new THREE.Vector3(x, 0, z), q };
    };
    const main = pose(d.x, d.z, d.rot ?? 0);
    const built = new Map<string, PlacedPiece>();
    for (const piece of model.pieces) {
      const pd = d.pieces?.[piece.name] ?? {};
      const at = pd.place ? pose(pd.place.x, pd.place.z, pd.place.rot ?? 0) : main;
      const g = piece.group;
      g.position.copy(at.pos);
      g.quaternion.copy(at.q);
      this.scene.add(g);
      if (!physics || !piece.hulls.length) continue;
      const R = physics.R;
      const hinged = model.joints.some((j) => j.a === piece.name || j.b === piece.name);
      // ?pieces: everything frozen in place and tinted, to look at a model's pieces.
      const fixed = LOOK ? true : piece.name === "base" ? !d.loose : !!pd.fixed;
      // A hair above the mat, so loose parts don't start pressed into it.
      const start = { x: at.pos.x, y: fixed || hinged ? 0 : 0.0005, z: at.pos.z };
      const rot = { x: at.q.x, y: at.q.y, z: at.q.z, w: at.q.w };
      const desc = fixed
        ? R.RigidBodyDesc.fixed()
        : R.RigidBodyDesc.dynamic()
            .setCcdEnabled(true)
            // Hundreds of pieces pressed by a pushing robot: a few extra solver
            // passes keep the contacts firm instead of springy.
            .setAdditionalSolverIterations(4)
            .setLinearDamping(0.05)
            .setAngularDamping(0.1);
      const body = physics.world.createRigidBody(desc.setTranslation(start.x, start.y, start.z).setRotation(rot));
      const colliders: RAPIER.Collider[] = [];
      const pieceMat: MaterialName = pd.material ?? "lego_abs_matte";
      for (const h of piece.hulls) {
        const cd = R.ColliderDesc.convexHull(h.points);
        if (!cd) continue; // flat part: no volume
        cd.setDensity(pd.density ?? LEGO_DENSITY).setContactSkin(0.0003);
        const col = physics.world.createCollider(withMaterial(cd, pieceMat), body);
        physics.registerCollider(col, pieceMat, true);
        physics.colliderColor.set(col.handle, h.color);
        colliders.push(col);
      }
      if (fixed && !LOOK) {
        // Register 3M Dual Lock breakaway bond on fixed mission bases
        const padForce = d.dualLockForceN ?? Math.min(48, Math.max(22, 18 + colliders.length * 0.08));
        physics.dualLock.register(`${id}/${piece.name}`, body, colliders, start, rot, padForce);
      } else if (!fixed) {
        physics.registerDynamicSurface(body, {
          material: pieceMat,
          rollingRadius: 0,
          aeroArea: 0.004,
        });
      }
      physics.track(body, g);
      const p: PlacedPiece = { model: id, name: piece.name, body, colliders, group: g, start, rot };
      built.set(piece.name, p);
      this.placed.push(p);
      this.byKey.set(`${id}/${piece.name}`, p);
    }
    if (!physics) return;
    const R = physics.R;
    for (const j of model.joints) {
      const a = built.get(j.a);
      const b = built.get(j.b);
      if (!a || !b) continue;
      // The moving one is b unless a is the one hanging on b (closer to the base).
      const [base, moving] = j.b === "base" || (b.body.isFixed() && !a.body.isFixed()) ? [b, a] : [a, b];
      const pd = d.pieces?.[moving.name] ?? {};
      const v = (p: THREE.Vector3) => ({ x: p.x, y: p.y, z: p.z });
      const data =
        j.kind === "prismatic"
          ? R.JointData.prismatic(v(j.anchor), v(j.anchor), v(j.axis))
          : R.JointData.revolute(v(j.anchor), v(j.anchor), v(j.axis));
      const joint = physics.world.createImpulseJoint(data, base.body, moving.body, true) as RAPIER.RevoluteImpulseJoint;
      joint.setContactsEnabled(false);
      if (pd.limits) {
        const scale = j.kind === "prismatic" ? 1 : Math.PI / 180;
        joint.setLimits(pd.limits[0] * scale, pd.limits[1] * scale);
      }
      joint.configureMotorModel(R.MotorModel.AccelerationBased);
      if (pd.spring) {
        joint.configureMotorPosition(0, pd.spring[0], pd.spring[1]);
      } else if (j.kind === "revolute") {
        physics.mechanisms.addCoulombHinge({
          bodyA: base.body,
          bodyB: moving.body,
          joint,
          axisLocalA: j.axis,
          spec: resolvePinFriction(pd.pinPreset, pd.friction ?? 1),
          detent: pd.detent,
        });
      } else if (j.kind === "prismatic") {
        physics.mechanisms.addBindingSlider({
          bodyA: base.body,
          bodyB: moving.body,
          axisLocalA: j.axis,
          anchorLocalA: j.anchor,
          guideLengthM: pd.guideLengthM ?? 0.04,
          railMu: 0.30,
          preloadNormalN: 0.15,
        });
      }
      moving.hinge = { other: base, axis: j.axis.clone(), joint };
    }
  }

  /** Every model back where it started, at rest (re-fastening any detached Dual Lock pads). */
  reset() {
    this.physics?.dualLock.resetAll();
    this.physics?.mechanisms.resetState();
    for (const p of this.placed) {
      p.body.setTranslation(p.start, true);
      p.body.setRotation(p.rot, true);
      if (!p.body.isFixed()) {
        p.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        p.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      }
    }
  }

  /** A model's piece by name ("base" for the bolted part), or null if not yet loaded. */
  findPiece(model: string, name = "base"): PlacedPiece | null {
    return this.byKey.get(`${model}/${name}`) ?? null;
  }

  /** A model's piece by name ("base" for the bolted part). */
  piece(model: string, name = "base"): PlacedPiece {
    const p = this.byKey.get(`${model}/${name}`);
    if (!p) throw new Error(`no piece ${model}/${name}`);
    return p;
  }

  /**
   * How far a piece has turned on its hinge since the start, degrees (sign by
   * the hinge axis). 0 for a piece without a hinge.
   */
  angle(model: string, name: string): number {
    const p = this.piece(model, name);
    if (!p.hinge) return 0;
    const q = (b: RAPIER.RigidBody) => {
      const r = b.rotation();
      return new THREE.Quaternion(r.x, r.y, r.z, r.w);
    };
    const q0 = (r: PlacedPiece["rot"]) => new THREE.Quaternion(r.x, r.y, r.z, r.w);
    // Each body's turn since the start, relative to the piece it hangs on, in the model frame.
    const relNow = q(p.hinge.other.body).invert().multiply(q(p.body));
    const relStart = q0(p.hinge.other.rot).invert().multiply(q0(p.rot));
    const rel = relStart.clone().invert().multiply(relNow);
    const s = rel.x * p.hinge.axis.x + rel.y * p.hinge.axis.y + rel.z * p.hinge.axis.z;
    let deg = (2 * Math.atan2(s, rel.w) * 180) / Math.PI;
    if (deg > 180) deg -= 360;
    if (deg < -180) deg += 360;
    return deg;
  }

  /** Every piece on the field. */
  get pieces(): readonly PlacedPiece[] {
    return this.placed;
  }

  /** Bodies, for tests (mass, did it move?). */
  get bodies() {
    return this.placed.map((p) => p.body);
  }

  /** Debug: tint every piece but the bases a colour of its own (or back to normal). */
  tint(on: boolean) {
    const palette = [0xff3b30, 0x34c759, 0x007aff, 0xffcc00, 0xaf52de, 0xff9500, 0x5ac8fa, 0xff2d55];
    let k = 0;
    for (const p of this.placed) {
      const colour = p.name === "base" ? null : palette[k++ % palette.length];
      p.group.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        if (on && colour !== null) {
          m.userData.mat ??= m.material;
          m.material = new THREE.MeshStandardMaterial({ color: colour, flatShading: true, side: THREE.DoubleSide });
        } else if (m.userData.mat) m.material = m.userData.mat;
      });
    }
  }
}
