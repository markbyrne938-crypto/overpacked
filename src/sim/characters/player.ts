import RAPIER from '@dimforge/rapier3d-compat';
import { TUNING } from '../../config/tuning';
import type { PlayerInput } from '../input';
import {
  type V3, type Q, v3, sub, dot, len, lenXZ, clamp, lerp,
  qYaw, qMul, qConj, qAxisAngle, qSnapAxis, rotate, wrapAngle, yawOf,
} from '../math';
import type { Sim, ItemEntity } from '../sim';
import { DT } from '../sim';

export interface Hold {
  item: number;
  anchor: V3; // grab point in the item's local frame
  rel: Q; // desired item rotation relative to the player's facing
}

export interface PlayerEntity {
  id: number;
  body: RAPIER.RigidBody;
  collider: RAPIER.Collider;
  xf: import('../view-state').Xf;
  prev: import('../view-state').Xf;
  facing: number; // yaw, 0 = +Z
  hold: Hold | null;
  charge: number; // 0..1 throw charge
  charging: boolean;
  grounded: boolean;
  airTicks: number;
  jumpBuffer: number;
  prevInput: PlayerInput;
  lastVy: number;
  spawn: V3;
  groundVel: V3;
  /** Item that a grab press would pick up right now (-1 = none). For UI highlights. */
  candidate: number;
  /** Velocity captured after the last step (render-safe copy). */
  vel: V3;
  /** Velocity frame we keep chasing while airborne: the last ground velocity,
   *  fading out, so a hop inside a moving van doesn't leave you behind. */
  airRef: V3;
  /** Standing on the moving van's floor this step. */
  onVan: boolean;
}

const COYOTE_TICKS = 6;
const JUMP_BUFFER_TICKS = 6;

export const forwardOf = (yaw: number): V3 => v3(Math.sin(yaw), 0, Math.cos(yaw));

