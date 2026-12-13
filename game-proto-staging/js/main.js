import { N, dealTray, fits, fitsAnywhere, helperEligible, levelFor, TIMER, POWERUPS, timeForClear, LEVEL_EVERY, rollVariant, RULES_TEXT } from './difficulty.js';
import { xpForGame, playerLevelFor, playerProgress, nextReward, rewardsForLevel } from './progress.js';
import { Ads } from './ads.js';
import { Analytics } from './analytics.js';
import { Sfx, Music } from './audio.js';
import { Haptics } from './haptics.js';
import { Reminders } from './reminders.js';
import { COMBO_GRACE, BOARD_CLEAR_BONUS, clearPoints, placementPoints, powerUpPoints } from './scoring.js';
import { dailyRng, localDateKey, hashSeed, makeRng } from './rng.js';
import { SHAPES, makePiece, setActivePalette } from './pieces.js';
import { APP_NAME } from './brand.js';
import { Sprites } from './sprites.js';
import { masteryFor, recordSkinLines, PACKS, packBySlug, isPackUnlocked, lockText, loadCosmetics, selectedPack, setSelectedPack, toggleFavorite, recolorHex, unlockContext } from './cosmetics.js';
import { Accounts, authErrorMessage, safeSharedPhotoURL, safeSessionPhotoURL } from './accounts.js';
import { Leaderboards, mockBoard, sampleRank, boardKey, weekKeyFor, escapeHtml, facebookShareDialogURL } from './leaderboards.js';
import { Challenges, challengeRng, challengeStatus, timeLeftText, headToHead } from './challenges.js';
import { FriendRequests, requestTimeLeftText } from './friendRequests.js';
import { Store } from './store.js';
import { missionsToday, missionsTodaySummary, recordMissionGame, totalMissionStars, streakView, recordStreakPlay } from './missions.js';

const $ = (id) => document.getElementById(id);
const cv = $('cv'), g = cv.getContext('2d');
const cvb = $('cv-board'), gb = cvb.getContext('2d'); // static layer: background + board well, drawn only on resize

// Scoring table lives in js/scoring.js (the only source of points).

// ---------- Persistent stats ----------
const store = {
  get best() { return +localStorage.getItem('gb_best') || 0; },
  set best(v) { localStorage.setItem('gb_best', String(v)); },
  get history() { try { return JSON.parse(localStorage.getItem('gb_history') || '[]'); } catch { return []; } },
  pushHistory(s) { const h = this.history; h.push(s); localStorage.setItem('gb_history', JSON.stringify(h.slice(-20))); },
  get dailyBests() { try { return JSON.parse(localStorage.getItem('gb_daily_best') || '{}'); } catch { return {}; } },
  dailyBest(k) { return this.dailyBests[k] || 0; },
  setDailyBest(k, v) { const m = this.dailyBests; m[k] = v; const keys = Object.keys(m).sort().slice(-60); localStorage.setItem('gb_daily_best', JSON.stringify(Object.fromEntries(keys.map((x) => [x, m[x]])))); },
  // Daily one-and-done (Dylan, Nov 12): the dateKey of the last daily the
  // player FINISHED. '' when no daily has ever been finished. A finished
  // daily can never be offered as "Continue daily" again that day.
  get dailyDone() { return localStorage.getItem('gb_daily_done') || ''; },
  markDailyDone(k) { localStorage.setItem('gb_daily_done', k); },
  // Lifetime player XP (cosmetics only — never affects difficulty).
  get xp() { return +localStorage.getItem('gb_xp') || 0; },
  set xp(v) { localStorage.setItem('gb_xp', String(v)); },
  get games() { return +localStorage.getItem('gb_games') || 0; },
  set games(v) { localStorage.setItem('gb_games', String(v)); },
  // Lifetime totals for the Stats screen (Update 4). Games/XP/best above
  // already existed; lines, pieces, best combo and board clears were only
  // ever per-game (the analytics log rotates at 500 events, so it cannot
  // be a lifetime source) — these counters are the lifetime record.
  get totalLines() { return +localStorage.getItem('gb_total_lines') || 0; },
  set totalLines(v) { localStorage.setItem('gb_total_lines', String(v)); },
  get totalPlaced() { return +localStorage.getItem('gb_total_placed') || 0; },
  set totalPlaced(v) { localStorage.setItem('gb_total_placed', String(v)); },
  get bestCombo() { return +localStorage.getItem('gb_best_combo') || 0; },
  set bestCombo(v) { localStorage.setItem('gb_best_combo', String(v)); },
  get boardClears() { return +localStorage.getItem('gb_board_clears') || 0; },
  set boardClears(v) { localStorage.setItem('gb_board_clears', String(v)); },
};
// Reduced motion (Make It Real §1.4, Dec 9, 2026): the Settings toggle is a
// FORCE switch, not a mirror of the OS. gb_motion='1' (toggle ON) forces
// reduced motion in-app regardless of the OS. Toggle OFF follows the OS:
// reducedMotion() is then exactly the OS prefers-reduced-motion value.
// The checkbox therefore renders the force flag alone — never the combined
// value, which made unchecking a no-op when the OS setting was on.
const motionForced = () => localStorage.getItem('gb_motion') === '1';
const osReducedMotion = () => !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
const reducedMotion = () => motionForced() || osReducedMotion();
const SAVE_KEY = 'gb_save', SAVE_V = 2;

// ---------- State ----------
const S = {
  board: [], tray: [null, null, null], score: 0, shownScore: 0, combo: 0, sinceClear: 0, maxCombo: 0,
  lines: 0, placed: 0, puUsed: 0, boardClearsGame: 0, helperAvailable: false, running: false, gamesThisSession: 0, gamesFinished: 0,
  startBest: 0, startedAt: 0, mode: 'classic', dateKey: null, rng: Math.random, variant: 'relaxed',
  // Challenge game (Update 3, batch 3): the challenge doc id, the score to
  // beat (the opponent's best so far, 0 if they haven't played), their name,
  // and their score (null until they play). dateKey holds the challenge seed.
  challengeId: null, challengeToBeat: 0, challengeOpponent: '', challengeOpponentScore: null,
  timeLeft: TIMER.start, timerStarted: false, lowTonePlayed: false,
  charges: { bomb: 0, sweep: 0, reshuffle: 0, star: 0 }, earnIdx: 0,
  // Charges never expire (Dylan, Nov 12: the 30 s use-it-or-lose-it clock
  // is removed). A charge stays until the player uses it or it is auto-used
  // to save a no-moves board. No clocks, no ring drain, no poof.
  autoSaving: false, bannerUntil: 0,
  armed: null, sweepMode: 'row', level: 1,
};
// One reusable flower per host. CSS owns motion, no independent frame loop.
for (const id of ['home-bloom', 'play-bloom', 'result-bloom']) {
  $(id).append($('bloom').content.cloneNode(true));
}
const buddy = $('play-bloom');
let bloomReset;
function reactBloom(mood) {
  clearTimeout(bloomReset);
  buddy.dataset.mood = mood;
  buddy.classList.toggle('alternate');
  bloomReset = setTimeout(() => { delete buddy.dataset.mood; }, mood === 'place' ? 380 : 1200);
}
function syncVisibility() {
  document.body.classList.toggle('away', document.hidden);
}
document.addEventListener('visibilitychange', syncVisibility);
syncVisibility();

const emptyCharges = () => ({ bomb: 0, sweep: 0, reshuffle: 0, star: 0 });
const totalCharges = () => Object.values(S.charges).reduce((a, b) => a + b, 0);
// Charges persist until used (no expiry). Earn in the fixed rotation,
// oldest first when a charge is spent (FIFO per type is implicit: counts
// only, no per-charge state).
function addCharge(type) {
  S.charges[type]++;
}
function spendCharge(type) {
  if (!S.charges[type]) return;
  S.charges[type]--;
  if (!S.autoSaving) reactBloom('power');
  renderPowerups();
}
// Ring + milestone text for the dock. A held charge shows a full ring (it
// is ready, no countdown); an empty slot shows the lines-toward-next-charge
// progress (into/10). Only touches the DOM when the shown value changes.
const lastRingShown = {};
function renderChargeRings() {
  document.querySelectorAll('#powerups .pu').forEach((b) => {
    const type = b.dataset.pu, n = S.charges[type] || 0;
    const ring = b.querySelector('.pu-ring'), prog = b.querySelector('.pu-progress');
    if (n > 0) {
      if (lastRingShown[type] !== 'held') {
        lastRingShown[type] = 'held';
        ring.style.setProperty('--ring', 100);
        prog.textContent = '';
      }
    } else {
      const into = S.lines % POWERUPS.linesMilestone;
      const key = 'm' + into;
      if (lastRingShown[type] !== key) {
        lastRingShown[type] = key;
        ring.style.setProperty('--ring', Math.round((into / POWERUPS.linesMilestone) * 100));
        prog.textContent = `${into}/${POWERUPS.linesMilestone}`;
      }
    }
  });
}
const modeBest = () => (S.mode === 'daily' ? store.dailyBest(S.dateKey) : S.mode === 'challenge' ? S.challengeToBeat : store.best);
const fx = { particles: [], clearing: [], popups: [], shake: 0, placedFlash: [], trayIn: 0, glow: 0, shimmer: 0, squash: [], rings: [], beams: [], trayFlip: 0 };
let L = {}; // layout
let drag = null;

function emptyBoard() { return Array.from({ length: N }, () => Array(N).fill(null)); }

// ---------- Layout ----------
function layout() {
  // DPR capped at 2: block sprites are rendered at ~3x cell size and
  // downscaled, so they stay crisp at 2x/3x without a 3x canvas.
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = cv.clientWidth, h = cv.clientHeight;
  cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  // Board as large as fits while the HUD, the full power-up dock and safe
  // edges still fit: width-bound (frame kept inside the canvas, bx >= 15),
  // height-bound at 72% of the stage so the tray still has room, capped
  // at 640 so very tall desktops don't grow a giant board. (72%, not 70%:
  // the fixed 36px armed-descriptor slot below the stage reserves vertical
  // space, and the board must stay >= 350px on desktop.)
  const boardSize = Math.floor(Math.min(w - 30, h * 0.72, 640));
  const cell = boardSize / N;
  const bx = (w - boardSize) / 2;
  const trayH = Math.min(cell * 3.4, h - boardSize - 30);
  const by = Math.max(10, (h - boardSize - trayH) / 2 - 6);
  // Tray slots live within the board's width (trayX..trayX+size), not spread
  // across the full canvas — on wide screens w/3 slots floated far apart.
  // Tray tiles rest LARGE: 85% of a board cell (was 55%), capped per piece
  // by trayCellFor() so wide/tall pieces never overflow their slot.
  L = { w, h, cell, bx, by, size: boardSize, trayX: bx, trayY: by + boardSize + 16, trayH, slotW: boardSize / 3, trayCell: cell * 0.85 };
  // Static layer: pre-rendered background + board well, drawn once here (on
  // resize/startup) instead of every frame — the frame loop then only blits
  // blocks, tray, particles and popups.
  if (Sprites.ready) {
    cvb.width = Math.round(w * dpr); cvb.height = Math.round(h * dpr);
    gb.setTransform(dpr, 0, 0, dpr, 0, 0);
    gb.drawImage(Sprites.background(w, h), 0, 0, w, h);
    gb.drawImage(Sprites.board(boardSize, cell), bx - 14, by - 14, boardSize + 28, boardSize + 28);
  }
  // Position the glowing board frame (DOM, behind the canvas) around the board.
  const slot = $('pu-target').getBoundingClientRect();
  $('toast').style.setProperty('--dock-center', (slot.top + slot.height / 2) + 'px');
  const glow = $('board-glow');
  glow.style.left = (bx - 14) + 'px'; glow.style.top = (by - 14) + 'px';
  glow.style.width = (boardSize + 28) + 'px'; glow.style.height = (boardSize + 28) + 'px';
}
window.addEventListener('resize', layout);
// Re-layout whenever the stage itself changes size. iOS Safari's URL bar
// showing/hiding (and any flex-sibling height change) can resize #stage
// without firing window 'resize' — the board/tray are drawn from the
// layout values, so a stale layout crops the tray at the canvas edge
// (Dylan, Nov 12, 6:10 PM iPhone shot: tray sliced mid-game). A
// ResizeObserver catches every stage resize regardless of cause.
// layout() never changes #stage's own size, so this cannot loop.
if (typeof ResizeObserver !== 'undefined') {
  new ResizeObserver(() => layout()).observe($('stage'));
}

// ---------- Drawing helpers ----------
// Blocks are pre-rendered glossy 3D sprites (js/sprites.js) — blitted, never
// drawn with per-frame gradients/shadows. No markings, icons, lines or
// textures on the blocks themselves.
function rrect(x, y, w, h, r) { g.beginPath(); g.roundRect ? g.roundRect(x, y, w, h, r) : g.rect(x, y, w, h); }
function block(x, y, s, color, alpha = 1, scale = 1) {
  const pad = s * 0.06, ss = (s - pad * 2) * scale, o = (s - ss) / 2;
  const cx = x + o + ss / 2, cy = y + o + ss / 2;
  if (!Sprites.ready) { g.globalAlpha = alpha; g.fillStyle = color; rrect(x + o, y + o, ss, ss, ss * 0.22); g.fill(); g.globalAlpha = 1; return; }
  const sprite = color === '#ffffff' ? Sprites.white() : Sprites.block(color);
  Sprites.drawBlock(g, sprite, cx, cy, ss, alpha, 1);
}

function pieceAt(piece, x, y, s, alpha = 1) { for (const [r, c] of piece.shape.cells) block(x + c * s, y + r * s, s, piece.color, alpha); }

// Resting tray tile size for one piece: as large as fits its slot — 85% of a
// board cell, but capped so a wide (5-long) or tall (5-high) piece never
// overflows its slot or the tray height.
function trayCellFor(sh) {
  return Math.min(L.cell * 0.85, (L.slotW * 0.96) / sh.w, (L.trayH * 0.92) / sh.h);
}

// ---------- Placement / preview ----------
function dropCell() {
  if (!drag) return null;
  const s = L.cell, p = drag.piece.shape;
  const px = drag.x - (p.w * s) / 2, py = drag.y - (p.h * s) / 2;
  // +1e-9 epsilon: float noise can make an exact .5 quotient read as e.g.
  // 2.4999999, which Math.round would send to the wrong cell. The epsilon is
  // far above float64 noise (~1e-15 at these magnitudes) and far below a
  // meaningful offset, so it only rescues the exact-boundary case. It keeps
  // Math.round's .5-rounds-up behaviour for a piece dropped exactly on a
  // cell-centre boundary.
  const c = Math.round((px - L.bx) / s + 1e-9), r = Math.round((py - L.by) / s + 1e-9);
  return { r, c, ok: fits(S.board, p, r, c) };
}
function wouldClear(shape, r, c) {
  const b = S.board.map((row) => row.map(Boolean));
  for (const [dr, dc] of shape.cells) b[r + dr][c + dc] = true;
  const rows = [], cols = [];
  for (let i = 0; i < N; i++) { if (b[i].every(Boolean)) rows.push(i); if (b.every((row) => row[i])) cols.push(i); }
  return { rows, cols };
}

// ---------- Render loop ----------
// Use the same cover set as timerPaused. A provider changes the ad class
// directly, so observe both provider-driven and show()-driven transitions.
const covers = ['menu', 'settings', 'title', 'over', 'ad'].map($);
let last = 0, pendingFrame = null;
function syncFrames() {
  if (document.hidden || covers.some(el => el.classList.contains('show'))) {
    if (pendingFrame !== null) cancelAnimationFrame(pendingFrame);
    pendingFrame = null;
  } else if (pendingFrame === null) {
    last = performance.now();
    pendingFrame = requestAnimationFrame(frame);
  }
}
function frame(now) {
  const dt = Math.max(0, Math.min(0.05, (now - last) / 1000));
  last = now;
  update(dt);
  draw(now / 1000);
  pendingFrame = requestAnimationFrame(frame);
}
function update(dt) {
  for (const p of fx.particles) { p.vy += 900 * dt; p.x += p.vx * dt; p.y += p.vy * dt; p.rot += p.vr * dt; p.life -= dt; }
  fx.particles = fx.particles.filter((p) => p.life > 0);
  for (const c of fx.clearing) c.t += dt;
  fx.clearing = fx.clearing.filter((c) => c.t < 0.45);
  for (const p of fx.popups) p.t += dt;
  fx.popups = fx.popups.filter((p) => p.t < 1.2 + (p.delay || 0));
  for (const p of fx.placedFlash) p.t += dt;
  fx.placedFlash = fx.placedFlash.filter((p) => p.t < 0.25);
  for (const p of fx.squash) p.t += dt;
  fx.squash = fx.squash.filter((p) => p.t < 0.18);
  for (const p of fx.rings) p.t += dt;
  fx.rings = fx.rings.filter((p) => p.t < 0.6);
  for (const p of fx.beams) p.t += dt;
  fx.beams = fx.beams.filter((p) => p.t < 0.4);
  fx.trayFlip = Math.max(0, fx.trayFlip - dt * 3);
  fx.shake = reducedMotion() ? 0 : Math.max(0, fx.shake - dt * 30);
  fx.glow = Math.max(0, fx.glow - dt * 1.4);
  fx.shimmer = Math.max(0, fx.shimmer - dt * 1.1);
  fx.trayIn = Math.min(1, fx.trayIn + dt * 4);
  tickTimer(dt);
  if (S.shownScore < S.score) {
    S.shownScore = Math.min(S.score, S.shownScore + Math.max(1, (S.score - S.shownScore) * dt * 10));
    renderScore(Math.round(S.shownScore));
    $('score').classList.add('rolling');
  } else $('score').classList.remove('rolling');
}

