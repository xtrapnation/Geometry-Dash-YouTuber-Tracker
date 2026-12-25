// History files and the hand-drawn SVG graphs used by the creator page and compare.
// Plain scripts that share one global scope, loaded in the order listed in index.html.
'use strict';

/* ═══════════════ HISTORY ═══════════════ */
// A creator's own history comes with their small file (v/<channel id>.json, made by scripts/site-data.mjs):
//   { since, from, subs: [], views: [], rank: [], weekly: [[day, subs, views]], fixes }, one number per day from `from`.
// → the history of one or more creators for the graphs: { daily: { day: { id: [subs, views] } }, weekly: { … },
//   fixes: { id: … }, ranks: { id: [[time, rank], …] } }, or { failed } when a download didn't work.
async function historyFor(list) {
  const files = await Promise.all(list.map(loadProfile));
  const bad = files.find((f) => f?.error);
  if (bad) return { failed: bad.error };
  return historyIn(list, files) || loadHistory();     // a file without history in it: everyone's instead (big)
}
// The same without waiting, or undefined when a file isn't here yet (or has no history in it)
const historyNow = (list) => historyIn(list, list.map(profileNow));
function historyIn(list, files) {
  if (files.some((f) => f === undefined || (f && !f.history))) return undefined;
  // no file at all = added today: nothing measured yet, only how far back the tracker itself goes
  const none = { since: CONFIG.historyStart, from: pacificDay(state.statsAt || Date.now()), subs: [null], views: [null], rank: [null], weekly: [] };
  return joinHistories(files.map((f, i) => [list[i].channelId, f ? f.history : none]));
}
function joinHistories(list) {
  const h = { daily: {}, weekly: {}, fixes: {}, ranks: {} };
  for (const [id, x] of list) {
    // Days without a number are in here too, and so is the first day of the tracker's history: together they say how
    // far back the graphs can go, also for a creator who was added later.
    if (x.since && (!x.from || x.since < x.from)) h.weekly[x.since] ||= {};
    for (const [d, ...v] of x.weekly) (h.weekly[d] ||= {})[id] = v;
    h.ranks[id] = [];
    x.subs.forEach((subs, i) => {
      const t = dayMs(x.from) + i * 864e5, day = (h.daily[isoDay(t)] ||= {});
      if (subs != null || x.views[i] != null) day[id] = [subs, x.views[i]];
      if (x.rank[i] != null) h.ranks[id].push([t, x.rank[i]]);
    });
    if (x.fixes) h.fixes[id] = x.fixes;
  }
  return h;
}
// Everyone's history in full (about 1 MB to download): only needed when a creator's own file doesn't have it.
let historyP = null, historyData = null; // historyData: set once the history has loaded
function loadHistory() {
  if (historyP) return historyP;
  // A missing file (404) just means no history yet; any other failure of the daily file is an error,
  // which the graphs show with a "Try again" button (historyP is cleared so that retries the download).
  let failed = null;
  const get = (u, main) => getJson(u, { timeout: 30000 }).catch((e) => { if (main && e.status !== 404) failed = e; return { days: {} }; });
  historyP = Promise.all([get(CONFIG.historyUrl, true), get(CONFIG.weeklyUrl), get(CONFIG.fixesUrl)]).then(([daily, weekly, fx]) => failed ? { failed } : ({ daily: daily.days || {}, weekly: weekly.days || {}, fixes: fx.fixes || {} }))
    .then((h) => { if (h.failed) historyP = null; else historyData = h; return h; });
  historyP.catch(() => { historyP = null; });
  return historyP;
}