export function updatePlayer(sim: Sim, p: PlayerEntity, input: PlayerInput) {
  const t = TUNING.player;
  const ride = TUNING.ride;
  const pressed = (k: keyof PlayerInput) => !!input[k] && !p.prevInput[k];
  const body = p.body;
  const pos = body.translation();
  const vel = body.linvel();
  const held = p.hold ? sim.items[p.hold.item] : null;

  // ---- ground check: sweep a slightly smaller ball down from the capsule centre
  const wasGrounded = p.grounded;
  const probe = new RAPIER.Ball(t.radius * 0.9);
  const hit = sim.world.castShape(
    pos, { x: 0, y: 0, z: 0, w: 1 }, { x: 0, y: -1, z: 0 }, probe,
    0, t.halfHeight + t.radius * 0.1 + t.groundRayExtra, true,
    undefined, undefined, p.collider, body,
    (c) => !held || c.parent()?.handle !== held.body.handle,
  );
  p.grounded = !!hit && vel.y < 4;
  p.groundVel = v3();
  p.onVan = false;
  if (hit) {
    const gb = hit.collider.parent();
    if (gb && !gb.isFixed()) {
      const gv = gb.velocityAtPoint({ x: pos.x, y: pos.y - t.halfHeight - t.radius, z: pos.z });
      p.groundVel = v3(gv.x, gv.y, gv.z);
      if (sim.vehicle?.is(gb)) {
        p.onVan = true;
        // Turn with the van, so "forward" stays forward when it corners.
        p.facing = wrapAngle(p.facing + gb.angvel().y * DT);
      }
    }
  }
  // Reference velocity while airborne: last ground velocity, slowly fading.
  if (p.grounded) p.airRef = { ...p.groundVel, y: 0 };
  else {
    const k = Math.exp(-DT / ride.airRefFade);
    p.airRef = v3(p.airRef.x * k, 0, p.airRef.z * k);
  }
  const ref = p.grounded ? p.groundVel : p.airRef;
  const bracing = !!input.brace && p.grounded && p.onVan;
  p.airTicks = p.grounded ? 0 : p.airTicks + 1;
  if (p.grounded && !wasGrounded && p.lastVy < -5) {
    sim.events.push({ type: 'land', player: p.id, speed: -p.lastVy });
  }

  // ---- movement: chase a target velocity with limited acceleration
  let mx = bracing ? 0 : input.moveX, mz = bracing ? 0 : input.moveZ;
  const ml = Math.hypot(mx, mz);
  if (ml > 1) { mx /= ml; mz /= ml; }
  let speedMul = 1;
  let turnMul = 1;
  if (held && held.def.carry === 'two') {
    const shared = held.holders.length >= 2;
    speedMul = shared ? t.carryHeavySpeedMul : t.carryDragSpeedMul;
    turnMul = shared ? 0.45 : 0.6;
  }
  const speed = t.moveSpeed * speedMul;
  const want = v3(ref.x + mx * speed, 0, ref.z + mz * speed);
  let dvx = want.x - vel.x, dvz = want.z - vel.z;
  // On the moving van floor your footing is limited: hard braking or a sharp
  // bend can slide you unless you brace (feet planted, hands on the wall).
  const accel = !p.grounded ? t.airAccel
    : p.onVan ? (bracing ? ride.braceAccel : ride.footingAccel)
    : t.groundAccel;
  const maxDv = accel * DT;
  const dl = Math.hypot(dvx, dvz);
  if (dl > maxDv) { dvx *= maxDv / dl; dvz *= maxDv / dl; }
  const mass = body.mass();
  body.applyImpulse({ x: dvx * mass, y: 0, z: dvz * mass }, true);

  // ---- facing: heavy carries keep facing the grip (players strafe);
  // otherwise turn towards the move direction.
  if (held && held.def.carry === 'two' && p.hold) {
    const a = rotate(held.body.rotation(), p.hold.anchor);
    const hp = held.body.translation();
    const dx = hp.x + a.x - pos.x, dz = hp.z + a.z - pos.z;
    if (Math.hypot(dx, dz) > 0.05) {
      const diff = wrapAngle(yawOf(dx, dz) - p.facing);
      const step = t.turnRate * DT;
      p.facing = wrapAngle(p.facing + clamp(diff, -step, step));
    }
  } else if (ml > 0.15) {
    const target = yawOf(mx, mz);
    const diff = wrapAngle(target - p.facing);
    const step = t.turnRate * turnMul * DT;
    p.facing = wrapAngle(p.facing + clamp(diff, -step, step));
  }

  // ---- jump (with coyote time and input buffering)
  p.jumpBuffer = pressed('jump') ? JUMP_BUFFER_TICKS : Math.max(0, p.jumpBuffer - 1);
  if (p.jumpBuffer > 0 && p.airTicks < COYOTE_TICKS) {
    const heavy = held && held.def.carry === 'two';
    const jv = p.groundVel.y + t.jumpSpeed * (heavy ? 0.6 : 1);
    body.setLinvel({ x: vel.x + dvx, y: jv, z: vel.z + dvz }, true);
    p.jumpBuffer = 0;
    p.airTicks = COYOTE_TICKS;
    p.grounded = false;
    sim.events.push({ type: 'jump', player: p.id });
  }
  p.lastVy = body.linvel().y;

  // ---- grab / drop
  if (pressed('grab')) {
    if (p.hold) sim.release(p, 'drop');
    else tryGrab(sim, p);
  }

  // ---- rotate / tilt the held item (relative to the player's facing)
  if (p.hold) {
    if (pressed('rotate')) p.hold.rel = qMul(qYaw(Math.PI / 2), p.hold.rel);
    if (pressed('tilt')) p.hold.rel = qMul(qAxisAngle(v3(1, 0, 0), Math.PI / 2), p.hold.rel);
  }

  // ---- throw: hold to charge, release to throw (or shove with empty hands)
  if (input.throw) {
    p.charging = true;
    p.charge = Math.min(1, p.charge + DT / TUNING.throw.chargeTime);
  } else if (p.charging) {
    doThrow(sim, p, p.charge);
    p.charging = false;
    p.charge = 0;
  }

  p.candidate = p.hold ? -1 : (findGrabTarget(sim, p)?.item.id ?? -1);
  p.prevInput = { ...input };
}

function handPoint(p: PlayerEntity, down = 0): V3 {
  const g = TUNING.grab;
  const pos = p.body.translation();
  const f = forwardOf(p.facing);
  return v3(pos.x + f.x * g.handForward, pos.y + g.handHeight - down, pos.z + f.z * g.handForward);
}

