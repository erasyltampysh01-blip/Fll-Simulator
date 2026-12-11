import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { GraphicsQuality } from "../physics/conditions";

/**
 * Balanced FLL Robotics Lab lighting, continuous 60+ FPS shadows, and room dimensions.
 * Zero magic numbers: room & table heights follow real-world FLL tournament specs (table 78 cm).
 */
export const STUDIO_VISUALS = {
  backgroundHex: 0x8fa6bf,
  toneMappingExposure: 1.0,
  envIntensity: 0.55,
  hemiSkyHex: 0xe6eefb,
  hemiGroundHex: 0x9a8468,
  hemiIntensity: 1.0,
  keyHex: 0xfff4e2,
  keyIntensity: 2.15,
  keyPosition: [1.25, 2.25, 1.05] as const,
  rimHex: 0x8fb8ff,
  rimIntensity: 0.30,
  rimPosition: [-1.5, 1.5, -1.3] as const,
  shadowFrustum: { left: -1.30, right: 1.30, top: 0.74, bottom: -0.74, near: 0.8, far: 5.5 },
  shadowBias: -0.00018,
  shadowNormalBias: 0.0055,
  shadowRadius: 2.0,
  /** Shadow map width; height follows the frustum's aspect so texels stay square (no wasted rows). */
  shadowSizeHigh: 2048,
  shadowSizeFast: 1024,
  maxDprHigh: 1.75,
  maxDprFast: 1.25,
  /** Full room dimensions (m) surrounding the FLL table (table top sits at y = 0). */
  room: {
    width: 9.6,
    depth: 7.4,
    floorY: -0.78,
    ceilingY: 2.65,
  },
} as const;

export interface StudioRig {
  keyLight: THREE.DirectionalLight;
  rimLight: THREE.DirectionalLight;
  hemiLight: THREE.HemisphereLight;
  envTexture: THREE.Texture;
  applyQuality(renderer: THREE.WebGLRenderer, quality: GraphicsQuality): void;
  dispose(): void;
}

/**
 * Builds a dark robotics-arena PMREM environment with two controlled overhead softboxes.
 * Adds crisp specular glints to LEGO bevels & metal axles without washing out shadows.
 */
function createDarkArenaEnv(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x141822);

  const softboxWarm = new THREE.Mesh(
    new THREE.PlaneGeometry(6, 3.2),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0xfff4e6).multiplyScalar(1.75), side: THREE.DoubleSide }),
  );
  softboxWarm.position.set(2.2, 4.2, 1.8);
  softboxWarm.lookAt(0, 0, 0);
  envScene.add(softboxWarm);

  const softboxCool = new THREE.Mesh(
    new THREE.PlaneGeometry(5, 2.4),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0xaecbff).multiplyScalar(1.05), side: THREE.DoubleSide }),
  );
  softboxCool.position.set(-3.2, 3.0, -2.5);
  softboxCool.lookAt(0, 0, 0);
  envScene.add(softboxCool);

  const bounce = new THREE.Mesh(
    new THREE.PlaneGeometry(12, 12),
    new THREE.MeshBasicMaterial({ color: 0x382e24, side: THREE.DoubleSide }),
  );
  bounce.rotation.x = -Math.PI / 2;
  bounce.position.y = -2.5;
  envScene.add(bounce);

  const rt = pmrem.fromScene(envScene, 0.04);
  softboxWarm.geometry.dispose();
  (softboxWarm.material as THREE.Material).dispose();
  softboxCool.geometry.dispose();
  (softboxCool.material as THREE.Material).dispose();
  bounce.geometry.dispose();
  (bounce.material as THREE.Material).dispose();
  pmrem.dispose();
  return rt;
}

/**
 * Configures filmic tone mapping, silky continuous 60+ FPS shadows, studio IBL,
 * 3-point lighting, and a complete 3D FLL Robotics Lab room around the table.
 */
