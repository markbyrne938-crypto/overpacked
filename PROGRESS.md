# Overpacked: progress log

## Status
**Milestone 1 (Toy box): done. Mobile browser support added. Two-phone online play built, tested and live at https://markbyrne938-crypto.github.io/overpacked/. A 60-second packing round (the first part of milestone 2) and a joystick with a PICK UP button were added from playtest feedback.**

**Platform change (2026-12-16):** the main target is now the mobile browser, with **one player per phone**. Two-player play on phones therefore needs online play, so milestone 5 is proposed to move up (see ONLINE_PLAN.md). Desktop keyboard and gamepad play stays supported.

| Milestone | State |
|---|---|
| 1. Toy box | ✅ built and tested |
| 2. Full round (pack → drive → deliver) | packing timer and result card done; drive and deliver not started (rider-in-van prototype comes first) |
| 3. Content and polish | not started |
| 4. Sharing | not started |
| 5. Online | ✅ two-phone play built, tested and deployed (moved ahead of M2) |

## How to run
```
cd overpacked
npm install
npm run dev        # http://127.0.0.1:5173
npm test           # unit + headless physics tests
npm run e2e        # desktop browser play-test (needs `npm run dev` running)
npm run e2e:mobile # emulated phone, real multi-touch gestures (needs `npm run dev`)
npm run e2e:solo   # solo mode on an emulated phone: Bruno works alone, then lifts the sofa with you
npm run e2e:online # two browsers on a local PeerServer: join, input both ways, drop and rejoin, room full
```
URL options: `?local` skips the start screen (local play), `?solo` starts solo with Bruno, `?seed=N` fixes the item layout,
`?signal=host:port` uses your own PeerServer, `?lag=ms` adds artificial network delay to sends,
`?debug` opens the tuning panel, `#CODE` joins room CODE.
```
npm run build      # typecheck + production build
```

## Architecture (as built)
- `src/config/tuning.ts` holds every tunable number. The debug panel (backtick key) edits it live.
- `src/sim/` is the headless simulation (TypeScript + Rapier).
  - It is typechecked with `tsconfig.sim.json`, which has no DOM lib, so browser APIs can't creep in.
  - `Sim.step(inputs)` advances one fixed 1/60 s tick.
  - State is read from `sim.players` / `sim.items`, which keep `xf`/`prev` transforms for interpolation.
  - Events come out of `sim.drainEvents()`.
- `src/sim/items/defs.ts` defines items as pure data.
  - Parts with `collide !== false` become colliders.
  - Every part becomes a mesh.
- `src/sim/bot.ts` holds scripted simulated players, used by tests and the e2e run (and later solo mode).
- `src/client/` holds the browser side.
  - Three.js rendering with interpolation (`render/`).
  - Keyboard and gamepad input (`input/`).
  - Web Audio synth (`audio/`).
  - HUD and debug panel (`ui/`).
  - `main.ts` runs the fixed-step accumulator, capped at 5 steps per frame.
- Test hook: `window.__overpacked` exposes `sim`, `setInputOverride`, `restart`, `bots` and `stats`.

## Decisions
- **Rapier build:** `@dimforge/rapier3d-compat` 0.21 (WASM inlined), so the same code runs in browser, Vitest and Node.
- **Characters** are dynamic capsules with locked rotation. They chase a target velocity with capped acceleration, measured relative to the body they stand on, which prepares for the moving van. This makes bumping and shoving real.
  - Jumps get coyote time and input buffering (6 ticks each).
- **Holding:**
  - **Grip force.** A capped spring-damper force pulls on each holder's grab point, plus gravity compensation. Nothing is teleported.
  - **Reaction.** Each holder is pushed back by 60% of the horizontal force.
  - **Contact filtering.** A physics hook disables contact between a holder and the item they hold.
  - **Heavy items.** Per-holder strength caps make two-player items liftable only by two. One player can lift one end and drag (it emerges from torque, with no special case).
  - **Breaking.** The grip breaks when the grab point is more than `grab.breakDistance` from its target, which settles tug-of-war.
  - **Turning.** On grab, the item's pose relative to the player snaps to the nearest 90° orientation. Turn (yaw) and tip (pitch) work in 90° steps, which makes stacking line up.
  - **Facing during heavy carries.** Holders keep facing their grip and strafe, so a shared sofa isn't wrenched around when someone turns.
