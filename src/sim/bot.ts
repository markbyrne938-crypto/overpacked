import { emptyInput, type PlayerInput } from './input';
import type { Sim } from './sim';
import type { V3 } from './math';

/**
 * Scripted "simulated player" used by headless tests, browser tests and
 * (later) solo practice. A script is a list of steps; each step returns an
 * input for this tick, or null when it's finished.
 */
export type BotStep = (sim: Sim, pid: number, t: number) => PlayerInput | null;

export class Bot {
  private i = 0;
  private t = 0;
  constructor(public pid: number, private steps: BotStep[]) {}
  get done() { return this.i >= this.steps.length; }
  input(sim: Sim): PlayerInput {
    while (this.i < this.steps.length) {
      const r = this.steps[this.i](sim, this.pid, this.t);
      if (r) { this.t++; return r; }
      this.i++;
      this.t = 0;
    }
    return emptyInput();
  }
}

const towards = (sim: Sim, pid: number, x: number, z: number, speed = 1): PlayerInput => {
  const p = sim.players[pid].xf;
  const dx = x - p.px, dz = z - p.pz;
  const d = Math.hypot(dx, dz) || 1;
  const s = Math.min(1, d / 0.6) * speed;
  return { ...emptyInput(), moveX: (dx / d) * s, moveZ: (dz / d) * s };
};

/** Walk to (x, z); finishes when within `tol` or after maxTicks. */
export const walkTo = (x: number, z: number, tol = 0.35, maxTicks = 600, speed = 1): BotStep =>
  (sim, pid, t) => {
    const p = sim.players[pid].xf;
    if (Math.hypot(x - p.px, z - p.pz) < tol || t > maxTicks) return null;
    return towards(sim, pid, x, z, speed);
  };

/**
 * Walk to an item (optionally to a world-space offset from its centre, e.g. one
 * end of a sofa), face it, and press grab until holding.
 */
export const fetch = (itemId: string, side?: V3, maxTicks = 600): BotStep => (sim, pid, t) => {
  const p = sim.players[pid];
  if (p.hold || t > maxTicks) return null;
  const it = sim.items.find((i) => i.def.id === itemId);
  if (!it) return null;
  let tx: number, tz: number;
  if (side) {
    tx = it.xf.px + side.x; tz = it.xf.pz + side.z;
  } else {
    const ax = p.xf.px - it.xf.px, az = p.xf.pz - it.xf.pz;
    const al = Math.hypot(ax, az) || 1;
    const r = it.maxDim * 0.35 + 0.45;
    tx = it.xf.px + (ax / al) * r; tz = it.xf.pz + (az / al) * r;
  }
  if (Math.hypot(tx - p.xf.px, tz - p.xf.pz) > 0.3 && t < maxTicks * 0.8) return towards(sim, pid, tx, tz, 0.8);
  const fx = it.xf.px - p.xf.px, fz = it.xf.pz - p.xf.pz;
  const fl = Math.hypot(fx, fz) || 1;
  return { ...emptyInput(), moveX: (fx / fl) * 0.2, moveZ: (fz / fl) * 0.2, grab: t % 2 === 0 };
};

export const press = (key: 'grab' | 'jump' | 'rotate' | 'tilt'): BotStep => (_s, _p, t) =>
  t === 0 ? { ...emptyInput(), [key]: true } : null;

export const wait = (ticks: number): BotStep => (_s, _p, t) => (t < ticks ? emptyInput() : null);

/** Hold throw for `ticks` while facing (dx, dz), then release. */
export const throwToward = (dx: number, dz: number, ticks: number): BotStep => (_s, _p, t) => {
  if (t > ticks + 1) return null;
  return { ...emptyInput(), moveX: dx * 0.2, moveZ: dz * 0.2, throw: t <= ticks };
};