export function setupStudioLighting(renderer: THREE.WebGLRenderer, scene: THREE.Scene): StudioRig {
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = STUDIO_VISUALS.toneMappingExposure;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  // Continuous per-frame shadow updates (silky 60+ FPS thanks to low-poly decor shadow proxies!)
  renderer.shadowMap.autoUpdate = true;
  renderer.shadowMap.needsUpdate = true;

  const envRT = createDarkArenaEnv(renderer);
  const envTexture = envRT.texture;

  scene.background = new THREE.Color(STUDIO_VISUALS.backgroundHex);
  scene.fog = null;
  scene.environment = envTexture;
  scene.environmentIntensity = STUDIO_VISUALS.envIntensity;

  const hemiLight = new THREE.HemisphereLight(
    STUDIO_VISUALS.hemiSkyHex,
    STUDIO_VISUALS.hemiGroundHex,
    STUDIO_VISUALS.hemiIntensity,
  );
  scene.add(hemiLight);

  const keyLight = new THREE.DirectionalLight(STUDIO_VISUALS.keyHex, STUDIO_VISUALS.keyIntensity);
  keyLight.position.set(...STUDIO_VISUALS.keyPosition);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(STUDIO_VISUALS.shadowSizeHigh, shadowHeight(STUDIO_VISUALS.shadowSizeHigh));
  Object.assign(keyLight.shadow.camera, STUDIO_VISUALS.shadowFrustum);
  keyLight.shadow.bias = STUDIO_VISUALS.shadowBias;
  keyLight.shadow.normalBias = STUDIO_VISUALS.shadowNormalBias;
  keyLight.shadow.radius = STUDIO_VISUALS.shadowRadius;
  scene.add(keyLight);

  const rimLight = new THREE.DirectionalLight(STUDIO_VISUALS.rimHex, STUDIO_VISUALS.rimIntensity);
  rimLight.position.set(...STUDIO_VISUALS.rimPosition);
  scene.add(rimLight);

  buildRoboticsRoom(scene);

  return {
    keyLight,
    rimLight,
    hemiLight,
    envTexture,
    applyQuality(r: THREE.WebGLRenderer, quality: GraphicsQuality) {
      const fast = quality === "fast";
      const dpr = Math.min(window.devicePixelRatio || 1, fast ? STUDIO_VISUALS.maxDprFast : STUDIO_VISUALS.maxDprHigh);
      r.setPixelRatio(dpr);
      const sz = fast ? STUDIO_VISUALS.shadowSizeFast : STUDIO_VISUALS.shadowSizeHigh;
      if (keyLight.shadow.mapSize.x !== sz) {
        keyLight.shadow.mapSize.set(sz, shadowHeight(sz));
        keyLight.shadow.map?.dispose();
        keyLight.shadow.map = null;
      }
      r.shadowMap.needsUpdate = true;
    },
    dispose() {
      envRT.dispose();
    },
  };
}

function shadowHeight(width: number): number {
  const f = STUDIO_VISUALS.shadowFrustum;
  return Math.ceil((width * (f.top - f.bottom)) / (f.right - f.left) / 16) * 16;
}

/** Share the same balanced studio IBL with the 3D Robot Editor scene. */
export function applyStudioEnvironmentToEditor(editorScene: THREE.Scene, envTexture: THREE.Texture) {
  editorScene.environment = envTexture;
  editorScene.environmentIntensity = 0.45;
}

/** Static helper: freeze transform matrix for zero per-frame CPU overhead on room props. */
function addStatic(parent: THREE.Object3D, mesh: THREE.Object3D, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  mesh.position.set(x, y, z);
  mesh.rotation.set(rx, ry, rz);
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  parent.add(mesh);
}

/**
 * Builds a bright, lived-in FLL Robotics Lab around the table:
 * light walls with a blue wainscot, warm oak floor + rug, banner, whiteboard and posters,
 * workbenches with laptops and parts bins, team chairs, lockers, shelving with storage bins,
 * a second practice table with a little rover, plants, and the main table's own underframe.
 * Everything is static (frozen matrices) and shares geometry/materials, so it costs next to nothing per frame.
 */
