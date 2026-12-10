// Screenshots for the Make It Real copy/labels pass (Dec 9, 2026):
// invite preview (phone + desktop), signed-in Facebook button face,
// the test-ad disclosure, and the surfaced rules text.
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
const PORT = 8917;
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
const chromiumPath = process.env.CHROMIUM_PATH || ['/home/hatch/.cache/ms-playwright/chromium-1254/chrome-linux64/chrome'].find((p) => fs.existsSync(p));
const browser = await chromium.launch({ ...(chromiumPath ? { executablePath: chromiumPath } : {}), args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required'] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function signedInPage(viewport) {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  await page.addInitScript(() => { localStorage.setItem('gb_tut_done', '1'); });
  await page.goto(`http://localhost:${PORT}/?test=1`);
  await page.waitForSelector('#btn-play');
  await page.evaluate(() => window.__gb.setAccountPreview('facebook'));
  return { ctx, page };
}

// Invite preview — phone + desktop
for (const [tag, vp] of [['phone', { width: 390, height: 844 }], ['desktop', { width: 1280, height: 800 }]]) {
  const { ctx, page } = await signedInPage(vp);
  await page.goto(`http://localhost:${PORT}/?test=1&friend=inviter-uid-9&code=XYZ789&name=Inviter%20Pal`);
  await page.waitForSelector('#btn-play');
  await page.waitForSelector('#invite.show', { timeout: 10000 });
  await sleep(300);
  await page.screenshot({ path: path.join(ROOT, 'tests', `make-it-real-invite-${tag}.png`) });
  console.log('shot invite', tag);
  await ctx.close();
}
// Facebook button face while signed in (phone)
{
  const { ctx, page } = await signedInPage({ width: 390, height: 844 });
  await page.click('#btn-account');
  await sleep(300);
  await page.screenshot({ path: path.join(ROOT, 'tests', 'make-it-real-facebook-signedin-phone.png') });
  console.log('shot facebook', await page.locator('#btn-sign-facebook').textContent());
  await ctx.close();
}
// Ad overlay disclosure (phone) — overlay shown directly (mock provider markup)
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await page.addInitScript(() => { localStorage.setItem('gb_tut_done', '1'); });
  await page.goto(`http://localhost:${PORT}/?test=1`);
  await page.waitForSelector('#btn-play');
  await page.evaluate(() => document.getElementById('ad').classList.add('show'));
  await sleep(300);
  await page.screenshot({ path: path.join(ROOT, 'tests', 'make-it-real-ad-overlay-phone.png') });
  console.log('shot ad', await page.locator('#ad .ad-note').textContent());
  await ctx.close();
}
// Rules overlay (phone)
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await page.addInitScript(() => { localStorage.setItem('gb_tut_done', '1'); });
  await page.goto(`http://localhost:${PORT}/?test=1`);
  await page.waitForSelector('#btn-play');
  await page.click('#btn-play');
  await page.click('#btn-menu');
  await page.click('#btn-menu-settings');
  await page.click('#btn-rules');
  await sleep(300);
  await page.screenshot({ path: path.join(ROOT, 'tests', 'make-it-real-rules-phone.png') });
  console.log('shot rules');
  await ctx.close();
}
await browser.close();
server.close();
console.log('DONE');
