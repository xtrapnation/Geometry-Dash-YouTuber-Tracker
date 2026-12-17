// Settings, shared state and small helpers (formatting, escaping, avatars, growth windows). Loaded first; everything else uses these.
// Plain scripts that share one global scope, loaded in the order listed in index.html.
'use strict';

/* ═══════════════ CONFIG ═══════════════ */
const CONFIG = {
  project: 'gd-yt-tracker',
  doc: 'tracker/data',                       // ⚙️ per-site Firestore document
  backupUrl: 'backups/tracker-data.json',    // committed daily by the GitHub Action
  avatarsUrl: 'backups/avatars.json',        // channelId → avatar, kept out of Firestore to stay under its 1 MB limit
  historyUrl: 'backups/history.json',        // daily subs/views, last 35 days (graphs)
  weeklyUrl: 'backups/history-weekly.json',  // one snapshot a week, all time (graphs)
  fixesUrl: 'backups/view-fixes.json',       // days where unlisted / re-listed videos were taken out of view gains
  highlightsUrl: 'backups/highlights.json',  // top uploads this week + biggest days
  candidatesUrl: 'backups/candidates.json',  // channels the nightly search found, for the owner to review
  changesUrl: 'backups/auto-changes.json',   // names / upload statuses the nightly job changed
  driftUrl: 'backups/drift.json',            // tracked channels that may not be mostly GD any more
  localKey: 'gd-tracker-v2-local',           // ⚙️ must be unique per site (all github.io sites share storage)
  themeKey: 'gd-theme',
  clientId: '435236222119-ngk4j1an812ell5cee5tcf1o7r97nf20.apps.googleusercontent.com',
  owners: ['101152331708242621748'],
  siteUrl: 'https://xtrapnation.github.io/Geometry-Dash-YouTuber-Tracker/',  // ⚙️ shared links always point here (not localhost)
  historyStart: '2026-11-26',                // first day of daily history (Pacific) → when 7d / 28d growth become available
};
// The YouTube key for the admin tools lives only in the owner's own browser, never in the code.
const YT_KEY_STORE = 'gd-tracker-ytkey';
function ytKey() {
  let k = localStorage.getItem(YT_KEY_STORE);
  if (!k) {
    k = (prompt('Paste your YouTube API key for the admin tools.\nIt is saved only in this browser.') || '').trim();
    if (!k) throw new Error('No YouTube API key set');
    localStorage.setItem(YT_KEY_STORE, k);
  }
  return k;
}
// A rejected key is forgotten so the next try asks again.
function ytKeyCheck(msg) {
  if (/api key|API_KEY|referer/i.test(msg || '')) localStorage.removeItem(YT_KEY_STORE);
}
const FS_ROOT = `https://firestore.googleapis.com/v1/projects/${CONFIG.project}/databases/(default)/documents`;
const FS_URL = `${FS_ROOT}/${CONFIG.doc}`;
const YT = 'https://www.googleapis.com/youtube/v3';

// Newest first. The header button shows the first version.
// Newest first. date = when it went live (YYYY-MM-DD), shown in the "What's new" list.
const UPDATES = [
  { version: '1.5', date: '2026-12-15', text: 'Tabs for Creators, Rankings, Top uploads, Compare, Milestones and Favourites, compact rows, and links that keep every setting. Now tracking 2,000+ Geometry Dash YouTubers (1,000+ added). Creator pages with graphs, banners and recent videos, compare creators, favourites, stats & rankings, top uploads, shareable links and CSV export. Names and upload status now update automatically.' },
  { version: '1.4', date: '2026-11-27', text: 'Full redesign, stats now update automatically every day, much faster loading.' },
  { version: '1.3', date: '2026-05-01', text: 'Website redesign, added fastest growing channels, bug fixes.' },
  { version: '1.2', date: '2026-04-30', text: 'Added view/subscriber growth tracking. Added white theme, fixed sorting bugs.' },
  { version: '1.1', date: '2026-04-27', text: 'Added 150+ new creators and language tags for every channel.' },
];

