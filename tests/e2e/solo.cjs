// Solo play-test on an emulated phone (portrait): start "Play solo" from the
// menu, check Bruno (the computer helper) works on his own and talks, then
// lift the sofa together: Bruno should take the other end and follow the joystick.
// Usage: start `npm run dev`, then `npm run e2e:solo`.
const { chromium, devices } = require('playwright');
const fs = require('fs');
const path = require('path');

const BASE = process.env.OP_URL || 'http://127.0.0.1:5173/';
const OUT = path.join(__dirname, '../../test-output');
fs.mkdirSync(OUT, { recursive: true });
const fail = (msg) => { throw new Error(msg); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const ctx = await browser.newContext({ ...devices['Pixel 7'] });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  const cdp = await ctx.newCDPSession(page);
  const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y, id]) => ({ x, y, id })) });
  const st = () => page.evaluate(() => {
    const o = window.__overpacked, s = o.sim;
    return {
      mode: o.mode, phase: s.round.phase, inVan: s.itemsInVan(),
      p: s.players.map((p) => ({ x: p.xf.px, z: p.xf.pz, hold: p.hold ? p.hold.item : -1 })),
      sofa: (() => { const i = s.items.find((i) => i.def.id === 'sofa'); return { id: i.id, x: i.xf.px, z: i.xf.pz, holders: i.holders.length }; })(),
    };
  });
  const waitFor = async (fn, ms) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(150); } return false; };

  await page.goto(BASE + '?seed=1');
  await page.waitForSelector('.lobby .solo');
  await page.screenshot({ path: path.join(OUT, 's0-menu.png') });
  await page.tap('.lobby .solo');
  await page.waitForFunction(() => window.__overpacked.mode === 'solo');
  const s0 = await st();
  console.log(`solo started: phase ${s0.phase}`);
  if (s0.phase !== 'countdown') fail('solo round should start with a countdown');
  await page.waitForFunction(() => window.__overpacked.sim.round.phase === 'pack', null, { timeout: 8000 });

  // Bruno gets to work on his own and says so.
  const b0 = (await st()).p[1];
  let bubble = '';
  await waitFor(async () => {
    bubble = await page.evaluate(() => { const b = document.querySelector('.bubble'); return getComputedStyle(b).opacity === '1' ? b.textContent : ''; });
    return !!bubble;
  }, 4000);
  await sleep(1500);
  await page.screenshot({ path: path.join(OUT, 's1-bruno-working.png') });
  const b1 = (await st()).p[1];
  console.log(`Bruno says "${bubble}" and has moved ${Math.hypot(b1.x - b0.x, b1.z - b0.z).toFixed(1)} m`);
  if (!bubble) fail('no speech bubble from Bruno');
  if (Math.hypot(b1.x - b0.x, b1.z - b0.z) < 1) fail('Bruno is not moving');
  if (!(await waitFor(async () => (await st()).inVan >= 1, 30000))) fail('Bruno packed nothing in 30 s');
  console.log(`Bruno packed something: ${(await st()).inVan} in the van`);

  // Lift the sofa together: stand at one end, press LIFT, Bruno takes the other end.
  await page.evaluate(() => {
    const s = window.__overpacked.sim, it = s.items.find((i) => i.def.id === 'sofa');
    it.body.setRotation({ x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 }, true);
    it.body.setTranslation({ x: 0, y: 0.5, z: 4.5 }, true);
    s.placePlayer(0, 0, 4.5 - 1.3, 0);
  });
  await sleep(400);
  const lift = await page.locator('#touch [data-b="grab"]').boundingBox();
  if (!lift) fail('no LIFT button next to the sofa');
  await touch('touchStart', [[lift.x + lift.width / 2, lift.y + lift.height / 2, 3]]);
  await sleep(80);
  await touch('touchEnd', []);
  const together = await waitFor(async () => (await st()).sofa.holders === 2, 12000);
  await page.screenshot({ path: path.join(OUT, 's2-lift-together.png') });
  if (!together) fail('Bruno did not take the other end of the sofa');
  const a = await st();
  console.log(`Bruno took the other end of the sofa (sofa at z=${a.sofa.z.toFixed(2)})`);
  // Push the joystick up: we both walk the sofa towards the van.
  await touch('touchStart', [[200, 600, 1]]);
  for (let i = 1; i <= 4; i++) { await touch('touchMove', [[200, 600 - 15 * i, 1]]); await sleep(16); }
  await sleep(1500);
  const b = await st();
  await page.screenshot({ path: path.join(OUT, 's3-carrying.png') });
  await touch('touchEnd', []);
  console.log(`carried together: sofa moved ${(a.sofa.z - b.sofa.z).toFixed(2)} m towards the van, still held by ${b.sofa.holders}`);
  if (a.sofa.z - b.sofa.z < 1.5 || b.sofa.holders !== 2) fail('carrying the sofa together did not work');

  await browser.close();
  if (errors.length) { console.error(errors.join('\n')); process.exit(1); }
  console.log('SOLO E2E OK');
})().catch((e) => { console.error(e); process.exit(1); });
