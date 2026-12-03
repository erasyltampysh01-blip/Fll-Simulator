import type RAPIER from "@dimforge/rapier3d-compat";
import * as THREE from "three";
import { LDU } from "../parts/PartLibrary";
import type { PhysicsWorld } from "../physics/PhysicsWorld";
import { withMaterial } from "../physics/materials";

/** A mission model baked from its Studio file (tools/bake_models.py), placed on the mat. */
export interface DecorDef {
  /** File in public/models without .bin. */
  file: string;
  /** Centre on the mat, m (x east, z south). */
  x: number;
  z: number;
  /** Turn around the vertical, degrees (counter-clockwise seen from above). */
  rot?: number;
}

interface Header {
  box: [number[], number[]];
  origin: number[];
  q: number;
  groups: { rgb: string; alpha: number; metal?: boolean; vertices: number; indices: number }[];
  /** Vertex count of each part's convex hull points. */
  hulls?: number[];
}

/** A loaded model: its picture and the hull points of each convex piece of its parts (model frame, m). */
export interface DecorModel {
  group: THREE.Group;
  hulls: { points: Float32Array; color: number }[];
}

/**
 * Effective density of LEGO models, kg/m³. Parts are hollow: a 2×4 brick
 * weighs 2.3 g for 5.7 cm³ of outline, so ~400.
 */
const LEGO_DENSITY = 400;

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
  const toField = (raw: Int16Array, out: Float32Array) => {
    for (let i = 0; i < raw.length; i += 3) {
      out[i] = (header.origin[0] + raw[i] * header.q - cx) * LDU;
      out[i + 1] = (hi[1] - (header.origin[1] + raw[i + 1] * header.q)) * LDU;
      out[i + 2] = -(header.origin[2] + raw[i + 2] * header.q - cz) * LDU;
    }
    return out;
  };

  const group = new THREE.Group();
  for (const g of header.groups) {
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
  group.name = file;

  const hulls: DecorModel["hulls"] = [];
  const counts = header.hulls ?? [];
  const all = new Int16Array(buf, off, counts.reduce((a, n) => a + n, 0) * 3);
  let at = 0;
  for (const n of counts) {
    const raw = all.subarray(at, at + n * 3);
    at += n * 3;
    hulls.push({ points: toField(raw, new Float32Array(raw.length)), color: 0x9ba19d });
  }
  colourHulls(group, hulls);
  return { group, hulls };
}

/** Each hull takes the colour of the mesh vertex nearest its centre (for the colour sensor). */
function colourHulls(group: THREE.Group, hulls: DecorModel["hulls"]) {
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

interface Placed {
  body: RAPIER.RigidBody;
  start: { x: number; y: number; z: number };
  rot: { x: number; y: number; z: number; w: number };
}

/**
 * The season's models on the field. With physics, each is a loose LEGO model:
 * a dynamic body made of convex pieces (one per straight part, a few for an
 * L-beam, arch or frame), so the robot pushes it,
 * tips it over, and its sensors see it. reset() puts them all back.
 */
export class SeasonDecor {
  private placed: Placed[] = [];

  constructor(private readonly scene: THREE.Scene, private readonly physics?: PhysicsWorld) {}

  async load(decor: DecorDef[]) {
    await Promise.all(
      decor.map(async (d) => {
        try {
          this.place(d, await loadDecor(d.file));
        } catch (e) {
          console.warn("model", d.file, e);
        }
      }),
    );
  }

  private place(d: DecorDef, model: DecorModel) {
    const yaw = ((d.rot ?? 0) * Math.PI) / 180;
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    const g = model.group;
    g.position.set(d.x, 0, d.z);
    g.quaternion.copy(q);
    this.scene.add(g);
    const physics = this.physics;
    if (!physics || !model.hulls.length) return;

    const R = physics.R;
    // A hair above the mat, so the parts don't start pressed into it.
    const start = { x: d.x, y: 0.0005, z: d.z };
    const rot = { x: q.x, y: q.y, z: q.z, w: q.w };
    const body = physics.world.createRigidBody(
      R.RigidBodyDesc.dynamic()
        .setTranslation(start.x, start.y, start.z)
        .setRotation(rot)
        .setCcdEnabled(true)
        // Hundreds of pieces pressed by a pushing robot: a few extra solver
        // passes keep the contacts firm instead of springy.
        .setAdditionalSolverIterations(4)
        .setLinearDamping(0.05)
        .setAngularDamping(0.1),
    );
    for (const h of model.hulls) {
      const desc = R.ColliderDesc.convexHull(h.points);
      if (!desc) continue; // flat part: no volume
      // A 0.3 mm contact skin: contacts begin just before touching, so a model
      // resting on the mat or against the robot doesn't jitter.
      desc.setDensity(LEGO_DENSITY).setContactSkin(0.0003);
      const col = physics.world.createCollider(withMaterial(desc, "plastic"), body);
      physics.colliderColor.set(col.handle, h.color);
    }
    physics.track(body, g);
    this.placed.push({ body, start, rot });
  }

  /** Every model back where it started, at rest. */
  reset() {
    for (const p of this.placed) {
      p.body.setTranslation(p.start, true);
      p.body.setRotation(p.rot, true);
      p.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      p.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    }
  }

  /** Bodies, for tests (mass, did it move?). */
  get bodies() {
    return this.placed.map((p) => p.body);
  }
}
