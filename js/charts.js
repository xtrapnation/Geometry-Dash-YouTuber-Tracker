// History files and the hand-drawn SVG graphs used by the creator page and compare.
// Plain scripts that share one global scope, loaded in the order listed in index.html.
'use strict';

/* ═══════════════ HISTORY + GRAPHS ═══════════════ */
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
// what a graph box shows while the history downloads, and if that fails (with a retry button, wired in app.js)
const CHART_LOADING = '<div class="chart-msg loading">Loading graph…</div>';
const chartErrorHtml = (e) => `<div class="chart-msg">Couldn't load the graph history. ${esc(loadErrorText(e))}<button type="button" class="btn" data-retry="history">Try again</button></div>`;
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
  const span = historySpanDays(h), since = fmtDate(dayMs([...Object.keys(h.weekly), ...Object.keys(h.daily)].sort()[0] || isoDay(Date.now())));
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
// Gained over the chosen range, as % of where it started, and against the same-length stretch before it.
// Views include the nightly job's corrections for unlisted / re-listed videos, like the per-day graph.
function periodSummaryHtml(h, c, i, range) {
  const all = seriesFor(h, c, 'all').filter((p) => p[i] != null);
  if (all.length < 2) return '';
  const unit = i === 1 ? 'subscribers' : 'views';
  const fixes = i === 2 ? h.fixes[c.channelId] : null;
  const corr = (t0, t1) => { let x = 0; if (fixes) for (const [d, [shown, raw]] of Object.entries(fixes)) if (d > isoDay(t0) && d <= isoDay(t1)) x += shown - raw; return x; };
  const near = (t, tol) => all.reduce((b, p) => (Math.abs(p[0] - t) <= tol * 864e5 && (!b || Math.abs(p[0] - t) < Math.abs(b[0] - t)) ? p : b), null);
  const end = all[all.length - 1], N = range === 'all' ? null : Number(range);
  let a = N ? near(end[0] - N * 864e5, Math.max(1, N * 0.15)) : all[0];
  let partial = false;
  if (!a && N && all[0][0] > end[0] - N * 864e5) { a = all[0]; partial = true; }
  if (!a || a === end) return '';
  const days = Math.max(1, Math.round((end[0] - a[0]) / 864e5));
  const gain = end[i] - a[i] + corr(a[0], end[0]);
  const pct = a[i] > 0 ? (gain / a[i]) * 100 : null;
  const pctTxt = pct == null ? '' : ` (<b>${pct >= 0 ? '+' : '−'}${Math.abs(pct) >= 10 ? Math.abs(pct).toFixed(0) : Math.abs(pct).toFixed(1)}%</b>)`;
  const when = !N || partial ? `since ${fmtDate(a[0])}` : `in the last ${N === 365 ? 'year' : N === 180 ? '6 months' : N + ' days'}`;
  let vs = '';
  if (N && !partial) {
    const b = near(a[0] - days * 864e5, Math.max(1, days * 0.15));
    if (b && b !== a) {
      const prev = a[i] - b[i] + corr(b[0], a[0]);
      if (prev > 0) { const d = ((gain - prev) / prev) * 100; vs = ` · <span class="${d >= 0 ? 'up' : 'down'}">${d >= 0 ? '▲' : '▼'} ${Math.abs(d) >= 10 ? Math.abs(d).toFixed(0) : Math.abs(d).toFixed(1)}%</span> vs the ${days} days before`; }
    } else vs = ` · the ${days} days before aren't tracked yet`;
  }
  return `<b>${fmtG(gain)}</b> ${unit} ${when}${pctTxt} · about <b>${fmtG(Math.round(gain / days))}</b> a day${vs}`;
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
const isoDay = (t) => new Date(t).toISOString().slice(0, 10);
const FIX_NOTE = { drop: 'views hidden by unlisted or deleted videos, so this shows a typical day', back: 'views from videos made public again left out', relist: 'views from videos made public again left out' };
function dailyGains(pts, i, fixes = null) {
  const out = [];
  const fmtD = (t) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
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
    const g = Math.round((raw + corr) / days);
    const start = a[0] - 864e5, end = b[0] - 864e5;
    let label = days === 1 ? fmtD(end) : `${fmtD(start + 864e5)} – ${fmtD(end)} (avg per day)`;
    if (notes.length) label += ` · ${FIX_NOTE[notes[0]]}`;
    else if (g < 0) label += ` · YouTube's count dropped ${Math.abs(raw).toLocaleString()}`;
    out.push([days === 1 ? end : start + (end - start) / 2, Math.max(0, g), label, days > 1 ? 'avg' : notes.length || g < 0 ? 'fix' : '']);
  }
  return out;
}
// axis labels with just enough decimals that neighbouring lines never show the same number
function axisFmt(v, step) {
  const a = Math.abs(v), sign = v < 0 ? '-' : '';
  for (const [d, u] of [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']]) if (a >= d) return sign + (a / d).toFixed(Math.min(3, Math.max(0, Math.ceil(-Math.log10(step / d) - 1e-9)))) + u;
  return sign + Math.round(a).toLocaleString();
}
// Gridline spacing: span/n rounded to a 'nice' 1, 2, 5 or 10 × a power of ten (e.g. 37,000 → 50,000).
const niceStep = (span, n) => { const raw = span / n, p = 10 ** Math.floor(Math.log10(raw || 1)), f = raw / p; return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * p; };
// one listener for every chart: tapping outside a chart hides its value box (charts that are gone are dropped)
const chartTips = new Set();
document.addEventListener('pointerdown', (e) => {
  for (const t of chartTips) { if (!t.svg.isConnected) chartTips.delete(t); else if (!t.svg.contains(e.target)) t.hide(); }
});
// Simple SVG line chart with a hover readout. series: [{ name, color, pts: [[t, y, label?, kind?], …] }]
// kind 'avg' = an averaged stretch (drawn dashed), 'fix' = a day the nightly job corrected (gold ring);
// the kinds used are left in box._kinds for chartKeyHtml. opt: { zero, area, unit, peak }.
function drawChart(box, series, fmt, signed = false, opt = {}) {
  box._kinds = new Set();
  const live = series.filter((x) => x.pts.length);
  if (!live.some((x) => x.pts.length >= 2)) { box.innerHTML = `<div class="chart-msg">Not enough history for a graph yet. It builds up from the nightly updates.</div>`; return; }
  const W = Math.max(300, box.clientWidth), H = box.clientHeight || 260, L = 54, R = 14, T = 14, B = 26;
  const all = live.flatMap((x) => x.pts);
  const t0 = Math.min(...all.map((p) => p[0])), t1 = Math.max(...all.map((p) => p[0]));
  let y0 = Math.min(...all.map((p) => p[1])), y1 = Math.max(...all.map((p) => p[1]));
  if (y0 === y1) { y0 -= Math.max(1, y0 * 0.01); y1 += Math.max(1, y1 * 0.01); }
  const pad = (y1 - y0) * 0.08; y0 = signed ? y0 - pad : Math.max(0, y0 - pad); y1 += pad;
  if (opt.zero) { y0 = Math.min(0, y0); if (y1 <= 0) y1 = 1; }
  const step = niceStep(y1 - y0, 4);
  const x = (t) => L + (t1 === t0 ? (W - L - R) / 2 : ((t - t0) / (t1 - t0)) * (W - L - R));
  const y = (v) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
  let grid = '', axis = '';
  for (let v = Math.ceil(y0 / step) * step; v <= y1; v += step) { grid += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/>`; axis += `<text x="${L - 8}" y="${y(v) + 3.5}" text-anchor="end">${signed && v > 0 ? '+' : ''}${axisFmt(v, step)}</text>`; }
  const span = t1 - t0, dateFmt = { month: 'short', day: 'numeric', ...(span > 300 * 864e5 ? { year: '2-digit' } : {}) };
  const nx = Math.min(6, Math.max(2, Math.floor((W - L - R) / 90)));
  const stepD = [1, 2, 7, 14, 28, 56, 91, 182, 365, 730].find((d) => span / (d * 864e5) <= nx) || 730;
  for (let t = t1; t >= t0 - 1; t -= stepD * 864e5) {
    const px = x(t), anchor = px > W - R - 30 ? 'end' : px < L + 30 ? 'start' : 'middle';
    grid += `<line x1="${px}" x2="${px}" y1="${T}" y2="${H - B}" style="opacity:.45"/>`;
    axis += `<text x="${px}" y="${H - 8}" text-anchor="${anchor}">${new Date(t).toLocaleDateString(undefined, dateFmt)}</text>`;
  }
  const area = opt.area ? live.map((sr) => `<path d="M${x(sr.pts[0][0]).toFixed(1)},${y(Math.max(0, y0)).toFixed(1)}${sr.pts.map((p) => `L${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join('')}L${x(sr.pts[sr.pts.length - 1][0]).toFixed(1)},${y(Math.max(0, y0)).toFixed(1)}Z" style="fill:${sr.color};opacity:.14"/>`).join('') : '';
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
      if (p[3] === 'avg') return `<circle cx="${x(p[0]).toFixed(1)}" cy="${y(p[1]).toFixed(1)}" r="2.8" style="fill:var(--surface-2);stroke:${sr.color}" stroke-width="1.6"/>`;
      if (k === sr.pts.length - 1) return `<circle cx="${x(p[0]).toFixed(1)}" cy="${y(p[1]).toFixed(1)}" r="3.4" style="fill:${sr.color}"/>`;   // latest point
      return sr.pts.length < 40 ? `<circle cx="${x(p[0]).toFixed(1)}" cy="${y(p[1]).toFixed(1)}" r="2.4" style="fill:${sr.color}"/>` : '';
    }).join('');
    return `<path d="${solid}" fill="none" style="stroke:${sr.color}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>`
      + (dash ? `<path d="${dash}" fill="none" style="stroke:${sr.color}" stroke-width="2" stroke-dasharray="5 4" stroke-linecap="round" opacity=".75"/>` : '') + dots;
  }).join('');
  let peak = '';
  if (opt.peak && live[0]) { const p = live[0].pts.reduce((a, b) => (b[1] > a[1] ? b : a)); if (p[1] > 0) peak = `<circle cx="${x(p[0]).toFixed(1)}" cy="${y(p[1]).toFixed(1)}" r="5" style="fill:var(--gold);stroke:var(--surface)" stroke-width="2"/>`; }
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Graph"><g class="grid">${grid}</g><g class="axis">${axis}</g>${lines}${peak}<line class="hover-x" y1="${T}" y2="${H - B}" stroke-dasharray="3 3" style="display:none;stroke:var(--line-2)"/><g class="hover-dots"></g></svg><div class="tip"></div>`;
  const svg = $('svg', box), tip = $('.tip', box), hx = $('.hover-x', box), dots = $('.hover-dots', box);
  // the readout is only rebuilt when the pointer moves to a different day (moves within a day change nothing)
  let shownT = null;
  const move = (e) => {
    const r = svg.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    const t = t0 + ((px - L) / (W - L - R)) * span;
    const near = live.map((sr) => ({ sr, p: sr.pts.reduce((a, b) => (Math.abs(b[0] - t) < Math.abs(a[0] - t) ? b : a)) }));
    const tt = near[0].p[0];
    if (tt === shownT && tip.style.display === 'block') return;
    shownT = tt;
    hx.setAttribute('x1', x(tt)); hx.setAttribute('x2', x(tt)); hx.style.display = '';
    dots.innerHTML = near.map(({ sr, p }) => `<circle cx="${x(p[0])}" cy="${y(p[1])}" r="4" style="fill:${sr.color};stroke:var(--surface)" stroke-width="2"/>`).join('');
    tip.innerHTML = `<b>${esc(near[0].p[2] || new Date(tt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }))}</b>` + near.map(({ sr, p }) => `<span><i style="background:${sr.color}"></i>${live.length > 1 ? esc(sr.name) + ': ' : ''}${signed && p[1] > 0 ? '+' : ''}${p[1].toLocaleString()}${opt.unit ? ' ' + opt.unit : ''}</span>`).join('');
    tip.style.display = 'block';
    const bx = (x(tt) / W) * r.width;
    tip.style.left = Math.min(r.width - tip.offsetWidth - 6, Math.max(6, bx + 12)) + 'px';
    tip.style.top = '10px';
  };
  svg.style.touchAction = 'pan-y';
  svg.addEventListener('pointermove', move);
  svg.addEventListener('pointerdown', move);
  // with a finger the value stays up after lifting it; it goes away when you tap somewhere else
  box._kinds = kinds;
  svg.addEventListener('pointerleave', (e) => { if (e.pointerType === 'touch') return; tip.style.display = 'none'; hx.style.display = 'none'; dots.innerHTML = ''; });
  chartTips.add({ svg, hide: () => { tip.style.display = 'none'; hx.style.display = 'none'; dots.innerHTML = ''; } });
}
