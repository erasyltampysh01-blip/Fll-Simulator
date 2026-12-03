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
}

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

/** A collision box in the model's own frame: centre and half sizes, m; colour for the colour sensor. */
export interface DecorBox {
  c: [number, number, number];
  h: [number, number, number];
  color: number;
}

/** Collision grid cell: 2 studs (1.6 cm). Smaller gaps close up, smaller bumps round up. */
const CELL = 0.016;

/**
 * Simple collision shape for a model: its surface is marked in a grid of
 * CELL cubes, closed hollows are filled, and the cubes are merged into as few
 * boxes as possible.
 */
export function decorBoxes(group: THREE.Group): DecorBox[] {
  const box = new THREE.Box3();
  for (const m of group.children as THREE.Mesh[]) {
    m.geometry.computeBoundingBox();
    box.union(m.geometry.boundingBox!);
  }
  // One empty cell of padding all round, so the outside is connected.
  const lo = box.min.clone().subScalar(CELL);
  const nx = Math.ceil((box.max.x - lo.x) / CELL) + 2;
  const ny = Math.ceil((box.max.y - lo.y) / CELL) + 2;
  const nz = Math.ceil((box.max.z - lo.z) / CELL) + 2;
  const idx = (x: number, y: number, z: number) => (y * nz + z) * nx + x;
  // 0 empty, 1 surface, 2 outside air, 3 used by a box
  const grid = new Uint8Array(nx * ny * nz);
  const colour = new Int32Array(nx * ny * nz).fill(-1);

  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (const m of group.children as THREE.Mesh[]) {
    const pos = m.geometry.getAttribute("position") as THREE.BufferAttribute;
    const index = m.geometry.getIndex()!.array;
    const rgb = (m.material as THREE.MeshStandardMaterial).color.getHex();
    const mark = (px: number, py: number, pz: number) => {
      const i = idx(
        Math.floor((px - lo.x) / CELL),
        Math.floor((py - lo.y) / CELL),
        Math.floor((pz - lo.z) / CELL),
      );
      grid[i] = 1;
      if (colour[i] < 0) colour[i] = rgb;
    };
    for (let t = 0; t < index.length; t += 3) {
      a.fromBufferAttribute(pos, index[t]);
      b.fromBufferAttribute(pos, index[t + 1]);
      c.fromBufferAttribute(pos, index[t + 2]);
      const edge = Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a));
      const n = Math.max(1, Math.ceil(edge / (CELL * 0.5)));
      for (let i = 0; i <= n; i++)
        for (let j = 0; j <= n - i; j++) {
          const u = i / n, v = j / n, w = 1 - u - v;
          mark(a.x * w + b.x * u + c.x * v, a.y * w + b.y * u + c.y * v, a.z * w + b.z * u + c.z * v);
        }
    }
  }

  // Flood the outside air; whatever it can't reach is solid.
  const stack = [idx(0, 0, 0)];
  grid[stack[0]] = 2;
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % nx, z = Math.floor(i / nx) % nz, y = Math.floor(i / (nx * nz));
    const push = (xx: number, yy: number, zz: number) => {
      if (xx < 0 || yy < 0 || zz < 0 || xx >= nx || yy >= ny || zz >= nz) return;
      const k = idx(xx, yy, zz);
      if (grid[k] === 0) {
        grid[k] = 2;
        stack.push(k);
      }
    };
    push(x - 1, y, z); push(x + 1, y, z);
    push(x, y - 1, z); push(x, y + 1, z);
    push(x, y, z - 1); push(x, y, z + 1);
  }
  const solid = (x: number, y: number, z: number) => grid[idx(x, y, z)] < 2;

  // Greedy merge: grow along x, then z, then y.
  const boxes: DecorBox[] = [];
  for (let y = 0; y < ny; y++)
    for (let z = 0; z < nz; z++)
      for (let x = 0; x < nx; x++) {
        if (!solid(x, y, z)) continue;
        let x1 = x;
        while (x1 + 1 < nx && solid(x1 + 1, y, z)) x1++;
        const rowFree = (zz: number, yy: number) => {
          for (let xx = x; xx <= x1; xx++) if (!solid(xx, yy, zz)) return false;
          return true;
        };
        let z1 = z;
        while (z1 + 1 < nz && rowFree(z1 + 1, y)) z1++;
        const slabFree = (yy: number) => {
          for (let zz = z; zz <= z1; zz++) if (!rowFree(zz, yy)) return false;
          return true;
        };
        let y1 = y;
        while (y1 + 1 < ny && slabFree(y1 + 1)) y1++;
        const count = new Map<number, number>();
        for (let yy = y; yy <= y1; yy++)
          for (let zz = z; zz <= z1; zz++)
            for (let xx = x; xx <= x1; xx++) {
              const k = idx(xx, yy, zz);
              grid[k] = 3;
              if (colour[k] >= 0) count.set(colour[k], (count.get(colour[k]) ?? 0) + 1);
            }
        let best = 0x808080, most = 0;
        for (const [col, n] of count) if (n > most) [best, most] = [col, n];
        boxes.push({
          c: [lo.x + ((x + x1 + 1) / 2) * CELL, lo.y + ((y + y1 + 1) / 2) * CELL, lo.z + ((z + z1 + 1) / 2) * CELL],
          h: [((x1 - x + 1) * CELL) / 2, ((y1 - y + 1) * CELL) / 2, ((z1 - z + 1) * CELL) / 2],
          color: best,
        });
      }
  // The bottom layer starts a little below the floor: lift it to stand on it.
  for (const bx of boxes) {
    const bottom = bx.c[1] - bx.h[1];
    if (bottom < 0) {
      const top = bx.c[1] + bx.h[1];
      bx.c[1] = top / 2;
      bx.h[1] = top / 2;
    }
  }
  return boxes;
}

