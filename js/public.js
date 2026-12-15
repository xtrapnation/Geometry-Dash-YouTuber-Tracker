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
function openSuggest() {
  $('#sug-url').value = ''; $('#sug-note').value = '';
  $('#sug-msg').textContent = ''; $('#sug-msg').className = 'msg';
  $('#sug-send').disabled = false;
  $('#dlg-suggest').showModal();
  $('#sug-url').focus();
}
async function sendSuggestion() {
  const msg = $('#sug-msg');
  const say = (text, kind) => { msg.textContent = text; msg.className = 'msg ' + (kind || ''); };
  let url = $('#sug-url').value.trim();
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url.replace(/^\/+/, '');
  url = url.replace(/^http:/i, 'https:').replace(/^https:\/\/(www\.|m\.)?youtube\.com/i, 'https://www.youtube.com');
  const id = suggestionId(url);
  if (!id || !/^https:\/\/(www\.youtube\.com|youtu\.be)\//i.test(url)) { say('That doesn\'t look like a YouTube channel link. Paste a link like https://www.youtube.com/@channel', 'err'); return; }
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
      setTimeout(() => $('#dlg-suggest').close(), 2200);
      return;
    }
    if (res.status === 409) say('Someone already suggested this channel. It\'s in the queue.', 'ok');
    else if (res.status === 403) say('Suggestions aren\'t switched on yet. Please try again later.', 'err');
    else say('Couldn\'t send that right now. Please try again in a minute.', 'err');
  } catch (e) { say('Couldn\'t send that right now. Check your connection and try again.', 'err'); }
  $('#sug-send').disabled = false;
}

/* ═══════════════ VISITOR COUNTING (anonymous) ═══════════════ */
// No cookies, no IP addresses, no personal data: a random id kept in this browser tells repeat visits apart.
// A visit starts when the page is opened after 30+ minutes away, so refreshing doesn't count as a new visit.
// Time is only counted while the tab is in front and being used (a click, scroll or key in the last 2 minutes).
// Each visit sends a small record when it starts and again when the tab is hidden or closed; the nightly job
// adds them up (scripts/analytics.mjs). Your own visits aren't counted once you've signed in on that browser.
function startVisitCounting() {
  try {
    if (localStorage.getItem('gd-notrack') || navigator.webdriver || /bot|crawl|spider|slurp|headless|lighthouse|preview|facebookexternalhit|embedly/i.test(navigator.userAgent)) return;
  } catch (e) { return; }
  const GAP = 30 * 60e3, TICK = 15e3;
  const rnd = () => (crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '') : Math.random().toString(36).slice(2) + Date.now().toString(36)).slice(0, 20);
  let vid = localStorage.getItem('gd-vid');
  const firstEver = !vid;
  if (!vid) { vid = rnd(); localStorage.setItem('gd-vid', vid); }
  const load = () => { try { return JSON.parse(localStorage.getItem('gd-visit') || 'null'); } catch (e) { return null; } };
  const save = (x) => { try { localStorage.setItem('gd-visit', JSON.stringify(x)); } catch (e) {} };
  const send = (v) => {
    if (v.n > 40 || v.sent === v.active) return;
    const n = v.n++; v.sent = v.active; save(v);
    const fields = { v: { stringValue: vid }, s: { stringValue: v.id }, t: { integerValue: String(v.start) }, d: { integerValue: String(Math.round(v.active)) },
      n: { integerValue: String(n) }, m: { booleanValue: matchMedia('(pointer: coarse)').matches }, nw: { booleanValue: !!v.nw } };
    fetch(`${FS_ROOT}/visits?documentId=${v.id}-${n}`, { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields }) }).catch(() => {});
  };
  const begin = (now, nw) => { const v = { id: rnd(), start: now, last: now, active: 0, n: 0, sent: -1, nw }; save(v); send(v); return v; };
  let v = load();
  if (!v || Date.now() - v.last > GAP) v = begin(Date.now(), firstEver);
  let lastInput = Date.now();
  const touch = () => { lastInput = Date.now(); };
  for (const ev of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'scroll', 'touchstart']) addEventListener(ev, touch, { passive: true, capture: true });
  let lastFlush = Date.now();
  setInterval(() => {
    const now = Date.now();
    if (document.visibilityState !== 'visible' || now - lastInput > 120e3) return;
    let cur = load();
    if (!cur || now - cur.last > GAP) cur = begin(now, false);      // back after a long break with the tab still open
    cur.active += TICK / 1000; cur.last = now; save(cur);
    if (now - lastFlush > 5 * 60e3) { lastFlush = now; send(cur); }
  }, TICK);
  const flush = () => { const cur = load(); if (cur) send(cur); };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
  addEventListener('pagehide', flush);
}
