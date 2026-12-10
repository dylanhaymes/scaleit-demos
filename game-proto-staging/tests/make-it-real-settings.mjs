// Make It Real — Settings toggles (§1.3 Vibration, §1.4 Reduce motion, §1.5 Daily reminder)
// Phase 4 proof: real-path + adversarial, observed in the source of truth
// (computed styles, navigator.vibrate calls, Notification constructions,
// localStorage + checkbox state after reload) — never from the label alone.
// Run: node tests/make-it-real-settings.mjs  (serves this folder itself)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let chromium;
for (const cand of [process.env.PLAYWRIGHT_MODULE, 'playwright', '/home/hatch/.cache/giil/node_modules/playwright/index.mjs']) {
  if (!cand) continue;
  try { ({ chromium } = await import(cand)); break; } catch {}
}
if (!chromium) throw new Error('Playwright not found');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8907;
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((req, res) => {
  const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html');
  if (!p.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
  fs.readFile(p, (e, data) => { if (e) { res.writeHead(404); return res.end('nf'); } res.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream' }); res.end(data); });
});
await new Promise((r) => server.listen(PORT, r));
const chromiumPath = process.env.CHROMIUM_PATH || ['/home/hatch/.cache/ms-playwright/chromium-1254/chrome-linux64/chrome'].find((p) => fs.existsSync(p));
const browser = await chromium.launch({ ...(chromiumPath ? { executablePath: chromiumPath } : {}), args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] });

const results = [];
async function test(name, fn) { try { await fn(); results.push(['PASS', name]); console.log('PASS', name); } catch (e) { results.push(['FAIL', name, e.message]); console.log('FAIL', name, '-', e.message); } }
function eq(a, b, m) { if (a !== b) throw new Error(`${m}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`); }
function ok(c, m) { if (!c) throw new Error(m); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function newPage({ reducedMotion = 'no-preference', init = '', viewport = { width: 390, height: 844 } } = {}) {
  const ctx = await browser.newContext({ viewport, reducedMotion });
  const page = await ctx.newPage();
  await page.addInitScript(() => { localStorage.setItem('gb_tut_done', '1'); });
  if (init) await page.addInitScript(init);
  await page.goto(`http://localhost:${PORT}/?test=1`);
  await page.waitForSelector('#btn-play');
  await page.click('#btn-title-settings');
  await page.waitForSelector('#settings.show');
  return { ctx, page };
}
async function shot(page, name) { await page.locator('#settings .panel').screenshot({ path: path.join(ROOT, 'tests', name) }); }

// ---- §1.4 Reduce motion ----
await test('motion: OS no-preference + toggle OFF -> motion on; toggle ON forces reduced (computed style) and persists', async () => {
  const { ctx, page } = await newPage({ reducedMotion: 'no-preference' });
  let s = await page.evaluate(() => ({ checked: document.querySelector('#set-motion').checked, cls: document.body.classList.contains('reduced-motion'), anim: getComputedStyle(document.querySelector('#settings .panel')).animationName, st: window.__gb.state() }));
  eq(s.checked, false, 'toggle off'); eq(s.cls, false, 'no root class'); ok(s.anim !== 'none', 'panel animation live, got ' + s.anim); eq(s.st.reducedMotion, false, 'state reducedMotion');
  await page.click('#set-motion');
  s = await page.evaluate(() => ({ checked: document.querySelector('#set-motion').checked, cls: document.body.classList.contains('reduced-motion'), anim: getComputedStyle(document.querySelector('#settings .panel')).animationName, forced: localStorage.getItem('gb_motion'), st: window.__gb.state() }));
  eq(s.checked, true, 'toggle on'); eq(s.cls, true, 'root class on'); eq(s.anim, 'none', 'panel animation stilled by root class'); eq(s.forced, '1', 'gb_motion=1'); eq(s.st.motionForced, true, 'state motionForced');
  await shot(page, 'make-it-real-settings-motion-forced-phone.png');
  await page.reload(); await page.waitForSelector('#btn-play'); await page.click('#btn-title-settings');
  s = await page.evaluate(() => ({ checked: document.querySelector('#set-motion').checked, cls: document.body.classList.contains('reduced-motion') }));
  eq(s.checked, true, 'toggle persists ON after reload'); eq(s.cls, true, 'root class persists after reload');
  await ctx.close();
});

await test('motion adversarial: OS reduce + toggle OFF -> checkbox OFF (truthful) but motion reduced via OS, copy says so', async () => {
  const { ctx, page } = await newPage({ reducedMotion: 'reduce' });
  let s = await page.evaluate(() => ({ checked: document.querySelector('#set-motion').checked, cls: document.body.classList.contains('reduced-motion'), anim: getComputedStyle(document.querySelector('#settings .panel')).animationName, note: document.querySelector('#set-motion-note').textContent, st: window.__gb.state() }));
  eq(s.checked, false, 'checkbox must NOT mirror OS (was the bug)'); eq(s.cls, true, 'motion reduced following OS'); eq(s.anim, 'none', 'animation stilled following OS'); eq(s.st.osReducedMotion, true, 'state osReducedMotion'); eq(s.st.motionForced, false, 'not forced'); ok(s.note.includes('Your device setting is on right now'), 'note discloses OS is on: ' + s.note);
  await shot(page, 'make-it-real-settings-motion-os-phone.png');
  // Flip ON then back OFF: OFF must return to follow-OS (still reduced), never claim motion restored.
  await page.click('#set-motion'); await page.click('#set-motion');
  s = await page.evaluate(() => ({ checked: document.querySelector('#set-motion').checked, cls: document.body.classList.contains('reduced-motion'), forced: localStorage.getItem('gb_motion') }));
  eq(s.checked, false, 'back off'); eq(s.forced, '0', 'gb_motion=0'); eq(s.cls, true, 'still reduced via OS after OFF — exactly what the copy promises');
  await ctx.close();
});

// ---- §1.3 Vibration ----
await test('vibration: Android-web path — enabling the toggle fires a real navigator.vibrate call', async () => {
  const { ctx, page } = await newPage({ init: `window.__vib = []; const orig = navigator.vibrate && navigator.vibrate.bind(navigator); Object.defineProperty(navigator, 'vibrate', { configurable: true, value: (p) => { window.__vib.push(p); return orig ? orig(p) : true; } });` });
  let s = await page.evaluate(() => ({ disabled: document.querySelector('#set-haptics').disabled, supported: window.__gb.state().hapticsSupported, note: document.querySelector('#set-haptics-note').textContent }));
  eq(s.disabled, false, 'toggle enabled where vibrate exists'); eq(s.supported, true, 'state hapticsSupported'); ok(!s.note.includes('Not available'), 'no unavailable note');
  await page.click('#set-haptics'); // off (default on -> off)
  await page.click('#set-haptics'); // on again -> Haptics.light() buzz
  const vib = await page.evaluate(() => window.__vib);
  ok(vib.length >= 1 && vib.includes(10), 'navigator.vibrate called with light buzz (10ms), got ' + JSON.stringify(vib));
  await shot(page, 'make-it-real-settings-vibration-supported-phone.png');
  await ctx.close();
});

await test('vibration: iOS-like (no vibrate API) — toggle disabled, effective off, reason shown', async () => {
  const { ctx, page } = await newPage({ init: `Object.defineProperty(navigator, 'vibrate', { configurable: true, value: undefined });` });
  const s = await page.evaluate(() => ({ disabled: document.querySelector('#set-haptics').disabled, checked: document.querySelector('#set-haptics').checked, note: document.querySelector('#set-haptics-note').textContent, row: document.querySelector('#set-haptics').closest('.toggle').className, st: window.__gb.state() }));
  eq(s.disabled, true, 'toggle disabled'); eq(s.checked, false, 'effective state off'); eq(s.st.hapticsSupported, false, 'state hapticsSupported false'); ok(s.note.includes('Not available on this device'), 'reason shown: ' + s.note); ok(s.row.includes('unavailable'), 'row marked unavailable');
  await shot(page, 'make-it-real-settings-vibration-unsupported-phone.png');
  const desk = await newPage({ init: `Object.defineProperty(navigator, 'vibrate', { configurable: true, value: undefined });`, viewport: { width: 1280, height: 900 } });
  await desk.page.screenshot({ path: path.join(ROOT, 'tests', 'make-it-real-settings-vibration-unsupported-desktop.png') });
  await desk.ctx.close(); await ctx.close();
});

// ---- §1.5 Daily reminder ----
await test('reminder: honest in-game copy; toggle persists; denied permission auto-unsets', async () => {
  const { ctx, page } = await newPage({ init: `window.Notification = class { static permission = 'denied'; static requestPermission = async () => 'denied'; };` });
  const label = await page.evaluate(() => document.querySelector('#set-reminder').closest('.toggle').textContent.replace(/\s+/g, ' '));
  ok(label.includes('In-game daily reminder'), 'label says in-game: ' + label);
  ok(label.includes("can't reach a closed app"), 'label discloses closed-app limit: ' + label);
  await page.click('#set-reminder');
  await sleep(200);
  const s = await page.evaluate(() => ({ checked: document.querySelector('#set-reminder').checked, stored: localStorage.getItem('gb_reminder') }));
  eq(s.checked, false, 'denied permission unsets toggle'); eq(s.stored, '0', 'gb_reminder=0 after denial');
  await ctx.close();
});

await test('reminder: fires only on open, in 9-21 window, once/day, not if already played', async () => {
  const init = `window.__notifs = []; window.Notification = class { static permission = 'granted'; static requestPermission = async () => 'granted'; constructor(t, o) { window.__notifs.push([t, o && o.body]); } }; localStorage.setItem('gb_reminder', '1');`;
  const { ctx, page } = await newPage({ init });
  const hour = new Date().getHours();
  const n = await page.evaluate(() => window.__notifs.length);
  if (hour >= 9 && hour < 21) { eq(n, 1, `reminder fired once on open at ${hour}:00 (in window, not played today)`); const again = await page.evaluate(() => window.__notifs.length); eq(again, 1, 'no second fire'); }
  else { eq(n, 0, `quiet hours (${hour}:00): reminder correctly does NOT fire`); }
  console.log('  reminder fire check at local hour', hour, '-> notifications:', n);
  await page.reload(); await page.waitForSelector('#btn-play');
  const n2 = await page.evaluate(() => window.__notifs.length);
  ok(n2 <= 1, 'at most once per day across reloads, got ' + n2);
  await ctx.close();
});

await test('reminder: at midday (mocked clock) it DOES fire once on open — the in-window branch', async () => {
  const init = `window.__notifs = []; window.Notification = class { static permission = 'granted'; static requestPermission = async () => 'granted'; constructor(t, o) { window.__notifs.push([t, o && o.body]); } }; localStorage.setItem('gb_reminder', '1');
    const RealDate = Date; const fixed = new RealDate(); fixed.setHours(12, 0, 0, 0);
    window.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [fixed.getTime()])); } static now() { return fixed.getTime(); } };`;
  const { ctx, page } = await newPage({ init });
  const n = await page.evaluate(() => window.__notifs);
  eq(n.length, 1, 'exactly one notification at midday on open, got ' + JSON.stringify(n));
  ok(n[0][1].includes('daily missions'), 'notification body is the daily-missions reminder: ' + n[0][1]);
  await ctx.close();
});

await browser.close(); server.close();
const fails = results.filter((r) => r[0] === 'FAIL');
console.log(`\n${results.length - fails.length}/${results.length} settings-toggle tests passed`);
process.exit(fails.length ? 1 : 0);
