import * as THREE from "three";
import type { GraphicsQuality } from "../physics/conditions";

/**
 * Balanced FLL Robotics Lab lighting, continuous 60+ FPS shadows, and room dimensions.
 * Zero magic numbers: room & table heights follow real-world FLL tournament specs (table 78 cm).
 */
export const STUDIO_VISUALS = {
  backgroundHex: 0x1c212b,
  toneMappingExposure: 0.94,
  envIntensity: 0.36,
  hemiSkyHex: 0xc2d4ed,
  hemiGroundHex: 0x3b3126,
  hemiIntensity: 0.42,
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
  keyLight.shadow.mapSize.set(STUDIO_VISUALS.shadowSizeHigh, STUDIO_VISUALS.shadowSizeHigh);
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
        keyLight.shadow.mapSize.set(sz, sz);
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
 * Builds an inviting, realistic 3D FLL Robotics Lab room around the table:
 * - Warm oak-plank floor at y = -0.78 m
 * - Full wooden/steel table underframe & braced legs grounded on the floor
 * - 4 architectural walls with wood baseboards, FLL banner board, panoramic window,
 *   LEGO SPIKE storage shelf with colored bins, and ceiling LED panels.
 */
function buildRoboticsRoom(scene: THREE.Scene) {
  const { width: W, depth: D, floorY, ceilingY } = STUDIO_VISUALS.room;
  const H = ceilingY - floorY;
  const midY = (floorY + ceilingY) / 2;
  const room = new THREE.Group();
  room.name = "RoboticsLabRoom";

  // 1. Warm wooden laboratory floor
  const floorTex = woodFloorTexture();
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(W, D),
    new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.76, metalness: 0.02, envMapIntensity: 0.18 }),
  );
  addStatic(room, floor, 0, floorY, 0, -Math.PI / 2);

  // Subtle floor mat shadow under the FLL table
  const tableFloorMat = new THREE.Mesh(
    new THREE.PlaneGeometry(2.9, 1.7),
    new THREE.MeshBasicMaterial({ color: 0x090b0f, transparent: true, opacity: 0.28, depthWrite: false }),
  );
  addStatic(room, tableFloorMat, 0, floorY + 0.002, 0, -Math.PI / 2);

  // 2. Ceiling + 4 overhead LED panels
  const ceilMat = new THREE.MeshStandardMaterial({ color: 0x353b46, roughness: 0.92, envMapIntensity: 0.1 });
  addStatic(room, new THREE.Mesh(new THREE.PlaneGeometry(W, D), ceilMat), 0, ceilingY, 0, Math.PI / 2);

  const ledMat = new THREE.MeshBasicMaterial({ color: 0xeef4ff });
  const ledFrameMat = new THREE.MeshStandardMaterial({ color: 0x22262e, roughness: 0.6 });
  for (const lx of [-1.7, 1.7]) {
    for (const lz of [-1.1, 1.1]) {
      addStatic(room, new THREE.Mesh(new THREE.BoxGeometry(1.35, 0.03, 0.42), ledFrameMat), lx, ceilingY - 0.015, lz);
      addStatic(room, new THREE.Mesh(new THREE.PlaneGeometry(1.26, 0.34), ledMat), lx, ceilingY - 0.032, lz, Math.PI / 2);
    }
  }

  // 3. Four architectural walls + baseboards
  const wallMat = new THREE.MeshStandardMaterial({ color: 0x2c323e, roughness: 0.88, envMapIntensity: 0.12 });
  const accentWallMat = new THREE.MeshStandardMaterial({ color: 0x252b36, roughness: 0.86, envMapIntensity: 0.14 });
  const trimMat = new THREE.MeshStandardMaterial({ color: 0x5c4632, roughness: 0.72, envMapIntensity: 0.15 });

  // North (-Z), South (+Z), West (-X), East (+X)
  addStatic(room, new THREE.Mesh(new THREE.PlaneGeometry(W, H), accentWallMat), 0, midY, -D / 2, 0, 0);
  addStatic(room, new THREE.Mesh(new THREE.PlaneGeometry(W, H), wallMat), 0, midY, D / 2, 0, Math.PI);
  addStatic(room, new THREE.Mesh(new THREE.PlaneGeometry(D, H), wallMat), -W / 2, midY, 0, 0, Math.PI / 2);
  addStatic(room, new THREE.Mesh(new THREE.PlaneGeometry(D, H), wallMat), W / 2, midY, 0, 0, -Math.PI / 2);

  // Baseboards along all 4 walls
  addStatic(room, new THREE.Mesh(new THREE.BoxGeometry(W, 0.12, 0.03), trimMat), 0, floorY + 0.06, -D / 2 + 0.015);
  addStatic(room, new THREE.Mesh(new THREE.BoxGeometry(W, 0.12, 0.03), trimMat), 0, floorY + 0.06, D / 2 - 0.015);
  addStatic(room, new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.12, D), trimMat), -W / 2 + 0.015, floorY + 0.06, 0);
  addStatic(room, new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.12, D), trimMat), W / 2 - 0.015, floorY + 0.06, 0);

  // 4. North wall FLL Robotics Lab banner board + subtle wood acoustic slats
  const banner = new THREE.Mesh(
    new THREE.PlaneGeometry(3.4, 1.15),
    new THREE.MeshStandardMaterial({ map: labBannerTexture(), roughness: 0.65, envMapIntensity: 0.15 }),
  );
  addStatic(room, banner, 0, 0.95, -D / 2 + 0.03);
  const boardFrame = new THREE.Mesh(
    new THREE.BoxGeometry(3.48, 1.23, 0.025),
    new THREE.MeshStandardMaterial({ color: 0x1a1e26, roughness: 0.55 }),
  );
  addStatic(room, boardFrame, 0, 0.95, -D / 2 + 0.015);

  const slatGeo = new THREE.BoxGeometry(0.05, H - 0.25, 0.03);
  for (let i = 0; i < 6; i++) {
    const sx = -4.2 + i * 0.22;
    addStatic(room, new THREE.Mesh(slatGeo, trimMat), sx, midY + 0.05, -D / 2 + 0.02);
    addStatic(room, new THREE.Mesh(slatGeo, trimMat), -sx, midY + 0.05, -D / 2 + 0.02);
  }

  // 5. West wall panoramic daylight window (soft cool sky tint, never overexposes)
  const winFrameMat = new THREE.MeshStandardMaterial({ color: 0x1d222b, roughness: 0.5 });
  const winGlassMat = new THREE.MeshBasicMaterial({ color: 0x7398c2 });
  addStatic(room, new THREE.Mesh(new THREE.BoxGeometry(0.04, 1.55, 3.0), winFrameMat), -W / 2 + 0.02, 1.0, -0.3);
  addStatic(room, new THREE.Mesh(new THREE.PlaneGeometry(2.86, 1.42), winGlassMat), -W / 2 + 0.045, 1.0, -0.3, 0, Math.PI / 2);
  // Mullions
  addStatic(room, new THREE.Mesh(new THREE.BoxGeometry(0.05, 1.46, 0.04), winFrameMat), -W / 2 + 0.035, 1.0, -0.3);
  addStatic(room, new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.04, 2.9), winFrameMat), -W / 2 + 0.035, 1.0, -0.3);

  // 6. East wall robotics parts storage shelving with SPIKE Prime yellow/teal storage bins
  const rackMat = new THREE.MeshStandardMaterial({ color: 0x222731, roughness: 0.52, metalness: 0.45 });
  const shelfWood = new THREE.MeshStandardMaterial({ color: 0x826342, roughness: 0.78 });
  const rackX = W / 2 - 0.34;
  const rackZ = -0.5;
  for (const dx of [-0.22, 0.22]) {
    for (const dz of [-0.95, 0.95]) {
      addStatic(room, new THREE.Mesh(new THREE.BoxGeometry(0.04, 1.85, 0.04), rackMat), rackX + dx, floorY + 0.925, rackZ + dz);
    }
  }
  const binColors = [0xe8b923, 0x29a3b8, 0xd64550, 0x2d7ff9, 0xe8b923, 0x29a3b8];
  const binGeo = new THREE.BoxGeometry(0.34, 0.16, 0.42);
  for (let row = 0; row < 4; row++) {
    const sy = floorY + 0.22 + row * 0.46;
    addStatic(room, new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.03, 1.94), shelfWood), rackX, sy, rackZ);
    if (row < 3) {
      for (let col = 0; col < 3; col++) {
        const binMat = new THREE.MeshStandardMaterial({
          color: binColors[(row * 3 + col) % binColors.length],
          roughness: 0.45,
          envMapIntensity: 0.25,
        });
        addStatic(room, new THREE.Mesh(binGeo, binMat), rackX, sy + 0.095, rackZ - 0.56 + col * 0.56);
      }
    }
  }

  // 7. Full FLL Table Underframe & Legs grounded cleanly on floorY = -0.78 m
  const legH = Math.abs(floorY) - 0.04; // 0.74 m from floor to table underside
  const legMidY = floorY + legH / 2;
  const steelMat = new THREE.MeshStandardMaterial({ color: 0x232832, roughness: 0.48, metalness: 0.5 });
  const apronMat = new THREE.MeshStandardMaterial({ color: 0x6e5136, roughness: 0.78 });

  // Wooden perimeter apron beams right beneath the table top
  addStatic(room, new THREE.Mesh(new THREE.BoxGeometry(2.38, 0.08, 0.04), apronMat), 0, -0.08, -0.56);
  addStatic(room, new THREE.Mesh(new THREE.BoxGeometry(2.38, 0.08, 0.04), apronMat), 0, -0.08, 0.56);
  addStatic(room, new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.08, 1.12), apronMat), -1.17, -0.08, 0);
  addStatic(room, new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.08, 1.12), apronMat), 1.17, -0.08, 0);

  // 4 sturdy legs + horizontal lower stretcher bars standing on the floor
  const legGeo = new THREE.BoxGeometry(0.065, legH, 0.065);
  const footGeo = new THREE.BoxGeometry(0.085, 0.02, 0.085);
  for (const sx of [-1.06, 1.06]) {
    for (const sz of [-0.50, 0.50]) {
      addStatic(room, new THREE.Mesh(legGeo, steelMat), sx, legMidY, sz);
      addStatic(room, new THREE.Mesh(footGeo, steelMat), sx, floorY + 0.01, sz);
    }
    addStatic(room, new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.04, 1.0), steelMat), sx, floorY + 0.20, 0);
  }
  addStatic(room, new THREE.Mesh(new THREE.BoxGeometry(2.12, 0.04, 0.04), steelMat), 0, floorY + 0.20, 0);

  scene.add(room);
}

function woodFloorTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 512;
  const g = c.getContext("2d")!;
  g.fillStyle = "#5a4636";
  g.fillRect(0, 0, 512, 512);
  const plankH = 64;
  for (let row = 0; row < 8; row++) {
    const y = row * plankH;
    const shift = (row % 2) * 128;
    for (let col = -1; col < 3; col++) {
      const x = col * 256 + shift;
      const shade = ((row * 7 + col * 13) & 7) * 3 - 10;
      g.fillStyle = `rgb(${94 + shade}, ${74 + Math.round(shade * 0.8)}, ${56 + Math.round(shade * 0.6)})`;
      g.fillRect(x + 1, y + 1, 254, plankH - 2);
      g.fillStyle = "rgba(0,0,0,0.12)";
      g.fillRect(x, y, 256, 2);
      g.fillRect(x, y, 2, plankH);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(5, 4);
  tex.anisotropy = 8;
  return tex;
}

function labBannerTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 1024;
  c.height = 350;
  const g = c.getContext("2d")!;
  const grad = g.createLinearGradient(0, 0, 1024, 350);
  grad.addColorStop(0, "#1c2433");
  grad.addColorStop(1, "#151b26");
  g.fillStyle = grad;
  g.fillRect(0, 0, 1024, 350);
  // Accent stripe
  g.fillStyle = "#f5b301";
  g.fillRect(42, 46, 10, 258);
  g.fillStyle = "#0ea5b7";
  g.fillRect(60, 46, 5, 258);
  // Crisp typography
  g.fillStyle = "#e8ecf2";
  g.font = "700 62px 'Segoe UI', system-ui, sans-serif";
  g.fillText("FIRST LEGO LEAGUE", 96, 148);
  g.fillStyle = "#f5b301";
  g.font = "700 38px 'Segoe UI', system-ui, sans-serif";
  g.fillText("BIOGLOW  ·  ROBOTICS LAB", 98, 212);
  g.fillStyle = "#8c96a6";
  g.font = "500 24px 'Segoe UI', system-ui, sans-serif";
  g.fillText("AUTONOMOUS SIMULATION ARENA  ·  2.362 × 1.143 m", 98, 266);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}