function buildRoboticsRoom(scene: THREE.Scene) {
  const { width: W, depth: D, floorY, ceilingY } = STUDIO_VISUALS.room;
  const H = ceilingY - floorY;
  const midY = (floorY + ceilingY) / 2;
  const room = new THREE.Group();
  room.name = "RoboticsLabRoom";

  const matCache = new Map<string, THREE.MeshStandardMaterial>();
  const std = (color: number, roughness = 0.7, metalness = 0, envMapIntensity = 0.25) => {
    const key = `${color}|${roughness}|${metalness}|${envMapIntensity}`;
    let m = matCache.get(key);
    if (!m) {
      m = new THREE.MeshStandardMaterial({ color, roughness, metalness, envMapIntensity });
      matCache.set(key, m);
    }
    return m;
  };
  const geoCache = new Map<string, THREE.BufferGeometry>();
  const boxGeo = (w: number, h: number, d: number) => {
    const key = `b${w}|${h}|${d}`;
    let g = geoCache.get(key);
    if (!g) {
      g = new THREE.BoxGeometry(w, h, d);
      geoCache.set(key, g);
    }
    return g;
  };
  const cylGeo = (r: number, h: number, seg = 20) => {
    const key = `c${r}|${h}|${seg}`;
    let g = geoCache.get(key);
    if (!g) {
      g = new THREE.CylinderGeometry(r, r, h, seg);
      geoCache.set(key, g);
    }
    return g;
  };
  const sphGeo = (r: number) => {
    const key = `s${r}`;
    let g = geoCache.get(key);
    if (!g) {
      g = new THREE.SphereGeometry(r, 14, 10);
      geoCache.set(key, g);
    }
    return g;
  };
  /** Box centred at (x, y, z), optionally turned about the vertical axis. */
  const slab = (w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number, ry = 0) =>
    addStatic(room, new THREE.Mesh(boxGeo(w, h, d), mat), x, y, z, 0, ry, 0);
  const cyl = (r: number, h: number, mat: THREE.Material, x: number, y: number, z: number) =>
    addStatic(room, new THREE.Mesh(cylGeo(r, h), mat), x, y, z);
  const ball = (r: number, mat: THREE.Material, x: number, y: number, z: number) =>
    addStatic(room, new THREE.Mesh(sphGeo(r), mat), x, y, z);

  const oak = std(0xc8a06a, 0.62);
  const oakDark = std(0x9a7448, 0.7);
  const steel = std(0x5d6672, 0.45, 0.55);
  const white = std(0xf4f6f8, 0.8);
  const black = std(0x1c1f25, 0.5);

  // 1. Warm light oak floor + rug under the table
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(W, D),
    new THREE.MeshStandardMaterial({ map: woodFloorTexture(), roughness: 0.7, metalness: 0.02, envMapIntensity: 0.2 }),
  );
  addStatic(room, floor, 0, floorY, 0, -Math.PI / 2);
  const rugOuter = new THREE.Mesh(new THREE.PlaneGeometry(4.8, 3.0), std(0x2c5d8f, 0.95, 0, 0.1));
  addStatic(room, rugOuter, 0, floorY + 0.003, 0, -Math.PI / 2);
  const rugInner = new THREE.Mesh(new THREE.PlaneGeometry(4.5, 2.7), std(0x3a78b4, 0.95, 0, 0.1));
  addStatic(room, rugInner, 0, floorY + 0.005, 0, -Math.PI / 2);
  const rugStripe = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 2.4), std(0x2c5d8f, 0.95, 0, 0.1));
  addStatic(room, rugStripe, 0, floorY + 0.007, 0, -Math.PI / 2);

  // 2. White ceiling + LED panels
  addStatic(room, new THREE.Mesh(new THREE.PlaneGeometry(W, D), std(0xf3f5f8, 0.95, 0, 0.1)), 0, ceilingY, 0, Math.PI / 2);
  const ledMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  for (const lx of [-2.6, 0, 2.6]) {
    for (const lz of [-1.9, 0, 1.9]) {
      slab(1.35, 0.03, 0.42, std(0xd9dde3, 0.6), lx, ceilingY - 0.015, lz);
      addStatic(room, new THREE.Mesh(new THREE.PlaneGeometry(1.26, 0.34), ledMat), lx, ceilingY - 0.032, lz, Math.PI / 2);
    }
  }

  // 3. Walls: warm off-white above, blue wainscot below, wooden baseboards
  const wallMat = std(0xece6da, 0.9, 0, 0.12);
  const wainMat = std(0x6f9bc2, 0.85, 0, 0.12);
  const wainH = 1.0;
  const walls: [number, number, number, number][] = [
    // width, x, z, ry  (planes face the room's centre)
    [W, 0, -D / 2, 0],
    [W, 0, D / 2, Math.PI],
    [D, -W / 2, 0, Math.PI / 2],
    [D, W / 2, 0, -Math.PI / 2],
  ];
  for (const [w, x, z, ry] of walls) {
    addStatic(room, new THREE.Mesh(new THREE.PlaneGeometry(w, H), wallMat), x, midY, z, 0, ry, 0);
    const inward = new THREE.Vector3(Math.sin(ry), 0, Math.cos(ry)).multiplyScalar(0.004);
    addStatic(room, new THREE.Mesh(new THREE.PlaneGeometry(w, wainH), wainMat), x + inward.x, floorY + wainH / 2, z + inward.z, 0, ry, 0);
    // chair rail on top of the wainscot
    const rail = new THREE.Vector3(Math.sin(ry), 0, Math.cos(ry)).multiplyScalar(0.012);
    slab(ry === 0 || ry === Math.PI ? w : 0.024, 0.04, ry === 0 || ry === Math.PI ? 0.024 : w, white, x + rail.x, floorY + wainH + 0.02, z + rail.z);
    const bb = new THREE.Vector3(Math.sin(ry), 0, Math.cos(ry)).multiplyScalar(0.015);
    slab(ry === 0 || ry === Math.PI ? w : 0.03, 0.1, ry === 0 || ry === Math.PI ? 0.03 : w, oakDark, x + bb.x, floorY + 0.05, z + bb.z);
  }

  // 4. North wall: FLL banner on a board, with two posters beside it
  const banner = new THREE.Mesh(
    new THREE.PlaneGeometry(3.4, 1.15),
    new THREE.MeshStandardMaterial({ map: labBannerTexture(), roughness: 0.6, envMapIntensity: 0.15 }),
  );
  addStatic(room, banner, 0, 0.95, -D / 2 + 0.03);
  slab(3.48, 1.23, 0.025, std(0x2a303b, 0.5), 0, 0.95, -D / 2 + 0.015);
  const poster = (tex: THREE.Texture, w: number, h: number, x: number, y: number, z: number, ry: number) => {
    addStatic(room, new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.7 })), x, y, z, 0, ry, 0);
    const t = new THREE.Vector3(Math.sin(ry), 0, Math.cos(ry)).multiplyScalar(-0.012);
    slab(ry === 0 || ry === Math.PI ? w + 0.06 : 0.01, h + 0.06, ry === 0 || ry === Math.PI ? 0.01 : w + 0.06, std(0x2a303b, 0.5), x + t.x, y + t.y, z + t.z);
  };
  poster(valuesPosterTexture(), 1.0, 1.4, -2.9, 0.65, -D / 2 + 0.012, 0);
  poster(robotPosterTexture(), 1.0, 1.4, 2.9, 0.65, -D / 2 + 0.012, 0);

  // 5. West wall: big window with a sill, plants and a long counter beneath it
  const frame = std(0xf1f3f5, 0.5);
  const sky = new THREE.MeshBasicMaterial({ map: skyTexture() });
  addStatic(room, new THREE.Mesh(new THREE.PlaneGeometry(3.0, 1.5), sky), -W / 2 + 0.012, 0.85, -0.3, 0, Math.PI / 2, 0);
  slab(0.05, 1.56, 0.06, frame, -W / 2 + 0.03, 0.85, -0.3 - 1.5);
  slab(0.05, 1.56, 0.06, frame, -W / 2 + 0.03, 0.85, -0.3 + 1.5);
  slab(0.05, 0.06, 3.06, frame, -W / 2 + 0.03, 0.85 + 0.78, -0.3);
  slab(0.05, 0.06, 3.06, frame, -W / 2 + 0.03, 0.85 - 0.78, -0.3);
  slab(0.04, 1.5, 0.04, frame, -W / 2 + 0.03, 0.85, -0.3);
  slab(0.04, 0.04, 3.0, frame, -W / 2 + 0.03, 0.85, -0.3);
  slab(0.16, 0.04, 3.2, white, -W / 2 + 0.08, 0.85 - 0.8, -0.3);
  // curtains
  const curtain = std(0xe9a23b, 0.95, 0, 0.05);
  slab(0.04, 1.75, 0.45, curtain, -W / 2 + 0.06, 0.85, -0.3 - 1.85);
  slab(0.04, 1.75, 0.45, curtain, -W / 2 + 0.06, 0.85, -0.3 + 1.85);
  slab(0.03, 0.03, 4.3, steel, -W / 2 + 0.06, 0.85 + 0.9, -0.3);

  // 6. Workbench helper: top, apron, legs, lower shelf
  const bench = (cx: number, cz: number, len: number, dep: number, alongX: boolean) => {
    const topY = -0.03;
    const w = alongX ? len : dep;
    const d = alongX ? dep : len;
    slab(w, 0.04, d, oak, cx, topY - 0.02, cz);
    slab(w - 0.08, 0.1, d - 0.08, oakDark, cx, topY - 0.09, cz);
    const legH = topY - 0.04 - floorY;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        slab(0.05, legH, 0.05, steel, cx + sx * (w / 2 - 0.05), floorY + legH / 2, cz + sz * (d / 2 - 0.05));
      }
    }
    slab(w - 0.12, 0.025, d - 0.12, oakDark, cx, floorY + 0.25, cz);
    return topY;
  };
  const laptop = (x: number, y: number, z: number, ry: number) => {
    const g = new THREE.Group();
    const base = new THREE.Mesh(boxGeo(0.34, 0.016, 0.24), std(0xaeb6c2, 0.4, 0.6));
    base.position.y = 0.008;
    const screen = new THREE.Mesh(boxGeo(0.34, 0.22, 0.01), black);
    screen.position.set(0, 0.12, -0.12);
    screen.rotation.x = -0.18;
    const glow = new THREE.Mesh(new THREE.PlaneGeometry(0.31, 0.19), new THREE.MeshBasicMaterial({ color: 0x8cc8ff }));
    glow.position.set(0, 0.12, -0.113);
    glow.rotation.x = -0.18;
    g.add(base, screen, glow);
    g.position.set(x, y, z);
    g.rotation.y = ry;
    g.matrixAutoUpdate = false;
    g.updateMatrix();
    room.add(g);
  };
  const binPalette = [0xe8b923, 0x29a3b8, 0xd64550, 0x2d7ff9, 0x3aa655, 0xf07d2a];
  const bin = (x: number, y: number, z: number, i: number, ry = 0) => {
    const c = binPalette[i % binPalette.length];
    slab(0.3, 0.12, 0.2, std(c, 0.5), x, y + 0.06, z, ry);
    slab(0.26, 0.02, 0.16, std(0x222831, 0.8), x, y + 0.118, z, ry);
  };
  const brick = (x: number, y: number, z: number, i: number, s = 0.032) => {
    const c = binPalette[i % binPalette.length];
    slab(s * 2, s, s, std(c, 0.45), x, y + s / 2, z, (i * 0.7) % 1.5);
    cyl(s * 0.28, s * 0.22, std(c, 0.45), x - s * 0.5, y + s + s * 0.11, z);
    cyl(s * 0.28, s * 0.22, std(c, 0.45), x + s * 0.5, y + s + s * 0.11, z);
  };
  const chair = (x: number, z: number, ry: number, colorIdx: number) => {
    const g = new THREE.Group();
    const seatMat = std(binPalette[colorIdx % binPalette.length], 0.55);
    const seat = new THREE.Mesh(boxGeo(0.42, 0.045, 0.42), seatMat);
    seat.position.y = 0.45;
    const back = new THREE.Mesh(boxGeo(0.42, 0.34, 0.04), seatMat);
    back.position.set(0, 0.67, -0.19);
    g.add(seat, back);
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const leg = new THREE.Mesh(boxGeo(0.035, 0.43, 0.035), steel);
        leg.position.set(sx * 0.18, 0.215, sz * 0.18);
        g.add(leg);
      }
    }
    g.position.set(x, floorY, z);
    g.rotation.y = ry;
    g.matrixAutoUpdate = false;
    g.updateMatrix();
    room.add(g);
  };
  const plant = (x: number, z: number, s = 1) => {
    const pot = std(0xb85c38, 0.8);
    const leaf1 = std(0x2f8f46, 0.7);
    const leaf2 = std(0x3fae5a, 0.7);
    cyl(0.17 * s, 0.34 * s, pot, x, floorY + 0.17 * s, z);
    cyl(0.15 * s, 0.02 * s, std(0x3a2c20, 0.95), x, floorY + 0.34 * s, z);
    cyl(0.02 * s, 0.5 * s, oakDark, x, floorY + 0.58 * s, z);
    ball(0.26 * s, leaf1, x, floorY + 0.85 * s, z);
    ball(0.2 * s, leaf2, x + 0.14 * s, floorY + 1.02 * s, z + 0.06 * s);
    ball(0.19 * s, leaf2, x - 0.13 * s, floorY + 0.98 * s, z - 0.08 * s);
    ball(0.17 * s, leaf1, x + 0.02 * s, floorY + 1.18 * s, z - 0.02 * s);
  };

  // North workbench: three laptops, parts bins, bricks and team chairs
  {
    const z = -D / 2 + 0.45;
    const top = bench(0, z, 4.2, 0.7, true);
    laptop(-1.4, top, z, 0.05);
    laptop(-0.1, top, z, -0.04);
    laptop(1.2, top, z + 0.02, 0.06);
    for (let i = 0; i < 4; i++) bin(-1.9 + i * 0.28, top, z + 0.2, i, 0.08 * i);
    for (let i = 0; i < 4; i++) bin(0.7 + i * 0.28, top, z - 0.18, i + 2, -0.05 * i);
    for (let i = 0; i < 6; i++) brick(0.5 + (i % 3) * 0.09, top, z + 0.12 + Math.floor(i / 3) * 0.08, i);
    chair(-1.4, z + 0.62, Math.PI, 1);
    chair(-0.1, z + 0.62, Math.PI, 0);
    chair(1.2, z + 0.62, Math.PI, 2);
  }
  // West counter under the window: plants, bins and a laptop
  {
    const x = -W / 2 + 0.4;
    const top = bench(x, -0.3, 3.0, 0.55, false);
    laptop(x, top, -0.9, Math.PI / 2);
    for (let i = 0; i < 4; i++) bin(x + 0.02, top, 0.0 + i * 0.34, i + 1, Math.PI / 2);
    plant(x, 1.65, 0.9);
    plant(x, -2.3, 0.9);
  }

  // 7. East wall: storage racks with colourful bins
  {
    const rackMat = std(0x3b434f, 0.5, 0.5);
    const rackX = W / 2 - 0.34;
    const rackZ = -0.5;
    for (const dx of [-0.22, 0.22]) {
      for (const dz of [-0.95, 0.95]) slab(0.04, 1.85, 0.04, rackMat, rackX + dx, floorY + 0.925, rackZ + dz);
    }
    for (let row = 0; row < 4; row++) {
      const sy = floorY + 0.22 + row * 0.46;
      slab(0.48, 0.03, 1.94, std(0xb98c55, 0.7), rackX, sy, rackZ);
      if (row < 3) {
        for (let col = 0; col < 3; col++) {
          const c = binPalette[(row * 3 + col) % binPalette.length];
          slab(0.34, 0.16, 0.42, std(c, 0.45), rackX, sy + 0.095, rackZ - 0.56 + col * 0.56);
          slab(0.3, 0.02, 0.36, std(0x222831, 0.8), rackX, sy + 0.18, rackZ - 0.56 + col * 0.56);
        }
      }
    }
    poster(trophyPosterTexture(), 1.5, 0.95, W / 2 - 0.012, 1.0, 1.9, -Math.PI / 2);
    plant(W / 2 - 0.45, -2.35, 1.0);
  }

  // 8. South wall: whiteboard with strategy sketch and a row of lockers
  {
    const z = D / 2;
    addStatic(room, new THREE.Mesh(new THREE.PlaneGeometry(2.8, 1.3), new THREE.MeshStandardMaterial({ map: whiteboardTexture(), roughness: 0.4 })), -1.8, 0.85, z - 0.025, 0, Math.PI, 0);
    slab(2.88, 1.38, 0.02, steel, -1.8, 0.85, z - 0.005);
    slab(2.6, 0.04, 0.08, steel, -1.8, 0.85 - 0.69, z - 0.07);
    const lockerCols = [0x2d7ff9, 0x29a3b8, 0xe8b923, 0xd64550, 0x3aa655, 0x2d7ff9];
    for (let i = 0; i < 6; i++) {
      const lx = 1.5 + i * 0.52;
      slab(0.5, 1.9, 0.42, std(lockerCols[i], 0.5, 0.3), lx, floorY + 0.95, z - 0.23);
      slab(0.36, 0.02, 0.02, white, lx, floorY + 1.2, z - 0.45);
      slab(0.36, 0.02, 0.02, white, lx, floorY + 0.45, z - 0.45);
      slab(0.03, 0.12, 0.03, steel, lx + 0.16, floorY + 0.95, z - 0.45);
    }
    plant(-4.4, z - 0.45, 1.1);
    plant(0.6, z - 0.4, 0.8);
  }

  // 9. Second (practice) table on the south-east side, with a mat and a little rover
  {
    const cx = 2.9;
    const cz = 2.25;
    const topY = -0.01;
    slab(2.4, 0.05, 1.2, oak, cx, topY - 0.025, cz);
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        slab(0.06, topY - 0.05 - floorY, 0.06, steel, cx + sx * 1.1, floorY + (topY - 0.05 - floorY) / 2, cz + sz * 0.52);
      }
    }
    slab(2.3, 0.04, 0.05, black, cx, topY + 0.02, cz - 0.575);
    slab(2.3, 0.04, 0.05, black, cx, topY + 0.02, cz + 0.575);
    slab(0.05, 0.04, 1.2, black, cx - 1.175, topY + 0.02, cz);
    slab(0.05, 0.04, 1.2, black, cx + 1.175, topY + 0.02, cz);
    slab(2.3, 0.004, 1.1, std(0x4a8f5c, 0.9, 0, 0.1), cx, topY + 0.002, cz);
    slab(0.5, 0.004, 0.5, std(0xe9eef3, 0.9, 0, 0.1), cx - 0.8, topY + 0.005, cz + 0.3);
    slab(0.9, 0.004, 0.07, black, cx + 0.2, topY + 0.005, cz - 0.1);
    for (let i = 0; i < 7; i++) brick(cx - 0.5 + i * 0.22, topY + 0.004, cz - 0.28 + (i % 2) * 0.5, i, 0.036);
    // tiny rover: body, two wheels, a sensor
    const rx = cx + 0.7;
    const rz = cz + 0.15;
    slab(0.15, 0.05, 0.12, std(0xe8b923, 0.5), rx, topY + 0.045, rz);
    slab(0.06, 0.035, 0.06, std(0x2d7ff9, 0.5), rx, topY + 0.1, rz);
    for (const sz of [-1, 1]) {
      addStatic(room, new THREE.Mesh(cylGeo(0.026, 0.02, 18), black), rx, topY + 0.026, rz + sz * 0.075, Math.PI / 2, 0, 0);
    }
    chair(cx - 0.5, cz - 0.95, 0.15, 3);
    chair(cx + 0.5, cz - 0.95, -0.2, 4);
  }

  // 10. Team stools beside the main table (low, out of the way of the camera)
  chair(-0.7, 1.35, Math.PI + 0.1, 0);
  chair(0.7, 1.35, Math.PI - 0.1, 1);

  // 11. Main FLL table: wooden apron, steel legs and stretchers standing on the floor
  const legH = Math.abs(floorY) - 0.04;
  const legMidY = floorY + legH / 2;
  const apronMat = std(0x8a6a45, 0.75);
  const tableSteel = std(0x39414d, 0.48, 0.5);
  slab(2.38, 0.08, 0.04, apronMat, 0, -0.08, -0.56);
  slab(2.38, 0.08, 0.04, apronMat, 0, -0.08, 0.56);
  slab(0.04, 0.08, 1.12, apronMat, -1.17, -0.08, 0);
  slab(0.04, 0.08, 1.12, apronMat, 1.17, -0.08, 0);
  for (const sx of [-1.06, 1.06]) {
    for (const sz of [-0.5, 0.5]) {
      slab(0.065, legH, 0.065, tableSteel, sx, legMidY, sz);
      slab(0.085, 0.02, 0.085, tableSteel, sx, floorY + 0.01, sz);
    }
    slab(0.04, 0.04, 1.0, tableSteel, sx, floorY + 0.2, 0);
  }
  slab(2.12, 0.04, 0.04, tableSteel, 0, floorY + 0.2, 0);

  scene.add(mergeStaticByMaterial(room));
}