/** Nearest point on any item within reach of the hand; null if nothing. */
export function findGrabTarget(sim: Sim, p: PlayerEntity) {
  const g = TUNING.grab;
  let best: { item: ItemEntity; point: V3; dist: number } | null = null;
  const probes = [handPoint(p), handPoint(p, 0.55)];
  for (const it of sim.items) {
    if (it.holders.length >= 2) continue;
    const ip = it.xf;
    const cheap = Math.hypot(ip.px - probes[0].x, ip.py - probes[0].y, ip.pz - probes[0].z);
    if (cheap > g.reach + it.maxDim) continue;
    for (const c of it.colliders) {
      for (const h of probes) {
        const proj = c.projectPoint(h, true);
        if (!proj) continue;
        const d = len(sub(proj.point, h));
        if (d <= g.reach && (!best || d < best.dist)) best = { item: it, point: { ...proj.point }, dist: d };
      }
    }
  }
  return best;
}

function tryGrab(sim: Sim, p: PlayerEntity) {
  const target = findGrabTarget(sim, p);
  if (!target) return;
  const it = target.item;
  const ip = it.body.translation();
  const iq = it.body.rotation();
  const local = rotate(qConj(iq), sub(target.point, ip));
  // Keep the item's current pose relative to the player, snapped to 90° steps
  // so stacking lines up neatly.
  const rel = qSnapAxis(qMul(qConj(qYaw(p.facing)), iq));
  sim.grab(p, it, local, rel);
}

function doThrow(sim: Sim, p: PlayerEntity, power: number) {
  const th = TUNING.throw;
  const f = forwardOf(p.facing);
  const pv = p.body.linvel();
  if (p.hold) {
    const it = sim.items[p.hold.item];
    const shared = it.holders.length >= 2;
    sim.release(p, 'throw');
    const ca = Math.cos(th.upAngle), sa = Math.sin(th.upAngle);
    const speed = lerp(th.minSpeed, th.maxSpeed, power) * Math.min(1, th.heavyMassRef / it.def.mass) * (shared ? 0.5 : 1);
    const iv = it.body.linvel();
    const m = it.body.mass();
    const target = v3(pv.x + f.x * ca * speed, pv.y + sa * speed, pv.z + f.z * ca * speed);
    it.body.applyImpulse({ x: (target.x - iv.x) * m, y: (target.y - iv.y) * m, z: (target.z - iv.z) * m }, true);
    // A little tumble makes throws read better.
    const right = v3(f.z, 0, -f.x);
    const av = it.body.angvel();
    const spin = 2.5 * power;
    it.body.setAngvel({ x: av.x + right.x * spin, y: av.y, z: av.z + right.z * spin }, true);
    it.lastTouchedBy = p.id;
    sim.events.push({ type: 'throw', player: p.id, item: it.id, power });
    return;
  }
  // Empty-handed: shove whatever is in front (players included).
  const pos = p.body.translation();
  let best: { kind: 'player' | 'item'; id: number; body: RAPIER.RigidBody; d: number } | null = null;
  const consider = (kind: 'player' | 'item', id: number, b: RAPIER.RigidBody) => {
    const d = sub(b.translation(), pos);
    const dist = lenXZ(d);
    if (dist > th.shoveRange + (kind === 'item' ? sim.items[id].maxDim / 2 : 0)) return;
    if (dist > 0.01 && dot(v3(d.x / dist, 0, d.z / dist), f) < 0.3) return;
    if (!best || dist < best.d) best = { kind, id, body: b, d: dist };
  };
  for (const o of sim.players) if (o !== p) consider('player', o.id, o.body);
  for (const it of sim.items) consider('item', it.id, it.body);
  if (!best) return;
  const b = best as { kind: 'player' | 'item'; id: number; body: RAPIER.RigidBody; d: number };
  const mag = th.shoveImpulse * (0.4 + 0.6 * power);
  b.body.applyImpulse({ x: f.x * mag, y: mag * 0.3, z: f.z * mag }, true);
  if (b.kind === 'player' && power > 0.7) sim.release(sim.players[b.id], 'break');
  if (b.kind === 'item') sim.items[b.id].lastTouchedBy = p.id;
  sim.events.push({ type: 'shove', player: p.id, target: b.kind, id: b.id });
}
