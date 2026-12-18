import RAPIER from '@dimforge/rapier3d-compat';
import { TUNING } from '../config/tuning';
import { ITEM_DEFS, MILESTONE1_ITEMS, getItemDef, type ItemDef } from './items/defs';
import { colliderForPart, minDimension, partVolume } from './build';
import { rampPart, vanParts, inCargo, eulerToQuat, toVanFrame } from './van';
import { Vehicle, type DriveView } from './vehicle';
import { buildTrack, START as TRACK_START, groundHeight, RouteTracker, FINISH_S, SECTIONS } from './track';
import { Rng } from './rng';
import { emptyInput, type PlayerInput } from './input';
import { type V3, type Q, v3, len, lenXZ, clampLen, qYaw, rotate, qMul, qConj } from './math';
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
  damage: number; // 0..1 of its value
  lastHit: number; // tick of the last counted hit
  lost: boolean; // left the map on the road (gone for good)
}

/** One packed item, as it sits in the van (van frame), carried from the yard to the road. */
export interface CargoItem {
  id: string;
  /** Index of the item in the packing round (to match the invoice up). */
  from: number;
  x: number; y: number; z: number;
  qx: number; qy: number; qz: number; qw: number;
  damage: number;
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
  | { type: 'horn' }
  | { type: 'fellOut'; player: number }
  | { type: 'rescued'; player: number }
  | { type: 'vanRecovered' }
  | { type: 'damage'; item: number; amount: number; total: number; x: number; y: number; z: number }
  | { type: 'restart' };

export interface SimOptions {
  seed: number;
  items?: string[];
  /** Play a timed round (countdown, then TUNING.round.packTime). Default: untimed sandbox. */
  timed?: boolean;
  /** 'yard': packing (the van is parked). 'track': the driving prototype. */
  stage?: 'yard' | 'track';
  /** Who drives on the track (the other player rides in the back). */
  driver?: number;
  /** Track: what's in the van (from the packing round). Without it, a test load. */
  cargo?: CargoItem[];
}

/** Where things start in the van for a test drive (van frame: x across, z towards the cab is -). */
export const TEST_LOAD: { id: string; x: number; z: number; yaw: number; lift?: number }[] = [
  { id: 'fridge', x: -0.55, z: -2.75, yaw: 0 },
  { id: 'sofa', x: 0.52, z: -2.05, yaw: Math.PI / 2 },
  { id: 'gnome', x: -0.6, z: -1.0, yaw: 0 },
  { id: 'lamp', x: -0.62, z: -1.8, yaw: 0 }, // leans on the gnome when it tips
  { id: 'mattress', x: 0.38, z: -2.0, yaw: 0, lift: 1.0 },
];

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
  /** Van transform last tick (for render interpolation once it moves). */
  readonly vanPrev: Xf = xf();
  readonly stage: 'yard' | 'track';
  /** The van as a vehicle (track only). */
  vehicle: Vehicle | null = null;
  /** Player in the driver's seat (-1 in the yard). */
  driver = -1;
  private rescueTicks = 0;
  private hornHeld = false;
  readonly round: RoundView = { phase: 'free', ticksLeft: 0, score: 0, allPacked: false, lateTicks: 0, progress: 0 };
  private allInTicks = 0;
  private arriveTicks = 0;
  /** Track: how far along the route the van is. */
  route: RouteTracker | null = null;
  /** Track: where each item came from in the packing round (cargo order). */
  readonly cargoFrom: number[] = [];

