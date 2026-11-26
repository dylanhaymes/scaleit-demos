// Daily missions + play streaks (Update 4 — the retention update).
//
// MISSIONS: 3 per day, picked deterministically from the pool below with
// the date-seeded rng (same local date = same 3 missions for everyone,
// exactly like the daily challenge deal in js/rng.js). Every mission
// tracks something the game already measures in a finished game — lines,
// pieces, games, best combo, power-ups used, the daily challenge, one-game
// score, board clears. Finishing a mission earns 1 mission star; finishing
// all 3 earns 1 bonus star (4 per day, never more). Stars are the value
// js/cosmetics.js reads via missionStars(): 15 of them unlock the
// Construction Paper pack. Stars are the ONLY mission reward — never
// points, never power-up charges, never anything that touches difficulty,
// pieces, scoring or loss timing (the fairness rules are untouched).
//
// STREAKS: a day counts when any game is finished. At every 7-day streak
// milestone the player earns 1 streak freeze (max 2 held). A missed day
// spends a held freeze automatically; with no freeze left, the streak
// resets. Freezes are the only streak reward.
//
// Everything here is local-only (localStorage), like the rest of the
// game's on-device state. Nothing is sent anywhere.
import { makeRng, hashSeed, localDateKey } from './rng.js';

// metric: which field of a finished-game summary feeds the mission.
// kind 'sum' adds up over the day's games; kind 'max' keeps the best
// single game; kind 'flag' is done by doing the thing once.
export const MISSION_POOL = [
  { id: 'lines', metric: 'lines', kind: 'sum', target: 25, label: (t) => `Clear ${t} lines today` },
  { id: 'placed', metric: 'placed', kind: 'sum', target: 40, label: (t) => `Place ${t} pieces today` },
  { id: 'games', metric: 'games', kind: 'sum', target: 3, label: (t) => `Finish ${t} games today` },
  { id: 'combo', metric: 'maxCombo', kind: 'max', target: 3, label: (t) => `Reach a x${t} combo in one game` },
  { id: 'powerups', metric: 'powerups', kind: 'sum', target: 2, label: (t) => `Use ${t} power-ups today` },
  { id: 'daily', metric: 'daily', kind: 'flag', target: 1, label: () => `Play today's daily challenge` },
  { id: 'score', metric: 'score', kind: 'max', target: 800, label: (t) => `Score ${t} in one game` },
  { id: 'boardclears', metric: 'boardClears', kind: 'sum', target: 1, label: (t) => (t > 1 ? `Clear the whole board ${t} times today` : 'Clear the whole board today') },
];
export const MISSIONS_PER_DAY = 3;
export const MAX_STARS_PER_DAY = 4; // 3 missions + 1 all-done bonus

// The day's 3 missions: a pure function of the date — same date, same
// missions, for every player. Distinct types, pool order shuffled by the
// seeded rng.
export function missionsForDate(dateKey = localDateKey()) {
  const rng = makeRng(hashSeed('clearbloom-missions-' + dateKey));
  const idx = MISSION_POOL.map((_, i) => i);
  for (let i = idx.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [idx[i], idx[j]] = [idx[j], idx[i]];
  }
  return idx.slice(0, MISSIONS_PER_DAY).map((i) => {
    const m = MISSION_POOL[i];
    return { id: m.id, metric: m.metric, kind: m.kind, target: m.target, label: m.label(m.target) };
  });
}

// ---------- Mission state ----------
const MKEY = 'gb_missions';
function blankDay(dateKey) {
  return { date: dateKey, progress: {}, done: {}, bonus: false, starsToday: 0 };
}
function loadMissions() {
  let st;
  try { st = JSON.parse(localStorage.getItem(MKEY) || 'null'); } catch { st = null; }
  if (!st || typeof st !== 'object') st = { totalStars: 0, totalCompleted: 0, day: blankDay(localDateKey()) };
  if (!st.day || typeof st.day !== 'object') st.day = blankDay(localDateKey());
  return st;
}
function saveMissions(st) { try { localStorage.setItem(MKEY, JSON.stringify(st)); } catch {} }
// Roll the stored day forward to dateKey (totals always carry over).
function rollDay(st, dateKey) {
  if (st.day.date !== dateKey) st.day = blankDay(dateKey);
  return st;
}

export function totalMissionStars() { return loadMissions().totalStars || 0; }
export function missionsCompletedTotal() { return loadMissions().totalCompleted || 0; }

// Today's missions with live progress, for the Missions panel + title row.
export function missionsToday(dateKey = localDateKey()) {
  const st = rollDay(loadMissions(), dateKey); saveMissions(st);
  return missionsForDate(dateKey).map((m) => ({
    ...m,
    progress: Math.min(st.day.progress[m.id] || 0, m.target),
    done: !!st.day.done[m.id],
  }));
}
export function missionsTodaySummary(dateKey = localDateKey()) {
  const list = missionsToday(dateKey);
  const st = loadMissions();
  return {
    list,
    doneCount: list.filter((m) => m.done).length,
    starsToday: st.day.date === dateKey ? (st.day.starsToday || 0) : 0,
    totalStars: st.totalStars || 0,
    totalCompleted: st.totalCompleted || 0,
  };
}

