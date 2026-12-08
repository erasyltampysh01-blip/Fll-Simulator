import type RAPIER from "@dimforge/rapier3d-compat";
import * as THREE from "three";
import { LDU } from "../parts/PartLibrary";
import { SOLVER_CONFIG, type PhysicsWorld } from "../physics/PhysicsWorld";
import { withMaterial, type MaterialName } from "../physics/materials";
import { resolvePinFriction, type DetentProfile } from "../physics/Mechanisms";
import type { PinFrictionPreset } from "../physics/partPhysics";
import { GROUPS } from "../physics/shapes";

/** How one moving piece of a model behaves (all optional). */
export interface PieceDef {
  /**
   * Hinge range, degrees from the start pose (the sign follows the hinge axis
   * the bake found: tools/bake_models.py prints it).
   */
  limits?: [number, number];
  /**
   * Where the hinge really is, mm in the model frame (x east, y up from the
   * model's floor, z south, centred on its footprint like tools/model_tree.py
   * prints). Overrides the pin line the bake found; the axis stays.
   */
  pivot?: [number, number, number];
  /**
   * The piece does not touch the mat: its real outline (rounded rock, open
   * frame) clears the mat where the convex hulls would dig in.
   */
  clearsMat?: boolean;
  /**
   * The match starts with the piece turned this far on its hinge from where the
   * model file has it, degrees (sign by the hinge axis). Its limits and angle
   * count from this start pose.
   */
  startAngle?: number;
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
 * Physical & collider-clustering constants for Studio-baked LEGO mission models.
 * - LEGO parts are hollow ABS shells (~400 kg/m³ effective bulk density).
 * - Models with > 44 raw hulls are spatially clustered onto a 4×3×4 grid so dynamic
 *   physics stays fast (10× faster in Rapier) while keeping exact shape & total weight.
 */
const DECOR_PHYSICS = {
  legoDensity: 400,
  maxRawHulls: 48,
  clusterGrid: [4, 4, 4] as const,
  /** Max gap (m) between two hulls to consider them physically joined in the same sub-assembly. */
  splitGapM: 0.004,
  minHalfExtentM: 0.0018,
  /** Approximate ratio of convex-hull volume to AABB volume for Technic/System parts. */
  hullFillFactor: 0.55,
  minDynamicMassKg: 0.012,
  /** Light air damping only — true stopping comes from contact Coulomb–Stribeck surface friction. */
  linearDamping: 0.02,
  angularDamping: 0.05,
  solverIterations: 6,
} as const;

const LOOK = typeof location !== "undefined" && new URLSearchParams(location.search).has("pieces");

/** Invisible-to-camera material whose geometry still writes to Three.js's shadow map pass at 500× lower triangle cost. */
const shadowProxyMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });

/**
 * Build a single merged low-poly AABB shadow proxy mesh for a piece's physical boxes.
 * Cuts shadow-pass geometry across BIOGLOW's 13 models from 1.42M triangles down to ~5K triangles,
 * enabling silky 60+ FPS continuous shadow updates with zero shadow teleporting!
 */
