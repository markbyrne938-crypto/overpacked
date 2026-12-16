// Mobile play-test: emulates a phone (touch, mobile UA, landscape then
// portrait), drives the on-screen controls with real multi-touch events via
// the Chrome DevTools Protocol, and fails on console errors.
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
  await page.waitForTimeout(800);
  const st = () => page.evaluate(() => {
    const o = window.__overpacked, s = o.sim;
    return { p: s.players.map((p) => ({ x: p.xf.px, y: p.xf.py, z: p.xf.pz, hold: p.hold ? p.hold.item : -1, charge: p.charge })), stats: o.stats };
  });

  // First touch reveals the controls.
  await touch('touchStart', [[420, 60, 1]]);
  await touch('touchEnd', []);
  await page.waitForTimeout(200);
  const visible = await page.evaluate(() => getComputedStyle(document.getElementById('touch')).display !== 'none');
  if (!visible) fail('touch controls did not appear after first touch');
  await page.screenshot({ path: path.join(OUT, 'm1-landscape.png') });

  const tap = async (sel, holdMs = 80) => {
    const b = await page.locator(sel).boundingBox();
    await touch('touchStart', [[b.x + b.width / 2, b.y + b.height / 2, 3]]);
    await page.waitForTimeout(holdMs);
    await touch('touchEnd', []);
  };
  const proj = (x, y, z) => page.evaluate(([x, y, z]) => window.__overpacked.project(x, y, z), [x, y, z]);
  const visibleBtns = () => page.evaluate(() => [...document.querySelectorAll('#touch .tbtn:not(.hidden)')].map((b) => b.dataset.b));
  const waitFor = async (fn, ms) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await page.waitForTimeout(100); } return false; };

  console.log(`buttons with empty hands: ${(await visibleBtns()).join(', ')}`);

  // 1. Hold a finger on the ground ahead of P1: they walk towards it, stop on release.
  const a = await st();
  const ahead = await proj(a.p[0].x, 0, a.p[0].z - 4);
  await touch('touchStart', [[ahead.x, ahead.y, 1]]);
  await page.waitForTimeout(700);
  const mid = await st();
  await touch('touchEnd', []);
  await page.waitForTimeout(400);
  const after = await st();
  await page.waitForTimeout(300);
  const settled = await st();
  console.log(`hold-to-walk: moved ${(a.p[0].z - mid.p[0].z).toFixed(2)} m; drift after release ${Math.abs(settled.p[0].z - after.p[0].z).toFixed(2)} m`);
  if (a.p[0].z - mid.p[0].z < 1) fail('holding a finger on the ground did not walk player 1');
  if (Math.abs(settled.p[0].z - after.p[0].z) > 0.1) fail('player kept walking after the finger lifted');
  if (Math.abs(a.p[1].x - mid.p[1].x) > 0.05) fail('touch moved player 2, should only drive player 1');

  // 2. Tap the gnome: P1 walks over and picks it up.
  const gnome = await page.evaluate(() => { const g = window.__overpacked.sim.items.find((i) => i.def.id === 'gnome'); return { id: g.id, x: g.xf.px, y: g.xf.py, z: g.xf.pz }; });
  const gs = await proj(gnome.x, gnome.y, gnome.z);
  await touch('touchStart', [[gs.x, gs.y, 1]]);
  await page.waitForTimeout(60);
  await touch('touchEnd', []);
  const got = await waitFor(async () => (await st()).p[0].hold === gnome.id, 8000);
  if (!got) fail('tapping the gnome did not walk over and pick it up');
  await page.waitForTimeout(200);
  const holdingBtns = await visibleBtns();
  console.log(`tap-to-grab: picked up the gnome; buttons now: ${holdingBtns.join(', ')}`);
  if (!holdingBtns.includes('throw') || !holdingBtns.includes('drop') || holdingBtns.includes('jump')) fail('contextual buttons wrong while holding');
  await page.screenshot({ path: path.join(OUT, 'm2-holding.png') });

  // 3. Multi-touch: walk with one finger while charging THROW with another, then release to throw.
  const now = await st();
  const toVan = await proj(now.p[0].x, 0, now.p[0].z - 4);
  const tb = await page.locator('#touch [data-b="throw"]').boundingBox();
  const tbc = [tb.x + tb.width / 2, tb.y + tb.height / 2];
  await touch('touchStart', [[toVan.x, toVan.y, 1]]);
  await touch('touchStart', [[toVan.x, toVan.y, 1], [tbc[0], tbc[1], 2]]);
  await page.waitForTimeout(600);
  const charging = await st();
  await page.screenshot({ path: path.join(OUT, 'm3-charging.png') });
  await touch('touchEnd', []);
  await page.waitForTimeout(300);
  const thrown = await st();
  console.log(`walk + charge: moved ${(now.p[0].z - charging.p[0].z).toFixed(2)} m while charging to ${(charging.p[0].charge * 100).toFixed(0)}%; released: ${thrown.p[0].hold < 0}`);
  if (now.p[0].z - charging.p[0].z < 0.5 || charging.p[0].charge < 0.3) fail('multi-touch walk + charge did not work');
  if (thrown.p[0].hold >= 0) fail('releasing THROW did not throw');

  // 4. Tap a spot: walk there and stop.
  const b4 = await st();
  const dest = { x: b4.p[0].x + 2.5, z: b4.p[0].z + 1.5 };
  const ds = await proj(dest.x, 0, dest.z);
  await touch('touchStart', [[ds.x, ds.y, 1]]);
  await page.waitForTimeout(60);
  await touch('touchEnd', []);
  await page.waitForTimeout(2200);
  const arrived = await st();
  const miss = Math.hypot(arrived.p[0].x - dest.x, arrived.p[0].z - dest.z);
  console.log(`tap-to-walk: ended ${miss.toFixed(2)} m from the tapped spot`);
  if (miss > 0.6) fail('tap-to-walk did not reach the tapped spot');

  const ls = await st();
  console.log(`landscape: ${ls.stats.fps} fps (software GL), ${ls.stats.drawCalls} draw calls, pixel ratio ${ls.stats.pixelRatio}, physics ${ls.stats.stepMs} ms`);

  // Portrait: both players still framed by the camera.
  await page.setViewportSize({ width: phone.viewport.width, height: phone.viewport.height });
  await page.evaluate(() => window.__overpacked.restart());
  await page.waitForTimeout(1200);
  await page.screenshot({ path: path.join(OUT, 'm3-portrait.png') });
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