  constructor(opts: SimOptions) {
    this.rng = new Rng(opts.seed);
    this.stage = opts.stage ?? 'yard';
    if (opts.timed) {
      const r = TUNING.round;
      if (r.countdown > 0) Object.assign(this.round, { phase: 'countdown', ticksLeft: Math.round(r.countdown / DT) });
      else this.startClock(opts.stage === 'track');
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
    if (this.stage === 'track') {
      buildTrack(this.world, (d, b) => this.addStaticCollider(d, b));
      const y = groundHeight(TRACK_START.x, TRACK_START.z) + 0.05;
      this.vehicle = new Vehicle(this.world, { x: TRACK_START.x, y, z: TRACK_START.z }, TRACK_START.yaw,
        (c) => this.owners.set(c.handle, { kind: 'static', id: -2 }));
      this.driver = opts.driver ?? 0;
      this.route = new RouteTracker(TRACK_START.x, TRACK_START.z);
      this.buildPlayers();
      this.loadVan(opts.items, opts.cargo);
      this.seatPlayers();
    } else {
      this.buildStatic();
      this.buildPlayers();
      this.buildItems(opts.items ?? MILESTONE1_ITEMS);
    }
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
        airRef: v3(),
        onVan: false,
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

  /** Van frame -> world, using the van's current pose. */
  vanToWorld(x: number, y: number, z: number): V3 {
    const b = this.vehicle!.body, t = b.translation();
    const o = rotate(b.rotation(), { x, y, z });
    return v3(t.x + o.x, t.y + o.y, t.z + o.z);
  }

  /** Put things in the back: the packed cargo, or for a test drive a test load (a custom list is stacked in rows). */
  private loadVan(ids?: string[], cargo?: CargoItem[]) {
    const v = TUNING.van;
    const vq = this.vehicle!.body.rotation();
    if (cargo) {
      // Exactly as packed (a hair higher, so nothing starts inside the floor).
      for (const c of cargo) {
        const it = this.createItem(getItemDef(c.id), this.vanToWorld(c.x, c.y + 0.02, c.z), qMul(vq, { x: c.qx, y: c.qy, z: c.qz, w: c.qw }));
        it.spawn = this.vanToWorld(c.x, c.y + 0.02, c.z);
        it.damage = c.damage;
        this.items.push(it);
        this.cargoFrom.push(c.from);
      }
      return;
    }
    const place = (id: string, x: number, z: number, yaw: number, lift = 0) => {
      const def = getItemDef(id);
      const p = this.vanToWorld(x, v.floorHeight + itemRestHeight(def) + 0.03 + lift, z);
      const it = this.createItem(def, p, qMul(vq, qYaw(yaw)));
      it.spawn = p;
      this.items.push(it);
    };
    if (!ids) { for (const l of TEST_LOAD) place(l.id, l.x, l.z, l.yaw, l.lift); return; }
    // Stress loads: a grid of rows, stacked in layers.
    ids.forEach((id, i) => {
      const col = i % 2, row = Math.floor(i / 2) % 4, layer = Math.floor(i / 8);
      place(id, col ? 0.5 : -0.5, -0.45 - row * 0.75, (i % 3) * 0.6, layer * 0.75);
    });
  }

  /** Driver in the cab (a passenger in the physics), rider standing in the back. */
  private seatPlayers() {
    const d = this.players[this.driver];
    d.body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
    d.collider.setEnabled(false);
    const seat = this.vehicle!.seat();
    d.body.setTranslation(seat, true);
    const rider = this.players[1 - this.driver];
    this.putRiderInVan(rider);
  }

  /** Stand the rider at the back of the cargo area, moving with the van. */
  putRiderInVan(p: PlayerEntity) {
    const t = TUNING.player, v = TUNING.van;
    this.release(p, 'drop');
    // Stand somewhere the load isn't: from the doors inwards, middle first.
    const cy = v.floorHeight + t.halfHeight + t.radius + 0.05;
    let spot = { x: 0.1, z: -0.55 };
    search: for (let z = -0.5; z > -v.cargoLength + 0.35; z -= 0.35) {
      for (const x of [0.1, -0.5, 0.6]) {
        if (this.clearOfItems(this.vanToWorld(x, cy, z), t.radius + 0.06, t.halfHeight + t.radius)) { spot = { x, z }; break search; }
      }
    }
    const pos = this.vanToWorld(spot.x, cy, spot.z);
    p.body.setTranslation(pos, true);
    const vel = this.vehicle!.body.linvel();
    p.body.setLinvel(vel, true);
    const fwd = rotate(this.vehicle!.body.rotation(), { x: 0, y: 0, z: -1 });
    p.facing = Math.atan2(fwd.x, fwd.z);
  }

  /** Is a standing capsule at `c` (centre) clear of every item? */
  private clearOfItems(c: V3, r: number, half: number): boolean {
    const up = rotate(this.vehicle ? this.vehicle.body.rotation() : { x: 0, y: 0, z: 0, w: 1 }, { x: 0, y: 1, z: 0 });
    for (const it of this.items) {
      for (const k of [-half * 0.8, 0, half * 0.8]) {
        const pt = { x: c.x + up.x * k, y: c.y + up.y * k, z: c.z + up.z * k };
        for (const col of it.colliders) {
          const pr = col.projectPoint(pt, true);
          if (pr && (pr.isInside || len({ x: pr.point.x - pt.x, y: pr.point.y - pt.y, z: pr.point.z - pt.z }) < r)) return false;
        }
      }
    }
    return true;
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
      damage: 0,
      lastHit: -999,
      lost: false,
    };
  }

  // ---------------------------------------------------------------- stepping

  step(inputs: readonly PlayerInput[]) {
    const w = TUNING.world;
    this.world.gravity = { x: 0, y: -w.gravity, z: 0 };
    this.world.integrationParameters.numSolverIterations = w.solverIterations;

    const ph = this.round.phase;
    const frozen = ph === 'countdown' || ph === 'over' || ph === 'arrived';
    const veh = this.vehicle;
    for (const p of this.players) {
      if (p.id === this.driver) continue; // in the cab: their input drives the van
      updatePlayer(this, p, frozen ? emptyInput() : inputs[p.id] ?? emptyInput());
    }
    updateHolds(this);
    if (veh) {
      const di = frozen ? null : inputs[this.driver] ?? emptyInput();
      veh.drive(di, DT);
      if (di?.grab && !this.hornHeld) this.events.push({ type: 'horn' });
      this.hornHeld = !!di?.grab;
      veh.update(DT, (c) => this.owners.get(c.handle)?.kind === 'static' && this.owners.get(c.handle)?.id === -1);
      // The driver rides along in the seat.
      const seat = veh.seat(), lv = veh.body.linvel();
      this.players[this.driver].body.setNextKinematicTranslation({ x: seat.x + lv.x * DT, y: seat.y + lv.y * DT, z: seat.z + lv.z * DT });
    }

    this.world.step(this.eventQueue, this.hooks);
    if (veh) {
      veh.after(DT);
      if (veh.recovered) this.events.push({ type: 'vanRecovered' });
      this.watchRider();
    }
    this.tick++;
    this.advanceRound();

    const hardest = new Map<number, number>();
    this.eventQueue.drainContactForceEvents((e) => {
      const a = this.owners.get(e.collider1());
      const b = this.owners.get(e.collider2());
      const item = a?.kind === 'item' ? a : b?.kind === 'item' ? b : null;
      if (!item) return;
      const t = this.items[item.id].body.translation();
      const f = e.maxForceMagnitude();
      this.events.push({ type: 'impact', x: t.x, y: t.y, z: t.z, force: f, item: item.id });
      // Damage: things hitting the ground, the van or each other. Not people
      // bumping into them, and not while someone's carrying it (the hold
      // joint drags it about; careful carrying should be free).
      for (const o of [a, b]) {
        if (o?.kind !== 'item' || this.items[o.id].holders.length) continue;
        const other = o === a ? b : a;
        if (other?.kind === 'player') continue;
        hardest.set(o.id, Math.max(hardest.get(o.id) ?? 0, f));
      }
    });
    this.applyDamage(hardest);

    this.enforceLimits();
    this.captureTransforms();
  }

  /**
   * Hits harder than an item's fragility damage it: at twice the fragility
   * force a hit costs `damage.perHit` of its value. A cooldown per item means a
   * steady squeeze (a fridge pressed against the wall in a bend) counts as one
   * hit, not sixty a second.
   */
  private applyDamage(hardest: Map<number, number>) {
    const d = TUNING.damage;
    for (const [id, f] of hardest) {
      const it = this.items[id];
      if (it.lost || it.damage >= 1) continue;
      const over = f / it.def.fragility - 1;
      if (over <= 0 || this.tick - it.lastHit < d.cooldown / DT) continue;
      it.lastHit = this.tick;
      const amount = Math.min(d.maxPerHit, over * d.perHit, 1 - it.damage);
      if (amount < 0.005) continue;
      it.damage += amount;
      const t = it.body.translation();
      this.events.push({ type: 'damage', item: id, amount, total: it.damage, x: t.x, y: t.y, z: t.z });
    }
  }

  /** What's in the van right now, in the van's own frame (to carry to the road). */
  cargo(): CargoItem[] {
    const out: CargoItem[] = [];
    const v = this.vehicle ? this.vanXf : undefined;
    const vq = v ? { x: v.qx, y: v.qy, z: v.qz, w: v.qw } : { x: 0, y: 0, z: 0, w: 1 };
    for (const it of this.items) {
      const x = it.xf;
      if (!inCargo(x.px, x.py, x.pz, 0, v)) continue;
      const p = toVanFrame(x.px, x.py, x.pz, v);
      const q = qMul(qConj(vq), { x: x.qx, y: x.qy, z: x.qz, w: x.qw });
      out.push({ id: it.def.id, from: this.cargoFrom[it.id] ?? it.id, x: p.x, y: p.y, z: p.z, qx: q.x, qy: q.y, qz: q.z, qw: q.w, damage: it.damage });
    }
    return out;
  }

  /** A rider who fell out and is left far behind is put back in after a few seconds. */
  private watchRider() {
    const r = TUNING.ride;
    const rider = this.players[1 - this.driver];
    const t = rider.body.translation();
    const vt = this.vehicle!.body.translation();
    const far = Math.hypot(t.x - vt.x, t.z - vt.z) > r.rescueDistance;
    if (far) this.rescueTicks++;
    else this.rescueTicks = 0;
    if (this.rescueTicks === 1) this.events.push({ type: 'fellOut', player: rider.id });
    if (this.rescueTicks > r.rescueTime / DT) {
      this.putRiderInVan(rider);
      this.rescueTicks = 0;
      this.events.push({ type: 'rescued', player: rider.id });
    }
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
      if (it.lost) continue;
      cap(it.body);
      const t = it.body.translation();
      if (t.y < w.killY || !isFinite(t.x + t.y + t.z) || Math.abs(t.x) > this.bounds || Math.abs(t.z) > this.bounds) {
        if (this.stage === 'track') {
          // Gone over the edge on the road: lost for good (it's on the invoice).
          this.releaseAllHolders(it, 'break');
          it.lost = true;
          it.body.setEnabled(false);
          continue;
        }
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
      if (t.y < w.killY || !isFinite(t.x + t.y + t.z) || Math.abs(t.x) > this.bounds || Math.abs(t.z) > this.bounds) {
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
    if (this.vehicle) {
      copy(this.vanPrev, this.vanXf);
      read(this.vanXf, this.vehicle.body);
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

  /** After the countdown: the packing clock in the yard, the delivery clock on the road. */
  private startClock(road: boolean) {
    const r = this.round;
    r.phase = road ? 'drive' : 'pack';
    r.ticksLeft = Math.round((road ? TUNING.round.driveTime : TUNING.round.packTime) / DT);
    this.events.push({ type: 'round', phase: r.phase });
  }

  /** Route length to the delivery: laps of the loop, ending on the chequered line. */
  get routeLength(): number {
    const st = this.route?.start ?? 0;
    return TUNING.round.laps * SECTIONS.length + (FINISH_S - st);
  }

  /**
   * Round clock. Yard: countdown -> pack -> over (time up, or everything packed
   * for a moment). Road: countdown -> drive -> arrived (crossed the line: the van
   * stops by itself and the load settles) -> over. Running out of time on the
   * road doesn't stop you: you're late (and it costs), until you give up.
   */
  private advanceRound() {
    const r = this.round;
    if (this.route) {
      const t = this.vanXf;
      this.route.update(t.px, t.pz);
      r.progress = Math.max(0, Math.min(1, this.route.done / this.routeLength));
    }
    if (r.phase === 'countdown') {
      if (--r.ticksLeft <= 0) this.startClock(this.stage === 'track');
    } else if (r.phase === 'drive') {
      if (r.ticksLeft > 0) r.ticksLeft--;
      else r.lateTicks = (r.lateTicks ?? 0) + 1;
      const giveUp = (r.lateTicks ?? 0) >= TUNING.round.lateLimit / DT;
      if ((r.progress ?? 0) >= 1 || giveUp) {
        r.phase = giveUp ? 'over' : 'arrived';
        r.allPacked = !giveUp; // reused on the road: "made it to the customer"
        this.arriveTicks = Math.round(TUNING.round.arriveHold / DT);
        if (giveUp) r.score = this.itemsInVan();
        this.events.push({ type: 'round', phase: r.phase });
      }
    } else if (r.phase === 'arrived') {
      if (--this.arriveTicks <= 0) {
        r.phase = 'over';
        r.score = this.itemsInVan();
        this.events.push({ type: 'round', phase: 'over' });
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
    for (const it of this.items) if (inCargo(it.xf.px, it.xf.py, it.xf.pz, 0, this.vehicle ? this.vanXf : undefined)) n++;
    return n;
  }

  private get bounds() { return this.stage === 'track' ? 85 : 60; }

  /** Driving state for rendering and HUD (null in the yard). */
  get drive(): DriveView | null { return this.vehicle?.view ?? null; }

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
