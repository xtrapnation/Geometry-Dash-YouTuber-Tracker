// Anonymous visit counting, on the site and on the pages of their own (c/, the "Most subscribed" page, es/).
// The site loads it after the other scripts. On those pages it's the only one, and the tag says which page it is:
//   <script defer src="../js/visits.js" data-page="creator page" data-id="<channel id>">
// Everything is one visit: whoever comes in on a creator's page and goes on to the site is counted once, with the place
// they really came from.
'use strict';

// No cookies, no IP addresses, no personal data: a random id kept in this browser tells repeat visits apart.
// A visit starts when the page is opened after 30+ minutes away, so refreshing doesn't count as a new visit.
// Time is only counted while the tab is in front and being used (a click, scroll or key in the last 2 minutes).
// Nothing is sent before the first click, tap, key or mouse movement: robots that only open the page don't do any of
// those, and each of them would be one more new visitor.
// Each visit sends a small record when it starts and again when the tab is hidden or closed; the nightly job
// adds them up (scripts/analytics.mjs). Your own visits aren't counted once you've signed in on that browser.
// Besides time, a visit records: where it came from (the referring site's name only, or a ?ref= tag on the link),
// the first page, which tabs were used, how many creators were opened (and which, up to 8), how many searches
// (not what was searched), the browser's language and time zone. Nothing that identifies a person.
const VISITS_URL = `${typeof FS_ROOT === 'string' ? FS_ROOT : 'https://firestore.googleapis.com/v1/projects/gd-yt-tracker/databases/(default)/documents'}/visits`;
const visitPage = document.currentScript?.dataset.page || '', visitCreator = document.currentScript?.dataset.id || '';
const VISIT_TABS = { creators: 1, rankings: 2, uploads: 4, compare: 8, milestones: 16, favourites: 32 };
const visitEarly = { tb: 0, co: 0, se: 0, cv: [] };     // what happened before counting started (first page load)
let visitOn = false, visitSearchTimer = 0, visitLastSearch = '';
// The visit so far is kept in the browser's storage, so a reload carries on with it. When that's full it's kept in
// memory instead: with only an old record to go by, every few seconds would look like the start of a new visit.
let visitUnsaved = null;
const loadVisit = () => { if (visitUnsaved) return visitUnsaved; try { return JSON.parse(localStorage.getItem('gd-visit') || 'null'); } catch (e) { return null; } };
const saveVisit = (x) => { try { localStorage.setItem('gd-visit', JSON.stringify(x)); visitUnsaved = null; } catch (e) { visitUnsaved = x; } };
function visitApply(x, kind, val) {
  if (kind === 'view') x.tb |= VISIT_TABS[val] || 0;
  else if (kind === 'search') x.se = Math.min(999, x.se + 1);
  else if (kind === 'creator') {
    x.co = Math.min(999, x.co + 1);
    if (/^UC[\w-]{22}$/.test(val || '') && !x.cv.includes(val) && x.cv.length < 8) x.cv.push(val);
  }
}
function trackVisit(kind, val) {
  try {
    if (!visitOn) { visitApply(visitEarly, kind, val); return; }
    const cur = loadVisit();
    if (!cur?.x) return;
    visitApply(cur.x, kind, val);
    saveVisit(cur);
  } catch (e) {}
}
// a search counts once the box has settled for 1.5 s on 2+ characters (only the count is kept, never the text)
function trackSearch(q) {
  clearTimeout(visitSearchTimer);
  q = (q || '').trim().toLowerCase();
  if (q.length < 2) { visitLastSearch = ''; return; }
  visitSearchTimer = setTimeout(() => { if (q !== visitLastSearch) { visitLastSearch = q; trackVisit('search'); } }, 1500);
}
// One name per place, whether a link says it (?ref= or ?utm_source=, ChatGPT adds "chatgpt.com" to its links) or the browser does
const VISIT_FROM = [[/^(gemini|bard)\.google\.com$/, 'gemini'], [/(^|\.)google\./, 'google'], [/^copilot\.(microsoft\.)?com$/, 'copilot'], [/(^|\.)bing\.com$/, 'bing'],
  [/duckduckgo\.com$/, 'duckduckgo'], [/(^|\.)yahoo\./, 'yahoo'], [/yandex\./, 'yandex'], [/(chatgpt\.com|openai\.com)$/, 'chatgpt'], [/perplexity\.ai$/, 'perplexity'],
  [/(^|\.)claude\.ai$/, 'claude'], [/(^|\.)(youtube\.com|youtu\.be)$/, 'youtube'], [/(reddit\.com$|^com\.reddit\.)/, 'reddit'], [/(discord(app)?\.com$|^com\.discord$)/, 'discord'],
  [/^(t\.co|twitter\.com|x\.com)$/, 'x'], [/github\.com$/, 'github'], [/tiktok\.com$/, 'tiktok'], [/(facebook\.com|fb\.com)$/, 'facebook'], [/instagram\.com$/, 'instagram'],
  [/gdbrowser\.com$/, 'gdbrowser']];
