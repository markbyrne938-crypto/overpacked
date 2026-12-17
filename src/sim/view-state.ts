import type { ItemDef } from './items/defs';
import type { V3 } from './math';
import type { DriveView } from './vehicle';

/** A body transform: position + rotation quaternion. */
export interface Xf { px: number; py: number; pz: number; qx: number; qy: number; qz: number; qw: number }
export const newXf = (): Xf => ({ px: 0, py: 0, pz: 0, qx: 0, qy: 0, qz: 0, qw: 1 });

/**
 * The read-only view of the game that rendering, HUD and touch controls use.
 * The local Sim satisfies it directly; an online guest uses a mirror built
 * from the host's snapshots. Nothing outside src/sim mutates it.
 */
export interface PlayerView {
  id: number;
  xf: Xf;
  prev: Xf;
  vel: V3;
  groundVel: V3;
  grounded: boolean;
  hold: { item: number } | null;
  charging: boolean;
  charge: number;
  candidate: number;
  facing: number;
}

export interface ItemView {
  id: number;
  def: ItemDef;
  xf: Xf;
  prev: Xf;
  holders: number[];
  maxDim: number;
}

/** free: untimed sandbox. countdown: 3-2-1, frozen. pack: the clock runs. over: frozen, scored. */
export type Phase = 'free' | 'countdown' | 'pack' | 'over';
export const PHASES: readonly Phase[] = ['free', 'countdown', 'pack', 'over'];

export interface RoundView {
  phase: Phase;
  /** Ticks left in the countdown or the packing time. */
  ticksLeft: number;
  /** Items in the van when the round ended. */
  score: number;
  /** The round ended early because everything was packed. */
  allPacked: boolean;
}

export interface WorldView {
  readonly round: RoundView;
  readonly tick: number;
  readonly players: readonly PlayerView[];
  readonly items: readonly ItemView[];
  readonly vanXf: Xf;
  itemsInVan(): number;
  /** Driving: where the van is (it moves), the previous tick's transform for
   *  interpolation, the driving state, and which player is at the wheel. */
  readonly stage?: 'yard' | 'track';
  readonly vanPrev?: Xf;
  readonly drive?: DriveView | null;
  readonly driver?: number;
}
