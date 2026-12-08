import * as THREE from "three";
import { MAT, TABLE_MARGIN, WALL } from "./dimensions";
import type { SeasonDef, Zone } from "../missions/season";
import { getLang } from "../i18n";

const MAT_IMAGE_CANDIDATES = ["/mat.png", "/mat.jpg", "/mat.webp"];

/**
 * The mat picture as pixels, for the colour sensor. Row 0 is the north edge
 * (z = -width/2), column 0 the west edge (x = -length/2).
 */
export const matPixels: { data: Uint8ClampedArray | null; w: number; h: number } = { data: null, w: 0, h: 0 };

function setMatPixels(source: CanvasImageSource, w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(source, 0, 0, w, h);
  matPixels.data = g.getImageData(0, 0, w, h).data;
  matPixels.w = w;
  matPixels.h = h;
}

/** Builds the table, mat and border walls (visuals only; physics lives in PhysicsWorld). */
export function buildField(scene: THREE.Scene, season: SeasonDef): { mat: THREE.Mesh } {
  // Natural birch-plywood FLL table top with procedural wood grain
  const woodTex = plywoodTexture();
  const table = new THREE.Mesh(
    new THREE.BoxGeometry(MAT.length + TABLE_MARGIN * 2, 0.04, MAT.width + TABLE_MARGIN * 2),
    new THREE.MeshStandardMaterial({
      map: woodTex,
      roughness: 0.84,
      metalness: 0.0,
      envMapIntensity: 0.14,
    }),
  );
  table.position.y = -0.0205;
  table.receiveShadow = true;
  table.matrixAutoUpdate = false;
  table.updateMatrix();
  scene.add(table);

  // Matte-satin vinyl FLL mat (rich colors, zero white glare, deep crisp shadows)
  const matMaterial = new THREE.MeshStandardMaterial({
    roughness: 0.82,
    metalness: 0.0,
    envMapIntensity: 0.12,
    map: seasonMatTexture(season),
  });
  const mat = new THREE.Mesh(new THREE.PlaneGeometry(MAT.length, MAT.width), matMaterial);
  mat.rotation.x = -Math.PI / 2;
  mat.position.y = 0; // exactly the physics floor
  mat.receiveShadow = true;
  mat.matrixAutoUpdate = false;
  mat.updateMatrix();
  scene.add(mat);
  if (season.mat) void loadSeasonMat(matMaterial, season.mat);
  else void tryLoadMatImage(matMaterial);

  // Border walls with matte dark-charcoal finish & subtle top trim bevel highlight
  const wallMat = new THREE.MeshStandardMaterial({
    color: 0x20242c,
    roughness: 0.52,
    metalness: 0.08,
    envMapIntensity: 0.65,
  });
  const capMat = new THREE.MeshStandardMaterial({
    color: 0x353c48,
    roughness: 0.42,
    metalness: 0.12,
    envMapIntensity: 0.8,
  });
  for (const w of wallBoxes()) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w.sx, w.sy, w.sz), wallMat);
    mesh.position.set(w.x, w.y, w.z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    scene.add(mesh);

    // Subtle top edge cap gives clean visual silhouette against the dark studio backdrop
    const cap = new THREE.Mesh(new THREE.BoxGeometry(w.sx + 0.001, 0.004, w.sz + 0.001), capMat);
    cap.position.set(w.x, w.y + w.sy / 2 + 0.0015, w.z);
    cap.receiveShadow = true;
    cap.matrixAutoUpdate = false;
    cap.updateMatrix();
    scene.add(cap);
  }

  return { mat };
}

/** Procedural birch plywood wood-grain texture for the FLL table margins. */
function plywoodTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 512;
  const g = c.getContext("2d")!;
  g.fillStyle = "#96744c";
  g.fillRect(0, 0, 512, 512);
  for (let y = 0; y < 512; y += 2) {
    const wave = Math.sin(y * 0.09) * 7 + Math.sin(y * 0.37) * 3;
    const tone = Math.round(138 + wave);
    g.fillStyle = `rgb(${tone + 18}, ${tone - 12}, ${tone - 46})`;
    g.fillRect(0, y, 512, 2);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 2);
  tex.anisotropy = 8;
  return tex;
}