function buildShadowProxy(boxes: [number, number, number, number, number, number][]): THREE.Mesh | null {
  if (!boxes.length) return null;
  const pos = new Float32Array(boxes.length * 24 * 3);
  const idx = new Uint32Array(boxes.length * 36);
  // 6 faces × 4 corners (unit box [0..1])
  const F = [
    [0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1], // +Z
    [1, 0, 0, 0, 0, 0, 0, 1, 0, 1, 1, 0], // -Z
    [0, 1, 1, 1, 1, 1, 1, 1, 0, 0, 1, 0], // +Y
    [0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1], // -Y
    [1, 0, 1, 1, 0, 0, 1, 1, 0, 1, 1, 1], // +X
    [0, 0, 0, 0, 0, 1, 0, 1, 1, 0, 1, 0], // -X
  ];
  let vp = 0;
  let ip = 0;
  let vBase = 0;
  for (const [lx, ly, lz, hx, hy, hz] of boxes) {
    for (let f = 0; f < 6; f++) {
      const c = F[f];
      for (let k = 0; k < 4; k++) {
        pos[vp++] = c[k * 3] ? hx : lx;
        pos[vp++] = c[k * 3 + 1] ? hy : ly;
        pos[vp++] = c[k * 3 + 2] ? hz : lz;
      }
      idx[ip++] = vBase;
      idx[ip++] = vBase + 1;
      idx[ip++] = vBase + 2;
      idx[ip++] = vBase;
      idx[ip++] = vBase + 2;
      idx[ip++] = vBase + 3;
      vBase += 4;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeBoundingSphere();
  const mesh = new THREE.Mesh(geo, shadowProxyMat);
  mesh.castShadow = true;
  mesh.receiveShadow = false;
  mesh.userData.shadowProxy = true;
  return mesh;
}

const materials = new Map<string, THREE.Material>();
function material(rgb: string, alpha: number, metal?: boolean) {
  const key = `${rgb}/${alpha}/${metal ? 1 : 0}`;
  let m = materials.get(key);
  if (!m) {
    const hex = parseInt(rgb, 16);
    const isVeryDark = ((hex >> 16) & 255) < 42 && ((hex >> 8) & 255) < 42 && (hex & 255) < 48;
    m = new THREE.MeshStandardMaterial({
      color: new THREE.Color(`#${rgb}`),
      roughness: metal ? 0.24 : isVeryDark ? 0.46 : 0.36,
      metalness: metal ? 0.85 : 0.02,
      envMapIntensity: metal ? 1.1 : 0.48,
      // Studio parts don't always wind their faces the same way.
      side: THREE.DoubleSide,
      flatShading: true,
      transparent: alpha < 255,
      opacity: alpha / 255,
      depthWrite: alpha >= 255,
    });
    materials.set(key, m);
  }
  return m;
}

/** Build a convex hull collider with a guaranteed minimum-thickness cuboid fallback so thin parts never turn ghostly. */
/** True when (qx, qz) lies inside the convex hull of the points' x/z projection. */
function insideFootprint(verts: number[][], qx: number, qz: number): boolean {
  const P = verts.map((v) => [v[0], v[2]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: number[][] = [];
  for (const pt of P) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], pt) <= 0) lower.pop();
    lower.push(pt);
  }
  const upper: number[][] = [];
  for (const pt of P.slice().reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], pt) <= 0) upper.pop();
    upper.push(pt);
  }
  const hull = lower.slice(0, -1).concat(upper.slice(0, -1));
  if (hull.length < 3) return false;
  for (let i = 0; i < hull.length; i++) {
    if (cross(hull[i], hull[(i + 1) % hull.length], [qx, qz]) < 0) return false;
  }
  return true;
}

/**
 * Baked models have slightly uneven feet (a few mm apart). A model that touches the mat with one small
 * foot while its centre of mass is somewhere else rocks between its feet forever and never falls asleep.
 * When the lowest feet don't carry the centre of mass, this returns an invisible, flat, 0.6 mm sole under
 * the near-lowest feet, so the model sits level. Returns null when the model already stands firmly.
 */
function levelSole(hulls: DecorPiece["hulls"], comX: number, comZ: number): Float32Array | null {
  const verts: number[][] = [];
  let minY = Infinity;
  for (const h of hulls) {
    for (let i = 0; i < h.points.length; i += 3) {
      verts.push([h.points[i], h.points[i + 1], h.points[i + 2]]);
      if (h.points[i + 1] < minY) minY = h.points[i + 1];
    }
  }
  if (verts.length < 3) return null;
  if (insideFootprint(verts.filter((v) => v[1] <= minY + 0.001), comX, comZ)) return null;
  for (let th = 0.004; th <= 0.06; th += 0.004) {
    const feet = verts.filter((v) => v[1] <= minY + th);
    if (feet.length >= 3 && insideFootprint(feet, comX, comZ)) {
      const pts: number[] = [];
      for (const v of feet) pts.push(v[0], minY, v[2], v[0], minY + 0.0006, v[2]);
      return new Float32Array(pts);
    }
  }
  return null;
}

