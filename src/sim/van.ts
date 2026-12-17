import RAPIER from '@dimforge/rapier3d-compat';
import { TUNING } from '../config/tuning';
import type { ItemPart } from './items/defs';
import { qConj, rotate } from './math';
import type { Xf } from './view-state';

/**
 * Van layout as data, shared by physics (colliding parts) and rendering.
 * Van frame: origin on the ground at the centre of the rear opening;
 * +Z points out of the open back, the cab is towards -Z.
 * Milestone 1: the van is a fixed body. Milestone 2 makes it a vehicle.
 */
export function vanParts(): ItemPart[] {
  const v = TUNING.van;
  const L = v.cargoLength, W = v.cargoWidth, H = v.cargoHeight, F = v.floorHeight, t = v.wall;
  const body = '#f6f2e8';
  const trim = '#ff6b4a';
  const parts: ItemPart[] = [
    // Chassis block under the floor (solid so nothing rolls under in M1).
    { shape: 'box', size: [W + 2 * t, F, L], pos: [0, F / 2, -L / 2], color: '#3b4150' },
    // Floor plate
    { shape: 'box', size: [W, 0.04, L], pos: [0, F - 0.01, -L / 2], color: '#b98b5e', collide: false },
    // Side walls
    { shape: 'box', size: [t, H, L], pos: [-(W + t) / 2, F + H / 2, -L / 2], color: body },
    { shape: 'box', size: [t, H, L], pos: [(W + t) / 2, F + H / 2, -L / 2], color: body },
    // Front bulkhead with a small window gap (two pieces leave a slot)
    { shape: 'box', size: [W + 2 * t, H * 0.55, t], pos: [0, F + H * 0.275, -L - t / 2], color: body },
    { shape: 'box', size: [W + 2 * t, H * 0.25, t], pos: [0, F + H * 0.875, -L - t / 2], color: body },
    { shape: 'box', size: [(W - 0.8) / 2, H * 0.2, t], pos: [-(W + 0.8) / 4 - t / 2, F + H * 0.65, -L - t / 2], color: body },
    { shape: 'box', size: [(W - 0.8) / 2, H * 0.2, t], pos: [(W + 0.8) / 4 + t / 2, F + H * 0.65, -L - t / 2], color: body },
    // Roof
    { shape: 'box', size: [W + 2 * t, t, L + t], pos: [0, F + H + t / 2, -L / 2 - t / 2], color: body },
    // Cab
    { shape: 'box', size: [W + 2 * t, F + H * 0.75, v.cabLength], pos: [0, (F + H * 0.75) / 2, -L - t - v.cabLength / 2], color: body },
    { shape: 'box', size: [W + 2 * t - 0.1, 0.55, 0.05], pos: [0, F + H * 0.5, -L - t - v.cabLength + 0.02], rot: [-0.35, 0, 0], color: '#7fc8f8', collide: false },
    // Rear bumper step
    { shape: 'box', size: [W + 2 * t, 0.12, 0.25], pos: [0, 0.32, 0.12], color: '#3b4150' },
    // Stripe
    { shape: 'box', size: [0.02, 0.18, L], pos: [-(W / 2 + t + 0.01), F + H * 0.45, -L / 2], color: trim, collide: false },
    { shape: 'box', size: [0.02, 0.18, L], pos: [W / 2 + t + 0.01, F + H * 0.45, -L / 2], color: trim, collide: false },
  ];
  // Wheels (decorative in M1)
  const wy = 0.38;
  for (const z of [-0.6, -L - v.cabLength + 0.5]) {
    for (const x of [-(W / 2 + t), W / 2 + t]) {
      parts.push({ shape: 'cyl', size: [0.76, 0.3, 0.76], pos: [x, wy, z], rot: [0, 0, Math.PI / 2], color: '#22252c', collide: false });
    }
  }
  return parts;
}

/** Loading ramp from the van floor down to the driveway (van frame). */
export function rampPart(): ItemPart {
  const v = TUNING.van;
  const rise = v.floorHeight;
  const run = v.rampLength;
  const len = Math.hypot(rise, run);
  const angle = Math.atan2(rise, run);
  return {
    shape: 'box',
    size: [1.3, 0.08, len],
    pos: [0, rise / 2 - 0.02, run / 2 + 0.02],
    rot: [angle, 0, 0],
    color: '#9aa3ad',
  };
}

/** World point -> van frame (origin on the ground at the rear opening, cab towards -Z). */
export function toVanFrame(x: number, y: number, z: number, van?: Xf) {
  if (!van) return { x, y, z: z - TUNING.van.posZ }; // the parked van in the yard
  const l = rotate(qConj({ x: van.qx, y: van.qy, z: van.qz, w: van.qw }), { x: x - van.px, y: y - van.py, z: z - van.pz });
  return l;
}

/** Is a world point inside the cargo box? Pass the van's transform once it can move. */
export function inCargo(x: number, y: number, z: number, margin = 0, van?: Xf): boolean {
  const v = TUNING.van;
  const l = toVanFrame(x, y, z, van);
  return (
    Math.abs(l.x) <= v.cargoWidth / 2 + margin &&
    l.z <= margin &&
    l.z >= -v.cargoLength - margin &&
    l.y >= v.floorHeight - 0.2 &&
    l.y <= v.floorHeight + v.cargoHeight + margin
  );
}

/**
 * The van's solid parts as a vehicle body: everything that touches the ground
 * in the yard is trimmed to leave road clearance (the wheels hold it up).
 */
export function vehicleParts(clearance: number): ItemPart[] {
  return trimParts(vanParts().filter((p) => p.collide !== false), clearance);
}

/** What the moving van looks like: its body lifted clear of the road, wheels drawn separately. */
export function vehicleVisualParts(clearance: number): ItemPart[] {
  return trimParts(vanParts().filter((p) => !(p.shape === 'cyl' && p.collide === false)), clearance);
}

/** Cut every unrotated part off at `clearance` above the van's ground line. */
function trimParts(parts: ItemPart[], clearance: number): ItemPart[] {
  return parts.map((p) => {
    const y = p.pos?.[1] ?? 0, h = p.size[1];
    const bottom = y - h / 2;
    if (p.rot || bottom >= clearance) return p;
    const top = y + h / 2;
    if (top <= clearance + 0.05) return null;
    return { ...p, size: [p.size[0], top - clearance, p.size[2]] as [number, number, number], pos: [p.pos?.[0] ?? 0, (top + clearance) / 2, p.pos?.[2] ?? 0] as [number, number, number] };
  }).filter((p): p is ItemPart => !!p);
}

export function eulerToQuat(r: [number, number, number]): RAPIER.Rotation {
  const [x, y, z] = r;
  const c1 = Math.cos(x / 2), c2 = Math.cos(y / 2), c3 = Math.cos(z / 2);
  const s1 = Math.sin(x / 2), s2 = Math.sin(y / 2), s3 = Math.sin(z / 2);
  // XYZ order, matching three.js Euler default
  return {
    x: s1 * c2 * c3 + c1 * s2 * s3,
    y: c1 * s2 * c3 - s1 * c2 * s3,
    z: c1 * c2 * s3 + s1 * s2 * c3,
    w: c1 * c2 * c3 - s1 * s2 * s3,
  };
}
