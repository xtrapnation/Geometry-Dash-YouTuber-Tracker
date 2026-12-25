// Settings, shared state and small helpers (formatting, escaping, avatars, growth windows). Loaded first; everything else uses these.
// Plain scripts that share one global scope, loaded in the order listed in index.html.
'use strict';

/* ═══════════════ CONFIG ═══════════════ */
const CONFIG = {
  project: 'gd-yt-tracker',
  doc: 'tracker/data',                       // ⚙️ per-site Firestore document
  listUrl: 'data/creators.json',             // last night's list and stats, packed small (js/pack.js) → what visitors download
  picsUrl: 'data/avatars.json',              // every profile picture, in the same order as that list
  milestonesUrl: 'data/milestones.json',     // recently passed milestones
  backupUrl: 'backups/tracker-data.json',    // the same list in full, committed daily by the GitHub Action (the fallback, and what the owner tools use)
  avatarsUrl: 'backups/avatars.json',        // channelId → avatar, kept out of Firestore to stay under its 1 MB limit
  // Graphs use the creator's own small file (v/<channel id>.json). These hold everyone's history and are only the fallback:
  historyUrl: 'backups/history.json',        // daily subs/views, last 30 nights
  fixesUrl: 'backups/view-fixes.json',       // days where unlisted / re-listed videos were taken out of view gains
  highlightsUrl: 'backups/highlights.json',  // top uploads this week + biggest days
  candidatesUrl: 'backups/candidates.json',  // channels the nightly search found, for the owner to review
  changesUrl: 'backups/auto-changes.json',   // names / upload statuses the nightly job changed
  driftUrl: 'backups/drift.json',            // tracked channels that may not be mostly GD any more, Inactive ones that make GD again, and Shorts / Longform labels that look wrong
  quotaUrl: 'backups/quota.json',            // YouTube units used per night, for the owner
  quotaOther: ['Gorilla Tag', '/gorilla-tag/backups/quota.json'],   // the other tracker has the same 10,000 a day
  labelsUrl: 'backups/label-fixes.json',      // other labels that look wrong, for the owner to check (written by hand)
  localKey: 'gd-tracker-v2-local',           // ⚙️ must be unique per site (all sites on channelranks.com share storage)
  localAtKey: 'gd-tracker-v2-at',            // ⚙️ when that copy's stats were made (read by the script at the top of index.html)
  themeKey: 'gd-theme',
  clientId: '435236222119-ngk4j1an812ell5cee5tcf1o7r97nf20.apps.googleusercontent.com',
  owners: ['101152331708242621748'],
  siteUrl: 'https://channelranks.com/geometry-dash/',  // ⚙️ shared links always point here (not localhost)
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

// Newest first. The header button shows the first version. date = when it went live (YYYY-MM-DD), shown in the "What's new" list.
const UPDATES = [
  { version: '1.8', date: '2026-12-26', text: 'Every day has a new game: who has more subscribers? Favourites start with their newest videos, can be taken to another device with a link, and show when somebody uploaded since you last looked. A creator, two creators side by side or your favourites become a picture to post. A creator\'s window shows similar channels and the next milestone, and links to a creator open faster. Top uploads shows one video per creator and no live streams. New lists: small YouTubers to watch, and YouTubers who stopped uploading. On phones a window closes when you pull it down.' },
  { version: '1.7', date: '2026-12-25', text: 'Top uploads shows big pictures, and a creator opens with the graph and their videos first. Compare and Favourites suggest creators to start with. Search copes with typing mistakes. On phones the search box comes first and all filters are behind one button. Every creator page has a graph, and there is a button to the Gorilla Tag tracker. Graphs show the last 7 or 28 days. The tracker has a new name and logo.' },
  { version: '1.6', date: '2026-12-23', text: 'The tracker moved to channelranks.com, and Gorilla Tag has its own tracker there. Old links still work. Favourites are saved in your browser per address, so please add yours again. Loads much faster, works better on phones and with a keyboard, and the Back button closes a creator instead of leaving the site. Search also finds @handles and names in fancy letters. New pages with the most subscribed Geometry Dash YouTubers in English and Spanish, and one with every creator. The logo leads to the front page, which searches both games.' },
  { version: '1.5', date: '2026-12-15', text: 'Tabs for Creators, Rankings, Top uploads, Compare, Milestones and Favourites, compact rows, and links that keep every setting. Now tracking 2,000+ Geometry Dash YouTubers (1,000+ added). Creator pages with graphs, banners and recent videos, compare creators, favourites, stats & rankings, top uploads, shareable links and CSV export. Names and upload status now update automatically.' },
  { version: '1.4', date: '2026-11-27', text: 'Full redesign, stats now update automatically every day, much faster loading.' },
  { version: '1.3', date: '2026-05-01', text: 'Website redesign, added fastest growing channels, bug fixes.' },
  { version: '1.2', date: '2026-04-30', text: 'Added view/subscriber growth tracking. Added white theme, fixed sorting bugs.' },
  { version: '1.1', date: '2026-04-27', text: 'Added 150+ new creators and language tags for every channel.' },
];

const LANG_CODES = { english: 'EN', spanish: 'ES', russian: 'RU', vietnamese: 'VI', german: 'DE', polish: 'PL', french: 'FR', japanese: 'JA', portuguese: 'PT', korean: 'KO', indonesian: 'ID', finnish: 'FI', italian: 'IT', turkish: 'TR', arabic: 'AR' };
// 'no' is shown as Inactive (the stored value stays 'no')
const UPLOAD = { yes: 'Active', rare: 'Rarely', no: 'Inactive' };
// marked as stopped, but the nightly update still sees uploads, about other things (movedOn)
const statusName = (c) => (c.uploading === 'no' && c.movedOn ? 'Moved on' : UPLOAD[c.uploading] || '—');
const statusHtml = (c) => `<span class="status ${esc(c.uploading)}"${c.uploading === 'no' && c.movedOn ? ' title="Still uploads, but hardly any Geometry Dash videos any more"' : ''}><i></i>${statusName(c)}</span>`;
const STAT_FIELDS = ['subscribers', 'totalViews', 'fetchedAt',
  'videoCount', 'uploads1d', 'uploads7d', 'uploads28d', 'uploadsCapped', 'uploads120d', 'lastUploadAt',
  'medianViews', 'medianOf', 'uploadWeeks', 'movedOn', 'goneSince', 'goneChecks', 'addedAt', 'handle',
  'subGrowth1d', 'subGrowth7d', 'subGrowth28d', 'viewGrowth1d', 'viewGrowth7d', 'viewGrowth28d'];
const RECENT_PAGES = 20; // up to 1,000 recent videos per channel when counting uploads in the last 28 days

/* ═══════════════ STATE ═══════════════ */
const state = {
  creators: [],
  updatedAt: null,
  docUpdateTime: null,   // Firestore version we loaded; writes are rejected if someone saved since
  // null while loading, then 'local' (this browser's copy) or 'nightly' (last night's file) until Firestore has answered,
  // 'live' (checked against Firestore), 'backup' (Firestore can't be reached) or 'none' (nothing loaded)
  source: null,
  settled: false,        // true once start-up has completely finished: the final list is on screen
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
  pics: {},              // profile pictures known so far, by channel id (Firestore doesn't have them)
  picsAt: null,          // when all of them were last downloaded
  backupIds: null,       // channel ids in the nightly file
};

/* ═══════════════ HELPERS ═══════════════ */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : '#');
// Links that open a channel go to its id: the stored link can hold an old @handle that no longer works.
const ytLink = (c) => (/^UC[\w-]{22}$/.test(c.channelId || '') ? 'https://www.youtube.com/channel/' + c.channelId : safeUrl(c.url));
// The tab title names the open creator or comparison (handy in history, bookmarks and shared tabs).
const BASE_TITLE = document.title;
const setTitle = (what) => { document.title = what ? `${what} | ChannelRanks: Geometry Dash` : BASE_TITLE; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// fetch() with a time limit, so a slow or stuck server never leaves the page waiting forever.
// Errors carry .status (HTTP code) or .reason ('timeout' / 'offline' / 'network') for clearer messages.
// 'no-cache' asks the server if the file changed (if not, nothing is downloaded again).
async function getJson(url, { timeout = 15000, cache = 'no-cache', priority } = {}) {
  const early = window.gdEarly?.[url];     // already on its way (see the script at the top of index.html); used once
  if (early) delete window.gdEarly[url];
  const ctl = new AbortController();
  let timer;
  const late = new Promise((_, no) => { timer = setTimeout(() => { no(Object.assign(new Error('timeout'), { name: 'AbortError' })); ctl.abort(); }, timeout); });
  const get = async () => {
    const res = await (early || fetch(url, { cache, signal: ctl.signal, ...(priority ? { priority } : {}) }));
    if (!res.ok) throw Object.assign(new Error('HTTP ' + res.status), { status: res.status });
    return res.json();
  };
  try { return await Promise.race([get(), late]); }
  catch (e) {
    if (e.status || e.name === 'SyntaxError') throw e;   // an error page, or a file that got here but isn't valid
    const reason = e.name === 'AbortError' ? 'timeout' : navigator.onLine === false ? 'offline' : 'network';
    throw Object.assign(new Error(reason), { reason });
  } finally { clearTimeout(timer); }
}
// Run something once the browser has nothing better to do
const whenIdle = (fn, timeout = 4000) => (window.requestIdleCallback ? requestIdleCallback(fn, { timeout }) : setTimeout(fn, 1200));
// Load one of the site's scripts or stylesheets that isn't in index.html, with the same ?v= as this file
const ASSET_V = (/\?v=[^&]+/.exec(document.currentScript?.src || '') || [''])[0];
const loadScript = (src) => new Promise((res, rej) => { document.head.append(Object.assign(document.createElement('script'), { src, async: true, onload: () => res(), onerror: () => rej(new Error("couldn't load " + src)) })); });
const loadStyle = (href) => new Promise((res, rej) => { document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href, onload: () => res(), onerror: () => rej(new Error("couldn't load " + href)) })); });
// a short sentence for a failed load ("… Check your connection." etc.)
const loadErrorText = (e) => (e?.reason === 'offline' ? "You're offline." : e?.reason === 'timeout' ? 'The server took too long to answer.' : e?.status >= 500 ? 'The server had a problem.' : "Couldn't connect.");
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const langKey = (c) => (c.language || 'English').trim().toLowerCase();
const langCode = (c) => LANG_CODES[langKey(c)] || langKey(c).slice(0, 2).toUpperCase();
// Avatars are stored short (path only) to keep the database under Firestore's 1 MB document limit.
const AV_HOST = 'https://yt3.ggpht.com/', AV_TAIL = '-c-k-c0x00ffffff-no-rj';
const avatarUrl = (u) => (!u ? '' : /^https?:/.test(u) ? u : AV_HOST + u + '=s240' + AV_TAIL);
const packAvatar = (u) => { const m = /^https:\/\/yt3\.(?:ggpht|googleusercontent)\.com\/([^=?#]+)=s\d+-c-k-c0x00ffffff-no-rj$/.exec(u || ''); return m ? m[1] : u; };
// (-l80: the same picture, about 40% smaller. The nightly job writes the same address in the ready-made rows)
const smallAvatar = (u) => (u ? avatarUrl(u).replace(/=s\d+-(.*)$/, '=s88-$1-l80') : '');

// 1.5K, 12K, 3.4M. Each unit starts where the one below would round up to a thousand: 999,500 is "1M", never "1000K".
// (scripts/creator-page.mjs writes numbers the same way)
function fmtN(n) {
  if (n == null) return '—';
  const a = Math.abs(n), cut = (x, d) => x.toFixed(d).replace(/\.?0+$/, '');
  const s = a >= 999.5e6 ? cut(a / 1e9, 2) + 'B' : a >= 999.5e3 ? cut(a / 1e6, 2) + 'M' : a >= 9950 ? Math.round(a / 1e3) + 'K' : a >= 1e3 ? cut(a / 1e3, 1) + 'K' : a.toLocaleString('en-US');
  return (n < 0 ? '−' : '') + s;
}
// Always three digits, like YouTube (9.99K, 10.0K, 100K, 1.00M).
function fmtSubs(n) {
  if (n == null) return '—';
  const a = Math.abs(n);
  let s;
  if (a >= 9.995e6) s = (a / 1e6).toFixed(1) + 'M';
  else if (a >= 999.5e3) s = (a / 1e6).toFixed(2) + 'M';
  else if (a >= 99.95e3) s = Math.round(a / 1e3) + 'K';
  else if (a >= 9.995e3) s = (a / 1e3).toFixed(1) + 'K';
  else if (a >= 1e3) s = (a / 1e3).toFixed(2) + 'K';
  else s = a.toLocaleString('en-US');
  return (n < 0 ? '−' : '') + s;
}
const fmtG = (n) => (n == null ? '—' : n === 0 ? '0' : (n > 0 ? '+' : '−') + fmtN(Math.abs(n)));
// A percentage: "+0.4%", "−12%". Too little for one decimal is "0%", not "+0.0%"
const fmtPct = (p) => { const s = Math.abs(p).toFixed(Math.abs(p) >= 9.95 ? 0 : 1); return s === '0.0' ? '0%' : `${p > 0 ? '+' : '−'}${s}%`; };
// Growth over the selected period (24h / 7d / 28d), computed nightly from daily history. null = "—" (not known yet, or reset)
const winKey = () => state.uploadWin;
const winLabel = (w = winKey()) => (w === 1 ? '24h' : w + 'd');
const subDelta = (c) => c[`subGrowth${winKey()}d`] ?? null;
const viewDelta = (c) => c[`viewGrowth${winKey()}d`] ?? null;
// Views grow ~100× faster than subs, so they get a 100× scale (otherwise every view pill is pink).
function tier(n, scale = 1) {
  if (n == null) return 't-none';
  if (n < 0) return 't-neg';
  if (n === 0) return 't-zero';
  if (n >= 10000 * scale) return 't-mega';
  if (n >= 5000 * scale) return 't-100k';
  if (n >= 1000 * scale) return 't-big';
  if (n >= 500 * scale) return 't-good';
  if (n >= 100 * scale) return 't-small';
  return 't-none';
}
function timeAgo(ts) {
  if (!ts) return '';
  const m = Math.floor((Date.now() - new Date(ts).getTime()) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return m + 'm ago';
  const h = Math.floor(m / 60);
  if (h < 24) return h + 'h ago';
  const d = Math.floor(h / 24), mo = Math.max(2, Math.floor(d / 30.4));
  return d === 1 ? 'yesterday' : d < 60 ? d + 'd ago' : mo < 24 ? mo + 'mo ago' : Math.floor(d / 365) + 'y ago';
}
function toast(text, kind = '', ms = 0) {
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.textContent = text;
  // an open window covers the whole page, so messages go inside it until it's closed
  const box = $('#toasts'), win = $$('dialog[open]').pop();
  if (win && !win.contains(box)) { win.append(box); win.addEventListener('close', () => document.body.append(box), { once: true }); }
  for (const t of [...box.children]) if (t.textContent === text) t.remove();       // the same message twice: only the new one
  box.append(el);
  setTimeout(() => el.remove(), Math.max(ms, kind === 'err' ? 7000 : 3500, text.length * 80));     // long ones stay long enough to read
  return el;
}
const plural = (n, w) => `${n.toLocaleString('en-US')} ${w}${n === 1 ? '' : 's'}`;
function setSync(s) { $('#sync-dot').className = 'sync-dot ' + s; }