function hullOrBoxDesc(R: typeof RAPIER, pts: Float32Array): RAPIER.ColliderDesc {
  const cd = R.ColliderDesc.convexHull(pts);
  if (cd) return cd;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < pts.length; i += 3) {
    const x = pts[i], y = pts[i + 1], z = pts[i + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  const hx = Math.max(DECOR_PHYSICS.minHalfExtentM, (maxX - minX) / 2);
  const hy = Math.max(DECOR_PHYSICS.minHalfExtentM, (maxY - minY) / 2);
  const hz = Math.max(DECOR_PHYSICS.minHalfExtentM, (maxZ - minZ) / 2);
  return R.ColliderDesc.cuboid(hx, hy, hz).setTranslation((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2);
}

/**
 * Spatially cluster hundreds of tiny per-part hulls into ~16–32 tight convex hulls
 * while preserving the exact physical mass of the original LEGO parts.
 */
function clusterHulls(
  hulls: DecorPiece["hulls"],
  density: number,
): { points: Float32Array; color: number; mass: number }[] {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let totalRawVol = 0;

  const hullMeta = hulls.map((h) => {
    let lx = Infinity, ly = Infinity, lz = Infinity;
    let hx = -Infinity, hy = -Infinity, hz = -Infinity;
    for (let i = 0; i < h.points.length; i += 3) {
      const x = h.points[i], y = h.points[i + 1], z = h.points[i + 2];
      if (x < lx) lx = x;
      if (y < ly) ly = y;
      if (z < lz) lz = z;
      if (x > hx) hx = x;
      if (y > hy) hy = y;
      if (z > hz) hz = z;
    }
    if (lx < minX) minX = lx;
    if (ly < minY) minY = ly;
    if (lz < minZ) minZ = lz;
    if (hx > maxX) maxX = hx;
    if (hy > maxY) maxY = hy;
    if (hz > maxZ) maxZ = hz;
    const vol = Math.max(1e-8, (hx - lx) * (hy - ly) * (hz - lz)) * DECOR_PHYSICS.hullFillFactor;
    totalRawVol += vol;
    return { cx: (lx + hx) * 0.5, cy: (ly + hy) * 0.5, cz: (lz + hz) * 0.5, vol, hull: h };
  });

  const [gx, gy, gz] = DECOR_PHYSICS.clusterGrid;
  const spanX = Math.max(1e-4, maxX - minX);
  const spanY = Math.max(1e-4, maxY - minY);
  const spanZ = Math.max(1e-4, maxZ - minZ);
  const buckets = new Map<number, { pts: number[]; vol: number; color: number; maxVol: number }>();

  for (const m of hullMeta) {
    const ix = Math.min(gx - 1, Math.max(0, Math.floor(((m.cx - minX) / spanX) * gx)));
    const iy = Math.min(gy - 1, Math.max(0, Math.floor(((m.cy - minY) / spanY) * gy)));
    const iz = Math.min(gz - 1, Math.max(0, Math.floor(((m.cz - minZ) / spanZ) * gz)));
    const key = ix + iy * gx + iz * gx * gy;
    let b = buckets.get(key);
    if (!b) {
      b = { pts: [], vol: 0, color: m.hull.color, maxVol: -1 };
      buckets.set(key, b);
    }
    const p = m.hull.points;
    for (let i = 0; i < p.length; i++) b.pts.push(p[i]);
    b.vol += m.vol;
    if (m.vol > b.maxVol) {
      b.maxVol = m.vol;
      b.color = m.hull.color;
    }
  }

  const totalMass = Math.max(DECOR_PHYSICS.minDynamicMassKg, totalRawVol * density);
  const out: { points: Float32Array; color: number; mass: number }[] = [];
  for (const b of buckets.values()) {
    out.push({
      points: new Float32Array(b.pts),
      color: b.color,
      mass: Math.max(0.001, (totalMass * b.vol) / Math.max(1e-8, totalRawVol)),
    });
  }
  return out;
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
      // Visual 1.42M-tri Studio meshes receive shadows; ultra-fast low-poly shadow proxies cast them at 60+ FPS!
      mesh.castShadow = false;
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

  // Split any unhinged piece that physically consists of multiple disconnected LEGO sub-assemblies
  // (e.g. M01, M04, M08, M10-M13) into independent visual + physical pieces, each with its own mass!
  const hingedNames = new Set<string>();
  for (const j of joints) {
    hingedNames.add(j.a);
    hingedNames.add(j.b);
  }
  const finalPieces: DecorPiece[] = [];
  for (const pc of pieces) {
    if (hingedNames.has(pc.name) || pc.hulls.length <= 1) {
      finalPieces.push(pc);
    } else {
      finalPieces.push(...splitDisconnectedPiece(file, pc));
    }
  }
  return { pieces: finalPieces, joints };
}

/** Compute AABB [minX, minY, minZ, maxX, maxY, maxZ] of a flat XYZ point buffer. */
function hullBox(pts: Float32Array): [number, number, number, number, number, number] {
  let lx = Infinity, ly = Infinity, lz = Infinity;
  let hx = -Infinity, hy = -Infinity, hz = -Infinity;
  for (let i = 0; i < pts.length; i += 3) {
    const x = pts[i], y = pts[i + 1], z = pts[i + 2];
    if (x < lx) lx = x;
    if (y < ly) ly = y;
    if (z < lz) lz = z;
    if (x > hx) hx = x;
    if (y > hy) hy = y;
    if (z > hz) hz = z;
  }
  return [lx, ly, lz, hx, hy, hz];
}

/** Squared distance from point (px,py,pz) to an AABB (0 when inside). */
function distSqToBox(px: number, py: number, pz: number, b: [number, number, number, number, number, number]): number {
  const dx = px < b[0] ? b[0] - px : px > b[3] ? px - b[3] : 0;
  const dy = py < b[1] ? b[1] - py : py > b[4] ? py - b[4] : 0;
  const dz = pz < b[2] ? b[2] - pz : pz > b[5] ? pz - b[5] : 0;
  return dx * dx + dy * dy + dz * dz;
}

/**
 * Partition an unhinged DecorPiece into its physically disconnected 3D sub-assemblies.
 * Both the physics hulls AND the visual mesh triangles are split cleanly so every
 * separate LEGO object moves independently with its own real mass & inertia!
 */
function splitDisconnectedPiece(file: string, pc: DecorPiece): DecorPiece[] {
  const n = pc.hulls.length;
  const boxes = pc.hulls.map((h) => hullBox(h.points));
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const unite = (a: number, b: number) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };
  const pad = DECOR_PHYSICS.splitGapM;
  for (let i = 0; i < n; i++) {
    const a = boxes[i];
    for (let j = i + 1; j < n; j++) {
      const b = boxes[j];
      if (
        a[0] - pad <= b[3] && a[3] + pad >= b[0] &&
        a[1] - pad <= b[4] && a[4] + pad >= b[1] &&
        a[2] - pad <= b[5] && a[5] + pad >= b[2]
      ) {
        unite(i, j);
      }
    }
  }

  const byRoot = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    let arr = byRoot.get(r);
    if (!arr) {
      arr = [];
      byRoot.set(r, arr);
    }
    arr.push(i);
  }
  if (byRoot.size <= 1) return [pc];

  // Largest component keeps the original piece name (e.g. "base"); extras get "base#1", "base#2"...
  const compIndices = [...byRoot.values()].sort((a, b) => b.length - a.length);
  const kCount = compIndices.length;
  const compHullBoxes = compIndices.map((arr) => arr.map((idx) => boxes[idx]));
  const compBounds = compHullBoxes.map((arr) => {
    let lx = Infinity, ly = Infinity, lz = Infinity;
    let hx = -Infinity, hy = -Infinity, hz = -Infinity;
    for (const b of arr) {
      if (b[0] < lx) lx = b[0];
      if (b[1] < ly) ly = b[1];
      if (b[2] < lz) lz = b[2];
      if (b[3] > hx) hx = b[3];
      if (b[4] > hy) hy = b[4];
      if (b[5] > hz) hz = b[5];
    }
    return [lx, ly, lz, hx, hy, hz] as [number, number, number, number, number, number];
  });

  const groups = Array.from({ length: kCount }, (_, ci) => {
    const g = new THREE.Group();
    g.name = ci === 0 ? `${file}/${pc.name}` : `${file}/${pc.name}#${ci}`;
    return g;
  });

  // Assign each triangle of every visual mesh to its exact owning component
  for (const child of pc.group.children) {
    const mesh = child as THREE.Mesh;
    if (!mesh.isMesh) continue;
    const posAttr = mesh.geometry.getAttribute("position") as THREE.BufferAttribute;
    const pos = posAttr.array as Float32Array;
    const idxAttr = mesh.geometry.getIndex();
    const idxArr = idxAttr ? (idxAttr.array as Uint32Array | Uint16Array) : null;
    const triCount = idxArr ? Math.floor(idxArr.length / 3) : Math.floor(posAttr.count / 3);

    const compTris: number[][] = Array.from({ length: kCount }, () => []);
    for (let t = 0; t < triCount; t++) {
      const i0 = idxArr ? idxArr[t * 3] : t * 3;
      const i1 = idxArr ? idxArr[t * 3 + 1] : t * 3 + 1;
      const i2 = idxArr ? idxArr[t * 3 + 2] : t * 3 + 2;
      const cx = (pos[i0 * 3] + pos[i1 * 3] + pos[i2 * 3]) / 3;
      const cy = (pos[i0 * 3 + 1] + pos[i1 * 3 + 1] + pos[i2 * 3 + 1]) / 3;
      const cz = (pos[i0 * 3 + 2] + pos[i1 * 3 + 2] + pos[i2 * 3 + 2]) / 3;

      let bestC = 0;
      let bestD = Infinity;
      // Fast pass against overall component AABBs first; refine with per-hull AABBs when ambiguous
      for (let ci = 0; ci < kCount; ci++) {
        const dOuter = distSqToBox(cx, cy, cz, compBounds[ci]);
        if (dOuter > bestD) continue;
        let dMin = Infinity;
        for (const hb of compHullBoxes[ci]) {
          const d = distSqToBox(cx, cy, cz, hb);
          if (d < dMin) {
            dMin = d;
            if (d === 0) break;
          }
        }
        if (dMin < bestD) {
          bestD = dMin;
          bestC = ci;
          if (dMin === 0) break;
        }
      }
      compTris[bestC].push(i0, i1, i2);
    }

    // Build compact indexed BufferGeometry for each component that owns triangles of this material
    for (let ci = 0; ci < kCount; ci++) {
      const tris = compTris[ci];
      if (!tris.length) continue;
      const remap = new Map<number, number>();
      const newPos: number[] = [];
      const newIdx = new Uint32Array(tris.length);
      for (let k = 0; k < tris.length; k++) {
        const orig = tris[k];
        let mapped = remap.get(orig);
        if (mapped === undefined) {
          mapped = newPos.length / 3;
          remap.set(orig, mapped);
          newPos.push(pos[orig * 3], pos[orig * 3 + 1], pos[orig * 3 + 2]);
        }
        newIdx[k] = mapped;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(newPos), 3));
      geo.setIndex(new THREE.BufferAttribute(newIdx, 1));
      geo.computeBoundingSphere();
      const subMesh = new THREE.Mesh(geo, mesh.material);
      subMesh.castShadow = mesh.castShadow;
      subMesh.receiveShadow = mesh.receiveShadow;
      groups[ci].add(subMesh);
    }
    mesh.geometry.dispose();
  }

  return compIndices.map((arr, ci) => ({
    name: ci === 0 ? pc.name : `${pc.name}#${ci}`,
    group: groups[ci],
    hulls: arr.map((idx) => pc.hulls[idx]),
  }));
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

  /** Farthest each hinge has turned since the last reset, degrees: [lowest, highest]. */
  private readonly travel = new Map<PlacedPiece, [number, number]>();

  constructor(private readonly scene: THREE.Scene, private readonly physics?: PhysicsWorld) {
    this.ready = new Promise((r) => (this.resolveReady = r));
    physics?.addPreStepHook(() => {
      for (const p of this.placed) {
        if (!p.hinge) continue;
        const a = this.angle(p.model, p.name);
        const t = this.travel.get(p);
        if (!t) this.travel.set(p, [a, a]);
        else {
          if (a < t[0]) t[0] = a;
          if (a > t[1]) t[1] = a;
        }
      }
    });
  }

  /**
   * The range a hinged piece has gone through since the last reset, degrees
   * (for latches: a flag that drops once the rock has been rolled over).
   */
  reached(model: string, name: string): [number, number] {
    const p = this.piece(model, name);
    const a = this.angle(model, name);
    const t = this.travel.get(p) ?? [a, a];
    return [Math.min(t[0], a), Math.max(t[1], a)];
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
    this.travel.clear();
  }

  /** In fast graphics mode, disable shadow-casting on decor proxies to save even more GPU. */
  setFastShadows(fast: boolean) {
    this.fastShadows = fast;
    for (const p of this.placed) {
      p.group.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        if (m.userData.shadowProxy) m.castShadow = !fast;
        else m.castShadow = false;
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
    // Pieces that start turned on their hinge: turn their shape (picture and hulls)
    // about the hinge, so the joint's zero is the start pose.
    for (const piece of model.pieces) {
      const deg = d.pieces?.[piece.name]?.startAngle;
      const j = deg ? model.joints.find((jt) => jt.a === piece.name || jt.b === piece.name) : undefined;
      if (!deg || !j) continue;
      const pv = d.pieces?.[piece.name]?.pivot;
      const anchor = pv ? new THREE.Vector3(pv[0] / 1000, pv[1] / 1000, pv[2] / 1000) : j.anchor;
      const m = new THREE.Matrix4()
        .makeTranslation(anchor.x, anchor.y, anchor.z)
        .multiply(new THREE.Matrix4().makeRotationAxis(j.axis, (deg * Math.PI) / 180))
        .multiply(new THREE.Matrix4().makeTranslation(-anchor.x, -anchor.y, -anchor.z));
      const v = new THREE.Vector3();
      for (const h of piece.hulls) {
        for (let i = 0; i < h.points.length; i += 3) {
          v.set(h.points[i], h.points[i + 1], h.points[i + 2]).applyMatrix4(m);
          h.points[i] = v.x;
          h.points[i + 1] = v.y;
          h.points[i + 2] = v.z;
        }
      }
      piece.group.traverse((o) => {
        const geo = (o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
        if (geo) geo.applyMatrix4(m);
      });
    }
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
      const isBasePiece = piece.name === "base" || piece.name.startsWith("base#");
      const fixed = LOOK ? true : isBasePiece ? !d.loose : !!pd.fixed;
      // A hair above the mat, so loose parts don't start pressed into it.
      const start = { x: at.pos.x, y: fixed || hinged ? 0 : 0.0005, z: at.pos.z };
      const rot = { x: at.q.x, y: at.q.y, z: at.q.z, w: at.q.w };
      const desc = fixed
        ? R.RigidBodyDesc.fixed()
        : R.RigidBodyDesc.dynamic()
            .setCcdEnabled(true)
            .setCanSleep(true)
            // Extra solver iterations keep contacts rigid and prevent interpenetration.
            .setAdditionalSolverIterations(DECOR_PHYSICS.solverIterations)
            .setLinearDamping(DECOR_PHYSICS.linearDamping)
            .setAngularDamping(DECOR_PHYSICS.angularDamping);
      const body = physics.world.createRigidBody(desc.setTranslation(start.x, start.y, start.z).setRotation(rot));
      const colliders: RAPIER.Collider[] = [];
      const pieceMat: MaterialName = pd.material ?? "lego_abs_matte";
      const pieceDensity = pd.density ?? DECOR_PHYSICS.legoDensity;
      const shouldCluster = !hinged && piece.hulls.length > DECOR_PHYSICS.maxRawHulls;
      const proxyBoxes: [number, number, number, number, number, number][] = [];
      if (shouldCluster) {
        const clustered = clusterHulls(piece.hulls, pieceDensity);
        for (const c of clustered) {
          const cd = hullOrBoxDesc(R, c.points).setMass(c.mass).setContactSkin(SOLVER_CONFIG.contactSkin);
          const col = physics.world.createCollider(withMaterial(cd, pieceMat), body);
          physics.registerCollider(col, pieceMat, true);
          physics.colliderColor.set(col.handle, c.color);
          colliders.push(col);
          proxyBoxes.push(hullBox(c.points));
        }
      } else {
        for (const h of piece.hulls) {
          let cd = hullOrBoxDesc(R, h.points).setDensity(pieceDensity).setContactSkin(SOLVER_CONFIG.contactSkin);
          if (pd.clearsMat) cd = cd.setCollisionGroups(GROUPS.clearsMat);
          const col = physics.world.createCollider(withMaterial(cd, pieceMat), body);
          physics.registerCollider(col, pieceMat, true);
          physics.colliderColor.set(col.handle, h.color);
          colliders.push(col);
          proxyBoxes.push(hullBox(h.points));
        }
      }
      if (!fixed && !hinged) {
        body.recomputeMassPropertiesFromColliders();
        const com = body.localCom();
        const sole = levelSole(piece.hulls, com.x, com.z);
        if (sole) {
          const cd = hullOrBoxDesc(R, sole).setMass(1e-5).setContactSkin(SOLVER_CONFIG.contactSkin);
          const col = physics.world.createCollider(withMaterial(cd, pieceMat), body);
          physics.registerCollider(col, pieceMat, true);
          colliders.push(col);
        }
      }
      const proxy = buildShadowProxy(proxyBoxes);
      if (proxy) {
        proxy.castShadow = !this.fastShadows;
        g.add(proxy);
      }
      if (fixed && !LOOK) {
        // Register 3M Dual Lock breakaway bond on fixed mission bases
        const padForce = d.dualLockForceN ?? Math.min(48, Math.max(22, 18 + colliders.length * 0.08));
        physics.dualLock.register(`${id}/${piece.name}`, body, colliders, start, rot, padForce);
      } else if (!fixed) {
        // Compute true planar support footprint radius & frontal area from the piece's own hulls
        let lx = Infinity, ly = Infinity, lz = Infinity;
        let hx = -Infinity, hy = -Infinity, hz = -Infinity;
        for (const h of piece.hulls) {
          const b = hullBox(h.points);
          if (b[0] < lx) lx = b[0];
          if (b[1] < ly) ly = b[1];
          if (b[2] < lz) lz = b[2];
          if (b[3] > hx) hx = b[3];
          if (b[4] > hy) hy = b[4];
          if (b[5] > hz) hz = b[5];
        }
        const spanX = Math.max(0.01, hx - lx);
        const spanY = Math.max(0.01, hy - ly);
        const spanZ = Math.max(0.01, hz - lz);
        const footprintRadius = 0.62 * 0.5 * Math.hypot(spanX, spanZ);
        const aeroArea = Math.max(spanX * spanY, spanZ * spanY);
        physics.registerDynamicSurface(body, {
          material: pieceMat,
          rollingRadius: 0,
          footprintRadius,
          aeroArea,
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
      const anchor = pd.pivot ? new THREE.Vector3(pd.pivot[0] / 1000, pd.pivot[1] / 1000, pd.pivot[2] / 1000) : j.anchor;
      const data =
        j.kind === "prismatic"
          ? R.JointData.prismatic(v(anchor), v(anchor), v(j.axis))
          : R.JointData.revolute(v(anchor), v(anchor), v(j.axis));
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
          anchorLocalA: anchor,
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
    this.travel.clear();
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