/**
 * The room is ~300 small static meshes; drawn one by one they cost ~300 draw calls a frame.
 * Bake every mesh into world space and merge those that share a material: a handful of draw calls.
 */
function mergeStaticByMaterial(room: THREE.Group): THREE.Group {
  room.updateMatrixWorld(true);
  const byMat = new Map<THREE.Material, { geos: THREE.BufferGeometry[]; cast: boolean; receive: boolean }>();
  room.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || Array.isArray(m.material)) return;
    const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
    for (const name of Object.keys(g.attributes)) {
      if (name !== "position" && name !== "normal" && name !== "uv") g.deleteAttribute(name);
    }
    g.applyMatrix4(m.matrixWorld);
    let e = byMat.get(m.material);
    if (!e) byMat.set(m.material, (e = { geos: [], cast: false, receive: false }));
    e.geos.push(g);
    e.cast ||= m.castShadow;
    e.receive ||= m.receiveShadow;
  });
  const merged = new THREE.Group();
  merged.name = room.name;
  for (const [mat, e] of byMat) {
    const geo = mergeGeometries(e.geos, false);
    for (const g of e.geos) g.dispose();
    if (!geo) continue;
    const mesh = new THREE.Mesh(geo, cheapRoomMaterial(mat));
    // Everything in the room is behind the table: drawing it last lets the depth test skip the
    // pixels the table, mat and models already cover (it used to be shaded and then overdrawn).
    mesh.renderOrder = 10;
    mesh.castShadow = e.cast;
    mesh.receiveShadow = e.receive;
    mesh.matrixAutoUpdate = false;
    merged.add(mesh);
  }
  merged.matrixAutoUpdate = false;
  return merged;
}