const visitPlace = (host) => (VISIT_FROM.find(([re]) => re.test(host)) || [])[1] || host.slice(0, 24);
function visitSource() {
  const p = new URLSearchParams(location.search);
  const tag = (p.get('ref') || p.get('utm_source') || '').toLowerCase().replace(/[^a-z0-9._-]/g, '');
  if (tag) return visitPlace(tag);
  let u;
  try { u = new URL(document.referrer); } catch (e) { return 'direct'; }
  const h = u.hostname.replace(/^(www|m|l|lm|old|new)\./, '');
  return (h !== location.hostname && visitPlace(h)) || 'direct';
}
function startVisitCounting() {
  try {
    // ?me on any link turns counting off for good on that device (for the owner's phone and other browsers)
    const q = new URLSearchParams(location.search);
    if (q.has('me')) {
      localStorage.setItem('gd-notrack', '1');
      q.delete('me'); history.replaceState(history.state, '', location.pathname + (q.toString() ? '?' + q : '') + location.hash);
      const done = "This browser won't be counted in the visitor numbers any more.";
      if (visitPage) document.querySelector('footer')?.prepend(Object.assign(document.createElement('p'), { textContent: done, role: 'status' }));
      else setTimeout(() => toast(done), 800);
    }
    const how = document.getElementById('not-me');
    if (localStorage.getItem('gd-notrack') && how) how.innerHTML = "<p><b>This browser isn't counted.</b></p>";
    // never count local copies of the site (testing), only the page at its real address
    if (new URL(document.querySelector('link[rel=canonical]').href).hostname !== location.hostname || localStorage.getItem('gd-notrack') || navigator.webdriver || /bot|crawl|spider|slurp|headless|lighthouse|preview|facebookexternalhit|embedly/i.test(navigator.userAgent)) return;
  } catch (e) { return; }
  const GAP = 30 * 60e3, TICK = 5e3;
  const rnd = () => (crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '') : Math.random().toString(36).slice(2) + Date.now().toString(36)).slice(0, 20);
  let vid = localStorage.getItem('gd-vid');
  const before = loadVisit(), firstEver = !vid || !!(before?.hold && before.nw);      // (hold: here before, but never counted)
  // (a new visitor whose id can't be kept isn't counted: they'd look like somebody new every time)
  if (!vid) try { vid = rnd(); localStorage.setItem('gd-vid', vid); } catch (e) { return; }
  // until the Firestore rule allows the extra fields, fall back to the basic record (checked again after a day)
  const basicOnly = () => { const t = Number(localStorage.getItem('gd-vbasic') || 0); return t && Date.now() - t < 864e5; };
  const post = (id, fields) => fetch(`${VISITS_URL}?documentId=${id}`, { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields }) });
  let waiting = !!before?.hold;                           // for the first sign of a person
  const send = (v) => {
    const xs = JSON.stringify(v.x || null);
    if (v.hold || v.n > 40 || (v.sent === Math.round(v.active) && v.sx === xs) || localStorage.getItem('gd-notrack')) return;
    const n = v.n++; v.sent = Math.round(v.active); v.sx = xs; saveVisit(v);
    const base = { v: { stringValue: vid }, s: { stringValue: v.id }, t: { integerValue: String(v.start) }, d: { integerValue: String(Math.round(v.active)) },
      n: { integerValue: String(n) }, m: { booleanValue: matchMedia('(pointer: coarse)').matches }, nw: { booleanValue: !!v.nw } };
    const x = v.x || {};
    const str = (s) => ({ stringValue: String(s || '') }), int = (k) => ({ integerValue: String(Math.max(0, Math.min(999, x[k] | 0))) });
    const full = { ...base, r: str(x.r), l: str(x.l), tb: int('tb'), co: int('co'), se: int('se'), cv: str((x.cv || []).join(',')), lg: str(x.lg), z: str(x.z) };
    if (basicOnly() || !v.x) { post(`${v.id}-${n}`, base).catch(() => {}); return; }
    post(`${v.id}-${n}`, full).then((r) => {
      if (r.status === 403 || r.status === 400) { try { localStorage.setItem('gd-vbasic', String(Date.now())); } catch (e) {} post(`${v.id}-${n}`, base).catch(() => {}); }
    }).catch(() => {});
  };
  const begin = (now, nw, early) => {
    const h = location.hash.slice(1);
    const land = visitPage || (/^c=/.test(h) ? 'creator' : (h.match(/^(rankings|uploads|compare|milestones|favourites)/) || [])[1] || 'creators');
    let z = ''; try { z = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) {}
    const x = { r: visitSource(), l: land, tb: 0, co: 0, se: 0, cv: [], lg: (navigator.language || '').slice(0, 12), z: z.slice(0, 40) };
    if (early) { x.tb = early.tb; x.co = early.co; x.se = early.se; x.cv = early.cv.slice(0, 8); }
    x.tb |= VISIT_TABS[land] || 0;
    const v = { id: rnd(), start: now, last: now, active: 0, n: 0, sent: -1, nw, x, hold: true }; saveVisit(v); waiting = true; return v;
  };
  // what counts as seen when a visit starts here: the tab that's showing, or the creator whose page it is
  const seen = () => { const x = { tb: 0, co: 0, se: 0, cv: [] }; if (!visitPage) visitApply(x, 'view', state.view); else if (visitCreator) visitApply(x, 'creator', visitCreator); return x; };
  if (visitPage) Object.assign(visitEarly, seen());
  const v = loadVisit();
  if (!v || Date.now() - v.last > GAP) begin(Date.now(), firstEver, visitEarly);
  else if (v.x) {   // a reload in the same visit
    v.x.tb |= visitEarly.tb; v.x.co = Math.min(999, v.x.co + visitEarly.co); v.x.se = Math.min(999, v.x.se + visitEarly.se);
    for (const id of visitEarly.cv) if (!v.x.cv.includes(id) && v.x.cv.length < 8) v.x.cv.push(id);
    saveVisit(v);
  }
  // the ?ref= tag has done its job: take it out of the address so a copied link doesn't carry it on
  try {
    const u = new URL(location.href);
    if (u.searchParams.has('ref') || u.searchParams.has('utm_source')) {
      for (const k of ['ref', 'utm_source', 'utm_medium', 'utm_campaign']) u.searchParams.delete(k);
      history.replaceState(history.state, '', u.pathname + u.search + u.hash);
    }
  } catch (e) {}
  visitOn = true;
  let lastInput = Date.now();
  let lastReal = 0;                                       // the last sign of a person (a script can scroll the page too)
  const count = (cur) => { waiting = false; if (cur?.hold) { delete cur.hold; saveVisit(cur); send(cur); } };
  const touch = (e) => {
    lastInput = Date.now();
    if (!e?.isTrusted || e.type === 'scroll') return;
    lastReal = lastInput;
    if (waiting) count(loadVisit());
  };
  for (const ev of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'scroll', 'touchstart']) addEventListener(ev, touch, { passive: true, capture: true });
  // Active time is measured exactly (not in whole ticks): from `mark` to now while the tab is in front,
  // stopping 2 minutes after the last input. Leaving the page adds the part since the last tick.
  let lastFlush = Date.now(), mark = document.visibilityState === 'visible' ? Date.now() : 0;
  const accrue = (now) => {
    if (!mark) return loadVisit();
    const until = Math.min(now, lastInput + 120e3);
    let cur = loadVisit();
    if (until > mark) {
      if (!cur || now - cur.last > GAP) { cur = begin(now, false, seen()); if (now - lastReal < 120e3) count(cur); }   // back after a long break with the tab still open
      cur.active += (until - mark) / 1000; cur.last = now; saveVisit(cur);
    }
    mark = now;
    return cur;
  };
  setInterval(() => {
    const now = Date.now();
    if (document.visibilityState !== 'visible') return;
    const cur = accrue(now);
    if (cur && now - lastFlush > 5 * 60e3) { lastFlush = now; send(cur); }
  }, TICK);
  const flush = () => { const cur = accrue(Date.now()); if (cur) send(cur); };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { flush(); mark = 0; } else { touch(); mark = Date.now(); }
  });
  addEventListener('pagehide', () => { flush(); mark = 0; });
}
if (visitPage) startVisitCounting();
