import { afterEach, beforeAll, describe, expect, test } from 'vitest';
import { Sim, initPhysics, DT } from '../../src/sim/sim';
import { emptyInput, type PlayerInput } from '../../src/sim/input';
import { Helper } from '../../src/sim/helper';
import { TUNING, TUNING_DEFAULTS } from '../../src/config/tuning';
import { inCargo } from '../../src/sim/van';

beforeAll(async () => { await initPhysics(); });
afterEach(() => { Object.assign(TUNING.round, TUNING_DEFAULTS.round); });

function play(sim: Sim, helper: Helper, seconds: number, human: (sim: Sim, t: number) => PlayerInput = () => emptyInput()) {
  const said: string[] = [];
  for (let t = 0; t < Math.round(seconds / DT); t++) {
    const h = human(sim, t);
    sim.step([h, helper.input(sim, h)]);
    if (helper.saidAt === helper['tick'] && helper.say) said.push(helper.say);
  }
  return said;
}

describe('solo helper', () => {
  test.each([1, 2, 3, 4, 5, 6])('packs the light items on its own (seed %i)', (seed) => {
    TUNING.round.countdown = 0;
    const sim = new Sim({ seed, timed: true });
    const helper = new Helper(1, 0);
    const said = play(sim, helper, 60);
    const light = sim.items.filter((i) => i.def.carry === 'one');
    const packedLight = light.filter((i) => inCargo(i.xf.px, i.xf.py, i.xf.pz)).length;
    console.log(`seed ${seed}: ${packedLight}/${light.length} light items packed, round ${sim.round.phase}; said: ${[...new Set(said)].join(' | ')}`);
    expect(packedLight).toBe(light.length);
    sim.free();
  });

  test('takes the other end of the sofa and carries it with you', () => {
    TUNING.round.countdown = 0;
    const sim = new Sim({ seed: 1, timed: true });
    const helper = new Helper(1, 0);
    const sofa = sim.items.find((i) => i.def.id === 'sofa')!;
    // Line the sofa up lengthwise in the yard; the human takes the van end.
    sofa.body.setRotation({ x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 }, true);
    sofa.body.setTranslation({ x: 0, y: 0.5, z: 4.5 }, true);
    sim.placePlayer(0, 0, 4.5 - 1.3, 0);
    sim.placePlayer(1, 3, 8, 0);
    let pressed = false;
    // Human: grab the sofa, wait for the helper to take the other end, then walk to the van.
    const human = (s: Sim): PlayerInput => {
      const me = s.players[0];
      if (!me.hold) { pressed = !pressed; return { ...emptyInput(), grab: pressed }; }
      const both = s.items[sofa.id].holders.length === 2;
      if (!both) return emptyInput();
      const it = s.items[sofa.id];
      const tz = it.xf.pz > -0.6 ? -1.0 : -4.8;
      const dx = 0 - it.xf.px, dz = tz - it.xf.pz, d = Math.hypot(dx, dz) || 1;
      return { ...emptyInput(), moveX: dx / d, moveZ: dz / d };
    };
    let helpedAt = -1;
    for (let t = 0; t < 60 * 25; t++) {
      const h = human(sim);
      sim.step([h, helper.input(sim, h)]);
      if (helpedAt < 0 && sim.items[sofa.id].holders.length === 2) helpedAt = t;
    }
    const s = sim.items[sofa.id].xf;
    console.log(`helper took the other end after ${(helpedAt * DT).toFixed(1)} s; sofa ended at z=${s.pz.toFixed(2)} y=${s.py.toFixed(2)}`);
    expect(helpedAt).toBeGreaterThan(0);
    expect(helpedAt * DT).toBeLessThan(8);
    expect(s.pz).toBeLessThan(-1.5); // carried well towards / into the van
    sim.free();
  });

  test('stands still during the countdown', () => {
    const sim = new Sim({ seed: 2, timed: true });
    const helper = new Helper(1, 0);
    const x0 = sim.players[1].xf.px, z0 = sim.players[1].xf.pz;
    play(sim, helper, 2);
    expect(Math.hypot(sim.players[1].xf.px - x0, sim.players[1].xf.pz - z0)).toBeLessThan(0.05);
    sim.free();
  });
});
