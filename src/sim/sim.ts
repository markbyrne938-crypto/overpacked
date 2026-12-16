import RAPIER from '@dimforge/rapier3d-compat';
import { TUNING } from '../config/tuning';
import { ITEM_DEFS, MILESTONE1_ITEMS, getItemDef, type ItemDef } from './items/defs';
import { colliderForPart, minDimension, partVolume } from './build';
import { rampPart, vanParts, inCargo, eulerToQuat } from './van';
import { Rng } from './rng';
import { emptyInput, type PlayerInput } from './input';
import { type V3, type Q, v3, len, lenXZ, clampLen, qYaw } from './math';
import { updatePlayer, type PlayerEntity } from './characters/player';
import { updateHolds } from './characters/carry';

export const DT = 1 / 60;

import { newXf as xf, type Xf, type WorldView, type RoundView, type Phase } from './view-state';
export type { Xf } from './view-state';

export interface ItemEntity {
  id: number;
  def: ItemDef;
  body: RAPIER.RigidBody;
  colliders: RAPIER.Collider[];
  xf: Xf;
  prev: Xf;
  holders: number[]; // player ids currently holding this item
  lastTouchedBy: number; // -1 = nobody yet (blame tracking grows from this)
  spawn: V3;
  maxDim: number;
}

export type SimEvent =
  | { type: 'impact'; x: number; y: number; z: number; force: number; item: number }
  | { type: 'grab'; player: number; item: number }
  | { type: 'release'; player: number; item: number; reason: 'drop' | 'break' | 'throw' }
  | { type: 'throw'; player: number; item: number; power: number }
  | { type: 'shove'; player: number; target: 'player' | 'item'; id: number }
  | { type: 'jump'; player: number }
  | { type: 'land'; player: number; speed: number }
  | { type: 'respawn'; kind: 'item' | 'player'; id: number }
  | { type: 'round'; phase: Phase }
  | { type: 'restart' };

export interface SimOptions {
  seed: number;
  items?: string[];
  /** Play a timed round (countdown, then TUNING.round.packTime). Default: untimed sandbox. */
  timed?: boolean;
}

type Owner = { kind: 'item' | 'player' | 'static'; id: number };

let rapierReady: Promise<void> | null = null;
/** Must be awaited once before creating a Sim (loads the physics WASM). */
export function initPhysics(): Promise<void> {
  if (!rapierReady) rapierReady = RAPIER.init();
  return rapierReady;
}

/**
 * The whole game state. No rendering, no DOM, no input devices: step() takes
 * one PlayerInput per player and advances exactly one 1/60 s tick.
 */
export class Sim implements WorldView {
  readonly world: RAPIER.World;
  readonly rng: Rng;
  readonly players: PlayerEntity[] = [];
  readonly items: ItemEntity[] = [];
  readonly events: SimEvent[] = [];
  readonly owners = new Map<number, Owner>(); // collider handle -> owner
  /** Body handle pairs that must not collide (a holder and its held item). */
  readonly ignorePairs = new Set<string>();
  tick = 0;
  private eventQueue: RAPIER.EventQueue;
  private hooks: RAPIER.PhysicsHooks;
  readonly vanXf: Xf = xf();
  readonly round: RoundView = { phase: 'free', ticksLeft: 0, score: 0, allPacked: false };
  private allInTicks = 0;

  constructor(opts: SimOptions) {
    this.rng = new Rng(opts.seed);
    if (opts.timed) {
      const r = TUNING.round;
      if (r.countdown > 0) Object.assign(this.round, { phase: 'countdown', ticksLeft: Math.round(r.countdown / DT) });
      else Object.assign(this.round, { phase: 'pack', ticksLeft: Math.round(r.packTime / DT) });
    }
    const g = TUNING.world.gravity;
    this.world = new RAPIER.World({ x: 0, y: -g, z: 0 });
    this.world.timestep = DT;
    this.eventQueue = new RAPIER.EventQueue(true);
    const pairs = this.ignorePairs;
    this.hooks = {
      filterContactPair: (_c1, _c2, b1, b2) =>
        pairs.has(pairKey(b1, b2)) ? null : RAPIER.SolverFlags.COMPUTE_IMPULSE,
      filterIntersectionPair: () => true,
    };
    this.buildStatic();
    this.buildPlayers();
    this.buildItems(opts.items ?? MILESTONE1_ITEMS);
    this.captureTransforms();
    this.captureTransforms();
  }

