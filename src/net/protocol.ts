/**
 * Wire protocol between the host (runs the Sim) and the guest (renders a mirror).
 * Headless: no DOM, no transport. Control messages are JSON strings; world
 * snapshots are compact binary (about 30 bytes per body).
 */
import { emptyInput, type PlayerInput } from '../sim/input';
import type { SimEvent } from '../sim/sim';
import type { Invoice } from '../sim/invoice';
import type { DriveView } from '../sim/vehicle';
import { PHASES, type RoundView, type WorldView, type Xf } from '../sim/view-state';

export const PROTOCOL_VERSION = 3; // 2: round clock in snapshots. 3: the drive (van, wheels, damage, route clock)
export const SNAPSHOT_EVERY_TICKS = 3; // 20 snapshots per second
export const RECONNECT_WINDOW_S = 30;
/** Peer ids on the shared signalling server are namespaced to avoid clashes. */
export const PEER_PREFIX = 'overpacked-v1-';

export type ControlMsg =
  | { t: 'hello'; v: number } // guest -> host on connect
  | { t: 'start'; v: number; seed: number; items: string[]; stage?: 'yard' | 'track'; driver?: number; job?: number } // host -> guest: (re)build the world
  | { t: 'invoice'; inv: Invoice; job: number; nextDriver: number } // host -> guest: the delivery is done
  | { t: 'next' } // guest -> host: on to the next job (from the invoice)
  | { t: 'full' } // host -> extra guest
  | { t: 'version'; v: number } // host -> guest: incompatible version
  | { t: 'in'; i: [number, number, number] } // guest -> host: input (moveX, moveZ, button bits)
  | { t: 'ev'; e: SimEvent[] } // host -> guest: events since the last snapshot
  | { t: 'restart' } // guest -> host: please restart
  | { t: 'ping'; ts: number }
  | { t: 'pong'; ts: number };

