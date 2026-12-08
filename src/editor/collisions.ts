import * as THREE from "three";
import { LDU, PartLibrary, type PartVoxels } from "../parts/PartLibrary";
import type { PlacedPart } from "./design";

/**
 * "Parts can't pass through each other": each part's solid is a voxel grid baked
 * from its real shape (holes and slots stay empty, and the solid is shrunk by one
 * voxel, so a pin in its hole or two beams lying flush don't count). Two parts
 * collide when their solids share cells.
 *
 * Works in LDraw units; a part must be loaded (its .bin carries the voxels).
 */

type Pose = Pick<PlacedPart, "part" | "pos" | "rot">;

interface Solid {
  v: number;
  o: THREE.Vector3;
  n: [number, number, number];
  grid: Uint8Array;
  /** Centers of the cells on the solid's surface (LDraw frame): enough to find any overlap. */
  pts: Float32Array;
  cells: number;
}

/** Shared cells needed to call it a collision (one cell can be rounding). */
const MIN_CELLS = 2;

const solids = new Map<string, Solid | null>();

function solid(id: string): Solid | null {
  if (solids.has(id)) return solids.get(id)!;
  const vox = PartLibrary.voxels(id);
  if (!vox) return null; // not loaded yet: don't cache
  const s = build(vox);
  solids.set(id, s);
  return s;
}

function build(vox: PartVoxels): Solid {
  const [nx, ny, nz] = vox.n;
  const grid = new Uint8Array(nx * ny * nz);
  const at = (x: number, y: number, z: number) => x + nx * (y + ny * z);
  const b = vox.b;
  for (let i = 0; i < b.length; i += 6) {
    for (let z = b[i + 2]; z < b[i + 5]; z++)
      for (let y = b[i + 1]; y < b[i + 4]; y++)
        for (let x = b[i]; x < b[i + 3]; x++) grid[at(x, y, z)] = 1;
  }
  const pts: number[] = [];
  let cells = 0;
  const filled = (x: number, y: number, z: number) => x >= 0 && y >= 0 && z >= 0 && x < nx && y < ny && z < nz && grid[at(x, y, z)] === 1;
  for (let z = 0; z < nz; z++)
    for (let y = 0; y < ny; y++)
      for (let x = 0; x < nx; x++) {
        if (!grid[at(x, y, z)]) continue;
        cells++;
        const inner = filled(x - 1, y, z) && filled(x + 1, y, z) && filled(x, y - 1, z) && filled(x, y + 1, z) && filled(x, y, z - 1) && filled(x, y, z + 1);
        if (!inner) pts.push(vox.o[0] + (x + 0.5) * vox.v, vox.o[1] + (y + 0.5) * vox.v, vox.o[2] + (z + 0.5) * vox.v);
      }
  return { v: vox.v, o: new THREE.Vector3(...vox.o), n: vox.n, grid, pts: new Float32Array(pts), cells };
}

/** LDraw frame of a part → editor frame, LDU. */
function ldrawToWorld(p: Pose) {
  return new THREE.Matrix4()
    .compose(new THREE.Vector3(...p.pos), new THREE.Quaternion(...p.rot), new THREE.Vector3(1, 1, 1))
    .multiply(new THREE.Matrix4().makeScale(1, -1, -1));
}

/** Do two placed parts share solid cells? */
export function overlaps(a: Pose, b: Pose): boolean {
  let sa = solid(a.part);
  let sb = solid(b.part);
  if (!sa || !sb) return false;
  let pa = a;
  let pb = b;
  // Walk the smaller solid's surface through the bigger one's grid.
  if (sa.cells > sb.cells) {
    [sa, sb] = [sb, sa];
    [pa, pb] = [pb, pa];
  }
  const m = ldrawToWorld(pb).invert().multiply(ldrawToWorld(pa)).elements;
  const { pts } = sa;
  const [nx, ny, nz] = sb.n;
  const inv = 1 / sb.v;
  const ox = sb.o.x;
  const oy = sb.o.y;
  const oz = sb.o.z;
  const g = sb.grid;
  let hits = 0;
  for (let i = 0; i < pts.length; i += 3) {
    const x = pts[i];
    const y = pts[i + 1];
    const z = pts[i + 2];
    const gx = Math.floor((m[0] * x + m[4] * y + m[8] * z + m[12] - ox) * inv);
    if (gx < 0 || gx >= nx) continue;
    const gy = Math.floor((m[1] * x + m[5] * y + m[9] * z + m[13] - oy) * inv);
    if (gy < 0 || gy >= ny) continue;
    const gz = Math.floor((m[2] * x + m[6] * y + m[10] * z + m[14] - oz) * inv);
    if (gz < 0 || gz >= nz) continue;
    if (g[gx + nx * (gy + ny * gz)] && ++hits >= MIN_CELLS) return true;
  }
  return false;
}

/** World box of a part in meters (from the catalog box). */
function worldBox(p: Pose) {
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3(p.pos[0] * LDU, p.pos[1] * LDU, p.pos[2] * LDU),
    new THREE.Quaternion(...p.rot),
    new THREE.Vector3(1, 1, 1),
  );
  return PartLibrary.localBox(p.part).applyMatrix4(m).expandByScalar(-0.0004);
}

/**
 * Parts (uids) that a part at `pose` would run into. Parts it is joined to (a pin
 * in their hole, an axle through them) are `allowed` to share space with it.
 */
export function collisionsWith(pose: Pose, parts: PlacedPart[], skip: number | null = null, allowed?: Set<number>): number[] {
  if (!PartLibrary.isLoaded(pose.part)) return [];
  const box = worldBox(pose);
  const out: number[] = [];
  for (const p of parts) {
    if (p.uid === skip || allowed?.has(p.uid) || !PartLibrary.has(p.part) || !PartLibrary.isLoaded(p.part)) continue;
    if (!box.intersectsBox(worldBox(p))) continue;
    if (overlaps(pose, p)) out.push(p.uid);
  }
  return out;
}

/** Every pair of parts that pass through each other (joined pairs, from `links`, are fine). */
export function allCollisions(parts: PlacedPart[], links?: Map<number, Set<number>>): [number, number][] {
  const known = parts.filter((p) => PartLibrary.has(p.part) && PartLibrary.isLoaded(p.part));
  const boxes = known.map(worldBox);
  const out: [number, number][] = [];
  for (let i = 0; i < known.length; i++)
    for (let j = i + 1; j < known.length; j++) {
      if (links?.get(known[i].uid)?.has(known[j].uid)) continue;
      if (boxes[i].intersectsBox(boxes[j]) && overlaps(known[i], known[j])) out.push([known[i].uid, known[j].uid]);
    }
  return out;
}
