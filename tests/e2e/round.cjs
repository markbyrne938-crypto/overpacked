// Full round with Bruno on an emulated phone (landscape):
//  1. Solo: pack the van (Bruno helps; the clock is shortened for the test),
//  2. time's up -> the packed van appears on the road with the same load, you in the driver's seat,
//  3. drive it home (a test autopilot holds the stick) -> DELIVERED! -> the damage invoice,
//     whose lines and sums match what happened,
//  4. "Next job": back to the yard, seats swapped,
//  5. pack again -> Bruno drives, you ride: BRACE is on screen, the van moves.
// Usage: start `npm run dev`, then `npm run e2e:round`.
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
  const st = () => page.evaluate(() => {
    const o = window.__overpacked, s = o.sim;
    return {
      mode: o.mode, stage: s?.stage, phase: s?.round.phase, driver: s?.driver, inVan: s?.itemsInVan(),
      items: s?.items.length, speed: s?.drive?.speed ?? 0, progress: s?.round.progress ?? 0,
      buttons: [...document.querySelectorAll('#touch .tbtn')].filter((e) => !e.classList.contains('hidden') && e.offsetParent).map((e) => e.dataset.b),
      invoice: !!document.querySelector('.result:not(.hidden) .invoice'),
    };
  });

  // 1. Solo from the menu, with a short packing clock.
  await page.goto(BASE + '?seed=5');
  await page.waitForSelector('.lobby button');
  await page.evaluate(() => {
    const T = window.__overpacked.TUNING.round;
    T.countdown = 1; T.packTime = 14; T.loadedPause = 1;
  });
  await page.evaluate(() => window.__overpacked.startSolo());
  await page.waitForFunction(() => window.__overpacked.sim?.round.phase === 'pack');
  let s = await st();
  console.log(`packing: ${s.items} items, buttons=${s.buttons}`);
  if (s.stage !== 'yard') fail('should start in the yard');
  await page.waitForFunction(() => window.__overpacked.sim?.round.phase === 'over', null, { timeout: 30000 });
  const packed = await page.evaluate(() => window.__overpacked.sim.itemsInVan());
  console.log(`time's up: ${packed} in the van`);
  await page.screenshot({ path: path.join(OUT, 'round-1-packed.png') });

  // 2. On the road with the same load.
  await page.waitForFunction(() => window.__overpacked.sim?.stage === 'track', null, { timeout: 8000 });
  s = await st();
  console.log(`on the road: driver=${s.driver} inVan=${s.inVan} phase=${s.phase} buttons=${s.buttons}`);
  if (s.driver !== 0) fail('you should drive the first job');
  if (s.inVan !== packed) fail(`load changed on the way to the road: ${packed} -> ${s.inVan}`);
  for (const b of ['gas', 'brake', 'horn']) if (!s.buttons.includes(b)) fail(`${b} button missing`);
  const counter = await page.locator('#hud .counter').innerText();
  if (!/🏠/.test(counter)) fail(`road clock missing: ${counter}`);

  // 3. Autopilot drives you home (careful), then the invoice.
  await page.waitForFunction(() => window.__overpacked.sim?.round.phase === 'drive');
  await page.evaluate(() => {
    const o = window.__overpacked;
    o.driverAI.care = 0.8;
    const still = { moveX: 0, moveZ: 0, jump: false, grab: false, throw: false, rotate: false, tilt: false, brace: true };
    o.setInputOverride(() => [o.driverAI.input(), still]);
  });
  await sleep(6000);
  s = await st();
  console.log(`6 s in: ${s.speed.toFixed(1)} m/s, ${(s.progress * 100).toFixed(0)}% of the way`);
  if (s.progress < 0.05) fail('the van is not getting anywhere');
  await page.screenshot({ path: path.join(OUT, 'round-2-driving.png') });
  await page.waitForFunction(() => window.__overpacked.sim?.round.phase === 'arrived', null, { timeout: 90000 });
  console.log('DELIVERED!');
  await page.waitForSelector('.result:not(.hidden) .invoice', { timeout: 10000 });
  await page.evaluate(() => window.__overpacked.setInputOverride(null));
  const inv = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.invoice tr')].map((r) => [...r.children].map((c) => c.textContent.trim()));
    const sums = [...document.querySelectorAll('.invoice .sum')].map((d) => d.textContent.trim());
    return { rows, sums, stars: document.querySelector('.invoice .stars').textContent, next: document.querySelector('.invoice .next').textContent };
  });
  console.log('invoice:');
  for (const r of inv.rows) console.log(`  ${r.join(' | ')}`);
  console.log(`  ${inv.sums.join(' / ')}  ${inv.stars}`);
  console.log(`  ${inv.next}`);
  if (inv.rows.length < s.items) fail('invoice is missing items');
  const money = (t) => { const m = t.match(/(−?)£([\d,]+)/); return m ? (m[1] ? -1 : 1) * Number(m[2].replace(/,/g, '')) : 0; };
  const fee = money(inv.sums[0]), total = money(inv.sums[1]);
  const charges = inv.rows.reduce((a, r) => a + money(r[2] || ''), 0);
  if (fee + charges !== total) fail(`invoice doesn't add up: ${fee} + ${charges} != ${total}`);
  if (!/Bruno drives/.test(inv.next)) fail('next job should swap seats');
  await page.screenshot({ path: path.join(OUT, 'round-3-invoice.png') });

  // 4. Next job: back in the yard.
  await page.tap('.result .invoice button');
  await page.waitForFunction(() => window.__overpacked.sim?.stage === 'yard' && window.__overpacked.sim.round.phase !== 'over');
  s = await st();
  console.log(`next job: stage=${s.stage} phase=${s.phase} invoice=${s.invoice} buttons=${s.buttons}`);
  if (s.invoice) fail('invoice should be gone');
  if (s.buttons.includes('gas')) fail('driving buttons should be hidden in the yard');

  // 5. Pack again (quickly), then Bruno drives and you ride.
  await page.evaluate(() => { window.__overpacked.TUNING.round.packTime = 4; });
  await page.waitForFunction(() => window.__overpacked.sim?.stage === 'track' && window.__overpacked.sim.round.phase === 'drive', null, { timeout: 30000 });
  await sleep(5000);
  s = await st();
  console.log(`job 2 on the road: driver=${s.driver} ${s.speed.toFixed(1)} m/s buttons=${s.buttons}`);
  if (s.driver !== 1) fail('Bruno should drive the second job');
  if (!s.buttons.includes('brace')) fail('BRACE button missing for the rider');
  if (s.speed < 2) fail('Bruno is not driving');
  await page.screenshot({ path: path.join(OUT, 'round-4-riding.png') });

  if (errors.length) fail(`console errors:\n${errors.join('\n')}`);
  console.log('PASS');
  await browser.close();
})().catch((e) => { console.error('FAIL:', e.message); process.exit(1); });
