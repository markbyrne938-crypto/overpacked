import { TUNING } from '../config/tuning';
import type { Sim } from './sim';
import { inCargo } from './van';
import { DT } from './sim';

/** What happened to one item between the old house and the new one. */
export type ItemFate = 'delivered' | 'damaged' | 'lost' | 'left' | 'undelivered';

export interface InvoiceLine {
  name: string;
  value: number; // what the customer says it's worth (£)
  fate: ItemFate;
  damage: number; // 0..1
  charge: number; // £ taken off the fee (0 or negative)
}

export interface Invoice {
  fee: number; // the job: every item delivered perfectly (£)
  lines: InvoiceLine[];
  lateSeconds: number;
  lateCharge: number;
  total: number; // what you get paid (can go negative: you owe them)
  stars: number; // 0..3
  delivered: number;
  items: number;
  onTime: boolean;
  gaveUp: boolean;
}

/** One item at the end of packing: was it in the van, and how battered. */
export interface PackedItem { id: string; name: string; value: number; packed: boolean; damage: number }

/** Summarise the packing round, for the invoice once the drive is over. */
export function packSummary(yard: Sim): PackedItem[] {
  return yard.items.map((it) => ({
    id: it.def.id, name: it.def.name, value: it.def.value,
    packed: inCargo(it.xf.px, it.xf.py, it.xf.pz, 0),
    damage: it.damage,
  }));
}

/**
 * The damage invoice. The job fee is the total value of the customer's things;
 * from it come:
 *  - damage: an item's share of its value for each item that arrived battered,
 *  - lost on the road: its full value (the customer will claim for it),
 *  - left behind: `pay.leftBehindRate` of its value (a second trip),
 *  - never arrived (gave up on the way): the same as left behind, plus any damage,
 *  - lateness: `pay.lateFeePerSecond` for every second past the deadline.
 */
export function makeInvoice(packed: PackedItem[], road: Sim): Invoice {
  const p = TUNING.pay;
  const lines: InvoiceLine[] = [];
  const atEnd = new Map<number, { inVan: boolean; damage: number }>();
  road.items.forEach((it, i) => {
    const from = road.cargoFrom[i] ?? i;
    atEnd.set(from, { inVan: !it.lost && inCargo(it.xf.px, it.xf.py, it.xf.pz, 0, road.vanXf), damage: it.damage });
  });
  const gaveUp = !road.round.allPacked;
  packed.forEach((it, i) => {
    const end = atEnd.get(i);
    if (!it.packed || !end) {
      lines.push({ name: it.name, value: it.value, fate: 'left', damage: it.damage, charge: -Math.round(it.value * p.leftBehindRate) });
    } else if (!end.inVan) {
      lines.push({ name: it.name, value: it.value, fate: 'lost', damage: end.damage, charge: -it.value });
    } else if (gaveUp) {
      const dmg = end.damage >= 0.02 ? Math.round(it.value * end.damage) : 0;
      lines.push({ name: it.name, value: it.value, fate: 'undelivered', damage: end.damage, charge: -Math.round(it.value * p.leftBehindRate) - dmg });
    } else if (end.damage >= 0.02) {
      lines.push({ name: it.name, value: it.value, fate: 'damaged', damage: end.damage, charge: -Math.round(it.value * end.damage) });
    } else {
      lines.push({ name: it.name, value: it.value, fate: 'delivered', damage: end.damage, charge: 0 });
    }
  });
  const fee = packed.reduce((s, it) => s + it.value, 0);
  const lateSeconds = Math.round((road.round.lateTicks ?? 0) * DT);
  const lateCharge = -lateSeconds * p.lateFeePerSecond;
  const total = fee + lines.reduce((s, l) => s + l.charge, 0) + lateCharge;
  const share = fee > 0 ? total / fee : 0;
  return {
    fee, lines, lateSeconds, lateCharge, total,
    stars: share >= 0.95 ? 3 : share >= 0.7 ? 2 : share >= 0.4 ? 1 : 0,
    delivered: lines.filter((l) => l.fate === 'delivered' || l.fate === 'damaged').length,
    items: lines.length,
    onTime: lateSeconds === 0,
    gaveUp,
  };
}
