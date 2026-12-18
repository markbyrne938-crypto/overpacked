# Overpacked: progress log

## Status
**Milestone 1 (Toy box): done. Mobile browser support added. Two-phone online play built, tested and live at https://markbyrne938-crypto.github.io/overpacked/. A 60-second packing round (the first part of milestone 2) and a joystick with a PICK UP button were added from playtest feedback. Solo play with Bruno the robot is live. The driving prototype is live. **The full round is now joined up: pack (60 s) → drive the packed van to the customer → damage invoice → swap seats → next job**, in solo (with Bruno), on one screen, and on two phones online.**

**Platform change (2026-12-16):** the main target is now the mobile browser, with **one player per phone**. Two-player play on phones therefore needs online play, so milestone 5 is proposed to move up (see ONLINE_PLAN.md). Desktop keyboard and gamepad play stays supported.

| Milestone | State |
|---|---|
| 1. Toy box | ✅ built and tested |
| 2. Full round (pack → drive → deliver) | **joined up**: pack → drive the packed van → invoice → swap seats, in solo, local and two-phone online. Still to do: the real 60–90 s route with its big set piece (the drive uses the test track loop) |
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
npm run e2e:drive  # driving prototype on an emulated phone: pedals, steering, horn, swap seats, BRACE, fall out + rescue
npm run e2e:round  # a whole solo job on a phone: pack, drive home, invoice adds up, Next job swaps seats
```
URL options: `?local` skips the start screen (local play), `?solo` starts solo with Bruno, `?drive` / `?drive=rider` opens the driving prototype, `?seed=N` fixes the item layout,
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

## Driving prototype (as built)
The brief's hardest physics problem, solved on its own before building the full round on it: a person standing in the back of a moving van.

**The van** (`src/sim/vehicle.ts`) is one dynamic Rapier body (the same walls the players already know, trimmed for road clearance) on Rapier's ray-cast vehicle controller with four wheels:
- rear-wheel drive with a simple torque curve (pull fades towards top speed);
- brake pedal brakes, and reverses once stopped;
- handbrake (Space) locks the rear wheels and halves their grip, for slides;
- steering lock eases off with speed, and the wheels turn at a limited rate;
- the centre of mass is set low (`drive.comDrop`) so it leans in bends but rarely rolls;
- a little downforce, a top-speed cap, and if it does end up on its roof it rights itself after 2 s.
Cargo weight affects handling for free: items are ordinary bodies resting on the van floor, so a heavy load at the back really does unload the front wheels. All numbers are in `TUNING.drive` and live in the debug panel.

**The rider** (approach, as explained before building):
1. *Velocity is relative to what you stand on.* Characters already chased a target velocity measured against the ground body's own velocity at the contact point, so standing still on a moving floor means moving with it, including the floor's rotation in bends.
2. *Facing turns with the van*, so "forward" on the stick stays forward as the van corners.
3. *Footing is limited.* On the van floor you can only change your velocity at `ride.footingAccel` (7 m/s²), so hard braking (about 10 m/s²), bumps and sharp bends slide you around.
4. *BRACE* (hold C, pad Y, or the big orange button) plants your feet: grip goes up to `ride.braceAccel` (48 m/s²) and you stop walking.
5. *Airborne you keep the van's motion* (fading over `ride.airRefFade`), so a hop or a bump doesn't drop you off the back.
6. *Falling out:* the rider runs after the van (the camera turns to follow them, facing the van). More than 22 m behind for 4 s, and they're put back in.
The driver sits in the cab as a kinematic passenger with its collider off.

**Measured headlessly** (`tests/unit/drive.test.ts`, 13 tests):
- The van settles on four wheels, goes the way it points, never exceeds top speed, steers the right way, brakes to a stop then reverses, and rights itself after a roll.
- At steady speed the rider drifts less than 0.15 m in 2 s. They turn with the van, and can walk across the floor while it moves.
- A hard stop slides an unbraced rider about 0.5 m; braced, under 0.3 m.
- **The brief's stress test:** Bruno drives a full lap carrying 20 items plus a braced rider, and the test fails on any non-finite, too-fast (over 28.5 m/s) or out-of-bounds body.
  - Lap time is about 39 s. The fastest item reaches 15–18 m/s; about half the 20 stacked items come out, on corners, the hill and the washboard.
  - The careful 5-item load survives a full lap intact.
- Tuning found by these runs:
  - The first engine (0–9 m/s in 1.6 s) tipped the lamp straight out of the back. Its "topples" quirk tips at about 5.8 m/s², so the engine was softened.
  - The hill went from 3 m to 2.2 m, because with this game's strong gravity a laden van couldn't climb a 20° slope.

**The test track** (`src/sim/track.ts`, drawn by `src/client/render/track-view.ts` from the same data):
- A 305 m loop with tight bends.
- Three speed bumps, then potholes, then a hill with a crest that goes light, then washboard ripples.
- A jump ramp in the infield.
- The ground is a Rapier heightfield built from one height function; the renderer builds its ground mesh from the same function.

**Playing it:** start screen → *Driving prototype* → **Drive** or **Ride in the back**. You play with Bruno, who takes the other seat; "⇄ Swap seats" changes roles at any time.
- When Bruno drives, he follows the road and reads it ahead, slowing for bends and bumps and taking a run-up at the hill. He calls out what's coming ("Speed bumps! Hold BRACE!").
- When Bruno rides, he braces and comments on your driving.
- Phone controls:
  - Driver: drag left/right to steer, with big GAS and BRAKE pedals and a HORN button.
  - Rider: joystick, BRACE, and the usual hands (pick up, throw), so you can grab things before they go.
- Keyboard:
  - Driver: W gas, S brake/reverse, A/D steer, Space handbrake, R horn.
  - Rider: WASD move, hold C to brace.
- Extra detail:
  - The rear doors are open and swing on a spring as you speed up, brake and hit bumps.
  - Wheels steer, spin and follow the suspension, and dust kicks up off the rear tyres.
  - The engine sound has fake gear changes, and the tyres squeal when sliding.
  - The chase camera pulls back and widens with speed. The rider's camera looks down into the cargo bay.

**Not yet:**
- The packing round and the drive are still separate. In the real round, the drive starts with whatever you packed, then delivery and the damage invoice.
- The real route with a big set piece.
- Two-phone online driving: the snapshot needs the van's transform and wheel state.
- Desktop two-player split screen.

## Full round (as built)
- **Flow:** countdown → pack (60 s) → "ALL PACKED!" / "TIME’S UP!" (2.5 s) → the same van, with exactly what was packed, where it was packed, appears at the start of the road → countdown → drive → cross the line under the gantry: "DELIVERED!", the van brakes to a stop and things settle (2.5 s) → the invoice → **Next job** swaps seats and goes back to the yard. ⟲ Restart replays the current job from packing.
- **Who drives:** job 1 player 1 (Pip / you / the host) drives, job 2 the other player, and so on. Solo: when Bruno rides he holds BRACE the whole way; when he drives he's the pure-pursuit driver from the prototype, with his running commentary.
- **The road:** one lap of the test track (about 300 m). A 🏠 clock counts down 75 s; after that the clock turns red, “LATE +0:12”, and every second costs £4. 45 s late, you give up. A route bar under the counter shows the van creeping towards the house.
- **Damage:** a hit harder than an item's `fragility` damages it: at twice the fragility force a hit costs 25% of its value, never more than 60% in one hit, and hits on one item count at most every 0.4 s (so a fridge pressed against the wall in a bend is one hit, not sixty a second). People bumping into things and things being carried don't count: holding an item protects it. Damaged things go darker; each hit cracks, puffs dust and floats “−£N”. Damage counts in the yard too (throwing the lamp is a bad idea).
- **Invoice:** job fee = the value of everything. Off it: damage (its share of the value), fell out on the road (full value), left behind in the yard (half: a second trip), never arrived (you gave up: half, plus damage), and lateness. Stars: ≥95% of the fee ★★★, ≥70% ★★, ≥40% ★. The total can go negative.
- **Online:** protocol v3. `start` carries the stage, who drives and the job number; snapshots carry the van (body, wheels, speed, pedals) and item damage, about 1.35 KB each; the host sends the `invoice` and the guest's Next job button sends `next`. A guest who reconnects mid-drive gets the road (and the invoice, if it's up).
- **Tunables:** `round.loadedPause/driveTime/lateLimit/laps/arriveHold`, `damage.*`, `pay.*` in `src/config/tuning.ts`.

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
- The drive is one lap of the test track, not yet the real 60–90 s route with a big set piece.
- One screen, two players on the road: both share the camera behind the van. It works; a split screen may suit it better.
- Damage thresholds were tuned from measured forces (fridge up to 10 kN in hard driving, lamp 2.3 kN falling out at speed). They need playtesting: is it too harsh, or too forgiving?

- Throw direction on touch is the way you last walked. Swipe-to-throw is a possible improvement if aiming feels vague.
- Not yet tested on a real phone: real GPU frame rate, iOS Safari audio unlock, and notch and safe-area layout.
- Online play has only been tested here, between two browsers on one machine. Real phones on mobile networks still need trying, including a carrier network where only the TURN relay works.
- The PeerJS cloud is a free shared service with no uptime promise. If it's ever unreliable, self-host a PeerServer (about $0–5 a month) and pass its address.
- One ordered channel carries both input and snapshots, so a lost packet briefly delays everything behind it. That's fine at this scale.
- A guest whose browser goes to the background stops sending input, so the host pauses after 5 s and waits for them. That's intended.

## Next steps
1. Deploy to its own GitHub Pages site, in a separate repository from the YouTube tracker.
2. Try two real phones and give feedback on lag and touch controls.
3. ~~Rider-in-van prototype~~ done (see "Driving prototype"). Playtest it on a phone: does steering, the pedals and BRACE feel right? Is it too easy or too hard to keep things in?
4. ~~Join it up into the full round~~ done (see "Full round"). Playtest a few jobs: is the drive the right length, is the damage fair, does the invoice feel good?
5. The real route: 60–90 s of potholes, speed bumps, sharp bends, the steep hill and one big set piece, from the old house to the customer's.
