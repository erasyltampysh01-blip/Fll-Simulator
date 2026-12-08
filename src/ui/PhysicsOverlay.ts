import * as THREE from "three";
import type { Robot } from "../robot/Robot";
import type { RobotSensors } from "../robot/Sensors";

const FORCE_ARROW_SCALE = 0.015; // meters per Newton
const MAX_ARROW_LEN = 0.16;

/**
 * 3D X-Ray Physics Inspector Overlay:
 * - Contact normal load arrows (cyan) & traction/slip vectors (emerald = grip, crimson = Pacejka spin-out)
 * - Exact 3D Center of Mass sphere + vertical plumb line onto the mat
 * - Live ground support polygon connecting all grounded wheels/casters (tipping margin!)
 * - Ultrasonic / Color sensor projection rays
 */
export class PhysicsOverlay {
  enabled = false;
  readonly group = new THREE.Group();
  private readonly comSphere: THREE.Mesh;
  private readonly comPlumb: THREE.Line;
  private readonly plumbPos = new Float32Array(6);
  private readonly supportPoly: THREE.LineLoop;
  private readonly supportPos = new Float32Array(24);
  private readonly forceLines: THREE.LineSegments;
  private readonly forcePos = new Float32Array(128 * 3);
  private readonly forceCol = new Float32Array(128 * 3);
  private readonly colorNormal = new THREE.Color(0x38bdf8);
  private readonly colorGrip = new THREE.Color(0x22c55e);
  private readonly colorSlip = new THREE.Color(0xef4444);
  private readonly colorSensor = new THREE.Color(0xf5b301);

