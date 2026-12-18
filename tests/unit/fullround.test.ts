import { describe, test, expect, beforeAll } from 'vitest';
import { Sim, initPhysics, DT, itemRestHeight } from '../../src/sim/sim';
import { emptyInput } from '../../src/sim/input';
import { DriverAI } from '../../src/sim/driver-ai';
import { packSummary, makeInvoice } from '../../src/sim/invoice';
import { TUNING } from '../../src/config/tuning';
import { qMul, qConj } from '../../src/sim/math';

beforeAll(async () => { await initPhysics(); });

/** Pack the yard by hand: put some items in the parked van and let them settle. */
function packedYard(which: string[]) {
  const yard = new Sim({ seed: 3, timed: false });
  const spots: Record<string, [number, number]> = { fridge: [-0.55, -2.7], gnome: [-0.6, -1.2], lamp: [0.55, -1.0], sofa: [0.5, -2.2], mattress: [0.4, -2.0] };
  for (const it of yard.items) {
    const s = spots[it.def.id];
    if (!which.includes(it.def.id) || !s) continue;
    it.body.setTranslation({ x: s[0], y: TUNING.van.floorHeight + itemRestHeight(it.def) + 0.02, z: TUNING.van.posZ + s[1] }, true);
    it.body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
    it.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
  }
  for (let i = 0; i < 90; i++) yard.step([emptyInput(), emptyInput()]);
  return yard;
}

describe('the full round: pack -> drive -> deliver', () => {
  test('the packed load arrives in the van on the road exactly as packed', () => {
    const yard = packedYard(['fridge', 'gnome', 'lamp']);
    const cargo = yard.cargo();
    expect(cargo.map((c) => c.id).sort()).toEqual(['fridge', 'gnome', 'lamp']);
    const road = new Sim({ seed: 3, stage: 'track', driver: 0, timed: true, cargo });
    expect(road.items.length).toBe(3);
    expect(road.round.phase).toBe('countdown');
    // Same place in the van's own frame, same way up.
    const again = road.cargo();
    for (const c of cargo) {
      const d = again.find((a) => a.from === c.from)!;
      expect(Math.hypot(d.x - c.x, d.y - c.y - 0.02, d.z - c.z)).toBeLessThan(0.01);
      const rel = qMul(qConj({ x: c.qx, y: c.qy, z: c.qz, w: c.qw }), { x: d.qx, y: d.qy, z: d.qz, w: d.qw });
      expect(Math.abs(rel.w)).toBeGreaterThan(0.999);
    }
    // During the countdown the van holds still and the load settles without anything moving off.
    for (let i = 0; i < TUNING.round.countdown / DT - 2; i++) road.step([{ ...emptyInput(), moveZ: -1 }, emptyInput()]);
    expect(Math.abs(road.vehicle!.speed)).toBeLessThan(0.3);
    expect(road.itemsInVan()).toBe(3);
    // The rider doesn't start inside the fridge.
    const r = road.players[1].xf;
    for (const it of road.items) expect(Math.hypot(it.xf.px - r.px, it.xf.pz - r.pz)).toBeGreaterThan(0.3);
  });

  test('Bruno delivers; the invoice adds up', () => {
    const yard = packedYard(['fridge', 'gnome', 'lamp']);
    const packed = packSummary(yard);
    expect(packed.filter((p) => p.packed).length).toBe(3);
    const road = new Sim({ seed: 3, stage: 'track', driver: 1, timed: true, cargo: yard.cargo() });
    const ai = new DriverAI(road);
    const seen: string[] = [];
    let t = 0;
    while (road.round.phase !== 'over' && t < 150) {
      road.step([{ ...emptyInput(), brace: true }, ai.input()]);
      t += DT;
      for (const e of road.drainEvents()) if (e.type === 'round') seen.push(e.phase);
    }
    expect(seen).toEqual(['drive', 'arrived', 'over']);
    expect(road.round.progress).toBe(1);
    expect(t).toBeLessThan(TUNING.round.countdown + TUNING.round.driveTime + TUNING.round.arriveHold + 1);
    // The van stopped by itself at the customer's.
    expect(Math.abs(road.vehicle!.speed)).toBeLessThan(1);

    const inv = makeInvoice(packed, road);
    expect(inv.lines.length).toBe(5);
    expect(inv.fee).toBe(packed.reduce((s, p) => s + p.value, 0));
    const left = inv.lines.filter((l) => l.fate === 'left').map((l) => l.name).sort();
    expect(left).toEqual(['Mattress', 'Sofa']);
    expect(inv.total).toBe(inv.fee + inv.lines.reduce((s, l) => s + l.charge, 0) + inv.lateCharge);
    expect(inv.onTime).toBe(true);
    expect(inv.stars).toBeGreaterThanOrEqual(0);
    expect(inv.stars).toBeLessThanOrEqual(3);
    console.log('invoice:', inv.lines.map((l) => `${l.name} ${l.fate} ${l.charge}`).join(', '), `total £${inv.total}/${inv.fee}`, `${inv.stars}★`);
  }, 60_000);

  test('hard hits damage fragile things; a steady squeeze does not keep adding up', () => {
    const yard = new Sim({ seed: 3 });
    const lamp = yard.items.find((i) => i.def.id === 'lamp')!;
    const fridge = yard.items.find((i) => i.def.id === 'fridge')!;
    for (let i = 0; i < 300; i++) yard.step([emptyInput(), emptyInput()]);
    expect(fridge.damage).toBe(0); // just standing there
    lamp.body.setTranslation({ x: lamp.xf.px, y: 6, z: lamp.xf.pz }, true);
    lamp.body.setLinvel({ x: 0, y: -14, z: 0 }, true);
    for (let i = 0; i < 120; i++) yard.step([emptyInput(), emptyInput()]);
    expect(lamp.damage).toBeGreaterThan(0.1);
    expect(lamp.damage).toBeLessThanOrEqual(1);
  });

  test('out of time: you are late, it costs, and eventually you give up', () => {
    const yard = packedYard(['gnome']);
    const packed = packSummary(yard);
    const road = new Sim({ seed: 3, stage: 'track', driver: 0, timed: true, cargo: yard.cargo() });
    const r = TUNING.round;
    for (let i = 0; i < (r.countdown + r.driveTime + 10) / DT; i++) road.step([emptyInput(), emptyInput()]); // nobody drives
    expect(road.round.phase).toBe('drive');
    expect(road.round.ticksLeft).toBe(0);
    expect(road.round.lateTicks).toBeGreaterThan(9 / DT);
    for (let i = 0; i < (r.lateLimit + 1) / DT; i++) road.step([emptyInput(), emptyInput()]);
    expect(road.round.phase).toBe('over');
    const inv = makeInvoice(packed, road);
    expect(inv.gaveUp).toBe(true);
    expect(inv.delivered).toBe(0);
    expect(inv.lines.find((l) => l.name === 'Giant garden gnome')!.fate).toBe('undelivered');
    expect(inv.lateCharge).toBeLessThan(0);
    expect(inv.total).toBeLessThan(inv.fee);
  }, 60_000);
});
