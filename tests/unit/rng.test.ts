import { describe, expect, test } from 'vitest';
import { Rng, hashString } from '../../src/sim/rng';

describe('seeded rng', () => {
  test('same seed gives the same sequence', () => {
    const a = new Rng(42), b = new Rng(42);
    for (let i = 0; i < 100; i++) expect(a.next()).toBe(b.next());
  });
  test('different seeds differ', () => {
    const a = new Rng(1), b = new Rng(2);
    const sa = Array.from({ length: 5 }, () => a.next());
    const sb = Array.from({ length: 5 }, () => b.next());
    expect(sa).not.toEqual(sb);
  });
  test('values stay in range', () => {
    const r = new Rng(7);
    for (let i = 0; i < 1000; i++) {
      const v = r.next();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
      const n = r.int(3, 9);
      expect(n).toBeGreaterThanOrEqual(3);
      expect(n).toBeLessThan(9);
    }
  });
  test('shuffle is a deterministic permutation', () => {
    const s1 = new Rng(5).shuffle([1, 2, 3, 4, 5, 6]);
    const s2 = new Rng(5).shuffle([1, 2, 3, 4, 5, 6]);
    expect(s1).toEqual(s2);
    expect([...s1].sort()).toEqual([1, 2, 3, 4, 5, 6]);
  });
  test('date strings hash stably', () => {
    expect(hashString('2026-12-16')).toBe(hashString('2026-12-16'));
    expect(hashString('2026-12-16')).not.toBe(hashString('2026-12-17'));
  });
});
