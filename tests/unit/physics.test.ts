import { beforeAll, describe, expect, test } from 'vitest';
import { Sim, initPhysics, type ItemEntity } from '../../src/sim/sim';
import { emptyInput, type PlayerInput } from '../../src/sim/input';
import { rotate, yawOf } from '../../src/sim/math';
import { TUNING } from '../../src/config/tuning';

beforeAll(async () => { await initPhysics(); });

type Script = (tick: number, sim: Sim) => [PlayerInput, PlayerInput];
const idle: Script = () => [emptyInput(), emptyInput()];

/** Runs a scripted scenario, checking every tick that nothing goes wild. */
function run(sim: Sim, ticks: number, script: Script) {
  let maxSpeed = 0;
  for (let t = 0; t < ticks; t++) {
    sim.step(script(t, sim));
    for (const b of [...sim.items.map((i) => i.body), ...sim.players.map((p) => p.body)]) {
      const v = b.linvel(), p = b.translation();
      const s = Math.hypot(v.x, v.y, v.z);
      expect(Number.isFinite(s + p.x + p.y + p.z)).toBe(true);
      expect(Math.abs(p.x) < 60 && Math.abs(p.z) < 60 && p.y > TUNING.world.killY - 1 && p.y < 30).toBe(true);
      maxSpeed = Math.max(maxSpeed, s);
    }
  }
  return { maxSpeed };
}

const item = (sim: Sim, id: string) => sim.items.find((i) => i.def.id === id)!;

/** Put both players at opposite ends of an item along its local X, facing it. */
function flank(sim: Sim, it: ItemEntity, half: number) {
  const sp = it.body.translation();
  const e = rotate(it.body.rotation(), { x: half, y: 0, z: 0 });
  sim.placePlayer(0, sp.x + e.x, sp.z + e.z, yawOf(-e.x, -e.z));
  sim.placePlayer(1, sp.x - e.x, sp.z - e.z, yawOf(e.x, e.z));
}

const inp = (o: Partial<PlayerInput>): PlayerInput => ({ ...emptyInput(), ...o });