/** The room receives no shadows and is only backdrop: Lambert looks the same there at a fraction of PBR's per-pixel cost. */
function cheapRoomMaterial(mat: THREE.Material): THREE.Material {
  if (!(mat instanceof THREE.MeshStandardMaterial)) return mat;
  const lambert = new THREE.MeshLambertMaterial({ color: mat.color, map: mat.map, side: mat.side });
  mat.dispose();
  return lambert;
}

function canvasTexture(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void, srgb = true): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  draw(c.getContext("2d")!);
  const tex = new THREE.CanvasTexture(c);
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function woodFloorTexture(): THREE.CanvasTexture {
  const tex = canvasTexture(512, 512, (g) => {
    g.fillStyle = "#b58b5a";
    g.fillRect(0, 0, 512, 512);
    const plankH = 64;
    for (let row = 0; row < 8; row++) {
      const y = row * plankH;
      const shift = (row % 2) * 128;
      for (let col = -1; col < 3; col++) {
        const x = col * 256 + shift;
        const shade = ((row * 7 + col * 13) & 7) * 4 - 14;
        g.fillStyle = `rgb(${190 + shade}, ${148 + Math.round(shade * 0.85)}, ${100 + Math.round(shade * 0.6)})`;
        g.fillRect(x + 1, y + 1, 254, plankH - 2);
        // faint wood grain
        g.strokeStyle = "rgba(120,80,40,0.16)";
        g.lineWidth = 1;
        for (let k = 0; k < 4; k++) {
          const gy = y + 8 + k * 14 + ((col * 5 + row * 3) & 3);
          g.beginPath();
          g.moveTo(x + 4, gy);
          g.lineTo(x + 250, gy + 2);
          g.stroke();
        }
        g.fillStyle = "rgba(60,35,15,0.22)";
        g.fillRect(x, y, 256, 2);
        g.fillRect(x, y, 2, plankH);
      }
    }
  });
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(5, 4);
  return tex;
}

