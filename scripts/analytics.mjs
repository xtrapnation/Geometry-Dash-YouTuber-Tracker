// Visitor counting for ChannelRanks: Geometry Dash — the nightly tally.
//
// The site writes one tiny record per visit to the Firestore collection `visits` (create-only for the public):
//   v  = anonymous visitor id (random, made in the browser, no personal data)
//   s  = visit id   t = visit start (ms)   d = active seconds so far   n = how many times this visit reported
//   m  = on a phone   nw = first visit ever from this browser
//   (optional, newer visits) r = source (referring site's name or ?ref= tag)   l = first page   tb = tabs used (bits)
//   co = creators opened   se = searches   cv = up to 8 opened channel ids   lg = browser language   z = time zone
// A visit sends a record when it starts and again when the tab is hidden / closed (with the time so far),
// so the last record of a visit has its full length.
//
// This script reads them all, adds them to the totals in tracker/analytics (readable only by the owner,
// shown in the site's Visitors window), then deletes the records it read.
//
// tracker/analytics → field `json` (a string), holding:
//   days:     { "YYYY-MM-DD": { visitors, visits, newVisitors, seconds, mobile, hours: [24 visits by Pacific hour],
//               detailed: visits with the extra fields, opened, searches, lengths: [visits <10s, <1m, <5m, <30m, 30m+],
//               src, land, tabs, cre, lang, tz: { name: visits } (each kept to its top entries) } }
//   visitors: { id: [firstDay, lastDay, visits, seconds, daysActive] }   (finished visits only; dropped after 180 idle days)
//   hourly:   { hourIndex: [visits, visitors, new visitors] }  (exact hours, last 8 days)
//   raw:      { visitId: [visitorId, start, seconds, mobile, new, extras|null] }  (visits from the last 3 days, still settling)
//
// All of that is one document, and Firestore takes at most 1 MB per document. What stays:
//   • visitors, visits, newVisitors, seconds, mobile and hours of every day, for good (only once it's full, months over 5 years
//     old get one sum of their hours instead)
//   • the complete lists (src, land, tabs, cre, lang, tz) for as long as the Visitors window shows them day by day (90 days)
//   • after that one set of lists per month, with its detailed, opened, searches and lengths added together, in the row of
//     its last day (`month: true`), so "All time" in the Visitors window still adds up
// A hard check before every save (fit) keeps it under 900 KB however busy the site gets. Always the oldest first, and only as
// much as needed: it cuts the lists of days over 60 days old to their top entries (`cut: 1`), stops listing visitors who
// haven't been here for a month (they're still counted), and so on. The lists of the last 60 days stay complete.
// Notes this script keeps for itself in the same place:
//   months:   { "YYYY-MM": lists }  the complete lists of a month's cut days, until they move into that last row
//   gone:     { last day here: [visitors with 1, 2–3, 4–9, 10–29, 30+ visits, then under 1 min, 1–5 min, 5–30 min, 30 min–2 h,
//               2 h+ in total] }  visitors dropped from `visitors`, only counted (by month once that's over 90 days ago)
//   part:     { day: numbers }  what already left `raw` for a day that's still settling (only after the hard check had to)
//   readTo:   time (ms); every record made before it has been read and counted
//   used:     [day, records read that day]
//
// Env: FIREBASE_SERVICE_ACCOUNT (required unless DRY_RUN=1), DRY_RUN=1 (read + tally, write/delete nothing),
//      FIRST_RUN=1 (there are no totals yet: start new ones. Without it, missing totals are an error)

import crypto from 'node:crypto';

const PROJECT = process.env.FS_PROJECT || 'gd-yt-tracker';
const API = 'https://firestore.googleapis.com/v1/';
const ROOT = `${API}projects/${PROJECT}/databases/(default)/documents`;
const DRY_RUN = process.env.DRY_RUN === '1';
const FIRST_RUN = process.env.FIRST_RUN === '1';
const DAY = 864e5;
const LIMIT = 900e3;             // bytes. The real limit is 1,048,576 for the whole document
const MAX_A_DAY = 15000;         // visit records read per day. The free limits (50,000 reads, 20,000 deletes) are for the whole site
const FULL_DAYS = 60;            // days that keep their complete lists, however full it gets
const RANGE_DAYS = 92;           // the Visitors window shows the last 90 days day by day

