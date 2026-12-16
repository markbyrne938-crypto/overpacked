# Online play for two phones: plan and cost estimate

Status: **approved and built** (the P2P host approach below). See PROGRESS.md, "Online play (as built)", for what exists and how it's tested.

## Goal
Two people, each on their own phone, play together in one game. No accounts, and no matchmaking with strangers.
1. One player taps **Start a game** and gets a short room code and a share link, e.g. `overpacked.example/#K7QP`.
2. The other opens the link or types the code.
3. If someone drops, they can rejoin within a short window.

## Recommended approach: one phone hosts the simulation (peer-to-peer)
The simulation is already headless and input-driven, so either phone can run it.

- **The host phone** runs the one authoritative `Sim` at 60 Hz, exactly as it does today. It applies its own input locally and the guest's input from the network.
- **The guest phone** sends its `PlayerInput` (about 30 per second, around 20 bytes each). It receives compact snapshots of every body (20 per second) and renders them about 100 ms behind with interpolation. It does not run physics.
- **Transport:** WebRTC data channels. Snapshots are unreliable and unordered (a late one is useless). Inputs and events are reliable.
- **Connection setup:** a tiny signalling service swaps connection details using the room code. STUN finds a direct path. TURN relays the traffic when a direct path isn't possible, which is common on mobile data networks.
- **Remote player smoothing:**
  - The guest sees the world about 100 ms in the past.
  - The guest's own character starts as interpolation plus quick feedback: the walk-target ring and button press animations show immediately.
  - If walking feels laggy on real phones, next comes client-side prediction for the guest's own character only. Cargo stays authoritative.
- **Reconnect:**
  - If the guest drops, the host pauses the round with "Waiting for Bruno…" for up to 30 s, and the guest reconnects with the same code.
  - If the host drops, the guest shows "Host disconnected" with a 30 s rejoin window. The host's simulation is only lost if the host's tab is closed.
  - Moving the simulation to the other phone isn't planned.
- **Snapshot size:**
  - About 13 bytes per body (quantised position plus compressed rotation), sent only for bodies that moved.
  - The van, 40 items and 2 players come to under 1 KB per snapshot. At 20 Hz that's about 14 KB/s, roughly 50–60 MB per hour of play.

### Why not a dedicated server?
| | Host phone (recommended) | Dedicated server |
|---|---|---|
| Running cost | about $0 at small scale | a VPS from day one |
| Host latency | none | one round trip |
| Guest latency | direct when possible, often lower than via a server | one round trip |
| Phone load | host does physics too: about 0.3–1.5 ms per tick (measured on desktop, so expect 3–5× slower on phones) | none |
| If the host leaves | game ends unless they come back within the window | game continues |
| Cheating | irrelevant in a co-op game | n/a |

Because the simulation is headless, switching later is cheap. The same `Sim` runs in Node (the headless tests already do), so a dedicated server would be about a week of extra work.

## Cost estimate at the expected usage: under 100 hours of play a month
- **Traffic:** about 100 hours × 60 MB ≈ 6 GB a month, and only the relayed share of that counts for TURN. That's about 0.6% of Cloudflare's 1,000 GB free TURN allowance.
- **Host-phone set-up (recommended): $0/month.** Static hosting, STUN and signalling all fit in free tiers, and TURN stays far inside its free allowance.
- **Dedicated-server alternative: about $1–3/month.** This assumes a machine that starts when a room opens and stops when idle (Fly.io bills per second). 100 hours at $0.003–0.02/hour is $0.30–2, plus a little egress. The trade-off is a few seconds of cold start when creating a room.
- **Conclusion:** at this scale cost doesn't decide between the two. The choice comes down to feel and upkeep (see "Why not a dedicated server?").

## Cost estimate at larger scale (for reference)
Prices were checked on 2026-12-16, and some sources disagree, so they should be verified before committing.

**Recommended set-up, small scale (up to thousands of games a month):**
| Part | Service (example) | Cost |
|---|---|---|
| Hosting the game files | Cloudflare Pages or GitHub Pages | free |
| Signalling (room codes) | Cloudflare Workers with a Durable Object, or a tiny Node service | free tier, or about $5/month |
| STUN | stun.cloudflare.com | free, unlimited |
| TURN relay (when needed) | Cloudflare Realtime TURN | first 1,000 GB/month free, then $0.05/GB |

At about 60 MB per relayed hour of play, 1,000 GB covers roughly 16,000 relayed game-hours a month. **Expected total: $0–5/month.**

**Dedicated-server option, for comparison:**
- Physics costs about 1–9% of a CPU core per room. One small 2-vCPU VM handles roughly 15–30 rooms at once.
- Compute:
  - Fly.io's smallest shared-CPU machine is $2.19/month with 256 MB. A realistic 1–2 GB machine is more, with RAM at about $6 per GB per month.
  - Hetzner raised prices in 2026. Small instances are around €5–10/month, but plan names, prices and availability changed this year.
- Traffic: about 100–120 MB per game-hour, since snapshots go to both phones. On Fly this is metered per GB. Hetzner includes a large monthly allowance.
- **Expected total: about $10–25/month at small scale**, growing with players online at the same time.

## Milestone impact
Testing two-player features is only meaningful on two phones, so I suggest this order:
1. **Next: "Two phones" (former milestone 5, moved up).**
   - Room code and share link, signalling, WebRTC host/guest, snapshot sync and interpolation, input sending, and the reconnect window.
   - Built on the existing toy box, so you can play it on two phones straight away.
   - Includes a local two-tab test harness, plus throttled and lossy network simulation in the browser tests.
2. **Milestone 2 (full round), built online-first.**
   - The driver's phone shows the road and the rider's phone shows the cargo bay, each full screen. Split screen remains only for desktop local play.
3. Milestones 3 and 4 as planned. Daily Delivery and replays work the same online: the host records the replay buffer.

## Risks
- **Mobile networks:** some carriers block peer-to-peer. TURN covers this, at relay cost.
- **iOS Safari:** WebRTC data channels work. Background tabs freeze timers, so a host switching apps pauses the game. This is handled as a disconnect with the rejoin window.
- **Host phone performance:** physics and rendering share one device. Adaptive resolution helps. A cheap phone could move physics to a Web Worker.
- **Guest feel:** carrying something together with 100 ms or more of delay may feel mushy for the guest. The fix is the own-character prediction mentioned above.
