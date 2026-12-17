// Driving prototype test on an emulated phone (landscape), using real touches:
//  1. menu -> "Drive": the touch layout switches to steering stick + GAS / BRAKE / HORN,
//  2. hold GAS: the van speeds up; drag the stick right: it turns right; hold BRAKE: it stops, then reverses,
//  3. HORN honks (a horn event reaches the game),
//  4. swap seats: Bruno drives, you ride; BRACE is on screen and works,
//     and Bruno gets a good way round the track,
//  5. knock the rider off the van: the rider camera follows you, then you're put back in.
// Usage: start `npm run dev`, then `npm run e2e:drive`.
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
  const ctx = await browser.newContext({ ...devices['Pixel 7 landscape'] });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  const cdp = await ctx.newCDPSession(page);
  const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y, id]) => ({ x, y, id })) });
  const centre = async (sel) => { const b = await page.locator(sel).boundingBox(); if (!b) fail(`${sel} not on screen`); return [b.x + b.width / 2, b.y + b.height / 2]; };
  const st = () => page.evaluate(() => {
    const o = window.__overpacked, s = o.sim, t = s.vanXf;
    const fx = -2 * (t.qx * t.qz + t.qw * t.qy), fz = -(1 - 2 * (t.qx * t.qx + t.qy * t.qy)); // van forward (-Z) in world
    return {
      mode: o.mode, speed: s.drive.speed, yaw: Math.atan2(fx, fz), inVan: s.itemsInVan(),
      driver: s.driver, laps: o.driverAI ? o.driverAI.laps : 0, brace: !!s.players[0].prevInput.brace,
      buttons: [...document.querySelectorAll('#touch .tbtn')].filter((e) => !e.classList.contains('hidden') && e.offsetParent).map((e) => e.dataset.b),
    };
  });
  const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

  // 1. From the menu.
  await page.goto(BASE + '?seed=2');
  await page.waitForSelector('.lobby .drive-as');
  await page.tap('.lobby .drive-as[data-role="driver"]');
  await page.waitForFunction(() => window.__overpacked.mode === 'drive' && window.__overpacked.sim.drive);
  await sleep(1200);
  let s = await st();
  console.log(`drive started: driver=${s.driver} buttons=${s.buttons}`);
  if (s.driver !== 0) fail('local player should be driving');
  for (const b of ['gas', 'brake', 'horn']) if (!s.buttons.includes(b)) fail(`${b} button missing`);
  if (s.buttons.includes('grab') || s.buttons.includes('jump')) fail('packing buttons should be hidden while driving');

  // 2. GAS (finger 1), then steer with the stick (finger 2) while still on the gas.
  const gas = await centre('#touch .tbtn.gas');
  await touch('touchStart', [[...gas, 1]]);
  await sleep(2500);
  s = await st();
  console.log(`after 2.5 s of GAS: ${s.speed.toFixed(1)} m/s`);
  if (s.speed < 6) fail('GAS did not speed the van up');
  const yaw0 = s.yaw;
  const vp = page.viewportSize();
  const sx = vp.width * 0.18, sy = vp.height * 0.6;
  await touch('touchMove', [[...gas, 1], [sx, sy, 2]]);
  for (let i = 1; i <= 6; i++) { await touch('touchMove', [[...gas, 1], [sx + i * 12, sy, 2]]); await sleep(16); }
  await sleep(900);
  s = await st();
  const turned = wrap(s.yaw - yaw0);
  console.log(`stick right for 0.9 s: yaw change ${turned.toFixed(2)} rad`);
  // Yaw here is atan2 of the forward vector; turning right (clockwise seen from above) makes it go down.
  if (turned > -0.15) fail('stick right did not turn the van right');
  await touch('touchEnd', []);
  await page.screenshot({ path: path.join(OUT, 'd1-driving.png') });
  const brake = await centre('#touch .tbtn.brake');
  await touch('touchStart', [[...brake, 3]]);
  let stopped = false;
  for (let i = 0; i < 40; i++) { await sleep(100); if (Math.abs((await st()).speed) < 1) { stopped = true; break; } }
  if (!stopped) fail('BRAKE did not stop the van');
  await sleep(1800);
  s = await st();
  console.log(`held BRAKE: stopped, then ${s.speed.toFixed(1)} m/s (reversing)`);
  if (s.speed > -1) fail('holding BRAKE at a stop should reverse');
  await touch('touchEnd', []);

  // 3. Horn.
  await page.evaluate(() => { window.__honks = 0; const s = window.__overpacked.sim; const orig = s.drainEvents.bind(s); s.drainEvents = () => { const e = orig(); window.__honks += e.filter((x) => x.type === 'horn').length; return e; }; });
  const horn = await centre('#touch .tbtn.horn');
  await touch('touchStart', [[...horn, 4]]); await sleep(150); await touch('touchEnd', []);
  await sleep(300);
  const honks = await page.evaluate(() => window.__honks);
  console.log(`horn presses heard: ${honks}`);
  if (honks !== 1) fail('HORN should honk once');

  // 4. Swap seats: Bruno drives.
  await page.tap('.topbar .swapbtn');
  await page.waitForFunction(() => window.__overpacked.sim.driver === 1);
  await sleep(500);
  s = await st();
  console.log(`swapped: driver=${s.driver} buttons=${s.buttons}`);
  if (!s.buttons.includes('brace')) fail('BRACE button missing for the rider');
  if (s.buttons.includes('gas')) fail('pedals should be hidden for the rider');
  const brace = await centre('#touch .tbtn.brace');
  await touch('touchStart', [[...brace, 5]]);
  await sleep(300);
  if (!(await st()).brace) fail('BRACE did not reach the game');
  await sleep(12000);
  s = await st();
  await page.screenshot({ path: path.join(OUT, 'd2-riding.png') });
  await touch('touchEnd', []);
  console.log(`Bruno drove ${(s.laps * 100).toFixed(0)}% of a lap in ~12 s, ${s.inVan} items still in the van`);
  if (s.laps < 0.25) fail('Bruno did not get far round the track');

  // 5. Fall out: put the rider on the road behind the van; the camera should turn to face the van.
  await page.evaluate(() => {
    const s = window.__overpacked.sim, t = s.vanXf, r = s.players[0].body;
    r.setTranslation({ x: t.px + 6, y: t.py + 2, z: t.pz + 6 }, true);
    r.setLinvel({ x: 0, y: 0, z: 0 }, true);
  });
  await sleep(1500);
  await page.screenshot({ path: path.join(OUT, 'd3-fell-out.png') });
  const back = await page.evaluate(async () => {
    const o = window.__overpacked;
    for (let i = 0; i < 80; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const s = o.sim, p = s.players[0].xf, t = s.vanXf;
      if (Math.hypot(p.px - t.px, p.pz - t.pz) < 3) return true;
    }
    return false;
  });
  console.log(`rider back in the van after falling out: ${back}`);
  if (!back) fail('rider was never rescued');

  if (errors.length) fail('page errors:\n' + errors.join('\n'));
  console.log('drive e2e: OK');
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