// Pacific day and hour of a time, worked out once per hour (writing out dates is slow, and there can be thousands of visits)
const clock = new Map();
function pacific(t) {
  const h = Math.floor(t / 36e5), d = new Date(t);
  if (!clock.has(h)) clock.set(h, [d.toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' }), Number(d.toLocaleString('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', hourCycle: 'h23' }))]);
  return clock.get(h);
}
const pacificDay = (t) => pacific(t)[0];
const pacificHour = (t) => pacific(t)[1];

// one request, tried again after a moment when the connection or the server fails (never when the answer is a clear no)
async function ask(url, opt = {}, tries = 3) {
  for (let a = 1; ; a++) {
    const r = await fetch(url, { ...opt, signal: AbortSignal.timeout(30000) }).catch((e) => ({ ok: false, status: 0, text: async () => e.message }));
    if (r.ok || a >= tries || (r.status > 0 && r.status < 500)) return r;
    await new Promise((k) => setTimeout(k, 1500 * a));
  }
}
async function getAccessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/datastore', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 })}`;
  const sig = crypto.createSign('RSA-SHA256').update(unsigned).sign(sa.private_key, 'base64url');
  const r = await ask('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${sig}` }) });
  if (!r.ok) throw new Error('token: HTTP ' + r.status);
  return (await r.json()).access_token;
}
const val = (v) => (!v ? null : 'integerValue' in v ? Number(v.integerValue) : 'stringValue' in v ? v.stringValue : 'booleanValue' in v ? v.booleanValue : 'doubleValue' in v ? Number(v.doubleValue) : null);

// Visits from ChatGPT came in under two names: links in its answers say "chatgpt.com", the browser's own note became
// "chatgpt". js/visits.js has one name for both now; this does the same for older visits and older copies of the page.
const SAME = { 'chatgpt.com': 'chatgpt', 'openai.com': 'chatgpt', 'chat.openai.com': 'chatgpt', 'google.com': 'google', 'bing.com': 'bing', 'perplexity.ai': 'perplexity', 'gemini.google.com': 'gemini', 'copilot.com': 'copilot', 'copilot.microsoft.com': 'copilot' };
const place = (name) => (Object.hasOwn(SAME, name) ? SAME[name] : name);
function onePlaceEach(A) {
  for (const d of [A.days, A.months, A.part].flatMap((x) => Object.values(x))) {
    for (const k of Object.keys(d.src || {})) if (place(k) !== k) { const n = d.src[k]; delete d.src[k]; bump(d.src, place(k), n); }
  }
  for (const r of Object.values(A.raw)) if (r[5]?.r) r[5].r = place(r[5].r);
}
// the extra fields of one record, merged with what earlier records of the same visit said
const clip = (x, n) => (typeof x === 'string' ? x.slice(0, n) : '');
const num = (x) => (Number.isFinite(x) ? Math.max(0, Math.min(999, Math.round(x))) : 0);
function mergeExtras(old, f) {
  if (!('r' in f) && !('tb' in f)) return old || null;                 // an older-style record
  const cv = clip(val(f.cv), 200).split(',').filter((id) => /^UC[\w-]{22}$/.test(id));
  return {
    r: old?.r || place(clip(val(f.r), 24)) || 'direct', l: old?.l || clip(val(f.l), 16) || 'creators',
    tb: (old?.tb || 0) | num(val(f.tb)), co: Math.max(old?.co || 0, num(val(f.co))), se: Math.max(old?.se || 0, num(val(f.se))),
    cv: [...new Set([...(old?.cv || []), ...cv])].slice(0, 8), lg: old?.lg || clip(val(f.lg), 12), z: old?.z || clip(val(f.z), 40),
  };
}
const TOP = { src: 40, land: 40, tabs: 8, cre: 60, lang: 30, tz: 60 };
const CUT_TOP = { src: 10, land: 16, tabs: 8, cre: 15, lang: 10, tz: 10 };        // as many as the Visitors window shows
const MONTH_TOP = { src: 25, land: 40, tabs: 8, cre: 60, lang: 25, tz: 25 };
const MAPS = Object.keys(TOP), SUMS = ['visitors', 'visits', 'newVisitors', 'seconds', 'mobile', 'detailed', 'opened', 'searches'];
const TAB_BITS = { creators: 1, rankings: 2, uploads: 4, compare: 8, milestones: 16, favourites: 32 };
// (names every JavaScript object already has, like "constructor", would turn the count into text: anyone can put one in a ?ref= link)
const bump = (m, k, n = 1) => { if (k && !(k in {})) m[k] = (m[k] || 0) + n; };
const merge = (a, b) => { const m = { ...a }; for (const [k, n] of Object.entries(b || {})) bump(m, k, n); return m; };
const trim = (m, n) => Object.fromEntries(Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, n));
const lengthBucket = (sec) => (sec < 10 ? 0 : sec < 60 ? 1 : sec < 300 ? 2 : sec < 1800 ? 3 : 4);

// ── adding visits up ──────────────────────────────────────
const emptyDay = () => ({ visitors: 0, visits: 0, newVisitors: 0, seconds: 0, mobile: 0, hours: Array(24).fill(0),
  detailed: 0, opened: 0, searches: 0, lengths: [0, 0, 0, 0, 0], src: {}, land: {}, tabs: {}, cre: {}, lang: {}, tz: {} });
function addVisit(d, [, t, sec, mob]) {        // (different visitors are counted separately)
  d.visits++; d.seconds += sec; if (mob) d.mobile++;
  d.hours[pacificHour(t)]++;
  d.lengths[lengthBucket(sec)]++;
}
function addDetails(d, x) {                    // visits from the newer site version carry more detail
  d.detailed++; d.opened += x.co || 0; d.searches += x.se || 0;
  bump(d.src, x.r || 'direct'); bump(d.land, x.l || 'creators'); bump(d.lang, x.lg); bump(d.tz, x.z);
  for (const [name, bit] of Object.entries(TAB_BITS)) if (x.tb & bit) bump(d.tabs, name);
  for (const id of x.cv || []) bump(d.cre, id);
}

// ── keeping the document small ────────────────────────────
// Adds something of every day of a month together in the row of the month's last day
function toMonth(A, ym, keys) {
  const rows = Object.keys(A.days).filter((d) => d.startsWith(ym)).sort().map((d) => A.days[d]), last = rows.at(-1);
  for (const k of keys) {
    const all = rows.map((d) => d[k]).filter((x) => x != null);
    for (const d of rows) delete d[k];
    if (all.length) last[k] = all.reduce((a, b) => (Array.isArray(a) ? a.map((n, i) => n + b[i]) : a + b));
  }
  return Object.assign(last, { month: true });
}
// What happens to every month once it's over 90 days ago: one set of lists for all of it
function slimByAge(A, now) {
  const past = pacificDay(now - RANGE_DAYS * DAY), months = {};
  for (const day of Object.keys(A.days).sort()) (months[day.slice(0, 7)] = months[day.slice(0, 7)] || []).push(day);
  for (const [ym, days] of Object.entries(months)) {
    if (ym + '-31' >= past || A.days[days.at(-1)].month) continue;
    const lists = A.months[ym] || {};
    for (const d of days.map((day) => A.days[day])) {
      for (const k of MAPS) { if (d[k] && !d.cut) lists[k] = merge(lists[k], d[k]); delete d[k]; }
      delete d.cut;
    }
    const last = toMonth(A, ym, ['detailed', 'opened', 'searches', 'lengths']);
    for (const k of MAPS) if (lists[k]) last[k] = trim(lists[k], MONTH_TOP[k]);
    delete A.months[ym];
  }
  for (const [day, g] of Object.entries(A.gone)) {
    if (day >= past || day.endsWith('-01')) continue;
    A.gone[day.slice(0, 8) + '01'] = g.map((n, i) => n + (A.gone[day.slice(0, 8) + '01']?.[i] || 0));
    delete A.gone[day];
  }
}
// A visitor who hasn't been here for long: from now on only counted (in the same groups as the Visitors window's bars)
const group = (x, from) => from.filter((n) => x >= n).length;
function forget(A, id, now) {
  const [, last, visits, sec] = A.visitors[id];
  const day = last < pacificDay(now - RANGE_DAYS * DAY) ? last.slice(0, 8) + '01' : last;
  const g = A.gone[day] || (A.gone[day] = Array(10).fill(0));
  g[group(visits, [2, 4, 10, 30])]++; g[5 + group(sec, [60, 300, 1800, 7200])]++;
  delete A.visitors[id];
}
// The hard check before saving. Slims further until the document fits: the least useful things first, always the oldest
// of them first, and never more than needed. At today's traffic none of this happens; at hundreds of visitors a day it does.
function fit(A, now, leave) {
  const bytes = (x) => Buffer.byteLength(JSON.stringify(x));
  const before = bytes(A), until60 = pacificDay(now - FULL_DAYS * DAY);
  let size = before;
  const step = (what, fn) => {
    let n = 0;
    for (let k; size > LIMIT && (k = fn(size - LIMIT)); size = bytes(A)) n += k;
    if (n) console.log(`Totals too big (${Math.round(before / 1000)} KB): ${n} ${what}`);
  };
  const partOf = (t) => A.part[pacificDay(t)] || (A.part[pacificDay(t)] = emptyDay());
  // The visits a step may take: from the start of `raw`, where the oldest are, up to the first one it may not take. That way the
  // lists of a day come out in the same order as without slimming. Only when that isn't enough: all it may take, wherever they are.
  const allowed = (may, everywhere) => {
    const all = Object.entries(A.raw), i = everywhere ? -1 : all.findIndex(([, r]) => !may(r));
    return (i < 0 ? all.filter(([, r]) => may(r)) : all.slice(0, i)).map(([sid]) => sid);
  };
  const over6h = (r) => r[1] < now - 6 * 36e5;         // a younger visit may still be going on, with more to come
  const dayOver = (r) => over6h(r) && pacificDay(r[1]) < pacificDay(now);      // until then the same visitor may come again, and would be counted twice
  const any = () => true;

  const cut = (over) => {
    let n = 0;
    for (const day of Object.keys(A.days).sort()) {
      const d = A.days[day], ym = day.slice(0, 7);
      if (day >= until60 || over <= 0) break;
      if (d.cut || d.month || !MAPS.some((k) => d[k])) continue;
      const m = A.months[ym] || (A.months[ym] = {}), was = bytes(d) + bytes(m);
      for (const k of MAPS) if (d[k]) { m[k] = trim(merge(m[k], d[k]), 2 * TOP[k]); d[k] = trim(d[k], CUT_TOP[k]); }
      d.cut = 1; over -= was - bytes(d) - bytes(m); n++;
    }
    return n;
  };
  const people = (until) => (over) => {
    const here = new Set(Object.values(A.raw).map((r) => r[0]));
    const old = Object.entries(A.visitors).filter(([id, p]) => p[1] < until && !here.has(id))
      .sort(([, a], [, b]) => (a[2] > 1) - (b[2] > 1) || (a[1] > b[1]) - (a[1] < b[1]));              // came only once: first
    let n = 0;
    for (const [id, p] of old) { if (over <= 0) break; over -= bytes(id) + bytes(p) + 2; forget(A, id, now); n++; }
    return n;
  };
  const details = (may, everywhere) => (over) => {
    let n = 0;
    for (const sid of allowed(may, everywhere)) {
      const r = A.raw[sid];
      if (over <= 0) break;
      if (!r[5]) continue;
      over -= bytes(r[5]); addDetails(partOf(r[1]), r[5]); n++;
      A.raw[sid] = [r[0], r[1], r[2], r[3] ? 1 : 0, r[4] ? 1 : 0, 0];         // 0 = its details are in `part`
    }
    return n;
  };
  const lists = (until) => (over) => {
    let n = 0;
    for (const day of Object.keys(A.days).sort()) {
      if (day >= until || over <= 0) break;
      const d = A.days[day], was = bytes(d);
      for (const k of ['src', 'cre', 'lang', 'tz']) delete d[k];              // (the first pages and tabs are tiny)
      if (bytes(d) < was) { over -= was - bytes(d); n++; }
    }
    return n;
  };
  const visits = (may, everywhere) => (over) => {
    const who = (r) => pacificDay(r[1]) + r[0], left = {}, leftNew = {};      // visits each visitor still has in `raw` that day
    for (const r of Object.values(A.raw)) { bump(left, who(r)); if (r[4]) bump(leftNew, who(r)); }
    let n = 0;
    for (const sid of allowed(may, everywhere)) {
      if (over <= 0) break;
      const r = A.raw[sid], d = partOf(r[1]);
      over -= bytes(sid) + bytes(r) + 2; n++;
      addVisit(d, r); if (r[5]) addDetails(d, r[5]);
      if (!--left[who(r)]) d.visitors++;
      if (r[4] && !--leftNew[who(r)]) d.newVisitors++;
      leave(sid);
    }
    people('9')(Infinity);
    return n;
  };
  const hours = (years) => () => {
    const ym = Object.keys(A.days).sort().find((d) => d < pacificDay(now - years * 365 * DAY) && A.days[d].hours && !A.days[d].month)?.slice(0, 7);
    if (ym) toMonth(A, ym, ['hours']);
    return ym ? 1 : 0;
  };
  step('days over 60 days old: lists cut to the top ones', cut);
  step('months over 5 years old: hours added together', hours(5));
  step('visitors not seen for 30 days are now only counted', people(pacificDay(now - 30 * DAY)));
  step('visits: details added to their day', details(over6h));
  step('days over 60 days old without their lists', lists(until60));
  step('visitors not seen for 3 days are now only counted', people('9'));
  step('visits settled early', visits(dayOver));
  // (from here on, names with the same number of visits can come out in another order in a day's lists)
  step('visits from in between: details added to their day', details(over6h, true));
  step('visits from in between settled early', visits(dayOver, true));
  step('visits still going on: details so far added to their day', details(any));
  // Only a flood of made-up visits gets this far. Up to here the numbers of a day are exact; now a visitor who comes back the
  // same day can be counted twice.
  const cutPart = () => { let n = 0; for (const d of Object.values(A.part)) for (const k of MAPS) if (Object.keys(d[k]).length > TOP[k]) { d[k] = trim(d[k], TOP[k]); n++; } return n; };
  step('lists of days still settling cut to the top ones', cutPart);
  step('visits still going on settled early', visits(any));
  step('lists of days still settling cut to the top ones', cutPart);
  step('months over a year old: hours added together', hours(1));
  step('days without their lists', lists('9'));
  if (size > 1.04e6) throw new Error(`the totals are too big to save (${Math.round(size / 1000)} KB). Nothing was saved or deleted.`);
  return size;
}

async function main() {
  const now = Date.now();
  const sa = process.env.FIREBASE_SERVICE_ACCOUNT ? JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT) : null;
  if (!sa && !DRY_RUN) throw new Error('FIREBASE_SERVICE_ACCOUNT is not set');
  const headers = sa ? { Authorization: 'Bearer ' + (await getAccessToken(sa)) } : {};

  // 1. the totals so far
  const cur = await ask(`${ROOT}/tracker/analytics`, { headers });
  let A = { days: {}, visitors: {}, raw: {} }, updateTime = null, saved = '{}';
  // the owner's own browsers (field `exclude`, added by the site when the owner signs in): their visits aren't counted
  const exclude = new Set();
  if (cur.ok) {
    const doc = await cur.json();
    updateTime = doc.updateTime;
    // totals that can't be read must never be replaced by empty ones: stop before anything is saved or deleted
    if (!doc.fields?.json?.stringValue && !FIRST_RUN) throw new Error('the saved totals are missing, nothing was changed (FIRST_RUN=1 starts new ones)');
    saved = doc.fields?.json?.stringValue || '{}';
    try { A = { ...A, ...JSON.parse(saved) }; } catch (e) { throw new Error('the saved totals are damaged, nothing was changed: ' + e.message); }
    for (const x of doc.fields?.exclude?.arrayValue?.values || []) if (x.stringValue) exclude.add(x.stringValue);
  } else if (cur.status !== 404) throw new Error('read analytics: HTTP ' + cur.status);
  else if (!FIRST_RUN) throw new Error('the saved totals are missing, nothing was changed (FIRST_RUN=1 starts new ones)');
  for (const k of ['months', 'gone', 'part']) A[k] = A[k] || {};
  onePlaceEach(A);

  // saves the totals; false (and nothing overwritten) if something else changed them meanwhile
  const save = async (json) => {
    const qs = new URLSearchParams({ 'updateMask.fieldPaths': 'json', 'mask.fieldPaths': 'exclude' });      // (mask: don't send it all back)
    if (updateTime) qs.append('currentDocument.updateTime', updateTime); else qs.append('currentDocument.exists', 'false');
    const w = await ask(`${ROOT}/tracker/analytics?${qs}`, { method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: { json: { stringValue: json } } }) });
    if (w.ok) { updateTime = (await w.json()).updateTime; return true; }
    const msg = (await w.text()).slice(0, 200);
    // another run (nightly / every-30-minutes) saved in between: keep the records, the next run counts them
    if (w.status === 409 || /FAILED_PRECONDITION|ABORTED/.test(msg)) { console.log('Totals changed meanwhile (another run). Nothing deleted; the next run counts these visits.'); return false; }
    throw new Error('save analytics: HTTP ' + w.status + ' ' + msg);
  };
  // The last count is hours ago: GitHub skipped some runs, or saving doesn't work. Try that first, with the totals as they are.
  // If it fails, the job stops here instead of reading every waiting record again each half hour until the free daily limit is gone.
  if (!DRY_RUN && now - (Date.parse(A.updatedAt) || 0) > 3 * 36e5 && !(await save(saved))) return;

  // 2. every visit record since the last run. They're only deleted after the save, so when a run is cut off in between, the
  //    next one finds the same records again. That changes nothing for a visit still in `raw`; one that isn't there any more
  //    although its record was read before (see readTo) is in the totals already and must not be counted twice.
  const today = pacificDay(now);
  const used = A.used?.[0] === today ? A.used[1] : 0;
  const readTo = A.readTo || (Date.parse(A.updatedAt) || 0) - 36e5;
  const names = [];
  let pageToken = '', records = 0, all = false;
  while (!all && used + records < MAX_A_DAY) {
    const r = await ask(`${ROOT}/visits?pageSize=300${pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : ''}`, { headers });
    if (!r.ok) {
      if (!records) throw new Error('list visits: HTTP ' + r.status);
      console.log(`Reading stopped halfway (HTTP ${r.status}). What was read is counted, the rest waits for the next run.`);
      break;
    }
    const j = await r.json();
    for (const d of j.documents || []) {
      names.push(d.name); records++;
      const f = d.fields || {};
      const v = val(f.v), s = val(f.s), t = val(f.t), sec = val(f.d);
      if (!v || !s || v in {} || s in {} || typeof t !== 'number' || t > now + 36e5 || t < now - 30 * DAY || exclude.has(v)) continue;      // junk, very old, or the owner
      const old = A.raw[s];
      if (!old && Date.parse(d.createTime) < readTo) continue;
      A.raw[s] = [v, old ? Math.min(old[1], t) : t, Math.max(old?.[2] || 0, Math.min(sec || 0, 6 * 3600)), !!val(f.m), !!val(f.nw) || !!old?.[4], old?.[5] === 0 ? 0 : mergeExtras(old?.[5], f)];
    }
    pageToken = j.nextPageToken || '';
    all = !pageToken;
  }
  A.used = [today, used + records];
  A.readTo = all ? now - 36e5 : readTo;                // (an hour less in case the clocks differ; a visit only leaves `raw` after days)
  if (!all && A.used[1] >= MAX_A_DAY) console.log(`${A.used[1]} records read today, the rest waits until tomorrow (the site needs the free daily limit too).`);

  // drop the owner's visits counted before they were excluded (days still settling are rebuilt below without them)
  let dropped = 0; const droppedDays = new Set();
  for (const [sid, r] of Object.entries(A.raw)) if (exclude.has(r[0])) { delete A.raw[sid]; dropped++; droppedDays.add(pacificDay(r[1])); }
  for (const v of Object.keys(A.visitors)) if (exclude.has(v)) delete A.visitors[v];
  if (exclude.size) console.log(`Owner: ${exclude.size} browser(s) left out${dropped ? `, ${dropped} earlier visit(s) removed` : ''}.`);

  const settleBefore = pacificDay(now - 3 * DAY);
  // 3. daily totals, rebuilt from the unsettled visits. Days past the 3-day window are final; a late record
  //    for one that was final at the last save already is added on top instead of replacing it.
  const finalBefore = A.updatedAt ? pacificDay(Date.parse(A.updatedAt) - 3 * DAY) : '';
  const byDay = {};
  const dayOf = (day) => byDay[day] || (byDay[day] = { row: day >= finalBefore && A.part[day] ? structuredClone(A.part[day]) : emptyDay(), ids: new Set(), fresh: new Set() });
  for (const day of droppedDays) if (day >= finalBefore) dayOf(day);   // a day that only had the owner's visits
  for (const r of Object.values(A.raw)) {
    const d = dayOf(pacificDay(r[1]));
    d.ids.add(r[0]); if (r[4]) d.fresh.add(r[0]);
    addVisit(d.row, r); if (r[5]) addDetails(d.row, r[5]);
  }
  for (const [day, { row, ids, fresh }] of Object.entries(byDay)) {
    row.visitors += ids.size; row.newVisitors += fresh.size;
    for (const k of MAPS) row[k] = trim(row[k], TOP[k]);
    const old = A.days[day];
    if (old && day < finalBefore) {
      for (const k of SUMS) old[k] = (old[k] || 0) + row[k];
      for (const k of ['hours', 'lengths']) old[k] = row[k].map((n, i) => n + (old[k]?.[i] || 0));
      for (const k of MAPS) old[k] = trim(merge(old[k], row[k]), TOP[k]);
    } else A.days[day] = row;
  }
  // exact hours (by real time, not Pacific day) for the Visitors window's day-by-day chart, last 8 days:
  //   hourly: { hourIndex (= ms / 3600000): [visits, different visitors, new visitors] }
  // Hours of days still settling are rebuilt from the visits above; older hours are final and kept
  // (and so are the hours of a day that was settled early: only visits that came in later are left in `raw`).
  A.hourly = A.hourly || {};
  for (const k of Object.keys(A.hourly)) { const day = pacificDay(Number(k) * 36e5); if (day >= settleBefore && !A.part[day]?.visits) delete A.hourly[k]; }
  const hb = {};
  for (const [v, t, , , nw] of Object.values(A.raw)) {
    if (pacificDay(t) < settleBefore) continue;
    const k = Math.floor(t / 36e5);
    const h = hb[k] || (hb[k] = { n: 0, p: new Set(), w: new Set() });
    h.n++; h.p.add(v); if (nw) h.w.add(v);
  }
  for (const [k, h] of Object.entries(hb)) A.hourly[k] = [h.n, h.p.size, h.w.size].map((n, i) => Math.max(n, A.hourly[k]?.[i] || 0));
  const keepHour = Math.floor((now - 8 * DAY) / 36e5);
  for (const k of Object.keys(A.hourly)) if (Number(k) < keepHour) delete A.hourly[k];
  // 4. visits older than 3 days are settled: add them to the per-visitor totals
  const leave = (sid) => {
    const [v, t, sec] = A.raw[sid];
    const day = pacificDay(t);
    const p = A.visitors[v] || [day, day, 0, 0, 0];
    if (p[2] === 0 || day !== p[1]) p[4]++;            // a new active day
    if (day < p[0]) p[0] = day;
    if (day > p[1]) p[1] = day;
    p[2]++; p[3] += sec;
    A.visitors[v] = p;
    delete A.raw[sid];
  };
  for (const [sid] of Object.entries(A.raw).filter(([, r]) => pacificDay(r[1]) < settleBefore).sort((a, b) => a[1][1] - b[1][1])) leave(sid);
  for (const day of Object.keys(A.part)) if (day < settleBefore) delete A.part[day];
  // forget visitors gone for 180 days, slim older days, and make sure it all fits
  const idle = pacificDay(now - 180 * DAY);
  for (const [v, p] of Object.entries(A.visitors)) if (p[1] < idle) forget(A, v, now);
  slimByAge(A, now);
  delete A.finalDays;                                  // (from an older version: `updatedAt` says the same)
  A.updatedAt = new Date(now).toISOString();
  const size = fit(A, now, leave);
  const json = JSON.stringify(A);

  const today7 = Object.entries(A.days).filter(([d]) => d >= pacificDay(now - 7 * DAY));
  console.log(`Visits: ${records} records read, ${Object.keys(A.raw).length} recent visits, ${Object.keys(A.visitors).length} past visitors, `
    + `${today7.reduce((a, [, d]) => a + d.visits, 0)} visits in the last 7 days. Totals ${Math.round(size / 1024)} KB.`);
  // a plain summary for the daily check (counts only, no ids): yesterday, last 7 days, and where visits came from
  const y = pacificDay(now - DAY), wk = pacificDay(now - 7 * DAY), yd = A.days[y] || {};
  const ids7 = new Set(Object.entries(A.visitors).filter(([, p]) => p[1] >= wk).map(([id]) => id));
  for (const r of Object.values(A.raw)) if (pacificDay(r[1]) >= wk) ids7.add(r[0]);
  const gone7 = Object.entries(A.gone).filter(([d]) => d >= wk).reduce((a, [, g]) => a + g[0] + g[1] + g[2] + g[3] + g[4], 0);
  const src = {}; let detailed = 0;
  for (const [, d] of today7) { detailed += d.detailed || 0; for (const [k, n] of Object.entries(d.src || {})) src[k] = (src[k] || 0) + n; }
  const srcTxt = Object.entries(src).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ') || 'none yet';
  console.log(`Summary: yesterday (${y}) ${yd.visitors || 0} visitors, ${yd.visits || 0} visits, ${yd.newVisitors || 0} new. `
    + `Last 7 days: ${ids7.size + gone7} different visitors, ${today7.reduce((a, [, d]) => a + d.visits, 0)} visits.`);
  console.log(`Sources, last 7 days (${detailed} visits with detail): ${srcTxt}`);
  if (DRY_RUN) { console.log('DRY_RUN=1 — not saving, not deleting.'); return; }

  // 5. save (fails instead of overwriting if something else changed it meanwhile), then delete what was read
  if (!(await save(json))) return;
  // The site's own records have plain names. Anyone can send one with other characters in its name (? # %), which don't work in
  // an address: those are named in the body of the request instead. Left alone, they'd be read again every half hour, forever.
  const plain = (name) => /\/visits\/[\w-]+$/.test(name);
  const remove = (name) => (plain(name) ? ask(API + name, { method: 'DELETE', headers }, 1)
    : ask(`${ROOT}:commit`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ writes: [{ delete: name }] }) }, 1));
  let deleted = 0;
  for (const list of [names.filter(plain), names.filter((n) => !plain(n))]) for (let i = 0; i < list.length; i += 20) {
    const ok = await Promise.all(list.slice(i, i + 20).map((n) => remove(n).then((r) => r.ok)));
    deleted += ok.filter(Boolean).length;
    if (!ok.some(Boolean)) break;                      // deleting doesn't work right now: the next run tries again
  }
  console.log(`Saved totals for ${today}, deleted ${deleted} visit records${deleted < names.length ? ` (${names.length - deleted} couldn't be deleted, they won't be counted twice)` : ''}.`);
}

main().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