/** Swap the mat texture (and colour-sensor pixels) to match a new season. */
export function applySeasonMat(matMesh: THREE.Mesh, season: SeasonDef) {
  const material = matMesh.material as THREE.MeshStandardMaterial;
  const fallback = seasonMatTexture(season);
  material.map?.dispose();
  material.map = fallback;
  material.needsUpdate = true;
  if (season.mat) void loadSeasonMat(material, season.mat);
  else void tryLoadMatImage(material);
}

/** Load any custom PNG/JPG/WEBP mat image uploaded by the team, updating both visuals and colour sensor. */
export async function applyCustomMatFile(matMesh: THREE.Mesh, file: File): Promise<void> {
  const url = URL.createObjectURL(file);
  try {
    const image = await new THREE.ImageLoader().loadAsync(url);
    const ratio = image.naturalWidth && image.naturalHeight ? image.naturalWidth / image.naturalHeight : MAT.length / MAT.width;
    const width = MAT.width;
    const length = Math.min(MAT.length, width * ratio);
    const material = matMesh.material as THREE.MeshStandardMaterial;
    const pxPerM = 1000;
    const c = document.createElement("canvas");
    c.width = Math.round(MAT.length * pxPerM);
    c.height = Math.round(MAT.width * pxPerM);
    const g = c.getContext("2d")!;
    g.fillStyle = "#23262b";
    g.fillRect(0, 0, c.width, c.height);
    g.imageSmoothingQuality = "high";
    const w = length * pxPerM;
    const h = width * pxPerM;
    g.drawImage(image, (c.width - w) / 2, c.height - h, w, h);
    setMatPixels(c, c.width, c.height);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 16;
    material.map?.dispose();
    material.map = tex;
    material.needsUpdate = true;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Wall boxes as center + full size, shared with the physics world. */
export function wallBoxes() {
  const t = WALL.thickness;
  const h = WALL.height;
  const halfL = MAT.length / 2;
  const halfW = MAT.width / 2;
  return [
    { x: 0, y: h / 2, z: -halfW - t / 2, sx: MAT.length + 2 * t, sy: h, sz: t }, // north
    { x: 0, y: h / 2, z: halfW + t / 2, sx: MAT.length + 2 * t, sy: h, sz: t }, // south
    { x: -halfL - t / 2, y: h / 2, z: 0, sx: t, sy: h, sz: MAT.width }, // west
    { x: halfL + t / 2, y: h / 2, z: 0, sx: t, sy: h, sz: MAT.width }, // east
  ];
}

/** The season's own picture, true to its proportions, centred against the south wall. */
async function loadSeasonMat(material: THREE.MeshStandardMaterial, mat: NonNullable<SeasonDef["mat"]>) {
  try {
    const image = await new THREE.ImageLoader().loadAsync(mat.image);
    const pxPerM = 1000;
    const c = document.createElement("canvas");
    c.width = Math.round(MAT.length * pxPerM);
    c.height = Math.round(MAT.width * pxPerM);
    const g = c.getContext("2d")!;
    g.fillStyle = "#23262b";
    g.fillRect(0, 0, c.width, c.height);
    g.imageSmoothingQuality = "high";
    const w = mat.length * pxPerM;
    const h = mat.width * pxPerM;
    g.drawImage(image, (c.width - w) / 2, c.height - h, w, h);
    setMatPixels(c, c.width, c.height);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 16;
    material.map?.dispose();
    material.map = tex;
    material.needsUpdate = true;
  } catch (e) {
    console.warn("mat picture:", e);
  }
}

async function tryLoadMatImage(material: THREE.MeshStandardMaterial) {
  const loader = new THREE.TextureLoader();
  for (const url of MAT_IMAGE_CANDIDATES) {
    try {
      const head = await fetch(url, { method: "HEAD" });
      const type = head.headers.get("content-type") ?? "";
      if (!head.ok || !type.startsWith("image/")) continue;
      const tex = await loader.loadAsync(url);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 8;
      // 1 px per mm is plenty for the colour sensor.
      setMatPixels(tex.image as CanvasImageSource, Math.round(MAT.length * 1000), Math.round(MAT.width * 1000));
      material.map?.dispose();
      material.map = tex;
      material.needsUpdate = true;
      return;
    } catch {
      /* try next */
    }
  }
}

/**
 * The season mat, drawn from the season data (zones, homes, lines, mission
 * numbers) until the real season picture is dropped into public/.
 */
function seasonMatTexture(season: SeasonDef): THREE.Texture {
  const pxPerM = 800;
  const w = Math.round(MAT.length * pxPerM);
  const h = Math.round(MAT.width * pxPerM);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d")!;
  const X = (x: number) => (x + MAT.length / 2) * pxPerM;
  const Y = (z: number) => (z + MAT.width / 2) * pxPerM;
  const lang = getLang();

  g.fillStyle = "#f3f1ea";
  g.fillRect(0, 0, w, h);

  // 10 cm grid
  g.strokeStyle = "rgba(0,0,0,0.07)";
  g.lineWidth = 2;
  for (let x = 0; x <= w; x += pxPerM * 0.1) {
    g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke();
  }
  for (let y = 0; y <= h; y += pxPerM * 0.1) {
    g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke();
  }

  // Lines for line following
  g.strokeStyle = "#111";
  g.lineJoin = "round";
  for (const line of season.lines ?? []) {
    g.lineWidth = (line.width ?? 0.02) * pxPerM;
    g.beginPath();
    const pts = line.points;
    if (line.round && line.closed && pts.length === 4) {
      const [a, , b2] = [pts[0], pts[1], pts[2]];
      g.roundRect(X(a[0]), Y(a[1]), X(b2[0]) - X(a[0]), Y(b2[1]) - Y(a[1]), line.round * pxPerM);
    } else {
      pts.forEach(([x, z], i) => (i ? g.lineTo(X(x), Y(z)) : g.moveTo(X(x), Y(z))));
      if (line.closed) g.closePath();
    }
    g.stroke();
  }

  // Zones: tinted with a solid border and a name
  const zone = (z: Zone, alpha: string) => {
    const x0 = X(z.x - z.w / 2);
    const y0 = Y(z.z - z.d / 2);
    g.fillStyle = z.color + alpha;
    g.fillRect(x0, y0, z.w * pxPerM, z.d * pxPerM);
    g.strokeStyle = z.color;
    g.lineWidth = 6;
    g.strokeRect(x0 + 3, y0 + 3, z.w * pxPerM - 6, z.d * pxPerM - 6);
    g.fillStyle = z.color;
    g.font = `600 ${0.028 * pxPerM}px system-ui, sans-serif`;
    g.textAlign = "center";
    g.textBaseline = "top";
    g.fillText(lang === "kk" ? z.kk : z.ru, X(z.x), y0 + 0.012 * pxPerM);
  };
  zone(season.homes.left, "2e");
  zone(season.homes.right, "2e");
  for (const z of season.zones) zone(z, "55");

  // Mission numbers
  for (const m of season.missions) {
    if (!m.label) continue;
    const [x, z] = m.label;
    const r = 0.024 * pxPerM;
    g.fillStyle = "#222";
    g.beginPath();
    g.arc(X(x), Y(z), r, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#fff";
    g.font = `700 ${0.02 * pxPerM}px system-ui, sans-serif`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(m.id, X(x), Y(z) + 1);
  }

  g.fillStyle = "rgba(0,0,0,0.3)";
  g.font = `${0.03 * pxPerM}px system-ui, sans-serif`;
  g.textAlign = "center";
  g.textBaseline = "alphabetic";
  g.fillText(lang === "kk" ? season.kk : season.ru, w / 2, 0.06 * pxPerM);

  setMatPixels(c, w, h);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}