// ---------- Timer ----------
// Pauses during the tutorial, pause/menu, settings, game-over/ad
// overlays, and when the app is backgrounded (rAF also stops when hidden, and
// dt is clamped, so no time jump on return). 'title' is in the list because
// Main Menu quits to the title mid-game: the run stays live (S.running is
// still true) and the timer + charge clocks must freeze until Continue.
function timerPaused() {
  if (!S.running || !S.timerStarted) return true;
  if (Tutorial.active) return true;
  if (document.hidden) return true;
  if (S.autoSaving) return true; // ~0.6s save freeze
  for (const id of ['menu', 'settings', 'over', 'ad', 'title']) if ($(id).classList.contains('show')) return true;
  return false;
}
let lastTickSecond = -1;
function tickTimer(dt) {
  if (timerPaused()) return;
  S.timeLeft -= dt;
  if (Music.setUrgency) Music.setUrgency(S.timeLeft <= TIMER.lowSeconds);
  if (S.timeLeft <= TIMER.lowSeconds && !S.lowTonePlayed) {
    S.lowTonePlayed = true;
    Music.lowTime();
  }
  // Big countdown from 20 s: gentle tick each second, a little faster pitch
  // in the last 5 s. The bar pulses red (CSS .low).
  const secs = Math.max(0, Math.ceil(S.timeLeft));
  if (S.timeLeft <= TIMER.lowSeconds && secs !== lastTickSecond) {
    lastTickSecond = secs;
    if (secs > 0) Sfx.tick(secs);
    const cd = $('countdown');
    renderCountdown(secs);
    cd.classList.add('on');
    cd.classList.toggle('urgent', secs <= 5);
    cd.classList.remove('pop'); void cd.offsetWidth; cd.classList.add('pop');
  } else if (S.timeLeft > TIMER.lowSeconds) {
    $('countdown').classList.remove('on');
    lastTickSecond = -1;
  }
  if (S.timeLeft <= 0) { S.timeLeft = 0; $('countdown').classList.remove('on'); renderTimerBar(); onTimeout(); return; }
  renderTimerBar();
}
let lastTimerShown = -1;
function renderTimerBar() {
  const secs = Math.max(0, Math.ceil(S.timeLeft));
  const fill = $('timer-fill');
  // Fill is relative to the START value, not the cap: the bar reads 100% at
  // game start (120 s) and only starts draining once time drops below
  // 120 s. Time earned above 120 s (up to the 150 s cap) keeps the bar
  // full. (Dylan, Nov 12: the bar never looked full at start — 120/150.)
  fill.style.width = Math.max(0, Math.min(100, (S.timeLeft / TIMER.start) * 100)) + '%';
  // Glossy pill colour shift: green -> yellow -> red as time runs low.
  // The mid threshold is start-relative too, so the bar is half-full at 60 s.
  const frac = S.timeLeft / TIMER.start;
  fill.classList.toggle('low', S.timeLeft <= TIMER.lowSeconds && S.running);
  fill.classList.toggle('mid', S.timeLeft > TIMER.lowSeconds && frac < 0.5 && S.running);
  $('timerbar').classList.toggle('low', S.timeLeft <= TIMER.lowSeconds && S.running);
  if (secs !== lastTimerShown) { lastTimerShown = secs; $('timer-text').textContent = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`; }
}
// Timeout auto-save (Dylan, Nov 12): if a Time Star charge is held when the
// timer hits 0, the game spends ONE Time Star (+15 s, "SAVED!" banner) and
// play continues instead of ending. Only the Time Star can save a timeout —
// Bomb, Sweep and Reshuffle do not add time, so they never fire here. No
// Time charge held → the game ends exactly as before. At most one charge
// per timeout; each fresh timeout may spend another, until none remain.
// The ~0.6 s save freeze pauses the timer (timerPaused() is true while
// S.autoSaving), so a timeout cannot re-trigger mid-freeze. The try/finally
// guarantees the freeze always lifts — a presentation failure must never
// leave the timer frozen (soft-lock).
async function onTimeout() {
  if (!S.running) return;
  if (Music.setUrgency) Music.setUrgency(false);
  if (S.charges.star > 0) {
    Analytics.log('autosave_attempt', { cause: 'timeout', charges: { ...S.charges } });
    S.autoSaving = true;
    spendCharge('star');
    try {
      await presentSave('clock', 'star', $('timerbar'), () => {
        S.timeLeft = Math.min(TIMER.cap, S.timeLeft + POWERUPS.timeStarSeconds);
        renderTimerBar();
      });
    } catch (e) {
      Analytics.log('autosave_failed', { cause: 'timeout', error: String((e && e.message) || e) });
    } finally {
      S.autoSaving = false;
    }
    Analytics.log('autosave_saved', { type: 'star', cause: 'timeout', timeLeft: Math.round(S.timeLeft) });
    saveGame();
    return;
  }
  // No Time Star held: the game ends like no-moves-left.
  S.running = false;
  Analytics.log('time_out', { score: S.score, placed: S.placed, lines: S.lines });
  setTimeout(() => onNoMoves('timeout'), 450);
}
function setBoardGlow(kind) {
  const el = $('board-glow');
  if (kind === 'clear') { el.classList.remove('bloom'); void el.offsetWidth; el.classList.add('bloom'); setTimeout(() => el.classList.remove('bloom'), 700); }
  if (kind === 'combo') { el.classList.remove('shimmer'); void el.offsetWidth; el.classList.add('shimmer'); setTimeout(() => el.classList.remove('shimmer'), 1000); }
}
// Screen shake moves the WHOLE board as one piece (Nov 26 fix batch):
// the dynamic canvas gets the offset via g.translate in draw(), and the
// static board canvas + glow frame get the identical offset as a CSS
// transform. Before, only the dynamic layer moved, so blocks jittered
// inside a fixed frame on every clear. Cleared when the shake ends;
// reduced motion zeroes fx.shake in the frame loop, so nothing changes
// there.
let shakeApplied = false;
function setShakeOffset(x, y) {
  const on = x !== 0 || y !== 0;
  if (!on && !shakeApplied) return;
  const tr = on ? `translate(${x}px, ${y}px)` : '';
  cvb.style.transform = tr;
  $('board-glow').style.transform = tr;
  shakeApplied = on;
}
function draw(t) {
  const { w, h, cell: s, bx, by, size } = L;
  g.clearRect(0, 0, w, h);
  // Background + board well live on the static #cv-board layer (drawn in
  // layout()); this loop only draws what moves.
  g.save();
  let shX = 0, shY = 0;
  if (fx.shake > 0) { shX = (Math.random() - 0.5) * fx.shake; shY = (Math.random() - 0.5) * fx.shake; g.translate(shX, shY); }
  setShakeOffset(shX, shY);
  // preview
  let prev = null;
  if (drag) { const d = dropCell(); if (d && d.ok) prev = { ...d, ...wouldClear(drag.piece.shape, d.r, d.c) }; }
  if (prev) {
    g.fillStyle = 'rgba(255,255,255,0.08)';
    for (const r of prev.rows) { rrect(bx, by + r * s, size, s, s * 0.2); g.fill(); }
    for (const c of prev.cols) { rrect(bx + c * s, by, s, size, s * 0.2); g.fill(); }
  }
  // placed blocks — squash & stretch on freshly landed cells
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
    const col = S.board[r][c]; if (!col) continue;
    const hl = prev && (prev.rows.includes(r) || prev.cols.includes(c));
    const sq = fx.squash.find((q) => q.r === r && q.c === c);
    const scale = sq && !reducedMotion() ? 1 + 0.28 * (1 - sq.t / 0.18) : 1;
    block(bx + c * s, by + r * s, s, hl ? drag.piece.color : col, 1, scale);
  }
  for (const p of fx.placedFlash) { g.fillStyle = `rgba(255,255,255,${0.5 * (1 - p.t / 0.25)})`; rrect(bx + p.c * s + 2, by + p.r * s + 2, s - 4, s - 4, s * 0.2); g.fill(); }
  if (prev) {
    for (const [dr, dc] of drag.piece.shape.cells) {
      const r = prev.r + dr, c = prev.c + dc;
      const inLine = prev.rows.includes(r) || prev.cols.includes(c);
      block(bx + c * s, by + r * s, s, drag.piece.color, inLine ? 0.9 : 0.42);
    }
  }
  // Clearing animation: staggered glossy pop — each block swells gently
  // (no overshoot, no white flash) then shrinks away with a sparkle burst
  // (burst() is fired per cell when the clear is dealt). Staggered starts
  // (t < 0) draw the block normally until its turn. The old version
  // flashed white and swelled to 1.31x with an easeOutBack overshoot, so
  // clearing blocks read as shattered white tiles with fragments spilling
  // outside their cells (Dylan, Nov 12, 6:10 PM iPhone shot, col 4).
  // A block is drawn at 88% of a cell, so the 1.12x peak (0.88 x 1.12 =
  // 0.99) stays inside its own cell — one clean block + one centred star.
  for (const k of fx.clearing) {
    if (k.t < 0) { block(bx + k.c * s, by + k.r * s, s, k.color, 1, 1); continue; }
    const p = Math.min(1, k.t / 0.45);
    let scale, alpha;
    if (reducedMotion()) { scale = 1; alpha = 1 - p; }
    else if (p < 0.35) { scale = 1 + 0.12 * easeOut(p / 0.35); alpha = 1; }
    else {
      const q = (p - 0.35) / 0.65;
      scale = 1.12 * (1 - q * q); alpha = 1 - q;
    }
    block(bx + k.c * s, by + k.r * s, s, k.color, alpha, scale);
  }
  // tray — idle bob (off when reduced motion or while dragging that slot)
  for (let i = 0; i < 3; i++) {
    const p = S.tray[i]; if (!p || (drag && drag.slot === i)) continue;
    const sh = p.shape, ts = trayCellFor(sh);
    const bob = reducedMotion() ? 0 : Math.sin(t * 2 + i * 1.7) * 3;
    const flip = !reducedMotion() && fx.trayFlip > 0 ? Math.abs(Math.cos(fx.trayFlip * Math.PI)) : 1;
    // Deal-in scales around the slot centre, never a drop: the old slide dropped fresh pieces
    // 80px below their resting spot, but the tray zone has only ~4px of
    // spare room above the stage bottom, so every re-deal sliced the
    // pieces off at the canvas edge for the first 0.25s (Dylan, Nov 12,
    // 6:10 PM iPhone shot, mid-game — the tray only breaks after play
    // starts, when the tray first re-deals). The flip below still animates
    // the deal without moving the centre.
    const cx = L.trayX + L.slotW * (i + 0.5), cy = L.trayY + L.trayH / 2 + bob;
    const canFit = fitsAnywhere(S.board, sh);
    const dealProgress = reducedMotion() ? 1 : easeOut(Math.max(0, (fx.trayIn - i * .08) / (1 - i * .08)));
    const fade = .45 + .55 * dealProgress;
    const dealt = ts * flip * (.84 + .16 * dealProgress);
    pieceAt(p, cx - sh.w * dealt / 2, cy - sh.h * dealt / 2, dealt, (canFit ? 1 : 0.35) * fade);
    if (p.helper) {
      // Helper star as a corner badge on the piece (no room above it now
      // that tray tiles are large — a star above would cover board cells).
      const d = Math.max(24, Math.min(38, ts));
      const hx = Math.min(cx + sh.w * ts / 2 - d / 4, cx + L.slotW / 2 - d / 2);
      const hy = Math.max(cy - sh.h * ts / 2 + d / 4, L.trayY + d / 2);
      g.save();
      g.beginPath();
      g.arc(hx, hy, d * .48, 0, Math.PI * 2);
      g.fillStyle = '#fff2aa';
      g.fill();
      g.strokeStyle = '#643249';
      g.lineWidth = 1.5;
      g.stroke();
      const star = Sprites.ready && Sprites.star('#ffd21f');
      if (star) g.drawImage(star, hx - d / 2, hy - d / 2, d, d);
      g.fillStyle = '#441f38';
      g.font = `bold ${Math.round(d * .7)}px system-ui, sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText('✦', hx, hy + d * .04);
      g.restore();
    }
  }
  // Tutorial: highlight the exact target cells + the expected tray piece.
  if (Tutorial.active) Tutorial.drawHighlights(g, t);
  // dragged piece (full size, lifted) — the sprite already carries its soft
  // contact shadow, so no per-frame canvas shadow is set here.
  if (drag) {
    const sh = drag.piece.shape, sc = drag.scale;
    const ds = s * sc;
    pieceAt(drag.piece, drag.x - (sh.w * ds) / 2, drag.y - (sh.h * ds) / 2, ds, 0.95);
    drag.scale += (1 - drag.scale) * 0.35;
  }
  if (!reducedMotion()) {
  // particles: glossy gold stars + confetti (pre-rendered sprites)
  for (const p of fx.particles) {
    g.save(); g.translate(p.x, p.y); g.rotate(p.rot); g.globalAlpha = Math.min(1, p.life * 2);
    if (Sprites.ready) {
      const sp = p.confetti ? Sprites.confetti(p.color) : Sprites.star(p.color);
      // A missing sprite must never kill the frame loop: drawImage of
      // undefined throws, frame() never re-schedules rAF, and the game
      // freezes forever with the last frame on screen (Dylan, Nov 12,
      // 9:06 PM: Crayon Box freeze). Skip the particle instead.
      if (!sp) { g.restore(); continue; }
      const d = p.size * 3.4;
      g.drawImage(sp, -d / 2, -d / 2, d, d);
    } else {
      g.fillStyle = p.color;
      g.fillRect(-p.size / 2, -p.size / 2, p.size, p.size);
    }
    g.restore();
  }
  // Bomb shockwave rings (expanding gold circles).
  for (const p of fx.rings) {
    const k = p.t / 0.6;
    g.globalAlpha = (1 - k) * 0.9; g.strokeStyle = '#ffd21f'; g.lineWidth = 5 * (1 - k) + 1;
    g.beginPath(); g.arc(p.x, p.y, 10 + k * p.r, 0, Math.PI * 2); g.stroke();
    g.globalAlpha = 1;
  }
  // Sweep laser beam (bright swipe across a row or column).
  for (const p of fx.beams) {
    const k = p.t / 0.4, a = (1 - k) * 0.9;
    g.globalAlpha = a;
    g.fillStyle = '#fff';
    if (p.axis === 'row') g.fillRect(L.bx, L.by + p.idx * L.cell + L.cell * 0.3, L.size, L.cell * 0.4);
    else g.fillRect(L.bx + p.idx * L.cell + L.cell * 0.3, L.by, L.cell * 0.4, L.size);
    g.fillStyle = '#ffd21f';
    if (p.axis === 'row') g.fillRect(L.bx, L.by + p.idx * L.cell + L.cell * 0.42, L.size, L.cell * 0.16);
    else g.fillRect(L.bx + p.idx * L.cell + L.cell * 0.42, L.by, L.cell * 0.16, L.size);
    g.globalAlpha = 1;
  }
  }
  // popups — chunky display type. Each popup can carry a delay so a
  // multi-line clear doesn't pile "Double! / Combo xN / Board clear +300"
  // on top of each other mid-animation — they used to all start at t=0 in
  // the middle of the board (see fix9-tut-powerup shots). The lanes are
  // spread 0.20 of a board apart and the delays stagger the pop-in.
  for (const p of fx.popups) {
    const t = p.t - (p.delay || 0);
    if (t < 0) continue;
    const k = t / 1.2;
    const motion = reducedMotion() ? 0 : 1;
    g.globalAlpha = 1 - k * k; g.textAlign = 'center'; g.font = `800 ${p.size * (1 + motion * 0.25 * easeOut(Math.min(1, t * 5)))}px 'Baloo 2', 'Fredoka', system-ui, sans-serif`;
    const metrics = g.measureText(p.text);
    const half = Math.min(w / 2, metrics.width / 2 + 5);
    let x = Math.max(half, Math.min(w - half, p.x));
    let y = p.y - motion * k * 50;
    let maxWidth = w - 10;
    // Only numeric points follow the board. Keep timer and combo lanes intact.
    if (/^\+\d+$/.test(p.text)) {
      // Intersect the shaking board with the canvas in translated coordinates.
      // Include the 3px outer stroke and 2px of antialiasing clearance.
      const left = Math.max(bx, -shX) + 5, right = Math.min(bx + size, w - shX) - 5;
      maxWidth = right - left;
      const extent = Math.min(maxWidth / 2, Math.max(metrics.width / 2,
        metrics.actualBoundingBoxLeft, metrics.actualBoundingBoxRight));
      x = Math.max(left + extent, Math.min(right - extent, p.x));
      y = Math.max(Math.max(by, -shY) + 5 + metrics.actualBoundingBoxAscent,
        Math.min(Math.min(by + size, h - shY) - 5 - metrics.actualBoundingBoxDescent, y));
    }
    g.lineJoin = 'round';
    g.lineWidth = 6; g.strokeStyle = '#572843'; g.strokeText(p.text, x, y, maxWidth);
    g.fillStyle = p.color; g.fillText(p.text, x, y, maxWidth); g.globalAlpha = 1;
  }
  g.restore();
}
const easeOut = (x) => 1 - Math.pow(1 - x, 3);

// Per-cell clear bursts are stars only (starsOnly): the angular confetti
// shards read as the piece itself shattering — red/yellow fragments
// spilling outside the tile (Dylan, Nov 12, 6:10 PM iPhone shot). The
// bomb's single centre burst keeps confetti (an explosion, not a piece).
function burst(x, y, color, n = 10, starsOnly = false) {
  if (reducedMotion()) return;
  n = Math.min(n, 144 - fx.particles.length);
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2, sp = 120 + Math.random() * 380;
    fx.particles.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 260, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 12,
      life: 0.6 + Math.random() * 0.6, size: 3 + Math.random() * 6, color: Math.random() < 0.3 ? '#ffd21f' : color, confetti: !starsOnly && Math.random() < 0.35 });
  }
}
// Jackpot-style burst: star + confetti shower across the board (visual
// juice only — never a random reward, never a gamble mechanic).
function jackpotBurst() {
  if (reducedMotion()) return;
  const n = Math.min(48, 192 - fx.particles.length);
  for (let i = 0; i < n; i++) {
    const x = L.bx + Math.random() * L.size, y = L.by + Math.random() * L.size * 0.6;
    const color = ['#ffd21f', '#ff5da2', '#2f8cff', '#2fd65a', '#ff8a1e'][i % 5];
    fx.particles.push({ x, y, vx: (Math.random() - 0.5) * 200, vy: -80 - Math.random() * 260, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 10,
      life: 0.9 + Math.random() * 0.7, size: 4 + Math.random() * 6, color, confetti: i % 2 === 0 });
  }
}
function popup(text, x, y, color = '#fff', size = 28, delay = 0) {
  // One popup per lane: a newer clear replaces the still-fading one in the
  // same lane instead of printing over it. Rapid combo chains used to show
  // "Combo x2" under "Combo x3" and two "Board clear +300" at once
  // (fix9-tut-powerup shot). Lanes have exactly equal y every time, so an
  // exact-y match is the lane key; the piece-anchored +pts popup never
  // shares a lane's y (cell centres sit between the lanes).
  const old = fx.popups.find((p) => p.y === y);
  if (old) { Object.assign(old, { text, x, y, color, size, t: 0, delay }); return; }
  fx.popups.push({ text, x, y, color, size, t: 0, delay });
}
function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 1800); }
// Big-moment banner (DOM svg, chunky display type). Visual juice only.
// The text is an SVG <text> (fix13) — the pop animation lives on the
// <svg> element, not the text: an SVG <text> has no offsetWidth, so the
// restart-reflow trick would not work on it.
let bannerTimer = null;
// Only consume a level announcement after an uninterrupted visible beat.
let pendingLevel = '', showingLevel = false;
function syncLevelBanner() {
  if (!pendingLevel) return;
  if (document.hidden || document.querySelector('.overlay.show')) {
    if (showingLevel) {
      clearTimeout(bannerTimer);
      $('banner').classList.add('hidden');
      showingLevel = false;
    }
  } else if (S.running && $('banner').classList.contains('hidden')) {
    showBanner(pendingLevel, 1400, true);
  }
}
function expireBanner() {
  $('banner').classList.add('hidden');
  if (showingLevel) pendingLevel = '';
  showingLevel = false;
  syncLevelBanner();
}
function showBanner(text, ms = 1100, level = false) {
  showingLevel = level;
  const b = $('banner');
  $('banner-badge').classList.add('hidden');
  const svg = $('banner-svg');
  const span = $('banner-text');
  span.classList.remove('hidden');
  span.textContent = text;
  b.classList.remove('hidden');
  // Fit (Nov 26 fix batch): long praise must stay inside the board's
  // width. The board is 360 units wide on a 390px screen; a textLength
  // cap of 300 (applied ONLY when the natural width exceeds it) keeps
  // even the level-up text inside the board with margin — including at
  // the pop animation's 1.12x overshoot peak (300 x 1.12 = 336 < 360)
  // and under wider fallback-font metrics. Short texts (SAVED!,
  // AMAZING!) are under the cap and render exactly as before.
  span.removeAttribute('textLength'); span.removeAttribute('lengthAdjust');
  if (span.getComputedTextLength() > 300) { span.setAttribute('textLength', '300'); span.setAttribute('lengthAdjust', 'spacingAndGlyphs'); }
  S.bannerUntil = Date.now() + ms; // charge clocks pause while a banner shows
  svg.style.animation = 'none'; void svg.offsetWidth; svg.style.animation = '';
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(expireBanner, ms);
}
// NEW BEST celebration: the same glossy gold medallion as the game-over
// panel, shown big with a spring pop + sparkle burst (jackpotBurst at the
// call site). Not a text banner — a whole badge that appears.
function showBestBadge(ms = 1500) {
  showingLevel = false;
  const b = $('banner');
  $('banner-text').classList.add('hidden');
  const badge = $('banner-badge');
  badge.classList.remove('hidden');
  b.classList.remove('hidden');
  S.bannerUntil = Date.now() + ms;
  badge.style.animation = 'none'; void badge.offsetWidth; badge.style.animation = '';
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(expireBanner, ms);
}
function edgeFlash() {
  if (reducedMotion()) return;
  const el = $('edge-flash');
  el.classList.remove('go'); void el.offsetWidth; el.classList.add('go');
}
// Fly an icon from (x, y) page coordinates to a target — either a DOM
// element (its centre) or an {x, y} page point (e.g. a board cell) — with a
// sparkle trail. Skipped instantly under reduced motion.
function flyIcon(iconName, fromX, fromY, target, done) {
  const layer = $('fly-layer');
  if (reducedMotion() || !target) { if (done) done(); return; }
  let tx, ty;
  if (typeof target.getBoundingClientRect === 'function') {
    const r = target.getBoundingClientRect();
    tx = r.left + r.width / 2; ty = r.top + r.height / 2;
  } else { tx = target.x; ty = target.y; }
  const el = document.createElement('div');
  el.className = 'fly-icon';
  el.innerHTML = `<img src="${Sprites.iconURL(iconName)}" alt="">`;
  el.style.left = (fromX - 26) + 'px'; el.style.top = (fromY - 26) + 'px';
  layer.appendChild(el);
  for (let i = 0; i < 6; i++) {
    const s = document.createElement('div');
    s.className = 'fly-spark';
    s.style.left = (fromX + (Math.random() - 0.5) * 40) + 'px';
    s.style.top = (fromY + (Math.random() - 0.5) * 40) + 'px';
    layer.appendChild(s);
    setTimeout(() => s.remove(), 700);
  }
  requestAnimationFrame(() => {
    el.style.left = (tx - 26) + 'px';
    el.style.top = (ty - 26) + 'px';
    el.style.transform = 'scale(0.7) rotate(20deg)';
  });
  setTimeout(() => { el.remove(); if (done) done(); }, 750);
}

// ---------- Game flow ----------
function deal() {
  const res = dealTray({ board: S.board, placed: S.placed, helperAvailable: S.helperAvailable, variant: S.variant }, S.rng);
  S.tray = res.tray; fx.trayIn = 0;
  if (res.helperUsed) { S.helperAvailable = false; Analytics.log('helper_piece_dealt', { placed: S.placed, level: res.level }); toast('Helper piece this round — look for the gold star!'); }
  if (res.rerolls) Analytics.log('fair_deal_reroll', { rerolls: res.rerolls });
  return res.helperUsed;
}

function renderLevel() {
  $('level-label').textContent = `LEVEL ${S.level}`;
  const into = S.placed % LEVEL_EVERY;
  $('level-fill').style.width = (S.level >= 11 ? 100 : (into / LEVEL_EVERY) * 100) + '%';
  $('level-xp').textContent = S.level >= 11 ? 'MAX' : `${into}/${LEVEL_EVERY}`;
}
function renderPlayerCard() {
  const p = playerProgress(store.xp);
  $('player-level-label').textContent = `Player Level ${p.level}`;
  $('player-xp-fill').style.width = (p.xpIntoLevel / p.xpForNext) * 100 + '%';
  const nr = nextReward(p.level);
  $('player-next-reward').textContent = nr ? `Next reward at Level ${nr.level}: ${nr.reward}` : 'All level rewards unlocked — superstar!';
  // Streak (Update 4): small line in the level card. streakView() is
  // honest about a streak that already lapsed while the app was closed.
  const sv = streakView();
  const streakEl = $('player-streak');
  if (streakEl) {
    // Inline after the next-reward text (same info block, no extra line —
    // the title panel has no spare line to give).
    streakEl.textContent = sv.current > 1
      ? ` · ★ ${sv.current}-day streak${sv.freezes ? ` · ${sv.freezes} freeze${sv.freezes > 1 ? 's' : ''} saved` : ''}`
      : sv.current === 1 ? ' · ★ 1-day streak — play tomorrow to grow it'
      : ' · ★ Play today to start a streak';
  }
}

function setModeUI() {
  $('best-label').textContent = S.mode === 'daily' ? 'DAILY BEST' : S.mode === 'challenge' ? 'TO BEAT' : 'BEST';
  renderBest(modeBest());
}
function resetPresentation() {
  pendingLevel = '';
  showingLevel = false;
  clearTimeout(bloomReset);
  delete buddy.dataset.mood;
  for (const key of ['particles', 'clearing', 'popups', 'placedFlash', 'squash', 'rings', 'beams']) fx[key].length = 0;
  fx.shake = fx.trayFlip = 0;
  setShakeOffset(0, 0);
  clearTimeout(bannerTimer);
  $('banner').classList.add('hidden');
}
function startGame(mode = 'classic', dateKey = localDateKey()) {
  resetPresentation();
  // A fresh game never starts under the game-over panel: hide it here, not
  // in every caller. The Play-again button did; the __gb.startDaily hook
  // didn't — a replay started from the panel left #over covering the live
  // game. (function show() is hoisted, so this is safe here.)
  show('over', false);
  S.mode = mode; S.dateKey = (mode === 'daily' || mode === 'challenge') ? dateKey : null;
  // Challenge games reuse the seeded deal: dateKey IS the challenge seed,
  // so both players get the same pieces in the same order.
  S.rng = mode === 'daily' ? dailyRng(dateKey) : mode === 'challenge' ? challengeRng(dateKey) : Math.random;
  // Difficulty variant (Dylan, Nov 12): rolled from a rng SEPARATE from the
  // deal stream, so the roll never changes the pieces. Daily/challenge use
  // a seed derived from the date/seed, so every player gets the same variant
  // that day / for that challenge; classic uses Math.random. Same
  // distribution for everyone.
  const variantRng = mode === 'classic' ? Math.random : makeRng(hashSeed('clearbloom-variant-' + dateKey));
  S.variant = rollVariant(variantRng);
  // A non-challenge game clears the challenge context (a stale challengeId
  // must never ride along into a classic/daily game).
  if (mode !== 'challenge') { S.challengeId = null; S.challengeToBeat = 0; S.challengeOpponent = ''; S.challengeOpponentScore = null; }
  S.board = emptyBoard(); S.score = 0; S.shownScore = 0; S.combo = 0; S.sinceClear = 0; S.maxCombo = 0; S.lines = 0; S.placed = 0; S.puUsed = 0; S.boardClearsGame = 0;
  S.running = true; S.startBest = modeBest(); S.startedAt = Date.now();
  // Timer: full bar every game. It starts now unless the first-game tutorial
  // is about to run — then it starts when the tutorial finishes.
  S.timeLeft = TIMER.start; S.lowTonePlayed = false; lastTickSecond = -1;
  $('countdown').classList.remove('on'); lastCdShown = '';
  const willTut = mode === 'classic' && !localStorage.getItem('gb_tut_done');
  S.timerStarted = !willTut;
  if (Music.setUrgency) Music.setUrgency(false);
  // Power-ups never carry between games.
  S.charges = emptyCharges(); S.earnIdx = 0; S.armed = null; S.sweepMode = 'row';
  S.level = 1;
  renderPowerups(); renderTimerBar(); renderLevel();
  // Comeback helper is classic-only; the daily deal is identical for everyone.
  S.helperAvailable = mode === 'classic' && helperEligible(store.history, store.best);
  renderScore(0); renderCombo(); setModeUI();
  const helperDealt = deal();
  S.gamesThisSession++;
  Analytics.log('game_start', { game: S.gamesThisSession, mode, best: modeBest(), helper_eligible: S.helperAvailable, variant: S.variant });
  // The variant is disclosed to the player at the start of every game. If
  // the helper toast just fired, the variant toast waits for it to clear
  // instead of overwriting it.
  const variantMsg = S.variant === 'spicy' ? 'Spicy game — pieces run a touch harder!' : 'Relaxed game — pieces run a touch easier';
  if (helperDealt) setTimeout(() => toast(variantMsg), 1900); else toast(variantMsg);
  saveGame();
  if (willTut) Tutorial.start();
}

