// Things any visitor can send: channel suggestions and anonymous visit counting.
// Plain scripts that share one global scope, loaded in the order listed in index.html.
'use strict';

/* ═══════════════ SUGGEST A CHANNEL ═══════════════ */
// same channel = same @handle or UC… id, however the link is written
const chKey = (u) => { const m = /youtube\.com\/(?:(@[^/?#\s]+)|channel\/(UC[\w-]{22}))/i.exec(u || ''); if (!m) return null; if (m[2]) return m[2]; try { return decodeURIComponent(m[1]).toLowerCase(); } catch (e) { return m[1].toLowerCase(); } };
const trackedBy = (url) => { const k = chKey(url); return k ? state.creators.find((c) => chKey(c.url) === k || c.channelId === k) || null : null; };
function suggestionId(url) {
  const k = chKey(url); if (k) return k;
  let m = /(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|live\/))([\w-]{11})/i.exec(url); if (m) return 'v_' + m[1];
  m = /youtube\.com\/(?:c|user)\/([^/?#\s]+)/i.exec(url); if (m) return 'u_' + m[1].toLowerCase();
  return null;
}
let sugClosing = 0, sugNo = 0;       // sugNo: which opening of the form this is. A late answer to an earlier one is ignored
function openSuggest() {
  clearTimeout(sugClosing); sugNo++;
  $('#sug-url').value = ''; $('#sug-note').value = '';
  $('#sug-msg').textContent = ''; $('#sug-msg').className = 'msg';
  $('#sug-send').disabled = false;
  $('#dlg-suggest').showModal();
  $('#sug-url').focus();
}
async function sendSuggestion() {
  const msg = $('#sug-msg');
  const no = sugNo, say = (text, kind) => { if (no !== sugNo) return; msg.textContent = text; msg.className = 'msg ' + (kind || ''); };
  let url = $('#sug-url').value.trim();
  if (/^@[^\s/?#]+$/.test(url)) url = 'youtube.com/' + url;      // just the @name is fine
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url.replace(/^\/+/, '');
  url = url.replace(/^http:/i, 'https:').replace(/^https:\/\/(www\.|m\.)?youtube\.com/i, 'https://www.youtube.com');
  const id = suggestionId(url);
  if (!id || !/^https:\/\/(www\.youtube\.com|youtu\.be)\//i.test(url)) { say('That doesn\'t look like a YouTube channel. Paste a link like https://www.youtube.com/@channel, or type its @name.', 'err'); return; }
  const have = trackedBy(url);
  if (have) { say(`${have.name} is already on the tracker.`, 'ok'); return; }
  const sent = (() => { try { return JSON.parse(localStorage.getItem('gd-sugg') || '[]').filter((t) => t > Date.now() - 864e5); } catch (e) { return []; } })();
  if (sent.length >= 10) { say('Thanks! That\'s plenty for today. Try again tomorrow.', 'err'); return; }
  const note = $('#sug-note').value.trim().slice(0, 300);
  const fields = { url: { stringValue: url.slice(0, 200) } };
  if (note) fields.note = { stringValue: note };
  $('#sug-send').disabled = true;
  try {
    const res = await fetch(`${FS_ROOT}/suggestions?documentId=${encodeURIComponent(id)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields }) });
    if (res.ok) {
      try { localStorage.setItem('gd-sugg', JSON.stringify([...sent, Date.now()])); } catch (e) {}
      say('Thanks! The channel will be checked tonight and reviewed soon after.', 'ok');
      if (no === sugNo) sugClosing = setTimeout(() => $('#dlg-suggest').close(), 2200);
      return;
    }
    if (res.status === 409) say('Someone already suggested this channel. It\'s in the queue.', 'ok');
    else if (res.status === 403) say('Suggestions aren\'t switched on yet. Please try again later.', 'err');
    else say('Couldn\'t send that right now. Please try again in a minute.', 'err');
  } catch (e) { say('Couldn\'t send that right now. Check your connection and try again.', 'err'); }
  if (no === sugNo) $('#sug-send').disabled = false;
}

/* ═══════════════ VISITOR COUNTING (anonymous) ═══════════════ */
// No cookies, no IP addresses, no personal data: a random id kept in this browser tells repeat visits apart.
// A visit starts when the page is opened after 30+ minutes away, so refreshing doesn't count as a new visit.
// Time is only counted while the tab is in front and being used (a click, scroll or key in the last 2 minutes).
// Each visit sends a small record when it starts and again when the tab is hidden or closed; the nightly job
// adds them up (scripts/analytics.mjs). Your own visits aren't counted once you've signed in on that browser.
// Besides time, a visit records: where it came from (the referring site's name only, or a ?ref= tag on the link),
// the first page, which tabs were used, how many creators were opened (and which, up to 8), how many searches
// (not what was searched), the browser's language and time zone. Nothing that identifies a person.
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
function visitSource() {
  const p = new URLSearchParams(location.search);
  const tag = (p.get('ref') || p.get('utm_source') || '').toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 24);
  if (tag) return tag;
  let u;
  try { u = new URL(document.referrer); } catch (e) { return 'direct'; }
  const h = u.hostname.replace(/^(www|m|l|lm|old|new)\./, '');
  if (h === location.hostname) return u.pathname.includes('/c/') ? 'creator page' : 'direct';
  const known = [[/(^|\.)google\./, 'google'], [/(^|\.)bing\.com$/, 'bing'], [/duckduckgo\.com$/, 'duckduckgo'], [/(^|\.)yahoo\./, 'yahoo'],
    [/yandex\./, 'yandex'], [/(^|\.)(youtube\.com|youtu\.be)$/, 'youtube'], [/reddit\.com$/, 'reddit'], [/discord(app)?\.com$/, 'discord'],
    [/^(t\.co|twitter\.com|x\.com)$/, 'x'], [/github\.com$/, 'github'], [/(chatgpt\.com|openai\.com)$/, 'chatgpt'], [/perplexity\.ai$/, 'perplexity'],
    [/tiktok\.com$/, 'tiktok'], [/(facebook\.com|fb\.com)$/, 'facebook'], [/instagram\.com$/, 'instagram'], [/gdbrowser\.com$/, 'gdbrowser']];
  for (const [re, name] of known) if (re.test(h)) return name;
  return h.slice(0, 24) || 'direct';
}
function startVisitCounting() {
  try {
    // ?me on any link turns counting off for good on that device (for the owner's phone and other browsers)
    const q = new URLSearchParams(location.search);
    if (q.has('me')) {
      localStorage.setItem('gd-notrack', '1');
      q.delete('me'); history.replaceState(history.state, '', location.pathname + (q.toString() ? '?' + q : '') + location.hash);
      setTimeout(() => toast("This browser won't be counted in the visitor numbers any more."), 800);
    }
    if (localStorage.getItem('gd-notrack') && $('#not-me')) $('#not-me').innerHTML = "<p><b>This browser isn't counted.</b></p>";
    // never count local copies of the site (testing), only the real one
    if (!/github\.io$/.test(location.hostname) || localStorage.getItem('gd-notrack') || navigator.webdriver || /bot|crawl|spider|slurp|headless|lighthouse|preview|facebookexternalhit|embedly/i.test(navigator.userAgent)) return;
  } catch (e) { return; }
  const GAP = 30 * 60e3, TICK = 5e3;
  const rnd = () => (crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '') : Math.random().toString(36).slice(2) + Date.now().toString(36)).slice(0, 20);
  let vid = localStorage.getItem('gd-vid');
  const firstEver = !vid;
  // (a new visitor whose id can't be kept isn't counted: they'd look like somebody new every time)
  if (!vid) try { vid = rnd(); localStorage.setItem('gd-vid', vid); } catch (e) { return; }
  // until the Firestore rule allows the extra fields, fall back to the basic record (checked again after a day)
  const basicOnly = () => { const t = Number(localStorage.getItem('gd-vbasic') || 0); return t && Date.now() - t < 864e5; };
  const post = (id, fields) => fetch(`${FS_ROOT}/visits?documentId=${id}`, { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields }) });
  const send = (v) => {
    const xs = JSON.stringify(v.x || null);
    if (v.n > 40 || (v.sent === Math.round(v.active) && v.sx === xs) || localStorage.getItem('gd-notrack')) return;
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
    const land = /^c=/.test(h) ? 'creator' : (h.match(/^(rankings|uploads|compare|milestones|favourites)/) || [])[1] || 'creators';
    let z = ''; try { z = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) {}
    const x = { r: visitSource(), l: land, tb: 0, co: 0, se: 0, cv: [], lg: (navigator.language || '').slice(0, 12), z: z.slice(0, 40) };
    if (early) { x.tb = early.tb; x.co = early.co; x.se = early.se; x.cv = early.cv.slice(0, 8); }
    x.tb |= VISIT_TABS[land] || 0;
    const v = { id: rnd(), start: now, last: now, active: 0, n: 0, sent: -1, nw, x }; saveVisit(v); send(v); return v;
  };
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
  const touch = () => { lastInput = Date.now(); };
  for (const ev of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'scroll', 'touchstart']) addEventListener(ev, touch, { passive: true, capture: true });
  // Active time is measured exactly (not in whole ticks): from `mark` to now while the tab is in front,
  // stopping 2 minutes after the last input. Leaving the page adds the part since the last tick.
  let lastFlush = Date.now(), mark = document.visibilityState === 'visible' ? Date.now() : 0;
  const accrue = (now) => {
    if (!mark) return loadVisit();
    const until = Math.min(now, lastInput + 120e3);
    let cur = loadVisit();
    if (until > mark) {
      if (!cur || now - cur.last > GAP) cur = begin(now, false, { tb: VISIT_TABS[state.view] || 0, co: 0, se: 0, cv: [] });   // back after a long break with the tab still open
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
