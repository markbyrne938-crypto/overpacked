/**
 * One player's intent for one simulation tick. Plain data so it can come from a
 * keyboard, a gamepad, a bot, a test, or (later) the network.
 * moveX/moveZ are in WORLD space (the client converts from camera space).
 */
export interface PlayerInput {
  moveX: number; // -1..1
  moveZ: number; // -1..1
  jump: boolean;
  grab: boolean; // press to grab / press again to drop
  throw: boolean; // hold to charge, release to throw (empty hands: shove)
  rotate: boolean; // press: turn held item 90° around vertical
  tilt: boolean; // press: tip held item 90° forward
  brace: boolean; // hold: grip the van and stay put (riding in the back)
}

export const emptyInput = (): PlayerInput => ({
  moveX: 0,
  moveZ: 0,
  jump: false,
  grab: false,
  throw: false,
  rotate: false,
  tilt: false,
  brace: false,
});
