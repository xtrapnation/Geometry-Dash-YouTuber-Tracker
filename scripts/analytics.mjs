// Visitor counting for the GD YouTuber Tracker — the nightly tally.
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
// Env: FIREBASE_SERVICE_ACCOUNT (required unless DRY_RUN=1), DRY_RUN=1 (read + tally, write/delete nothing)

import crypto from 'node:crypto';

const PROJECT = process.env.FS_PROJECT || 'gd-yt-tracker';
const ROOT = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;
const DRY_RUN = process.env.DRY_RUN === '1';
const DAY = 864e5;
const pacificDay = (t) => new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
const pacificHour = (t) => Number(new Date(t).toLocaleString('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', hourCycle: 'h23' }));

async function getAccessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/datastore', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 })}`;
  const sig = crypto.createSign('RSA-SHA256').update(unsigned).sign(sa.private_key, 'base64url');
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${sig}` }) });
  if (!r.ok) throw new Error('token: HTTP ' + r.status);
  return (await r.json()).access_token;
}
const val = (v) => (!v ? null : 'integerValue' in v ? Number(v.integerValue) : 'stringValue' in v ? v.stringValue : 'booleanValue' in v ? v.booleanValue : 'doubleValue' in v ? Number(v.doubleValue) : null);

// the extra fields of one record, merged with what earlier records of the same visit said
const clip = (x, n) => (typeof x === 'string' ? x.slice(0, n) : '');
const num = (x) => (Number.isFinite(x) ? Math.max(0, Math.min(999, Math.round(x))) : 0);
function mergeExtras(old, f) {
  if (!('r' in f) && !('tb' in f)) return old || null;                 // an older-style record
  const cv = clip(val(f.cv), 200).split(',').filter((id) => /^UC[\w-]{22}$/.test(id));
  return {
    r: old?.r || clip(val(f.r), 24) || 'direct', l: old?.l || clip(val(f.l), 16) || 'creators',
    tb: (old?.tb || 0) | num(val(f.tb)), co: Math.max(old?.co || 0, num(val(f.co))), se: Math.max(old?.se || 0, num(val(f.se))),
    cv: [...new Set([...(old?.cv || []), ...cv])].slice(0, 8), lg: old?.lg || clip(val(f.lg), 12), z: old?.z || clip(val(f.z), 40),
  };
}
const TOP = { src: 40, land: 12, tabs: 8, cre: 60, lang: 30, tz: 60 };
const TAB_BITS = { creators: 1, rankings: 2, uploads: 4, compare: 8, milestones: 16, favourites: 32 };
const bump = (m, k, n = 1) => { if (k) m[k] = (m[k] || 0) + n; };
const trim = (m, n) => Object.fromEntries(Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, n));
const lengthBucket = (sec) => (sec < 10 ? 0 : sec < 60 ? 1 : sec < 300 ? 2 : sec < 1800 ? 3 : 4);

async function main() {
  const now = Date.now();
  const sa = process.env.FIREBASE_SERVICE_ACCOUNT ? JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT) : null;
  if (!sa && !DRY_RUN) throw new Error('FIREBASE_SERVICE_ACCOUNT is not set');
  const headers = sa ? { Authorization: 'Bearer ' + (await getAccessToken(sa)) } : {};

  // 1. the totals so far
  const cur = await fetch(`${ROOT}/tracker/analytics`, { headers });
  let A = { days: {}, visitors: {}, raw: {} }, updateTime = null;
  // the owner's own browsers (field `exclude`, added by the site when the owner signs in): their visits aren't counted
  const exclude = new Set();
  if (cur.ok) {
    const doc = await cur.json();
    updateTime = doc.updateTime;
    try { A = { ...A, ...JSON.parse(doc.fields?.json?.stringValue || '{}') }; } catch { /* start over */ }
    for (const x of doc.fields?.exclude?.arrayValue?.values || []) if (x.stringValue) exclude.add(x.stringValue);
  } else if (cur.status !== 404) throw new Error('read analytics: HTTP ' + cur.status);

  // 2. every visit record since last night
  const names = [];
  let pageToken = '', records = 0;
  do {
    const r = await fetch(`${ROOT}/visits?pageSize=300${pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : ''}`, { headers });
    if (!r.ok) throw new Error('list visits: HTTP ' + r.status);
    const j = await r.json();
    for (const d of j.documents || []) {
      names.push(d.name); records++;
      const f = d.fields || {};
      const v = val(f.v), s = val(f.s), t = val(f.t), sec = val(f.d);
      if (!v || !s || !t || t > now + 36e5 || t < now - 30 * DAY || exclude.has(v)) continue;      // junk, very old, or the owner
      const old = A.raw[s];
      A.raw[s] = [v, old ? Math.min(old[1], t) : t, Math.max(old?.[2] || 0, Math.min(sec || 0, 6 * 3600)), !!val(f.m), !!val(f.nw) || !!old?.[4], mergeExtras(old?.[5], f)];
    }
    pageToken = j.nextPageToken || '';
  } while (pageToken && names.length < 60000);

  // drop the owner's visits counted before they were excluded (days still settling are rebuilt below without them)
  let dropped = 0; const droppedDays = new Set();
  for (const [sid, r] of Object.entries(A.raw)) if (exclude.has(r[0])) { delete A.raw[sid]; dropped++; droppedDays.add(pacificDay(r[1])); }
  for (const v of Object.keys(A.visitors)) if (exclude.has(v)) delete A.visitors[v];
  if (exclude.size) console.log(`Owner: ${exclude.size} browser(s) left out${dropped ? `, ${dropped} earlier visit(s) removed` : ''}.`);

  const today = pacificDay(now);
  const settleBefore = pacificDay(now - 3 * DAY);
  // 3. daily totals, rebuilt from the unsettled visits. Days past the 3-day window are final; a late record
  //    for one of those is added on top instead of replacing it.
  const byDay = {};
  const emptyDay = () => ({ ids: new Set(), visits: 0, newVisitors: new Set(), seconds: 0, mobile: 0, hours: Array(24).fill(0),
      detailed: 0, opened: 0, searches: 0, lengths: [0, 0, 0, 0, 0], src: {}, land: {}, tabs: {}, cre: {}, lang: {}, tz: {} });
  for (const day of droppedDays) if (day >= settleBefore) byDay[day] = emptyDay();   // a day that only had the owner's visits
  for (const [v, t, sec, mob, nw, x] of Object.values(A.raw)) {
    const day = pacificDay(t);
    const d = byDay[day] || (byDay[day] = { ids: new Set(), visits: 0, newVisitors: new Set(), seconds: 0, mobile: 0, hours: Array(24).fill(0),
      detailed: 0, opened: 0, searches: 0, lengths: [0, 0, 0, 0, 0], src: {}, land: {}, tabs: {}, cre: {}, lang: {}, tz: {} });
    d.ids.add(v); d.visits++; d.seconds += sec; if (mob) d.mobile++; if (nw) d.newVisitors.add(v);
    d.hours[pacificHour(t)]++;
    d.lengths[lengthBucket(sec)]++;
    if (x) {                                       // visits from the newer site version carry more detail
      d.detailed++; d.opened += x.co || 0; d.searches += x.se || 0;
      bump(d.src, x.r || 'direct'); bump(d.land, x.l || 'creators'); bump(d.lang, x.lg); bump(d.tz, x.z);
      for (const [name, bit] of Object.entries(TAB_BITS)) if (x.tb & bit) bump(d.tabs, name);
      for (const id of x.cv || []) bump(d.cre, id);
    }
  }
  const MAPS = Object.keys(TOP), SUMS = ['visitors', 'visits', 'newVisitors', 'seconds', 'mobile', 'detailed', 'opened', 'searches'];
  for (const [day, d] of Object.entries(byDay)) {
    const row = { visitors: d.ids.size, visits: d.visits, newVisitors: d.newVisitors.size, seconds: d.seconds, mobile: d.mobile, hours: d.hours,
      detailed: d.detailed, opened: d.opened, searches: d.searches, lengths: d.lengths };
    for (const k of MAPS) row[k] = trim(d[k], TOP[k]);
    const old = A.days[day];
    if (day < settleBefore && old && A.finalDays?.includes(day)) {
      for (const k of SUMS) old[k] = (old[k] || 0) + row[k];
      old.hours = old.hours.map((n, h) => n + row.hours[h]);
      old.lengths = (old.lengths || [0, 0, 0, 0, 0]).map((n, i) => n + row.lengths[i]);
      for (const k of MAPS) { const m = { ...(old[k] || {}) }; for (const [name, n] of Object.entries(row[k])) bump(m, name, n); old[k] = trim(m, TOP[k]); }
    } else A.days[day] = row;
  }
  // exact hours (by real time, not Pacific day) for the Visitors window's day-by-day chart, last 8 days:
  //   hourly: { hourIndex (= ms / 3600000): [visits, different visitors, new visitors] }
  // Hours of days still settling are rebuilt from the visits above; older hours are final and kept.
  A.hourly = A.hourly || {};
  for (const k of Object.keys(A.hourly)) if (pacificDay(Number(k) * 36e5) >= settleBefore) delete A.hourly[k];
  const hb = {};
  for (const [v, t, , , nw] of Object.values(A.raw)) {
    if (pacificDay(t) < settleBefore) continue;
    const k = Math.floor(t / 36e5);
    const h = hb[k] || (hb[k] = { n: 0, p: new Set(), w: new Set() });
    h.n++; h.p.add(v); if (nw) h.w.add(v);
  }
  for (const [k, h] of Object.entries(hb)) A.hourly[k] = [h.n, h.p.size, h.w.size];
  const keepHour = Math.floor((now - 8 * DAY) / 36e5);
  for (const k of Object.keys(A.hourly)) if (Number(k) < keepHour) delete A.hourly[k];
  A.finalDays = Object.keys(A.days).filter((d) => d < settleBefore).sort().slice(-5);   // recently finalised days
  // 4. visits older than 3 days are settled: add them to the per-visitor totals
  const settle = Object.entries(A.raw).filter(([, r]) => pacificDay(r[1]) < settleBefore).sort((a, b) => a[1][1] - b[1][1]);
  for (const [sid, [v, t, sec]] of settle) {
    const day = pacificDay(t);
    const p = A.visitors[v] || [day, day, 0, 0, 0];
    if (p[2] === 0 || day !== p[1]) p[4]++;            // a new active day
    if (day < p[0]) p[0] = day;
    if (day > p[1]) p[1] = day;
    p[2]++; p[3] += sec;
    A.visitors[v] = p;
    delete A.raw[sid];
  }
  // forget visitors gone for 180 days (keeps the document small)
  const forget = pacificDay(now - 180 * DAY);
  for (const [v, p] of Object.entries(A.visitors)) if (p[1] < forget) delete A.visitors[v];

  A.updatedAt = new Date(now).toISOString();
  const json = JSON.stringify(A);
  const today7 = Object.entries(A.days).filter(([d]) => d >= pacificDay(now - 7 * DAY));
  console.log(`Visits: ${records} records read, ${Object.keys(A.raw).length} recent visits, ${Object.keys(A.visitors).length} past visitors, `
    + `${today7.reduce((a, [, d]) => a + d.visits, 0)} visits in the last 7 days. Totals ${Math.round(json.length / 1024)} KB.`);
  if (json.length > 900000) console.log('Warning: the totals are getting close to Firestore\'s 1 MB limit.');
  // a plain summary for the daily check (counts only, no ids): yesterday, last 7 days, and where visits came from
  const y = pacificDay(now - DAY), wk = pacificDay(now - 7 * DAY), yd = A.days[y] || {};
  const ids7 = new Set(Object.entries(A.visitors).filter(([, p]) => p[1] >= wk).map(([id]) => id));
  for (const r of Object.values(A.raw)) if (pacificDay(r[1]) >= wk) ids7.add(r[0]);
  const src = {}; let detailed = 0;
  for (const [, d] of today7) { detailed += d.detailed || 0; for (const [k, n] of Object.entries(d.src || {})) src[k] = (src[k] || 0) + n; }
  const srcTxt = Object.entries(src).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ') || 'none yet';
  console.log(`Summary: yesterday (${y}) ${yd.visitors || 0} visitors, ${yd.visits || 0} visits, ${yd.newVisitors || 0} new. `
    + `Last 7 days: ${ids7.size} different visitors, ${today7.reduce((a, [, d]) => a + d.visits, 0)} visits.`);
  console.log(`Sources, last 7 days (${detailed} visits with detail): ${srcTxt}`);
  if (DRY_RUN) { console.log('DRY_RUN=1 — not saving, not deleting.'); return; }

  // 5. save (fails instead of overwriting if something else changed it meanwhile), then delete what was read
  const qs = new URLSearchParams({ 'updateMask.fieldPaths': 'json' });
  if (updateTime) qs.append('currentDocument.updateTime', updateTime); else qs.append('currentDocument.exists', 'false');
  const w = await fetch(`${ROOT}/tracker/analytics?${qs}`, { method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: { json: { stringValue: json } } }) });
  if (!w.ok) {
    const msg = (await w.text()).slice(0, 200);
    // another run (nightly / every-30-minutes) saved in between: keep the records, the next run counts them
    if (w.status === 409 || /FAILED_PRECONDITION|ABORTED/.test(msg)) { console.log('Totals changed meanwhile (another run). Nothing deleted; the next run counts these visits.'); return; }
    throw new Error('save analytics: HTTP ' + w.status + ' ' + msg);
  }
  let deleted = 0;
  for (let i = 0; i < names.length; i += 20) {
    await Promise.all(names.slice(i, i + 20).map((n) => fetch(`https://firestore.googleapis.com/v1/${n}`, { method: 'DELETE', headers }).then((r) => r.ok && deleted++).catch(() => {})));
  }
  console.log(`Saved totals for ${today}, deleted ${deleted} visit records.`);
}

main().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
