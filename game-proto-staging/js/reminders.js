// Closed-app daily reminder (Make It Real §1.5 build-out, Dec 9, 2026 —
// Dylan: "pushing to build an actual closed app reminder system").
// Mechanism: @capacitor/local-notifications in the app build. The OS holds
// the schedule, so the notification fires even when Clearbloom is fully
// closed — no push server needed. On web there is no local-notification
// plugin, supported() is false, and callers fall back to the in-app-only
// reminder (the Settings copy stays honest per platform).
// Scheduling rule: a single one-shot notification (id 4201), re-armed on
// every app open and after every finished game, for the next 10:00 AM
// local on a day the player has not already played. Playing today pushes
// it to tomorrow; opening the app before 10 AM on an unplayed day keeps
// it for today. Re-arming replaces the pending one (same id + cancel
// first), so there is never more than one reminder outstanding.
export const REMINDER_ID = 4201;
export const REMINDER_HOUR = 10; // 10:00 AM local

function plugin() {
  const C = window.Capacitor;
  if (!C || typeof C.isNativePlatform !== 'function' || !C.isNativePlatform()) return null;
  return (C.Plugins && C.Plugins.LocalNotifications) || null;
}
function supported() {
  try {
    const P = plugin();
    return !!(P && typeof P.schedule === 'function' && typeof P.cancel === 'function');
  } catch { return false; }
}

// Pure scheduling decision, exported for tests: given the current time and
// whether the player has already played today, when should the next
// reminder fire? Today at REMINDER_HOUR if that's still ahead and today
// is unplayed; otherwise tomorrow at REMINDER_HOUR.
export function nextReminderDate(now, playedToday) {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), REMINDER_HOUR, 0, 0, 0);
  if (playedToday || now >= d) d.setDate(d.getDate() + 1);
  return d;
}

export const Reminders = {
  get supported() { return supported(); },
  async permission() {
    const P = plugin(); if (!P) return 'unsupported';
    try { const r = await P.checkPermissions(); return r && r.display ? r.display : 'denied'; }
    catch { return 'denied'; }
  },
  async requestPermission() {
    const P = plugin(); if (!P) return 'unsupported';
    try { const r = await P.requestPermissions(); return r && r.display ? r.display : 'denied'; }
    catch { return 'denied'; }
  },
  // Re-arm the single next reminder. Returns the scheduled Date, or null
  // when unsupported / not permitted / scheduling failed.
  async arm({ title, body, playedToday, now = new Date() }) {
    const P = plugin(); if (!supported()) return null;
    try {
      if ((await Reminders.permission()) !== 'granted') return null;
      const at = nextReminderDate(now, playedToday);
      await P.cancel({ notifications: [{ id: REMINDER_ID }] }).catch(() => {});
      await P.schedule({ notifications: [{ id: REMINDER_ID, title, body, schedule: { at, allowWhileIdle: true } }] });
      return at;
    } catch { return null; }
  },
  async cancel() {
    const P = plugin(); if (!supported()) return;
    try { await P.cancel({ notifications: [{ id: REMINDER_ID }] }); } catch {}
  },
  async pending() {
    const P = plugin(); if (!supported()) return [];
    try { const r = await P.getPending(); return (r && r.notifications) || []; }
    catch { return []; }
  },
};