// ---------- Save / restore a game in progress ----------
function saveGame() {
  if (Tutorial.active) return; // never persist a scripted tutorial board
  // A game that has ended (no moves left / timed out) is OVER, never a
  // resumable save: S.running is false from endNoMoves/onTimeout until
  // finishGame clears the save, and persisting the dead board would offer
  // "Continue" for it (notably "Continue daily" after closing the tab as
  // the game ends). The save is cleared in finishGame.
  if (!S.running) return;
  const data = {
    v: SAVE_V, mode: S.mode, dateKey: S.dateKey, rngState: S.rng.getState ? S.rng.getState() : null,
    challengeId: S.challengeId, challengeToBeat: S.challengeToBeat, challengeOpponent: S.challengeOpponent, challengeOpponentScore: S.challengeOpponentScore,
    pack: selectedPack(), // which skin the board colours belong to, so a resume under a different pack can recolor by slot
    board: S.board, tray: S.tray.map((p) => p && { id: p.shape.id, color: p.color, helper: !!p.helper }),
    score: S.score, combo: S.combo, sinceClear: S.sinceClear, maxCombo: S.maxCombo, lines: S.lines, placed: S.placed,
    helperAvailable: S.helperAvailable, startBest: S.startBest, elapsed: Date.now() - S.startedAt, savedAt: Date.now(),
    timeLeft: S.timeLeft, charges: { ...S.charges }, earnIdx: S.earnIdx, variant: S.variant,
  };
  try { localStorage.setItem(SAVE_KEY, JSON.stringify(data)); } catch {}
}
function clearSave() { localStorage.removeItem(SAVE_KEY); }
function readSave() {
  try {
    const d = JSON.parse(localStorage.getItem(SAVE_KEY) || 'null');
    // v1 saves (no timer/charges) still restore, with timer + charges defaulted.
    if (!d || (d.v !== SAVE_V && d.v !== 1) || !Array.isArray(d.board) || d.board.length !== N || !Array.isArray(d.tray)) return null;
    return d;
  } catch { return null; }
}
// A save is resumable only if it is a game still in progress. A daily save
// is resumable only when it is TODAY's daily and today has NOT already been
// finished (one-and-done, Dylan Nov 12). A finished daily's save — or a
// stale save from another day — is cleared on sight, never offered as
// "Continue daily". Classic/challenge saves are unaffected.
function resumableSave() {
  const sv = readSave();
  if (!sv) return null;
  if (sv.mode === 'daily' && (sv.dateKey !== localDateKey() || store.dailyDone === localDateKey())) { clearSave(); return null; }
  return sv;
}
function restoreGame(d) {
  resetPresentation();
  S.mode = d.mode === 'daily' ? 'daily' : d.mode === 'challenge' ? 'challenge' : 'classic'; S.dateKey = d.dateKey || null;
  S.rng = S.mode === 'daily' ? dailyRng(S.dateKey) : S.mode === 'challenge' ? challengeRng(S.dateKey) : Math.random;
  S.challengeId = d.challengeId || null; S.challengeToBeat = d.challengeToBeat || 0;
  S.challengeOpponent = d.challengeOpponent || ''; S.challengeOpponentScore = d.challengeOpponentScore ?? null;
  if (S.rng.setState && d.rngState != null) S.rng.setState(d.rngState);
  S.board = d.board.map((row) => row.map((v) => v || null));
  S.tray = d.tray.map((p) => { if (!p || !SHAPES[p.id]) return null; const pc = makePiece(SHAPES[p.id]); pc.color = p.color; pc.helper = !!p.helper; return pc; });
  // The save's colours belong to the pack it was saved under. If the
  // player has since equipped a different pack, recolor board + tray by
  // colour slot (old saves have no pack field: they predate packs, so
  // they are Classic Candy). Hexes in no palette are left alone.
  {
    const savedPack = packBySlug(d.pack) || packBySlug('classic-candy');
    const curPack = packBySlug(selectedPack()) || packBySlug('classic-candy');
    if (savedPack && curPack && savedPack.slug !== curPack.slug) {
      S.board = S.board.map((row) => row.map((v) => (v ? recolorHex(v, savedPack.colors, curPack.colors) : v)));
      S.tray = S.tray.map((p) => { if (p) p.color = recolorHex(p.color, savedPack.colors, curPack.colors); return p; });
    }
  }
  Object.assign(S, { score: d.score, shownScore: d.score, combo: d.combo, sinceClear: d.sinceClear, maxCombo: d.maxCombo, lines: d.lines, placed: d.placed,
    helperAvailable: !!d.helperAvailable, startBest: d.startBest, startedAt: Date.now() - (d.elapsed || 0), running: true });
  S.timeLeft = typeof d.timeLeft === 'number' ? d.timeLeft : TIMER.start;
  S.charges = { ...emptyCharges(), ...(d.charges || {}) };
  if (S.charges.petal) { S.charges.star = (S.charges.star || 0) + S.charges.petal; delete S.charges.petal; } // pre-Update-5 saves used "petal"
  // The variant is saved with the game; saves from before variants existed
  // (no variant field) default to Relaxed, the 2-in-3 majority.
  S.variant = d.variant === 'spicy' ? 'spicy' : 'relaxed';
  S.earnIdx = d.earnIdx || 0; S.armed = null; S.lowTonePlayed = S.timeLeft <= TIMER.lowSeconds;
  S.level = levelFor(S.placed) + 1; renderLevel();
  // A restored game is already past the tutorial (it closed mid-game), so the
  // timer runs from the moment play resumes.
  S.timerStarted = true;
  renderPowerups(); renderTimerBar();
  if (!S.tray.some(Boolean)) deal();
  renderScore(S.score); renderCombo(); setModeUI();
  S.gamesThisSession++;
  Analytics.log('game_restored', { mode: S.mode, score: S.score, placed: S.placed });
  checkGameOver();
}

function place(slot, r, c) {
  const piece = S.tray[slot];
  // Test-hook safety (and defence in depth for the drag path, which
  // already checks fits() via dropCell): a non-fitting placement, an
  // empty slot, or out-of-board coordinates return false instead of
  // throwing on S.board[r+dr] or silently overwriting filled cells.
  if (!piece || !fits(S.board, piece.shape, r, c)) return false;
  const sh = piece.shape;
  for (const [dr, dc] of sh.cells) { S.board[r + dr][c + dc] = piece.color; fx.placedFlash.push({ r: r + dr, c: c + dc, t: 0 }); fx.squash.push({ r: r + dr, c: c + dc, t: 0 }); }
  S.tray[slot] = null; S.placed++;
  let gained = placementPoints(sh.cells.length);
  const { rows, cols } = wouldClearNow();
  const lines = rows.length + cols.length;
  reactBloom(!lines ? 'place' : lines > 1 || S.combo ? 'combo' : 'clear');
  if (lines) {
    if (!Tutorial.active) recordSkinLines(lines);
    const linesBefore = S.lines;
    S.combo++; S.sinceClear = 0; S.maxCombo = Math.max(S.maxCombo, S.combo); S.lines += lines;
    const cells = new Set();
    rows.forEach((rr) => { for (let i = 0; i < N; i++) cells.add(rr * N + i); });
    cols.forEach((cc) => { for (let i = 0; i < N; i++) cells.add(i * N + cc); });
    let k = 0;
    for (const id of cells) {
      const rr = Math.floor(id / N), cc = id % N, col = S.board[rr][cc];
      fx.clearing.push({ r: rr, c: cc, color: col, t: -k * 0.012 });
      burst(L.bx + (cc + 0.5) * L.cell, L.by + (rr + 0.5) * L.cell, col, 7, true);
      S.board[rr][cc] = null; k++;
    }
    const pts = clearPoints(lines, cells.size, S.combo);
    gained += pts;
    // Timer: +6 s per line, +2 s per extra line on a multi-line clear, cap 150.
    const bonus = timeForClear(lines);
    S.timeLeft = Math.min(TIMER.cap, S.timeLeft + bonus);
    renderTimerBar();
    setBoardGlow('clear');
    if (lines >= 2) setBoardGlow('combo');
    // Power-ups: one charge per 3-line combo, plus one per 10-line milestone.
    let grants = lines >= 3 ? 1 : 0;
    for (let m = Math.floor(linesBefore / POWERUPS.linesMilestone) + 1; m <= Math.floor(S.lines / POWERUPS.linesMilestone); m++) grants++;
    for (let i = 0; i < grants; i++) grantCharge();
    // Board clear (the whole board emptied by this placement): its own
    // popup carries the moment, so the +pts popup is skipped here — it sits
    // on the placed piece, which can land right on the Board-clear lane
    // and the two texts print over each other (fix9-tut-powerup shot).
    const boardCleared = S.board.every((row) => row.every((v) => !v));
    const cx = L.bx + (c + sh.w / 2) * L.cell, cy = L.by + (r + sh.h / 2) * L.cell;
    if (!boardCleared) popup(`+${pts}`, cx, cy, '#ffffff', 30 + lines * 4);
    popup(`+${bonus}s`, L.w / 2, L.by - 4, '#7cf0c9', 22);
    // Narrow screens (fix13): the DOM banner moves to the free band at the
    // top of the board (#banner top:22% in the stylesheet), so the canvas
    // popup lanes shift down a tenth of a board — the banner then clears
    // every lane's full 50px rise, and the lanes keep their 0.20 spacing
    // so they still never pile on each other. Desktop keeps 0.30/0.50/0.70.
    const narrow = window.innerWidth <= 600;
    const lane = (f) => L.by + L.size * (narrow ? f + 0.10 : f);
    if (lines >= 2) popup(['', '', 'Double!', 'Triple!', 'Mega!', 'Bloom!'][Math.min(5, lines)], L.w / 2, lane(0.30), '#7cf0c9', 40, 0.12);
    // Combo banner: escalating words with rising pitch (visual juice only).
    if (S.combo >= 2) {
      const words = ['', '', 'Nice!', 'Great!', 'AMAZING!', 'INCREDIBLE!'];
      showBanner(words[Math.min(5, S.combo)], 900);
      popup(`Combo x${S.combo}`, L.w / 2, lane(0.50), '#ff7ab6', 34, 0.28);
      Sfx.combo(S.combo); Analytics.log('combo', { combo: S.combo });
    }
    // 4-line clear: jackpot-style burst (visual celebration, no reward).
    if (lines >= 4) { jackpotBurst(); showBanner('INCREDIBLE!', 1300); }
    Sfx.clear(lines, S.combo); Haptics.medium();
    fx.shake = 4 + lines * 3;
    Analytics.log('lines_cleared', { lines, combo: S.combo, pts });
    if (boardCleared) { gained += BOARD_CLEAR_BONUS; S.boardClearsGame++; store.boardClears = store.boardClears + 1; popup(`Board clear +${BOARD_CLEAR_BONUS}`, L.w / 2, lane(0.70), '#ffd166', 32, 0.44); Sfx.boardClear(); Analytics.log('board_clear', {}); }
  } else {
    Sfx.place(); Haptics.light();
    S.sinceClear++;
    if (S.sinceClear >= COMBO_GRACE) S.combo = 0;
  }
  S.score += gained;
  renderCombo();
  const sc = $('score'); sc.classList.add('bump'); setTimeout(() => sc.classList.remove('bump'), 120);
  if (S.score > modeBest()) renderBest(S.score);
  if (S.tray.every((p) => !p)) deal();
  Tutorial.onPlaced();
  // In-game level: levelFor(pieces placed) + 1, so the game starts at
  // Level 1 and levels up at 15, 30, ... pieces (max Level 11). Levelling
  // up adds +5 s and a celebration — same ramp for everyone, documented
  // in RULES_TEXT.
  const lvl = levelFor(S.placed) + 1;
  if (lvl !== S.level) {
    S.level = lvl;
    renderLevel();
    if (lvl > 1) {
      S.timeLeft = Math.min(TIMER.cap, S.timeLeft + TIMER.levelUpBonus);
      renderTimerBar();
      pendingLevel = `LEVEL ${lvl} UP!  +${TIMER.levelUpBonus}s`;
      syncLevelBanner();
      jackpotBurst();
      Sfx.levelUp(); Haptics.medium();
      Analytics.log('level_up', { level: lvl });
    }
  } else renderLevel();
  renderPowerups(); // keep the 10-line progress rings current after every placement
  checkGameOver();
  saveGame();
  return true;
}
function wouldClearNow() {
  const rows = [], cols = [];
  for (let i = 0; i < N; i++) { if (S.board[i].every(Boolean)) rows.push(i); if (S.board.every((row) => row[i])) cols.push(i); }
  return { rows, cols };
}

// ---------- Power-ups (earned only through play) ----------
function grantCharge() {
  if (totalCharges() >= POWERUPS.maxCharges) { Analytics.log('powerup_earn_blocked_full', {}); return false; }
  const type = POWERUPS.earnOrder[S.earnIdx % POWERUPS.earnOrder.length];
  S.earnIdx++;
  addCharge(type);
  renderPowerups();
  const def = POWERUPS.defs[type];
  Analytics.log('powerup_earned', { type, total: totalCharges() });
  // Earn moment: edge flash, icon flies from the cleared lines into its
  // slot with a sparkle trail, POWER-UP! banner, chime + haptics, slot burst.
  edgeFlash();
  Sfx.powerup(); Haptics.medium();
  reactBloom('power');
  showBanner('POWER-UP!', 1100);
  const slotBtn = document.querySelector(`#powerups .pu[data-pu="${type}"]`);
  const cx = L.bx + L.size / 2, cy = L.by + L.size / 2;
  const rect = cv.getBoundingClientRect();
  flyIcon(def.icon, rect.left + cx, rect.top + cy, slotBtn, () => {
    if (slotBtn) { slotBtn.classList.remove('burst'); void slotBtn.offsetWidth; slotBtn.classList.add('burst'); }
  });
  toast(`${def.name} earned!`);
  if (!localStorage.getItem('gb_powerup_tip')) {
    localStorage.setItem('gb_powerup_tip', '1');
    show('pu-first', true);
  }
  return true;
}
function renderPowerups() {
  // Ring + milestone text live in renderChargeRings (full ring while a
  // charge is held, milestone progress while the slot is empty). Charges
  // never expire, so there is no seconds text and no drain.
  document.querySelectorAll('#powerups .pu').forEach((b) => {
    const type = b.dataset.pu, n = S.charges[type] || 0;
    const countEl = b.querySelector('.pu-count');
    countEl.textContent = n;
    // No badge on an empty slot — four "0" badges are clutter.
    countEl.classList.toggle('hidden', n === 0);
    b.classList.toggle('empty', n === 0);
    b.classList.toggle('earned', n > 0);
    b.classList.toggle('armed', S.armed === type);
    b.disabled = n === 0 && S.armed !== type;
  });
  renderChargeRings();
  // The reserved slot stays in the layout whether armed or not (class
  // 'off' hides the chip via visibility, so the box keeps its size and the
  // board never moves). Never display:none here — that was the arm-crop.
  $('pu-target').classList.toggle('off', !S.armed);
  $('pu-mode').classList.toggle('hidden', S.armed !== 'sweep');
  $('pu-mode-row-btn').classList.toggle('on', S.sweepMode === 'row');
  $('pu-mode-col-btn').classList.toggle('on', S.sweepMode === 'col');
  $('pu-hint').textContent = S.armed === 'bomb' ? 'Tap a cell — 3x3 blast!'
    : S.armed === 'sweep' ? 'Tap a cell:'
    : '';
}
function armPowerup(type) {
  if (Tutorial.active) {
    // The power-up step's tap on the highlighted slot advances the
    // tutorial; no power-up ever fires during the walkthrough.
    if (Tutorial.current && Tutorial.current.spot === 'dock' && type === 'star') Tutorial.advanceFromDock();
    return;
  }
  if (!S.running || S.autoSaving) return;
  if (S.armed === type) return cancelArmed();
  if (!S.charges[type]) return;
  if (type === 'reshuffle') return applyReshuffle();
  if (type === 'star') return applyStar();
  S.armed = type;
  renderPowerups();
  // No toast here: the chip above the dock IS the armed descriptor — a
  // second dark pill on top of it was the collision Dylan saw.
}
function cancelArmed() { S.armed = null; renderPowerups(); }
function clearCellsWithFx(cells) {
  // Power-up clears: 10 points per cell, no combo multiplier, and they never
  // count toward earning more power-ups. No board-clear bonus either.
  let n = 0;
  for (const [r, c] of cells) {
    if (!S.board[r] || !S.board[r][c]) continue;
    const col = S.board[r][c];
    fx.clearing.push({ r, c, color: col, t: -n * 0.012 });
    burst(L.bx + (c + 0.5) * L.cell, L.by + (r + 0.5) * L.cell, col, 5, true);
    S.board[r][c] = null; n++;
  }
  if (n) {
    const pts = powerUpPoints(n);
    S.score += pts;
    renderScore(S.score); S.shownScore = S.score;
    popup(`+${pts}`, L.w / 2, L.by + L.size * 0.4, '#ffffff', 28);
    setBoardGlow('clear');
    Sfx.clear(1, 1); Haptics.medium();
  }
  return n;
}
// Bomb/Sweep clears without spending (shared by manual use and auto-save).
function bombClear(r, c) {
  const cells = [];
  for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
    const rr = r + dr, cc = c + dc;
    if (rr >= 0 && rr < N && cc >= 0 && cc < N) cells.push([rr, cc]);
  }
  // Explosion: shockwave ring + screen shake + star burst.
  const cx = L.bx + (c + 0.5) * L.cell, cy = L.by + (r + 0.5) * L.cell;
  fx.rings.push({ x: cx, y: cy, r: L.cell * 3.2, t: 0 });
  fx.shake = Math.max(fx.shake, 12);
  burst(cx, cy, '#ff8a1e', 16);
  return clearCellsWithFx(cells);
}
function sweepClear(axis, idx) {
  // Laser swipe across the chosen row or column.
  fx.beams.push({ axis, idx, t: 0 });
  const cells = [];
  if (axis === 'row') for (let cc = 0; cc < N; cc++) cells.push([idx, cc]);
  else for (let rr = 0; rr < N; rr++) cells.push([rr, idx]);
  return clearCellsWithFx(cells);
}
function applyBomb(r, c) {
  spendCharge('bomb'); cancelArmed();
  const n = bombClear(r, c);
  S.puUsed++; Analytics.log('powerup_used', { type: 'bomb', cells: n });
  saveGame(); checkGameOver();
}
function applySweep(r, c) {
  spendCharge('sweep'); cancelArmed();
  const n = sweepClear(S.sweepMode, S.sweepMode === 'row' ? r : c);
  S.puUsed++; Analytics.log('powerup_used', { type: 'sweep', mode: S.sweepMode, cells: n });
  saveGame(); checkGameOver();
}
function applyReshuffle() {
  spendCharge('reshuffle');
  fx.trayFlip = 1; // cards flip and deal (tray re-deals with a flip)
  deal(); // fair-deal tray rule applies to the new tray, same as always
  if (!S.tray.some(piece => piece?.helper)) toast('New tray dealt');
  S.puUsed++; Analytics.log('powerup_used', { type: 'reshuffle' });
  saveGame(); checkGameOver();
}
function applyStar() {
  spendCharge('star');
  // Clock icon flies into the timer bar with +15s.
  const btn = document.querySelector('#powerups .pu[data-pu="star"]');
  const r = btn ? btn.getBoundingClientRect() : { left: innerWidth / 2, top: innerHeight / 2 };
  flyIcon('clock', r.left + r.width / 2, r.top + r.height / 2, $('timerbar'));
  S.timeLeft = Math.min(TIMER.cap, S.timeLeft + POWERUPS.timeStarSeconds);
  renderTimerBar();
  popup(`+${POWERUPS.timeStarSeconds}s`, L.w / 2, L.by - 4, '#ffd166', 26);
  toast(`Time Star: +${POWERUPS.timeStarSeconds} seconds`);
  S.puUsed++; Analytics.log('powerup_used', { type: 'star', timeLeft: Math.round(S.timeLeft) });
  saveGame();
}

