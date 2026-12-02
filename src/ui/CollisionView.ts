import * as THREE from "three";
import type { PhysicsWorld } from "../physics/PhysicsWorld";

/**
 * Draws the physics engine's actual collision shapes as lines over the scene,
 * so anyone can check that what they see is exactly what collides.
 * While it is on, rendering is not interpolated, so lines and models line up
 * exactly even while moving.
 */
export class CollisionView {
  private readonly lines: THREE.LineSegments;
  private readonly geometry = new THREE.BufferGeometry();
  enabled = false;

  constructor(scene: THREE.Scene, private readonly physics: PhysicsWorld) {
    this.lines = new THREE.LineSegments(
      this.geometry,
      new THREE.LineBasicMaterial({ color: 0x00e676, depthTest: false, transparent: true, opacity: 0.9 }),
    );
    this.lines.renderOrder = 999;
    this.lines.frustumCulled = false;
    this.lines.visible = false;
    scene.add(this.lines);
  }

  toggle() {
    this.enabled = !this.enabled;
    this.lines.visible = this.enabled;
    this.physics.interpolation = !this.enabled;
  }

  update() {
    if (!this.enabled) return;
    const { vertices } = this.physics.world.debugRender();
    this.geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(vertices), 3));
    this.geometry.computeBoundingSphere();
  }
}
