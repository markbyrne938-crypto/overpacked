import { emptyInput, type PlayerInput } from './input';
import type { Sim } from './sim';
import { inCargo } from './van';
import { TUNING } from '../config/tuning';

/**
 * The solo-mode helper: a computer-controlled partner that plays player 2.
 * Headless and deterministic (same inputs, same choices), so it runs on the
 * phone like any other input source and is unit-tested in Node.
 *
 * What it does, in priority order:
 *  1. You picked up (or are about to pick up) something heavy: it comes and
 *     takes the other end, then copies your moves so you carry it together.
 *  2. Otherwise it carries light things to the van on its own.
 *  3. Only heavy things left: it waits at one, holding its end, for you.
 * It says what it's doing in short lines (`say`) for a speech bubble.
 */

type Task =
  | { kind: 'idle' }
  | { kind: 'fetch'; item: number; ticks: number } // walk to a light item and pick it up
  | { kind: 'deliver'; item: number; ticks: number; dropping?: boolean } // carry it up the ramp and put it down
  | { kind: 'leave'; ticks: number } // step back out of the van
  | { kind: 'help'; item: number; ticks: number } // take the other end of a heavy item
  | { kind: 'carry'; item: number; ticks: number }; // carrying it together: mirror the human

const SPEED = 0.85; // a touch slower than a person, so you still matter
const RAMP_FOOT_Z = TUNING.van.posZ + TUNING.van.rampLength + 0.9;
const FETCH_TICKS = 60 * 8;
const DELIVER_TICKS = 60 * 12;
const HELP_TICKS = 60 * 8;
const GIVE_UP_TICKS = 60 * 10; // ignore an item this long after failing with it

export class Helper {
  private task: Task = { kind: 'idle' };
  private tick = 0;
  private skip = new Map<number, number>(); // item -> tick until which it's skipped
  private stuckTicks = 0;
  private jiggle = 0;
  private dropped = 0;
  /** Latest thing it said, and the tick it said it (for a speech bubble). */
  say = '';
  saidAt = -1;

  constructor(readonly pid: number, readonly partner: number) {}

  /** This tick's input for the helper. `human` is the partner's input this tick (world space). */
  input(sim: Sim, human: PlayerInput): PlayerInput {
    this.tick++;
    const phase = sim.round.phase;
    if (phase === 'countdown' || phase === 'over') {
      if (phase === 'over' && this.task.kind !== 'idle') { this.task = { kind: 'idle' }; }
      return emptyInput();
    }
    const me = sim.players[this.pid];
    const you = sim.players[this.partner];

    // 1. Heavy item in your hands (or right in front of you): go and help.
    const yourHeavy = you.hold ? you.hold.item : you.candidate;
    if (yourHeavy >= 0 && sim.items[yourHeavy].def.carry === 'two' && !inCargo(sim.items[yourHeavy].xf.px, sim.items[yourHeavy].xf.py, sim.items[yourHeavy].xf.pz)) {
      const t = this.task;
      const busyWithIt = (t.kind === 'help' || t.kind === 'carry') && t.item === yourHeavy;
      if (!busyWithIt && t.kind !== 'deliver') {
        if (me.hold && me.hold.item !== yourHeavy) return this.press('grab'); // put down whatever we had first
        this.setTask({ kind: me.hold ? 'carry' : 'help', item: yourHeavy, ticks: 0 }, `I'll get the other end!`);
      }
    }

    switch (this.task.kind) {
      case 'idle': return this.choose(sim);
      case 'fetch': return this.doFetch(sim, this.task);
      case 'deliver': return this.doDeliver(sim, this.task);
      case 'leave': return this.doLeave(sim, this.task);
      case 'help': return this.doHelp(sim, this.task);
      case 'carry': return this.doCarry(sim, this.task, human);
    }
  }

  // ---------------------------------------------------------------- choosing

  private choose(sim: Sim): PlayerInput {
    const me = sim.players[this.pid];
    const you = sim.players[this.partner];
    if (me.hold) return this.press('grab');
    if (inCargo(me.xf.px, me.xf.py + 0.5, me.xf.pz)) { this.setTask({ kind: 'leave', ticks: 0 }); return emptyInput(); }

    const free = sim.items.filter((it) =>
      !inCargo(it.xf.px, it.xf.py, it.xf.pz) &&
      it.holders.length === 0 &&
      (this.skip.get(it.id) ?? 0) < this.tick &&
      it.id !== you.candidate);
    const light = free.filter((it) => it.def.carry === 'one');
    const near = (a: typeof free) => a.sort((p, q) => dist(me, p) - dist(me, q))[0];

    const pick = near(light);
    if (pick) {
      this.setTask({ kind: 'fetch', item: pick.id, ticks: 0 }, `Getting the ${pick.def.name.toLowerCase()}`);
      return emptyInput();
    }
    const heavy = near(free.filter((it) => it.def.carry === 'two'));
    if (heavy) {
      this.setTask({ kind: 'help', item: heavy.id, ticks: 0 }, `Help me with the ${heavy.def.name.toLowerCase()}!`);
      return emptyInput();
    }
    return emptyInput(); // nothing left to do
  }