  // ---------------------------------------------------------------- building

  private buildStatic() {
    const ground = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.5, 0));
    this.addStaticCollider(RAPIER.ColliderDesc.cuboid(40, 0.5, 40).setFriction(0.8), ground);

    // Low fence around the yard so thrown things mostly stay in play.
    const fence = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    for (const [x, z, hx, hz] of yardFence()) {
      this.addStaticCollider(RAPIER.ColliderDesc.cuboid(hx, 0.5, hz).setTranslation(x, 0.5, z), fence);
    }

    const v = TUNING.van;
    this.vanXf.pz = v.posZ;
    const van = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, 0, v.posZ));
    for (const p of [...vanParts(), rampPart()]) {
      if (p.collide === false) continue;
      this.addStaticCollider(colliderForPart(p).setFriction(0.7), van);
    }
  }

  private addStaticCollider(desc: RAPIER.ColliderDesc, body: RAPIER.RigidBody) {
    const c = this.world.createCollider(desc, body);
    this.owners.set(c.handle, { kind: 'static', id: -1 });
  }

  private buildPlayers() {
    const t = TUNING.player;
    const starts: V3[] = [v3(-2.2, 1.2, 9.6), v3(2.2, 1.2, 9.6)];
    for (let i = 0; i < 2; i++) {
      const s = starts[i];
      const body = this.world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic()
          .setTranslation(s.x, s.y, s.z)
          .lockRotations()
          .setLinearDamping(t.linearDamping)
          .setCanSleep(false)
          .setCcdEnabled(true),
      );
      const vol = Math.PI * t.radius * t.radius * (2 * t.halfHeight + (4 / 3) * t.radius);
      const collider = this.world.createCollider(
        RAPIER.ColliderDesc.capsule(t.halfHeight, t.radius)
          .setDensity(t.mass / vol)
          .setFriction(0.0)
          .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min)
          .setRestitution(0)
          .setActiveHooks(RAPIER.ActiveHooks.FILTER_CONTACT_PAIRS),
        body,
      );
      this.owners.set(collider.handle, { kind: 'player', id: i });
      this.players.push({
        id: i,
        body,
        collider,
        xf: xf(),
        prev: xf(),
        facing: Math.PI, // face the van (-Z)
        hold: null,
        charge: 0,
        charging: false,
        grounded: false,
        airTicks: 0,
        jumpBuffer: 0,
        prevInput: emptyInput(),
        lastVy: 0,
        spawn: s,
        groundVel: v3(),
        candidate: -1,
        vel: v3(),
      });
    }
  }

  private buildItems(ids: string[]) {
    // Spread items over shuffled slots on the driveway.
    const slots: V3[] = [];
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 4; col++) slots.push(v3(-4.8 + col * 3.2, 0, 1.6 + row * 2.6));
    }
    this.rng.shuffle(slots);
    ids.forEach((id, i) => {
      const def = getItemDef(id);
      const slot = slots[i % slots.length];
      const pos = v3(slot.x + this.rng.range(-0.4, 0.4), 0, slot.z + this.rng.range(-0.3, 0.3));
      pos.y = itemRestHeight(def) + 0.05 + Math.floor(i / slots.length) * 2;
      const yaw = this.rng.range(-0.5, 0.5) + (this.rng.next() < 0.5 ? 0 : Math.PI / 2);
      this.items.push(this.createItem(def, pos, qYaw(yaw)));
    });
  }

  createItem(def: ItemDef, pos: V3, rot: Q): ItemEntity {
    const ti = TUNING.items;
    const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(pos.x, pos.y, pos.z)
      .setRotation(rot)
      .setLinearDamping(ti.linearDamping)
      .setAngularDamping(ti.angularDamping)
      .setCcdEnabled(minDimension(def.parts) < ti.ccdMaxSize);
    const body = this.world.createRigidBody(bodyDesc);
    const solid = def.parts.filter((p) => p.collide !== false);
    const totalVol = solid.reduce((s, p) => s + partVolume(p), 0);
    const density = def.mass / totalVol;
    const id = this.items.length;
    const colliders: RAPIER.Collider[] = [];
    for (const p of solid) {
      const c = this.world.createCollider(
        colliderForPart(p)
          .setDensity(density)
          .setFriction(def.friction)
          .setRestitution(def.restitution)
          .setActiveEvents(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS)
          .setContactForceEventThreshold(TUNING.impacts.eventThreshold),
        body,
      );
      this.owners.set(c.handle, { kind: 'item', id });
      colliders.push(c);
    }
    return {
      id,
      def,
      body,
      colliders,
      xf: xf(),
      prev: xf(),
      holders: [],
      lastTouchedBy: -1,
      spawn: { ...pos },
      maxDim: Math.max(...def.parts.map((p) => Math.max(...p.size))),
    };
  }

  // ---------------------------------------------------------------- stepping

  step(inputs: readonly PlayerInput[]) {
    const w = TUNING.world;
    this.world.gravity = { x: 0, y: -w.gravity, z: 0 };
    this.world.integrationParameters.numSolverIterations = w.solverIterations;

    const frozen = this.round.phase === 'countdown' || this.round.phase === 'over';
    for (const p of this.players) {
      updatePlayer(this, p, frozen ? emptyInput() : inputs[p.id] ?? emptyInput());
    }
    updateHolds(this);

    this.world.step(this.eventQueue, this.hooks);
    this.tick++;
    this.advanceRound();

    this.eventQueue.drainContactForceEvents((e) => {
      const a = this.owners.get(e.collider1());
      const b = this.owners.get(e.collider2());
      const item = a?.kind === 'item' ? a : b?.kind === 'item' ? b : null;
      if (!item) return;
      const t = this.items[item.id].body.translation();
      this.events.push({ type: 'impact', x: t.x, y: t.y, z: t.z, force: e.maxForceMagnitude(), item: item.id });
    });

    this.enforceLimits();
    this.captureTransforms();
  }

  /** Speed caps and recovery from falling out of the world. */
  private enforceLimits() {
    const w = TUNING.world;
    const cap = (b: RAPIER.RigidBody) => {
      const lv = b.linvel();
      if (len(lv) > w.maxLinearSpeed) b.setLinvel(clampLen(lv, w.maxLinearSpeed), true);
      const av = b.angvel();
      if (len(av) > w.maxAngularSpeed) b.setAngvel(clampLen(av, w.maxAngularSpeed), true);
    };
    for (const it of this.items) {
      cap(it.body);
      const t = it.body.translation();
      if (t.y < w.killY || !isFinite(t.x + t.y + t.z) || Math.abs(t.x) > 60 || Math.abs(t.z) > 60) {
        this.releaseAllHolders(it, 'break');
        it.body.setTranslation({ x: it.spawn.x, y: it.spawn.y + 1.5, z: it.spawn.z }, true);
        it.body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
        it.body.setLinvel(v3(), true);
        it.body.setAngvel(v3(), true);
        this.events.push({ type: 'respawn', kind: 'item', id: it.id });
      }
    }
    for (const p of this.players) {
      cap(p.body);
      const t = p.body.translation();
      if (t.y < w.killY || !isFinite(t.x + t.y + t.z) || Math.abs(t.x) > 60 || Math.abs(t.z) > 60) {
        p.body.setTranslation({ x: p.spawn.x, y: p.spawn.y + 1, z: p.spawn.z }, true);
        p.body.setLinvel(v3(), true);
        this.events.push({ type: 'respawn', kind: 'player', id: p.id });
      }
    }
  }

  releaseAllHolders(it: ItemEntity, reason: 'drop' | 'break' | 'throw') {
    for (const pid of [...it.holders]) this.release(this.players[pid], reason);
  }

  grab(p: PlayerEntity, it: ItemEntity, localAnchor: V3, rel: Q) {
    if (it.holders.length >= 2 || p.hold) return;
    p.hold = { item: it.id, anchor: localAnchor, rel };
    it.holders.push(p.id);
    it.lastTouchedBy = p.id;
    this.ignorePairs.add(pairKey(p.body.handle, it.body.handle));
    it.body.wakeUp();
    this.events.push({ type: 'grab', player: p.id, item: it.id });
  }

  release(p: PlayerEntity, reason: 'drop' | 'break' | 'throw') {
    if (!p.hold) return;
    const it = this.items[p.hold.item];
    it.holders = it.holders.filter((h) => h !== p.id);
    this.ignorePairs.delete(pairKey(p.body.handle, it.body.handle));
    p.hold = null;
    this.events.push({ type: 'release', player: p.id, item: it.id, reason });
  }

  private captureTransforms() {
    const copy = (dst: Xf, src: Xf) => Object.assign(dst, src);
    const read = (dst: Xf, b: RAPIER.RigidBody) => {
      const t = b.translation();
      const r = b.rotation();
      dst.px = t.x; dst.py = t.y; dst.pz = t.z;
      dst.qx = r.x; dst.qy = r.y; dst.qz = r.z; dst.qw = r.w;
    };
    for (const it of this.items) {
      copy(it.prev, it.xf);
      read(it.xf, it.body);
    }
    for (const p of this.players) {
      copy(p.prev, p.xf);
      read(p.xf, p.body);
      const lv = p.body.linvel();
      p.vel.x = lv.x; p.vel.y = lv.y; p.vel.z = lv.z;
      const q = qYaw(p.facing);
      p.xf.qx = q.x; p.xf.qy = q.y; p.xf.qz = q.z; p.xf.qw = q.w;
    }
  }

  /** Test/setup helper: put a player somewhere, standing still, facing `yaw`. */
  placePlayer(pid: number, x: number, z: number, yaw: number) {
    const p = this.players[pid];
    this.release(p, 'drop');
    const t = TUNING.player;
    p.body.setTranslation({ x, y: t.halfHeight + t.radius + 0.02, z }, true);
    p.body.setLinvel(v3(), true);
    p.facing = yaw;
  }

  // ---------------------------------------------------------------- queries

  /** Round clock: countdown -> pack -> over (time up, or everything packed for a moment). */
  private advanceRound() {
    const r = this.round;
    if (r.phase === 'countdown') {
      if (--r.ticksLeft <= 0) {
        r.phase = 'pack';
        r.ticksLeft = Math.round(TUNING.round.packTime / DT);
        this.events.push({ type: 'round', phase: 'pack' });
      }
    } else if (r.phase === 'pack') {
      r.ticksLeft--;
      const inVan = this.itemsInVan();
      this.allInTicks = inVan === this.items.length ? this.allInTicks + 1 : 0;
      const allPacked = this.allInTicks >= TUNING.round.allPackedHold / DT;
      if (allPacked || r.ticksLeft <= 0) {
        r.phase = 'over';
        r.ticksLeft = Math.max(0, r.ticksLeft);
        r.score = inVan;
        r.allPacked = allPacked;
        this.events.push({ type: 'round', phase: 'over' });
      }
    }
  }

  drainEvents(): SimEvent[] {
    return this.events.splice(0, this.events.length);
  }

  /** Items whose centre is inside the van's cargo area. */
  itemsInVan(): number {
    let n = 0;
    for (const it of this.items) if (inCargo(it.xf.px, it.xf.py, it.xf.pz)) n++;
    return n;
  }

  free() {
    this.eventQueue.free();
    this.world.free();
  }
}

export function pairKey(a: number, b: number) {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

/** Height of the body origin above the ground when resting upright. */
export function itemRestHeight(def: ItemDef): number {
  let minY = Infinity;
  for (const p of def.parts) {
    if (p.collide === false) continue;
    const py = p.pos?.[1] ?? 0;
    minY = Math.min(minY, py - p.size[1] / 2);
  }
  return -minY;
}

/** Fence segments around the yard: [x, z, halfX, halfZ]. Open towards the van. */
export function yardFence(): [number, number, number, number][] {
  return [
    [-9, 3, 0.08, 9], // left
    [9, 3, 0.08, 9], // right
    [0, 12, 9, 0.08], // back (behind the players)
    [-5.15, -6, 3.85, 0.08], // front-left, beside the van
    [5.15, -6, 3.85, 0.08], // front-right
  ];
}

export { ITEM_DEFS, eulerToQuat };