// ---------- Auto-save ----------
// When no tray piece fits and a charge is held, the game auto-uses one to
// save you BEFORE the game ends — Reshuffle first, then the Bomb on the
// 3x3 that makes the most room for a tray piece, then the Sweep on the
// fullest row or column. First choice that lets a piece fit wins. The choice
// is deterministic (fixed priority + fixed tie-breaks) and the same for
// everyone — never ads, spend or segment. Timeout auto-saves only with a
// Time Star (one charge, +15 s, "SAVED!" banner) — Bomb, Sweep and
// Reshuffle do not add time and never fire on timeout.
function trayFitsOn(board) { return S.tray.some((p) => p && fitsAnywhere(board, p.shape)); }
function countFitsOn(board) {
  let n = 0;
  for (const p of S.tray) {
    if (!p) continue;
    for (let r = 0; r <= N - p.shape.h; r++) for (let c = 0; c <= N - p.shape.w; c++) if (fits(board, p.shape, r, c)) n++;
  }
  return n;
}
function findBombSave() {
  let best = null;
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
    const b = S.board.map((row) => row.slice());
    let cleared = 0;
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      const rr = r + dr, cc = c + dc;
      if (rr >= 0 && rr < N && cc >= 0 && cc < N && b[rr][cc]) { b[rr][cc] = null; cleared++; }
    }
    if (!cleared) continue;
    const fitsN = countFitsOn(b);
    if (fitsN === 0) continue;
    if (!best || fitsN > best.fits || (fitsN === best.fits && cleared > best.cleared)) best = { r, c, fits: fitsN, cleared };
  }
  return best; // lowest r, then lowest c wins ties (scan order)
}
function findSweepSave() {
  let best = null;
  const consider = (axis, idx) => {
    const b = S.board.map((row) => row.slice());
    let full = 0;
    if (axis === 'row') { for (let cc = 0; cc < N; cc++) { if (b[idx][cc]) full++; b[idx][cc] = null; } }
    else { for (let rr = 0; rr < N; rr++) { if (b[rr][idx]) full++; b[rr][idx] = null; } }
    if (!full || !trayFitsOn(b)) return;
    if (!best || full > best.full) best = { axis, idx, full }; // rows first, then cols; earliest wins ties
  };
  for (let i = 0; i < N; i++) consider('row', i);
  for (let i = 0; i < N; i++) consider('col', i);
  return best;
}
// The save presentation: ~0.6 s freeze (timer + input pause), "SAVED!"
// banner, icon flies from its slot to the target, chime. The effect applies
// when the freeze ends. Caller owns S.autoSaving around the whole attempt.
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
async function presentSave(iconName, slotType, target, apply) {
  reactBloom('saved');
  showBanner('SAVED!', 1100);
  Sfx.powerup(); Haptics.medium();
  const slotBtn = document.querySelector(`#powerups .pu[data-pu="${slotType}"]`);
  const from = slotBtn ? slotBtn.getBoundingClientRect() : null;
  flyIcon(iconName, from ? from.left + from.width / 2 : innerWidth / 2, from ? from.top + from.height / 2 : innerHeight / 2, target);
  await sleepMs(600);
  apply();
}
async function tryAutoSaveNoFit() {
  Analytics.log('autosave_attempt', { cause: 'no_fit', charges: { ...S.charges } });
  // 1. Reshuffle first: a fresh tray may fit.
  if (S.charges.reshuffle > 0) {
    spendCharge('reshuffle');
    await presentSave('shuffle', 'reshuffle', { x: innerWidth / 2, y: innerHeight * 0.62 }, () => { fx.trayFlip = 1; deal(); });
    if (trayFitsOn(S.board)) { Analytics.log('autosave_saved', { type: 'reshuffle' }); saveGame(); return true; }
    // Spent, still stuck — fall through to Bomb.
  }
  // 2. Bomb on the 3x3 that makes the most room for a tray piece.
  if (S.charges.bomb > 0) {
    const target = findBombSave();
    if (target) {
      spendCharge('bomb');
      const rect = cv.getBoundingClientRect();
      await presentSave('bomb', 'bomb', { x: rect.left + L.bx + (target.c + 0.5) * L.cell, y: rect.top + L.by + (target.r + 0.5) * L.cell }, () => { bombClear(target.r, target.c); });
      Analytics.log('autosave_saved', { type: 'bomb', r: target.r, c: target.c });
      saveGame(); checkGameOver(); return true;
    }
  }
  // 3. Sweep the fullest row or column that lets a piece fit.
  if (S.charges.sweep > 0) {
    const target = findSweepSave();
    if (target) {
      spendCharge('sweep');
      const rect = cv.getBoundingClientRect();
      const tx = target.axis === 'row' ? rect.left + L.bx + L.size / 2 : rect.left + L.bx + (target.idx + 0.5) * L.cell;
      const ty = target.axis === 'row' ? rect.top + L.by + (target.idx + 0.5) * L.cell : rect.top + L.by + L.size / 2;
      await presentSave('eraser', 'sweep', { x: tx, y: ty }, () => { sweepClear(target.axis, target.idx); });
      Analytics.log('autosave_saved', { type: 'sweep', axis: target.axis, idx: target.idx });
      saveGame(); checkGameOver(); return true;
    }
  }
  Analytics.log('autosave_failed', { cause: 'no_fit' });
  return false;
}
function checkGameOver() {
  if (Tutorial.active) return; // the scripted walkthrough never ends early
  if (!S.running || S.autoSaving) return;
  const alive = S.tray.filter(Boolean);
  if (alive.some((p) => fitsAnywhere(S.board, p.shape))) return;
  // Last-chance save BEFORE the game ends.
  if (totalCharges() > 0) {
    S.autoSaving = true;
    tryAutoSaveNoFit().then((saved) => {
      S.autoSaving = false;
      if (!saved) endNoMoves();
    });
    return;
  }
  endNoMoves();
}
function endNoMoves() {
  S.running = false;
  setTimeout(() => onNoMoves('no-moves'), 450);
}

function onNoMoves(reason) {
  Sfx.over();
  if (Music.setUrgency) Music.setUrgency(false);
  // No revive any more (Dylan, Nov 12): game over is game over. The
  // end-of-game interstitial (1 in 3) runs inside finishGame, before the
  // game-over panel; the reason line is set on the panel there.
  finishGame(reason);
}
async function finishGame(reason) {
  clearSave();
  cancelArmed();
  // Completed games this session — the interstitial guard ("never after
  // the first game") counts FINISHED games, not started/restored ones:
  // an abandoned or restored first game must not unlock an ad after the
  // player's first completed game (Dec 9, 2026 review fix).
  S.gamesFinished++;
  if (Music.setUrgency) Music.setUrgency(false);
  const daily = S.mode === 'daily';
  // One-and-done (Dylan, Nov 12): finishing the daily marks today done, so
  // the title can never offer "Continue daily" again today — not for this
  // game, and not for a replay of it that is later quit mid-game.
  if (daily) store.markDailyDone(S.dateKey);
  const challenge = S.mode === 'challenge';
  const prevBest = modeBest(), isBest = S.score > prevBest;
  // Challenge games never touch the local bests: the deal is shared with
  // one opponent, not a random classic game, so the score belongs to the
  // challenge doc, not to the classic/daily bests.
  if (isBest && !challenge) { if (daily) store.setDailyBest(S.dateKey, S.score); else store.best = S.score; Sfx.best(); Analytics.log('new_high_score', { score: S.score, prev: prevBest, mode: S.mode }); }
  if (!daily && !challenge) store.pushHistory(S.score); // daily + challenge games never feed the comeback-helper history
  // Lifetime player XP: 10/line + 5/max combo + 25/game. Cosmetics only.
  const xpBefore = store.xp, lvlBefore = playerLevelFor(xpBefore);
  const gained = xpForGame(S.lines, S.maxCombo);
  store.xp = xpBefore + gained;
  store.games = store.games + 1;
  const lvlAfter = playerLevelFor(store.xp);
  const newRewards = rewardsForLevel(lvlAfter).filter((r) => !rewardsForLevel(lvlBefore).includes(r));
  Analytics.log('game_over', { mode: S.mode, score: S.score, lines: S.lines, max_combo: S.maxCombo, placed: S.placed, secs: Math.round((Date.now() - S.startedAt) / 1000), xp_gained: gained, player_level: lvlAfter });
  // Lifetime totals for the Stats screen (Update 4): games/XP/best live
  // above; these four had no lifetime counter until now.
  store.totalLines = store.totalLines + S.lines;
  store.totalPlaced = store.totalPlaced + S.placed;
  if (S.maxCombo > store.bestCombo) store.bestCombo = S.maxCombo;
  // Daily missions + streak (Update 4): fold this finished game in.
  // Rewards are stars and freezes ONLY — never points or charges.
  const mRes = recordMissionGame({ lines: S.lines, placed: S.placed, score: S.score, maxCombo: S.maxCombo, powerups: S.puUsed, boardClears: S.boardClearsGame, mode: S.mode });
  const sRes = recordStreakPlay();
  syncReminderSchedule(); // played today -> the closed-app reminder moves to tomorrow 10 AM
  if (mRes.completed.length || mRes.starsEarned) Analytics.log('missions_progress', { completed: mRes.completed, stars_earned: mRes.starsEarned, stars_today: mRes.starsToday, streak: sRes.current });
  renderOvScore(S.score); $('ov-best').textContent = modeBest(); $('ov-lines').textContent = S.lines; $('ov-combo').textContent = S.maxCombo;
  $('ov-new').classList.toggle('hidden', !isBest || challenge);
  // Challenge result line (the NEW BEST badge stays hidden for challenges —
  // the result is against one opponent, not a personal best).
  const ovCh = $('ov-challenge');
  if (challenge && ovCh) {
    const opp = S.challengeOpponent || 'your opponent';
    const oppScore = S.challengeOpponentScore;
    ovCh.textContent = oppScore == null
      ? `Waiting for ${opp} to play — your score: ${S.score}`
      : S.score > oppScore ? `You beat ${opp} ${S.score}–${oppScore}!`
      : S.score === oppScore ? `Tied with ${opp} at ${S.score}!`
      : `${opp} leads ${oppScore}–${S.score} — play again to beat them!`;
    ovCh.classList.remove('hidden');
  } else if (ovCh) ovCh.classList.add('hidden');
  $('ov-xp').textContent = `+${gained} XP  ·  Player Level ${lvlAfter}${newRewards.length ? ` — unlocked: ${newRewards.join(', ')}!` : ''}`;
  // Missions/streak line (Update 4): what this game just earned toward
  // today's missions, in plain words. Empty when nothing moved.
  const ovM = $('ov-missions');
  if (ovM) {
    const parts = [];
    for (const label of mRes.completed) parts.push(`★ Mission complete: ${label}`);
    if (mRes.allDone && mRes.completed.length) parts.push('All 3 done — bonus star!');
    if (sRes.milestoneFreeze) parts.push(`${sRes.current}-day streak — you earned a streak freeze!`);
    else if (!sRes.already && sRes.current > 1) parts.push(`${sRes.current}-day streak`);
    if (sRes.frozeUsed) parts.push('A streak freeze kept your streak alive');
    ovM.textContent = parts.join('  ·  ');
    ovM.classList.toggle('hidden', !parts.length);
  }
  renderBest(modeBest());
  $('over').querySelector('h2').textContent = daily ? 'Daily challenge over' : challenge ? 'Challenge over' : 'Game over';
  // Why the game ended (Dylan, Nov 12): the line used to live in the revive
  // overlay; it now sits on the game-over panel itself.
  const ovWhy = $('ov-why');
  if (ovWhy) ovWhy.textContent = reason === 'timeout' ? "Time's up!" : 'No space left!';
  // The date never goes in the heading — it sits in smaller text underneath.
  const ovDate = $('ov-date');
  if (daily) { ovDate.textContent = friendlyDate(S.dateKey); ovDate.classList.remove('hidden'); }
  else ovDate.classList.add('hidden');
  // Star rating, revealed one star at a time once the panel is up.
  const stars = (isBest || S.score >= 1000) ? 3 : S.score >= 400 ? 2 : 1;
  $('result-bloom').dataset.mood = isBest && !challenge ? 'best' : 'comfort';
  const showPanel = () => {
    document.querySelectorAll('#ov-stars span').forEach((s, i) => {
      s.classList.remove('lit');
      if (i < stars) setTimeout(() => s.classList.add('lit'), 250 + i * 350);
    });
    // A final placement can level up without ever returning to the board.
    $('ov-level').textContent = pendingLevel;
    $('ov-level').classList.toggle('hidden', !pendingLevel);
    show('over', true);
  };
  // Cloud submits run BEFORE the ad (same as the old Play-again flow,
  // where finishGame completed before any ad could appear): a player who
  // force-quits during the interstitial must not lose the submit.
  // Accounts (Update 3): merge this game's progress into the cloud player
  // doc when signed in. Guests: no-op — nothing leaves the device.
  Accounts.recordGame().catch(() => {});
  // Leaderboards (Update 3, batch 2): daily games go to the daily board,
  // classic games to the weekly board. Best-only, validated, signed-in
  // only — guests: no-op, nothing leaves the device. Challenge games never
  // submit to the boards (their deal is shared with one opponent).
  if (!challenge) {
    const board = S.mode === 'daily' ? 'daily' : 'weekly';
    Leaderboards.submitScore({ board, score: S.score, lines: S.lines, maxCombo: S.maxCombo }).catch(() => {});
  }
  // Challenges (Update 3, batch 3): best-only submit to the challenge doc.
  if (challenge && S.challengeId) Challenges.submitChallengeScore(S.challengeId, S.score).catch(() => {});
  // End-of-game interstitial (Dylan, Nov 12): 1 in 3 games, picked by a
  // random roll — never tied to score, performance or any player state.
  // Never after the first game of a session, at least 2 minutes since the
  // last one. Timeout-guarded (10 s) so a hung ad can never trap the
  // player: the game-over panel always appears.
  await Promise.race([Ads.maybeInterstitialAtGameEnd(S.gamesFinished), sleepMs(10000)]);
  // A new best gets its own beat: the badge pops over the board first (the
  // same medallion as the panel badge), then the panel opens with the badge
  // inside it. Showing both at once stacks two badges on top of each other
  // — that was the doubled-badge look in the game-over screenshot.
  // Challenges skip the badge beat (no NEW BEST for a challenge game).
  if (isBest && !challenge) { reactBloom('best'); jackpotBurst(); showBestBadge(1500); setTimeout(showPanel, 1500); }
  else showPanel();
  if (lvlAfter > lvlBefore) showBanner(`PLAYER LEVEL ${lvlAfter}!`, 1600);
  renderPlayerCard();
}

// ---------- Input ----------
function slotAt(x, y) {
  if (y < L.trayY - 10 || y > L.trayY + L.trayH + 20) return -1;
  const i = Math.floor((x - L.trayX) / L.slotW);
  return (i < 0 || i > 2) ? -1 : (S.tray[i] ? i : -1);
}
cv.addEventListener('pointerdown', (e) => {
  Sfx.unlock();
  if (!S.running || drag || S.autoSaving) return;
  const rect = cv.getBoundingClientRect(), x = e.clientX - rect.left, y = e.clientY - rect.top;
  if (Tutorial.active) {
    // Scripted tutorial: only the expected slot can be picked up; the
    // power-up step takes no drags at all.
    const st = Tutorial.current;
    if (!st || st.slot == null || slotAt(x, y) !== st.slot) return;
  }
  // A power-up is armed: this tap targets the board instead of dragging.
  if (S.armed) {
    const c = Math.floor((x - L.bx) / L.cell), r = Math.floor((y - L.by) / L.cell);
    if (r < 0 || r >= N || c < 0 || c >= N) { /* tap outside the board while armed: nothing — the chip already says what to do. */ return; }
    if (S.armed === 'bomb') applyBomb(r, c);
    else if (S.armed === 'sweep') applySweep(r, c);
    return;
  }
  const i = slotAt(x, y); if (i < 0) return;
  const lift = e.pointerType === 'mouse' ? 0 : L.cell * 1.8; // keep the piece visible above the finger
  // Pick up at the piece's resting tray size, then ease to full board-cell
  // size while dragging (a slight smooth grow, never a pop).
  const startScale = trayCellFor(S.tray[i].shape) / L.cell;
  drag = { slot: i, piece: S.tray[i], x, y: y - lift, lift, id: e.pointerId, scale: startScale, startScale };
  cv.setPointerCapture(e.pointerId);
  Sfx.pick();
});
cv.addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  const rect = cv.getBoundingClientRect();
  drag.x = e.clientX - rect.left; drag.y = e.clientY - rect.top - drag.lift;
});
function endDrag(e) {
  if (!drag || e.pointerId !== drag.id) return;
  const d = dropCell(), slot = drag.slot;
  drag = null;
  if (d && d.ok && (!Tutorial.active || Tutorial.acceptsDrop(slot, d.r, d.c))) place(slot, d.r, d.c); else Sfx.invalid();
}
cv.addEventListener('pointerup', endDrag);
cv.addEventListener('pointercancel', endDrag);

// ---------- UI wiring ----------
const openers = new Map();
function show(id, on) {
  const layer = $(id);
  if (layer.classList.contains('show') === on) return;
  // The earned banner gets a reserved space inside the first-use card.
  if (id === 'pu-first') {
    if (on) layer.querySelector('.pu-first-star').append($('banner'));
    else $('edge-flash').before($('banner'));
  }
  layer.classList.toggle('show', on);
  const x = layer.querySelector('.panel-x');
  if (!x) return;
  if (on) {
    openers.set(id, document.activeElement);
    layer.querySelector('.sheet-body').scrollTop = 0;
    x.focus({ preventScroll: true });
  } else {
    openers.get(id)?.focus({ preventScroll: true });
    openers.delete(id);
  }
}
for (const [id, action] of Object.entries({ menu: 'btn-resume', over: 'btn-home', invite: 'btn-invite-decline', 'pu-first': 'btn-pu-first' })) {
  $('x-' + id).onclick = () => $(action).click();
}
document.addEventListener('keydown', e => {
  const sheet = [...document.querySelectorAll('.overlay.show [role="dialog"]')].at(-1);
  if (!sheet || $('ad').classList.contains('show')) return;
  if (e.key === 'Escape') sheet.querySelector('.panel-x').click();
  if (e.key !== 'Tab') return;
  const items = [...sheet.querySelectorAll('button:enabled,input:enabled,a[href]')].filter(el => el.getClientRects().length);
  if (!sheet.contains(document.activeElement) || document.activeElement === (e.shiftKey ? items.at(0) : items[0])) {
    e.preventDefault();
    (e.shiftKey ? items.at(-1) : items[0]).focus();
  }
});
document.title = APP_NAME;
// Wordmark is inline SVG text (fix13): set the <text> content from the
// brand name — the old code wrote Clear<span>bloom</span> into the .logo
// div, which would destroy the svg. The text stays centred (middle anchor).
const logoEl = $('title').querySelector('.logo');
const logoText = logoEl && logoEl.querySelector('text');
if (logoText) { logoText.textContent = APP_NAME; logoEl.setAttribute('aria-label', APP_NAME); }
// Friendly daily date for the player ("Nov 11", never the 2026-11-11 key).
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function friendlyDate(key) { const [, m, d] = key.split('-'); return `${MONTHS[+m - 1]} ${+d}`; }
function refreshTitle() {
  $('title-best').textContent = store.best; $('title-daily-best').textContent = store.dailyBest(localDateKey());
  $('daily-date').textContent = friendlyDate(localDateKey());
  const sv = resumableSave();
  $('btn-play').textContent = sv ? (sv.mode === 'daily' ? '▶ Continue daily' : '▶ Continue') : 'Play';
  $('btn-new').classList.toggle('hidden', !sv);
  const mSum = missionsTodaySummary();
  const mLabel = $('missions-btn-label');
  if (mLabel) mLabel.textContent = mSum.doneCount >= 3 ? '★ Missions — done!' : `★ Missions — ${mSum.doneCount} of 3`;
  renderPlayerCard();
  refreshRankChip();
}