  constructor(scene: THREE.Scene) {
    this.group.name = "PhysicsXRayOverlay";
    this.group.visible = false;

    this.comSphere = new THREE.Mesh(
      new THREE.SphereGeometry(0.009, 16, 12),
      new THREE.MeshBasicMaterial({ color: 0xf97316, depthTest: false }),
    );
    this.comSphere.renderOrder = 20;

    const plumbGeo = new THREE.BufferGeometry();
    plumbGeo.setAttribute("position", new THREE.BufferAttribute(this.plumbPos, 3));
    this.comPlumb = new THREE.Line(
      plumbGeo,
      new THREE.LineBasicMaterial({ color: 0xf97316, depthTest: false, transparent: true, opacity: 0.9 }),
    );
    this.comPlumb.renderOrder = 19;

    const polyGeo = new THREE.BufferGeometry();
    polyGeo.setAttribute("position", new THREE.BufferAttribute(this.supportPos, 3));
    polyGeo.setDrawRange(0, 0);
    this.supportPoly = new THREE.LineLoop(
      polyGeo,
      new THREE.LineBasicMaterial({ color: 0x38bdf8, depthTest: false, transparent: true, opacity: 0.75 }),
    );
    this.supportPoly.renderOrder = 18;

    const forceGeo = new THREE.BufferGeometry();
    forceGeo.setAttribute("position", new THREE.BufferAttribute(this.forcePos, 3));
    forceGeo.setAttribute("color", new THREE.BufferAttribute(this.forceCol, 3));
    forceGeo.setDrawRange(0, 0);
    this.forceLines = new THREE.LineSegments(
      forceGeo,
      new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false, transparent: true, opacity: 0.92 }),
    );
    this.forceLines.frustumCulled = false;
    this.forceLines.renderOrder = 21;

    this.group.add(this.comSphere, this.comPlumb, this.supportPoly, this.forceLines);
    scene.add(this.group);
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    this.group.visible = on;
  }

  toggle() {
    this.setEnabled(!this.enabled);
  }

  update(robot: Robot, sensors?: RobotSensors) {
    if (!this.enabled) return;

    // 1. World Center of Mass & vertical projection plumb line onto the mat
    const com = robot.body.worldCom();
    this.comSphere.position.set(com.x, com.y, com.z);
    this.plumbPos[0] = com.x;
    this.plumbPos[1] = com.y;
    this.plumbPos[2] = com.z;
    this.plumbPos[3] = com.x;
    this.plumbPos[4] = 0.002;
    this.plumbPos[5] = com.z;
    (this.comPlumb.geometry.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;

    // 2. Contact force vectors (normal load + tangential grip/slip) & support polygon
    const contacts = robot.contactTelemetry;
    let vIdx = 0;
    const pushSeg = (
      ax: number, ay: number, az: number,
      bx: number, by: number, bz: number,
      col: THREE.Color,
    ) => {
      if (vIdx + 2 > 128) return;
      const p = vIdx * 3;
      this.forcePos[p] = ax; this.forcePos[p + 1] = ay; this.forcePos[p + 2] = az;
      this.forcePos[p + 3] = bx; this.forcePos[p + 4] = by; this.forcePos[p + 5] = bz;
      this.forceCol[p] = col.r; this.forceCol[p + 1] = col.g; this.forceCol[p + 2] = col.b;
      this.forceCol[p + 3] = col.r; this.forceCol[p + 4] = col.g; this.forceCol[p + 5] = col.b;
      vIdx += 2;
    };

    const groundedPts: { x: number; z: number }[] = [];
    for (const c of contacts) {
      if (!c.grounded) continue;
      groundedPts.push({ x: c.point.x, z: c.point.z });

      const nMag = Math.min(MAX_ARROW_LEN, Math.hypot(c.normalForce.x, c.normalForce.y, c.normalForce.z) * FORCE_ARROW_SCALE);
      if (nMag > 0.002) {
        const s = nMag / Math.max(1e-6, Math.hypot(c.normalForce.x, c.normalForce.y, c.normalForce.z));
        pushSeg(
          c.point.x, c.point.y + 0.002, c.point.z,
          c.point.x + c.normalForce.x * s, c.point.y + 0.002 + c.normalForce.y * s, c.point.z + c.normalForce.z * s,
          this.colorNormal,
        );
      }

      const tRaw = Math.hypot(c.tangentialForce.x, c.tangentialForce.y, c.tangentialForce.z);
      const tMag = Math.min(MAX_ARROW_LEN, tRaw * FORCE_ARROW_SCALE * 1.8);
      if (tMag > 0.002) {
        const s = tMag / Math.max(1e-6, tRaw);
        pushSeg(
          c.point.x, c.point.y + 0.004, c.point.z,
          c.point.x + c.tangentialForce.x * s, c.point.y + 0.004 + c.tangentialForce.y * s, c.point.z + c.tangentialForce.z * s,
          c.spinningOut ? this.colorSlip : this.colorGrip,
        );
      }
    }

    // Support polygon ordered around its centroid
    if (groundedPts.length >= 3) {
      const cx = groundedPts.reduce((s, p) => s + p.x, 0) / groundedPts.length;
      const cz = groundedPts.reduce((s, p) => s + p.z, 0) / groundedPts.length;
      groundedPts.sort((a, b) => Math.atan2(a.z - cz, a.x - cx) - Math.atan2(b.z - cz, b.x - cx));
      const count = Math.min(8, groundedPts.length);
      for (let i = 0; i < count; i++) {
        this.supportPos[i * 3] = groundedPts[i].x;
        this.supportPos[i * 3 + 1] = 0.003;
        this.supportPos[i * 3 + 2] = groundedPts[i].z;
      }
      this.supportPoly.geometry.setDrawRange(0, count);
      (this.supportPoly.geometry.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
    } else {
      this.supportPoly.geometry.setDrawRange(0, 0);
    }

    // 3. Sensor projection rays (color spot & live ultrasonic distance ray with exact hit length)
    if (sensors) {
      for (const kind of ["color", "distance"] as const) {
        for (const m of sensors.mounts(kind)) {
          const { origin, dir } = sensors.place(m);
          let len = kind === "color" ? Math.max(0.015, origin.y) : 0.35;
          if (kind === "distance") {
            const dMm = sensors.distance(m);
            if (dMm > 0) len = Math.min(1.6, dMm / 1000);
          }
          const ex = origin.x + dir.x * len;
          const ey = Math.max(0.002, origin.y + dir.y * len);
          const ez = origin.z + dir.z * len;
          pushSeg(origin.x, origin.y, origin.z, ex, ey, ez, this.colorSensor);
          // Crosshair tick at exact impact / color footprint point
          const tick = kind === "color" ? 0.008 : 0.012;
          pushSeg(ex - tick, ey, ez, ex + tick, ey, ez, this.colorSensor);
          pushSeg(ex, ey, ez - tick, ex, ey, ez + tick, this.colorSensor);
        }
      }
    }

    this.forceLines.geometry.setDrawRange(0, vIdx);
    (this.forceLines.geometry.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
    (this.forceLines.geometry.getAttribute("color") as THREE.BufferAttribute).needsUpdate = true;
  }
}
