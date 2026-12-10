// Clearbloom accounts (Update 3, batch 1) — sign-in state, local profile,
// display names, friend codes, privacy and account deletion.
//
// HOW IT WORKS
// - Guests play everything except social. A guest has a LOCAL identity only
//   (guestUid + friend code + display name, all in localStorage gb_profile).
//   Nothing leaves the device until the player signs in.
// - The Firebase compat SDK is self-hosted in js/vendor/ and loaded
//   lazily (dynamic import) only when a player signs in or returns with
//   a session — guests never load it, and the game works fully offline
//   in guest mode. EXCEPTION: a redirect sign-in (iOS, see
//   useRedirectAuth) reloads the page, so the SDK loads at boot when a
//   redirect is pending (localStorage gb_auth_redirect) to complete it.
//   Every sign-in call returns { ok: false, reason } instead of
//   throwing when the SDK can't load or the network is down. The UI
//   shows that plainly (authErrorMessage) instead of faking a sign-in.
// - The game NEVER depends on Firebase: every method is safe to call in
//   guest/local mode and never throws. Social features degrade gracefully
//   when signed out (batch 2: leaderboards show a "sign in to see friends"
//   state; batch 3: head-to-head needs a signed-in account).
// - Fairness: this module never touches difficulty, pieces, timer or
//   scoring, and nothing in it is imported by difficulty.js.
//
// FIRESTORE DATA MODEL (paths are fixed here so the rules file and the
// client agree; scores + challenges land in batch 2/3):
//   players/{uid}            { displayName, friendCode, hideFromGlobal,
//                              xp, games, best, provider, photoURL (safe Google CDN only), updatedAt }
//   scores_daily/{date}_{uid}  (batch 2) { uid, displayName, score, lines,
//                              maxCombo, date, hideFromGlobal, ts }
//   scores_weekly/{week}_{uid} (batch 2) { uid, displayName, score, week,
//                              hideFromGlobal, ts }
//   challenges/{id}            (batch 3) { fromUid, toUid, seed, mode,
//                              status, createdAt, expiresAt, scores: {} }
//   friendCodes/{code}         (add-friend-by-code) { uid, displayName,
//                              photoURL (safe Google CDN only), updatedAt } — public directory, one doc get
//                              per lookup; written right after the player
//                              doc sync below, deleted with the account.
//   friendRequests/{id}        (friend requests) { fromUid, fromName,
//                              toUid, toName, code, fromPhotoURL/toPhotoURL
//                              (safe Google CDN only), status, createdAt,
//                              expiresAt } — see js/friendRequests.js.
import { FIREBASE_CONFIG, isFirebaseConfigured, FACEBOOK_PROVIDER_ENABLED, FIREBASE_SDK_URLS } from './firebase-config.js';
import { cleanDisplayName, nameIsClean, nameRejectMessage, defaultGuestName } from './names.js';
import { Analytics } from './analytics.js';

export const PROFILE_KEY = 'gb_profile';
export const COLLECTIONS = {
  players: 'players',
  scoresDaily: 'scores_daily',
  scoresWeekly: 'scores_weekly',
  challenges: 'challenges',
  friendCodes: 'friendCodes',
  friendRequests: 'friendRequests',
};
// Local keys wiped by account deletion (identity + progress, not settings:
// music/sfx/haptics/motion + the tutorial flag are device preferences).
// Enumerated Dec 9, 2026 (Make It Real, privacy/deletion) by grepping every
// gb_* key the game writes: this list is every identity/progress store —
// profile, progress counters, lifetime stats, daily state, saved game,
// analytics log, local friends list, missions, streak, and cosmetics.
// Anything gb_* NOT in this list is a device preference (gb_music, gb_sfx,
// gb_muted, gb_haptics, gb_motion, gb_reminder, gb_reminder_day,
// gb_tut_done, gb_powerup_tip) or the transient gb_auth_redirect flag.
export const ACCOUNT_DATA_KEYS = [
  'gb_profile', 'gb_xp', 'gb_games', 'gb_best', 'gb_history', 'gb_daily_best', 'gb_save', 'gb_events',
  'gb_friends', 'gb_missions', 'gb_streak', 'gb_cosmetics',
  'gb_total_lines', 'gb_total_placed', 'gb_best_combo', 'gb_board_clears', 'gb_daily_done',
];

const FRIEND_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O/1/I/L
const FRIEND_CODE_LEN = 6;