/* ═══════════════ GRAPHS ═══════════════ */
// what a graph box shows while the history downloads, and if that fails (with a retry button, wired in app.js)
const CHART_LOADING = '<div class="chart-msg loading">Loading graph…</div>';
const chartErrorHtml = (e) => `<div class="chart-msg">Couldn't load the graph history. ${esc(loadErrorText(e))}<button type="button" class="btn" data-retry="history">Try again</button></div>`;
// Does this graph need drawing? Only when what it shows (`what`: everything that decides how it looks) or the size of
// its box changed. Phones also report a "resize" every time their address bar slides in or out.
function chartChanged(box, what) {
  const now = JSON.stringify([what, box.clientWidth, box.clientHeight]);
  if (box._drawn === now) return false;
  box._drawn = now;
  return true;
}
// a message in the place of the graph
function chartMessage(box, html) { box._drawn = null; chartTips.delete(box); box.innerHTML = html; }
const RANGE_NAMES = { 7: 'last 7 days', 30: 'last 30 days', 90: 'last 90 days', 180: 'last 6 months', 365: 'last year', all: 'all time' };
const dayMs = (d) => Date.parse(d + 'T12:00:00Z');
// [time, subscribers, views] points for one channel: weekly snapshots before the daily ones begin, then every day
// range: '7' / '30' / '90' / '180' / '365' days or 'all'. "30 days" = 30 daily gains, so 31 nightly snapshots.
// Weekly snapshots fill in wherever the daily history doesn't reach back far enough.
function seriesFor(h, c, range, noLive = false) {
  const id = c.channelId; if (!id) return [];
  const days = Object.keys(h.daily).sort();
  const first = days[0] || '9999';
  let pts = [];
  for (const d of Object.keys(h.weekly).sort()) if (d < first && h.weekly[d][id]) pts.push([dayMs(d), ...h.weekly[d][id]]);
  for (const d of days) if (h.daily[d][id]) pts.push([dayMs(d), ...h.daily[d][id]]);
  if (range !== 'all') {
    const end = days.length ? dayMs(days[days.length - 1]) : (pts.length ? pts[pts.length - 1][0] : 0);
    const from = end - Number(range) * 864e5 - 12 * 3600e3;
    pts = pts.filter((p) => p[0] >= from);
  }
  if (!noLive && c.subscribers != null && c.fetchedAt && (!pts.length || c.fetchedAt - pts[pts.length - 1][0] > 6 * 3600e3)) pts.push([c.fetchedAt, c.subscribers, c.totalViews]);
  return pts;
}
// How far back the history goes (all creators); ranges the history can't fill yet are greyed out
function historySpanDays(h) {
  const ds = [...Object.keys(h.weekly), ...Object.keys(h.daily)].sort();
  return ds.length ? (dayMs(ds[ds.length - 1]) - dayMs(ds[0])) / 864e5 : 0;
}
function updateRangeButtons(sel, h, cur, set) {
  const span = historySpanDays(h), since = fmtDay(dayMs([...Object.keys(h.weekly), ...Object.keys(h.daily)].sort()[0] || isoDay(Date.now())));
  const sizes = [7, 30, 90, 180, 365];
  $$(sel + ' button').forEach((b) => {
    const r = b.dataset.r, k = sizes.indexOf(Number(r));
    // a range is useful once the history is longer than the next shorter one (otherwise it would look the same)
    const ok = r === 'all' || k <= 1 || span > sizes[k - 1];
    b.disabled = !ok;
    b.title = ok ? '' : `Not enough history yet (the tracker's history starts ${since})`;
  });
  if ($(`${sel} button[data-r="${cur}"]`)?.disabled) set('30');
}
// The nightly job's corrections to someone's views after the snapshot of t0, up to the one of t1 (fixes: h.fixes[channel id])
const viewFixes = (fixes, t0, t1) => { let x = 0; if (fixes) for (const [d, [shown, raw]] of Object.entries(fixes)) if (d > isoDay(t0) && d <= isoDay(t1)) x += shown - raw; return x; };
// What a channel gained over the chosen range and in the same-length stretch before it, or null with too little history.
// Views include the nightly job's corrections for unlisted / re-listed videos, like the per-day graph.
// → { gain, fixed: how much of it are corrections, base: where it started, days, when: 'in the last 30 days' / 'since Dec 3', before: the gain before that
//     (null = not tracked yet, undefined = there's no stretch before it to look at) }
function periodGain(h, c, i, range) {
  const all = seriesFor(h, c, 'all').filter((p) => p[i] != null);
  if (all.length < 2) return null;
  const fixes = i === 2 ? h.fixes[c.channelId] : null;
  const near = (t, tol) => all.reduce((b, p) => (Math.abs(p[0] - t) <= tol * 864e5 && (!b || Math.abs(p[0] - t) < Math.abs(b[0] - t)) ? p : b), null);
  const end = all[all.length - 1], N = range === 'all' ? null : Number(range);
  let a = N ? near(end[0] - N * 864e5, Math.max(1, N * 0.15)) : all[0];
  let partial = false;
  if (!a && N && all[0][0] > end[0] - N * 864e5) a = all[0];
  if (!a || a === end) return null;
  if (a === all[0] && Math.round((end[0] - a[0]) / 864e5) < N) partial = true;      // tracked for less than that
  const days = Math.max(1, Math.round((end[0] - a[0]) / 864e5));
  let before;
  if (N && !partial) {
    const b = near(a[0] - days * 864e5, Math.max(1, days * 0.15));
    before = b && b !== a ? (a[i] - b[i] + viewFixes(fixes, b[0], a[0])) * days / ((a[0] - b[0]) / 864e5) : null;      // (weekly snapshots: that stretch can be a few days longer or shorter)
  }
  const fixed = viewFixes(fixes, a[0], end[0]);
  return { gain: end[i] - a[i] + fixed, fixed, base: a[i], days, before, when: !N || partial ? `since ${fmtDay(a[0])}` : `in the last ${N === 365 ? 'year' : N === 180 ? '6 months' : N + ' days'}` };
}
// The line above a graph: gained over the range, as % of where it started, per day, and against the stretch before
function periodSummaryHtml(h, c, i, range) {
  const g = periodGain(h, c, i, range);
  if (!g) return '';
  const unit = i === 1 ? 'subscribers' : 'views', { gain, days, before } = g;
  const pct = g.base > 0 ? (gain / g.base) * 100 : null;
  const pctTxt = pct == null || Math.abs(pct) < 0.05 ? '' : ` (<b>${fmtPct(pct)}</b>)`;
  let vs = '';
  if (before === null) vs = ` · the ${days} days before aren't tracked yet`;
  else if (before > 0) { const d = ((gain - before) / before) * 100; vs = ` · <span class="${d >= 0 ? 'up' : 'down'}">${d >= 0 ? '▲' : '▼'} ${Math.abs(d) >= 10 ? Math.abs(d).toFixed(0) : Math.abs(d).toFixed(1)}%</span> vs the ${days} days before`; }
  return (gain ? `<b>${fmtG(gain)}</b> ${unit} ${g.when}${pctTxt}${days > 1 ? ` · about <b>${fmtG(Math.round(gain / days))}</b> a day` : ''}` : `<b>No change</b> in ${unit} ${g.when}`) + vs;
}
// What to say instead of a per-day graph with nothing but zeros in it, or '' when something did change.
// list: the creators in the graph
function noChangeHtml(h, list, i, range) {
  const known = list.map((c) => ({ pts: seriesFor(h, c, range, true).filter((p) => p[i] != null), g: periodGain(h, c, i, range) })).filter((x) => x.pts.length > 1 && x.g);
  if (!known.length || known.some(({ pts, g }) => g.gain || pts.some((p) => p[i] !== pts[0][i]))) return '';
  const { when } = known.reduce((a, b) => (b.g.days > a.g.days ? b : a)).g, note = i === 1 ? roundedNote(list) : '';
  return `<div class="chart-msg"><span>No change in ${i === 1 ? 'subscribers' : 'views'} ${when}.</span>${note ? `<span>${note}, so smaller changes don't show up.</span>` : ''}</div>`;
}
// YouTube only shows the first three digits of a subscriber count: after 3.65M comes 3.66M. '' for a count that's exact.
function roundedNote(list) {
  const step = Math.max(...list.map((c) => subStep(c.subscribers || 0)));
  return step < 2 ? '' : list.length > 1 ? 'YouTube rounds subscriber counts' : `YouTube shows this count in steps of ${fmtN(step)}`;
}
// Key under a graph for the line styles it uses
function chartKeyHtml(kinds) {
  const k = [];
  if (kinds.has('dash')) k.push('<span><svg width="22" height="6"><line x1="1" y1="3" x2="21" y2="3" stroke="var(--muted)" stroke-width="2" stroke-dasharray="4 3"/></svg>averaged</span>'.replace('<span>', '<span title="Dashed where there is no nightly number for every day (a missed night, or only weekly snapshots that far back), so the gain is spread evenly over those days">'));
  if (kinds.has('fix')) k.push('<span><svg width="10" height="10"><circle cx="5" cy="5" r="3.5" fill="none" stroke="var(--gold)" stroke-width="1.8"/></svg>adjusted</span>'.replace('<span>', '<span title="Days changed by the nightly clean-up: views hidden by unlisted or deleted videos, views coming back when videos are made public again, or YouTube lowering its count. Hover the point for details">'));
  return k.join('');
}
// Gains per day from the snapshots, like YouTube Studio. The snapshot taken just after midnight on day D
// holds the totals at the end of D-1, so the difference between two nights is the previous day's gain.
// Gaps (weekly snapshots, missed nights) become an average per day for that stretch.
// Subscribers can go down, and then the gain is below zero. Views only go up, so when YouTube lowers a view count that
// day is shown as 0 and marked as adjusted.
const isoDay = (t) => new Date(t).toISOString().slice(0, 10);
// The days in the history are written the same wherever the visitor is: they stand for noon UTC (dayMs), which is
// already the next day in New Zealand. For a moment, in the visitor's own time, there's fmtDate in creator.js.
// (The formats are made once: making one takes far longer than using it.)
const shortDay = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const longDay = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const fullDate = (t) => longDay.format(t);
const fmtDay = (t) => (new Date(t).getUTCFullYear() !== new Date().getUTCFullYear() ? longDay : shortDay).format(t);     // the year only when it isn't this year
const FIX_NOTE = { drop: 'views hidden by unlisted or deleted videos, so this shows a typical day', back: 'views from videos made public again left out', relist: 'views from videos made public again left out' };
function dailyGains(pts, i, fixes = null) {
  const out = [];
  for (let k = 1; k < pts.length; k++) {
    const a = pts[k - 1], b = pts[k];
    if (a[i] == null || b[i] == null) continue;
    const days = Math.max(1, Math.round((b[0] - a[0]) / 864e5));
    // the nightly job's corrections for any day in this stretch (views only)
    const raw = b[i] - a[i];
    let corr = 0; const notes = [];
    if (fixes) for (const [d, [shown, r, kind]] of Object.entries(fixes)) {
      if (d > isoDay(a[0]) && d <= isoDay(b[0])) { corr += shown - r; notes.push(kind); }
    }
    const g = Math.round((raw + corr) / days) || 0, lowered = i === 2 && g < 0;
    const start = a[0] - 864e5, end = b[0] - 864e5;
    let label = days === 1 ? fullDate(end) : `${fullDate(start + 864e5)} – ${fullDate(end)} (avg per day)`;
    if (notes.length) label += ` · ${FIX_NOTE[notes[0]]}`;
    else if (lowered) label += ` · YouTube's count dropped ${Math.abs(raw).toLocaleString()}`;
    out.push([days === 1 ? end : start + (end - start) / 2, lowered ? 0 : g, label, days > 1 ? 'avg' : notes.length || lowered ? 'fix' : '']);
  }
  return out;
}
// Axis labels with just enough decimals that neighbouring lines never show the same number. When that takes more than 3,
// the number is written in a smaller unit: 12,345.7K
function axisFmt(v, step) {
  const a = Math.abs(v), sign = v < 0 ? '−' : '';
  for (const [d, u] of [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']]) {
    const dec = Math.max(0, Math.ceil(-Math.log10(step / d) - 1e-9));
    if (a >= d && dec <= 3) return sign + (a / d).toFixed(dec).replace(/\d(?=(\d{3})+(\.|$))/g, '$&,') + u;
  }
  return sign + Math.round(a).toLocaleString();
}
// Gridline spacing: span/n rounded to a 'nice' 1, 2, 5 or 10 × a power of ten (e.g. 37,000 → 50,000).
const niceStep = (span, n) => { const raw = span / n, p = 10 ** Math.floor(Math.log10(raw || 1)), f = raw / p; return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * p; };
// one listener for every chart: tapping outside a chart hides its value box. box → { svg, hide } of the chart in it now
const chartTips = new Map();
document.addEventListener('pointerdown', (e) => { for (const t of chartTips.values()) if (!t.svg.contains(e.target)) t.hide(); });
// Simple SVG line chart with a hover readout. series: [{ name, color, pts: [[t, y, label?, kind?], …] }]
// kind 'avg' = an averaged stretch (drawn dashed), 'fix' = a day the nightly job corrected (gold ring);
// the kinds used are left in box._kinds for chartKeyHtml. opt: { zero, area, unit, label, peak, message }.
// peak: the point that gets the gold dot. message: shown instead of the graph.
// Points below zero are drawn in red when there's one line; in a comparison each line keeps its own colour.
// label says what the graph shows, for screen readers. With the keyboard, the arrow keys step through the days.
function drawChart(box, series, fmt, signed = false, opt = {}) {
  box._kinds = new Set();
  chartTips.delete(box);
  for (const [b, t] of chartTips) if (!t.svg.isConnected) chartTips.delete(b);   // charts that are gone
  const live = series.filter((x) => x.pts.length);
  if (opt.message || !live.some((x) => x.pts.length >= 2)) { box.innerHTML = opt.message || '<div class="chart-msg">Not enough history for a graph yet. It builds up from the nightly updates.</div>'; return; }
  const W = Math.max(300, box.clientWidth), H = box.clientHeight || 260, R = 14, T = 14, B = 26;
  const all = live.flatMap((x) => x.pts);
  const t0 = Math.min(...all.map((p) => p[0])), t1 = Math.max(...all.map((p) => p[0]));
  let y0 = Math.min(...all.map((p) => p[1])), y1 = Math.max(...all.map((p) => p[1]));
  const below = y0 < 0;
  if (y0 === y1) { y0 -= Math.max(1, y0 * 0.01); y1 += Math.max(1, y1 * 0.01); }
  const pad = (y1 - y0) * 0.08; y0 = signed || below ? y0 - pad : Math.max(0, y0 - pad); y1 += pad;
  if (opt.zero) { y0 = Math.min(0, y0); y1 = Math.max(y1, -y0 * 0.08, 1); }
  const step = Math.max(1, niceStep(y1 - y0, 4));      // these are all counts, so the axis only has whole numbers on it
  const ticks = []; for (let v = Math.ceil(y0 / step) * step; v <= y1; v += step) ticks.push([v, (signed && v > 0 ? '+' : '') + axisFmt(v, step)]);
  const long = Math.max(...ticks.map((k) => k[1].length)), L = long > 7 ? 16 + 6.2 * long : 54;     // room for the numbers on the left
  const x = (t) => L + (t1 === t0 ? (W - L - R) / 2 : ((t - t0) / (t1 - t0)) * (W - L - R));
  const y = (v) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
  let grid = '', axis = '';
  for (const [v, text] of ticks) { grid += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/>`; axis += `<text x="${L - 8}" y="${y(v) + 3.5}" text-anchor="end">${text}</text>`; }
  if (below) grid += `<line x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}" style="stroke:var(--muted);opacity:.55"/>`;   // the zero line
  const span = t1 - t0, dateFmt = { month: 'short', day: 'numeric', timeZone: 'UTC', ...(span > 300 * 864e5 ? { year: '2-digit' } : {}) };
  const axisDay = new Intl.DateTimeFormat(undefined, dateFmt);
  const nx = Math.min(6, Math.max(2, Math.floor((W - L - R) / 90)));
  const stepD = [1, 2, 7, 14, 28, 56, 91, 182, 365, 730].find((d) => span / (d * 864e5) <= nx) || 730;
  for (let t = t1; t >= t0 - 1; t -= stepD * 864e5) {
    const px = x(t), anchor = px > W - R - 30 ? 'end' : px < L + 30 ? 'start' : 'middle';
    grid += `<line x1="${px}" x2="${px}" y1="${T}" y2="${H - B}" style="opacity:.45"/>`;
    axis += `<text x="${px}" y="${H - 8}" text-anchor="${anchor}">${axisDay.format(t)}</text>`;
  }
  // One line that goes below zero changes colour there (a gradient with a hard edge). The edge is a line's width under
  // the zero line, so that days without a change, which lie on it, don't turn red.
  const red = below && live.length === 1, edge = ((y(0) + 1.6 - T) / (H - T - B)).toFixed(4), inkId = `ink-${box.id}`;
  const ink = (sr) => (red ? `url(#${inkId})` : sr.color), dot = (sr, p) => (red && p[1] < 0 ? 'var(--rose)' : sr.color);
  const defs = red ? `<defs><linearGradient id="${inkId}" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="${T}" y2="${H - B}"><stop offset="${edge}" style="stop-color:${live[0].color}"/><stop offset="${edge}" style="stop-color:var(--rose)"/></linearGradient></defs>` : '';
  const area = opt.area ? live.map((sr) => `<path d="M${x(sr.pts[0][0]).toFixed(1)},${y(Math.max(0, y0)).toFixed(1)}${sr.pts.map((p) => `L${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join('')}L${x(sr.pts[sr.pts.length - 1][0]).toFixed(1)},${y(Math.max(0, y0)).toFixed(1)}Z" style="fill:${ink(sr)};opacity:.14"/>`).join('') : '';
  // a stretch is dashed when it's averaged (missed nights, weekly snapshots) rather than measured night by night
  const kinds = new Set();
  const P = (p) => `${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`;
  const lines = area + live.map((sr) => {
    let solid = '', dash = '';
    for (let k = 0; k < sr.pts.length; k++) {
      const p = sr.pts[k], q = sr.pts[k - 1];
      if (!q) { solid += `M${P(p)}`; continue; }
      const est = p[3] === 'avg' || q[3] === 'avg' || p[0] - q[0] > 1.6 * 864e5;
      if (est) { dash += `M${P(q)}L${P(p)}`; solid += `M${P(p)}`; kinds.add('dash'); } else solid += `L${P(p)}`;
    }
    const dots = sr.pts.map((p, k) => {
      if (p[3] === 'fix') { kinds.add('fix'); return `<circle cx="${x(p[0]).toFixed(1)}" cy="${y(p[1]).toFixed(1)}" r="3.6" style="fill:var(--surface-2);stroke:var(--gold)" stroke-width="1.8"/>`; }
      if (p[3] === 'avg') return `<circle cx="${x(p[0]).toFixed(1)}" cy="${y(p[1]).toFixed(1)}" r="2.8" style="fill:var(--surface-2);stroke:${dot(sr, p)}" stroke-width="1.6"/>`;
      if (k === sr.pts.length - 1) return `<circle cx="${x(p[0]).toFixed(1)}" cy="${y(p[1]).toFixed(1)}" r="3.4" style="fill:${dot(sr, p)}"/>`;   // latest point
      return sr.pts.length < 40 ? `<circle cx="${x(p[0]).toFixed(1)}" cy="${y(p[1]).toFixed(1)}" r="2.4" style="fill:${dot(sr, p)}"/>` : '';
    }).join('');
    return `<path d="${solid}" fill="none" style="stroke:${ink(sr)}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>`
      + (dash ? `<path d="${dash}" fill="none" style="stroke:${ink(sr)}" stroke-width="2" stroke-dasharray="5 4" stroke-linecap="round" opacity=".75"/>` : '') + dots;
  }).join('');
  const peak = opt.peak ? `<circle cx="${x(opt.peak[0]).toFixed(1)}" cy="${y(opt.peak[1]).toFixed(1)}" r="5" style="fill:var(--gold);stroke:var(--surface)" stroke-width="2"/>` : '';
  const said = live.map((sr) => { const a = sr.pts[0], b = sr.pts[sr.pts.length - 1]; return `${live.length > 1 ? sr.name + ': ' : ''}${fmt(a[1])} on ${fullDate(a[0])}, ${fmt(b[1])} on ${fullDate(b[0])}`; }).join('. ');
  // The readout follows the line with the most days; another line joins in when it has a number for that day (or an averaged stretch around it).
  const lead = live.reduce((a, b) => (b.pts.length > a.pts.length ? b : a)), times = lead.pts.map((p) => p[0]);
  const nearest = (sr, t) => sr.pts.reduce((a, b) => (Math.abs(b[0] - t) < Math.abs(a[0] - t) ? b : a));
  const value = ({ sr, p }) => `${live.length > 1 ? sr.name + ': ' : ''}${p[1] < 0 ? '−' : signed && p[1] > 0 ? '+' : ''}${Math.abs(p[1]).toLocaleString()}${opt.unit ? ' ' + opt.unit : ''}`;
  const readAt = (t) => {
    const day = nearest(lead, t), near = live.map((sr) => ({ sr, p: nearest(sr, day[0]) })).filter(({ p }) => Math.abs(p[0] - day[0]) < (p[3] === 'avg' ? 4 : 1) * 864e5);
    const head = day[2] || fullDate(day[0]);
    return { day: day[0], near, head, text: `${head}: ${near.map(value).join(', ')}` };
  };
  // To a screen reader the graph is a slider: its name says what it shows, and the arrow keys read out one day at a time.
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" tabindex="0" role="slider" aria-roledescription="graph" aria-label="${esc(`${opt.label || 'Graph'}. ${said}`)}" aria-valuemin="1" aria-valuemax="${times.length}" aria-valuenow="${times.length}" aria-valuetext="${esc(readAt(t1).text)}">${defs}<g class="grid">${grid}</g><g class="axis">${axis}</g>${lines}${peak}<line class="hover-x" y1="${T}" y2="${H - B}" stroke-dasharray="3 3" style="display:none;stroke:var(--line-2)"/><g class="hover-dots"></g></svg><div class="tip" aria-hidden="true"></div>`;
  const svg = $('svg', box), tip = $('.tip', box), hx = $('.hover-x', box), dots = $('.hover-dots', box);
  // The readout for the day nearest to t. It's only rebuilt for a different day (moves within a day change nothing).
  let shownT = null;
  const show = (t, width) => {
    if (nearest(lead, t)[0] === shownT) return;
    const { day: tt, near, head, text } = readAt(t);
    shownT = tt;
    hx.setAttribute('x1', x(tt)); hx.setAttribute('x2', x(tt)); hx.style.display = '';
    dots.innerHTML = near.map(({ sr, p }) => `<circle cx="${x(p[0])}" cy="${y(p[1])}" r="4" style="fill:${dot(sr, p)};stroke:var(--surface)" stroke-width="2"/>`).join('');
    tip.innerHTML = `<b>${esc(head)}</b>` + near.map((n) => `<span><i style="flex:none;background:${dot(n.sr, n.p)}"></i>${esc(value(n))}</span>`).join('');
    tip.style.display = 'block'; tip.style.width = tip.style.whiteSpace = '';
    if (tip.offsetWidth > width - 12) { tip.style.width = width - 12 + 'px'; tip.style.whiteSpace = 'normal'; }     // long names on a phone: two lines
    const bx = (x(tt) / W) * width;
    tip.style.left = Math.min(width - tip.offsetWidth - 6, Math.max(6, bx + 12)) + 'px';
    tip.style.top = '10px';
    svg.setAttribute('aria-valuenow', times.indexOf(tt) + 1);
    svg.setAttribute('aria-valuetext', text);
  };
  const hide = () => { shownT = null; tip.style.display = 'none'; hx.style.display = 'none'; dots.innerHTML = ''; };
  const move = (e) => {
    const r = svg.getBoundingClientRect();
    show(t0 + ((((e.clientX - r.left) / r.width) * W - L) / (W - L - R)) * span, r.width);
  };
  svg.style.touchAction = 'pan-y';
  svg.style.outlineOffset = '-3px';      // the box cuts off anything outside it, so the focus ring goes inside
  svg.addEventListener('pointermove', move);
  svg.addEventListener('pointerdown', move);
  // with a finger the value stays up after lifting it; it goes away when you tap somewhere else
  svg.addEventListener('pointerleave', (e) => { if (e.pointerType !== 'touch') hide(); });
  const showNth = (n) => show(times[Math.max(0, Math.min(times.length - 1, n))], svg.getBoundingClientRect().width);
  svg.addEventListener('focus', () => { if (svg.matches(':focus-visible')) showNth(times.length); });
  svg.addEventListener('blur', hide);
  svg.addEventListener('keydown', (e) => {
    const by = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, Home: -Infinity, End: Infinity }[e.key];
    if (!by) return;
    e.preventDefault();
    showNth((shownT == null ? times.length : times.indexOf(shownT)) + by);
  });
  box._kinds = kinds;
  chartTips.set(box, { svg, hide });
}