// ---- "Your rank" teaser chip (Update 3, #5) ----
// Always renders instantly from the deterministic sample board (pure, no
// network) so the title never waits on anything. Signed-in players get a
// live upgrade in the background when the daily fetch resolves with a
// rank; anything else (offline, no index, outside the top 50) leaves the
// honest sample text in place. The chip never claims a live rank it
// doesn't have, and never presents sample ranks as real.
let rankChipSeq = 0, rankChipInit = false;
function refreshRankChip() {
  const chip = $('rank-chip'), main = $('rank-chip-main'), sub = $('rank-chip-sub');
  if (!chip || !main || !sub) return Promise.resolve();
  const seq = ++rankChipSeq;
  const fmt = (n) => Number(n || 0).toLocaleString('en-US');
  const dailyBest = store.dailyBest(localDateKey());
  const classicBest = store.best;
  const setChip = (mainText, subText, { live = false, top1 = false } = {}) => {
    if (rankChipInit && main.textContent !== mainText) {
      chip.classList.remove('pop'); void chip.offsetWidth; chip.classList.add('pop');
    }
    rankChipInit = true;
    main.textContent = mainText;
    sub.textContent = subText;
    chip.dataset.live = live ? '1' : '0';
    chip.classList.toggle('top1', top1);
  };
  if (dailyBest > 0) {
    const rank = sampleRank('daily', 'global', boardKey('daily'), dailyBest);
    if (rank) {
      setChip(rank === 1 ? "You'd be #1 today!" : `You'd be #${rank} today`, `Daily best ${fmt(dailyBest)} · Sample board`, { top1: rank === 1 });
    } else {
      setChip('Outside the top 10 — keep playing!', `Daily best ${fmt(dailyBest)} · Sample board`);
    }
  } else if (classicBest > 0) {
    setChip('Play to claim your rank!', `Classic best ${fmt(classicBest)} · play today's daily to rank it`);
  } else {
    setChip('Play to claim your rank!', 'Your first score lands here');
  }
  if (!Accounts.signedIn) return Promise.resolve();
  return Leaderboards.fetchBoard({ board: 'daily', scope: 'global' }).then((res) => {
    if (seq !== rankChipSeq || !res || !res.ok) return;
    const best = store.dailyBest(localDateKey());
    if (best <= 0) return; // daily best changed underneath us; refreshTitle will re-render
    if (res.ownRank) {
      setChip(res.ownRank === 1 ? "You're #1 today!" : `You're #${res.ownRank} today!`, `Daily best ${fmt(best)} · Live board`, { live: true, top1: res.ownRank === 1 });
    } else if (res.entries && res.entries.length) {
      setChip('Outside the top 50 — keep playing!', `Daily best ${fmt(best)} · Live board`, { live: true });
    }
  }).catch(() => {});
}
// 3D icons: every [data-icon] <img> gets its pre-rendered sprite URL.
function initIcons() {
  document.querySelectorAll('img[data-icon]').forEach((img) => { img.src = Sprites.iconURL(img.dataset.icon); });
}
refreshTitle(); renderBest(store.best);
maybeDailyReminder();
// NOTE: the app build's closed-app reminder re-arm (syncReminderSchedule)
// is called in the startup block at the bottom of this file — it depends on
// consts declared in the reminder section below, so calling it here would
// hit their TDZ and silently schedule nothing (caught Dec 9, 2026).
let sessionLogged = false;
function leaveTitle() { Sfx.unlock(); show('title', false); if (!sessionLogged) { sessionLogged = true; Analytics.log('session_start', { ua_mobile: /Mobi/.test(navigator.userAgent) }); } }
$('btn-play').onclick = () => { leaveTitle(); const sv = resumableSave(); if (sv) restoreGame(sv); else startGame('classic'); };
$('btn-new').onclick = () => { const sv = readSave(); if (sv) Analytics.log('game_abandon', { score: sv.score, mode: sv.mode }); clearSave(); leaveTitle(); startGame('classic'); };
$('btn-daily').onclick = () => { const sv = readSave(); if (sv) Analytics.log('game_abandon', { score: sv.score, mode: sv.mode }); clearSave(); leaveTitle(); startGame('daily', localDateKey()); };
// Settings
const syncSettings = () => {
  $('set-music').checked = Music.on; $('set-sfx').checked = !Sfx.muted;
  // Vibration (§1.3): capability-gate. No vibration path on this device
  // (e.g. iOS Safari web: no navigator.vibrate, no plugin) -> the toggle is
  // disabled, shows the effective (off) state, and says why — never a live
  // switch connected to nothing.
  const hap = $('set-haptics'), hapNote = $('set-haptics-note'), hapRow = hap.closest('.toggle');
  const hapOk = Haptics.supported;
  hap.disabled = !hapOk;
  hap.checked = hapOk && Haptics.enabled;
  if (hapRow) hapRow.classList.toggle('unavailable', !hapOk);
  if (hapNote) hapNote.textContent = hapOk
    ? 'Buzzes when you place pieces and clear lines.'
    : 'Not available on this device — this browser has no vibration support.';
  // Reduce motion (§1.4): checkbox = the force flag only. OFF follows the OS.
  $('set-motion').checked = motionForced();
  const motNote = $('set-motion-note');
  if (motNote) motNote.textContent = 'On: always reduce motion in Clearbloom. Off: follow your device\'s reduce-motion setting.'
    + (osReducedMotion() ? ' Your device setting is on right now, so motion is reduced either way.' : '');
  $('set-reminder').checked = reminderOn();
  // Reminder copy is platform-true (§1.5): the app build schedules with
  // the OS and reaches a closed app; web is in-game only for now.
  const remTitle = $('set-reminder-title'), remNote = $('set-reminder-note');
  if (Reminders.supported) {
    if (remTitle) remTitle.textContent = 'Daily reminder';
    if (remNote) remNote.textContent = 'Reminds you at 10 AM on a day you haven\'t played yet — even when Clearbloom is closed.';
  } else {
    if (remTitle) remTitle.textContent = 'In-game daily reminder';
    if (remNote) remNote.textContent = 'You\'ll only see it when you open Clearbloom that day (9 AM–9 PM). It can\'t reach a closed app.';
  }
  syncSoundBtn();
};
// Master sound switch on the title screen: shows the real mute state (a
// player who once turned sound off stays off — this makes it visible and
// one-tap fixable instead of silent with no clue). Toggles music + SFX
// together; Settings keeps the separate toggles.
const soundOn = () => Music.on && !Sfx.muted;
function syncSoundBtn() { const img = $('sound-img'); if (!img) return; img.src = Sprites.iconURL(soundOn() ? 'sound' : 'mute'); $('btn-sound').setAttribute('aria-label', soundOn() ? 'Sound on — tap to mute' : 'Sound off — tap to unmute'); }
$('btn-sound').onclick = () => { const on = !soundOn(); Music.set(on); Sfx.setOn(on); syncSoundBtn(); };
$('btn-title-settings').onclick = () => { syncSettings(); show('settings', true); };
$('set-music').onchange = (e) => Music.set(e.target.checked);
$('set-sfx').onchange = (e) => Sfx.setOn(e.target.checked);
$('set-haptics').onchange = (e) => { if (!Haptics.supported) { e.target.checked = false; return; } Haptics.set(e.target.checked); if (e.target.checked) Haptics.light(); };
$('set-motion').onchange = (e) => { localStorage.setItem('gb_motion', e.target.checked ? '1' : '0'); applyMotionClass(); syncSettings(); };
function applyMotionClass() { document.body.classList.toggle('reduced-motion', reducedMotion()); }
// Follow the OS live: if the device setting flips while the game is open and
// the toggle is OFF (follow-OS), the root class must track it.
try { matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', () => { applyMotionClass(); }); } catch {}
$('btn-set-close').onclick = () => show('settings', false);
// "How the game works" (Settings): renders RULES_TEXT verbatim from
// difficulty.js — the text lives in exactly one place, so the screen
// can never drift from the rules the code enforces.
$('btn-rules').onclick = () => {
  const list = $('rules-list');
  if (list) list.innerHTML = RULES_TEXT.map((t) => `<p class="small">${escapeHtml(t)}</p>`).join('');
  show('settings', false);
  show('rules', true);
};
$('btn-rules-close').onclick = () => show('rules', false);
$('btn-pu-first').onclick = () => show('pu-first', false);
$('btn-tut-again').onclick = () => { show('settings', false); localStorage.removeItem('gb_tut_done'); if (S.running) Tutorial.start(); else { leaveTitle(); startGame('classic'); } };

// ---- Daily missions + stats (Update 4) ----
function statsSnapshot() {
  const p = playerProgress(store.xp);
  const sv = streakView();
  const mSum = missionsTodaySummary();
  return {
    games: store.games, totalLines: store.totalLines, totalPlaced: store.totalPlaced,
    best: store.best, bestCombo: store.bestCombo, boardClears: store.boardClears,
    xp: store.xp, level: p.level,
    streak: sv.current, bestStreak: sv.best, freezes: sv.freezes,
    stars: totalMissionStars(), missionsCompleted: mSum.totalCompleted,
  };
}
function openMissions() {
  const mSum = missionsTodaySummary();
  $('missions-stars').textContent = `★ ${mSum.totalStars} mission stars · ${mSum.starsToday} earned today`;
  $('missions-list').innerHTML = mSum.list.map((m) => `
    <div class="mission-row${m.done ? ' done' : ''}">
      <div class="mission-info">
        <div class="mission-label">${m.label}</div>
        <div class="mission-bar"><div class="xp-pill"><div style="width:${m.target ? Math.round((m.progress / m.target) * 100) : 0}%"></div></div><span class="mission-count">${m.progress}/${m.target}</span></div>
      </div>
      <span class="mission-star${m.done ? ' on' : ''}">★</span>
    </div>`).join('');
  const sv = streakView();
  $('missions-streak').textContent = sv.current > 0
    ? `Your streak: ${sv.current} day${sv.current > 1 ? 's' : ''} · Best: ${sv.best}${sv.freezes ? ` · ${sv.freezes} freeze${sv.freezes > 1 ? 's' : ''} saved` : ''}. A freeze covers a missed day, all by itself.`
    : 'Play a game today to start a streak. Play 7 days in a row to earn a streak freeze.';
  show('missions', true);
}
function openStats() {
  const s = statsSnapshot();
  const rows = [
    ['Games played', s.games],
    ['Lines cleared', s.totalLines],
    ['Pieces placed', s.totalPlaced],
    ['Best score', s.best],
    ['Best combo', `x${s.bestCombo}`],
    ['Boards cleared', s.boardClears],
    ['Player level', `${s.level} · ${s.xp} XP`],
    ['Play streak', s.streak ? `${s.streak} day${s.streak > 1 ? 's' : ''}` : 'Not started'],
    ['Best streak', `${s.bestStreak} day${s.bestStreak === 1 ? '' : 's'}`],
    ['Mission stars', `★ ${s.stars}`],
    ['Missions completed', s.missionsCompleted],
  ];
  $('stats-list').innerHTML = rows.map(([k, v]) => `<div class="stat-row"><span class="stat-label">${k}</span><span class="stat-value">${v}</span></div>`).join('');
  show('stats', true);
}
$('btn-missions').onclick = () => { Sfx.unlock(); openMissions(); };
$('btn-missions-close').onclick = () => show('missions', false);
$('btn-stats').onclick = () => { show('missions', false); openStats(); };
$('btn-stats-close').onclick = () => show('stats', false);

// ---- Daily reminder (Update 4, Settings toggle, default OFF) ----
// Two mechanisms, one toggle, copy that matches the platform (Make It
// Real §1.5; closed-app build-out Dec 9, 2026 at Dylan's direction):
//  - App build: @capacitor/local-notifications holds a scheduled
//    notification with the OS, so it fires at 10 AM even when Clearbloom
//    is fully closed. syncReminderSchedule() re-arms it on every open and
//    after every finished game (next 10 AM on an unplayed day).
//  - Web: no plugin and no push server yet, so the reminder stays
//    in-game only and the label says so. Quiet hours: the in-app web
//    reminder is never shown from 9 PM to 9 AM local.
const REMINDER_BODY = 'Your daily missions are waiting — come keep your streak blooming!';
function reminderOn() { return localStorage.getItem('gb_reminder') === '1'; }
async function syncReminderSchedule() {
  if (!Reminders.supported) return null;
  if (!reminderOn()) { await Reminders.cancel(); return null; }
  return Reminders.arm({ title: APP_NAME, body: REMINDER_BODY, playedToday: streakView().last === localDateKey() });
}
$('set-reminder').onchange = async (e) => {
  if (!e.target.checked) { localStorage.setItem('gb_reminder', '0'); await Reminders.cancel(); return; }
  // App build: OS-scheduled closed-app reminder via the plugin.
  if (Reminders.supported) {
    localStorage.setItem('gb_reminder', '1');
    let p = await Reminders.permission();
    if (p !== 'granted') p = await Reminders.requestPermission();
    if (p !== 'granted') { localStorage.setItem('gb_reminder', '0'); e.target.checked = false; toast('Reminders are blocked on this device — the toggle is off.'); return; }
    await syncReminderSchedule();
    return;
  }
  // Web: in-app reminder only (label says so).
  localStorage.setItem('gb_reminder', '1');
  if (!('Notification' in window)) { localStorage.setItem('gb_reminder', '0'); e.target.checked = false; toast('This device cannot show reminders — sorry!'); return; }
  if (Notification.permission === 'default') {
    Notification.requestPermission().then((p) => {
      if (p !== 'granted') { localStorage.setItem('gb_reminder', '0'); $('set-reminder').checked = false; toast('Reminders are blocked on this device — the toggle is off.'); }
    }).catch(() => {});
  } else if (Notification.permission === 'denied') {
    localStorage.setItem('gb_reminder', '0'); e.target.checked = false;
    toast('Reminders are blocked on this device — the toggle is off.');
  }
};
function maybeDailyReminder() {
  try {
    if (Reminders.supported) return; // app build: the OS schedule is the reminder
    if (!reminderOn() || !('Notification' in window) || Notification.permission !== 'granted') return;
    const hour = new Date().getHours();
    if (hour < 9 || hour >= 21) return; // quiet hours: 9 PM – 9 AM local
    const today = localDateKey();
    if (localStorage.getItem('gb_reminder_day') === today) return; // at most once a day
    if (streakView().last === today) return; // already played today
    localStorage.setItem('gb_reminder_day', today);
    new Notification(APP_NAME, { body: 'Your daily missions are waiting — come keep your streak blooming!' });
  } catch {}
}

// ---- Friends — account & sign-in (Update 3) ----
// Guests play everything except social; sign-in is optional and never
// required to play. Safe to call before Accounts.init() resolves.
let socialUid;
function refreshAccountUI() {
  const st = Accounts.debugState();
  const nameEl = $('acct-name'), subEl = $('acct-sub'), codeEl = $('acct-code');
  if (nameEl) nameEl.textContent = st.displayName;
  if (subEl) subEl.textContent = st.signedIn
    ? (st.provider === 'google' ? 'Signed in with Google'
       : st.provider === 'facebook' ? 'Signed in with Facebook'
       : st.provider === 'email' ? 'Signed in with email'
       : 'Signed in with a private profile')
    : 'Progress saved on this device only';
  if (codeEl) codeEl.textContent = st.friendCode || '------';
  const input = $('acct-name-input');
  if (input && document.activeElement !== input) input.value = st.displayName === 'Guest' ? '' : st.displayName;
  const hide = $('set-hide-global');
  if (hide) hide.checked = st.hideFromGlobal;
  const cfg = st.configured;
  const setBtn = (id, enabled, title) => { const b = $(id); if (!b) return; b.disabled = !enabled; if (title !== undefined) b.title = title; };
  setBtn('btn-sign-google', cfg && !st.signedIn, cfg ? '' : "Sign-in isn't set up yet — keep playing as a guest");
  // Each provider button speaks only for itself. A guest sees both
  // choices; a Google/Facebook player sees only their own disabled
  // confirmation; email/private sessions see neither provider button
  // (the signed-in line + Sign out carry that state). Relabelling both
  // buttons to the current provider produced two identical buttons
  // after Facebook sign-in (Dylan's live screenshot, Dec 10, 2026).
  const gBtn = $('btn-sign-google');
  if (gBtn) {
    gBtn.textContent = st.signedIn && st.provider === 'google'
      ? 'Signed in with Google ✓'
      : 'Sign in with Google';
    gBtn.classList.toggle('hidden', st.signedIn && st.provider !== 'google');
  }
  // Persistent proof of which account is signed in: the provider email
  // (display-only — never written to Firestore). Hidden for guests and
  // for anonymous/private sessions, which have no email.
  const signedInEl = $('acct-signed-in');
  if (signedInEl) {
    const line = st.signedIn && st.email
      ? (st.provider === 'google' ? `Signed in with Google as ${st.email}`
        : st.provider === 'facebook' ? `Signed in with Facebook as ${st.email}`
        : st.provider === 'email' ? `Signed in with email as ${st.email}`
        : `Signed in as ${st.email}`)
      : '';
    signedInEl.textContent = line;
    signedInEl.classList.toggle('hidden', !line);
  }
  // Facebook sign-in is live (provider enabled in the console, Nov 26,
  // 2026): same rule as the Google button — enabled for a guest whenever
  // sign-in is configured, disabled while signed in.
  setBtn('btn-sign-facebook', cfg && !st.signedIn, cfg ? '' : "Sign-in isn't set up yet — keep playing as a guest");
  const fBtn = $('btn-sign-facebook');
  if (fBtn) {
    fBtn.textContent = st.signedIn && st.provider === 'facebook'
      ? 'Signed in with Facebook ✓'
      : 'Sign in with Facebook';
    fBtn.classList.toggle('hidden', st.signedIn && st.provider !== 'facebook');
  }
  // The guest dependency note must not survive sign-in. Clear only that
  // exact stale sentence, in both friend-add surfaces; real validation,
  // status, and error messages stay untouched.
  if (st.signedIn) {
    const stale = 'Sign in to add friends — friends are saved to your account.';
    for (const id of ['acct-friend-add-msg', 'friend-add-msg']) {
      const el = $(id);
      if (el && el.textContent === stale) el.textContent = '';
    }
  }
  // Email form: a signed-in player doesn't need it (the Sign out button
  // takes its place); its buttons follow the same configured rule.
  const emailBlock = $('acct-email');
  if (emailBlock) emailBlock.classList.toggle('hidden', st.signedIn);
  setBtn('btn-sign-email', cfg && !st.signedIn, cfg ? '' : "Sign-in isn't set up yet — keep playing as a guest");
  setBtn('btn-signup-email', cfg && !st.signedIn, cfg ? '' : "Sign-in isn't set up yet — keep playing as a guest");
  const out = $('btn-sign-out');
  if (out) out.classList.toggle('hidden', !st.signedIn);
  // Title-screen sign-in state (Firebase updateUI pattern): when signed
  // in, a small avatar + first-name chip; when signed out, an explicit
  // Sign in button. A greyed-out button alone is never the only state.
  const chip = $('acct-chip'), chipInitial = $('acct-chip-initial'), chipName = $('acct-chip-name');
  if (chip) {
    chip.classList.toggle('hidden', !st.signedIn);
    if (st.signedIn) {
      renderAvatarEl(chipInitial, st.displayName, Accounts.sessionPhotoURL);
      if (chipName) chipName.textContent = String(st.displayName || '').split(/\s+/)[0] || st.displayName;
    }
  }
  const ownAvatar = $('acct-own-avatar');
  if (ownAvatar) {
    ownAvatar.classList.toggle('hidden', !st.signedIn);
    if (st.signedIn) renderAvatarEl(ownAvatar, st.displayName, Accounts.sessionPhotoURL);
  }
  const titleSignIn = $('btn-title-signin');
  if (titleSignIn) titleSignIn.classList.toggle('hidden', st.signedIn || !cfg);
  // Invites are signed-in only — a guest has no personal link, so they
  // never meet a broken invite button. Facebook wording stays honest:
  // there is no friend picker and Clearbloom never sees a friend list;
  // the player sends their own link to whoever they choose.
  const inviteBlock = $('acct-invite');
  if (inviteBlock) {
    inviteBlock.classList.toggle('hidden', !st.signedIn);
    const fb = st.provider === 'facebook';
    const inviteBtn = $('btn-invite-friends');
    if (inviteBtn) inviteBtn.textContent = fb ? 'Invite Facebook friends' : 'Invite friends';
    const inviteNote = $('acct-invite-note');
    if (inviteNote) inviteNote.textContent = fb
      ? "Facebook doesn't give Clearbloom your friend list, so you pick who gets your personal link — Messenger, Facebook, texts, anywhere. They can play on the web right away, then sign in and add you."
      : 'Send your personal link and you pick who gets it. They can play on the web right away, then sign in and add you.';
  }
  const msg = $('acct-msg');
  if (msg && !msg.dataset.sticky) { msg.textContent = ''; msg.classList.remove('error'); }
  if (socialUid !== Accounts.uid) {
    socialUid = Accounts.uid;
    if ($('account').classList.contains('show')) {
      hideFriendPreview($('acct-friend-preview'));
      renderFriendList($('acct-friend-list'));
      renderFriendRequests();
      loadHeadToHead(true);
    }
  }
  refreshRankChip(); // sign-in state changes which rank path the chip uses
}
// First letter of a display name, for avatar circles. '?' when empty.
function initialOf(name) {
  const c = String(name || '').trim()[0];
  return c ? c.toUpperCase() : '?';
}
// Initials always render underneath. A photo is only an overlay; if the
// provider image fails, the capture-phase error handler removes the img
// and the initial remains — never a broken-image icon.
document.addEventListener('error', (e) => {
  if (e.target?.classList?.contains('avatar-photo')) e.target.remove();
}, true);
function avatarPhotoImg(url) {
  const img = document.createElement('img');
  img.className = 'avatar-photo'; img.alt = ''; img.referrerPolicy = 'no-referrer'; img.src = url;
  return img;
}
function renderAvatarEl(el, name, sessionURL) {
  if (!el) return;
  el.textContent = initialOf(name);
  const safe = safeSessionPhotoURL(sessionURL);
  if (safe) el.appendChild(avatarPhotoImg(safe));
}
function avatarHTML(name, sharedURL) {
  const safe = safeSharedPhotoURL(sharedURL);
  return `<span class="friend-avatar" aria-hidden="true">${escapeHtml(initialOf(name))}${safe ? `<img class="avatar-photo" alt="" referrerpolicy="no-referrer" src="${escapeHtml(safe)}">` : ''}</span>`;
}
function acctMsg(text, isError) {
  const msg = $('acct-msg');
  if (!msg) return;
  msg.textContent = text || '';
  msg.classList.toggle('error', !!isError);
  if (text) { msg.dataset.sticky = '1'; } else { delete msg.dataset.sticky; }
}
function openAccount() {
  refreshAccountUI();
  acctMsg('');
  renderFriendList($('acct-friend-list'));
  renderFriendRequests();
  loadHeadToHead(true);
  // Guests are told plainly why adding friends needs sign-in (friends
  // are saved to the account) instead of meeting a bare "sign in" on
  // submit — the Dayzle rule: say the dependency up front.
  if (!Accounts.signedIn) {
    const addMsg = $('acct-friend-add-msg');
    if (addMsg) addMsg.textContent = 'Sign in to add friends — friends are saved to your account.';
  }
  // A redirect sign-in (iOS) that failed on the way back says so here
  // instead of failing silently — the player lands back in this panel.
  const st = Accounts.debugState();
  if (st.redirectError) acctMsg(authErrorMessage(st.redirectError), true);
  show('account', true);
}
$('btn-account').onclick = openAccount;
// Title-screen Sign in: opens the Friends panel, where every sign-in
// option lives at the top (Google, Facebook, email) — one flow, instead
// of jumping straight into Google sign-in from the title.
$('btn-title-signin').onclick = () => { openAccount(); };
$('btn-set-account').onclick = () => { show('settings', false); openAccount(); };
$('btn-acct-x').onclick = () => show('account', false);
// Save is the one clear path to play without an account (Dylan, Nov 12):
// it saves the typed name to the guest profile and closes the panel so
// the player is back in the game — no separate "play signed in with no
// account" button, no jargon. Anonymous sign-in still exists in code
// (Accounts.signInAnonymous + the __gb hook) but has no button; the
// sign-ins shown are Google, Facebook and email.
$('btn-name-save').onclick = () => {
  const input = $('acct-name-input');
  const res = Accounts.setDisplayName(input ? input.value : '');
  if (res.ok) { toast('Name saved'); refreshAccountUI(); show('account', false); }
  else acctMsg(Accounts.nameRejectMessage(res.reason), true);
};
// iOS keyboard Return must save too — before this fix it did nothing,
// so a player who typed their name and hit Return saw no save at all.
$('acct-name-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); $('btn-name-save').click(); }
});
$('btn-copy-code').onclick = async () => {
  const code = Accounts.friendCode;
  if (!code) return;
  try {
    await navigator.clipboard.writeText(code);
    toast('Friend code copied');
  } catch {
    acctMsg('Your friend code: ' + code, false);
  }
};
// ---- Friend invites (Dec 10, 2026) ----
// One personal link, three player-chosen routes, nothing automatic:
// the device share sheet where it exists (Messenger / Facebook / texts
// / anything), Facebook's Share Dialog, and copy. Copy is also the
// fallback everywhere the share sheet is absent or fails — including
// the Android WebView, which has no navigator.share and gets no new
// native plugin for this. Cancelling the share sheet is not an error
// and says nothing.
async function copyInviteLink(link, copiedMsg = 'Invite link copied') {
  try {
    await navigator.clipboard.writeText(link);
    toast(copiedMsg);
    return true;
  } catch {
    acctMsg('Your invite link: ' + link, false);
    return false;
  }
}
$('btn-invite-friends').onclick = async () => {
  const link = Leaderboards.inviteLink();
  if (!link) { toast('Sign in to invite friends'); return; }
  if (typeof navigator.share === 'function') {
    try {
      await navigator.share({
        title: 'Clearbloom',
        text: 'Play Clearbloom with me — drag bright blocks, fill rows, earn gold stars.',
        url: link,
      });
      return;
    } catch (e) {
      if (e && e.name === 'AbortError') return; // the player closed the sheet
      await copyInviteLink(link, "Sharing didn't open — invite link copied instead");
      return;
    }
  }
  await copyInviteLink(link, 'Invite link copied — send it to a friend');
};
$('btn-invite-facebook').onclick = () => {
  const link = Leaderboards.inviteLink();
  if (!link) { toast('Sign in to invite friends'); return; }
  // User tap only, plain dialog URL — no Facebook SDK or tracker ever
  // loads in the game. No 'noopener' feature string: it makes
  // window.open return null even when the popup opened, which would
  // read as blocked. Sever the opener by hand instead, and if the
  // popup really is blocked, point at the copy route.
  const win = window.open(facebookShareDialogURL(link), '_blank', 'width=600,height=540');
  if (win) { try { win.opener = null; } catch {} }
  else toast('Facebook was blocked — copy the invite link instead');
};
$('btn-acct-copy-invite').onclick = async () => {
  const link = Leaderboards.inviteLink();
  if (!link) { toast('Sign in to invite friends'); return; }
  await copyInviteLink(link);
};
$('set-hide-global').onchange = async (e) => {
  const hide = e.target.checked;
  const res = await Accounts.setHideFromGlobal(hide).catch(() => ({ ok: false, partial: true, restamp: { failed: 1, total: 1 } }));
  refreshAccountUI();
  // A partial re-stamp must never read as a completed hide/un-hide: say
  // which way it went wrong, on the panel's sticky message line, and
  // name the retry (the toggle is idempotent — off/on re-runs it).
  if (res && res.partial) {
    const r = res.restamp || {};
    const counts = r.total ? ` (${r.failed} of ${r.total} past scores)` : '';
    acctMsg(hide
      ? `Some past scores couldn't be hidden${counts} — new scores will be hidden, but those may still show on the global boards. Turn this off and on again to retry.`
      : `Some past scores couldn't be made visible again${counts} — new scores will show, but those may stay hidden. Turn this on and off again to retry.`, true);
  } else if (res && res.ok && Accounts.signedIn) {
    toast(hide ? 'Hidden from global leaderboards' : 'Visible on global leaderboards again');
  }
};
$('btn-sign-google').onclick = async () => {
  const res = await Accounts.signInGoogle();
  if (res.ok) {
    // Redirect flow (iOS): the page is about to navigate to Google —
    // say so instead of claiming "Signed in" before it happens.
    if (res.reason === 'redirect-started') { acctMsg('Opening Google sign-in…', false); return; }
    toast('Signed in'); acctMsg(''); refreshAccountUI();
  }
  else acctMsg(authErrorMessage(res.reason), true);
};
$('btn-sign-facebook').onclick = async () => {
  const res = await Accounts.signInFacebook();
  if (res.ok) {
    // Redirect flow (iOS standalone): the page is about to navigate to
    // Facebook — say so instead of claiming "Signed in" first.
    if (res.reason === 'redirect-started') { acctMsg('Opening Facebook sign-in…', false); return; }
    toast('Signed in'); acctMsg(''); refreshAccountUI();
  }
  else acctMsg(authErrorMessage(res.reason), true);
};
// Email sign-in / sign-up: errors land on the email line under the form,
// in the same plain language as every other sign-in failure.
function emailMsg(text, isError) {
  const el = $('acct-email-msg');
  if (!el) return;
  el.textContent = text || '';
  el.classList.toggle('error', !!isError);
}
async function submitEmail(signUp) {
  const email = ($('acct-email-input')?.value || '').trim();
  const password = $('acct-password-input')?.value || '';
  if (!email || !password) { emailMsg('Enter your email and a password first.', true); return; }
  emailMsg(signUp ? 'Creating your account…' : 'Signing you in…', false);
  const res = signUp ? await Accounts.signUpEmail(email, password) : await Accounts.signInEmail(email, password);
  if (res.ok) { emailMsg(''); toast('Signed in'); acctMsg(''); refreshAccountUI(); }
  else emailMsg(authErrorMessage(res.reason), true);
}
$('btn-sign-email').onclick = () => { submitEmail(false); };
$('btn-signup-email').onclick = () => { submitEmail(true); };
$('acct-password-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); submitEmail(false); }
});
$('btn-sign-out').onclick = async () => {
  await Accounts.signOut();
  toast('Signed out'); refreshAccountUI();
  renderFriendRequests(); loadHeadToHead(true);
};
// Two-step delete: first tap arms it, second tap wipes. Arms itself back
// after 5s so a stray tap can't delete anything.
let deleteArmed = false, deleteTimer = 0;
$('btn-delete-account').onclick = async () => {
  const btn = $('btn-delete-account');
  if (!deleteArmed) {
    deleteArmed = true;
    btn.dataset.armed = '1';
    btn.textContent = 'Tap again to delete everything';
    btn.classList.add('armed-danger');
    clearTimeout(deleteTimer);
    deleteTimer = setTimeout(() => {
      deleteArmed = false;
      btn.textContent = 'Delete account…';
      btn.classList.remove('armed-danger');
    }, 5000);
    return;
  }
  clearTimeout(deleteTimer);
  deleteArmed = false;
  btn.textContent = 'Delete account…';
  btn.classList.remove('armed-danger');
  const res = await Accounts.deleteAccount();
  if (res.ok && res.partial) {
    refreshTitle();
    renderPlayerCard();
    refreshAccountUI();
    show('settings', false);
    toast('Account deleted — some cloud data could not be removed');
  } else if (res.ok) {
    refreshTitle();
    renderPlayerCard();
    refreshAccountUI();
    show('settings', false);
    toast('Account deleted');
  } else if (res.reason === 'reauth-required') {
    toast('For safety, sign out and sign back in, then delete again');
  } else {
    toast("Couldn't delete — try again when you're back online");
  }
};
refreshAccountUI();
Accounts.onChange(() => refreshAccountUI());