// Profile-photo safety boundary (Dec 10, 2026).
// - Shared/stored: ONLY a credential-free Google profile-CDN URL. No query
//   string at all, so access tokens, signatures and signed URLs cannot
//   pass; arbitrary hosts and Facebook URLs never pass.
// - Own live session: Firebase may return a token-bearing or signed
//   Facebook photo URL. It may be displayed only from memory for that
//   signed-in player, on an allowlisted provider host, and is never
//   persisted, logged, put in debugState, or sent to Firestore/friends.
//   That means Facebook friends normally keep initial avatars; Google
//   friends can show the safe public CDN photo.
export function safeSharedPhotoURL(raw) {
  try {
    const u = new URL(String(raw || ''));
    if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash) return '';
    if (!/^lh[3-6]\.googleusercontent\.com$/.test(u.hostname) || u.pathname.length < 2) return '';
    return u.href;
  } catch { return ''; }
}
export function safeSessionPhotoURL(raw) {
  try {
    const u = new URL(String(raw || ''));
    if (u.protocol !== 'https:' || u.username || u.password || u.hash) return '';
    const host = u.hostname;
    const allowed = /^lh[3-6]\.googleusercontent\.com$/.test(host)
      || host === 'graph.facebook.com'
      || host === 'platform-lookaside.fbsbx.com'
      || host.endsWith('.fbcdn.net');
    return allowed && u.pathname.length > 1 ? u.href : '';
  } catch { return ''; }
}

// Set just before a redirect sign-in starts; cleared once the result is
// handled at boot. Lets init() know the SDK must load to complete it.
export const REDIRECT_FLAG = 'gb_auth_redirect';

// Pop-up sign-in works in a regular browser tab — including iOS Safari
// tabs: Safari's pop-up blocker only blocks programmatic pop-ups, not
// ones opened from a tap, and Firebase's pop-up flow is postMessage-based
// so it is NOT affected by ITP. The redirect flow is only needed where
// there is no window to host a pop-up: a standalone home-screen web app
// (Add to Home Screen). The redirect stores its state in sessionStorage
// (tab-scoped); on iOS Safari the round-trip to Google opens a new
// tab/context and the state is lost, so a Safari TAB must never use
// redirect — that was the 'redirect-lost' failure on Dylan's phone
// (Nov 14: redirect was chosen for every iOS UA, tab included).
// `env` is injectable for tests.
export function useRedirectAuth(env) {
  const nav = (env && env.navigator) || (typeof navigator !== 'undefined' ? navigator : {});
  const standalone = (env && 'standalone' in env) ? env.standalone === true : nav.standalone === true;
  let displayStandalone = false;
  try {
    displayStandalone = (env && 'displayMode' in env) ? env.displayMode === 'standalone'
      : (typeof matchMedia !== 'undefined' && matchMedia('(display-mode: standalone)').matches);
  } catch {}
  return standalone === true || displayStandalone;
}

// Plain-language sign-in errors for the UI. Never show raw Firebase
// codes to the player — every reason maps to something actionable.
export function authErrorMessage(code) {
  switch (code) {
    case 'auth/popup-blocked': return 'Your browser blocked the sign-in window — allow pop-ups for this site, then tap again.';
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request': return 'Sign-in was closed before it finished — tap again to retry.';
    case 'auth/unauthorized-domain': return 'Google sign-in isn\u2019t set up for this site yet. The game team needs to add this site in the Firebase console, then it will work.';
    case 'auth/network-request-failed': return 'No connection — check you\u2019re online and try again.';
    case 'auth/operation-not-supported-in-this-environment': return 'This browser can\u2019t open the sign-in window — try again from Safari.';
    case 'auth/account-exists-with-different-credential':
    case 'auth/credential-already-in-use': return 'That Google account is already linked a different way — try the other sign-in option.';
    case 'auth/email-already-in-use': return 'That email already has an account — tap Sign in with email instead.';
    case 'auth/wrong-password': return 'That password doesn\u2019t match that email — check it and try again.';
    case 'auth/user-not-found': return 'No account uses that email yet — tap Create account to start one.';
    case 'auth/weak-password': return 'That password is too short — use at least 6 characters.';
    case 'auth/invalid-email': return 'That doesn\u2019t look like an email address — check it and try again.';
    case 'auth/user-cancelled': return 'Sign-in was cancelled — tap again to retry.';
    case 'auth/invalid-credential': return 'That sign-in didn\u2019t work — try again.';
    // The redirect started (flag was set) but came back with no user and
    // no error: the redirect state lives in sessionStorage (tab-scoped,
    // per the Firebase SDK) and didn't survive the round-trip to Google
    // and back — iOS Safari is where this bites. Not a code failure in
    // the sign-in itself; the player just needs to tap again.
    case 'redirect-lost': return 'Google sign-in didn\u2019t finish — it may have opened in a new tab. Tap Google sign-in again to retry.';
    case 'facebook-not-configured': return 'Facebook sign-in isn\u2019t set up yet.';
    case 'not-configured': return 'Sign-in isn\u2019t set up yet — the game is still being set up. Keep playing as a guest.';
    default: return 'Couldn\u2019t sign in — try again.';
  }
}

