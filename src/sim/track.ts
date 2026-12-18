import RAPIER from '@dimforge/rapier3d-compat';
import { Rng } from './rng';

/**
 * The driving prototype's test track: a loop road on rolling ground with one
 * of each hazard, so the rider-in-a-moving-van problem can be tried on its own.
 *
 *   south straight: three speed bumps        west straight: potholes
 *   north straight: a steep hill (take a run-up; the crest goes light)
 *   east straight: washboard ripples         four tight corners
 *   infield: a jump ramp, for chaos
 *
 * Everything here is data plus one height function, shared by physics
 * (heightfield + bump colliders) and rendering (ground and road meshes).
 */
export const TRACK = {
  halfX: 55, // loop centreline extents
  halfZ: 26,
  radius: 11, // corner radius: tight on purpose
  roadWidth: 8,
  areaX: 80, // ground extents (a berm rises at the edges)
  areaZ: 50,
  cell: 0.5, // heightfield resolution (m)
  bumpHeight: 0.14,
  bumpRadius: 0.55,
};

export type Zone = 'straight' | 'corner' | 'bumps' | 'potholes' | 'hill' | 'washboard';

export interface PathPoint {
  x: number; z: number;
  s: number; // distance along the loop (m)
  dx: number; dz: number; // direction of travel
  zone: Zone;
}

const A = TRACK.halfX, B = TRACK.halfZ, R = TRACK.radius;
const STRAIGHT_SOUTH = 2 * (A - R), STRAIGHT_WEST = 2 * (B - R), CORNER = (Math.PI / 2) * R;

/** Distances along the loop where each section starts. */
export const SECTIONS = (() => {
  let s = 0;
  const out: Record<string, [number, number]> = {};
  const add = (name: string, l: number) => { out[name] = [s, s + l]; s += l; };
  add('south', STRAIGHT_SOUTH); add('sw', CORNER);
  add('west', STRAIGHT_WEST); add('nw', CORNER);
  add('north', STRAIGHT_SOUTH); add('ne', CORNER);
  add('east', STRAIGHT_WEST); add('se', CORNER);
  return { ...out, length: s } as Record<string, [number, number]> & { length: number };
})();

export const BUMPS_S = [30, 38, 46].map((d) => SECTIONS.south[0] + d);
export const HILL = { x: 0, z: -B, height: 2.2, width: 7 }; // gaussian ridge across the north straight
export const START = { x: A - R - 4, z: B, yaw: Math.PI / 2 }; // heading west (-X) along the south straight

/** Point on the loop centreline at distance s, with direction of travel. */
export function pointAt(s: number): { x: number; z: number; dx: number; dz: number } {
  const L = SECTIONS.length;
  s = ((s % L) + L) % L;
  const arc = (cx: number, cz: number, a0: number, t: number) => {
    const a = a0 + (t / R);
    return { x: cx + R * Math.cos(a), z: cz + R * Math.sin(a), dx: -Math.sin(a), dz: Math.cos(a) };
  };
  const [s0] = SECTIONS.south, [sw] = SECTIONS.sw, [w] = SECTIONS.west, [nw] = SECTIONS.nw;
  const [n] = SECTIONS.north, [ne] = SECTIONS.ne, [e] = SECTIONS.east, [se] = SECTIONS.se;
  if (s < sw) { const t = s - s0; return { x: A - R - t, z: B, dx: -1, dz: 0 }; }
  if (s < w) return arc(-(A - R), B - R, Math.PI / 2, s - sw);
  if (s < nw) { const t = s - w; return { x: -A, z: B - R - t, dx: 0, dz: -1 }; }
  if (s < n) return arc(-(A - R), -(B - R), Math.PI, s - nw);
  if (s < ne) { const t = s - n; return { x: -(A - R) + t, z: -B, dx: 1, dz: 0 }; }
  if (s < e) return arc(A - R, -(B - R), (3 * Math.PI) / 2, s - ne);
  if (s < se) { const t = s - e; return { x: A, z: -(B - R) + t, dx: 0, dz: 1 }; }
  return arc(A - R, B - R, 0, s - se);
}