  private setTask(t: Task, say?: string) {
    this.task = t;
    this.stuckTicks = 0;
    if (say && say !== this.say) { this.say = say; this.saidAt = this.tick; }
  }

  private giveUp(item: number) {
    this.skip.set(item, this.tick + GIVE_UP_TICKS);
    this.task = { kind: 'idle' };
  }

  // ---------------------------------------------------------------- tasks

  private doFetch(sim: Sim, t: Extract<Task, { kind: 'fetch' }>): PlayerInput {
    const me = sim.players[this.pid];
    const it = sim.items[t.item];
    if (me.hold) {
      if (me.hold.item === t.item) { this.setTask({ kind: 'deliver', item: t.item, ticks: 0 }); return emptyInput(); }
      return this.press('grab');
    }
    if (++t.ticks > FETCH_TICKS || it.holders.length > 0 || inCargo(it.xf.px, it.xf.py, it.xf.pz)) { this.giveUp(t.item); return emptyInput(); }
    return this.approach(sim, t.item);
  }

  private doDeliver(sim: Sim, t: Extract<Task, { kind: 'deliver' }>): PlayerInput {
    const me = sim.players[this.pid];
    const v = TUNING.van;
    const insideVan = me.xf.pz < v.posZ + 0.2 && Math.abs(me.xf.px) < v.cargoWidth / 2;
    if (!me.hold) {
      // Put down (or dropped by accident): back out and find the next thing.
      if (t.dropping) this.dropped++;
      this.setTask(insideVan ? { kind: 'leave', ticks: 0 } : { kind: 'idle' }, t.dropping ? 'In it goes!' : undefined);
      return emptyInput();
    }
    if (t.dropping) return this.press('grab'); // keep pressing until it lets go
    if (++t.ticks > DELIVER_TICKS) { this.giveUp(t.item); t.dropping = true; return this.press('grab'); }
    // Drop spots spread across the cargo floor, deepest first.
    const slots = [[0, -5.9], [-0.55, -5.4], [0.55, -5.4], [0, -4.9], [-0.55, -4.4], [0.55, -4.4]];
    const [sx, sz] = slots[this.dropped % slots.length];
    if (!insideVan && (Math.abs(me.xf.px) > 0.35 || me.xf.pz > RAMP_FOOT_Z + 0.6)) {
      // Beside the van? Walk back past its rear first; then line up behind the ramp.
      if (me.xf.pz < RAMP_FOOT_Z - 0.3 && Math.abs(me.xf.px) > 0.35) return this.walk(sim, me.xf.px, RAMP_FOOT_Z + 0.8, 0.25);
      return this.walk(sim, 0, RAMP_FOOT_Z, 0.25);
    }
    const reached = Math.hypot(me.xf.px - sx, me.xf.pz - sz) < 0.35;
    const item = sim.items[t.item];
    // Put it down at the spot, or once well inside (never by the door, where tall things topple out).
    if (reached || (me.xf.pz < v.posZ - 1.4 && inCargo(item.xf.px, item.xf.py, item.xf.pz, -0.25) && me.xf.pz < sz + 0.4)) {
      t.dropping = true;
      return this.press('grab');
    }
    return this.walk(sim, sx, sz, 0.2);
  }

  private doLeave(sim: Sim, t: Extract<Task, { kind: 'leave' }>): PlayerInput {
    const me = sim.players[this.pid];
    if (me.hold) return this.press('grab');
    if (++t.ticks > 60 * 5 || me.xf.pz > RAMP_FOOT_Z) { this.task = { kind: 'idle' }; return emptyInput(); }
    return this.walk(sim, 0, RAMP_FOOT_Z + 0.5, 0.3);
  }

  private doHelp(sim: Sim, t: Extract<Task, { kind: 'help' }>): PlayerInput {
    const me = sim.players[this.pid];
    const it = sim.items[t.item];
    if (me.hold) {
      if (me.hold.item === t.item) { this.setTask({ kind: 'carry', item: t.item, ticks: 0 }); return emptyInput(); }
      return this.press('grab');
    }
    if (inCargo(it.xf.px, it.xf.py, it.xf.pz)) { this.task = { kind: 'idle' }; return emptyInput(); }
    if (++t.ticks > HELP_TICKS) { this.giveUp(t.item); return emptyInput(); }
    // Go to the far side from you, so we hold opposite ends.
    const you = sim.players[this.partner];
    let ax = it.xf.px - you.xf.px, az = it.xf.pz - you.xf.pz;
    if (!you.hold && Math.hypot(ax, az) > 3) { ax = me.xf.px - it.xf.px; az = me.xf.pz - it.xf.pz; } // you're far away: any end will do
    return this.approach(sim, t.item, ax, az);
  }