function makeLocalUid() {
  let s = '';
  const rnd = new Uint32Array(3);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(rnd);
  else for (let i = 0; i < 3; i++) rnd[i] = Math.floor(Math.random() * 0xffffffff);
  for (const n of rnd) s += n.toString(36);
  return 'guest-' + s.slice(0, 12);
}
export function makeFriendCode() {
  let code = '';
  const rnd = new Uint32Array(FRIEND_CODE_LEN);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(rnd);
  else for (let i = 0; i < FRIEND_CODE_LEN; i++) rnd[i] = Math.floor(Math.random() * 0xffffffff);
  for (let i = 0; i < FRIEND_CODE_LEN; i++) code += FRIEND_ALPHABET[rnd[i] % FRIEND_ALPHABET.length];
  return code;
}
function readLocalProgress() {
  return {
    xp: +localStorage.getItem('gb_xp') || 0,
    games: +localStorage.getItem('gb_games') || 0,
    best: +localStorage.getItem('gb_best') || 0,
  };
}

export const Accounts = {
  profile: null, // { guestUid, cloudUid, provider, displayName, friendCode, hideFromGlobal, createdAt }
  fb: null, // { auth, db, user } once Firebase is loaded + a user exists (or auth ready)
  _loading: null,
  _authWired: false, // the auth singleton keeps one listener for the page lifetime
  _listeners: new Set(),
  _redirectError: null, // last redirect sign-in failure code, for the panel to explain
  _sessionPhotoURL: '', // memory only; may be token-bearing for Facebook, never persisted/shared

  get configured() { return isFirebaseConfigured(); },
  get facebookEnabled() { return FACEBOOK_PROVIDER_ENABLED; },
  // 'guest' | 'anonymous' | 'google' | 'facebook' | 'email'
  get status() { return this.profile ? this.profile.provider : 'guest'; },
  get signedIn() { return !!this.profile?.cloudUid; },
  // A preview identity (setAccountPreview test hook, cloudUid 'preview-*')
  // is UI-only: no live session, so it must never trigger a Firebase load
  // (fetchBoard/submitScore would load the SDK for a fetch that cannot
  // succeed). Real sign-in flows do not use this path.
  get isPreview() { return !!this.profile?.cloudUid && String(this.profile.cloudUid).startsWith('preview-'); },
  get uid() { return this.profile?.cloudUid || this.profile?.guestUid || null; },
  get displayName() { return this.profile?.displayName || defaultGuestName(); },
  get friendCode() { return this.profile?.friendCode || ''; },
  get hideFromGlobal() { return !!this.profile?.hideFromGlobal; },
  get sessionPhotoURL() { return this.signedIn ? safeSessionPhotoURL(this._sessionPhotoURL) : ''; },
  get sharedPhotoURL() { return this.signedIn ? safeSharedPhotoURL(this._sessionPhotoURL) : ''; },

  onChange(fn) { this._listeners.add(fn); return () => this._listeners.delete(fn); },
  _notify() { for (const fn of this._listeners) { try { fn(this.debugState()); } catch {} } },

  loadProfile() {
    try {
      const p = JSON.parse(localStorage.getItem(PROFILE_KEY) || 'null');
      if (p && typeof p.guestUid === 'string' && typeof p.friendCode === 'string') return p;
    } catch {}
    return null;
  },
  saveProfile() {
    try { localStorage.setItem(PROFILE_KEY, JSON.stringify(this.profile)); } catch {}
  },
  freshGuestProfile() {
    return {
      guestUid: makeLocalUid(), cloudUid: null, provider: 'guest',
      displayName: defaultGuestName(), friendCode: makeFriendCode(),
      hideFromGlobal: false, createdAt: Date.now(),
    };
  },

  // Never throws. The SDK loads at boot ONLY for a returning signed-in
  // player (their cloudUid is in the local profile) so their session
  // restores — plus when a redirect sign-in is pending (see
  // useRedirectAuth): the redirect reloads the page, so the SDK must
  // load at boot to complete it. Guests never pay for the SDK at boot
  // otherwise — it loads on the first sign-in attempt instead
  // (ensureFirebase).
  async init() {
    this.profile = this.loadProfile() || this.freshGuestProfile();
    this.saveProfile();
    let pendingRedirect = false;
    try { pendingRedirect = localStorage.getItem(REDIRECT_FLAG) === '1'; } catch {}
    if (isFirebaseConfigured() && (this.profile.cloudUid || pendingRedirect)) {
      await this._loadFirebase();
    }
    return null;
  },

  // Load the self-hosted compat SDKs (js/vendor/) and wire auth state.
  // Only ever called when a real config is present. Concurrent callers
  // share one load. Returns { auth, db } or null. Never throws.
  async _loadFirebase() {
    if (this.fb) return this.fb;
    if (this._loading) return this._loading;
    this._loading = (async () => {
      try {
        const g = window.firebase;
        if (!g || !g.apps) {
          await import(FIREBASE_SDK_URLS.app);
          await import(FIREBASE_SDK_URLS.auth);
          await import(FIREBASE_SDK_URLS.firestore);
        }
        const firebase = window.firebase;
        if (!firebase || !firebase.auth || !firebase.firestore) return null;
        if (!firebase.apps.length) firebase.initializeApp(FIREBASE_CONFIG);
        const auth = firebase.auth();
        const db = firebase.firestore();
        this.fb = { auth, db, user: auth.currentUser || null };
        // firebase.auth() is a singleton per app: wire the listener once
        // for the page lifetime, even if this.fb is later reset (delete).
        if (!this._authWired) {
          auth.onAuthStateChanged((user) => this._onAuth(user));
          this._authWired = true;
        }
        // Complete a redirect sign-in started before the reload (iOS
        // standalone). Runs before the currentUser adoption below so a
        // just-returned user is picked up either way.
        await this._handleRedirectResult(auth);
        if (auth.currentUser) await this._onAuth(auth.currentUser);
        return this.fb;
      } catch { return null; }
    })();
    const out = await this._loading;
    this._loading = null;
    return out;
  },
  // Finish a redirect sign-in (see useRedirectAuth). Clears the pending
  // flag either way. Never throws. When the redirect failed, the reason
  // is kept on _redirectError so the account panel can say so plainly
  // instead of failing silently.
  async _handleRedirectResult(auth) {
    let pending = false;
    try { pending = localStorage.getItem(REDIRECT_FLAG) === '1'; } catch {}
    if (!pending || !auth || typeof auth.getRedirectResult !== 'function') return null;
    try { localStorage.removeItem(REDIRECT_FLAG); } catch {}
    try {
      const res = await auth.getRedirectResult();
      this._redirectError = null;
      // Adopt the returned user directly. getRedirectResult() itself
      // does NOT set auth.currentUser (the SDK's _persistUserIfCurrent
      // is a no-op unless the user is already current), and the
      // auth-state listener may not deliver on the return load — the
      // old code discarded res and relied on both, which left Dylan a
      // guest after a successful Google sign-in (Nov 12). _onAuth is
      // idempotent, so adopting here as well as via the listener /
      // currentUser check is harmless.
      if (res && res.user) await this._onAuth(res.user);
      // The redirect started (flag was set) but came back with no user
      // and no error: the redirect state didn't survive the round-trip.
      // Say so instead of staying a silent guest.
      else this._redirectError = 'redirect-lost';
      return res;
    } catch (e) {
      const code = (e && e.code) || 'sign-in-failed';
      this._redirectError = code;
      // The Google account is already linked another way: sign in with
      // the credential from the failed redirect instead of losing it.
      if ((code === 'auth/credential-already-in-use' || code === 'auth/email-already-in-use' || code === 'auth/account-exists-with-different-credential') && e.credential && typeof auth.signInWithCredential === 'function') {
        try { await auth.signInWithCredential(e.credential); this._redirectError = null; } catch {}
      }
      return null;
    }
  },
  // Returns { auth, db } or null (no config / load failure / offline).
  async ensureFirebase() {
    if (!isFirebaseConfigured()) return null;
    return this._loadFirebase();
  },

  async _onAuth(user) {
    if (!user) {
      // Signed out: back to the guest identity. Local progress is untouched.
      // EXCEPT a preview identity (setAccountPreview, cloudUid 'preview-*'):
      // it has no live session by design, so the null auth event that fires
      // when the SDK loads must not wipe it — the preview is UI-only and
      // ends when the player signs out or reloads, never by this listener.
      if (this.profile?.cloudUid && String(this.profile.cloudUid).startsWith('preview-')) return;
      if (this.profile) { this.profile.cloudUid = null; this.profile.provider = 'guest'; this.saveProfile(); }
      if (this.fb) this.fb.user = null;
      this._sessionPhotoURL = '';
      this._notify();
      return;
    }
    const providerId = user.providerData && user.providerData.length ? user.providerData[0].providerId : null;
    const provider = user.isAnonymous ? 'anonymous' : providerId === 'google.com' ? 'google' : providerId === 'facebook.com' ? 'facebook' : providerId === 'password' ? 'email' : 'google';
    if (this.fb) this.fb.user = user;
    this._sessionPhotoURL = safeSessionPhotoURL(user.photoURL || user.providerData?.find((x) => x && x.photoURL)?.photoURL || '');
    // A sign-in that lands clears any earlier redirect failure — a stale
    // error must not keep showing after the player is actually in.
    this._redirectError = null;
    if (this.profile) {
      this.profile.cloudUid = user.uid;
      this.profile.provider = provider;
      // Adopt the account's display name only when the local one is still
      // the default — a name the player chose themselves always wins.
      if (this.profile.displayName === defaultGuestName() && user.displayName) {
        const clean = cleanDisplayName(user.displayName);
        if (clean && nameIsClean(clean).ok) this.profile.displayName = clean;
      }
      this.saveProfile();
    }
    // Best-effort: merge local progress into the cloud player doc.
    try { await this._syncPlayerDoc(); } catch {}
    Analytics.log('account_signed_in', { provider });
    this._notify();
  },

  // Merge local progress (max wins per field) into players/{uid}. No-op
  // when signed out or unconfigured. Never throws.
  async _syncPlayerDoc() {
    const fb = await this.ensureFirebase();
    if (!fb || !fb.user || !this.profile) return { ok: false, reason: 'guest' };
    const p = readLocalProgress();
    const ref = fb.db.collection(COLLECTIONS.players).doc(fb.user.uid);
    const FieldValue = window.firebase?.firestore?.FieldValue;
    try {
      const snap = await ref.get();
      const cloud = snap.exists ? snap.data() : {};
      await ref.set({
        displayName: this.profile.displayName,
        friendCode: this.profile.friendCode,
        hideFromGlobal: this.hideFromGlobal,
        xp: Math.max(p.xp, cloud.xp || 0),
        games: Math.max(p.games, cloud.games || 0),
        best: Math.max(p.best, cloud.best || 0),
        provider: this.profile.provider,
        photoURL: this.sharedPhotoURL || null,
        updatedAt: FieldValue ? FieldValue.serverTimestamp() : Date.now(),
      }, { merge: true });
      // Friend-code directory (public lookup for "add friend by code"):
      // friendCodes/{code} -> { uid, displayName, updatedAt }. Best
      // effort — a squatted code (someone else claimed it first) just
      // means lookup won't find this player by code; the player doc
      // above is the source of truth and is already saved. Display-name
      // changes flow through this same sync, so the entry stays current.
      try {
        await fb.db.collection(COLLECTIONS.friendCodes).doc(this.profile.friendCode).set({
          uid: fb.user.uid,
          displayName: this.profile.displayName,
          photoURL: this.sharedPhotoURL || null,
          updatedAt: FieldValue ? FieldValue.serverTimestamp() : Date.now(),
        }, { merge: true });
      } catch {}
      return { ok: true };
    } catch (e) { return { ok: false, reason: 'sync-failed' }; }
  },

  // --- Sign-in (each returns { ok, reason? } and never throws) ---
  // When the player is anonymous, link first so their anonymous progress
  // carries into the provider account. If that provider account already
  // exists separately (link fails credential-already-in-use), fall back
  // to a plain sign-in — local progress merges into that account's doc
  // by max() in _onAuth, so nothing is lost.
  async _signInWithProvider(makeProvider) {
    const fb = await this.ensureFirebase();
    if (!fb) return { ok: false, reason: 'not-configured' };
    try {
      const provider = makeProvider();
      // Standalone home-screen apps have no window to host the Firebase
      // pop-up, so they use the redirect flow there. The page reloads;
      // _handleRedirectResult at boot completes it. Returns
      // redirect-started (the page navigates away, so the caller shows
      // "opening" instead of "signed in"). Everywhere else — including
      // iOS Safari tabs, whose tap-triggered pop-ups Safari allows and
      // whose postMessage flow ITP does not break — uses the pop-up.
      if (useRedirectAuth()) {
        try { localStorage.setItem(REDIRECT_FLAG, '1'); } catch {}
        if (fb.auth.currentUser && fb.auth.currentUser.isAnonymous) {
          await fb.auth.currentUser.linkWithRedirect(provider);
        } else {
          await fb.auth.signInWithRedirect(provider);
        }
        return { ok: true, reason: 'redirect-started' };
      }
      if (fb.auth.currentUser && fb.auth.currentUser.isAnonymous) {
        try {
          await fb.auth.currentUser.linkWithPopup(provider);
        } catch (linkErr) {
          if (linkErr && (linkErr.code === 'auth/credential-already-in-use' || linkErr.code === 'auth/email-already-in-use')) {
            await fb.auth.signInWithPopup(provider);
          } else throw linkErr;
        }
      } else await fb.auth.signInWithPopup(provider);
      return { ok: true };
    } catch (e) { return { ok: false, reason: (e && e.code) || 'sign-in-failed' }; }
  },
  async signInGoogle() {
    return this._signInWithProvider(() => new window.firebase.auth.GoogleAuthProvider());
  },
  async signInFacebook() {
    // Live since Nov 26, 2026 (provider configured in the console). The
    // flag is the code-side guard: if the provider is ever removed from
    // the console, flipping it back refuses here before any SDK call.
    if (!FACEBOOK_PROVIDER_ENABLED) return { ok: false, reason: 'facebook-not-configured' };
    return this._signInWithProvider(() => new window.firebase.auth.FacebookAuthProvider());
  },
  // Email + password sign-in. No pop-up/redirect split — the compat SDK
  // resolves in place, and _onAuth adopts the user like every other
  // provider. Never throws.
  async signInEmail(email, password) {
    const fb = await this.ensureFirebase();
    if (!fb) return { ok: false, reason: 'not-configured' };
    try {
      await fb.auth.signInWithEmailAndPassword(email, password);
      return { ok: true };
    } catch (e) { return { ok: false, reason: (e && e.code) || 'sign-in-failed' }; }
  },
  // Email + password sign-up. Link-first like the OAuth path: when the
  // player is anonymous, link the email credential onto the anonymous
  // account so their progress carries over. If that email already has
  // its own account (link fails credential/email-already-in-use — the
  // same codes the OAuth path falls back on), fall back to the direct
  // create call, which surfaces the real reason (e.g. email-already-in-
  // use -> "tap Sign in with email instead").
  async signUpEmail(email, password) {
    const fb = await this.ensureFirebase();
    if (!fb) return { ok: false, reason: 'not-configured' };
    try {
      if (fb.auth.currentUser && fb.auth.currentUser.isAnonymous) {
        try {
          const cred = window.firebase.auth.EmailAuthProvider.credential(email, password);
          await fb.auth.currentUser.linkWithCredential(cred);
        } catch (linkErr) {
          if (linkErr && (linkErr.code === 'auth/credential-already-in-use' || linkErr.code === 'auth/email-already-in-use')) {
            await fb.auth.createUserWithEmailAndPassword(email, password);
          } else throw linkErr;
        }
      } else await fb.auth.createUserWithEmailAndPassword(email, password);
      return { ok: true };
    } catch (e) { return { ok: false, reason: (e && e.code) || 'sign-in-failed' }; }
  },
  async signInAnonymous() {
    const fb = await this.ensureFirebase();
    if (!fb) return { ok: false, reason: 'not-configured' };
    try {
      await fb.auth.signInAnonymously();
      return { ok: true };
    } catch (e) { return { ok: false, reason: (e && e.code) || 'sign-in-failed' }; }
  },
  async signOut() {
    try {
      const fb = await this.ensureFirebase();
      // ALWAYS sign out of Firebase, even when currentUser looks null:
      // the session may not have restored yet (reload before the
      // listener fires), and skipping the call leaves the persisted
      // credential in place — the listener then fires with the restored
      // user and the player is silently signed back in. signOut() clears
      // the stored credential state regardless of currentUser, so the
      // player stays out. (Firebase's own doc: sign out AND clear the
      // credential state; on web the compat signOut does both.)
      if (fb && fb.auth) await fb.auth.signOut();
    } catch {}
    // A redirect sign-in started before this sign-out must not complete
    // afterwards and re-adopt the account.
    try { localStorage.removeItem(REDIRECT_FLAG); } catch {}
    if (this.profile) { this.profile.cloudUid = null; this.profile.provider = 'guest'; this.saveProfile(); }
    if (this.fb) this.fb.user = null;
    this._sessionPhotoURL = '';
    Analytics.log('account_signed_out', {});
    this._notify();
    return { ok: true };
  },

  // --- Display name / preferences ---
  setDisplayName(raw) {
    if (!this.profile) return { ok: false, reason: 'empty' };
    const clean = cleanDisplayName(raw);
    if (!clean) return { ok: false, reason: 'empty' };
    const check = nameIsClean(clean);
    if (!check.ok) return { ok: false, reason: check.reason };
    this.profile.displayName = clean;
    this.saveProfile();
    // Cloud copy, best-effort (never blocks the local save).
    if (this.signedIn) this._syncPlayerDoc().catch(() => {});
    this._notify();
    return { ok: true, name: clean };
  },
  nameRejectMessage,
  // Re-stamp hideFromGlobal on EVERY score doc this player already has
  // on the daily + weekly boards (Make It Real, Dec 9, 2026: the toggle
  // used to stamp only FUTURE submits, so a player who hid after scoring
  // stayed visible on the global boards until they beat their own
  // score). Enumeration is a query by uid — the same query shape
  // deleteAccount already uses — so it covers every day/week the player
  // ever submitted to, with no client-side list of dates to keep in
  // sync. A `where('uid','==',uid)` query with no orderBy rides
  // Firestore's automatic single-field index on uid (firestore.indexes
  // .json declares no field overrides/exemptions), so no composite
  // index is needed. Owner updates to a player's own score docs are
  // allowed by firestore.rules (the doc's uid must match the caller and
  // the key field may not change; a hideFromGlobal-only update keeps
  // both). Docs are updated ONE BY ONE, never in a batch: a batch is
  // atomic, so one bad doc would block every other doc's re-stamp.
  // Returns { updated, failed, total, skipped } — skipped is true for
  // guests / no session (there are no cloud score docs to re-stamp).
  // Never throws.
  async _restampOwnScoreDocs(hide) {
    const out = { updated: 0, failed: 0, total: 0, skipped: true };
    const fb = await this.ensureFirebase();
    if (!fb || !fb.user) return out;
    out.skipped = false;
    const uid = fb.user.uid;
    for (const coll of [COLLECTIONS.scoresDaily, COLLECTIONS.scoresWeekly]) {
      let docs = [];
      try {
        const snap = await fb.db.collection(coll).where('uid', '==', uid).get();
        if (Array.isArray(snap.docs)) docs = snap.docs;
        else snap.forEach((d) => docs.push(d));
      } catch { out.failed++; continue; }
      for (const d of docs) {
        out.total++;
        let data = {};
        try { data = d.data() || {}; } catch {}
        if (!!data.hideFromGlobal === hide) continue;
        try { await d.ref.update({ hideFromGlobal: hide }); out.updated++; }
        catch { out.failed++; }
      }
    }
    return out;
  },

  // The toggle is SYMMETRIC (decided Dec 9, 2026, Make It Real fork):
  // ON re-stamps every existing score doc to hidden, OFF re-stamps
  // every existing doc back to visible. A future-only OFF would strand
  // the player in the mirror image of the original bug — visible in
  // name, still hidden on every board they had already posted to until
  // they beat each score. The Friends-panel copy under the toggle
  // states this scope exactly. When any doc fails to re-stamp the
  // result is { ok: false, partial: true, restamp } — the local flag
  // still flips (new submits stamp correctly), but the caller MUST NOT
  // present the change as fully applied; the UI surfaces the partial
  // state and the retry path (toggle off and on again).
  async setHideFromGlobal(v) {
    if (!this.profile) return { ok: false, reason: 'guest' };
    const hide = !!v;
    this.profile.hideFromGlobal = hide;
    this.saveProfile();
    let restamp = { updated: 0, failed: 0, total: 0, skipped: true };
    if (this.signedIn) {
      try { await this._syncPlayerDoc(); } catch {}
      try { restamp = await this._restampOwnScoreDocs(hide); }
      catch { restamp = { ...restamp, failed: restamp.failed + 1, skipped: false }; }
    }
    this._notify();
    if (restamp.failed > 0) {
      return { ok: false, reason: 'restamp-partial', partial: true, hideFromGlobal: hide, restamp };
    }
    return { ok: true, hideFromGlobal: hide, restamp };
  },

  // Called at game over (main.js finishGame). Merges local progress into
  // the cloud player doc when signed in; no-op for guests. Never throws.
  async recordGame() {
    if (!this.signedIn) return { ok: false, reason: 'guest' };
    return this._syncPlayerDoc();
  },

  // --- Account deletion (two-step in the UI; this does the wipe) ---
  // Every remote step is attempted independently and failures are
  // COLLECTED, never fatal: the old flow ran the challenge deletes in
  // one batch that the rules (challenges are never deletable) always
  // rejected, so the whole wipe aborted — player doc and scores already
  // gone, auth user never deleted, local data never wiped — for anyone
  // who had ever played a challenge (Dec 9, 2026 review fix).
  // Challenges are SCRUBBED, not deleted: my name becomes
  // 'Deleted player' and my scores entry is removed, preserving the
  // opponent's record (the rules allow exactly this). Friend requests
  // are deleted in BOTH directions (the rules allow sender or receiver
  // to delete). The auth user is deleted last; then the local wipe runs
  // regardless. Returns { ok: true } on a clean wipe, or
  // { ok: true, partial: true, failed: [...] } when some remote data
  // survived — the UI says so honestly. The one hard stop is
  // auth/requires-recent-login on the auth-user delete: nothing local
  // is wiped then, so the player can re-auth and retry the whole flow
  // (every step is idempotent — already-deleted docs just come back
  // empty).
  async deleteAccount() {
    const fb = await this.ensureFirebase();
    const failed = [];
    if (fb && fb.user) {
      const uid = fb.user.uid;
      const db = fb.db;
      const attempt = async (label, fn) => { try { await fn(); } catch { failed.push(label); } };
      const deleteQuery = async (coll, field) => {
        const snap = await db.collection(coll).where(field, '==', uid).get();
        if (snap.empty) return;
        const batch = db.batch();
        snap.forEach((d) => batch.delete(d.ref));
        await batch.commit();
      };
      await attempt('profile', () => db.collection(COLLECTIONS.players).doc(uid).delete());
      // Friend-code directory entry (owner-only delete under the rules,
      // so a failure here can only linger, never be cleaned by others).
      if (this.profile?.friendCode) {
        await attempt('friend-code', () => db.collection(COLLECTIONS.friendCodes).doc(this.profile.friendCode).delete());
      }
      await attempt('scores', async () => {
        for (const coll of [COLLECTIONS.scoresDaily, COLLECTIONS.scoresWeekly]) await deleteQuery(coll, 'uid');
      });
      await attempt('friend-requests', async () => {
        for (const field of ['fromUid', 'toUid']) await deleteQuery(COLLECTIONS.friendRequests, field);
      });
      await attempt('challenges', async () => {
        for (const field of ['fromUid', 'toUid']) {
          const snap = await db.collection(COLLECTIONS.challenges).where(field, '==', uid).get();
          for (const d of snap.docs) {
            const ch = d.data();
            const scores = { ...(ch.scores || {}) };
            delete scores[uid];
            const scrub = { scores };
            if (ch.fromUid === uid) scrub.fromName = 'Deleted player';
            if (ch.toUid === uid) scrub.toName = 'Deleted player';
            await d.ref.update(scrub);
          }
        }
      });
      try {
        await fb.user.delete();
      } catch (e) {
        // Deleting needs a recent sign-in; an old session must re-auth
        // first (sign out + back in) instead of retrying blindly.
        if (e && e.code === 'auth/requires-recent-login') return { ok: false, reason: 'reauth-required' };
        failed.push('auth-user');
      }
    }
    for (const k of ACCOUNT_DATA_KEYS) { try { localStorage.removeItem(k); } catch {} }
    this.fb = null;
    this._sessionPhotoURL = '';
    this.profile = this.freshGuestProfile();
    this.saveProfile();
    Analytics.log('account_deleted', { partial: failed.length > 0 });
    this._notify();
    return failed.length ? { ok: true, partial: true, failed } : { ok: true };
  },

  debugState() {
    return {
      status: this.status, provider: this.profile?.provider || 'guest',
      displayName: this.displayName, friendCode: this.friendCode,
      hideFromGlobal: this.hideFromGlobal, signedIn: this.signedIn,
      configured: isFirebaseConfigured(), facebookEnabled: FACEBOOK_PROVIDER_ENABLED,
      hasCloud: !!this.fb, redirectError: this._redirectError || null,
      // Display-only (never written to Firestore): the signed-in
      // account's email, so the panel can prove which account is in.
      // Guests and pre-load states report ''.
      email: (this.fb && this.fb.user && this.fb.user.email) || '',
    };
  },
};