/** One model as a group: standing on the floor, centred on its footprint, robot axes. */
export async function loadDecor(file: string): Promise<THREE.Group> {
  const buf = await (await fetch(`/models/${file}.bin`)).arrayBuffer();
  const hlen = new DataView(buf).getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, hlen))) as Header;
  let off = 4 + hlen;
  const [lo, hi] = header.box;
  const cx = (lo[0] + hi[0]) / 2;
  const cz = (lo[2] + hi[2]) / 2;
  const group = new THREE.Group();
  for (const g of header.groups) {
    const raw = new Int16Array(buf, off, g.vertices * 3);
    off += Math.ceil((g.vertices * 6) / 4) * 4;
    const index = new Uint32Array(buf, off, g.indices);
    off += g.indices * 4;
    // LDraw: -Y is up, LDU. Ours: +Y up, metres, floor at the model's lowest point.
    const pos = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i += 3) {
      pos[i] = (header.origin[0] + raw[i] * header.q - cx) * LDU;
      pos[i + 1] = (hi[1] - (header.origin[1] + raw[i + 1] * header.q)) * LDU;
      pos[i + 2] = -(header.origin[2] + raw[i + 2] * header.q - cz) * LDU;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    // Mirroring z flips the winding; the material is double sided anyway.
    geo.setIndex(new THREE.BufferAttribute(index, 1));
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, material(g.rgb, g.alpha, g.metal));
    mesh.castShadow = g.alpha === 255;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  group.name = file;
  return group;
}

/**
 * Load the season's models and put them on the field. With `physics`, each
 * one also becomes a fixed body made of boxes (decorBoxes), so the robot
 * bumps into it and its sensors see it.
 */
export async function placeDecor(scene: THREE.Scene, decor: DecorDef[], physics?: PhysicsWorld) {
  const loaded: THREE.Group[] = [];
  await Promise.all(
    decor.map(async (d) => {
      try {
        const g = await loadDecor(d.file);
        const yaw = ((d.rot ?? 0) * Math.PI) / 180;
        g.position.set(d.x, 0, d.z);
        g.rotation.y = yaw;
        scene.add(g);
        loaded.push(g);
        if (physics) {
          const R = physics.R;
          const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
          const body = physics.world.createRigidBody(
            R.RigidBodyDesc.fixed().setTranslation(d.x, 0, d.z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }),
          );
          const boxes = decorBoxes(g);
          for (const bx of boxes) {
            const col = physics.world.createCollider(
              withMaterial(R.ColliderDesc.cuboid(...bx.h).setTranslation(...bx.c), "plastic"),
              body,
            );
            physics.colliderColor.set(col.handle, bx.color);
          }
          g.userData.boxes = boxes.length;
        }
      } catch (e) {
        console.warn("model", d.file, e);
      }
    }),
  );
  return loaded;
}