// ---- Leaderboards (Update 3, batch 2) ----
let boardTab = 'daily', boardScope = 'global';
function syncBoardTabs() {
  const t = (id, on) => {
    const b = $(id);
    if (b) { b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }
  };
  t('board-tab-daily', boardTab === 'daily');
  t('board-tab-weekly', boardTab === 'weekly');
  t('board-scope-global', boardScope === 'global');
  t('board-scope-friends', boardScope === 'friends');
}
function boardNoteFor(res, sample) {
  if (sample) return 'Sample leaderboard — sign in to play for real.';
  if (!res) return '';
  if (res.reason === 'needs-index') return 'Leaderboards are still being set up — check back soon.';
  if (res.reason === 'fetch-failed') return "Couldn't load the board — check your connection and try again.";
  if (res.empty === 'no-friends') return 'No friends yet — share your invite link below.';
  if (res.empty === 'no-scores') return 'No scores yet — be the first!';
  return boardTab === 'daily' ? `Daily challenge — ${boardKey('daily')}` : `Weekly classic — ${boardKey('weekly')}`;
}
// Renders into the boards list by default; pass the Friends-panel list
// to render there instead. Both lists show the same friends. Each row is
// a launchpad, not a dead list: avatar initial, name, head-to-head
// record (filled in async by loadHeadToHead), code, Challenge, remove.
function renderFriendList(el) {
  const target = el || $('friend-list');
  if (!target) return;
  const friends = Leaderboards.friends();
  target.innerHTML = friends.length
    ? friends.map((f) => `<div class="friend-row">${avatarHTML(f.displayName, f.photoURL)}<span class="board-name">${escapeHtml(f.displayName)}</span><span class="friend-h2h" data-h2h="${escapeHtml(f.uid)}" title="Head-to-head record"></span><span class="friend-code-sm">${escapeHtml(f.code)}</span><button class="btn ghost sm friend-challenge" data-uid="${escapeHtml(f.uid)}" data-name="${escapeHtml(f.displayName)}">Challenge</button><button class="friend-remove" data-uid="${escapeHtml(f.uid)}" aria-label="Remove ${escapeHtml(f.displayName)}">✕</button></div>`).join('')
    : '<p class="small">No friends yet. Share your invite or enter a friend code to get started.</p>';
}
// Head-to-head records for every friend, filled into the [data-h2h]
// spans in both friend lists. Async + cached per panel open: a failed
// fetch just leaves the spans blank instead of a wrong record.
let h2hLoadedFor = '';
async function loadHeadToHead(forAccount = false) {
  const list = $('acct-challenges');
  if (!Accounts.signedIn) { list.textContent = 'Sign in to challenge friends.'; return; }
  const uid = Accounts.uid;
  if (forAccount) list.textContent = 'Loading challenges…';
  const key = Accounts.uid + ':' + Leaderboards.friends().map((f) => f.uid).join(',');
  if (!forAccount && key === h2hLoadedFor) return;
  const res = await Challenges.fetchChallenges();
  if (Accounts.uid !== uid || !Accounts.signedIn) return;
  if (forAccount) paintChallenges(list, res);
  if (!res.ok) return;
  const all = [...res.incoming, ...res.outgoing];
  h2hLoadedFor = key;
  const records = {};
  for (const f of Leaderboards.friends()) records[f.uid] = headToHead(all, Accounts.uid, f.uid);
  document.querySelectorAll('[data-h2h]').forEach((el) => {
    const r = records[el.dataset.h2h];
    if (!r || !r.played) { el.textContent = ''; el.removeAttribute('title'); return; }
    el.textContent = `${r.wins}–${r.losses}`;
    el.title = `Head-to-head: you ${r.wins} — ${r.losses}${r.ties ? `, ${r.ties} tied` : ''}`;
  });
}
// ---- Friend requests (replication build, Nov 15) ----
// Incoming + outgoing requests render in both the Friends panel and the
// boards overlay (same rows, same handler). Guests see nothing —
// requests only exist on a signed-in account. Expired requests are
// hidden (they are inert; sending again is allowed).
function friendRequestRowHTML(r, dir) {
  const name = escapeHtml(dir === 'incoming' ? r.fromName : r.toName);
  const code = escapeHtml(r.code || '');
  const left = escapeHtml(requestTimeLeftText(r));
  if (dir === 'incoming') {
    return `<div class="friend-row">${avatarHTML(r.fromName, r.fromPhotoURL)}<span class="board-name">${name} <span class="small">wants to be friends · ${left}</span></span><button class="btn ghost sm" data-req-accept="${escapeHtml(r.id)}" data-req-name="${name}">Accept</button><button class="btn ghost sm" data-req-decline="${escapeHtml(r.id)}" data-req-name="${name}">Decline</button></div>`;
  }
  return `<div class="friend-row">${avatarHTML(r.toName, r.toPhotoURL)}<span class="board-name">${name} <span class="small">request sent · ${left}</span></span><button class="btn ghost sm" data-req-cancel="${escapeHtml(r.id)}" data-req-name="${name}">Cancel</button></div>`;
}
async function renderFriendRequests() {
  const targets = [$('acct-friend-requests'), $('friend-requests')].filter(Boolean);
  if (!targets.length) return;
  if (!Accounts.signedIn) { targets.forEach(t => { t.textContent = 'Sign in to see friend requests.'; }); return; }
  const uid = Accounts.uid;
  targets.forEach(t => { t.textContent = 'Loading requests…'; });
  const res = await FriendRequests.fetchRequests();
  if (Accounts.uid !== uid || !Accounts.signedIn) return;
  let html = '';
  if (res.ok) {
    const incoming = res.incoming.filter((r) => r.status === 'pending');
    const outgoing = res.outgoing.filter((r) => r.status === 'pending');
    if (incoming.length || outgoing.length) {
      html += '<span class="acct-label request-label">Friend requests</span>';
      html += incoming.map((r) => friendRequestRowHTML(r, 'incoming')).join('');
      html += outgoing.map((r) => friendRequestRowHTML(r, 'outgoing')).join('');
    }
    // An accepted outgoing request means we're friends now — the sync
    // inside fetchRequests already added them; re-render the lists.
    if (res.synced > 0) { renderFriendList(); renderFriendList($('acct-friend-list')); loadHeadToHead(); }
  }
  targets.forEach((t) => { t.innerHTML = html || (res.ok ? 'No pending requests.' : 'Could not load requests. Check your connection.'); });
}
async function onFriendRequestClick(e) {
  const t = e.target.closest ? e.target.closest('[data-req-accept], [data-req-decline], [data-req-cancel]') : null;
  if (!t) return;
  const name = t.dataset.reqName || 'them';
  if (t.hasAttribute('data-req-accept')) {
    const res = await FriendRequests.acceptRequest(t.dataset.reqAccept);
    if (res.ok) { toast(`You're friends with ${res.name || name} now!`); }
    else toast(res.reason === 'expired' ? 'That request expired — ask them to send a fresh one.' : "Couldn't accept — try again.");
  } else if (t.hasAttribute('data-req-decline')) {
    const res = await FriendRequests.declineRequest(t.dataset.reqDecline);
    if (res.ok) toast(`Declined ${name}'s request`);
    else toast("Couldn't decline — try again.");
  } else if (t.hasAttribute('data-req-cancel')) {
    const res = await FriendRequests.cancelRequest(t.dataset.reqCancel);
    if (res.ok) toast(`Request to ${name} cancelled`);
    else toast("Couldn't cancel — try again.");
  }
  renderFriendRequests();
  renderFriendList();
  renderFriendList($('acct-friend-list'));
  loadHeadToHead();
}
async function loadBoard() {
  const list = $('board-list'), note = $('board-note'), rank = $('board-rank');
  if (!list) return;
  list.innerHTML = '<li class="board-empty">Loading…</li>';
  if (note) note.textContent = '';
  if (rank) rank.textContent = '';
  if (!Accounts.signedIn) {
    if (boardScope === 'friends') {
      // No sample names under "Friends" — that would imply these are
      // your friends. Guests see the honest empty state instead.
      list.innerHTML = '<li class="board-empty">No friends yet — sign in and share your invite link to add friends.</li>';
      if (note) note.textContent = 'Sign in to play on the real leaderboards.';
      renderFriendList();
      return;
    }
    // Guests see a clearly-labelled sample board — never fake ranks.
    // The own row uses the board's own best: daily best on the daily
    // board, classic best on the weekly board (they are different games).
    const ownScore = boardTab === 'daily' ? store.dailyBest(boardKey('daily')) : (+localStorage.getItem('gb_best') || 0);
    const entries = mockBoard(boardTab, boardScope, boardKey(boardTab), Accounts.displayName, ownScore);
    Leaderboards.renderInto(list, entries, 'you');
    if (note) note.textContent = boardNoteFor(null, true);
    renderFriendList();
    return;
  }
  const tab = boardTab, scope = boardScope, uid = Accounts.uid;
  const res = await Leaderboards.fetchBoard({ board: tab, scope });
  if (tab !== boardTab || scope !== boardScope || uid !== Accounts.uid) return;
  if (!res.ok) {
    list.innerHTML = '<li class="board-empty">Leaderboard unavailable right now.</li>';
    if (note) note.textContent = boardNoteFor(res, false);
    renderFriendList();
    return;
  }
  Leaderboards.renderInto(list, res.entries, Accounts.uid);
  if (note) note.textContent = boardNoteFor(res, false);
  if (rank) rank.textContent = res.ownRank ? `Your rank: #${res.ownRank}` : (res.entries.length ? 'Your score is outside the top 50 — keep playing!' : '');
  renderFriendList();
}
function openBoards(board = 'daily', scope = 'global') {
  boardTab = board; boardScope = scope;
  syncBoardTabs();
  show('boards', true);
  loadBoard();
  renderChallengeList();
  renderFriendRequests();
  loadHeadToHead();
}
$('btn-boards').onclick = () => openBoards();
$('rank-chip').onclick = () => openBoards();
$('btn-boards-close').onclick = () => show('boards', false);
$('board-tab-daily').onclick = () => { boardTab = 'daily'; syncBoardTabs(); loadBoard(); };
$('board-tab-weekly').onclick = () => { boardTab = 'weekly'; syncBoardTabs(); loadBoard(); };
$('board-scope-global').onclick = () => { boardScope = 'global'; syncBoardTabs(); loadBoard(); };
$('board-scope-friends').onclick = () => { boardScope = 'friends'; syncBoardTabs(); loadBoard(); };
$('btn-copy-invite').onclick = async () => {
  const link = Leaderboards.inviteLink();
  if (!link) { toast('Sign in to invite friends'); return; }
  try {
    await navigator.clipboard.writeText(link);
    toast('Invite link copied');
  } catch {
    const note = $('board-note');
    if (note) note.textContent = link;
  }
};
// Add friend by code, from either entry point: the boards overlay
// (default elements) or the Friends panel (its own controls). One shared
// path — the input/msg/list/preview are parameters, never hardcoded twice.
// Every failure is an inline message, never a crash; guests get the
// sign-in explanation inline and as a toast instead of the code flow.
// Enter in the input submits.
//
// PREVIEW-BEFORE-SEND (replication build, Nov 15): a code lookup only
// ever SHOWS who the code found — name + code + Send request / Cancel.
// Nothing is sent and nobody is added until the player taps Send
// request, and the other player must ACCEPT before either list gains a
// friend. A code alone never auto-friends.
let friendPreview = null; // { uid, code, name, input, msg, previewEl } while a preview is showing
function hideFriendPreview(el) {
  const target = el || $('friend-preview');
  if (target) { target.innerHTML = ''; target.classList.add('hidden'); }
  friendPreview = null;
}
function renderFriendPreview(el, found, ctx) {
  if (!el) return;
  el.innerHTML = `<div class="friend-preview-inner">${avatarHTML(found.name, found.photoURL)}<span class="friend-preview-name">${escapeHtml(found.name)}</span><span class="friend-code-sm">${escapeHtml(found.code)}</span><button class="btn ghost sm" data-preview-send="1">Send request</button><button class="btn ghost sm" data-preview-cancel="1">Cancel</button></div>`;
  el.classList.remove('hidden');
  friendPreview = { uid: found.uid, code: found.code, name: found.name, photoURL: safeSharedPhotoURL(found.photoURL), ...ctx };
  const sendBtn = el.querySelector('[data-preview-send]');
  if (sendBtn) sendBtn.onclick = () => sendFriendPreviewRequest();
  const cancelBtn = el.querySelector('[data-preview-cancel]');
  if (cancelBtn) cancelBtn.onclick = () => { hideFriendPreview(el); if (ctx.msg) ctx.msg.textContent = ''; };
}
async function sendFriendPreviewRequest() {
  const p = friendPreview;
  if (!p) return;
  const res = await FriendRequests.sendRequest({ toUid: p.uid, toName: p.name, code: p.code, toPhotoURL: p.photoURL });
  if (res.ok) {
    if (p.input) p.input.value = '';
    hideFriendPreview(p.previewEl);
    if (p.msg) p.msg.textContent = '';
    toast(`Request sent to ${p.name}`);
    renderFriendRequests();
    return;
  }
  hideFriendPreview(p.previewEl);
  if (p.msg) {
    p.msg.textContent =
      res.reason === 'already-friends' ? `Already friends with ${p.name}.`
      : res.reason === 'already-pending' ? `Request already sent to ${p.name} — it expires in ${res.request ? requestTimeLeftText(res.request).replace('expires in ', '') : '7 days'}.`
      : res.reason === 'rules-not-deployed' ? "Friend requests aren't live yet — ask them to share their invite link instead."
      : "Couldn't send that request — try again.";
  }
}
async function submitFriendCode(inputEl, msgEl, listEl, previewEl) {
  const input = inputEl || $('friend-code-input'), msg = msgEl || $('friend-add-msg');
  const preview = previewEl || $('friend-preview');
  if (!input) return;
  const setMsg = (t) => { if (msg) msg.textContent = t; };
  if (!Accounts.signedIn) { hideFriendPreview(preview); setMsg('Sign in to add friends — friends are saved to your account.'); toast('Sign in to add friends by code'); return; }
  const res = await Leaderboards.findByCode(input.value);
  if (!res.ok) {
    hideFriendPreview(preview);
    setMsg(
      res.reason === 'bad-code' ? "That doesn't look like a friend code — 6 letters and numbers."
      : res.reason === 'own-code' ? "That's your own code."
      : res.reason === 'not-found' ? 'No player with that code — check the code or ask them to share their invite link.'
      : res.reason === 'lookup-unavailable' ? "Friend-code lookup isn't live yet — ask them to share their invite link instead."
      : res.reason === 'session-not-ready' ? 'Still signing you in — try again in a moment.'
      : "Couldn't add that friend — try again."
    );
    return;
  }
  // Already friends? Say so instead of offering a second request.
  if (Leaderboards.friends().some((f) => f.uid === res.uid)) {
    hideFriendPreview(preview);
    setMsg(`Already friends with ${res.name}.`);
    return;
  }
  // Already a live request out to them? Say so (with the expiry) instead
  // of sending a duplicate.
  const pend = await FriendRequests.hasPendingWith(res.uid);
  if (pend.ok && pend.pending) {
    hideFriendPreview(preview);
    setMsg(`Request already sent to ${res.name} — ${requestTimeLeftText(pend.request)}.`);
    return;
  }
  // Preview: show who the code found and wait for the player to send.
  setMsg('');
  renderFriendPreview(preview, res, { input, msg, previewEl: preview });
}
$('btn-add-friend').onclick = () => submitFriendCode();
$('friend-code-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submitFriendCode(); } });
$('friend-code-input').addEventListener('input', () => hideFriendPreview($('friend-preview')));
// Friends panel entry point — same path, the panel's own controls.
$('btn-acct-add-friend').onclick = () => submitFriendCode($('acct-friend-code-input'), $('acct-friend-add-msg'), $('acct-friend-list'), $('acct-friend-preview'));
$('acct-friend-code-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submitFriendCode($('acct-friend-code-input'), $('acct-friend-add-msg'), $('acct-friend-list'), $('acct-friend-preview')); } });
$('acct-friend-code-input').addEventListener('input', () => hideFriendPreview($('acct-friend-preview')));
async function onFriendListClick(e) {
  const chBtn = e.target.closest ? e.target.closest('.friend-challenge') : null;
  if (chBtn) {
    if (!Accounts.signedIn) { toast('Sign in to challenge friends'); return; }
    const res = await Challenges.createChallenge({ toUid: chBtn.dataset.uid, toName: chBtn.dataset.name });
    if (!res.ok) { toast(res.reason === 'rules-not-deployed' ? 'Challenges are still being set up — check back soon.' : "Couldn't create the challenge"); return; }
    let copied = false;
    try { await navigator.clipboard.writeText(res.link); copied = true; } catch {}
    toast(`Challenge sent to ${chBtn.dataset.name}${copied ? ' — link copied, share it with them' : ''}`);
    renderChallengeList();
    return;
  }
  const btn = e.target.closest ? e.target.closest('.friend-remove') : null;
  if (!btn) return;
  Leaderboards.removeFriend(btn.dataset.uid);
  renderFriendList();
  renderFriendList($('acct-friend-list'));
}
// Challenge + remove live on both friend lists (boards overlay and the
// Friends panel) — one shared handler, attached to each.
$('friend-list').onclick = onFriendListClick;
$('acct-friend-list').onclick = onFriendListClick;
// Friend-request Accept / Decline / Cancel, same two lists.
$('friend-requests').onclick = onFriendRequestClick;
$('acct-friend-requests').onclick = onFriendRequestClick;

// ---- Challenges (Update 3, batch 3) ----
function challengeRowHTML(c, opp, myScore, dir) {
  const oppName = escapeHtml(opp ? opp.name : 'Opponent');
  const avatar = avatarHTML(opp?.name || 'Opponent', '');
  const oppScore = opp ? opp.score : null;
  const left = timeLeftText(c);
  if (c.status === 'expired') {
    const result = (myScore != null && oppScore != null)
      ? (myScore > oppScore ? ' — you won!' : myScore === oppScore ? ' — tied!' : ' — you lost.')
      : '';
    return `<div class="friend-row">${avatar}<span class="board-name">${oppName} · expired${result}</span><button class="btn ghost sm" data-challenge-rematch="${escapeHtml(c.id)}" data-uid="${escapeHtml(opp ? opp.uid : '')}" data-name="${oppName}">Rematch</button></div>`;
  }
  if (c.status === 'done') {
    const result = (myScore != null && oppScore != null)
      ? (myScore > oppScore ? 'You won!' : myScore === oppScore ? 'Tied!' : 'You lost.')
      : '';
    return `<div class="friend-row">${avatar}<span class="board-name">${oppName} · ${myScore ?? '–'}–${oppScore ?? '–'} · ${result}</span><button class="btn ghost sm" data-challenge-rematch="${escapeHtml(c.id)}" data-uid="${escapeHtml(opp ? opp.uid : '')}" data-name="${oppName}">Rematch</button></div>`;
  }
  if (dir === 'incoming') {
    const vs = oppScore != null ? ` · they scored ${oppScore}` : '';
    return `<div class="friend-row">${avatar}<span class="board-name">${oppName} challenged you${vs} · ${left}</span><button class="btn ghost sm" data-challenge-play="${escapeHtml(c.id)}">Play</button></div>`;
  }
  const waiting = myScore != null ? ` · you scored ${myScore}, waiting for them` : ' · waiting for them';
  return `<div class="friend-row">${avatar}<span class="board-name">${oppName}${waiting} · ${left}</span><button class="btn ghost sm" data-challenge-copy="${escapeHtml(c.id)}">Copy link</button></div>`;
}
async function renderChallengeList() {
  const el = $('account').classList.contains('show') ? $('acct-challenges') : $('challenge-list');
  if (!el) return;
  if (!Accounts.signedIn) {
    el.innerHTML = '<p class="small">Sign in to challenge friends.</p>';
    return;
  }
  el.innerHTML = '<p class="small">Loading…</p>';
  const uid = Accounts.uid;
  const res = await Challenges.fetchChallenges();
  if (Accounts.uid === uid && Accounts.signedIn) paintChallenges(el, res);
}
function paintChallenges(el, res) {
  if (!res.ok) {
    el.innerHTML = `<p class="small">${res.reason === 'rules-not-deployed' ? 'Challenges are still being set up — check back soon.' : "Couldn't load challenges — check your connection."}</p>`;
    return;
  }
  const rows = [];
  for (const c of res.incoming) rows.push(challengeRowHTML(c, Challenges.opponentOf(c, Accounts.uid), (c.scores || {})[Accounts.uid]?.score, 'incoming'));
  for (const c of res.outgoing) rows.push(challengeRowHTML(c, Challenges.opponentOf(c, Accounts.uid), (c.scores || {})[Accounts.uid]?.score, 'outgoing'));
  el.innerHTML = rows.length ? rows.join('') : '<p class="small">No challenges yet — tap Challenge on a friend to start one.</p>';
}
$('acct-challenges').onclick = $('challenge-list').onclick = async (e) => {
  const t = e.target.closest ? e.target.closest('[data-challenge-play], [data-challenge-copy], [data-challenge-rematch]') : null;
  if (!t) return;
  if (t.hasAttribute('data-challenge-play')) { startChallengeGame(t.dataset.challengePlay); return; }
  if (t.hasAttribute('data-challenge-copy')) {
    try { await navigator.clipboard.writeText(Challenges.challengeLink(t.dataset.challengeCopy)); toast('Challenge link copied'); }
    catch { toast('Could not copy the link'); }
    return;
  }
  if (t.hasAttribute('data-challenge-rematch')) {
    const res = await Challenges.createChallenge({ toUid: t.dataset.uid, toName: t.dataset.name });
    if (!res.ok) { toast("Couldn't create the rematch"); return; }
    let copied = false;
    try { await navigator.clipboard.writeText(res.link); copied = true; } catch {}
    toast(`Rematch sent to ${t.dataset.name}${copied ? ' — link copied' : ''}`);
    renderChallengeList();
  }
};
// Start a challenge game: same seed as the opponent, so the same pieces
// arrive in the same order. The HUD shows the score to beat.
async function startChallengeGame(id) {
  const res = await Challenges.fetchChallenge(id);
  if (!res.ok) {
    toast(res.reason === 'guest' ? 'Sign in to play this challenge' : res.reason === 'not-found' ? 'Challenge not found' : res.reason === 'rules-not-deployed' ? 'Challenges are still being set up — check back soon.' : "Couldn't load this challenge");
    return;
  }
  if (res.status === 'expired') { toast('This challenge has expired'); return; }
  const ch = res.challenge;
  const opp = Challenges.opponentOf(ch, Accounts.uid);
  S.challengeId = id;
  S.challengeOpponent = opp ? opp.name : '';
  S.challengeOpponentScore = opp ? opp.score : null;
  S.challengeToBeat = (opp && opp.score != null) ? opp.score : 0;
  show('boards', false); show('account', false);
  leaveTitle(); clearSave(); startGame('challenge', ch.seed);
}
// A challenge link was opened? Show the challenge in the boards overlay
// with a Play button — never auto-start a game from a link.
async function checkChallengeLink() {
  const id = Challenges.parseChallengeLink(location.href);
  if (!id) return;
  try {
    const url = new URL(location.href);
    url.searchParams.delete('challenge');
    const qs = url.searchParams.toString();
    history.replaceState(null, '', url.pathname + (qs ? '?' + qs : '') + url.hash);
  } catch {}
  const res = await Challenges.fetchChallenge(id);
  if (!res.ok) { toast(res.reason === 'guest' ? 'Sign in to play a challenge' : 'Challenge not found or expired'); return; }
  const opp = Challenges.opponentOf(res.challenge, Accounts.uid);
  openBoards();
  toast(opp ? `Challenge from ${opp.name} — tap Play when you're ready` : "Challenge ready — tap Play when you're ready");
}

// ---- Store (Update 3, batch 4): TEST products only. No billing is wired
// up in v1, so every buy/restore tap answers honestly that purchases are
// not live yet. No network call, no checkout, no charge.
function renderStore() {
  const el = $('store-products');
  if (!el) return;
  el.innerHTML = Store.products().map((p) => `<div class="store-product"><div class="store-info"><div class="store-name">${escapeHtml(p.name)}<span class="store-test">TEST</span></div><div class="store-blurb">${escapeHtml(p.blurb)}</div></div><span class="store-price">${escapeHtml(p.price)}</span><button class="btn ghost sm" disabled aria-disabled="true">Coming soon</button></div>`).join('');
}
function openStore() {
  renderStore();
  show('store', true);
}
$('btn-store').onclick = () => openStore();
$('btn-store-close').onclick = () => show('store', false);
// No store click handler: the Coming soon buttons are disabled, so no
// tap can start a purchase-shaped flow or a failed-transaction toast.

// ---- Skins (cosmetics): the 10 packs from js/cosmetics.js ----
// Same 37 shapes, same game — only the blocks' material + palette
// change. Applying a pack re-renders the block sprites and recolors the
// live board + tray by colour slot (same index, new palette), so a game
// in progress keeps its pieces. Locked packs are never claimable here:
// applyPack refuses them, and the picker shows the real requirement.
function cosmeticsCtx() { return unlockContext(store.xp); }
function applyPack(slug, { preview = false } = {}) {
  const pack = packBySlug(slug);
  if (!pack) return false;
  // Preview is the test/screenshot hook only — it never persists and
  // never unlocks. The real path enforces the unlock, always.
  if (!preview && !isPackUnlocked(slug, cosmeticsCtx())) return false;
  const from = packBySlug(selectedPack());
  const fromPal = from ? from.colors : null;
  if (!preview) setSelectedPack(slug);
  setActivePalette(pack.colors);
  Sprites.setPack(pack);
  if (fromPal) {
    S.board = S.board.map((row) => row.map((v) => (v ? recolorHex(v, fromPal, pack.colors) : v)));
    S.tray = S.tray.map((p) => { if (p) p.color = recolorHex(p.color, fromPal, pack.colors); return p; });
  }
  renderSkins();
  return true;
}
const skinPreviews = new Map();
function skinCardHTML(pack, ctx, equipped, cosmetics) {
  const unlocked = isPackUnlocked(pack.slug, ctx);
  const isFav = cosmetics.favorites.includes(pack.slug);
  if (!skinPreviews.has(pack.slug)) skinPreviews.set(pack.slug, Sprites.packPreview(pack));
  const preview = skinPreviews.get(pack.slug);
  const { lines, rank, next, title } = masteryFor(cosmetics, pack.slug);
  const badge = unlocked ? `<div class="mastery stage-${rank}"><strong>${title}</strong> · ${lines}${next ? ' / ' + next : ''} lines
    ${next ? `<progress aria-label="${escapeHtml(pack.name)} lines toward next badge" max="${next}" value="${lines}"></progress>` : ' ✿'}</div>` : '';
  const state = equipped
    ? '<span class="skin-lock equipped-label">Equipped</span>'
    : unlocked
      ? `<button class="btn ghost sm" data-use="${escapeHtml(pack.slug)}" aria-label="Use ${escapeHtml(pack.name)}">Use</button>`
      : `<div class="skin-lock">🔒 ${escapeHtml(lockText(pack))}</div>`;
  const buy = !unlocked && (pack.unlock.kind === 'iap' || pack.unlock.kind === 'supporter')
    ? `<button class="btn ghost sm" disabled aria-disabled="true">Coming soon</button>` : '';
  return `<div class="skin-card${equipped ? ' equipped' : ''}${unlocked ? '' : ' locked'}"><span class="skin-preview"><img src="${preview}" alt="${escapeHtml(pack.name)} preview"></span><div class="skin-info"><div class="skin-name">${escapeHtml(pack.name)}<span class="skin-badge">${escapeHtml(pack.badge)}</span></div><div class="skin-note">${escapeHtml(pack.note)}</div>${badge}${state}${buy}</div><button class="skin-fav${isFav ? ' on' : ''}" data-fav="${escapeHtml(pack.slug)}" ${unlocked ? '' : 'disabled title="Unlock this skin first — favorites are for skins you own"'} aria-pressed="${isFav}" aria-label="${isFav ? 'Remove from favorites' : 'Add to favorites'} · ${escapeHtml(pack.name)}">${isFav ? '★' : '☆'}</button></div>`;
}
function renderSkins() {
  const cosmetics = loadCosmetics();
  const list = $('skins-list'), favEl = $('skins-fav');
  if (!list || !favEl) return;
  // Restore keyboard focus after rebuilding the two copies of a card.
  const active = document.activeElement;
  const slug = active?.dataset?.fav || active?.dataset?.use;
  const inFavorites = favEl.contains(active);
  const ctx = unlockContext(store.xp, cosmetics);
  const equipped = cosmetics.selected;
  const favs = cosmetics.favorites.filter((s) => isPackUnlocked(s, ctx));
  favEl.innerHTML = favs.length
    ? favs.map((s) => skinCardHTML(packBySlug(s), ctx, s === equipped, cosmetics)).join('')
    : '<p class="skins-empty">No favorites yet — tap ☆ on a skin you own to pin it here.</p>';
  list.innerHTML = PACKS.map((p) => skinCardHTML(p, ctx, p.slug === equipped, cosmetics)).join('');
  const focused = packBySlug(slug);
  if (focused) {
    const target = inFavorites && favs.includes(slug) ? favEl : list;
    target.querySelector(`[data-fav="${focused.slug}"]`)?.focus();
  }
}
function openSkins() {
  renderSkins();
  show('skins', true);
}
$('btn-skins').onclick = () => openSkins();
$('btn-skins-close').onclick = () => show('skins', false);
function skinsClick(e) {
  const use = e.target.closest ? e.target.closest('[data-use]') : null;
  if (use) {
    const pack = packBySlug(use.dataset.use);
    if (pack && applyPack(pack.slug)) toast(`${pack.name} equipped`);
    else toast("That skin isn't unlocked yet");
    return;
  }
  const fav = e.target.closest ? e.target.closest('[data-fav]') : null;
  if (fav && !fav.disabled) {
    const res = toggleFavorite(fav.dataset.fav, cosmeticsCtx());
    if (!res.ok) toast('Unlock this skin first — favorites are for skins you own');
    else { toast(res.favorited ? 'Added to favorites' : 'Removed from favorites'); renderSkins(); }
    return;
  }
  // Paid packs show a disabled Coming soon button — no buy handler here.
}
$('skins-list').onclick = skinsClick;
$('skins-fav').onclick = skinsClick;
// Invite link opened? Show the preview FIRST — who the link is from —
// and add nobody until the player taps Add friend (the same
// preview-before-anything promise the friend-code flow makes, §3.26).
// Guests get the sign-in prompt instead: a guest's local friend entry
// could never surface on any board, so an inert add would be a lie.
// The params are cleaned up front so a reload never re-triggers this.
let pendingInvite = null; // parsed invite while its preview is showing
function checkInviteLink() {
  const invite = Leaderboards.parseInviteLink(location.href);
  if (!invite) return;
  try {
    const url = new URL(location.href);
    url.searchParams.delete('friend'); url.searchParams.delete('code'); url.searchParams.delete('name');
    const qs = url.searchParams.toString();
    history.replaceState(null, '', url.pathname + (qs ? '?' + qs : '') + url.hash);
  } catch {}
  if (invite.uid === Accounts.uid) { toast("That's your own invite link"); return; }
  if (Leaderboards.friends().some((f) => f.uid === invite.uid)) { toast(`Already friends with ${invite.displayName}`); return; }
  pendingInvite = invite;
  const nameEl = $('invite-name'), codeEl = $('invite-code'), avatarEl = $('invite-avatar'), msgEl = $('invite-msg');
  if (nameEl) nameEl.textContent = invite.displayName;
  if (codeEl) codeEl.textContent = invite.code;
  if (avatarEl) avatarEl.textContent = initialOf(invite.displayName);
  const signedIn = !!Accounts.signedIn;
  if (msgEl) msgEl.textContent = signedIn
    ? `${invite.displayName} shared their invite link with you. Add them as a friend?`
    : `Sign in to add ${invite.displayName} as a friend — friends are saved to your account.`;
  const acceptBtn = $('btn-invite-accept'), signinBtn = $('btn-invite-signin');
  if (acceptBtn) acceptBtn.classList.toggle('hidden', !signedIn);
  if (signinBtn) signinBtn.classList.toggle('hidden', signedIn);
  show('invite', true);
}
$('btn-invite-accept').onclick = () => {
  const invite = pendingInvite;
  pendingInvite = null;
  show('invite', false);
  if (!invite || !Accounts.signedIn) return;
  const res = Leaderboards.addFriend(invite);
  if (res.ok) {
    toast(`Added ${res.name} as a friend`);
    renderFriendList();
    renderFriendList($('acct-friend-list'));
  } else toast("That invite link didn't work — ask them to share a fresh one.");
};
$('btn-invite-decline').onclick = () => { pendingInvite = null; show('invite', false); };
$('btn-invite-signin').onclick = () => { show('invite', false); openAccount(); };
$('btn-menu').onclick = () => { if (Tutorial.active) return; show('menu', true); Analytics.log('menu_open', {}); };
// Settings lives inside the pause menu now (the top-right gear is gone;
// the hamburger is the single top-right control).
$('btn-menu-settings').onclick = () => { show('menu', false); syncSettings(); show('settings', true); };
$('btn-resume').onclick = () => show('menu', false);
// Main Menu (Dylan, Nov 12 ~3:05 PM): quit to the title WITHOUT ending the
// run — save first, so Play offers "Continue" and the game resumes exactly
// where it left off. No score is submitted on quit (scores submit on game
// over only) and the run is not abandoned: S.running stays true and the
// timer simply pauses while the title is shown (see timerPaused).
$('btn-menu-home').onclick = () => { saveGame(); show('menu', false); refreshTitle(); show('title', true); Analytics.log('game_quit_to_menu', { score: S.score, mode: S.mode }); };
$('btn-restart').onclick = () => { show('menu', false); if (S.running) { S.running = false; Analytics.log('game_abandon', { score: S.score }); } clearSave(); startGame(S.mode === 'daily' ? 'daily' : S.mode === 'challenge' ? 'challenge' : 'classic', S.dateKey || localDateKey()); };
$('btn-log').onclick = () => { const el = $('log'); el.classList.toggle('hidden'); el.textContent = Analytics.all().slice(-60).map((e) => JSON.stringify(e)).join('\n'); };
// Hidden debug path only: the analytics log stays out of the player UI
// unless the page is opened with ?debug=1.
if (new URLSearchParams(location.search).has('debug')) $('btn-log').classList.remove('hidden');
// Power-up buttons (under the board) + targeting controls.
document.querySelectorAll('#powerups .pu').forEach((b) => { b.onclick = () => armPowerup(b.dataset.pu); });
$('pu-cancel').onclick = cancelArmed;
$('pu-mode-row-btn').onclick = () => { S.sweepMode = 'row'; renderPowerups(); };
$('pu-mode-col-btn').onclick = () => { S.sweepMode = 'col'; renderPowerups(); };
renderPowerups(); renderTimerBar();
$('btn-again').onclick = () => {
  show('over', false);
  // No ad here any more (Dylan, Nov 12): the end-of-game interstitial
  // already ran (or didn't) inside finishGame, before the panel opened.
  // Play Again just starts the fresh game.
  startGame(S.mode === 'daily' ? 'daily' : S.mode === 'challenge' ? 'challenge' : 'classic', S.mode === 'classic' ? localDateKey() : S.dateKey);
};
$('btn-over-boards').onclick = () => { show('over', false); openBoards(); };
$('btn-home').onclick = () => { show('over', false); refreshTitle(); show('title', true); };

// ---------- Scripted first-game tutorial: 5 steps, shown once ----------
// A guided walkthrough, not a dismissable text box: pre-selected pieces,
// a prepared board, highlights on the exact cells and the exact piece,
// locked input (only the scripted move can be made; a wrong drop snaps
// back). The caption is one short line over the score row — never over
// the board — and each step advances by itself on the right move. Small
// Skip in the corner returns to the menu. On finish: "Nice! You're
// ready." then a fresh real game (fresh board, normal timer, random tray).
const TUT_PALETTE = ['#ff4d4d', '#ff8a1e', '#ffd21f', '#2fd65a', '#2f8cff', '#9b4dff', '#ff5da2'];
function tutBoard(rows) {
  return rows.map((row, r) => [...row].map((ch, c) => (ch === '#' ? TUT_PALETTE[(r * 3 + c) % TUT_PALETTE.length] : null)));
}
const TUT_EMPTY = ['........', '........', '........', '........', '........', '........', '........', '........'];
// Shape ids (js/pieces.js): 0 = single cell, 1 = '##', 3 = '###'.
const TUT_STEPS = [
  { // 1 — Place.
    text: 'Drag this piece onto the highlighted squares.',
    board: TUT_EMPTY,
    tray: [1, 0, 0],
    slot: 0, target: { r: 7, c: 3 }, cells: [[7, 3], [7, 4]],
  },
  { // 2 — Clear a line.
    text: 'Fill a whole row or column to clear it.',
    board: ['........', '........', '........', '........', '........', '........', '........', '#######.'],
    tray: [0, 0, 0],
    slot: 0, target: { r: 7, c: 7 }, cells: [[7, 7]],
  },
  { // 3 — Combo: one single cell completes row 6 AND column 3.
    text: 'Clear more than one at a time for a combo.',
    board: ['...#....', '...#....', '...#....', '...#....', '...#....', '...#....', '###.####', '...#....'],
    tray: [0, 0, 0],
    slot: 0, target: { r: 6, c: 3 }, cells: [[6, 3]],
  },
  { // 4 — Time: clear a line and watch the TIME bar gain seconds.
    text: 'You have two minutes. Clearing lines adds time.',
    board: ['........', '........', '........', '........', '........', '#####..#', '........', '........'],
    tray: [1, 0, 0],
    slot: 0, target: { r: 5, c: 5 }, cells: [[5, 5], [5, 6]],
    spot: 'timer',
  },
  { // 5 — Power-ups: the dock itself is spotlighted; tap the star slot.
    text: 'Earn power-ups with a 3-line combo, or every 10 lines.',
    board: null, // keep the board from step 4
    tray: [0, 0, 0],
    slot: null, target: null, cells: null,
    spot: 'dock', grant: 'star',
  },
];
const Tutorial = {
  step: -1,
  get active() { return this.step >= 0; },
  get current() { return this.step >= 0 ? TUT_STEPS[this.step] : null; },
  start() {
    // Fresh tutorial session: reset the in-progress game, then step 0.
    S.board = tutBoard(TUT_EMPTY);
    S.score = 0; S.shownScore = 0; S.combo = 0; S.sinceClear = 0; S.maxCombo = 0; S.lines = 0; S.placed = 0;
    S.charges = emptyCharges(); S.earnIdx = 0; S.armed = null; S.sweepMode = 'row';
    S.level = 1; S.timeLeft = TIMER.start; S.lowTonePlayed = false; lastTickSecond = -1;
    $('countdown').classList.remove('on'); lastCdShown = '';
    S.timerStarted = false;
    renderPowerups(); renderTimerBar(); renderLevel(); renderScore(0); renderCombo(); setModeUI();
    this.step = 0;
    Analytics.log('tutorial_start', {});
    $('tut').classList.add('show');
    this.render();
  },
  render() {
    const st = this.current; if (!st) return;
    this.clearSpotlights();
    if (st.board) S.board = tutBoard(st.board);
    if (st.tray) S.tray = st.tray.map((i) => (i == null ? null : makePiece(SHAPES[i])));
    if (st.grant) {
      S.charges[st.grant] = (S.charges[st.grant] || 0) + 1;
      renderPowerups();
    }
    $('tut-text').textContent = st.text;
    $('tut-dots').querySelectorAll('i').forEach((d, i) => d.classList.toggle('on', i <= this.step));
    // Hand: animates the drag from the expected slot to the target cells
    // (aimed at the centre of the target cells, so a 2-wide piece lands
    // with its origin on the first highlighted cell).
    const hand = $('tut-hand');
    if (st.slot != null && st.cells) {
      const r = cv.getBoundingClientRect();
      const fx0 = r.left + L.trayX + L.slotW * (st.slot + 0.5) - 26, fy0 = r.top + L.trayY + L.trayH / 2 - 26;
      const cs = st.cells.map(([, c]) => c), rs = st.cells.map(([rr]) => rr);
      const tx = r.left + L.bx + ((Math.min(...cs) + Math.max(...cs) + 1) / 2) * L.cell - 26;
      const ty = r.top + L.by + ((Math.min(...rs) + Math.max(...rs) + 1) / 2) * L.cell - 26;
      hand.style.setProperty('--fx', fx0 + 'px'); hand.style.setProperty('--fy', fy0 + 'px');
      hand.style.setProperty('--tx', tx + 'px'); hand.style.setProperty('--ty', ty + 'px');
      hand.classList.add('on');
    } else hand.classList.remove('on');
    // Spotlights: TIME bar (step 4), dock + slot + arrow (step 5).
    if (st.spot === 'timer') $('timer-wrap').classList.add('tut-spot');
    if (st.spot === 'dock') {
      $('powerups').classList.add('tut-spot');
      const btn = document.querySelector('#powerups .pu[data-pu="star"]');
      btn.classList.add('tut-spot');
      const br = btn.getBoundingClientRect();
      const arrow = $('tut-arrow');
      arrow.style.left = (br.left + br.width / 2) + 'px';
      arrow.classList.remove('hidden');
      // Position from the arrow's own measured height (64px font): its tip
      // sits 16px above the slot at rest, 6px at the bottom of the bob, so
      // it never touches the slot. A fixed offset would drift with the
      // font size and could cover the tray or the slot.
      arrow.style.top = (br.top - arrow.offsetHeight - 16) + 'px';
    }
  },
  clearSpotlights() {
    $('timer-wrap').classList.remove('tut-spot');
    $('powerups').classList.remove('tut-spot');
    document.querySelectorAll('#powerups .pu.tut-spot').forEach((b) => b.classList.remove('tut-spot'));
    $('tut-arrow').classList.add('hidden');
  },
  acceptsDrop(slot, r, c) {
    const st = this.current;
    if (!st || st.slot == null || !st.target) return false;
    return slot === st.slot && r === st.target.r && c === st.target.c;
  },
  next() {
    if (this.step >= TUT_STEPS.length - 1) return this.finish('done');
    this.step++;
    this.render();
  },
  onPlaced() {
    if (!this.active) return;
    const st = this.current;
    if (!st || st.slot == null) return;
    this.next();
  },
  advanceFromDock() {
    if (this.active && this.current && this.current.spot === 'dock') this.next();
  },
  // Pulsing gold highlight on the exact target cells + a glow ring around
  // the expected tray piece. Called from draw(), after the tray.
  drawHighlights(g, t) {
    const st = this.current; if (!st) return;
    const { bx, by, cell: s } = L;
    const rm = reducedMotion();
    if (st.cells) {
      const pulse = rm ? 0.2 : 0.16 + 0.08 * Math.sin(t * 4);
      for (const [r, c] of st.cells) {
        const x = bx + c * s, y = by + r * s;
        g.fillStyle = `rgba(255,210,31,${pulse})`;
        rrect(x + 2, y + 2, s - 4, s - 4, s * 0.2); g.fill();
        g.strokeStyle = '#ffd21f'; g.lineWidth = 3; g.setLineDash([7, 6]); g.lineDashOffset = rm ? 0 : -t * 24;
        rrect(x + 3, y + 3, s - 6, s - 6, s * 0.2); g.stroke(); g.setLineDash([]);
      }
    }
    if (st.slot != null && S.tray[st.slot]) {
      const p = S.tray[st.slot], sh = p.shape, ts = trayCellFor(sh);
      const cx = L.trayX + L.slotW * (st.slot + 0.5), cy = L.trayY + L.trayH / 2;
      const w = sh.w * ts, h = sh.h * ts, pad = rm ? 6 : 6 + 2 * Math.sin(t * 4);
      g.strokeStyle = 'rgba(255,210,31,0.95)'; g.lineWidth = 3; g.setLineDash([8, 6]); g.lineDashOffset = rm ? 0 : -t * 24;
      rrect(cx - w / 2 - pad, cy - h / 2 - pad, w + pad * 2, h + pad * 2, 10); g.stroke(); g.setLineDash([]);
    }
  },
  finish(how) {
    if (!this.active) return;
    this.step = -1;
    this.clearSpotlights();
    $('tut-hand').classList.remove('on');
    $('tut').classList.remove('show');
    localStorage.setItem('gb_tut_done', '1');
    Analytics.log('tutorial_' + how, {});
    if (how === 'done') {
      // "Nice! You're ready." — one glossy moment over the fresh real
      // game, which starts right away and auto-continues underneath.
      const done = $('tut-done');
      $('tut').classList.add('show');
      done.classList.remove('hidden');
      startGame('classic');
      setTimeout(() => { done.classList.add('hidden'); $('tut').classList.remove('show'); }, 1400);
    } else {
      // Skip: back to the menu; the tutorial game is abandoned.
      S.running = false;
      clearSave();
      show('title', true);
      refreshTitle();
    }
  },
};
$('tut-skip').onclick = () => Tutorial.finish('skipped');

// ---------- Lifecycle: save on hide, pause music ----------
document.addEventListener('visibilitychange', () => { if (document.hidden) { saveGame(); Music.pause(); } else Music.resume(); });
// Menu music: iOS Safari + Chrome block audio before any user gesture, so
// there is no true zero-tap autoplay on load. Instead the music starts on
// the FIRST tap/keypress anywhere on the page — including the title
// screen, not just Play — and keeps playing across menu and game. No
// AudioContext is created before that gesture (the suite asserts
// audioState === 'none' pre-gesture); Sfx.unlock() both creates it and
// starts the music when it is on.
const unlockAudioOnce = () => Sfx.unlock();
document.addEventListener('pointerdown', unlockAudioOnce, { once: true, capture: true });
document.addEventListener('keydown', unlockAudioOnce, { once: true, capture: true });
window.addEventListener('pagehide', saveGame);

// ---------- Back button (Android, via native.js): close overlays, else pause ----------
window.__gbBack = () => {
  for (const id of ['settings', 'menu']) if ($(id).classList.contains('show')) { show(id, false); return true; }
  if (S.armed) { cancelArmed(); return true; }
  if (Tutorial.active) { Tutorial.finish('skipped'); return true; }
  if ($('ad').classList.contains('show')) return true; // never dismiss an ad via back here; the ad has its own close
  if ($('over').classList.contains('show')) { show('over', false); refreshTitle(); show('title', true); return true; }
  if (S.running) { saveGame(); show('menu', true); return true; } // pause: menu doubles as the pause screen
  return false; // on the title screen: let the app exit
};

S.board = emptyBoard();
// Equipped cosmetics pack first: new deals + block sprites use its
// palette + material from the first frame (not the classic default).
setActivePalette((packBySlug(selectedPack()) || packBySlug('classic-candy')).colors);
Sprites.init(packBySlug(selectedPack()) || packBySlug('classic-candy'));
// ---------- Hero type: glossy 3D numerals (pre-rendered sprites) ----------
// Score / BEST / combo / game-over score / countdown are <img> sprites once
// the hero type is ready; before that they show plain text (same value). The
// rolling score counter reuses a small <img> pool so it never rebuilds the
// DOM while animating. The wordmark itself is inline SVG text (.logo in
// index.html, gradient fill — fix13; the old CSS gradient text showed
// white lines on Safari, so the technique was replaced, not the look).
const scoreImgs = [], bestImgs = [], ovScoreImgs = [], cdImgs = [];
function renderDigitRow(pool, el, digits, pal) {
  if (el.dataset.mode !== 'img') { el.innerHTML = ''; el.dataset.mode = 'img'; }
  for (let i = 0; i < pool.length; i++) el.appendChild(pool[i]); // re-attach after any text phase
  while (pool.length < digits.length) { const img = document.createElement('img'); img.alt = ''; el.appendChild(img); pool.push(img); }
  for (let i = 0; i < digits.length; i++) {
    const img = pool[i];
    const key = `${pal}:${digits[i]}`;
    if (img.dataset.key !== key) { img.src = Sprites.numeralURL(digits[i], pal); img.dataset.key = key; img.alt = digits[i]; }
    img.style.display = '';
  }
  for (let i = digits.length; i < pool.length; i++) pool[i].style.display = 'none';
}
function renderScore(v) {
  const el = $('score');
  if (!Sprites.heroReady) { el.textContent = v; el.dataset.mode = ''; return; }
  renderDigitRow(scoreImgs, el, String(Math.round(v)), 'gold');
}
function renderBest(v) {
  const el = $('best');
  if (!Sprites.heroReady) { el.textContent = v; el.dataset.mode = ''; return; }
  renderDigitRow(bestImgs, el, String(v), 'gold');
}
function renderOvScore(v) {
  const el = $('ov-score');
  if (!Sprites.heroReady) { el.textContent = v; el.dataset.mode = ''; return; }
  renderDigitRow(ovScoreImgs, el, String(v), 'gold');
}
function renderCombo() {
  const el = $('combo');
  if (S.combo < 2) { el.innerHTML = ''; el.dataset.val = ''; return; }
  if (!Sprites.heroReady) { el.textContent = `Combo x${S.combo}`; el.dataset.val = ''; return; }
  const key = `x${S.combo}`;
  if (el.dataset.val === key) return;
  el.dataset.val = key;
  el.innerHTML = `<img class="combo-star" src="${Sprites.starURL('#ffd21f')}" alt="star"> Combo ×${[...String(S.combo)].map((d) => `<img src="${Sprites.numeralURL(d, 'gold')}" alt="${d}">`).join('')}`;
}
let lastCdShown = '';
function renderCountdown(secs) {
  const pal = secs <= 5 ? 'red' : 'amber';
  const key = `${pal}:${secs}`;
  if (lastCdShown === key) return;
  lastCdShown = key;
  const cd = $('countdown');
  cd.dataset.secs = secs; cd.dataset.palette = pal;
  const nums = $('cd-nums');
  if (!Sprites.heroReady) { nums.textContent = secs; return; }
  renderDigitRow(cdImgs, nums, String(secs), pal);
}
Sprites.initHeroType().then(() => {
  lastCdShown = '';
  renderScore(S.score); renderBest(modeBest()); renderCombo();
  if ($('over').classList.contains('show')) renderOvScore(S.score);
  if ($('countdown').classList.contains('on')) renderCountdown(parseInt($('countdown').dataset.secs || '20', 10));
});
initIcons();
syncSoundBtn(); // after initIcons: it would overwrite the mute icon with the default 'sound' art
applyMotionClass();
syncReminderSchedule(); // app build: re-arm the closed-app reminder on every open
// Accounts (Update 3): guest profile is created locally; guests never
// load the SDK — it loads only on sign-in or for a returning session.
Accounts.init().then(() => {
  refreshAccountUI(); checkInviteLink(); checkChallengeLink();
  // A redirect sign-in that died on the way back (lost state, or an
  // error) must say so on the title screen — the player lands here,
  // not in the account panel, and silence reads as "nothing happened"
  // (Dylan, Nov 12: Google sign-in did nothing after signing in).
  const st = Accounts.debugState();
  if (st.redirectError) toast(authErrorMessage(st.redirectError));
}).catch(() => refreshAccountUI());
layout();
Ads.init();
const levelObserver = new MutationObserver(syncLevelBanner);
for (const layer of document.querySelectorAll('.overlay')) {
  levelObserver.observe(layer, { attributes: true, attributeFilter: ['class'] });
}
document.addEventListener('visibilitychange', syncLevelBanner);
const coverObserver = new MutationObserver(syncFrames);
for (const el of covers) coverObserver.observe(el, { attributes: true, attributeFilter: ['class'] });
document.addEventListener('visibilitychange', syncFrames);
syncFrames();
const isNative = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
if (isNative) import('./native.js').then((m) => m.initNative()).catch((e) => console.warn('native init', e));
else if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});