  private doCarry(sim: Sim, t: Extract<Task, { kind: 'carry' }>, human: PlayerInput): PlayerInput {
    const me = sim.players[this.pid];
    const you = sim.players[this.partner];
    const it = sim.items[t.item];
    t.ticks++;
    if (!me.hold) { this.task = { kind: 'idle' }; return emptyInput(); }
    const youHold = you.hold?.item === t.item;
    if (inCargo(it.xf.px, it.xf.py, it.xf.pz, -0.2)) {
      if (t.ticks < 1e6) { t.ticks = 1e6; this.say = 'Teamwork!'; this.saidAt = this.tick; }
      return this.press('grab'); // until it lets go; then the !me.hold check above moves on
    }
    if (!youHold) {
      // Waiting for you to take the other end; let go if you wander off for long.
      if (t.ticks > 60 * 20 && Math.hypot(you.xf.px - it.xf.px, you.xf.pz - it.xf.pz) > 4) {
        this.giveUp(t.item);
        return this.press('grab');
      }
      if (t.ticks === 1) { this.say = `Grab the other end!`; this.saidAt = this.tick; }
      return emptyInput();
    }
    if (t.ticks % 600 === 2) { this.say = 'Lift! Lead the way'; this.saidAt = this.tick; }
    // Carrying together: copy your moves so we walk as one.
    return { ...emptyInput(), moveX: human.moveX, moveZ: human.moveZ };
  }

  // ---------------------------------------------------------------- moving

  /** Walk up to an item (from direction (ax, az) if given) and press grab once it's in reach. */
  private approach(sim: Sim, item: number, ax?: number, az?: number): PlayerInput {
    const me = sim.players[this.pid];
    const it = sim.items[item];
    if (me.candidate === item) return this.tick % 2 === 0 ? { ...emptyInput(), grab: true } : emptyInput();
    if (ax === undefined || az === undefined) { ax = me.xf.px - it.xf.px; az = me.xf.pz - it.xf.pz; }
    const al = Math.hypot(ax, az) || 1;
    const r = it.def.carry === 'two' ? it.maxDim * 0.5 + 0.35 : it.maxDim * 0.35 + 0.45;
    const tx = it.xf.px + (ax / al) * r, tz = it.xf.pz + (az / al) * r;
    if (Math.hypot(tx - me.xf.px, tz - me.xf.pz) > 0.3) return this.walk(sim, tx, tz, 0.1);
    // At the spot: shuffle towards the item so it comes into reach.
    const fx = it.xf.px - me.xf.px, fz = it.xf.pz - me.xf.pz;
    const fl = Math.hypot(fx, fz) || 1;
    return { ...emptyInput(), moveX: (fx / fl) * 0.25, moveZ: (fz / fl) * 0.25 };
  }

  /** Walk towards (x, z), sliding sideways for a moment if we're stuck on something. */
  private walk(sim: Sim, x: number, z: number, tol: number): PlayerInput {
    const me = sim.players[this.pid];
    let dx = x - me.xf.px, dz = z - me.xf.pz;
    const d = Math.hypot(dx, dz);
    if (d < tol) return emptyInput();
    dx /= d; dz /= d;
    const speed = Math.hypot(me.vel.x, me.vel.z);
    this.stuckTicks = speed < 0.4 ? this.stuckTicks + 1 : 0;
    if (this.stuckTicks > 40) { this.jiggle = 30; this.stuckTicks = 0; }
    if (this.jiggle > 0) {
      this.jiggle--;
      const side = this.tick % 240 < 120 ? 1 : -1;
      const ox = -dz * side, oz = dx * side;
      return { ...emptyInput(), moveX: (ox * 0.8 + dx * 0.2) * SPEED, moveZ: (oz * 0.8 + dz * 0.2) * SPEED, jump: this.jiggle === 29 };
    }
    const s = Math.min(1, d / 0.6) * SPEED;
    return { ...emptyInput(), moveX: dx * s, moveZ: dz * s };
  }

  private press(key: 'grab'): PlayerInput {
    return this.tick % 2 === 0 ? { ...emptyInput(), [key]: true } : emptyInput();
  }
}

const dist = (p: { xf: { px: number; pz: number } }, it: { xf: { px: number; pz: number } }) =>
  Math.hypot(p.xf.px - it.xf.px, p.xf.pz - it.xf.pz);