export const encodeControl = (m: ControlMsg) => JSON.stringify(m);
export function decodeControl(s: string): ControlMsg | null {
  try {
    const m = JSON.parse(s);
    return m && typeof m.t === 'string' ? (m as ControlMsg) : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- input

const BTN = { jump: 1, grab: 2, throw: 4, rotate: 8, tilt: 16, brace: 32 } as const;

export function packInput(i: PlayerInput): [number, number, number] {
  let b = 0;
  for (const k of Object.keys(BTN) as (keyof typeof BTN)[]) if (i[k]) b |= BTN[k];
  return [Math.round(i.moveX * 100) / 100, Math.round(i.moveZ * 100) / 100, b];
}

export function unpackInput(a: unknown): PlayerInput {
  if (!Array.isArray(a) || a.length !== 3) return emptyInput();
  const clampAxis = (v: unknown) => (typeof v === 'number' && isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0);
  const b = typeof a[2] === 'number' ? a[2] : 0;
  return {
    moveX: clampAxis(a[0]), moveZ: clampAxis(a[1]),
    jump: !!(b & BTN.jump), grab: !!(b & BTN.grab), throw: !!(b & BTN.throw),
    rotate: !!(b & BTN.rotate), tilt: !!(b & BTN.tilt), brace: !!(b & BTN.brace),
  };
}

/**
 * Host-side queue of the guest's inputs. One queued input is applied per tick
 * so a quick tap (press then release) is never collapsed into nothing; if the
 * queue backs up (lag spike), it skips ahead to stay responsive.
 */
export class InputQueue {
  private q: PlayerInput[] = [];
  private current = emptyInput();
  push(i: PlayerInput) {
    this.q.push(i);
    if (this.q.length > 8) this.q.splice(0, this.q.length - 2);
  }
  next(): PlayerInput {
    const n = this.q.shift();
    if (n) this.current = n;
    return this.current;
  }
  clear() { this.q.length = 0; this.current = emptyInput(); }
}

// ---------------------------------------------------------------- snapshots

export interface PlayerSnap {
  px: number; py: number; pz: number; facing: number;
  vx: number; vy: number; vz: number;
  gx: number; gy: number; gz: number;
  grounded: boolean; charging: boolean;
  hold: number; candidate: number; charge: number;
}
export interface ItemSnap { px: number; py: number; pz: number; qx: number; qy: number; qz: number; qw: number; holders: number[]; damage: number }
/** The van on the road: where it is and what the wheels are doing. */
export interface VanSnap { xf: Xf; drive: DriveView }
export interface Snapshot { tick: number; round: RoundView; players: PlayerSnap[]; items: ItemSnap[]; van: VanSnap | null }

const MAGIC = 0x53; // 'S'
const HEADER_BYTES = 16;
const PLAYER_BYTES = 10 * 4 + 4;
const ITEM_BYTES = 7 * 4 + 2;
const VAN_BYTES = 7 * 4 + 2 * 4 + 3 + 4 * (4 * 4 + 1);

export function encodeSnapshot(w: WorldView): ArrayBuffer {
  const np = w.players.length, ni = w.items.length;
  const drive = w.drive ?? null;
  const buf = new ArrayBuffer(HEADER_BYTES + np * PLAYER_BYTES + ni * ITEM_BYTES + (drive ? VAN_BYTES : 0));
  const d = new DataView(buf);
  let o = 0;
  d.setUint8(o++, MAGIC);
  d.setUint8(o++, PROTOCOL_VERSION);
  d.setUint32(o, w.tick, true); o += 4;
  d.setUint8(o++, np);
  d.setUint8(o++, ni);
  const r = w.round;
  d.setUint8(o++, PHASES.indexOf(r.phase) | (r.allPacked ? 0x80 : 0));
  d.setUint16(o, Math.max(0, Math.min(65535, r.ticksLeft)), true); o += 2;
  d.setUint8(o++, Math.min(255, r.score));
  d.setUint16(o, Math.max(0, Math.min(65535, r.lateTicks ?? 0)), true); o += 2;
  d.setUint8(o++, Math.round(Math.max(0, Math.min(1, r.progress ?? 0)) * 255));
  d.setUint8(o++, drive ? 1 : 0);
  const f = (v: number) => { d.setFloat32(o, v, true); o += 4; };
  const u8 = (v: number) => { d.setUint8(o++, v); };
  for (const p of w.players) {
    f(p.xf.px); f(p.xf.py); f(p.xf.pz); f(p.facing);
    f(p.vel.x); f(p.vel.y); f(p.vel.z);
    f(p.groundVel.x); f(p.groundVel.y); f(p.groundVel.z);
    u8((p.grounded ? 1 : 0) | (p.charging ? 2 : 0));
    u8(p.hold ? p.hold.item : 255);
    u8(p.candidate >= 0 ? p.candidate : 255);
    u8(Math.round(Math.max(0, Math.min(1, p.charge)) * 255));
  }
  for (const it of w.items) {
    f(it.xf.px); f(it.xf.py); f(it.xf.pz);
    f(it.xf.qx); f(it.xf.qy); f(it.xf.qz); f(it.xf.qw);
    let mask = 0;
    for (const h of it.holders) mask |= 1 << h;
    u8(mask);
    u8(Math.round(Math.max(0, Math.min(1, it.damage)) * 255));
  }
  if (drive) {
    const v = w.vanXf;
    f(v.px); f(v.py); f(v.pz); f(v.qx); f(v.qy); f(v.qz); f(v.qw);
    f(drive.speed); f(drive.steer);
    d.setInt8(o++, Math.round(Math.max(-1, Math.min(1, drive.throttle)) * 127));
    u8(Math.round(Math.max(0, Math.min(1, drive.slip)) * 255));
    u8(drive.braking ? 1 : 0);
    for (let i = 0; i < 4; i++) {
      const wh = drive.wheels[i] ?? { x: 0, y: 0, z: 0, spin: 0, steer: 0, contact: false };
      f(wh.x); f(wh.y); f(wh.z); f(wh.spin);
      u8(wh.contact ? 1 : 0);
    }
  }
  return buf;
}

export function decodeSnapshot(buf: ArrayBuffer): Snapshot | null {
  if (buf.byteLength < HEADER_BYTES) return null;
  const d = new DataView(buf);
  if (d.getUint8(0) !== MAGIC || d.getUint8(1) !== PROTOCOL_VERSION) return null;
  const tick = d.getUint32(2, true);
  const np = d.getUint8(6), ni = d.getUint8(7);
  const hasVan = d.getUint8(15) === 1;
  if (buf.byteLength !== HEADER_BYTES + np * PLAYER_BYTES + ni * ITEM_BYTES + (hasVan ? VAN_BYTES : 0)) return null;
  const pb = d.getUint8(8);
  const phase = PHASES[pb & 0x7f];
  if (!phase) return null;
  const round: RoundView = {
    phase, allPacked: !!(pb & 0x80), ticksLeft: d.getUint16(9, true), score: d.getUint8(11),
    lateTicks: d.getUint16(12, true), progress: d.getUint8(14) / 255,
  };
  let o = HEADER_BYTES;
  const f = () => { const v = d.getFloat32(o, true); o += 4; return v; };
  const u8 = () => d.getUint8(o++);
  const players: PlayerSnap[] = [];
  for (let i = 0; i < np; i++) {
    const px = f(), py = f(), pz = f(), facing = f(), vx = f(), vy = f(), vz = f(), gx = f(), gy = f(), gz = f();
    const flags = u8(), hold = u8(), cand = u8(), charge = u8();
    players.push({
      px, py, pz, facing, vx, vy, vz, gx, gy, gz,
      grounded: !!(flags & 1), charging: !!(flags & 2),
      hold: hold === 255 ? -1 : hold, candidate: cand === 255 ? -1 : cand, charge: charge / 255,
    });
  }
  const items: ItemSnap[] = [];
  for (let i = 0; i < ni; i++) {
    const px = f(), py = f(), pz = f(), qx = f(), qy = f(), qz = f(), qw = f();
    const mask = u8();
    const holders: number[] = [];
    for (let b = 0; b < 8; b++) if (mask & (1 << b)) holders.push(b);
    items.push({ px, py, pz, qx, qy, qz, qw, holders, damage: u8() / 255 });
  }
  let van: VanSnap | null = null;
  if (hasVan) {
    const xf = { px: f(), py: f(), pz: f(), qx: f(), qy: f(), qz: f(), qw: f() };
    const speed = f(), steer = f();
    const throttle = d.getInt8(o++) / 127, slip = u8() / 255, braking = u8() === 1;
    const wheels: DriveView['wheels'] = [];
    for (let i = 0; i < 4; i++) {
      const x = f(), y = f(), z = f(), spin = f(), contact = u8() === 1;
      wheels.push({ x, y, z, spin, steer: i < 2 ? steer : 0, contact });
    }
    van = { xf, drive: { speed, steer, throttle, braking, slip, wheels } };
  }
  return { tick, round, players, items, van };
}

// ---------------------------------------------------------------- room codes

/** No 0/O, 1/I/L: easy to read aloud and type on a phone. */
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const CODE_LENGTH = 4;

export function makeRoomCode(rand: () => number): string {
  let s = '';
  for (let i = 0; i < CODE_LENGTH; i++) s += CODE_ALPHABET[Math.floor(rand() * CODE_ALPHABET.length)];
  return s;
}

/** Normalise user-typed codes ("k7qp ", "K7-QP") or return null if invalid. */
export function parseRoomCode(input: string): string | null {
  const s = input.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (s.length !== CODE_LENGTH) return null;
  for (const c of s) if (!CODE_ALPHABET.includes(c)) return null;
  return s;
}
