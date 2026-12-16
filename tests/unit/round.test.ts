import { afterEach, beforeAll, describe, expect, test } from 'vitest';
import { Sim, initPhysics, DT } from '../../src/sim/sim';
import { emptyInput } from '../../src/sim/input';
import { TUNING, TUNING_DEFAULTS } from '../../src/config/tuning';
import { decodeSnapshot, encodeSnapshot } from '../../src/net/protocol';

beforeAll(async () => { await initPhysics(); });
afterEach(() => { Object.assign(TUNING.round, TUNING_DEFAULTS.round); });

const walk = [{ ...emptyInput(), moveZ: -1 }, emptyInput()];
const run = (sim: Sim, seconds: number) => { for (let i = 0; i < Math.round(seconds / DT); i++) sim.step(walk); };

describe('round clock', () => {
  test('untimed sims stay in free play', () => {
    const sim = new Sim({ seed: 1 });
    run(sim, 1);
    expect(sim.round.phase).toBe('free');
    sim.free();
  });

  test('countdown freezes players, then the packing clock runs', () => {
    TUNING.round.countdown = 1;
    TUNING.round.packTime = 2;
    const sim = new Sim({ seed: 1, timed: true });
    const z0 = sim.players[0].xf.pz;
    run(sim, 0.9);
    expect(sim.round.phase).toBe('countdown');
    expect(Math.abs(sim.players[0].xf.pz - z0)).toBeLessThan(0.05); // can't move yet
    run(sim, 0.2);
    expect(sim.round.phase).toBe('pack');
    expect(sim.drainEvents().some((e) => e.type === 'round' && e.phase === 'pack')).toBe(true);
    const z1 = sim.players[0].xf.pz;
    run(sim, 0.5);
    expect(z1 - sim.players[0].xf.pz).toBeGreaterThan(1); // moving now
    run(sim, 1.6);
    expect(sim.round.phase).toBe('over');
    expect(sim.round.allPacked).toBe(false);
    expect(sim.round.score).toBe(sim.itemsInVan());
    // Frozen after the whistle.
    const z2 = sim.players[0].xf.pz;
    run(sim, 0.5);
    expect(Math.abs(sim.players[0].xf.pz - z2)).toBeLessThan(0.3);
    sim.free();
  });

  test('packing everything ends the round early', () => {
    TUNING.round.countdown = 0;
    const sim = new Sim({ seed: 1, timed: true, items: ['lamp'] });
    expect(sim.round.phase).toBe('pack');
    const v = TUNING.van;
    sim.items[0].body.setTranslation({ x: 0, y: v.floorHeight + 0.9, z: v.posZ - v.cargoLength / 2 }, true);
    run(sim, 2);
    expect(sim.round.phase).toBe('over');
    expect(sim.round.allPacked).toBe(true);
    expect(sim.round.score).toBe(1);
    expect(sim.round.ticksLeft).toBeGreaterThan(50 * 60);
    sim.free();
  });

  test('snapshots carry the round clock', () => {
    TUNING.round.countdown = 0;
    const sim = new Sim({ seed: 3, timed: true });
    run(sim, 0.5);
    const s = decodeSnapshot(encodeSnapshot(sim))!;
    expect(s.round).toEqual(sim.round);
    sim.free();
  });
});
