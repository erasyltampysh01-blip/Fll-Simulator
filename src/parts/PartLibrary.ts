import * as THREE from "three";
import { toCreasedNormals } from "three/examples/jsm/utils/BufferGeometryUtils.js";

/** One LDraw unit in meters (a stud pitch is 20 LDU = 8 mm). */
export const LDU = 0.0004;

/**
 * LDraw has Y pointing down; ours points up. Turning the part 180° about X (y → -y,
 * z → -z) keeps it right-handed, so faces keep their winding.
 */
export const LDRAW_TO_LOCAL = new THREE.Matrix4().makeScale(LDU, -LDU, -LDU);

export type PartRole = "hub" | "motor" | "sensor" | "wheel" | "caster";

export interface CatalogPart {
  id: string;
  cat: string;
  role?: PartRole;
  ru: string;
  kk: string;
  /** kg; estimated from size when missing. */
  mass?: number;
  /** Default LDraw colour code for the part's main colour. */
  color: number;
  ldrawName: string;
  /** Bounding box in LDraw units and axes: [min, max]. */
  box: [[number, number, number], [number, number, number]];
  /** Caster ball in LDraw units: center x, y, z and radius. */
  ball?: [number, number, number, number];
  /**
   * Connection points (LDraw units and axes): kind (p pin/hole, a axle, s stud),
   * m/f (male/female), segment ends a and b, and "rotor" on a motor's output.
   */
  conn?: ["p" | "a" | "s", "m" | "f", number, number, number, number, number, number, "rotor"?][];
}

export interface CatalogColour {
  name: string;
  rgb: string;
  edge: string;
  alpha: number;
  metal: boolean;
}

export interface Catalog {
  categories: { id: string; ru: string; kk: string }[];
  parts: CatalogPart[];
  colours: Record<string, CatalogColour>;
  palette: number[];
}

interface GroupHeader {
  code: number;
  main?: boolean;
  rgb?: string;
  alpha?: number;
  metal?: boolean;
  vertices: number;
  indices: number;
}

/** Solid occupancy from the bake (tools/bake_parts.py voxelize), LDraw units and axes. */
export interface PartVoxels {
  /** Voxel edge, LDU. */
  v: number;
  /** Grid corner. */
  o: [number, number, number];
  n: [number, number, number];
  /** Boxes of filled cells: x0, y0, z0, x1, y1, z1 (cell indices, end exclusive). */
  b: number[];
}

interface PartMesh {
  vox: PartVoxels | null;
  /** Geometry per colour; colour null = the part's main colour. */
  groups: { colour: string | null; alpha: number; metal: boolean; geometry: THREE.BufferGeometry }[];
  edges: THREE.BufferGeometry;
  /** Local bounding box (our axes, meters). */
  box: THREE.Box3;
}

const BASE = `${import.meta.env.BASE_URL}parts/`;

/**
 * Loads the baked LDraw parts (tools/bake_parts.py) and builds three.js objects.
 * Geometry is loaded once per part and shared by every copy.
 */
class PartLibraryImpl {
  catalog!: Catalog;
  private byId = new Map<string, CatalogPart>();
  private meshes = new Map<string, PartMesh>();
  private loading = new Map<string, Promise<PartMesh>>();
  private materials = new Map<string, THREE.Material>();
  private edgeMaterial = new THREE.LineBasicMaterial({ color: 0x161a20, transparent: true, opacity: 0.22 });
  private ready: Promise<Catalog> | null = null;

  init(): Promise<Catalog> {
    this.ready ??= fetch(`${BASE}catalog.json`)
      .then((r) => {
        if (!r.ok) throw new Error(`catalog.json: ${r.status}`);
        return r.json() as Promise<Catalog>;
      })
      .then((c) => {
        this.catalog = c;
        for (const p of c.parts) this.byId.set(p.id, p);
        return c;
      });
    return this.ready;
  }

  part(id: string): CatalogPart {
    const p = this.byId.get(id);
    if (!p) throw new Error(`unknown part ${id}`);
    return p;
  }

  has(id: string) {
    return this.byId.has(id);
  }

  isLoaded(id: string) {
    return this.meshes.has(id);
  }

  /** The part's solid occupancy (null until the part is loaded). */
  voxels(id: string): PartVoxels | null {
    return this.meshes.get(id)?.vox ?? null;
  }

  /** Colour code → CSS hex. */
  colourHex(code: number): string {
    const c = this.catalog.colours[String(code)];
    return c ? `#${c.rgb}` : "#cccccc";
  }

  colourName(code: number): string {
    return this.catalog.colours[String(code)]?.name ?? String(code);
  }

