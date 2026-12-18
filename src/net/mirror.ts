/**
 * The guest's copy of the world: no physics, just the host's snapshots played
 * back a little in the past (INTERP_DELAY_TICKS) and interpolated, so motion is
 * smooth even though snapshots arrive 20 times a second with jitter.
 */
import { getItemDef } from '../sim/items/defs';
import { itemRestHeight } from '../sim/sim';
import { inCargo } from '../sim/van';
import { TUNING } from '../config/tuning';
import { newXf, type ItemView, type PlayerView, type RoundView, type WorldView, type Xf } from '../sim/view-state';
import type { DriveView } from '../sim/vehicle';
import type { Snapshot } from './protocol';

export const INTERP_DELAY_TICKS = 6; // 100 ms behind the newest snapshot
const MAX_BUFFER = 40;

export class MirrorWorld implements WorldView {
  tick = 0;
  readonly players: PlayerView[];
  readonly items: ItemView[];
  readonly vanXf: Xf = newXf();
  readonly vanPrev: Xf = newXf();
  /** Round clock from the newest snapshot (the host decides when time is up). */
  readonly round: RoundView = { phase: 'free', ticksLeft: 0, score: 0, allPacked: false, lateTicks: 0, progress: 0 };
  /** On the road: the van's driving state (wheels, speed), from the newest snapshot. */
  drive: DriveView | null = null;
  private snaps: Snapshot[] = [];
  private renderTick = -1;
  /** Seconds since the last snapshot arrived (for "host paused" detection). */
  sinceSnapshot = 0;

  constructor(itemIds: string[], readonly stage: 'yard' | 'track' = 'yard', readonly driver = -1) {
    this.vanXf.pz = TUNING.van.posZ;
    this.items = itemIds.map((id, i) => {
      const def = getItemDef(id);
      const xf = newXf();
      xf.py = itemRestHeight(def);
      return { id: i, def, xf, prev: { ...xf }, holders: [], maxDim: Math.max(...def.parts.map((p) => Math.max(...p.size))), damage: 0 };
    });
    this.players = [0, 1].map((id) => ({
      id, xf: newXf(), prev: newXf(), vel: { x: 0, y: 0, z: 0 }, groundVel: { x: 0, y: 0, z: 0 },
      grounded: true, hold: null, charging: false, charge: 0, candidate: -1, facing: Math.PI,
    }));
  }

  push(s: Snapshot) {
    if (s.items.length !== this.items.length || s.players.length !== this.players.length) return;
    const last = this.snaps[this.snaps.length - 1];
    if (last && s.tick <= last.tick) return; // stale or duplicate
    this.snaps.push(s);
    if (this.snaps.length > MAX_BUFFER) this.snaps.shift();
    this.sinceSnapshot = 0;
    Object.assign(this.round, s.round);
    if (this.renderTick < 0) this.renderTick = s.tick - INTERP_DELAY_TICKS;
  }

  get hasState() { return this.snaps.length > 0; }

  /** Advance the playback clock and write interpolated transforms. */
  update(dt: number) {
    this.sinceSnapshot += dt;
    const n = this.snaps.length;
    if (!n) return;
    const newest = this.snaps[n - 1];
    // Keep playback ~INTERP_DELAY_TICKS behind the newest snapshot: nudge the
    // clock rate a little rather than jumping, unless we're far off.
    const target = newest.tick - INTERP_DELAY_TICKS;
    const err = target - this.renderTick;
    if (Math.abs(err) > 30) this.renderTick = target;
    else this.renderTick += dt * 60 * (1 + Math.max(-0.1, Math.min(0.1, err * 0.02)));
    const rt = Math.min(this.renderTick, newest.tick);

    let a = this.snaps[0], b = newest;
    for (let i = 0; i < n - 1; i++) {
      if (this.snaps[i].tick <= rt && this.snaps[i + 1].tick >= rt) { a = this.snaps[i]; b = this.snaps[i + 1]; break; }
    }
    if (rt <= a.tick) b = a;
    const t = b.tick > a.tick ? (rt - a.tick) / (b.tick - a.tick) : 0;
    this.tick = Math.round(rt);

    this.items.forEach((it, i) => {
      const sa = a.items[i], sb = b.items[i];
      lerpXf(it.xf, sa, sb, t);
      Object.assign(it.prev, it.xf);
      it.holders = newest.items[i].holders;
      it.damage = newest.items[i].damage;
    });
    if (a.van && b.van) {
      lerpXf(this.vanXf, a.van.xf, b.van.xf, t);
      Object.assign(this.vanPrev, this.vanXf);
      // Wheels: interpolate the suspension and spin so they don't stutter at 20 Hz.
      const da = a.van.drive, db = b.van.drive;
      this.drive = {
        ...db,
        speed: da.speed + (db.speed - da.speed) * t,
        steer: da.steer + (db.steer - da.steer) * t,
        wheels: db.wheels.map((w, k) => ({ ...w, y: da.wheels[k].y + (w.y - da.wheels[k].y) * t, spin: da.wheels[k].spin + (w.spin - da.wheels[k].spin) * t, steer: k < 2 ? da.steer + (db.steer - da.steer) * t : 0 })),
      };
    }
    this.players.forEach((p, i) => {
      const sa = a.players[i], sb = b.players[i], sn = newest.players[i];
      p.xf.px = sa.px + (sb.px - sa.px) * t;
      p.xf.py = sa.py + (sb.py - sa.py) * t;
      p.xf.pz = sa.pz + (sb.pz - sa.pz) * t;
      let df = sb.facing - sa.facing;
      while (df > Math.PI) df -= Math.PI * 2;
      while (df < -Math.PI) df += Math.PI * 2;
      p.facing = sa.facing + df * t;
      p.xf.qx = 0; p.xf.qy = Math.sin(p.facing / 2); p.xf.qz = 0; p.xf.qw = Math.cos(p.facing / 2);
      Object.assign(p.prev, p.xf);
      p.vel = { x: sb.vx, y: sb.vy, z: sb.vz };
      p.groundVel = { x: sb.gx, y: sb.gy, z: sb.gz };
      p.grounded = sb.grounded;
      // Discrete state comes from the newest snapshot so buttons respond quickly.
      p.hold = sn.hold >= 0 ? { item: sn.hold } : null;
      p.candidate = sn.candidate;
      p.charging = sn.charging;
      p.charge = sn.charge;
    });
  }

  itemsInVan(): number {
    let n = 0;
    for (const it of this.items) if (inCargo(it.xf.px, it.xf.py, it.xf.pz, 0, this.stage === 'track' ? this.vanXf : undefined)) n++;
    return n;
  }
}

function lerpXf(out: Xf, a: Xf, b: Xf, t: number) {
  out.px = a.px + (b.px - a.px) * t;
  out.py = a.py + (b.py - a.py) * t;
  out.pz = a.pz + (b.pz - a.pz) * t;
  // nlerp along the shortest arc
  const s = a.qx * b.qx + a.qy * b.qy + a.qz * b.qz + a.qw * b.qw < 0 ? -1 : 1;
  let x = a.qx + (b.qx * s - a.qx) * t, y = a.qy + (b.qy * s - a.qy) * t;
  let z = a.qz + (b.qz * s - a.qz) * t, w = a.qw + (b.qw * s - a.qw) * t;
  const l = Math.hypot(x, y, z, w) || 1;
  x /= l; y /= l; z /= l; w /= l;
  out.qx = x; out.qy = y; out.qz = z; out.qw = w;
}