const LANG_CODES = { english: 'EN', spanish: 'ES', russian: 'RU', vietnamese: 'VI', german: 'DE', polish: 'PL', french: 'FR', japanese: 'JA', portuguese: 'PT', korean: 'KO', indonesian: 'ID', finnish: 'FI', italian: 'IT', turkish: 'TR', arabic: 'AR' };
// 'no' is shown as Inactive (the stored value stays 'no')
const UPLOAD = { yes: 'Active', rare: 'Rarely', no: 'Inactive' };
const STAT_FIELDS = ['subscribers', 'totalViews', 'fetchedAt',
  'videoCount', 'uploads1d', 'uploads7d', 'uploads28d', 'uploadsCapped', 'uploads120d', 'lastUploadAt',
  'medianViews', 'medianOf', 'uploadWeeks', 'goneSince', 'goneChecks', 'addedAt',
  'subGrowth1d', 'subGrowth7d', 'subGrowth28d', 'viewGrowth1d', 'viewGrowth7d', 'viewGrowth28d'];
const RECENT_PAGES = 20; // up to 1,000 recent videos per channel when counting uploads in the last 28 days

/* ═══════════════ STATE ═══════════════ */
const state = {
  creators: [],
  updatedAt: null,
  docUpdateTime: null,   // Firestore version we loaded; writes are rejected if someone saved since
  source: null,          // null while loading, then 'live' | 'backup' | 'local', or 'none' if nothing loaded
  loadError: null,       // why nothing loaded (see getJson), for the message in the table
  sortKey: 'subscribers', sortDir: -1,
  q: '', type: '',
  range: { subs: null, views: null },   // [loIndex, hiIndex] into RANGE_STOPS, or null = any
  filters: { upload: new Set(), lang: new Set() },
  moversKind: 'views',
  favs: new Set((() => { try { return JSON.parse(localStorage.getItem('gd-favs') || '[]'); } catch (e) { return []; } })()),
  favOnly: false,
  view: 'creators',  // the tab that's showing: creators, rankings, uploads, compare, milestones or favourites
  compactRows: (() => { try { return localStorage.getItem('gd-compact') === '1'; } catch (e) { return false; } })(),
  uploadWin: 1,          // 1, 7 or 28 days for the recent-uploads column
  token: null, isOwner: false,
  editId: null,
  fetching: false, stopFetch: false,
  statsAt: null,         // when the nightly stats file was made; stats newer than this are saved to Firestore
  backupIds: null,       // channel ids in the nightly file
  touched: new Set(),    // creators edited in this tab (their settings win over the server's on a save conflict)
};

