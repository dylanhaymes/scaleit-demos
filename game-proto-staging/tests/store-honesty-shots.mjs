// Store-honesty screenshots: fresh guest, Store + Skins, phone + desktop.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
let chromium;
for (const cand of [process.env.PLAYWRIGHT_MODULE, '/home/hatch/.cache/giil/node_modules/playwright/index.mjs', 'playwright']) {
  if (!cand) continue;
  try { ({ chromium } = await import(cand)); break; } catch {}
}
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8917;
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  const f = path.join(ROOT, p);
  fs.readFile(f, (e, d) => { if (e) { res.writeHead(404); res.end(); } else { res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(d); } });
});
await new Promise((r) => server.listen(PORT, r));
const chromiumPath = process.env.CHROMIUM_PATH || ['/home/hatch/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome', '/home/hatch/.cache/ms-playwright/chromium-1254/chrome-linux64/chrome'].find((p) => fs.existsSync(p));
const browser = await chromium.launch({ ...(chromiumPath ? { executablePath: chromiumPath } : {}), args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] });
const OUT = path.join(ROOT, 'tests');
async function shots(name, viewport) {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${PORT}/`);
  await page.waitForSelector('#btn-store');
  await page.click('#btn-store');
  await page.waitForSelector('#store.show');
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(OUT, `store-honesty-store-${name}.png`) });
  // Adversarial: try clicking a Coming soon button (disabled — must do nothing)
  const toastBefore = await page.locator('#toast').textContent().catch(() => '');
  await page.locator('.store-product button').first().click({ force: true }).catch(() => {});
  await page.waitForTimeout(300);
  const toastAfter = await page.locator('#toast').textContent().catch(() => '');
  console.log(name, 'store toast after forced click:', JSON.stringify(toastAfter), '(before:', JSON.stringify(toastBefore) + ')');
  await page.click('#btn-store-close');
  await page.click('#btn-skins');
  await page.waitForSelector('#skins.show');
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(OUT, `store-honesty-skins-${name}.png`) });
  await ctx.close();
}
await shots('phone', { width: 390, height: 844 });
await shots('desktop', { width: 1280, height: 900 });
await browser.close();
server.close();
console.log('shots done');
