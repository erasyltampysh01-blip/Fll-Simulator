import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { Pose } from "../robot/DriveSim";

export type CameraMode = "orbit" | "top" | "follow";
export const CAMERA_MODES: CameraMode[] = ["orbit", "top", "follow"];

export class CameraRig {
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  mode: CameraMode = "orbit";

  constructor(canvas: HTMLCanvasElement) {
    this.camera = new THREE.PerspectiveCamera(45, 1, 0.01, 50);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.maxPolarAngle = Math.PI / 2 - 0.05;
    this.controls.minDistance = 0.2;
    this.controls.maxDistance = 6;
    this.setMode("orbit");
  }

  setMode(mode: CameraMode) {
    this.mode = mode;
    this.controls.enabled = mode !== "follow";
    if (mode === "orbit") {
      this.camera.position.set(0, 1.6, 1.9);
      this.controls.target.set(0, 0, 0);
      this.controls.enableRotate = true;
    } else if (mode === "top") {
      this.camera.position.set(0, 2.6, 0.001);
      this.controls.target.set(0, 0, 0);
      this.controls.enableRotate = false;
    }
    this.controls.update();
  }

  cycle() {
    const i = CAMERA_MODES.indexOf(this.mode);
    this.setMode(CAMERA_MODES[(i + 1) % CAMERA_MODES.length]);
  }

  update(robot: Pose) {
    if (this.mode === "follow") {
      const back = 0.45;
      const tx = robot.x - Math.cos(robot.theta) * back;
      const tz = robot.z + Math.sin(robot.theta) * back;
      this.camera.position.lerp(new THREE.Vector3(tx, 0.3, tz), 0.12);
      this.camera.lookAt(robot.x + Math.cos(robot.theta) * 0.2, 0.03, robot.z - Math.sin(robot.theta) * 0.2);
    } else {
      this.controls.update();
    }
  }

  resize(w: number, h: number) {
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }
}
