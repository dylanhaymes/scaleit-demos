// Screenshots for the Make It Real hide-from-global build (Dec 9, 2026):
// Friends panel toggle in OFF and ON states, phone (390px) + desktop.
// Run: node tests/hide-global-shots.mjs — own port, never clashes with
// the suite. The fake Firestore is the redirect-success stub (empty
// boards), so the toggle's re-stamp succeeds trivially; these shots
// document the surface + scope copy, not the data path (the suite's
// seeded-store tests cover that).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let chromium;
for (const cand of [process.env.PLAYWRIGHT_MODULE, 'playwright', '/home/hatch/.cache/giil/node_modules/playwright/index.mjs']) {
  if (!cand) continue;
  try { ({ chromium } = await import(cand)); break; } catch { /* try next */ }
}
if (!chromium) throw new Error('Playwright not found');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8908;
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, timeout = 8000, label = 'condition') {
  const t0 = Date.now();
  for (;;) {
    if (await fn()) return;
    if (Date.now() - t0 > timeout) throw new Error('timeout waiting for ' + label);
    await sleep(120);
  }
}

function installFake() {
  const fakeUser = { uid: 'google-uid-1', displayName: 'Dylan', email: 'dylan@example.com', isAnonymous: false, providerData: [{ providerId: 'google.com' }] };
  const fakeQuery = { where() { return fakeQuery; }, orderBy() { return fakeQuery; }, limit() { return fakeQuery; }, get: async () => ({ empty: true, docs: [], forEach() {} }) };
  const fakeDb = {
    collection() {
      return {
        doc() { return { get: async () => ({ exists: false, data: () => ({}) }), set: async () => ({}), update: async () => ({}), delete: async () => ({}) }; },
        where() { return fakeQuery; },
        add: async () => ({ id: 'x' }),
      };
    },
    batch() { return { delete() {}, set() {}, update() {}, commit: async () => ({}) }; },
  };
  const fakeAuth = {
    currentUser: null,
    onAuthStateChanged(cb) { window.__fakeAuthCb = cb; return () => {}; },
    getRedirectResult: async () => { fakeAuth.currentUser = fakeUser; if (window.__fakeAuthCb) setTimeout(() => window.__fakeAuthCb(fakeUser), 0); return { user: fakeUser, credential: null }; },
    signInWithRedirect: async () => {}, signInWithPopup: async () => {}, linkWithRedirect: async () => {}, linkWithPopup: async () => {},
    signInAnonymously: async () => {}, signOut: async () => { fakeAuth.currentUser = null; }, signInWithCredential: async () => ({ user: fakeUser }),
  };
  function authFn() { return fakeAuth; }
  authFn.GoogleAuthProvider = class {};
  authFn.FacebookAuthProvider = class {};
  window.firebase = { apps: [{}], initializeApp() {}, auth: authFn, firestore: () => fakeDb };
  window.__fakeAuth = fakeAuth;
}

const chromiumPath = process.env.CHROMIUM_PATH
  || ['/home/hatch/.cache/ms-playwright/chromium-1254/chrome-linux64/chrome'].find((p) => fs.existsSync(p));
const browser = await chromium.launch({
  ...(chromiumPath ? { executablePath: chromiumPath } : {}),
  args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required'],
});
const errors = [];
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

async function shot(viewport, ua, name, hideOn) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, ...(ua ? { userAgent: ua } : {}) });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  await page.addInitScript(() => { localStorage.setItem('gb_tut_done', '1'); localStorage.setItem('gb_auth_redirect', '1'); });
  await page.addInitScript(installFake);
  await page.goto(`http://localhost:${PORT}/?test=1`);
  await page.waitForSelector('#btn-play');
  await waitFor(async () => (await page.evaluate(() => window.__gb.accounts())).signedIn === true, 8000, 'signed in');
  await page.click('#btn-account');
  await page.waitForSelector('#set-hide-global');
  if (hideOn) {
    await page.evaluate(() => document.querySelector('#set-hide-global').click());
    await waitFor(async () => (await page.evaluate(() => window.__gb.accounts())).hideFromGlobal === true, 5000, 'hide on');
    await sleep(400);
  }
  await page.evaluate(() => document.querySelector('#set-hide-global').scrollIntoView({ block: 'center' }));
  await sleep(300);
  await page.screenshot({ path: path.join(ROOT, 'tests', name) });
  console.log('saved', name, 'hideOn=', hideOn, 'checked=', await page.locator('#set-hide-global').isChecked());
  await ctx.close();
}

await shot({ width: 390, height: 844 }, IPHONE_UA, 'hide-global-phone-off.png', false);
await shot({ width: 390, height: 844 }, IPHONE_UA, 'hide-global-phone-on.png', true);
await shot({ width: 1280, height: 800 }, null, 'hide-global-desktop-off.png', false);
await shot({ width: 1280, height: 800 }, null, 'hide-global-desktop-on.png', true);

console.log('console errors:', errors.length ? errors.join(' | ') : '0');
await browser.close();
server.close();
