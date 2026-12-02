import * as THREE from "three";
import { PartLibrary } from "../parts/PartLibrary";

const SIZE = 112;

/** Small pictures of parts for the palette, rendered once in a separate offscreen canvas. */
export class Thumbnailer {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(30, 1, 0.001, 10);
  private readonly urls = new Map<string, string>();
  private running: Promise<void> | null = null;

  constructor() {
    const canvas = document.createElement("canvas");
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(SIZE, SIZE, false);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x555566, 1.9));
    const key = new THREE.DirectionalLight(0xffffff, 1.6);
    key.position.set(1, 2, 1.5);
    this.scene.add(key);
  }

  cached(id: string) {
    return this.urls.get(id);
  }

  /** Render every missing thumbnail one by one, calling `done` as each one is ready. */
  renderAll(ids: string[], done: (id: string, url: string) => void): Promise<void> {
    const run = async () => {
      for (const id of ids) {
        const have = this.urls.get(id);
        if (have) {
          done(id, have);
          continue;
        }
        try {
          await PartLibrary.load(id);
        } catch {
          continue;
        }
        const url = this.render(id);
        this.urls.set(id, url);
        done(id, url);
        // Keep the page responsive while the palette fills in.
        await new Promise((r) => setTimeout(r, 0));
      }
    };
    this.running = (this.running ?? Promise.resolve()).then(run);
    return this.running;
  }

  private render(id: string): string {
    const obj = PartLibrary.instantiate(id, PartLibrary.part(id).color);
    const box = PartLibrary.localBox(id);
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    this.scene.add(obj);
    const dir = new THREE.Vector3(1, 0.85, 1.25).normalize();
    const dist = sphere.radius / Math.sin(THREE.MathUtils.degToRad(this.camera.fov / 2)) * 1.02;
    this.camera.position.copy(sphere.center).addScaledVector(dir, dist);
    this.camera.near = dist / 50;
    this.camera.far = dist * 4;
    this.camera.updateProjectionMatrix();
    this.camera.lookAt(sphere.center);
    this.renderer.render(this.scene, this.camera);
    const url = this.renderer.domElement.toDataURL("image/png");
    this.scene.remove(obj);
    return url;
  }
}
