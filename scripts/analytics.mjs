// Visitor counting for the GD YouTuber Tracker — the nightly tally.
//
// The site writes one tiny record per visit to the Firestore collection `visits` (create-only for the public):
//   v  = anonymous visitor id (random, made in the browser, no personal data)
//   s  = visit id   t = visit start (ms)   d = active seconds so far   n = how many times this visit reported
//   m  = on a phone   nw = first visit ever from this browser
// A visit sends a record when it starts and again when the tab is hidden / closed (with the time so far),
// so the last record of a visit has its full length.
//
// This script reads them all, adds them to the totals in tracker/analytics (readable only by the owner,
// shown in the site's Visitors window), then deletes the records it read.
//
// tracker/analytics → field `json` (a string), holding:
//   days:     { "YYYY-MM-DD": { visitors, visits, newVisitors, seconds, mobile, hours: [24 visits by Pacific hour] } }
//   visitors: { id: [firstDay, lastDay, visits, seconds, daysActive] }   (finished visits only; dropped after 180 idle days)
//   raw:      { visitId: [visitorId, start, seconds, mobile, new] }     (visits from the last 3 days, still settling)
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

async function main() {
  const now = Date.now();
  const sa = process.env.FIREBASE_SERVICE_ACCOUNT ? JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT) : null;
  if (!sa && !DRY_RUN) throw new Error('FIREBASE_SERVICE_ACCOUNT is not set');
  const headers = sa ? { Authorization: 'Bearer ' + (await getAccessToken(sa)) } : {};

  // 1. the totals so far
  const cur = await fetch(`${ROOT}/tracker/analytics`, { headers });
  let A = { days: {}, visitors: {}, raw: {} }, updateTime = null;
  if (cur.ok) {
    const doc = await cur.json();
    updateTime = doc.updateTime;
    try { A = { ...A, ...JSON.parse(doc.fields?.json?.stringValue || '{}') }; } catch { /* start over */ }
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
      if (!v || !s || !t || t > now + 36e5 || t < now - 30 * DAY) continue;      // junk or very old
      const old = A.raw[s];
      A.raw[s] = [v, old ? Math.min(old[1], t) : t, Math.max(old?.[2] || 0, Math.min(sec || 0, 6 * 3600)), !!val(f.m), !!val(f.nw) || !!old?.[4]];
    }
    pageToken = j.nextPageToken || '';
  } while (pageToken && names.length < 60000);

  const today = pacificDay(now);
  const settleBefore = pacificDay(now - 3 * DAY);
  // 3. daily totals, rebuilt from the unsettled visits. Days past the 3-day window are final; a late record
  //    for one of those is added on top instead of replacing it.
  const byDay = {};
  for (const [v, t, sec, mob, nw] of Object.values(A.raw)) {
    const day = pacificDay(t);
    const d = byDay[day] || (byDay[day] = { ids: new Set(), visits: 0, newVisitors: new Set(), seconds: 0, mobile: 0, hours: Array(24).fill(0) });
    d.ids.add(v); d.visits++; d.seconds += sec; if (mob) d.mobile++; if (nw) d.newVisitors.add(v);
    d.hours[pacificHour(t)]++;
  }
  for (const [day, d] of Object.entries(byDay)) {
    const row = { visitors: d.ids.size, visits: d.visits, newVisitors: d.newVisitors.size, seconds: d.seconds, mobile: d.mobile, hours: d.hours };
    const old = A.days[day];
    if (day < settleBefore && old && A.finalDays?.includes(day)) {
      for (const k of ['visitors', 'visits', 'newVisitors', 'seconds', 'mobile']) old[k] += row[k];
      old.hours = old.hours.map((n, h) => n + row.hours[h]);
    } else A.days[day] = row;
  }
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
  if (DRY_RUN) { console.log('DRY_RUN=1 — not saving, not deleting.'); return; }

  // 5. save (fails instead of overwriting if something else changed it meanwhile), then delete what was read
  const qs = new URLSearchParams({ 'updateMask.fieldPaths': 'json' });
  if (updateTime) qs.append('currentDocument.updateTime', updateTime); else qs.append('currentDocument.exists', 'false');
  const w = await fetch(`${ROOT}/tracker/analytics?${qs}`, { method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: { json: { stringValue: json } } }) });
  if (!w.ok) throw new Error('save analytics: HTTP ' + w.status + ' ' + (await w.text()).slice(0, 200));
  let deleted = 0;
  for (let i = 0; i < names.length; i += 20) {
    await Promise.all(names.slice(i, i + 20).map((n) => fetch(`https://firestore.googleapis.com/v1/${n}`, { method: 'DELETE', headers }).then((r) => r.ok && deleted++).catch(() => {})));
  }
  console.log(`Saved totals for ${today}, deleted ${deleted} visit records.`);
}

main().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
