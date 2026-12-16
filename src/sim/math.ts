// Tiny allocation-light vector/quaternion helpers for the simulation.
// Plain objects so they are compatible with Rapier's Vector/Rotation types.
export interface V3 { x: number; y: number; z: number }
export interface Q { x: number; y: number; z: number; w: number }

export const v3 = (x = 0, y = 0, z = 0): V3 => ({ x, y, z });
export const add = (a: V3, b: V3): V3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
export const sub = (a: V3, b: V3): V3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
export const scale = (a: V3, s: number): V3 => ({ x: a.x * s, y: a.y * s, z: a.z * s });
export const dot = (a: V3, b: V3) => a.x * b.x + a.y * b.y + a.z * b.z;
export const cross = (a: V3, b: V3): V3 => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});
export const len = (a: V3) => Math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z);
export const lenXZ = (a: V3) => Math.sqrt(a.x * a.x + a.z * a.z);
export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Clamp vector length to max (returns a new vector). */
export function clampLen(a: V3, max: number): V3 {
  const l = len(a);
  return l > max && l > 0 ? scale(a, max / l) : { ...a };
}

export const qIdentity = (): Q => ({ x: 0, y: 0, z: 0, w: 1 });
export function qMul(a: Q, b: Q): Q {
  return {
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  };
}
export const qConj = (q: Q): Q => ({ x: -q.x, y: -q.y, z: -q.z, w: q.w });
export function qAxisAngle(axis: V3, angle: number): Q {
  const s = Math.sin(angle / 2);
  return { x: axis.x * s, y: axis.y * s, z: axis.z * s, w: Math.cos(angle / 2) };
}
export const qYaw = (yaw: number): Q => qAxisAngle({ x: 0, y: 1, z: 0 }, yaw);
export function qNormalize(q: Q): Q {
  const l = Math.hypot(q.x, q.y, q.z, q.w) || 1;
  return { x: q.x / l, y: q.y / l, z: q.z / l, w: q.w / l };
}
export function rotate(q: Q, v: V3): V3 {
  // v' = q v q*
  const ix = q.w * v.x + q.y * v.z - q.z * v.y;
  const iy = q.w * v.y + q.z * v.x - q.x * v.z;
  const iz = q.w * v.z + q.x * v.y - q.y * v.x;
  const iw = -q.x * v.x - q.y * v.y - q.z * v.z;
  return {
    x: ix * q.w + iw * -q.x + iy * -q.z - iz * -q.y,
    y: iy * q.w + iw * -q.y + iz * -q.x - ix * -q.z,
    z: iz * q.w + iw * -q.z + ix * -q.y - iy * -q.x,
  };
}
/** Rotation from q to target as a scaled axis (axis * angle), shortest path. */
export function qErrorAxis(current: Q, target: Q): V3 {
  let e = qMul(target, qConj(current));
  if (e.w < 0) e = { x: -e.x, y: -e.y, z: -e.z, w: -e.w };
  const s = Math.sqrt(e.x * e.x + e.y * e.y + e.z * e.z);
  if (s < 1e-6) return v3();
  const angle = 2 * Math.atan2(s, e.w);
  return { x: (e.x / s) * angle, y: (e.y / s) * angle, z: (e.z / s) * angle };
}
/** Quaternion from an orthonormal basis (columns x, y, z). */
export function qFromBasis(x: V3, y: V3, z: V3): Q {
  const m00 = x.x, m01 = y.x, m02 = z.x;
  const m10 = x.y, m11 = y.y, m12 = z.y;
  const m20 = x.z, m21 = y.z, m22 = z.z;
  const tr = m00 + m11 + m22;
  let q: Q;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    q = { w: 0.25 * s, x: (m21 - m12) / s, y: (m02 - m20) / s, z: (m10 - m01) / s };
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    q = { w: (m21 - m12) / s, x: 0.25 * s, y: (m01 + m10) / s, z: (m02 + m20) / s };
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    q = { w: (m02 - m20) / s, x: (m01 + m10) / s, y: 0.25 * s, z: (m12 + m21) / s };
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    q = { w: (m10 - m01) / s, x: (m02 + m20) / s, y: (m12 + m21) / s, z: 0.25 * s };
  }
  return qNormalize(q);
}
/** Snap a rotation to the nearest of the 24 axis-aligned orientations. */
export function qSnapAxis(q: Q): Q {
  const snap = (v: V3): V3 => {
    const ax = Math.abs(v.x), ay = Math.abs(v.y), az = Math.abs(v.z);
    if (ax >= ay && ax >= az) return v3(Math.sign(v.x) || 1, 0, 0);
    if (ay >= az) return v3(0, Math.sign(v.y) || 1, 0);
    return v3(0, 0, Math.sign(v.z) || 1);
  };
  const x = snap(rotate(q, v3(1, 0, 0)));
  let y = snap(rotate(q, v3(0, 1, 0)));
  if (Math.abs(dot(x, y)) > 0.5) {
    // Degenerate (45° case): pick any axis orthogonal to x.
    y = Math.abs(x.y) > 0.5 ? v3(0, 0, 1) : v3(0, 1, 0);
  }
  return qFromBasis(x, y, cross(x, y));
}
/** Yaw angle (around +Y) of a direction on the XZ plane; 0 faces +Z. */
export const yawOf = (dx: number, dz: number) => Math.atan2(dx, dz);
export function wrapAngle(a: number) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}
