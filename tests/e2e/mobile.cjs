// Mobile play-test: emulates a phone (touch, mobile UA, landscape then
// portrait), drives the on-screen controls with real multi-touch events via
// the Chrome DevTools Protocol, and fails on console errors.
// Covers: countdown freeze, joystick, tap-to-fetch, the PICK UP button,
// walk + charge-throw multi-touch, the end-of-round card, portrait framing.
// Usage: start `npm run dev`, then `npm run e2e:mobile`.
const { chromium, devices } = require('playwright');
const fs = require('fs');
const path = require('path');

const URL = process.env.OP_URL || 'http://127.0.0.1:5173/?local&seed=1';
const OUT = path.join(__dirname, '../../test-output');
fs.mkdirSync(OUT, { recursive: true });
const fail = (msg) => { throw new Error(msg); };

(async () => {
  const phone = devices['Pixel 7'];
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const ctx = await browser.newContext({ ...phone, viewport: { width: phone.viewport.height, height: phone.viewport.width }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  const cdp = await ctx.newCDPSession(page);
  const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y, id]) => ({ x, y, id })) });

  await page.goto(URL);
  await page.waitForFunction(() => window.__overpacked && window.__overpacked.sim, null, { timeout: 20000 });
  const st = () => page.evaluate(() => {
    const o = window.__overpacked, s = o.sim;
    return {
      p: s.players.map((p) => ({ x: p.xf.px, y: p.xf.py, z: p.xf.pz, hold: p.hold ? p.hold.item : -1, charge: p.charge, cand: p.candidate })),
      round: { ...s.round }, stats: o.stats,
    };
  });
  const tap = async (sel, holdMs = 80) => {
    const b = await page.locator(sel).boundingBox();
    await touch('touchStart', [[b.x + b.width / 2, b.y + b.height / 2, 3]]);
    await page.waitForTimeout(holdMs);
    await touch('touchEnd', []);
  };
  const proj = (x, y, z) => page.evaluate(([x, y, z]) => window.__overpacked.project(x, y, z), [x, y, z]);
  const visibleBtns = () => page.evaluate(() => [...document.querySelectorAll('#touch .tbtn:not(.hidden)')].map((b) => b.dataset.b));
  const waitFor = async (fn, ms) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await page.waitForTimeout(100); } return false; };
  /** Drag the joystick from (x, y) by (dx, dy) px and hold for ms. */
  const stick = async (x, y, dx, dy, ms) => {
    await touch('touchStart', [[x, y, 1]]);
    for (let i = 1; i <= 4; i++) { await touch('touchMove', [[x + (dx * i) / 4, y + (dy * i) / 4, 1]]); await page.waitForTimeout(16); }
    await page.waitForTimeout(ms);
  };

  // Phones show the touch controls straight away.
  const visible = await page.evaluate(() => getComputedStyle(document.getElementById('touch')).display !== 'none');
  if (!visible) fail('touch controls not shown on a phone');

  // 0. Countdown: the clock shows, nobody can move yet.
  const c0 = await st();
  if (c0.round.phase !== 'countdown') fail(`round should start with a countdown, got ${c0.round.phase}`);
  await stick(200, 300, 0, -60, 400);
  const c1 = await st();
  await touch('touchEnd', []);
  await page.screenshot({ path: path.join(OUT, 'm0-countdown.png') });
  if (Math.abs(c1.p[0].z - c0.p[0].z) > 0.05) fail('player moved during the countdown');
  if (!(await waitFor(async () => (await st()).round.phase === 'pack', 5000))) fail('countdown never reached GO');
  const clock = await page.evaluate(() => document.querySelector('.counter .clock').textContent);
  console.log(`countdown: frozen OK, clock shows "${clock}"`);

  console.log(`buttons with empty hands: ${(await visibleBtns()).join(', ')}`);

  // 1. Joystick: drag up = walk towards the van (-Z); let go = stop.
  const a = await st();
  await stick(200, 300, 0, -70, 700);
  const mid = await st();
  const knobShown = await page.evaluate(() => !document.querySelector('#touch .stick').classList.contains('ghost'));
  await page.screenshot({ path: path.join(OUT, 'm1-joystick.png') });
  await touch('touchEnd', []);
  await page.waitForTimeout(400);
  const after = await st();
  await page.waitForTimeout(300);
  const settled = await st();
  console.log(`joystick: moved ${(a.p[0].z - mid.p[0].z).toFixed(2)} m up-screen; drift after release ${Math.abs(settled.p[0].z - after.p[0].z).toFixed(2)} m`);
  if (!knobShown) fail('joystick did not appear under the thumb');
  if (a.p[0].z - mid.p[0].z < 1) fail('joystick did not walk player 1');
  if (Math.abs(settled.p[0].z - after.p[0].z) > 0.1) fail('player kept walking after the thumb lifted');
  if (Math.abs(a.p[1].x - mid.p[1].x) > 0.05) fail('touch moved player 2, should only drive player 1');
  // Sideways too: drag right = +X.
  const s0 = await st();
  await stick(200, 300, 70, 0, 500);
  const s1 = await st();
  await touch('touchEnd', []);
  if (s1.p[0].x - s0.p[0].x < 0.8) fail('joystick right did not walk right');

  // 2. Tap the gnome: P1 walks over and picks it up.
  const gnome = await page.evaluate(() => { const g = window.__overpacked.sim.items.find((i) => i.def.id === 'gnome'); return { id: g.id, x: g.xf.px, y: g.xf.py, z: g.xf.pz }; });
  const gs = await proj(gnome.x, gnome.y, gnome.z);
  await touch('touchStart', [[gs.x, gs.y, 1]]);
  await page.waitForTimeout(60);
  await touch('touchEnd', []);
  if (!(await waitFor(async () => (await st()).p[0].hold === gnome.id, 8000))) fail('tapping the gnome did not walk over and pick it up');
  await page.waitForTimeout(200);
  const holdingBtns = await visibleBtns();
  console.log(`tap-to-fetch: picked up the gnome; buttons now: ${holdingBtns.join(', ')}`);
  if (!holdingBtns.includes('throw') || !holdingBtns.includes('drop') || holdingBtns.includes('jump') || holdingBtns.includes('grab')) fail('contextual buttons wrong while holding');

  // 3. Multi-touch: joystick with one thumb while charging THROW with the other, then release to throw.
  const now = await st();
  const tb = await page.locator('#touch [data-b="throw"]').boundingBox();
  await touch('touchStart', [[200, 300, 1]]);
  await touch('touchMove', [[200, 240, 1]]);
  await touch('touchStart', [[200, 240, 1], [tb.x + tb.width / 2, tb.y + tb.height / 2, 2]]);
  await page.waitForTimeout(600);
  const charging = await st();
  await page.screenshot({ path: path.join(OUT, 'm2-charging.png') });
  await touch('touchEnd', []);
  await page.waitForTimeout(300);
  const thrown = await st();
  console.log(`joystick + charge: moved ${(now.p[0].z - charging.p[0].z).toFixed(2)} m while charging to ${(charging.p[0].charge * 100).toFixed(0)}%; thrown: ${thrown.p[0].hold < 0}`);
  if (now.p[0].z - charging.p[0].z < 0.5 || charging.p[0].charge < 0.3) fail('multi-touch walk + charge did not work');
  if (thrown.p[0].hold >= 0) fail('releasing THROW did not throw');

  // 4. PICK UP button: stand next to the lamp, the button names it, a tap picks it up.
  const near = (id, side) => page.evaluate(([id, side]) => {
    const o = window.__overpacked, s = o.sim, it = s.items.find((i) => i.def.id === id);
    const x = it.xf.px + side * 0.75, z = it.xf.pz;
    s.placePlayer(0, x, z, Math.atan2(it.xf.px - x, 0));
    return it.id;
  }, [id, side]);
  const lampId = await near('lamp', 1);
  if (!(await waitFor(async () => (await visibleBtns()).includes('grab'), 2000))) fail('PICK UP button did not appear next to the lamp');
  const grabText = await page.locator('#touch [data-b="grab"]').innerText();
  await page.screenshot({ path: path.join(OUT, 'm3-pickup-button.png') });
  console.log(`pick-up button: "${grabText.replace(/\n/g, ' / ')}"`);
  if (!/PICK UP/.test(grabText) || !/Lamp/i.test(grabText)) fail('PICK UP button should name the lamp');
  await tap('#touch [data-b="grab"]');
  if (!(await waitFor(async () => (await st()).p[0].hold === lampId, 1500))) fail('PICK UP button did not pick up the lamp');
  await tap('#touch [data-b="drop"]');
  if (!(await waitFor(async () => (await st()).p[0].hold < 0, 1500))) fail('DROP did not drop');

  // Two-person items say so.
  await near('sofa', -1);
  await waitFor(async () => (await visibleBtns()).includes('grab'), 2000);
  const sofaText = await page.locator('#touch [data-b="grab"]').innerText();
  console.log(`next to the sofa: "${sofaText.replace(/\n/g, ' / ')}"`);
  if (!/LIFT/.test(sofaText) || !/needs 2/.test(sofaText)) fail('sofa button should say it needs two');

  // 5. Time's up: "TIME'S UP!", the van drives off with what's packed; a quick
  //    (given-up) delivery brings the invoice; Next job starts a new countdown in the yard.
  await page.evaluate(() => { const o = window.__overpacked; o.TUNING.round.loadedPause = 1; o.sim.round.ticksLeft = 90; });
  if (!(await waitFor(() => page.evaluate(() => /TIME.S UP|ALL PACKED/.test(document.querySelector('.bigmsg').textContent)), 4000))) fail('no time\'s-up message');
  await page.screenshot({ path: path.join(OUT, 'm4-times-up.png') });
  if (!(await waitFor(() => page.evaluate(() => window.__overpacked.sim.stage === 'track' && window.__overpacked.sim.round.phase === 'drive'), 9000))) fail('the van did not set off after packing');
  const roadBtns = await visibleBtns();
  console.log(`on the road: buttons ${roadBtns}`);
  if (!roadBtns.includes('gas') && !roadBtns.includes('brace')) fail('no driving / riding buttons on the road');
  await page.evaluate(() => { const o = window.__overpacked; o.TUNING.round.lateLimit = 1; o.sim.round.ticksLeft = 30; });
  if (!(await waitFor(() => page.evaluate(() => !!document.querySelector('.result:not(.hidden) .invoice')), 8000))) fail('no invoice at the end of the drive');
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(OUT, 'm4b-invoice.png') });
  const resultText = await page.locator('.result-card').innerText();
  console.log(`invoice: ${resultText.replace(/\n+/g, ' | ')}`);
  if (!/Invoice/i.test(resultText) || !/Next job/i.test(resultText)) fail('invoice card incomplete');
  await tap('.result-card button');
  if (!(await waitFor(async () => (await st()).round.phase === 'countdown' && (await page.evaluate(() => window.__overpacked.sim.stage)) === 'yard', 3000))) fail('Next job did not start a new round in the yard');
  if (!(await page.evaluate(() => document.querySelector('.result').classList.contains('hidden')))) fail('invoice stayed up after Next job');
  console.log('next job: OK');

  const ls = await st();
  console.log(`landscape: ${ls.stats.fps} fps (software GL), ${ls.stats.drawCalls} draw calls, pixel ratio ${ls.stats.pixelRatio}, physics ${ls.stats.stepMs} ms`);

  // Portrait: both players still framed by the camera.
  await page.setViewportSize({ width: phone.viewport.width, height: phone.viewport.height });
  await page.evaluate(() => window.__overpacked.restart());
  await page.waitForTimeout(3600);
  await page.screenshot({ path: path.join(OUT, 'm5-portrait.png') });
  const framed = await page.evaluate(() => {
    const o = window.__overpacked;
    return o.sim.players.map((p) => o.project(p.xf.px, p.xf.py, p.xf.pz));
  });
  const vw = phone.viewport.width, vh = phone.viewport.height;
  console.log(`portrait: players on screen at ${framed.map((f) => `(${f.x.toFixed(0)},${f.y.toFixed(0)})`).join(' ')} in ${vw}x${vh}`);
  if (!framed.every((f) => f.visible && f.x > 0 && f.x < vw && f.y > 0 && f.y < vh)) fail('portrait camera does not frame both players');

  // Restart button in the top bar works by touch.
  const tickBefore = await page.evaluate(() => window.__overpacked.sim.tick);
  await tap('.topbar button:first-child');
  await page.waitForTimeout(100);
  const tickAfter = await page.evaluate(() => window.__overpacked.sim.tick);
  if (!(tickAfter < tickBefore)) fail('restart button did not restart');
  console.log('restart button: OK');

  await browser.close();
  const real = errors.filter((e) => !/GPU stall|swiftshader|Automatic fallback/i.test(e));
  if (real.length) { console.error('Console errors/warnings:\n' + real.join('\n')); process.exit(1); }
  console.log('MOBILE E2E OK');
})().catch((e) => { console.error(e); process.exit(1); });