  load(id: string): Promise<PartMesh> {
    const done = this.meshes.get(id);
    if (done) return Promise.resolve(done);
    let p = this.loading.get(id);
    if (!p) {
      p = fetch(`${BASE}${id}.bin`)
        .then((r) => {
          if (!r.ok) throw new Error(`${id}.bin: ${r.status}`);
          return r.arrayBuffer();
        })
        .then((buf) => {
          const mesh = parse(buf);
          this.meshes.set(id, mesh);
          return mesh;
        });
      this.loading.set(id, p);
    }
    return p;
  }

  loadAll(ids: Iterable<string>) {
    return Promise.all([...new Set(ids)].map((id) => this.load(id)));
  }

  /** Local bounding box (our axes, meters), from the catalog: available before loading. */
  localBox(id: string): THREE.Box3 {
    const [lo, hi] = this.part(id).box;
    // y and z flip sign, so min and max swap.
    return new THREE.Box3(
      new THREE.Vector3(lo[0] * LDU, -hi[1] * LDU, -hi[2] * LDU),
      new THREE.Vector3(hi[0] * LDU, -lo[1] * LDU, -lo[2] * LDU),
    );
  }

  /** A ready-to-draw copy of a loaded part in the given main colour, in our axes and meters. */
  instantiate(id: string, colour: number, opts: { edges?: boolean } = {}): THREE.Group {
    const mesh = this.meshes.get(id);
    if (!mesh) throw new Error(`part ${id} not loaded`);
    const g = new THREE.Group();
    const inner = new THREE.Group();
    inner.matrixAutoUpdate = false;
    inner.matrix.copy(LDRAW_TO_LOCAL);
    g.add(inner);
    for (const grp of mesh.groups) {
      const m = new THREE.Mesh(grp.geometry, this.material(grp.colour ?? this.catalog.colours[String(colour)]?.rgb ?? "CCCCCC", grp.colour ? grp.alpha : this.alphaOf(colour), grp.metal));
      m.castShadow = true;
      m.receiveShadow = true;
      inner.add(m);
    }
    if (opts.edges !== false && mesh.edges.attributes.position.count > 0) {
      const lines = new THREE.LineSegments(mesh.edges, this.edgeMaterial);
      lines.userData.edges = true;
      inner.add(lines);
    }
    g.userData.partId = id;
    return g;
  }

  private alphaOf(code: number) {
    return this.catalog.colours[String(code)]?.alpha ?? 255;
  }

  private material(rgb: string, alpha: number, metal: boolean) {
    const key = `${rgb}/${alpha}/${metal}`;
    let m = this.materials.get(key);
    if (!m) {
      const hex = parseInt(rgb, 16);
      const isRubberDark = !metal && ((hex >> 16) & 255) < 38 && ((hex >> 8) & 255) < 42 && (hex & 255) < 46;
      m = new THREE.MeshStandardMaterial({
        color: new THREE.Color(`#${rgb}`),
        roughness: metal ? 0.22 : isRubberDark ? 0.56 : 0.34,
        metalness: metal ? 0.85 : 0.02,
        envMapIntensity: metal ? 1.15 : isRubberDark ? 0.30 : 0.50,
        side: THREE.DoubleSide,
        transparent: alpha < 255,
        opacity: alpha / 255,
        depthWrite: alpha >= 255,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
      });
      this.materials.set(key, m);
    }
    return m;
  }
}

function parse(buf: ArrayBuffer): PartMesh {
  const view = new DataView(buf);
  const headerBytes = view.getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, headerBytes))) as {
    groups: GroupHeader[];
    edges: number;
    box: [[number, number, number], [number, number, number]];
    vox?: PartVoxels | null;
  };
  let off = 4 + headerBytes;
  const groups: PartMesh["groups"] = [];
  for (const g of header.groups) {
    const pos = new Float32Array(buf.slice(off, off + g.vertices * 12));
    off += g.vertices * 12;
    const idx = new Uint32Array(buf.slice(off, off + g.indices * 4));
    off += g.indices * 4;
    let geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    // Smooth round surfaces, keep sharp edges sharp (LDraw has no normals).
    geo = toCreasedNormals(geo, (35 * Math.PI) / 180);
    geo.computeBoundingSphere();
    groups.push({ colour: g.main ? null : g.rgb!, alpha: g.alpha ?? 255, metal: !!g.metal, geometry: geo });
  }
  const edgePos = new Float32Array(buf.slice(off, off + header.edges * 24));
  const edges = new THREE.BufferGeometry();
  edges.setAttribute("position", new THREE.BufferAttribute(edgePos, 3));
  const [lo, hi] = header.box;
  const box = new THREE.Box3(
    new THREE.Vector3(lo[0] * LDU, -hi[1] * LDU, -hi[2] * LDU),
    new THREE.Vector3(hi[0] * LDU, -lo[1] * LDU, -lo[2] * LDU),
  );
  return { groups, edges, box, vox: header.vox ?? null };
}

export const PartLibrary = new PartLibraryImpl();
