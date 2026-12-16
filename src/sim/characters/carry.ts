import { TUNING } from '../../config/tuning';
import { v3, add, sub, scale, len, rotate, qYaw, qMul, qErrorAxis, clampLen } from '../math';
import { DT, type Sim, type ItemEntity } from '../sim';
import { forwardOf } from './player';

/**
 * Held items are moved by capped spring forces at each holder's grab point,
 * never by setting positions. Forces are capped per holder, so:
 *  - one player can lift light items but only drag/tip a heavy one,
 *  - two players together can lift heavy items,
 *  - pulling in opposite directions stretches the grip until it breaks.
 */
export function updateHolds(sim: Sim) {
  for (const it of sim.items) {
    if (it.holders.length === 0) continue;
    holdItem(sim, it);
  }
}

function holdItem(sim: Sim, it: ItemEntity) {
  const g = TUNING.grab;
  const t = TUNING.player;
  const gravity = TUNING.world.gravity;
  const body = it.body;
  const m = body.mass();
  const n = it.holders.length;
  const two = it.def.carry === 'two';
  const ip = body.translation();
  const iq = body.rotation();

  for (const pid of [...it.holders]) {
    const p = sim.players[pid];
    if (!p.hold) continue;
    const pp = p.body.translation();
    const pv = p.body.linvel();
    const f = forwardOf(p.facing);
    const lift = two && n >= 2 ? g.twoCarryLift : 0;
    const target = v3(pp.x + f.x * g.holdForward, pp.y + g.holdHeight + lift, pp.z + f.z * g.holdForward);
    const anchorW = add(ip, rotate(iq, p.hold.anchor));
    const err = sub(target, anchorW);
    if (len(err) > g.breakDistance) {
      sim.release(p, 'break');
      continue;
    }
    const va = body.velocityAtPoint(anchorW);
    const rel = sub(va, pv);
    const mShare = m / n;
    // Spring-damper acceleration plus gravity compensation.
    let F = scale(sub(scale(err, g.stiffness), scale(rel, g.damping)), mShare);
    F.y += mShare * gravity;
    // Per-holder strength caps.
    let liftCap: number, horizCap: number;
    if (two) {
      liftCap = m * gravity * g.twoItemLiftShare;
      horizCap = m * g.twoItemHorizAccel;
    } else {
      liftCap = mShare * (gravity + g.oneHandAccel);
      horizCap = mShare * g.oneHandAccel;
    }
    F.y = Math.max(-liftCap, Math.min(liftCap, F.y));
    const h = clampLen(v3(F.x, 0, F.z), horizCap);
    F = v3(h.x, F.y, h.z);
    body.applyImpulseAtPoint(scale(F, DT), anchorW, true);
    // Equal-and-opposite tug on the holder (horizontal only, so holders stay grounded).
    const r = t.tugReaction * DT;
    p.body.applyImpulse({ x: -F.x * r, y: 0, z: -F.z * r }, true);
    it.lastTouchedBy = pid;
  }

  // Orientation: a lone holder of a one-player item steers its rotation.
  const av = body.angvel();
  const inertia = body.principalInertia();
  const I = (inertia.x + inertia.y + inertia.z) / 3;
  if (n === 1 && !two) {
    const p = sim.players[it.holders[0]];
    if (!p?.hold) return;
    const targetQ = qMul(qYaw(p.facing), p.hold.rel);
    const e = qErrorAxis(iq, targetQ);
    const acc = clampLen(sub(scale(e, g.rotStiffness), scale(av, g.rotDamping)), g.rotMaxAccel);
    body.applyTorqueImpulse(scale(acc, I * DT), true);
  } else {
    // Shared or heavy carries: just calm the spin so it doesn't helicopter.
    const k = n >= 2 ? g.twoHolderUprightStiffness : 2;
    const acc = clampLen(scale(av, -k), g.rotMaxAccel);
    body.applyTorqueImpulse(scale(acc, I * DT), true);
  }
}