- **Throw:** hold to charge (0.8 s), release to throw.
  - Heavier items fly proportionally slower.
  - Empty-handed, the same button shoves; a fully charged shove makes the other player drop what they hold.
  - Two players can hold any item. Grabbing a light item someone else holds starts a tug-of-war.
- **Masses:** simulation mass is kept within 15:1 across items and players (unit-tested). `displayKg` is cosmetic.
- **Stability:** a global speed cap applies, plus CCD on items whose smallest dimension is under 0.6 m. Anything below `world.killY` or far outside the world is recovered.
- **Controls:**
  - P1 keyboard: WASD to move, Space jump, R grab, F throw, Q turn, E tip.
  - P2 keyboard: Arrows to move, Right Shift jump, `.` grab, `/` throw, `,` turn, `;` tip. The numpad also works.
  - Pads: stick or D-pad to move, A jump, X grab, B or RT throw, LB turn, RB tip, Start restart.
  - With one pad connected, it controls P2.
- **Readability:** P1 "Pip" is a round orange bean with an orange-red beanie. P2 "Bruno" is a teal block with a yellow cap. They differ by shape as well as colour.
- **Camera:** one shared camera keeps both players in frame, biased towards the van. The van roof fades out when someone is inside.

## Packing round (as built)
- Countdown "3, 2, 1, GO!" (players frozen), then **60 s** to load the van (`TUNING.round`). The clock sits under the van counter; it turns red and ticks for the last 10 s.
- The round ends when time runs out, or early once every item has stayed in the van for 1 s. A result card shows the score, a quip and **Play again**.
- The round lives in the simulation (`Sim.round`, phases free / countdown / pack / over) and travels in every snapshot (protocol v2), so both phones agree on the clock and the result.
- Online, the host wanders freely until the friend joins; the timed round starts for both at that moment. Either phone's Play again restarts it for both.
- Tests set `TUNING.round` (e.g. countdown 0, long pack time) and restart to play untimed.

## Solo play with Bruno the robot (as built)
- **Play solo** on the start screen (or `?solo`): you're Pip, and the computer plays Bruno. The round is the same 60 s.
- `src/sim/helper.ts` is headless and deterministic, and runs once per physics step like any other input. In priority order:
  1. You pick up something heavy (or stand ready to): he comes and takes the other end, then **copies your joystick** so you carry it as one. When it's in the van, he lets go.
  2. Otherwise he carries light things to the van himself: he lines up behind the ramp, walks in, puts things down at spread-out spots deep inside, and walks back out.
  3. Only heavy things left: he holds one end and calls you over ("Help me with the sofa!").
- He moves at 85% of your speed. Things he fails to fetch are skipped for 10 s, and he side-steps when stuck. On his own he packs all three light items in 12–48 s depending on the layout, so you still matter.
- He talks in a speech bubble ("Getting the floor lamp", "I'll get the other end!", "Teamwork!").
- Tests: `tests/unit/helper.test.ts` (6 layouts, sofa carry) and `npm run e2e:solo` (menu, phone, lift together).

## Mobile / touch (as built)
History: the first version had a fixed joystick (felt clunky), the second walked towards your finger (hard to control, said the playtest), so the third is a **floating joystick plus a named PICK UP button**.
- **Joystick:** put a thumb down anywhere on the scene and drag. The base appears under the thumb and follows it if you drag past the edge. When not in use it rests, faded, in the bottom-left corner as a reminder.
- **PICK UP button:** a big button in your colour appears bottom-right whenever something is in reach, naming it ("PICK UP · Floor lamp"). Heavy things say "LIFT · Sofa · needs 2", and pulse green with "now!" once your partner has their end.
- **Tap an item** (a quick tap, under 300 ms and 12 px) still walks you over and picks it up.
- **Other buttons on the right edge:**
  - With empty hands: JUMP, plus SHOVE when your partner is close.
  - While holding: THROW (hold to charge, with a ring), DROP, TURN and TIP.
  - Multi-touch works, so you can steer with one thumb while charging a throw with the other.
- Touch drives player 1 on this device and produces the same `RawInput` as keyboards and pads. The simulation is unaware of it.
- Picking ray-casts the item meshes, then the van, then the ground plane.
- **Rendering for phones:**
  - Static geometry and each item are baked into single vertex-coloured meshes: about 46 draw calls in total, down from several hundred.
  - No MSAA on phones, a 1024² shadow map, and the pixel ratio capped at 1.5.
  - Adaptive resolution drops by 0.25 per second while below 55 fps (floor 0.75) and recovers after 4 good seconds.
