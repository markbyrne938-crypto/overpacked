import { describe, expect, test } from 'vitest';
import { ITEM_DEFS, MILESTONE1_ITEMS, getItemDef } from '../../src/sim/items/defs';
import { TUNING } from '../../src/config/tuning';

describe('item data', () => {
  test('ids are unique', () => {
    const ids = ITEM_DEFS.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
  test.each(ITEM_DEFS)('$id is well formed', (d) => {
    expect(d.name.length).toBeGreaterThan(0);
    expect(d.mass).toBeGreaterThan(0);
    expect(d.displayKg).toBeGreaterThan(0);
    expect(d.value).toBeGreaterThan(0);
    expect(d.fragility).toBeGreaterThan(0);
    expect(['one', 'two']).toContain(d.carry);
    expect(d.friction).toBeGreaterThanOrEqual(0);
    expect(d.restitution).toBeGreaterThanOrEqual(0);
    expect(d.restitution).toBeLessThan(1);
    const solid = d.parts.filter((p) => p.collide !== false);
    expect(solid.length).toBeGreaterThan(0);
    for (const p of d.parts) {
      for (const s of p.size) expect(s).toBeGreaterThan(0);
      expect(p.color).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });
  test('mass ratios stay physics-friendly (<= 15:1, players included)', () => {
    const masses = [...ITEM_DEFS.map((d) => d.mass), TUNING.player.mass];
    expect(Math.max(...masses) / Math.min(...masses)).toBeLessThanOrEqual(15);
  });
  test('two-player items are the heavy ones', () => {
    for (const d of ITEM_DEFS) {
      if (d.carry === 'two') expect(d.mass).toBeGreaterThan(30);
    }
  });
  test('milestone 1 set exists and includes two-player carries', () => {
    const defs = MILESTONE1_ITEMS.map(getItemDef);
    expect(defs).toHaveLength(5);
    expect(defs.filter((d) => d.carry === 'two').length).toBeGreaterThanOrEqual(2);
  });
});