// ---------- Test hooks (read-only layout + state; mutation only with ?test=1) ----------
window.__gb = {
  layout: () => ({ ...L }),
  state: () => ({ board: S.board.map((r) => r.map(Boolean)), tray: S.tray.map((p) => p && { id: p.shape.id, cells: p.shape.cells, w: p.shape.w, h: p.shape.h, helper: p.helper }), score: S.score, combo: S.combo, lines: S.lines, running: S.running, placed: S.placed, gamesFinished: S.gamesFinished, mode: S.mode, dateKey: S.dateKey, helperAvailable: S.helperAvailable, tutorialStep: Tutorial.step, timeLeft: Math.round(S.timeLeft * 10) / 10, timerStarted: S.timerStarted, charges: { ...S.charges }, variant: S.variant, autoSaving: S.autoSaving, armed: S.armed, sweepMode: S.sweepMode, musicOn: Music.on, musicBpm: Music.bpm, musicLoopSeconds: Music.loopSeconds, musicLoopEvents: Music.loopEvents, musicUrgency: Music.urgency, audioState: Music.ctxState, audioTime: Music.ctxTime, musicScheduled: Music.scheduled, musicScheduler: Music.schedulerOn, musicGain: Music.busGain, musicBaseGain: Music.baseGain, sfxMuted: Sfx.muted, spritesReady: Sprites.ready, timerPaused: timerPaused(), level: S.level, xp: store.xp, playerLevel: playerLevelFor(store.xp), pack: selectedPack(), packMaterial: Sprites.packMaterial, reducedMotion: reducedMotion(), motionForced: motionForced(), osReducedMotion: osReducedMotion(), hapticsSupported: Haptics.supported, hapticsEnabled: Haptics.enabled, hapticsEffective: Haptics.effective, reminderOn: reminderOn(), countdownVisible: $('countdown').classList.contains('on'), countdownText: $('countdown').dataset.secs || '', heroTypeReady: Sprites.heroReady,
    layout: { size: L.size, cell: Math.round(L.cell * 10) / 10, bx: Math.round(L.bx * 10) / 10, by: Math.round(L.by * 10) / 10, trayX: Math.round(L.trayX * 10) / 10, trayY: Math.round(L.trayY * 10) / 10, trayH: Math.round(L.trayH * 10) / 10, slotW: Math.round(L.slotW * 10) / 10, trayCellMax: Math.round(L.trayCell * 10) / 10, stageW: L.w, stageH: L.h },
    dragScale: drag ? Math.round(drag.scale * 100) / 100 : null, dragStartScale: drag ? Math.round(drag.startScale * 100) / 100 : null }),
  // Accounts (Update 3, batch 1): read-only state for tests.
  accounts: () => Accounts.debugState(),
  reminders: () => ({ supported: Reminders.supported, on: reminderOn() }),
  reminderPending: () => Reminders.pending(),
  reminderSync: () => syncReminderSchedule(),
};
if (new URLSearchParams(location.search).has('test')) {
  // Accounts (Update 3): mutation hooks, test-only like the rest here.
  window.__gb.setAccountName = (n) => Accounts.setDisplayName(n);
  window.__gb.setHideGlobal = (v) => Accounts.setHideFromGlobal(v);
  window.__gb.signInGoogle = () => Accounts.signInGoogle();
  window.__gb.signInFacebook = () => Accounts.signInFacebook();
  window.__gb.signInEmail = (e, p) => Accounts.signInEmail(e, p);
  window.__gb.signUpEmail = (e, p) => Accounts.signUpEmail(e, p);
  window.__gb.signInAnonymous = () => Accounts.signInAnonymous();
  window.__gb.signOut = () => Accounts.signOut();
  window.__gb.accountRecordGame = () => Accounts.recordGame();
  window.__gb.deleteAccount = () => Accounts.deleteAccount();
  // Test hook: preview the signed-in UI without the network (same idea as
  // setCharges for the dock) — sets the local profile to a signed-in
  // identity and refreshes the UI. Screenshots + the signed-in UI test
  // use it; it never touches Firebase and nothing leaves the device.
  window.__gb.setAccountPreview = (provider, photoURL = '') => {
    if (!Accounts.profile) return null;
    Accounts.profile.provider = provider || 'anonymous';
    Accounts.profile.cloudUid = 'preview-' + (provider || 'anonymous');
    Accounts._sessionPhotoURL = safeSessionPhotoURL(photoURL);
    Accounts.saveProfile();
    refreshAccountUI();
    return Accounts.debugState();
  };
  // Leaderboards (Update 3, batch 2): state + actions for tests.
  window.__gb.submitScore = (o) => Leaderboards.submitScore(o);
  window.__gb.fetchBoard = (o) => Leaderboards.fetchBoard(o);
  window.__gb.mockBoard = (b, s, k, n, sc) => mockBoard(b, s, k, n, sc);
  window.__gb.addFriend = (f) => Leaderboards.addFriend(f);
  window.__gb.findByCode = (c) => Leaderboards.findByCode(c);
  window.__gb.friendsList = () => Leaderboards.friends();
  window.__gb.inviteLink = () => Leaderboards.inviteLink();
  window.__gb.facebookShareDialogURL = (href, redirectUri) => facebookShareDialogURL(href, redirectUri);
  window.__gb.checkInviteLink = () => checkInviteLink();
  window.__gb.rulesText = () => [...RULES_TEXT];
  // Friend requests (replication build, Nov 15): send / accept / decline /
  // cancel / list, plus the head-to-head record for a friend row.
  window.__gb.sendFriendRequest = (o) => FriendRequests.sendRequest(o);
  window.__gb.acceptFriendRequest = (id) => FriendRequests.acceptRequest(id);
  window.__gb.declineFriendRequest = (id) => FriendRequests.declineRequest(id);
  window.__gb.cancelFriendRequest = (id) => FriendRequests.cancelRequest(id);
  window.__gb.fetchFriendRequests = () => FriendRequests.fetchRequests();
  window.__gb.hasPendingFriendRequest = (uid) => FriendRequests.hasPendingWith(uid);
  window.__gb.friendRequestRowHTML = (r, dir) => friendRequestRowHTML(r, dir);
  window.__gb.renderFriendPreviewForTest = (found) => renderFriendPreview($('acct-friend-preview'), found, { input: $('acct-friend-code-input'), msg: $('acct-friend-add-msg'), previewEl: $('acct-friend-preview') });
  window.__gb.headToHeadAgainst = (uid) => Challenges.headToHeadAgainst(uid);
  window.__gb.showBoards = (b, s) => openBoards(b || 'daily', s || 'global');
  window.__gb.boardState = () => ({ board: boardTab, scope: boardScope });
  window.__gb.refreshTitle = () => { refreshTitle(); };
  window.__gb.todayKey = () => localDateKey();
  window.__gb.refreshRankChip = () => refreshRankChip();
  window.__gb.rankChip = () => {
    const c = $('rank-chip');
    if (!c) return null;
    return { main: $('rank-chip-main')?.textContent || '', sub: $('rank-chip-sub')?.textContent || '', top1: c.classList.contains('top1'), live: c.dataset.live === '1' };
  };
  window.__gb.weekKey = (d) => weekKeyFor(d ? new Date(d) : undefined);
  // Challenges (Update 3, batch 3): state + actions for tests.
  window.__gb.createChallenge = (o) => Challenges.createChallenge(o);
  window.__gb.fetchChallenge = (id) => Challenges.fetchChallenge(id);
  window.__gb.fetchChallenges = () => Challenges.fetchChallenges();
  window.__gb.submitChallengeScore = (id, s) => Challenges.submitChallengeScore(id, s);
  window.__gb.challengeStatus = (ch, now) => challengeStatus(ch, now);
  window.__gb.challengeLink = (id) => Challenges.challengeLink(id);
  window.__gb.parseChallengeLink = (u) => Challenges.parseChallengeLink(u);
  window.__gb.startChallenge = (id, seed, toBeat, oppName, oppScore) => {
    S.challengeId = id; S.challengeToBeat = toBeat || 0; S.challengeOpponent = oppName || ''; S.challengeOpponentScore = oppScore ?? null;
    show('title', false); clearSave(); startGame('challenge', seed);
  };
  window.__gb.startChallengeGame = (id) => startChallengeGame(id);
  // Store (Update 3, batch 4): test products only, no checkout.
  window.__gb.storeProducts = () => Store.products();
  window.__gb.buyProduct = (id) => Store.buy(id);
  window.__gb.restorePurchases = () => Store.restore();
  window.__gb.showStore = () => openStore();
  window.__gb.applyPack = (slug) => applyPack(slug);
  window.__gb.previewPack = (slug) => applyPack(slug, { preview: true });
  window.__gb.showSkins = () => openSkins();
  // Update 4: missions, streaks, stats.
  window.__gb.missionsToday = (k) => missionsToday(k);
  window.__gb.missionsSummary = (k) => missionsTodaySummary(k);
  window.__gb.missionRecord = (summary, k) => recordMissionGame(summary, k);
  window.__gb.missionStarsTotal = () => totalMissionStars();
  window.__gb.streakState = (k) => streakView(k);
  window.__gb.streakPlay = (k) => recordStreakPlay(k);
  window.__gb.statsState = () => statsSnapshot();
  window.__gb.showMissions = () => openMissions();
  window.__gb.showStats = () => openStats();
  window.__gb.cosmeticsState = () => ({ selected: selectedPack(), favorites: loadCosmetics().favorites, owned: loadCosmetics().owned, packs: PACKS.map((p) => ({ slug: p.slug, name: p.name, unlocked: isPackUnlocked(p.slug, cosmeticsCtx()) })) });
  window.__gb.setBoard = (rows) => { S.board = rows.map((row) => [...row].map((ch) => (ch === '#' ? '#5aa2ff' : null))); };
  window.__gb.startDaily = (k) => { show('title', false); clearSave(); startGame('daily', k); };
  window.__gb.startGame = (mode, k) => { show('title', false); clearSave(); startGame(mode || 'classic', k || localDateKey()); };
  window.__gb.saveNow = saveGame;
  window.__gb.setTray = (ids) => { S.tray = ids.map((i) => (i == null ? null : makePiece(SHAPES[i]))); };
  window.__gb.setTimeLeft = (s) => { S.timeLeft = s; S.lowTonePlayed = s <= TIMER.lowSeconds; renderTimerBar(); };
  window.__gb.setCharges = (c) => {
    S.charges = { ...emptyCharges(), ...c };
    renderPowerups();
  };
  // Test hook: the Ads module, so tests can swap in a hanging provider and
  // prove Play Again never waits on an ad forever.
  window.__gb.ads = Ads;
  // Test hook: run the no-moves check (and any auto-save it triggers).
  window.__gb.checkGameOver = () => checkGameOver();
  window.__gb.place = (slot, r, c) => place(slot, r, c);
  window.__gb.armPowerup = (type) => armPowerup(type);
  window.__gb.targetCell = (r, c) => { if (S.armed === 'bomb') applyBomb(r, c); else if (S.armed === 'sweep') applySweep(r, c); };
  window.__gb.grantCharge = () => grantCharge();
  // Test hook: live canvas popups (text, stagger delay, position) — for
  // asserting the clear-flow popups don't stack on one another.
  window.__gb.popups = () => fx.popups.map((p) => ({ text: p.text, delay: p.delay || 0, x: Math.round(p.x), y: Math.round(p.y) }));
  // Test hook: pre-rendered numeral sprite URL (digit, palette) — for
  // asserting no hard line inside any digit glyph.
  window.__gb.numeralURL = (d, p) => Sprites.numeralURL(d, p || 'gold');
  // Test hook: pre-rendered icon sprite URL (name) — for asserting the
  // bomb ball is centred in its disc (Dylan flagged it twice).
  window.__gb.iconURL = (name) => Sprites.iconURL(name);
}