- **Screen handling:**
  - `100dvh`, safe-area insets, visualViewport resize, and pinch, double-tap and long-press blocking.
  - Portrait camera pull-back.
  - Audio resumes on taps and when returning to the tab.
  - Light vibration on grab and big impacts (Android only).
- A top bar on touch devices has Restart and fullscreen (where supported). Add `?debug` to the URL for the tuning panel.

## Online play (as built)
- **Model:** the phone that taps *Start a game* is the host. It runs the only simulation. The guest's phone sends its input; the host sends back world snapshots 20 times a second. There's no game server: phones talk directly over WebRTC (PeerJS). The free PeerJS cloud handles the introductions and the relay fallback.
- **Code:** `src/net/protocol.ts` (messages, input packing, the 20 Hz binary snapshot of about 0.4 KB for 5 items and under 1.3 KB for 40) and `src/net/mirror.ts` (the guest plays snapshots back 100 ms behind, smoothly, with drift correction). Both are headless and unit-tested. `src/client/net/transport.ts` wraps PeerJS. `src/client/ui/lobby.ts` has the start screen, banners and status cards. `src/sim/view-state.ts` is the read-only world shape that both the real sim and the mirror provide to rendering, HUD and touch.
- **Rooms:** a 4-character code (no 0/O/1/I/L) is the host's PeerJS id. The invite link is `<site>/#CODE`; opening it joins straight away. A third phone gets "room full". A wrong code gets "no game with that code".
- **Drop and rejoin:** if the guest goes quiet for 5 s (closed tab, lost signal), the host pauses and offers 30 s to come back, "Keep playing alone", or "Leave". The guest retries for 30 s on its own. If the host's game freezes (phone locked), the guest shows "Waiting for Pip…".
- **Who's who:** the host is Pip (orange) and the guest is Bruno (teal). Each phone highlights only its own player and shows only its own prompts. Restart from either phone restarts the shared round.
- **Feel on the guest:** the guest sees its own character about one round trip plus 100 ms late (no prediction yet). On normal mobile networks that should be about 150–250 ms. If it feels sluggish, the next step is client-side prediction for the guest's own character.

## Measurements (this container, headless Chromium with software WebGL)
- Physics: about 1.4 ms per step with 40 loose items in Node, and about 1 ms per frame for 5 items in the browser.
- CPU render time: about 1.4 ms per frame.
- The frame rate here is about 11–12 fps, because the sandbox renders WebGL in software (SwiftShader). This does **not** measure real GPU performance. It needs checking on a real laptop (open the debug panel to see fps).
- Restarting rebuilds the simulation in about 4 ms.
- Emulated phone (Pixel 7 landscape, software GL): 46 draw calls. Adaptive resolution settled at 0.75. Physics about 0.3–0.6 ms per frame.

## Known issues / watch list
- The real-GPU frame rate is unmeasured (see above). Shadows use one 2048² map that follows the camera.
- With many items queued for spawn, extra items drop from higher up in the same 12 driveway slots. That's fine for the stress test; M3 needs proper layout.
- Bot path-finding is naive: the e2e script sets up the sofa carry by placing players. Real players don't need this.
- The item quirks (`quirk` field) are data only so far, implemented in M3.
- The packing timer and round flow arrive in M2. M1 is a free-play sandbox with an "in the van" counter.

- Throw direction on touch is the way you last walked. Swipe-to-throw is a possible improvement if aiming feels vague.
- Not yet tested on a real phone: real GPU frame rate, iOS Safari audio unlock, and notch and safe-area layout.
- Online play has only been tested here, between two browsers on one machine. Real phones on mobile networks still need trying, including a carrier network where only the TURN relay works.
- The PeerJS cloud is a free shared service with no uptime promise. If it's ever unreliable, self-host a PeerServer (about $0–5 a month) and pass its address.
- One ordered channel carries both input and snapshots, so a lost packet briefly delays everything behind it. That's fine at this scale.
- A guest whose browser goes to the background stops sending input, so the host pauses after 5 s and waits for them. That's intended.

## Next steps
1. Deploy to its own GitHub Pages site, in a separate repository from the YouTube tracker.
2. Try two real phones and give feedback on lag and touch controls.
3. Then milestone 2 (full round). With one player per phone, the driver and rider each get their own full-screen view, so split screen is needed only for desktop local play. The rider-in-van prototype still comes first.
