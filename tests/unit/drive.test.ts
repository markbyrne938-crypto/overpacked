import { describe, test, expect, beforeAll } from 'vitest';
import { Sim, initPhysics, DT } from '../../src/sim/sim';
import { emptyInput, type PlayerInput } from '../../src/sim/input';
import { toVanFrame, inCargo } from '../../src/sim/van';
import { rotate } from '../../src/sim/math';
import { DriverAI } from '../../src/sim/driver-ai';
import { TUNING } from '../../src/config/tuning';

beforeAll(async () => { await initPhysics(); });

const track = (items?: string[]) => new Sim({ seed: 1, stage: 'track', driver: 0, items });
const run = (sim: Sim, n: number, drv: Partial<PlayerInput> = {}, rider: Partial<PlayerInput> = {}) => {
  for (let i = 0; i < n; i++) sim.step([{ ...emptyInput(), ...drv }, { ...emptyInput(), ...rider }]);
};
const fwd = (sim: Sim) => { const t = sim.vanXf; return rotate({ x: t.qx, y: t.qy, z: t.qz, w: t.qw }, { x: 0, y: 0, z: -1 }); };
const riderRel = (sim: Sim) => { const r = sim.players[1].xf; return toVanFrame(r.px, r.py, r.pz, sim.vanXf); };
const STRESS_20 = [...Array(10).fill('gnome'), ...Array(8).fill('lamp'), 'mattress', 'mattress'];

describe('the van', () => {
  test('settles on four wheels, level', () => {
    const sim = track();
    run(sim, 120);
    const v = sim.vehicle!;
    expect(v.view.wheels.every((w) => w.contact)).toBe(true);
    expect(Math.abs(v.speed)).toBeLessThan(0.3);
    const t = sim.vanXf;
    expect(rotate({ x: t.qx, y: t.qy, z: t.qz, w: t.qw }, { x: 0, y: 1, z: 0 }).y).toBeGreaterThan(0.99);
    expect(Math.abs(t.py)).toBeLessThan(0.3);
  });

  test('accelerates forward, never past top speed', () => {
    const sim = track();
    run(sim, 60);
    const f0 = fwd(sim), p0 = { ...sim.vanXf };
    let top = 0;
    for (let i = 0; i < 300; i++) { run(sim, 1, { moveZ: -1 }); top = Math.max(top, sim.vehicle!.speed); }
    expect(sim.vehicle!.speed).toBeGreaterThan(10);
    expect(top).toBeLessThanOrEqual(TUNING.drive.topSpeed + 0.5);
    // It went the way the nose points.
    const moved = { x: sim.vanXf.px - p0.px, z: sim.vanXf.pz - p0.pz };
    expect(moved.x * f0.x + moved.z * f0.z).toBeGreaterThan(30);
  });

  test('stick right turns right, stick left turns left', () => {
    for (const side of [1, -1]) {
      const sim = track();
      run(sim, 60); run(sim, 90, { moveZ: -1 });
      const f0 = fwd(sim);
      run(sim, 40, { moveZ: -1, moveX: side });
      const f1 = fwd(sim);
      // Cross product (y): negative = clockwise seen from above = turning right.
      const cross = f0.z * f1.x - f0.x * f1.z;
      expect(Math.sign(cross)).toBe(-side);
    }
  });

  test('brakes to a stop, then reverses', () => {
    const sim = track();
    run(sim, 60); run(sim, 180, { moveZ: -1 });
    expect(sim.vehicle!.speed).toBeGreaterThan(8);
    // Holding the brake: it comes to a stop within 2.5 s...
    let stopAt = -1;
    for (let i = 0; i < 150 && stopAt < 0; i++) { run(sim, 1, { moveZ: 1 }); if (Math.abs(sim.vehicle!.speed) < 0.6) stopAt = i; }
    expect(stopAt).toBeGreaterThan(0);
    // ...and keeps holding it to back up.
    run(sim, 90, { moveZ: 1 });
    expect(sim.vehicle!.speed).toBeLessThan(-1);
    expect(sim.vehicle!.speed).toBeGreaterThanOrEqual(-TUNING.drive.reverseSpeed - 0.5);
  });

  test('turns itself back upright after a roll', () => {
    const sim = track();
    run(sim, 30);
    const b = sim.vehicle!.body, t = b.translation();
    b.setTranslation({ x: t.x, y: t.y + 2, z: t.z }, true);
    b.setRotation({ x: 0, y: 0, z: 1, w: 0 }, true); // upside down
    let recovered = false;
    for (let i = 0; i < (TUNING.drive.flipRecoverTime + 3) / DT; i++) {
      run(sim, 1);
      if (sim.drainEvents().some((e) => e.type === 'vanRecovered')) recovered = true;
    }
    expect(recovered).toBe(true);
    run(sim, 90);
    const q = sim.vanXf;
    expect(rotate({ x: q.qx, y: q.qy, z: q.qz, w: q.qw }, { x: 0, y: 1, z: 0 }).y).toBeGreaterThan(0.9);
  });

  test('horn honks once per press', () => {
    const sim = track();
    run(sim, 2); sim.drainEvents();
    run(sim, 10, { grab: true }); run(sim, 5); run(sim, 10, { grab: true });
    expect(sim.drainEvents().filter((e) => e.type === 'horn').length).toBe(2);
  });
});

