// Online play-test: two browser pages (two "phones") on one local PeerServer.
// Host starts a room, guest opens the invite link, then we check that each
// side's input moves its own character on both screens, that the guest's
// disconnect pauses the host and a rejoin resumes it, and that nothing logs
// errors. Usage: `npm run dev`, then `npm run e2e:online`.
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const BASE = process.env.OP_URL || 'http://127.0.0.1:5173/';
const SIGNAL_PORT = 9123;
const Q = `?signal=127.0.0.1:${SIGNAL_PORT}`;
const OUT = path.join(__dirname, '../../test-output');
fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function check(ok, msg) { console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) throw new Error(msg); }

(async () => {
  const server = spawn(path.join(__dirname, '../../node_modules/.bin/peerjs'), ['--host', '127.0.0.1', '--port', String(SIGNAL_PORT)], { stdio: 'ignore' });
  await sleep(1200);
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const errors = [];
  const open = async (name) => {
    const ctx = await browser.newContext({ viewport: { width: 800, height: 450 }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`${name}: ${m.text()}`); });
    page.on('pageerror', (e) => errors.push(`${name} pageerror: ${e.message}`));
    return { ctx, page };
  };
  const net = (p) => p.evaluate(() => window.__overpacked.net);
  const players = (p) => p.evaluate(() => window.__overpacked.world.players.map((q) => ({ x: q.xf.px, z: q.xf.pz })));
  const holdKey = async (p, key, ms) => { await p.keyboard.down(key); await sleep(ms); await p.keyboard.up(key); };

  try {
    // --- Host creates a room.
    const H = await open('host');
    await H.page.goto(BASE + Q);
    await H.page.waitForSelector('.lobby .host');
    await H.page.screenshot({ path: path.join(OUT, 'online-1-lobby.png') });
    await H.page.click('.lobby .host');
    await H.page.waitForFunction(() => window.__overpacked.net.code, null, { timeout: 15000 });
    const code = (await net(H.page)).code;
    check(/^[A-Z2-9]{4}$/.test(code), `host got room code ${code}`);
    await sleep(500);
    await H.page.screenshot({ path: path.join(OUT, 'online-2-waiting.png') });

    // --- Guest joins through the invite link.
    let G = await open('guest');
    await G.page.goto(`${BASE}${Q}#${code}`);
    await G.page.waitForFunction(() => window.__overpacked.net.guestState === 'playing', null, { timeout: 15000 });
    await H.page.waitForFunction(() => window.__overpacked.net.connected, null, { timeout: 5000 });
    check(true, 'guest connected and playing');
    // Joining starts a fresh timed round for both: countdown, then the clock runs.
    const hostPhase = await H.page.evaluate(() => window.__overpacked.sim.round.phase);
    check(hostPhase === 'countdown', `round starts with a countdown on join (${hostPhase})`);
    await G.page.waitForFunction(() => window.__overpacked.world.round.phase === 'pack', null, { timeout: 8000 });
    await sleep(300);

    // --- Guest's keyboard moves Bruno (P2) on the host; host sees it, guest sees it mirrored.
    const h0 = await players(H.page);
    await holdKey(G.page, 'KeyW', 800);
    await sleep(400);
    const h1 = await players(H.page);
    const g1 = await players(G.page);
    check(h0[1].z - h1[1].z > 1, `guest input moved P2 on host by ${(h0[1].z - h1[1].z).toFixed(2)}`);
    check(Math.abs(h0[0].z - h1[0].z) < 0.2, 'guest input did not move P1');
    check(Math.abs(g1[1].z - h1[1].z) < 0.6, `guest mirror tracks host (dz ${(g1[1].z - h1[1].z).toFixed(2)})`);

    // --- Host's keyboard moves Pip (P1), guest sees it.
    await holdKey(H.page, 'KeyA', 800);
    await sleep(500);
    const h2 = await players(H.page);
    const g2 = await players(G.page);
    check(h1[0].x - h2[0].x > 1, `host input moved P1 by ${(h1[0].x - h2[0].x).toFixed(2)}`);
    check(Math.abs(g2[0].x - h2[0].x) < 0.6, 'guest sees P1 move');
    await H.page.screenshot({ path: path.join(OUT, 'online-3-host.png') });
    await G.page.screenshot({ path: path.join(OUT, 'online-4-guest.png') });

    // --- The host's packing clock runs out: both phones go on the road with the packed van.
    await H.page.evaluate(() => { const o = window.__overpacked; o.TUNING.round.loadedPause = 1; o.TUNING.round.countdown = 1; o.sim.round.ticksLeft = 60; });
    await G.page.waitForFunction(() => /TIME.S UP|ALL PACKED/.test(document.querySelector('.bigmsg').textContent), null, { timeout: 5000 });
    check(true, 'guest sees the end of packing');
    await G.page.waitForFunction(() => window.__overpacked.world.stage === 'track' && window.__overpacked.world.round.phase === 'drive', null, { timeout: 10000 });
    const road1 = await G.page.evaluate(() => ({ driver: window.__overpacked.world.driver, inVan: window.__overpacked.world.itemsInVan() }));
    const hostInVan = await H.page.evaluate(() => window.__overpacked.sim.itemsInVan());
    check(road1.driver === 0, `job 1: host drives, guest rides (driver ${road1.driver})`);
    check(road1.inVan === hostInVan, `guest sees the same load (${road1.inVan} / ${hostInVan})`);
    // Host on the gas: the van moves on the guest's screen too. Guest braces: the host's sim sees it.
    await H.page.keyboard.down('KeyW');
    await G.page.keyboard.down('KeyC');
    await sleep(2500);
    const gSpeed = await G.page.evaluate(() => window.__overpacked.world.drive.speed);
    const braced = await H.page.evaluate(() => window.__overpacked.sim.players[1].prevInput.brace);
    await H.page.keyboard.up('KeyW');
    await G.page.keyboard.up('KeyC');
    check(gSpeed > 3, `host's driving shows on the guest (${gSpeed.toFixed(1)} m/s)`);
    check(braced, 'guest\'s BRACE reaches the host');
    await G.page.screenshot({ path: path.join(OUT, 'online-4b-guest-riding.png') });

    // --- Fast-forward to the end of the drive: the invoice on both phones.
    await H.page.evaluate(() => { const o = window.__overpacked; o.TUNING.round.lateLimit = 1; o.sim.round.ticksLeft = 30; });
    await G.page.waitForSelector('.result:not(.hidden) .invoice', { timeout: 8000 });
    await H.page.waitForSelector('.result:not(.hidden) .invoice', { timeout: 2000 });
    const gText = await G.page.locator('.result-card').innerText();
    check(/you drive/i.test(gText), 'guest\'s invoice says they drive next');
    await G.page.screenshot({ path: path.join(OUT, 'online-4c-guest-invoice.png') });

    // --- Guest's "Next job" starts job 2 on the host, seats swapped.
    await G.page.click('.result-card button');
    await H.page.waitForFunction(() => window.__overpacked.sim.stage === 'yard' && window.__overpacked.sim.round.phase === 'countdown', null, { timeout: 3000 });
    await G.page.waitForSelector('.result.hidden', { state: 'attached', timeout: 3000 });
    check(true, 'guest\'s Next job started a new packing round; invoices closed');
    await H.page.waitForFunction(() => window.__overpacked.sim.round.phase === 'pack', null, { timeout: 8000 });
    await H.page.evaluate(() => { window.__overpacked.sim.round.ticksLeft = 30; });
    await H.page.waitForFunction(() => window.__overpacked.sim.stage === 'track' && window.__overpacked.sim.round.phase === 'drive', null, { timeout: 10000 });
    check((await H.page.evaluate(() => window.__overpacked.sim.driver)) === 1, 'job 2: guest drives');
    await G.page.keyboard.down('KeyW');
    await sleep(2500);
    const hSpeed = await H.page.evaluate(() => window.__overpacked.sim.drive.speed);
    await G.page.keyboard.up('KeyW');
    check(hSpeed > 3, `guest's driving moves the van on the host (${hSpeed.toFixed(1)} m/s)`);

    // --- Restart = this job again from packing.
    await H.page.evaluate(() => { window.__overpacked.TUNING.round.packTime = 60; window.__overpacked.restart(); });
    await H.page.waitForFunction(() => window.__overpacked.sim.round.phase === 'pack', null, { timeout: 8000 });
    await G.page.waitForFunction(() => window.__overpacked.world.stage === 'yard', null, { timeout: 3000 });

    // --- Guest drops out: host pauses; guest rejoins with the same link: host resumes.
    await G.ctx.close();
    await H.page.waitForFunction(() => window.__overpacked.net.hostWaiting, null, { timeout: 10000 });
    const t0 = await H.page.evaluate(() => window.__overpacked.sim.tick);
    await sleep(600);
    const t1 = await H.page.evaluate(() => window.__overpacked.sim.tick);
    check(t1 === t0, 'host paused while waiting for guest');
    await H.page.screenshot({ path: path.join(OUT, 'online-5-waiting-rejoin.png') });

    G = await open('guest2');
    await G.page.goto(`${BASE}${Q}#${code}`);
    await G.page.waitForFunction(() => window.__overpacked.net.guestState === 'playing', null, { timeout: 15000 });
    await H.page.waitForFunction(() => !window.__overpacked.net.hostWaiting, null, { timeout: 5000 });
    const t2 = await H.page.evaluate(() => window.__overpacked.sim.tick);
    await sleep(500);
    const t3 = await H.page.evaluate(() => window.__overpacked.sim.tick);
    check(t3 > t2, 'host resumed after rejoin');
    const h3 = await players(H.page);
    await holdKey(G.page, 'KeyS', 600);
    await sleep(300);
    const h4 = await players(H.page);
    check(h4[1].z - h3[1].z > 0.8, 'rejoined guest controls P2');

    // --- A third phone gets "room full".
    const X = await open('third');
    await X.page.goto(`${BASE}${Q}#${code}`);
    await X.page.waitForFunction(() => /full/i.test(document.body.innerText), null, { timeout: 15000 });
    check(true, 'third player told the room is full');
    await X.ctx.close();

    // --- Joining a code nobody hosts fails cleanly.
    const N = await open('nobody');
    await N.page.goto(`${BASE}${Q}#ZZZZ`);
    await N.page.waitForFunction(() => /no game|not find|couldn/i.test(document.body.innerText), null, { timeout: 20000 });
    check(true, 'unknown room code shows an error');
    await N.page.screenshot({ path: path.join(OUT, 'online-6-no-room.png') });
    await N.ctx.close();

    const rtt = (await net(H.page)).rtt;
    console.log(`host-measured round trip: ${rtt} ms`);
    const real = errors.filter((e) => !/Could not connect to peer|peer-unavailable|Failed to load resource/i.test(e));
    if (real.length) console.log(real.join('\n'));
    check(real.length === 0, 'no console errors');
    console.log('ONLINE E2E PASSED');
  } finally {
    await browser.close();
    server.kill();
  }
})().catch((e) => { console.error(e); process.exit(1); });