export function zoneAt(s: number): Zone {
  const L = SECTIONS.length;
  s = ((s % L) + L) % L;
  const inS = (k: string) => s >= SECTIONS[k][0] && s < SECTIONS[k][1];
  if (inS('sw') || inS('nw') || inS('ne') || inS('se')) return 'corner';
  if (inS('south') && s > BUMPS_S[0] - 12 && s < BUMPS_S[2] + 4) return 'bumps';
  if (inS('west')) return 'potholes';
  if (inS('north') && Math.abs(pointAt(s).x - HILL.x) < 18) return 'hill';
  if (inS('east')) return 'washboard';
  return 'straight';
}

/** Distance along the loop of the chequered line under the start gantry. */
export const FINISH_S = 6.5;

/**
 * Follows a vehicle's progress round the loop. `s` is unwrapped (it keeps
 * counting past a lap) and only searches near its last value, so a van that
 * cuts across the infield doesn't jump ahead.
 */
export class RouteTracker {
  s: number;
  readonly start: number;
  constructor(x: number, z: number) {
    this.s = nearestS(x, z, SECTIONS.length / 2, SECTIONS.length);
    this.start = this.s;
  }
  update(x: number, z: number) { this.s = nearestS(x, z, this.s, 14); }
  /** Metres driven along the road since the start (backwards counts against you). */
  get done() { return this.s - this.start; }
}

function nearestS(x: number, z: number, around: number, span: number): number {
  let best = around, bd = Infinity;
  const step = span > 50 ? 1 : 0.25;
  for (let d = -span / 2; d <= span / 2; d += step) {
    const p = pointAt(around + d);
    const dd = (p.x - x) ** 2 + (p.z - z) ** 2;
    if (dd < bd) { bd = dd; best = around + d; }
  }
  return best;
}

/** The loop sampled every `step` metres. */
export function trackPath(step = 1): PathPoint[] {
  const out: PathPoint[] = [];
  for (let s = 0; s < SECTIONS.length; s += step) {
    const p = pointAt(s);
    out.push({ ...p, s, zone: zoneAt(s) });
  }
  return out;
}

/** Potholes on the west straight: fixed layout, so every run is the same. */
export const POTHOLES = (() => {
  const rng = new Rng(4242);
  const out: { x: number; z: number; r: number; d: number }[] = [];
  for (let t = 3; t < STRAIGHT_WEST - 2; t += 2.1 + rng.next() * 1.2) {
    const p = pointAt(SECTIONS.west[0] + t);
    out.push({ x: p.x + rng.range(-2.6, 2.6), z: p.z, r: rng.range(0.55, 0.8), d: rng.range(0.16, 0.24) });
    if (rng.next() < 0.4) out.push({ x: p.x + rng.range(-2.6, 2.6), z: p.z + rng.range(-0.8, 0.8), r: rng.range(0.5, 0.7), d: rng.range(0.14, 0.2) });
  }
  return out;
})();

/** Jump ramp in the infield: rises towards -X. */
export const KICKER = { x: -12, z: 4, length: 6, width: 4, height: 1.25 };

/** The ramp as a solid wedge (corner points relative to its base centre), shared by physics and rendering. */
export function kickerPoints(): [number, number, number][] {
  const k = KICKER, hl = k.length / 2, hw = k.width / 2, sink = 0.35; // sunk a little: the ground rolls
  const out: [number, number, number][] = [];
  for (const z of [-hw, hw]) out.push([hl, -sink, z], [hl + 0.4, -sink, z], [-hl, -sink, z], [-hl, k.height, z], [hl, 0.02, z]);
  return out;
}

