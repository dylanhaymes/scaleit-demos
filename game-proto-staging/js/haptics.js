// Haptics hook. Native (Capacitor) -> Haptics plugin; web -> navigator.vibrate; else no-op.
// Purely cosmetic: never affects gameplay. Toggle stored in localStorage gb_haptics.
// Capability: a vibration path exists only via the Capacitor Haptics plugin
// (app build, @capacitor/haptics is installed there) or navigator.vibrate
// (Android web / desktop Chrome). iOS Safari has neither — supported() is
// false there and Settings must disable the toggle rather than offer a
// live switch connected to nothing (Make It Real §1.3, Dec 9, 2026).
let enabled = localStorage.getItem('gb_haptics') !== '0';

function plugin() {
  const C = window.Capacitor;
  if (!C || typeof C.isNativePlatform !== 'function' || !C.isNativePlatform()) return null;
  return (C.Plugins && C.Plugins.Haptics) || null;
}
function supported() {
  try {
    const H = plugin();
    if (H && typeof H.impact === 'function') return true;
  } catch {}
  return typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function';
}
function buzz(style, ms) {
  if (!enabled) return;
  try {
    const H = plugin();
    if (H && H.impact) { H.impact({ style }).catch(() => {}); return; }
    if (navigator.vibrate) navigator.vibrate(ms);
  } catch {}
}
export const Haptics = {
  get enabled() { return enabled; },
  get supported() { return supported(); },
  // Effective state: what the player actually gets on this device.
  get effective() { return enabled && supported(); },
  set(on) { enabled = !!on; localStorage.setItem('gb_haptics', enabled ? '1' : '0'); return enabled; },
  light() { buzz('LIGHT', 10); },   // piece placed
  medium() { buzz('MEDIUM', 25); }, // line clear
};