/* ═══════════════ HELPERS ═══════════════ */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : '#');
// The tab title names the open creator or comparison (handy in history, bookmarks and shared tabs).
const BASE_TITLE = document.title;
const setTitle = (what) => { document.title = what ? `${what} | GD YouTuber Tracker` : BASE_TITLE; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// fetch() with a time limit, so a slow or stuck server never leaves the page waiting forever.
// Errors carry .status (HTTP code) or .reason ('timeout' / 'offline' / 'network') for clearer messages.
async function getJson(url, { timeout = 15000, cache = 'no-cache' } = {}) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const res = await fetch(url, { cache, signal: ctl.signal });
    if (!res.ok) throw Object.assign(new Error('HTTP ' + res.status), { status: res.status });
    return await res.json();
  } catch (e) {
    if (e.status) throw e;
    const reason = e.name === 'AbortError' ? 'timeout' : navigator.onLine === false ? 'offline' : 'network';
    throw Object.assign(new Error(reason), { reason });
  } finally { clearTimeout(timer); }
}
// a short sentence for a failed load ("… Check your connection." etc.)
const loadErrorText = (e) => (e?.reason === 'offline' ? "You're offline." : e?.reason === 'timeout' ? 'The server took too long to answer.' : e?.status >= 500 ? 'The server had a problem.' : "Couldn't connect.");
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const langKey = (c) => (c.language || 'English').trim().toLowerCase();
const langCode = (c) => LANG_CODES[langKey(c)] || langKey(c).slice(0, 2).toUpperCase();
// Avatars are stored short (path only) to keep the database under Firestore's 1 MB document limit.
const AV_HOST = 'https://yt3.ggpht.com/', AV_TAIL = '-c-k-c0x00ffffff-no-rj';
const avatarUrl = (u) => (!u ? '' : /^https?:/.test(u) ? u : AV_HOST + u + '=s240' + AV_TAIL);
const packAvatar = (u) => { const m = /^https:\/\/yt3\.(?:ggpht|googleusercontent)\.com\/([^=?#]+)=s\d+-c-k-c0x00ffffff-no-rj$/.exec(u || ''); return m ? m[1] : u; };
const smallAvatar = (u) => (u ? avatarUrl(u).replace(/=s\d+-/, '=s88-') : '');

function fmtN(n) {
  if (n == null) return '—';
  const a = Math.abs(n);
  let s;
  if (a >= 1e9) s = (a / 1e9).toFixed(2).replace(/\.?0+$/, '') + 'B';
  else if (a >= 1e6) s = (a / 1e6).toFixed(2).replace(/\.?0+$/, '') + 'M';
  else if (a >= 1e3) s = Math.round(a / 1e3) + 'K';
  else s = a.toLocaleString();
  return (n < 0 ? '-' : '') + s;
}
function fmtSubs(n) {
  if (n == null) return '—';
  const a = Math.abs(n);
  let s;
  if (a >= 10e6) s = (a / 1e6).toFixed(1) + 'M';
  else if (a >= 1e6) s = (a / 1e6).toFixed(2) + 'M';
  else if (a >= 1e5) s = Math.round(a / 1e3) + 'K';
  else if (a >= 1e4) s = (a / 1e3).toFixed(1) + 'K';
  else if (a >= 1e3) s = (a / 1e3).toFixed(2) + 'K';
  else s = a.toLocaleString();
  return (n < 0 ? '-' : '') + s;
}
const fmtG = (n) => (n == null ? '—' : n === 0 ? '0' : (n > 0 ? '+' : '−') + fmtN(Math.abs(n)));
// Growth over the selected period (24h / 7d / 28d), computed nightly from daily history.
// For 24h, fall back to "change since the previous update" until the history exists.
const winKey = () => state.uploadWin;
const winLabel = (w = winKey()) => (w === 1 ? '24h' : w + 'd');
// The fallback only applies to creators the nightly job hasn't processed yet (field missing entirely);
// null means "—" on purpose, e.g. after a growth reset.
const subDelta = (c) => (c[`subGrowth${winKey()}d`] !== undefined ? c[`subGrowth${winKey()}d`]
  : winKey() === 1 && c.prevSubscribers != null && c.subscribers != null ? c.subscribers - c.prevSubscribers : null);
const viewDelta = (c) => (c[`viewGrowth${winKey()}d`] !== undefined ? c[`viewGrowth${winKey()}d`]
  : winKey() === 1 && c.prevTotalViews != null && c.totalViews != null ? c.totalViews - c.prevTotalViews : null);
// Views grow ~100× faster than subs, so they get a 100× scale (otherwise every view pill is pink).
function tier(n, scale = 1) {
  if (n == null) return 't-none';
  if (n < 0) return 't-neg';
  if (n === 0) return 't-zero';
  if (n >= 200000 * scale) return 't-mega';
  if (n >= 100000 * scale) return 't-100k';
  if (n >= 50000 * scale) return 't-big';
  if (n >= 25000 * scale) return 't-good';
  if (n >= 10000 * scale) return 't-small';
  return 't-none';
}
function timeAgo(ts) {
  if (!ts) return '';
  const m = Math.floor((Date.now() - new Date(ts).getTime()) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return m + 'm ago';
  const h = Math.floor(m / 60);
  if (h < 24) return h + 'h ago';
  const d = Math.floor(h / 24);
  return d === 1 ? 'yesterday' : d + 'd ago';
}
function toast(text, kind = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.textContent = text;
  $('#toasts').append(el);
  setTimeout(() => el.remove(), kind === 'err' ? 7000 : 3500);
}
function setSync(s) { $('#sync-dot').className = 'sync-dot ' + s; }
