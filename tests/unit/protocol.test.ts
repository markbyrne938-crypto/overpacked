import { beforeAll, describe, expect, test } from 'vitest';
import { Sim, initPhysics } from '../../src/sim/sim';
import { emptyInput } from '../../src/sim/input';
import {
  encodeSnapshot, decodeSnapshot, packInput, unpackInput, InputQueue,
  makeRoomCode, parseRoomCode, CODE_ALPHABET, encodeControl, decodeControl,
} from '../../src/net/protocol';
import { Rng } from '../../src/sim/rng';

beforeAll(async () => { await initPhysics(); });

describe('network protocol', () => {
  test('snapshots round-trip the world state', () => {
    const sim = new Sim({ seed: 5 });
    for (let t = 0; t < 30; t++) sim.step([{ ...emptyInput(), moveX: 1 }, { ...emptyInput(), moveZ: -1 }]);
    const buf = encodeSnapshot(sim);
    expect(buf.byteLength).toBeLessThan(400); // 5 items + 2 players
    const s = decodeSnapshot(buf)!;
    expect(s.tick).toBe(sim.tick);
    expect(s.items).toHaveLength(sim.items.length);
    for (let i = 0; i < sim.items.length; i++) {
      expect(s.items[i].px).toBeCloseTo(sim.items[i].xf.px, 4);
      expect(s.items[i].qw).toBeCloseTo(sim.items[i].xf.qw, 4);
    }
    expect(s.players[0].px).toBeCloseTo(sim.players[0].xf.px, 4);
    expect(s.players[1].facing).toBeCloseTo(sim.players[1].facing, 4);
    expect(s.players[0].hold).toBe(-1);
    sim.free();
  });

  test('40 items fit in about 1.35 KB', () => {
    const ids = Array.from({ length: 40 }, (_, i) => ['sofa', 'lamp', 'gnome', 'mattress', 'fridge'][i % 5]);
    const sim = new Sim({ seed: 1, items: ids });
    expect(encodeSnapshot(sim).byteLength).toBeLessThan(1350);
    sim.free();
  });

  test('corrupt or foreign data is rejected', () => {
    expect(decodeSnapshot(new ArrayBuffer(3))).toBeNull();
    expect(decodeSnapshot(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]).buffer)).toBeNull();
    expect(decodeControl('not json')).toBeNull();
    expect(decodeControl('{"x":1}')).toBeNull();
    expect(decodeControl(encodeControl({ t: 'restart' }))).toEqual({ t: 'restart' });
  });

  test('inputs pack, unpack and are sanitised', () => {
    const i = { ...emptyInput(), moveX: 0.333, moveZ: -1, grab: true, tilt: true };
    const u = unpackInput(packInput(i));
    expect(u.moveX).toBeCloseTo(0.33, 2);
    expect(u.moveZ).toBe(-1);
    expect(u.grab && u.tilt && !u.jump && !u.throw && !u.rotate).toBe(true);
    expect(unpackInput([50, NaN, 0]).moveX).toBe(1);
    expect(unpackInput([50, NaN, 0]).moveZ).toBe(0);
    expect(unpackInput('garbage')).toEqual(emptyInput());
  });

  test('a quick tap survives the input queue', () => {
    const q = new InputQueue();
    q.push({ ...emptyInput(), grab: true });
    q.push(emptyInput());
    expect(q.next().grab).toBe(true);
    expect(q.next().grab).toBe(false);
    expect(q.next().grab).toBe(false); // holds the last input when empty
  });

  test('room codes are readable and parse back', () => {
    const r = new Rng(3);
    for (let i = 0; i < 200; i++) {
      const c = makeRoomCode(() => r.next());
      expect(c).toHaveLength(4);
      for (const ch of c) expect(CODE_ALPHABET).toContain(ch);
      expect(parseRoomCode(` ${c.toLowerCase().slice(0, 2)}-${c.slice(2)} `)).toBe(c);
    }
    expect(parseRoomCode('ABC')).toBeNull();
    expect(parseRoomCode('AB0I')).toBeNull();
  });
});

