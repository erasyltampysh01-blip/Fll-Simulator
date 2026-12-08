import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { Pose } from "../robot/DriveSim";

export type CameraMode = "orbit" | "top" | "follow";
export const CAMERA_MODES: CameraMode[] = ["orbit", "top", "follow"];

/** Frame-rate independent exponential smoothing constants for silky camera tracking. */
const CAMERA_SMOOTH = {
  /** OrbitControls damping factor (silky inertia on mouse drag/zoom). */
  orbitDamping: 0.08,
  /** Follow camera position convergence rate (1/s). */
  followPosLambda: 8.5,
  /** Follow camera lookAt target convergence rate (1/s) — eliminates micro-vibration shake! */
  followLookLambda: 12.0,
} as const;

export class CameraRig {
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  mode: CameraMode = "orbit";
  private readonly desiredPos = new THREE.Vector3();
  private readonly desiredLook = new THREE.Vector3();
  private readonly smoothLook = new THREE.Vector3();
  private followInit = false;

  constructor(canvas: HTMLCanvasElement) {
    this.camera = new THREE.PerspectiveCamera(45, 1, 0.01, 50);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = CAMERA_SMOOTH.orbitDamping;
    this.controls.maxPolarAngle = Math.PI / 2 - 0.05;
    this.controls.minDistance = 0.2;
    this.controls.maxDistance = 6;
    this.setMode("orbit");
  }

  setMode(mode: CameraMode) {
    this.mode = mode;
    this.controls.enabled = mode !== "follow";
    this.followInit = false;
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

  /** Frame-rate independent smooth update (zero per-frame allocations). */
  update(robot: Pose, dt = 1 / 60) {
    if (this.mode === "follow") {
      const back = 0.45;
      const cosT = Math.cos(robot.theta);
      const sinT = Math.sin(robot.theta);
      this.desiredPos.set(robot.x - cosT * back, 0.30, robot.z + sinT * back);
      this.desiredLook.set(robot.x + cosT * 0.20, 0.03, robot.z - sinT * 0.20);
      if (!this.followInit) {
        this.camera.position.copy(this.desiredPos);
        this.smoothLook.copy(this.desiredLook);
        this.followInit = true;
      } else {
        const aPos = 1 - Math.exp(-CAMERA_SMOOTH.followPosLambda * dt);
        const aLook = 1 - Math.exp(-CAMERA_SMOOTH.followLookLambda * dt);
        this.camera.position.lerp(this.desiredPos, aPos);
        this.smoothLook.lerp(this.desiredLook, aLook);
      }
      this.camera.lookAt(this.smoothLook);
    } else {
      this.controls.update();
    }
  }

  resize(w: number, h: number) {
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }
}
