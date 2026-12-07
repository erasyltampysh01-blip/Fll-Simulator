import * as THREE from "three";

/**
 * A single rigid mass element contributing to a composite body's inertia tensor.
 * All dimensions in meters, mass in kg, expressed in the target body frame.
 */
export interface MassElement {
  mass: number;
  /** Center of mass of this element in the body frame, m. */
  center: THREE.Vector3;
  /** Orientation of this element's local axes in the body frame. */
  rotation?: THREE.Quaternion;
  /** Shape description for computing local principal inertia I_local. */
  shape:
    | { kind: "box"; size: [number, number, number] }
    | { kind: "cylinder"; radius: number; height: number }
    | { kind: "ball"; radius: number };
}

export interface CompoundInertia {
  /** Total mass, kg. */
  mass: number;
  /** Exact 3D center of mass in the body frame, m. */
  com: { x: number; y: number; z: number };
  /** Principal moments of inertia (I1, I2, I3), kg·m^2. */
  principalInertia: { x: number; y: number; z: number };
  /** Orientation of the principal inertia axes in the body frame. */
  principalFrame: { x: number; y: number; z: number; w: number };
  /** Full symmetric 3×3 tensor in body frame about CoM: [Ixx, Iyy, Izz, Ixy, Ixz, Iyz]. */
  tensor: [number, number, number, number, number, number];
}

const MIN_INERTIA = 1e-7;
const JACOBI_SWEEPS = 12;

/**
 * Local diagonal principal inertia tensor (kg·m^2) for a uniform primitive shape.
 */
function localInertiaDiag(el: MassElement): [number, number, number] {
  const m = el.mass;
  if (el.shape.kind === "box") {
    const [sx, sy, sz] = el.shape.size;
    return [(m * (sy * sy + sz * sz)) / 12, (m * (sx * sx + sz * sz)) / 12, (m * (sx * sx + sy * sy)) / 12];
  }
  if (el.shape.kind === "cylinder") {
    // Cylinder axis is local Y
    const { radius: r, height: h } = el.shape;
    const iSide = (m * (3 * r * r + h * h)) / 12;
    const iAxis = 0.5 * m * r * r;
    return [iSide, iAxis, iSide];
  }
  const r = el.shape.radius;
  const iBall = 0.4 * m * r * r;
  return [iBall, iBall, iBall];
}

/**
 * Exact 3D compound mass properties via Parallel Axis Theorem (Steiner's theorem)
 * + Jacobi eigenvalue decomposition of the symmetric 3×3 inertia tensor.
 *
 * I_total = sum_k [ R_k * I_local,k * R_k^T + m_k * (|r_k|^2 * E_3 - r_k * r_k^T) ]
 */
export function computeCompoundInertia(elements: readonly MassElement[]): CompoundInertia {
  let totalMass = 0;
  let cx = 0;
  let cy = 0;
  let cz = 0;

  for (const el of elements) {
    if (el.mass <= 0) continue;
    totalMass += el.mass;
    cx += el.mass * el.center.x;
    cy += el.mass * el.center.y;
    cz += el.mass * el.center.z;
  }

  if (totalMass <= 1e-9) {
    return {
      mass: 0.001,
      com: { x: 0, y: 0, z: 0 },
      principalInertia: { x: MIN_INERTIA, y: MIN_INERTIA, z: MIN_INERTIA },
      principalFrame: { x: 0, y: 0, z: 0, w: 1 },
      tensor: [MIN_INERTIA, MIN_INERTIA, MIN_INERTIA, 0, 0, 0],
    };
  }

  cx /= totalMass;
  cy /= totalMass;
  cz /= totalMass;

  // Symmetric 3×3 inertia matrix components
  let ixx = 0;
  let iyy = 0;
  let izz = 0;
  let ixy = 0;
  let ixz = 0;
  let iyz = 0;

  const rotMat = new THREE.Matrix3();
  const rotMat4 = new THREE.Matrix4();

  for (const el of elements) {
    if (el.mass <= 0) continue;
    const [lx, ly, lz] = localInertiaDiag(el);

    // Rotate local diagonal tensor: R * diag(lx, ly, lz) * R^T
    if (el.rotation) {
      rotMat4.makeRotationFromQuaternion(el.rotation);
      rotMat.setFromMatrix4(rotMat4);
      const e = rotMat.elements; // column-major: col0=(e0,e1,e2), col1=(e3,e4,e5), col2=(e6,e7,e8)
      const r00 = e[0], r10 = e[1], r20 = e[2];
      const r01 = e[3], r11 = e[4], r21 = e[5];
      const r02 = e[6], r12 = e[7], r22 = e[8];

      ixx += r00 * r00 * lx + r01 * r01 * ly + r02 * r02 * lz;
      iyy += r10 * r10 * lx + r11 * r11 * ly + r12 * r12 * lz;
      izz += r20 * r20 * lx + r21 * r21 * ly + r22 * r22 * lz;
      ixy += r00 * r10 * lx + r01 * r11 * ly + r02 * r12 * lz;
      ixz += r00 * r20 * lx + r01 * r21 * ly + r02 * r22 * lz;
      iyz += r10 * r20 * lx + r11 * r21 * ly + r12 * r22 * lz;
    } else {
      ixx += lx;
      iyy += ly;
      izz += lz;
    }

    // Parallel Axis Theorem shift: + m * (|r|^2 * I - r * r^T)
    const rx = el.center.x - cx;
    const ry = el.center.y - cy;
    const rz = el.center.z - cz;
    const m = el.mass;

    ixx += m * (ry * ry + rz * rz);
    iyy += m * (rx * rx + rz * rz);
    izz += m * (rx * rx + ry * ry);
    ixy -= m * rx * ry;
    ixz -= m * rx * rz;
    iyz -= m * ry * rz;
  }

  const { eigenvalues, quaternion } = jacobiSymmetric3x3(ixx, iyy, izz, ixy, ixz, iyz);

  return {
    mass: totalMass,
    com: { x: cx, y: cy, z: cz },
    principalInertia: {
      x: Math.max(MIN_INERTIA, eigenvalues[0]),
      y: Math.max(MIN_INERTIA, eigenvalues[1]),
      z: Math.max(MIN_INERTIA, eigenvalues[2]),
    },
    principalFrame: { x: quaternion.x, y: quaternion.y, z: quaternion.z, w: quaternion.w },
    tensor: [ixx, iyy, izz, ixy, ixz, iyz],
  };
}

