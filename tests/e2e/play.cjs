// Browser play-test: loads the game, drives two simulated players (real
// keyboard events, then scripted bots through the same input hook), checks
// the game reacts, and fails on any console error.
// Usage: start `npm run dev`, then `npm run e2e` (URL via OP_URL).
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const URL = process.env.OP_URL || 'http://127.0.0.1:5173/?local&seed=1';
const OUT = path.join(__dirname, '../../test-output');
fs.mkdirSync(OUT, { recursive: true });

(async () => {
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 960, height: 540 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));

  await page.goto(URL);
  await page.waitForFunction(() => window.__overpacked && window.__overpacked.sim, null, { timeout: 20000 });
  // These checks need free movement: skip the countdown and give plenty of time.
  await page.evaluate(() => { const o = window.__overpacked; o.TUNING.round.countdown = 0; o.TUNING.round.packTime = 600; o.restart(); });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(OUT, '1-start.png') });

  const state = () => page.evaluate(() => {
    const s = window.__overpacked.sim;
    return {
      players: s.players.map((p) => ({ x: p.xf.px, y: p.xf.py, z: p.xf.pz, hold: p.hold ? p.hold.item : -1 })),
      items: s.items.map((i) => ({ id: i.def.id, x: i.xf.px, y: i.xf.py, z: i.xf.pz })),
      inVan: s.itemsInVan(),
      stats: window.__overpacked.stats,
    };
  });

  // --- 1. Real keyboard: both players on one keyboard.
  const before = await state();
  await page.keyboard.down('KeyW');
  await page.keyboard.down('ArrowLeft');
  await page.waitForTimeout(700);
  await page.keyboard.up('KeyW');
  await page.keyboard.up('ArrowLeft');
  const after = await state();
  const p1moved = before.players[0].z - after.players[0].z;
  const p2moved = before.players[1].x - after.players[1].x;
  console.log(`keyboard: P1 moved ${p1moved.toFixed(2)} towards van, P2 moved ${p2moved.toFixed(2)} left`);
  if (p1moved < 1 || p2moved < 1) throw new Error('keyboard input did not move both players');

  await page.keyboard.press('Space');
  await page.waitForTimeout(120);
  const jumping = await state();
  console.log(`keyboard: P1 jump height ${(jumping.players[0].y - after.players[0].y).toFixed(2)}`);

  // --- 2. Scripted packing session with two simulated players.
  await page.evaluate(() => {
    const op = window.__overpacked;
    op.restart();
    const s = op.sim;
    const B = op.bots;
    const I = (o) => Object.assign({ moveX: 0, moveZ: 0, jump: false, grab: false, throw: false, rotate: false, tilt: false }, o);
    // Phase A: P1 carries the lamp up the ramp, P2 lobs the gnome at the van.
    // Phase B: both carry the sofa in lengthwise (front player walks in first).
    const sofaId = s.items.findIndex((i) => i.def.id === 'sofa');
    let phaseB = false;
    const sync = (pid) => (sim, _p, t) => {
      // wait for the partner to finish phase A, then set up the sofa carry
      if (!phaseB) {
        if (window.__bots.every((b, i) => i === pid || b.atSync) || t > 900) {
          phaseB = true;
          const sofa = sim.items[sofaId];
          sofa.body.setRotation({ x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 }, true); // long axis along Z
          sofa.body.setTranslation({ x: 0, y: 0.5, z: 4.5 }, true);
          sim.placePlayer(0, 0, 4.5 - 1.3, 0);
          sim.placePlayer(1, 0, 4.5 + 1.3, Math.PI);
          return null;
        }
        window.__bots[pid].atSync = true;
        return I({});
      }
      return null;
    };
    const steer = (tx, tz, n) => (sim, _p, t) => {
      const it = sim.items[sofaId];
      const dx = tx - it.xf.px, dz = tz - it.xf.pz;
      const d = Math.hypot(dx, dz);
      if (d < 0.25 || t > n) return null;
      return I({ moveX: dx / d, moveZ: dz / d });
    };
    const bots = [
      new B.Bot(0, [B.fetch('lamp'), B.walkTo(0, 1.5), B.walkTo(0, -5.6, 0.35, 300), B.press('grab'), B.walkTo(0, 1.5), sync(0), B.wait(10), B.press('grab'), B.wait(30), steer(0, -1.0, 600), steer(0, -4.8, 400), B.press('grab'), B.wait(30)]),
      new B.Bot(1, [B.fetch('gnome'), B.walkTo(0.6, 3), B.throwToward(0, -1, 48), B.wait(30), sync(1), B.wait(12), B.press('grab'), B.wait(28), steer(0, -1.0, 600), steer(0, -4.8, 400), B.press('grab'), B.wait(30)]),
    ];
    window.__bots = bots;
    op.setInputOverride((sim) => bots.map((b) => b.input(sim)));
  });

  const shots = [4000, 12000, 20000];
  let t0 = 0;
  for (let i = 0; i < shots.length; i++) {
    await page.waitForTimeout(shots[i] - t0);
    t0 = shots[i];
    await page.screenshot({ path: path.join(OUT, `${i + 2}-bots.png`) });
  }
  await page.waitForFunction(() => window.__bots.every((b) => b.done), null, { timeout: 90000 }).catch(() => console.log('bots did not finish in time'));
  const end = await state();
  await page.screenshot({ path: path.join(OUT, '5-end.png') });
  console.log('end state:', JSON.stringify(end.items.map((i) => `${i.id}@${i.x.toFixed(1)},${i.y.toFixed(1)},${i.z.toFixed(1)}`)));
  console.log(`in van: ${end.inVan}/5, fps ${end.stats.fps}, physics ${end.stats.stepMs} ms, render ${end.stats.renderMs} ms`);

  // --- 3. Restart speed + debug panel.
  const tr = Date.now();
  await page.evaluate(() => window.__overpacked.setInputOverride(null));
  await page.keyboard.press('Backspace');
  await page.waitForTimeout(50);
  console.log(`restart round-trip ${Date.now() - tr} ms`);
  await page.keyboard.press('Backquote');
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(OUT, '6-debug.png') });
  await page.keyboard.press('Backquote');

  // --- 4. Timed round: countdown, clock, time's up -> the drive -> invoice -> Next job by mouse.
  await page.evaluate(() => { const o = window.__overpacked; Object.assign(o.TUNING.round, { countdown: 1, packTime: 2, loadedPause: 1, driveTime: 1, lateLimit: 1 }); o.restart(); });
  const ph0 = await page.evaluate(() => window.__overpacked.sim.round.phase);
  await page.waitForFunction(() => window.__overpacked.sim.stage === 'track', null, { timeout: 10000 });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(OUT, '7-road.png') });
  await page.waitForSelector('.result:not(.hidden) .invoice', { timeout: 12000 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(OUT, '8-invoice.png') });
  const next = await page.locator('.invoice .next').innerText();
  await page.click('.result-card button');
  await page.waitForTimeout(100);
  const ph1 = await page.evaluate(() => [window.__overpacked.sim.stage, window.__overpacked.sim.round.phase].join('/'));
  const cardGone = await page.evaluate(() => document.querySelector('.result').classList.contains('hidden'));
  console.log(`timed round: ${ph0} -> road -> invoice ("${next}") -> Next job -> ${ph1}`);
  if (ph0 !== 'countdown' || ph1 !== 'yard/countdown' || !cardGone || !/P2|Player 2|drives/.test(next)) { console.error('timed round flow failed'); process.exit(1); }

  await browser.close();
  const real = errors.filter((e) => !/GPU stall|swiftshader|WebGL.*fallback|Automatic fallback/i.test(e));
  if (real.length) {
    console.error('Console errors/warnings:\n' + real.join('\n'));
    process.exit(1);
  }
  if (end.inVan < 2) { console.error('Expected at least two items in the van'); process.exit(1); }
  console.log('E2E OK');
})().catch((e) => { console.error(e); process.exit(1); });
