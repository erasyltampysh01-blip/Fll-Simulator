import * as THREE from "three";
import { MAT, TABLE_MARGIN, WALL } from "./dimensions";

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
export function buildField(scene: THREE.Scene): { mat: THREE.Mesh } {
  // Table top
  const table = new THREE.Mesh(
    new THREE.BoxGeometry(MAT.length + TABLE_MARGIN * 2, 0.04, MAT.width + TABLE_MARGIN * 2),
    new THREE.MeshStandardMaterial({ color: 0x8a6a48, roughness: 0.9 }),
  );
  table.position.y = -0.0205;
  table.receiveShadow = true;
  scene.add(table);

  // Mat
  const matMaterial = new THREE.MeshStandardMaterial({ roughness: 0.95, map: placeholderMatTexture() });
  const mat = new THREE.Mesh(new THREE.PlaneGeometry(MAT.length, MAT.width), matMaterial);
  mat.rotation.x = -Math.PI / 2;
  mat.position.y = 0; // exactly the physics floor
  mat.receiveShadow = true;
  scene.add(mat);
  tryLoadMatImage(matMaterial);

  // Border walls
  const wallMat = new THREE.MeshStandardMaterial({ color: 0x2b2b2b, roughness: 0.8 });
  for (const w of wallBoxes()) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w.sx, w.sy, w.sz), wallMat);
    mesh.position.set(w.x, w.y, w.z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    scene.add(mesh);
  }

  return { mat };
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

/** Neutral stand-in mat until the real season mat image is dropped into public/. */
function placeholderMatTexture(): THREE.Texture {
  const pxPerM = 800;
  const w = Math.round(MAT.length * pxPerM);
  const h = Math.round(MAT.width * pxPerM);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d")!;

  g.fillStyle = "#f3f1ea";
  g.fillRect(0, 0, w, h);

  // 10 cm grid
  g.strokeStyle = "rgba(0,0,0,0.08)";
  g.lineWidth = 2;
  for (let x = 0; x <= w; x += pxPerM * 0.1) {
    g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke();
  }
  for (let y = 0; y <= h; y += pxPerM * 0.1) {
    g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke();
  }

  // Launch areas in both bottom corners
  const homeW = 0.4 * pxPerM;
  const homeH = 0.6 * pxPerM;
  g.fillStyle = "rgba(59,111,245,0.18)";
  g.fillRect(0, h - homeH, homeW, homeH);
  g.fillStyle = "rgba(245,80,59,0.18)";
  g.fillRect(w - homeW, h - homeH, homeW, homeH);
  g.strokeStyle = "#222";
  g.lineWidth = 6;
  g.strokeRect(3, h - homeH, homeW, homeH - 3);
  g.strokeRect(w - homeW - 3, h - homeH, homeW, homeH - 3);

  // A black line loop for line-following tests later
  g.strokeStyle = "#111";
  g.lineWidth = 0.02 * pxPerM;
  g.beginPath();
  g.roundRect(0.6 * pxPerM, 0.25 * pxPerM, w - 1.2 * pxPerM, h - 0.55 * pxPerM, 0.15 * pxPerM);
  g.stroke();

  // Colored squares for the color sensor
  const sq = 0.08 * pxPerM;
  const colors = ["#d62828", "#2a9d3f", "#1d4ed8", "#f2c200"];
  colors.forEach((col, i) => {
    g.fillStyle = col;
    g.fillRect(w / 2 - 2 * sq - 30 + i * (sq + 20), h / 2 - sq / 2, sq, sq);
  });

  g.fillStyle = "rgba(0,0,0,0.35)";
  g.font = `${0.035 * pxPerM}px system-ui, sans-serif`;
  g.textAlign = "center";
  g.fillText("Временный коврик — положите картинку сезона в public/mat.png", w / 2, 0.15 * pxPerM);

  setMatPixels(c, w, h);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}