describe('toy box physics (headless)', () => {
  test('a fresh driveway settles without jitter', () => {
    const sim = new Sim({ seed: 3 });
    run(sim, 180, idle);
    for (const it of sim.items) {
      const v = it.body.linvel();
      expect(Math.hypot(v.x, v.y, v.z)).toBeLessThan(0.05);
    }
    sim.free();
  });

  test('two players lift and carry the sofa together', () => {
    const sim = new Sim({ seed: 1 });
    const sofa = item(sim, 'sofa');
    flank(sim, sofa, 1.25);
    const restY = sofa.body.translation().y;
    const startX = sofa.body.translation().x;
    const { maxSpeed } = run(sim, 160, (t) => {
      if (t === 0) return [inp({ grab: true }), inp({ grab: true })];
      if (t < 30) return idle(t, sim);
      return [inp({ moveX: 1 }), inp({ moveX: 1 })];
    });
    expect(sofa.holders).toEqual([0, 1]);
    expect(sofa.body.translation().y).toBeGreaterThan(restY + 0.3);
    expect(sofa.body.translation().x - startX).toBeGreaterThan(3);
    expect(maxSpeed).toBeLessThan(10);
    sim.free();
  });

  test('one player alone can only drag the sofa, not lift it clear', () => {
    const sim = new Sim({ seed: 1 });
    const sofa = item(sim, 'sofa');
    flank(sim, sofa, 1.25);
    run(sim, 150, (t) => [t === 0 ? inp({ grab: true }) : t < 30 ? emptyInput() : inp({ moveX: 1 }), emptyInput()]);
    expect(sofa.holders).toEqual([0]);
    // Lowest point of the sofa is still near the ground (dragged, one end up).
    const restY = 0.42;
    expect(sofa.body.translation().y).toBeLessThan(restY + 0.55);
  });

  test('tug of war breaks the grip instead of exploding', () => {
    const sim = new Sim({ seed: 1 });
    const sofa = item(sim, 'sofa');
    flank(sim, sofa, 1.25);
    const events: string[] = [];
    const { maxSpeed } = run(sim, 240, (t, s) => {
      for (const e of s.drainEvents()) if (e.type === 'release') events.push(e.reason);
      if (t === 0) return [inp({ grab: true }), inp({ grab: true })];
      if (t < 30) return idle(t, s);
      return [inp({ moveX: 1 }), inp({ moveX: -1 })];
    });
    expect(events).toContain('break');
    expect(sofa.holders.length).toBeLessThan(2);
    expect(maxSpeed).toBeLessThan(15);
    sim.free();
  });

  test('a light item can be lifted and thrown by one player', () => {
    const sim = new Sim({ seed: 1 });
    const gnome = item(sim, 'gnome');
    const g = gnome.body.translation();
    sim.placePlayer(0, g.x, g.z + 1.0, Math.PI);
    sim.placePlayer(1, 8, 10, 0);
    const start = { ...g };
    let thrown = false;
    const { maxSpeed } = run(sim, 200, (t, s) => {
      for (const e of s.drainEvents()) if (e.type === 'throw') thrown = true;
      if (t === 0) return [inp({ grab: true }), emptyInput()];
      if (t < 40) return [emptyInput(), emptyInput()];
      if (t < 85) return [inp({ throw: true }), emptyInput()]; // full charge
      return [emptyInput(), emptyInput()];
    });
    expect(thrown).toBe(true);
    const end = gnome.body.translation();
    expect(Math.hypot(end.x - start.x, end.z - start.z)).toBeGreaterThan(2.5);
    expect(maxSpeed).toBeLessThanOrEqual(TUNING.world.maxLinearSpeed + 0.01);
    sim.free();
  });

  test('items that fall out of the world are recovered', () => {
    const sim = new Sim({ seed: 2 });
    const lamp = item(sim, 'lamp');
    lamp.body.setTranslation({ x: 0, y: -20, z: 0 }, true);
    let respawned = false;
    run(sim, 5, (_t, s) => {
      for (const e of s.drainEvents()) if (e.type === 'respawn') respawned = true;
      return [emptyInput(), emptyInput()];
    });
    expect(respawned).toBe(true);
    expect(lamp.body.translation().y).toBeGreaterThan(0);
    sim.free();
  });

  test('same seed and inputs give the same result', () => {
    const play = () => {
      const sim = new Sim({ seed: 9 });
      run(sim, 120, (t) => [inp({ moveX: Math.sin(t / 20), moveZ: -1, grab: t % 30 === 0 }), inp({ moveX: -1, jump: t % 40 === 0 })]);
      const out = sim.items.map((i) => [i.xf.px, i.xf.py, i.xf.pz]);
      sim.free();
      return out;
    };
    expect(play()).toEqual(play());
  });

  test('40 loose items stay stable and step within budget', () => {
    const ids = Array.from({ length: 40 }, (_, i) => ['sofa', 'fridge', 'mattress', 'lamp', 'gnome'][i % 5]);
    const sim = new Sim({ seed: 4, items: ids });
    run(sim, 60, idle); // let the dropped piles land
    const t0 = performance.now();
    const { maxSpeed } = run(sim, 240, (t) => [inp({ moveX: Math.sin(t / 30), moveZ: -1 }), inp({ moveX: -1, moveZ: Math.cos(t / 25) })]);
    const msPerStep = (performance.now() - t0) / 240;
    console.log(`40 items: ${msPerStep.toFixed(2)} ms per physics step (incl. test checks), max speed ${maxSpeed.toFixed(1)}`);
    expect(maxSpeed).toBeLessThanOrEqual(TUNING.world.maxLinearSpeed + 0.01);
    expect(msPerStep).toBeLessThan(8);
    sim.free();
  });
});
