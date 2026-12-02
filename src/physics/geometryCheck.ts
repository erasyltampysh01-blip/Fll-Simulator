import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";

/**
 * Compares every collider of a body with the mesh drawn for it, straight from the
 * shape data (box half-sizes, polyhedron corners, ball radius) and world poses.
 * No physics queries are used: in this Rapier version ray casts and point tests
 * can report wrong results, while the shape data is exact.
 *
 * Returns the largest distance, in meters, between a collider corner and the
 * matching corner of its picture (0 = identical). Decals (userData.decal) are ignored.
 */
export function colliderPictureGap(body: RAPIER.RigidBody, picture: THREE.Object3D): number {
  const t = body.translation();
  const q = body.rotation();
  picture.position.set(t.x, t.y, t.z);
  picture.quaternion.set(q.x, q.y, q.z, q.w);
  picture.updateMatrixWorld(true);

  const meshes: { center: THREE.Vector3; radius: number; corners: THREE.Vector3[] }[] = [];
  picture.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || m.userData.decal) return;
    const pos = m.geometry.getAttribute("position");
    const corners: THREE.Vector3[] = [];
    for (let i = 0; i < pos.count; i++) {
      const v = new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld);
      if (!corners.some((u) => u.distanceTo(v) < 1e-7)) corners.push(v);
    }
    m.geometry.computeBoundingSphere();
    const bs = m.geometry.boundingSphere!.clone().applyMatrix4(m.matrixWorld);
    meshes.push({ center: bs.center, radius: bs.radius, corners });
  });

  let worst = 0;
  for (let i = 0; i < body.numColliders(); i++) {
    const c = body.collider(i);
    const ct = c.translation();
    const cq = c.rotation();
    const center = new THREE.Vector3(ct.x, ct.y, ct.z);
    const M = new THREE.Matrix4().compose(center, new THREE.Quaternion(cq.x, cq.y, cq.z, cq.w), new THREE.Vector3(1, 1, 1));
    const mesh = meshes.reduce((a, b) => (b.center.distanceTo(center) < a.center.distanceTo(center) ? b : a));
    const shape = c.shape as RAPIER.Shape & { halfExtents?: RAPIER.Vector; vertices?: Float32Array; radius?: number };

    if (shape.halfExtents) {
      const h = shape.halfExtents;
      const pts: THREE.Vector3[] = [];
      for (const a of [-1, 1]) for (const b of [-1, 1]) for (const d of [-1, 1]) pts.push(new THREE.Vector3(a * h.x, b * h.y, d * h.z).applyMatrix4(M));
      // Both ways: a box picture has exactly these 8 corners.
      for (const p of pts) worst = Math.max(worst, nearest(p, mesh.corners));
      for (const p of mesh.corners) worst = Math.max(worst, nearest(p, pts));
    } else if (shape.vertices) {
      const pts: THREE.Vector3[] = [];
      for (let k = 0; k < shape.vertices.length; k += 3) {
        pts.push(new THREE.Vector3(shape.vertices[k], shape.vertices[k + 1], shape.vertices[k + 2]).applyMatrix4(M));
      }
      for (const p of pts) worst = Math.max(worst, nearest(p, mesh.corners));
      // Picture corners that are not collider corners may only be cap centers (inside faces).
      const extra = mesh.corners.filter((p) => nearest(p, pts) > 1e-6).length;
      if (extra > 2) worst = Math.max(worst, 1);
    } else if (shape.radius !== undefined) {
      worst = Math.max(worst, mesh.center.distanceTo(center), Math.abs(mesh.radius - shape.radius));
    }
  }
  return worst;
}

function nearest(p: THREE.Vector3, list: THREE.Vector3[]) {
  let best = Infinity;
  for (const u of list) best = Math.min(best, u.distanceTo(p));
  return best;
}