// Fold one finished game into today's mission progress.
// summary: { lines, placed, score, maxCombo, powerups, boardClears, mode }
// — every field is something the game already measured in that game.
// Returns { completed: [labels finished by this game], starsEarned,
// allDone, starsToday, totalStars }.
export function recordMissionGame(summary, dateKey = localDateKey()) {
  const st = rollDay(loadMissions(), dateKey);
  const day = st.day;
  const completed = [];
  let starsEarned = 0;
  for (const m of missionsForDate(dateKey)) {
    if (day.done[m.id]) continue;
    let value;
    if (m.kind === 'flag') value = summary && summary.mode === 'daily' ? 1 : 0;
    else value = Math.max(0, +((summary || {})[m.metric]) || 0);
    const prev = day.progress[m.id] || 0;
    day.progress[m.id] = m.kind === 'max' ? Math.max(prev, value) : prev + value;
    if (day.progress[m.id] >= m.target) {
      day.done[m.id] = true;
      day.starsToday = Math.min(MAX_STARS_PER_DAY, (day.starsToday || 0) + 1);
      st.totalStars = (st.totalStars || 0) + 1;
      st.totalCompleted = (st.totalCompleted || 0) + 1;
      starsEarned++;
      completed.push(m.label);
    }
  }
  const allDone = missionsForDate(dateKey).every((m) => day.done[m.id]);
  if (allDone && !day.bonus && day.starsToday < MAX_STARS_PER_DAY) {
    day.bonus = true;
    day.starsToday += 1;
    st.totalStars = (st.totalStars || 0) + 1;
    starsEarned++;
  }
  saveMissions(st);
  return { completed, starsEarned, allDone, starsToday: day.starsToday || 0, totalStars: st.totalStars || 0 };
}

// ---------- Streaks ----------
const SKEY = 'gb_streak';
export const FREEZE_EVERY = 7; // one freeze per 7-day streak milestone
export const MAX_FREEZES = 2;
function loadStreak() {
  let st;
  try { st = JSON.parse(localStorage.getItem(SKEY) || 'null'); } catch { st = null; }
  if (!st || typeof st !== 'object') st = { current: 0, best: 0, last: '', freezes: 0, freezeAt: 0 };
  return st;
}
function saveStreak(st) { try { localStorage.setItem(SKEY, JSON.stringify(st)); } catch {} }
// Whole days from dateKey a to dateKey b (b - a), local calendar days.
function dayDiff(a, b) {
  const pa = a.split('-').map(Number), pb = b.split('-').map(Number);
  const da = Date.UTC(pa[0], pa[1] - 1, pa[2]), db = Date.UTC(pb[0], pb[1] - 1, pb[2]);
  return Math.round((db - da) / 86400000);
}
// What the streak honestly is on dateKey, without changing anything:
// a streak whose missed days outnumber the held freezes is already over,
// so the title and stats screens never show a dead streak as alive.
function evaluateStreak(st, dateKey) {
  if (!st.last) return { current: 0, freezes: st.freezes || 0 };
  const gap = dayDiff(st.last, dateKey);
  if (gap <= 0) return { current: st.current || 0, freezes: st.freezes || 0 };
  const missed = gap - 1;
  if (missed <= 0) return { current: st.current || 0, freezes: st.freezes || 0 };
  const used = Math.min(st.freezes || 0, missed);
  if (missed - used > 0) return { current: 0, freezes: (st.freezes || 0) - used };
  return { current: st.current || 0, freezes: (st.freezes || 0) - used };
}
export function streakView(dateKey = localDateKey()) {
  const st = loadStreak();
  const eff = evaluateStreak(st, dateKey);
  return { current: eff.current, best: st.best || 0, freezes: eff.freezes, last: st.last || '' };
}

// Record a finished game on dateKey: the day counts toward the streak.
// Returns { current, best, freezes, already, frozeUsed, reset,
// milestoneFreeze }.
export function recordStreakPlay(dateKey = localDateKey()) {
  const st = loadStreak();
  if (st.last === dateKey) {
    const eff = evaluateStreak(st, dateKey);
    return { current: eff.current, best: st.best || 0, freezes: eff.freezes, already: true, frozeUsed: 0, reset: false, milestoneFreeze: false };
  }
  let frozeUsed = 0, reset = false;
  if (!st.last) {
    st.current = 1;
  } else {
    const missed = dayDiff(st.last, dateKey) - 1;
    if (missed <= 0) {
      st.current = (st.current || 0) + 1;
    } else {
      frozeUsed = Math.min(st.freezes || 0, missed);
      st.freezes = (st.freezes || 0) - frozeUsed;
      if (missed - frozeUsed > 0) { st.current = 1; reset = true; }
      else st.current = (st.current || 0) + 1;
    }
  }
  let milestoneFreeze = false;
  if (st.current > 0 && st.current % FREEZE_EVERY === 0 && st.current > (st.freezeAt || 0)) {
    st.freezeAt = st.current;
    if ((st.freezes || 0) < MAX_FREEZES) { st.freezes = (st.freezes || 0) + 1; milestoneFreeze = true; }
  }
  st.best = Math.max(st.best || 0, st.current);
  st.last = dateKey;
  saveStreak(st);
  return { current: st.current, best: st.best, freezes: st.freezes || 0, already: false, frozeUsed, reset, milestoneFreeze };
}
