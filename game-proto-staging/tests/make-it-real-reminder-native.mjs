// Make It Real §1.5 build-out — closed-app daily reminder (app build).
// Simulates the Capacitor runtime exactly as the Android build presents it
// (window.Capacitor + Plugins.LocalNotifications, per capacitor.plugins.json
// after `cap sync`) and observes the plugin calls — the source of truth for
// what the OS will be asked to schedule. The native registration itself is
// verified separately in the Capacitor tree (gradle include + plugins.json).
// Run: node tests/make-it-real-reminder-native.mjs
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
const PORT = 8927;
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

const CAP_MOCK = `
  window.__ln = { scheduled: [], cancelled: [], perm: 'prompt', pending: [] };
  const LN = {
    checkPermissions: async () => ({ display: window.__ln.perm }),
    requestPermissions: async () => { window.__ln.perm = window.__ln.grantOnRequest ? 'granted' : 'denied'; return { display: window.__ln.perm }; },
    schedule: async ({ notifications }) => { for (const n of notifications) { window.__ln.scheduled.push(JSON.parse(JSON.stringify(n))); window.__ln.pending = window.__ln.pending.filter((p) => p.id !== n.id); window.__ln.pending.push({ id: n.id }); } return {}; },
    cancel: async ({ notifications }) => { for (const n of notifications) { window.__ln.cancelled.push(n.id); window.__ln.pending = window.__ln.pending.filter((p) => p.id !== n.id); } return {}; },
    getPending: async () => ({ notifications: window.__ln.pending }),
  };
  window.Capacitor = { isNativePlatform: () => true, Plugins: { LocalNotifications: LN, Haptics: { impact: async () => {} } } };
  localStorage.setItem('gb_tut_done', '1');
`;

async function newNativePage(extraInit = '') {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await page.addInitScript(CAP_MOCK);
  if (extraInit) await page.addInitScript(extraInit);
  await page.goto(`http://localhost:${PORT}/?test=1`);
  await page.waitForSelector('#btn-play');
  return { ctx, page };
}

await test('native: supported, copy is the real closed-app claim', async () => {
  const { ctx, page } = await newNativePage();
  await page.click('#btn-title-settings');
  const s = await page.evaluate(() => ({ sup: window.__gb.reminders().supported, title: document.querySelector('#set-reminder-title').textContent, note: document.querySelector('#set-reminder-note').textContent }));
  eq(s.sup, true, 'Reminders.supported in native context');
  eq(s.title, 'Daily reminder', 'title drops the In-game qualifier in the app');
  ok(s.note.includes('even when Clearbloom is closed'), 'note claims closed-app reach: ' + s.note);
  await page.locator('#settings .panel').screenshot({ path: path.join(ROOT, 'tests', 'make-it-real-reminder-native-phone.png') });
  await ctx.close();
});

await test('native: toggle ON (permission granted on request) schedules ONE OS notification for next 10 AM unplayed', async () => {
  const { ctx, page } = await newNativePage(`window.__ln.grantOnRequest = true;`);
  await page.click('#btn-title-settings');
  await page.click('#set-reminder');
  await sleep(300);
  const s = await page.evaluate(() => ({ ln: window.__ln, stored: localStorage.getItem('gb_reminder'), checked: document.querySelector('#set-reminder').checked, pending: null }));
  eq(s.stored, '1', 'gb_reminder stored on'); eq(s.checked, true, 'toggle stays on');
  eq(s.ln.scheduled.length, 1, 'exactly one schedule call, got ' + s.ln.scheduled.length);
  const n = s.ln.scheduled[0];
  eq(n.id, 4201, 'reminder id');
  ok(n.title && n.body.includes('daily missions'), 'title/body set');
  eq(n.schedule.allowWhileIdle, true, 'allowWhileIdle (fires in doze)');
  const at = new Date(n.schedule.at);
  const exp = await page.evaluate(() => { const now = new Date(); const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 10, 0, 0, 0); if (now >= d) d.setDate(d.getDate() + 1); return d.getTime(); });
  ok(Math.abs(at.getTime() - exp) < 5000, `scheduled for next 10 AM unplayed: got ${at}, want ~${new Date(exp)}`);
  const pend = await page.evaluate(() => window.__gb.reminderPending());
  eq(pend.length, 1, 'one pending notification in the source of truth');
  await ctx.close();
});

await test('native: played today pushes the reminder to tomorrow 10 AM (re-arm on open)', async () => {
  const playedInit = `const p=(n)=>String(n).padStart(2,'0'); const t=new Date(); const key=t.getFullYear()+'-'+p(t.getMonth()+1)+'-'+p(t.getDate()); localStorage.setItem('gb_streak', JSON.stringify({current:1,best:1,last:key,freezes:0,freezeAt:0})); localStorage.setItem('gb_reminder','1'); window.__ln.perm='granted';`;
  const { ctx, page } = await newNativePage(playedInit);
  // load-time syncReminderSchedule re-arms (async plugin calls — poll, don't guess)
  for (let i = 0; i < 40 && (await page.evaluate(() => window.__ln.scheduled.length)) === 0; i++) await sleep(150);
  const s = await page.evaluate(() => window.__ln);
  eq(s.scheduled.length, 1, 're-armed once on open');
  const at = new Date(s.scheduled[0].schedule.at);
  const exp = await page.evaluate(() => { const now = new Date(); const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 10, 0, 0, 0); return d.getTime(); });
  ok(Math.abs(at.getTime() - exp) < 5000, `played today -> tomorrow 10 AM: got ${at}, want ~${new Date(exp)}`);
  await ctx.close();
});

await test('native: toggle OFF cancels the pending reminder; denied permission unsets the toggle and schedules nothing', async () => {
  const { ctx, page } = await newNativePage(`window.__ln.grantOnRequest = true;`);
  await page.click('#btn-title-settings');
  await page.click('#set-reminder'); await sleep(250);
  await page.click('#set-reminder'); await sleep(250); // off
  let s = await page.evaluate(() => ({ ln: window.__ln, stored: localStorage.getItem('gb_reminder') }));
  eq(s.stored, '0', 'stored off'); ok(s.ln.cancelled.includes(4201), 'cancel called for id 4201');
  const pend = await page.evaluate(() => window.__gb.reminderPending());
  eq(pend.length, 0, 'nothing pending after OFF');
  await ctx.close();

  const denied = await newNativePage(`window.__ln.grantOnRequest = false;`);
  await denied.page.click('#btn-title-settings');
  await denied.page.click('#set-reminder'); await sleep(250);
  s = await denied.page.evaluate(() => ({ ln: window.__ln, stored: localStorage.getItem('gb_reminder'), checked: document.querySelector('#set-reminder').checked }));
  eq(s.checked, false, 'denied -> toggle unsets'); eq(s.stored, '0', 'denied -> stored off'); eq(s.ln.scheduled.length, 0, 'denied -> nothing scheduled');
  await denied.ctx.close();
});

await browser.close(); server.close();
const fails = results.filter((r) => r[0] === 'FAIL');
console.log(`\n${results.length - fails.length}/${results.length} native reminder tests passed`);
process.exit(fails.length ? 1 : 0);