import { MirrorWorld, INTERP_DELAY_TICKS } from '../../src/net/mirror';
import { SNAPSHOT_EVERY_TICKS } from '../../src/net/protocol';

describe('guest mirror', () => {
  test('plays jittery snapshots back smoothly, about 100 ms behind', () => {
    const sim = new Sim({ seed: 2 });
    const mirror = new MirrorWorld(sim.items.map((i) => i.def.id));
    const r = new Rng(11);
    const inFlight: { at: number; buf: ArrayBuffer }[] = [];
    let lastX: number | null = null, maxJump = 0, lagSamples: number[] = [];
    // 4 simulated seconds; guest renders at 60 fps; network adds 40-90 ms jitter.
    for (let t = 0; t < 240; t++) {
      sim.step([{ ...emptyInput(), moveX: 1 }, emptyInput()]);
      if (sim.tick % SNAPSHOT_EVERY_TICKS === 0) inFlight.push({ at: t + 3 + Math.floor(r.next() * 3), buf: encodeSnapshot(sim) });
      for (const m of inFlight.filter((m) => m.at === t)) mirror.push(decodeSnapshot(m.buf)!);
      mirror.update(1 / 60);
      if (t > 60) {
        const x = mirror.players[0].xf.px;
        if (lastX !== null) maxJump = Math.max(maxJump, Math.abs(x - lastX));
        lastX = x;
        lagSamples.push(sim.tick - mirror.tick);
      }
    }
    const avgLag = lagSamples.reduce((a, b) => a + b, 0) / lagSamples.length;
    // Walking at ~5.2 m/s is ~0.087 m per frame; no frame should jump much more.
    expect(maxJump).toBeLessThan(0.15);
    expect(avgLag).toBeGreaterThan(INTERP_DELAY_TICKS);
    expect(avgLag).toBeLessThan(INTERP_DELAY_TICKS + 8);
    expect(mirror.itemsInVan()).toBe(sim.itemsInVan());
    sim.free();
  });
});

describe('snapshots on the road (protocol v3)', () => {
  test('carry the van, its wheels, item damage and the route clock', async () => {
    const { Sim, initPhysics } = await import('../../src/sim/sim');
    const { emptyInput } = await import('../../src/sim/input');
    const { encodeSnapshot, decodeSnapshot } = await import('../../src/net/protocol');
    const { MirrorWorld } = await import('../../src/net/mirror');
    await initPhysics();
    const sim = new Sim({ seed: 2, stage: 'track', driver: 0, timed: true });
    sim.items[1].damage = 0.4;
    for (let i = 0; i < 260; i++) sim.step([{ ...emptyInput(), moveZ: -1, moveX: 0.3 }, emptyInput()]);
    const s = decodeSnapshot(encodeSnapshot(sim))!;
    expect(s).not.toBeNull();
    expect(s.van).not.toBeNull();
    expect(s.van!.xf.px).toBeCloseTo(sim.vanXf.px, 4);
    expect(s.van!.xf.qw).toBeCloseTo(sim.vanXf.qw, 4);
    expect(s.van!.drive.speed).toBeCloseTo(sim.drive!.speed, 3);
    expect(s.van!.drive.wheels.map((w) => w.contact)).toEqual(sim.drive!.wheels.map((w) => w.contact));
    expect(s.items[1].damage).toBeCloseTo(0.4, 2);
    expect(s.round.phase).toBe('drive');
    expect(s.round.progress!).toBeCloseTo(sim.round.progress!, 2);
    // The guest's mirror shows the van where the host has it.
    const m = new MirrorWorld(sim.items.map((i) => i.def.id), 'track', 0);
    m.push(s);
    m.update(0);
    expect(m.vanXf.px).toBeCloseTo(sim.vanXf.px, 3);
    expect(m.drive!.wheels.length).toBe(4);
    expect(m.itemsInVan()).toBe(sim.itemsInVan());
    // The yard has no van block (and stays the old size).
    const yard = new Sim({ seed: 2 });
    expect(decodeSnapshot(encodeSnapshot(yard))!.van).toBeNull();
    sim.free(); yard.free();
  });
});
