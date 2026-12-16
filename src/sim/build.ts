import RAPIER from '@dimforge/rapier3d-compat';
import type { ItemPart } from './items/defs';
import { eulerToQuat } from './van';

/** Volume of a part, used to spread an item's mass across its colliders. */
export function partVolume(p: ItemPart): number {
  const [x, y, z] = p.size;
  switch (p.shape) {
    case 'box':
      return x * y * z;
    case 'cyl':
      return Math.PI * (x / 2) * (z / 2) * y;
    case 'cone':
      return (Math.PI * (x / 2) * (z / 2) * y) / 3;
    case 'ball':
      return (4 / 3) * Math.PI * (x / 2) ** 3;
  }
}

/** Collider descriptor for a part (simple primitive shapes only). */
export function colliderForPart(p: ItemPart): RAPIER.ColliderDesc {
  const [x, y, z] = p.size;
  let d: RAPIER.ColliderDesc;
  switch (p.shape) {
    case 'box': {
      const r = Math.min(p.round ?? 0, x / 2 - 0.01, y / 2 - 0.01, z / 2 - 0.01);
      d = r > 0.005
        ? RAPIER.ColliderDesc.roundCuboid(x / 2 - r, y / 2 - r, z / 2 - r, r)
        : RAPIER.ColliderDesc.cuboid(x / 2, y / 2, z / 2);
      break;
    }
    case 'cyl':
      d = RAPIER.ColliderDesc.cylinder(y / 2, x / 2);
      break;
    case 'cone':
      d = RAPIER.ColliderDesc.cone(y / 2, x / 2);
      break;
    case 'ball':
      d = RAPIER.ColliderDesc.ball(x / 2);
      break;
  }
  const [px, py, pz] = p.pos ?? [0, 0, 0];
  d.setTranslation(px, py, pz);
  if (p.rot) d.setRotation(eulerToQuat(p.rot));
  return d;
}

/** Smallest dimension across colliding parts (used to decide on CCD). */
export function minDimension(parts: ItemPart[]): number {
  let m = Infinity;
  for (const p of parts) if (p.collide !== false) m = Math.min(m, ...p.size);
  return m;
}