describe('the rider in the back', () => {
  test('stands still relative to the van at steady speed', () => {
    const sim = track();
    run(sim, 60); run(sim, 240, { moveZ: -0.6 });
    const a = riderRel(sim);
    run(sim, 120, { moveZ: -0.6 });
    const b = riderRel(sim);
    expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeLessThan(0.15);
    expect(inCargo(sim.players[1].xf.px, sim.players[1].xf.py - 0.3, sim.players[1].xf.pz, 0.2, sim.vanXf)).toBe(true);
  });

  test('faces the same way in the van as the van turns', () => {
    const sim = track();
    run(sim, 60); run(sim, 60, { moveZ: -1 });
    const f0 = sim.players[1].facing, y0 = Math.atan2(fwd(sim).x, fwd(sim).z);
    run(sim, 60, { moveZ: -0.5, moveX: 1 });
    const f1 = sim.players[1].facing, y1 = Math.atan2(fwd(sim).x, fwd(sim).z);
    const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
    expect(Math.abs(wrap(y1 - y0))).toBeGreaterThan(0.5); // the van really turned
    expect(Math.abs(wrap((f1 - f0) - (y1 - y0)))).toBeLessThan(0.1);
  });

  test('can walk around the cargo area while moving', () => {
    const sim = track();
    run(sim, 60); run(sim, 120, { moveZ: -0.6 });
    const a = riderRel(sim);
    // Walk to the van's left (stick input is in world terms, like on foot).
    const f = fwd(sim);
    run(sim, 25, { moveZ: -0.6 }, { moveX: f.z, moveZ: -f.x });
    const b = riderRel(sim);
    expect(a.x - b.x).toBeGreaterThan(0.4);
    expect(Math.abs(a.z - b.z)).toBeLessThan(0.3);
  });

  test('bracing holds you in place through a hard stop', () => {
    const slide = (brace: boolean) => {
      const sim = track();
      run(sim, 60); run(sim, 200, { moveZ: -1 });
      const a = riderRel(sim);
      let worst = 0;
      for (let i = 0; i < 90; i++) {
        run(sim, 1, { moveZ: 1 }, { brace });
        const b = riderRel(sim);
        worst = Math.max(worst, Math.hypot(b.x - a.x, b.z - a.z));
      }
      return worst;
    };
    const loose = slide(false), braced = slide(true);
    expect(braced).toBeLessThan(loose);
    expect(braced).toBeLessThan(0.35);
  });

  test('a rider left far behind is put back in the van', () => {
    const sim = track();
    run(sim, 30);
    const r = sim.players[1];
    const t = sim.vanXf;
    r.body.setTranslation({ x: t.px, y: 2, z: t.pz + TUNING.ride.rescueDistance + 8 }, true);
    r.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    const seen: string[] = [];
    for (let i = 0; i < (TUNING.ride.rescueTime + 1) / DT; i++) { run(sim, 1); seen.push(...sim.drainEvents().map((e) => e.type)); }
    expect(seen).toContain('fellOut');
    expect(seen).toContain('rescued');
    expect(inCargo(r.xf.px, r.xf.py - 0.3, r.xf.pz, 0.3, sim.vanXf)).toBe(true);
  });
});

describe('a full lap (the brief\'s stress test)', () => {
  for (const [label, items] of [['test load', undefined], ['20 items', STRESS_20]] as const) {
    test(`Bruno drives a lap with ${label} and a rider: nothing impossible happens`, () => {
      const sim = track(items as string[] | undefined);
      const ai = new DriverAI(sim);
      const maxV = TUNING.world.maxLinearSpeed + 0.5;
      const bounds = 85;
      let t = 0;
      run(sim, 1);
      while (ai.laps < 1) {
        sim.step([ai.input(), { ...emptyInput(), brace: true }]);
        t += DT;
        expect(t).toBeLessThan(80); // a lap is ~40 s; stuck = failure
        const bodies = [sim.vehicle!.body, ...sim.items.map((i) => i.body), ...sim.players.map((p) => p.body)];
        for (const b of bodies) {
          const p = b.translation(), v = b.linvel();
          if (!(Number.isFinite(p.x + p.y + p.z + v.x + v.y + v.z))) throw new Error('non-finite body state');
          const sp = Math.hypot(v.x, v.y, v.z);
          if (sp > maxV) throw new Error(`impossible speed ${sp.toFixed(1)} m/s at ${t.toFixed(2)}s`);
          if (Math.abs(p.x) > bounds || Math.abs(p.z) > bounds || p.y < TUNING.world.killY - 1 || p.y > 30) {
            throw new Error(`impossible position ${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)} at ${t.toFixed(2)}s`);
          }
        }
      }
      // The careful test load should survive Bruno's driving with a braced rider.
      if (!items) expect(sim.itemsInVan()).toBe(5);
      else expect(sim.itemsInVan()).toBeGreaterThan(0);
      sim.drainEvents();
    }, 60_000);
  }
});
