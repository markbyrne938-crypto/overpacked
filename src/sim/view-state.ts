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
  /** 0 = mint, 1 = matchwood. */
  damage: number;
}

/**
 * free: untimed sandbox. countdown: 3-2-1, frozen. pack: the packing clock runs.
 * drive: on the road (clock = time until the customer expects you). arrived: crossed
 * the finish, the van stops and things settle. over: frozen, scored.
 */
export type Phase = 'free' | 'countdown' | 'pack' | 'over' | 'drive' | 'arrived';
export const PHASES: readonly Phase[] = ['free', 'countdown', 'pack', 'over', 'drive', 'arrived'];

export interface RoundView {
  phase: Phase;
  /** Ticks left in the countdown or the packing time. */
  ticksLeft: number;
  /** Items in the van when the round ended. */
  score: number;
  /** The round ended early because everything was packed. */
  allPacked: boolean;
  /** Driving: ticks past the deadline (the clock reads 0:00 and you're late). */
  lateTicks?: number;
  /** Driving: share of the route done, 0..1. */
  progress?: number;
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