/**
 * Cyclic Jacobi eigensolver for a real symmetric 3×3 matrix.
 * Guarantees a right-handed orthonormal eigenvector frame (det = +1) converted to a unit quaternion.
 */
export function jacobiSymmetric3x3(
  ixx: number,
  iyy: number,
  izz: number,
  ixy: number,
  ixz: number,
  iyz: number,
): { eigenvalues: [number, number, number]; quaternion: THREE.Quaternion } {
  const A = [
    [ixx, ixy, ixz],
    [ixy, iyy, iyz],
    [ixz, iyz, izz],
  ];
  const V = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];

  const pairs: [number, number][] = [
    [0, 1],
    [0, 2],
    [1, 2],
  ];

  for (let sweep = 0; sweep < JACOBI_SWEEPS; sweep++) {
    let maxOff = 0;
    for (const [p, q] of pairs) {
      const apq = A[p][q];
      maxOff = Math.max(maxOff, Math.abs(apq));
      if (Math.abs(apq) < 1e-14) continue;

      const app = A[p][p];
      const aqq = A[q][q];
      const tau = (aqq - app) / (2 * apq);
      const t = tau >= 0 ? 1 / (tau + Math.sqrt(1 + tau * tau)) : -1 / (-tau + Math.sqrt(1 + tau * tau));
      const c = 1 / Math.sqrt(1 + t * t);
      const s = t * c;

      A[p][p] = app - t * apq;
      A[q][q] = aqq + t * apq;
      A[p][q] = 0;
      A[q][p] = 0;

      const r = 3 - p - q;
      const arp = A[r][p];
      const arq = A[r][q];
      A[r][p] = A[p][r] = c * arp - s * arq;
      A[r][q] = A[q][r] = s * arp + c * arq;

      for (let i = 0; i < 3; i++) {
        const vip = V[i][p];
        const viq = V[i][q];
        V[i][p] = c * vip - s * viq;
        V[i][q] = s * vip + c * viq;
      }
    }
    if (maxOff < 1e-13) break;
  }

  // Ensure right-handed rotation matrix (det = +1)
  const det =
    V[0][0] * (V[1][1] * V[2][2] - V[1][2] * V[2][1]) -
    V[0][1] * (V[1][0] * V[2][2] - V[1][2] * V[2][0]) +
    V[0][2] * (V[1][0] * V[2][1] - V[1][1] * V[2][0]);
  if (det < 0) {
    V[0][2] = -V[0][2];
    V[1][2] = -V[1][2];
    V[2][2] = -V[2][2];
  }

  const m4 = new THREE.Matrix4().set(
    V[0][0], V[0][1], V[0][2], 0,
    V[1][0], V[1][1], V[1][2], 0,
    V[2][0], V[2][1], V[2][2], 0,
    0, 0, 0, 1,
  );
  const quaternion = new THREE.Quaternion().setFromRotationMatrix(m4).normalize();

  return {
    eigenvalues: [A[0][0], A[1][1], A[2][2]],
    quaternion,
  };
}
