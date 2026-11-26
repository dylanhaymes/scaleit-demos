// Update 4 screenshots: phone (390x844) + desktop (1280x800).
// Title, Missions panel, Stats panel, Settings. Serves game-proto/ on
// localhost:8932. Run: node tests/update4-shots.mjs
// CHROMIUM_PATH env var picks the browser binary (1254 is dead on this VM;
// 1255 works).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '/home/hatch/.cache/giil/node_modules/playwright/index.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, '..', 'game-proto');
const OUT = path.resolve(SCRIPT_DIR, 'update4');
fs.mkdirSync(OUT, { recursive: true });
const PORT = 8932;
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((req, res) => {
  const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html');
  if (!p.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
  fs.readFile(p, (e, data) => {
    if (e) { res.writeHead(404); return res.end('nf'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream' });
    res.end(data);
  });
});
await new Promise((r) => server.listen(PORT, r));

const bin = process.env.CHROMIUM_PATH || '/home/hatch/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome';
const browser = await chromium.launch({ executablePath: bin, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function shot(page, name) {
  await page.screenshot({ path: path.join(OUT, name) });
  console.log('SHOT', name);
}

async function runViewport(label, width, height, dsf) {
  const errors = [];
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dsf });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));
  await page.addInitScript(() => { localStorage.setItem('gb_tut_done', '1'); });
  await page.goto(`http://localhost:${PORT}/?test=1`, { waitUntil: 'networkidle' });
  await page.waitForSelector('#btn-play');
  // Seed a believable mid-journey state: a 2-day streak ending today and
  // partial progress on today's missions, via the game's own recorders.
  await page.evaluate(() => {
    const key = (d) => d.toISOString().slice(0, 10);
    const day = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return key(d); };
    window.__gb.streakPlay(day(2));
    window.__gb.streakPlay(day(1));
    window.__gb.streakPlay(day(0));
    window.__gb.missionRecord({ lines: 9, placed: 15, games: 1, maxCombo: 2, powerups: 1, score: 350, boardClears: 0, mode: 'classic' });
    window.__gb.refreshTitle();
  });
  await sleep(500);
  const panel = await page.evaluate(() => {
    const el = document.querySelector('#title .panel');
    const r = el.getBoundingClientRect();
    return { top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height) };
  });
  console.log(`TITLE-PANEL ${label}: top=${panel.top} bottom=${panel.bottom} height=${panel.height} viewport=${height} fits=${panel.bottom <= height && panel.top >= 0}`);
  await shot(page, `${label}-title.png`);

  // Missions panel
  await page.click('#btn-missions');
  await sleep(500);
  await shot(page, `${label}-missions.png`);
  const mGeom = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('#missions .mission-row')].map((el) => { const r = el.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), w: Math.round(r.width) }; });
    return { rows, vw: innerWidth };
  });
  console.log(`MISSIONS ${label}: rows=${mGeom.rows.length} overflow=${mGeom.rows.some((r) => r.right > mGeom.vw || r.left < 0)}`);

  // Stats panel (from the missions panel's button, like a player)
  await page.click('#btn-stats');
  await sleep(500);
  await shot(page, `${label}-stats.png`);
  await page.click('#btn-stats-close');
  await sleep(300);

  // Settings (title's own Settings button)
  await page.click('#btn-title-settings');
  await sleep(500);
  await shot(page, `${label}-settings.png`);
  const sGeom = await page.evaluate(() => {
    const b = document.querySelector('#btn-set-close').getBoundingClientRect();
    const t = document.querySelector('#set-reminder') ? document.querySelector('#set-reminder').closest('label').getBoundingClientRect() : null;
    return { doneBottom: Math.round(b.bottom), reminderTop: t ? Math.round(t.top) : -1, vh: innerHeight };
  });
  console.log(`SETTINGS ${label}: reminderTop=${sGeom.reminderTop} doneBottom=${sGeom.doneBottom} viewport=${sGeom.vh} doneVisible=${sGeom.doneBottom <= sGeom.vh}`);
  await page.click('#btn-set-close');
  await sleep(200);
  console.log(`ERRORS ${label}: ${errors.length ? errors.join(' | ') : 'none'}`);
  await ctx.close();
}

await runViewport('phone', 390, 844, 2);
await runViewport('desktop', 1280, 800, 1);
await browser.close();
server.close();
console.log('DONE');