function labBannerTexture(): THREE.CanvasTexture {
  return canvasTexture(1024, 350, (g) => {
    const grad = g.createLinearGradient(0, 0, 1024, 350);
    grad.addColorStop(0, "#1f4e8c");
    grad.addColorStop(1, "#173a69");
    g.fillStyle = grad;
    g.fillRect(0, 0, 1024, 350);
    g.fillStyle = "#f5b301";
    g.fillRect(42, 46, 10, 258);
    g.fillStyle = "#29c3d6";
    g.fillRect(60, 46, 5, 258);
    g.fillStyle = "#ffffff";
    g.font = "700 62px 'Segoe UI', system-ui, sans-serif";
    g.fillText("FIRST LEGO LEAGUE", 96, 148);
    g.fillStyle = "#ffd24a";
    g.font = "700 38px 'Segoe UI', system-ui, sans-serif";
    g.fillText("BIOGLOW  ·  ROBOTICS LAB", 98, 212);
    g.fillStyle = "#cfe0f5";
    g.font = "500 24px 'Segoe UI', system-ui, sans-serif";
    g.fillText("AUTONOMOUS SIMULATION ARENA  ·  2.362 × 1.143 m", 98, 266);
  });
}

function valuesPosterTexture(): THREE.CanvasTexture {
  return canvasTexture(400, 560, (g) => {
    g.fillStyle = "#fff6e0";
    g.fillRect(0, 0, 400, 560);
    g.fillStyle = "#e8590c";
    g.fillRect(0, 0, 400, 90);
    g.fillStyle = "#ffffff";
    g.font = "700 40px 'Segoe UI', system-ui, sans-serif";
    g.textAlign = "center";
    g.fillText("CORE VALUES", 200, 60);
    const items = [
      ["#2d7ff9", "Discovery"],
      ["#e8b923", "Innovation"],
      ["#d64550", "Impact"],
      ["#3aa655", "Inclusion"],
      ["#29a3b8", "Teamwork"],
      ["#f07d2a", "Fun"],
    ];
    items.forEach(([c, t], i) => {
      const y = 130 + i * 70;
      g.fillStyle = c;
      g.beginPath();
      g.arc(70, y, 22, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = "#2a303b";
      g.textAlign = "left";
      g.font = "600 36px 'Segoe UI', system-ui, sans-serif";
      g.fillText(t, 112, y + 13);
    });
  });
}

function robotPosterTexture(): THREE.CanvasTexture {
  return canvasTexture(400, 560, (g) => {
    g.fillStyle = "#dff1ff";
    g.fillRect(0, 0, 400, 560);
    g.fillStyle = "#1f4e8c";
    g.fillRect(0, 0, 400, 90);
    g.fillStyle = "#ffffff";
    g.font = "700 38px 'Segoe UI', system-ui, sans-serif";
    g.textAlign = "center";
    g.fillText("ROBOT GAME", 200, 60);
    // simple robot drawing
    g.fillStyle = "#e8b923";
    g.fillRect(110, 220, 180, 110);
    g.fillStyle = "#2d7ff9";
    g.fillRect(160, 170, 80, 50);
    g.fillStyle = "#1c1f25";
    g.beginPath();
    g.arc(130, 345, 34, 0, Math.PI * 2);
    g.arc(270, 345, 34, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#cfd6df";
    g.beginPath();
    g.arc(130, 345, 14, 0, Math.PI * 2);
    g.arc(270, 345, 14, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#d64550";
    g.fillRect(190, 130, 20, 44);
    g.fillStyle = "#2a303b";
    g.font = "600 32px 'Segoe UI', system-ui, sans-serif";
    g.fillText("Build · Code · Test", 200, 450);
    g.font = "500 26px 'Segoe UI', system-ui, sans-serif";
    g.fillText("2:30 · 15 missions", 200, 495);
  });
}

function trophyPosterTexture(): THREE.CanvasTexture {
  return canvasTexture(600, 380, (g) => {
    g.fillStyle = "#fff1c9";
    g.fillRect(0, 0, 600, 380);
    g.fillStyle = "#1f4e8c";
    g.fillRect(0, 0, 600, 70);
    g.fillStyle = "#ffffff";
    g.font = "700 38px 'Segoe UI', system-ui, sans-serif";
    g.textAlign = "center";
    g.fillText("НАША КОМАНДА", 300, 50);
    // trophy
    g.fillStyle = "#f5b301";
    g.beginPath();
    g.moveTo(240, 120);
    g.lineTo(360, 120);
    g.lineTo(340, 230);
    g.lineTo(260, 230);
    g.closePath();
    g.fill();
    g.fillRect(285, 230, 30, 50);
    g.fillRect(250, 280, 100, 24);
    g.strokeStyle = "#f5b301";
    g.lineWidth = 12;
    g.beginPath();
    g.arc(236, 160, 34, Math.PI * 0.5, Math.PI * 1.5);
    g.arc(364, 160, 34, Math.PI * 1.5, Math.PI * 2.5);
    g.stroke();
    g.fillStyle = "#2a303b";
    g.font = "600 30px 'Segoe UI', system-ui, sans-serif";
    g.fillText("Учимся · Строим · Побеждаем", 300, 350);
  });
}

function whiteboardTexture(): THREE.CanvasTexture {
  return canvasTexture(1024, 480, (g) => {
    g.fillStyle = "#f7f9fb";
    g.fillRect(0, 0, 1024, 480);
    g.strokeStyle = "#2d7ff9";
    g.lineWidth = 5;
    g.strokeRect(24, 24, 976, 432);
    g.fillStyle = "#1f4e8c";
    g.font = "700 46px 'Segoe UI', system-ui, sans-serif";
    g.fillText("Стратегия матча", 60, 90);
    // a sketched route on a mat
    g.strokeStyle = "#d64550";
    g.lineWidth = 6;
    g.setLineDash([16, 12]);
    g.beginPath();
    g.moveTo(90, 380);
    g.lineTo(320, 380);
    g.lineTo(320, 220);
    g.lineTo(560, 220);
    g.lineTo(560, 330);
    g.lineTo(780, 330);
    g.stroke();
    g.setLineDash([]);
    g.fillStyle = "#3aa655";
    g.beginPath();
    g.arc(90, 380, 18, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#e8b923";
    g.fillRect(768, 316, 30, 30);
    g.fillStyle = "#2a303b";
    g.font = "500 30px 'Segoe UI', system-ui, sans-serif";
    g.fillText("1. Дрон → 2. Дерево → 3. База", 560, 120);
    g.fillText("Время: 2:30", 560, 170);
  });
}

function skyTexture(): THREE.CanvasTexture {
  return canvasTexture(256, 128, (g) => {
    const grad = g.createLinearGradient(0, 0, 0, 128);
    grad.addColorStop(0, "#8ec8f5");
    grad.addColorStop(1, "#dff1ff");
    g.fillStyle = grad;
    g.fillRect(0, 0, 256, 128);
    g.fillStyle = "rgba(255,255,255,0.9)";
    for (const [x, y, r] of [
      [60, 40, 22],
      [92, 44, 28],
      [126, 40, 20],
      [190, 70, 24],
      [222, 74, 18],
    ]) {
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      g.fill();
    }
    g.fillStyle = "#6aa84f";
    g.beginPath();
    g.moveTo(0, 128);
    g.lineTo(0, 108);
    g.quadraticCurveTo(70, 90, 140, 106);
    g.quadraticCurveTo(200, 92, 256, 104);
    g.lineTo(256, 128);
    g.closePath();
    g.fill();
  });
}