const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** Ground height (without the speed bumps and the ramp, which are separate solids). */
export function groundHeight(x: number, z: number): number {
  let h = 0;
  // Berm at the edges keeps everything on the map.
  const edge = Math.max(Math.abs(x) - (TRACK.areaX - 10), Math.abs(z) - (TRACK.areaZ - 10));
  if (edge > 0) h += (edge / 10) ** 2 * 5;
  // The hill: a ridge across the north straight, ~15° at its steepest.
  const across = Math.abs(z - HILL.z);
  h += HILL.height * Math.exp(-(((x - HILL.x) / HILL.width) ** 2)) * (1 - smooth(5, 16, across));
  // Gentle rolls in the infield so it isn't a table top.
  h += 0.25 * Math.sin(x * 0.11) * Math.sin(z * 0.17) * smooth(6, 14, distToRoad(x, z));
  // Potholes.
  for (const p of POTHOLES) {
    const d = Math.hypot(x - p.x, z - p.z);
    if (d < p.r) h -= p.d * (1 - (d / p.r) ** 2);
  }
  // Washboard ripples on the east straight.
  if (Math.abs(x - A) < TRACK.roadWidth / 2 && Math.abs(z) < B - R - 1) {
    h += 0.055 * Math.sin((z * 2 * Math.PI) / 2.0) * smooth(B - R - 1, B - R - 4, Math.abs(z));
  }
  return h;
}

/** Distance from (x, z) to the loop centreline (cheap closed form for a rounded rectangle). */
export function distToRoad(x: number, z: number): number {
  const qx = Math.abs(x) - (A - R), qz = Math.abs(z) - (B - R);
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qz, 0));
  const inside = Math.min(Math.max(qx, qz), 0);
  return Math.abs(outside + inside - R);
}

/** Speed-bump positions and their across-road direction. */
export function bumps(): { x: number; z: number; ax: number; az: number }[] {
  return BUMPS_S.map((s) => { const p = pointAt(s); return { x: p.x, z: p.z, ax: -p.dz, az: p.dx }; });
}

/**
 * Build the track's static colliders. `add` attaches a collider description
 * to a fixed body and registers it as static ground.
 */
export function buildTrack(world: RAPIER.World, add: (d: RAPIER.ColliderDesc, b: RAPIER.RigidBody) => void) {
  const nx = Math.round((2 * TRACK.areaX) / TRACK.cell);
  const nz = Math.round((2 * TRACK.areaZ) / TRACK.cell);
  // Rapier heightfield: (nrows+1) x (ncols+1) heights, column-major; rows run along Z, columns along X.
  const heights = new Float32Array((nz + 1) * (nx + 1));
  for (let c = 0; c <= nx; c++) {
    for (let r = 0; r <= nz; r++) {
      const x = -TRACK.areaX + c * TRACK.cell;
      const z = -TRACK.areaZ + r * TRACK.cell;
      heights[c * (nz + 1) + r] = groundHeight(x, z);
    }
  }
  const ground = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  add(RAPIER.ColliderDesc.heightfield(nz, nx, heights, { x: 2 * TRACK.areaX, y: 1, z: 2 * TRACK.areaZ }).setFriction(0.9), ground);

  // Speed bumps: half-buried cylinders across the road.
  for (const b of bumps()) {
    const yaw = Math.atan2(b.ax, b.az);
    const q = { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) };
    // Cylinder axis is Y; tip it onto Z, then turn to lie across the road.
    const tip = { x: Math.SQRT1_2, y: 0, z: 0, w: Math.SQRT1_2 };
    const rot = mulQ(q, tip);
    add(
      RAPIER.ColliderDesc.cylinder(TRACK.roadWidth / 2, TRACK.bumpRadius)
        .setTranslation(b.x, groundHeight(b.x, b.z) - TRACK.bumpRadius + TRACK.bumpHeight, b.z)
        .setRotation(rot)
        .setFriction(0.9),
      ground,
    );
  }

  // Jump ramp: a solid wedge rising towards -X (a sheer drop on the far side).
  const k = KICKER;
  const hull = RAPIER.ColliderDesc.convexHull(new Float32Array(kickerPoints().flat()));
  if (hull) add(hull.setTranslation(k.x, groundHeight(k.x, k.z), k.z).setFriction(0.9), ground);
}

function mulQ(a: { x: number; y: number; z: number; w: number }, b: { x: number; y: number; z: number; w: number }) {
  return {
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
  };
}
