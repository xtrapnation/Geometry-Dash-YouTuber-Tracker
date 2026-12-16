// The top of the page: headline stat cards, the Stats & Rankings window, the movers strip and highlights.
// Plain scripts that share one global scope, loaded in the order listed in index.html.
'use strict';

/* ═══════════════ RENDER: OVERVIEW ═══════════════ */
// Whole-tracker totals for a period. Gains and losses both count. The comparison with the period before
// comes from the nightly job (highlights.json → overview); without it only this period is shown.
function trackerTotals(w) {
  const t = { subs: 0, views: 0, up: 0, down: 0, flat: 0, measured: 0, uploads: 0, uploaders: 0, prevSubs: null, prevViews: null };
  for (const c of state.creators) {
    const g = c[`subGrowth${w}d`], v = c[`viewGrowth${w}d`], u = c[`uploads${w}d`];
    if (g != null) { t.subs += g; t.measured++; if (g > 0) t.up++; else if (g < 0) t.down++; else t.flat++; }
    if (v != null) t.views += v;
    if (u) { t.uploads += u; t.uploaders++; }
  }
  const ov = highlightsData?.overview;
  const same = ov && state.creators.some((c) => c.fetchedAt) && ov.day === new Date(Math.max(...state.creators.map((c) => c.fetchedAt || 0))).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
  const o = same && ov.windows?.[w];
  if (o) { t.prevSubs = o.prevSubs; t.prevViews = o.prevViews; }
  return t;
}
const medianOf = (xs) => { if (!xs.length) return null; const a = [...xs].sort((x, y) => x - y), m = a.length >> 1; return a.length % 2 ? a[m] : Math.round((a[m - 1] + a[m]) / 2); };
// ▲/▼ percentage change from the previous period, e.g. ▲11%. Empty when there's nothing to compare with.
const vsPrev = (now, prev, long = false) => {
  if (prev == null || prev <= 0) return '';
  const d = ((now - prev) / prev) * 100, a = Math.abs(d);
  return ` <span class="${d >= 0 ? 'up' : 'down'}" title="Compared with the ${winLabel()} before">${d >= 0 ? '▲' : '▼'}${a >= 10 ? a.toFixed(0) : a.toFixed(1)}%</span>${long ? ' vs the period before' : ''}`;
};
// creators that joined the tracker in the last N days (not counting the ones there from the start)
function addedCount(days, list = false) {
  const ds = state.creators.map((c) => c.addedAt).filter(Boolean).sort();
  if (!ds.length) return list ? [] : 0;
  const since = ds[0], from = new Date(Date.now() - days * 864e5).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
  const hits = state.creators.filter((c) => c.addedAt && c.addedAt > since && c.addedAt >= from);
  return list ? hits : hits.length;
}

/* ═══════════════ STATS & RANKINGS WINDOW ═══════════════ */
const rk = { win: 1, list: 'gains', kind: 'subs' };
const RK_TOP = 100;  // how many creators each ranking lists
const RK_LISTS = ['gains', 'pct', 'small', 'declines', 'uploads', 'new'];
// opts from the link (#rankings?l=pct&k=views&w=7); anything missing keeps its current value
function openRankings(opts = {}) {
  const w = Number(opts.w);
  rk.win = [1, 7, 28].includes(w) ? w : state.view === 'rankings' ? rk.win : winKey();
  if (RK_LISTS.includes(opts.l)) rk.list = opts.l;
  if (opts.k === 'subs' || opts.k === 'views') rk.kind = opts.k;
  showView('rankings');
  renderRankings();
}
const rankingsHash = () => `rankings?l=${rk.list}&k=${rk.kind}&w=${rk.win}`;
function renderRankings() {
  const w = rk.win, wl = winLabel(w);
  if (state.view === 'rankings' && !$('#dlg-creator').open) setHash(rankingsHash());
  $$('#rk-win button').forEach((b) => b.classList.toggle('on', Number(b.dataset.w) === w));
  $$('#rk-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.l === rk.list));
  $$('#rk-kind button').forEach((b) => b.classList.toggle('on', b.dataset.k === rk.kind));
  const t = trackerTotals(w), n = state.creators.length, added = addedCount(w === 1 ? 1 : w);
  $('#rk-asof').textContent = state.updatedAt ? `As of ${new Date(state.updatedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} · ${n.toLocaleString()} creators` : '';
  const tile = (l, v, sub) => `<div class="cr-stat"><div class="l">${l}</div><div class="v">${v}</div><div class="s">${sub}</div></div>`;
  $('#rk-kpis').innerHTML = !t.measured ? `<div class="empty-note">No ${wl} growth data yet. It builds up from the nightly updates.</div>` : [
    tile('Subs gained', fmtG(t.subs), t.prevSubs > 0 ? `${vsPrev(t.subs, t.prevSubs)} vs the ${wl} before` : 'all creators together'),
    tile('Views gained', fmtG(t.views), t.prevViews > 0 ? `${vsPrev(t.views, t.prevViews)} vs the ${wl} before` : 'all creators together'),
    tile('Subs per creator', fmtG(Math.round(t.subs / t.measured)), `average · median <b>${fmtG(medianOf(state.creators.map((c) => c[`subGrowth${w}d`]).filter((x) => x != null)))}</b>`),
    tile('Up / down', `${t.up.toLocaleString()} <span class="dim" style="font-size:.6em">/ ${t.down.toLocaleString()}</span>`, `gained / lost subs${t.flat ? ` · <b>${t.flat.toLocaleString()}</b> same` : ''}`),
    tile('Uploads', t.uploads.toLocaleString(), `by <b>${t.uploaders.toLocaleString()}</b> creators`),
    tile('New creators', added ? '+' + added : '0', 'joined the tracker'),
  ].join('');
  // rankings
  const L = rk.list, kind = rk.kind, isSubs = kind === 'subs';
  const growthKey = (isSubs ? 'subGrowth' : 'viewGrowth') + w + 'd', size = (c) => (isSubs ? c.subscribers : c.totalViews);
  const live = state.creators.filter((c) => !isGone(c));
  $('#rk-kind').hidden = L === 'uploads' || L === 'new';
  const pctTxt = (p) => '+' + (p * 100).toFixed(p >= 0.1 ? 0 : 1) + '%';
  let rows = [], desc = '';
  // % of where they started; only channels big enough that YouTube's rounding doesn't make the number up
  const pctList = (min, max) => live.map((c) => {
    const d = c[growthKey], now = size(c); if (d == null || d <= 0 || now == null) return null;
    const base = now - d;
    if (isSubs ? base < min || base >= max || d < 2 * subStep(base) : base < min * 50 || base >= max * 50) return null;
    return { c, v: d / base, d };
  }).filter(Boolean).sort((a, b) => b.v - a.v || b.d - a.d);
  const unit = isSubs ? 'subs' : 'views';
  if (L === 'gains') {
    desc = `Most ${isSubs ? 'subscribers' : 'views'} gained in ${wl}`;
    rows = live.filter((c) => c[growthKey] > 0).sort((a, b) => b[growthKey] - a[growthKey]).slice(0, RK_TOP)
      .map((c) => ({ c, val: `<span class="pill ${growthTier(c[growthKey], isSubs ? 1 : 100)}">${fmtG(c[growthKey])}</span>`, sub: `${fmtN(size(c))} ${unit}` }));
  } else if (L === 'pct' || L === 'small') {
    const small = L === 'small';
    desc = small ? `Fastest growing channels under 100K subscribers, ${wl}` : `Biggest growth compared to their size, ${wl} (10K+ subscribers)`;
    rows = pctList(small ? 1000 : 10000, small ? 100000 : Infinity).slice(0, RK_TOP)
      .map(({ c, v, d }) => ({ c, val: `<span class="pill green">${pctTxt(v)}</span>`, sub: `${fmtG(d)} ${unit} · now ${fmtN(size(c))}` }));
  } else if (L === 'declines') {
    desc = `Most ${isSubs ? 'subscribers' : 'views'} lost in ${wl}`;
    rows = live.filter((c) => c[growthKey] < 0).sort((a, b) => a[growthKey] - b[growthKey]).slice(0, RK_TOP)
      .map((c) => ({ c, val: `<span class="pill t-neg">${fmtG(c[growthKey])}</span>`, sub: `${fmtN(size(c))} ${unit}` }));
  } else if (L === 'uploads') {
    const k = `uploads${w}d`;
    desc = `Most videos uploaded in ${wl}`;
    rows = live.filter((c) => c[k] > 0).sort((a, b) => b[k] - a[k] || (b.subscribers || 0) - (a.subscribers || 0)).slice(0, RK_TOP)
      .map((c) => ({ c, val: `<span class="pill plain">${c[k]}${w === 28 && c.uploadsCapped ? '+' : ''} videos</span>`, sub: `${fmtSubs(c.subscribers)} subscribers` }));
  } else if (L === 'new') {
    desc = 'Added to the tracker in the last 28 days, newest first';
    rows = addedCount(28, true).sort((a, b) => (b.addedAt || '').localeCompare(a.addedAt || '') || (b.subscribers || 0) - (a.subscribers || 0)).slice(0, RK_TOP)
      .map((c) => ({ c, val: `<span class="pill plain">${fmtDate(dayMs(c.addedAt))}</span>`, sub: `${fmtSubs(c.subscribers)} subscribers` }));
  }
  $('#rk-desc').textContent = desc;
  $('#rk-list').innerHTML = rows.length ? rows.map(({ c, val, sub }, i) => `<a class="rk-row" href="#c=${esc(creatorKey(c))}" data-creator="${esc(creatorKey(c))}"><span class="n">${i + 1}</span>${avatarHtml(c)}<span class="nm"><b>${esc(c.name)}</b><small>${sub}</small></span>${val}</a>`).join('')
    : `<div class="empty-note">${L === 'new' ? 'No creators added in the last 28 days (this fills in after the next nightly update).' : `Nothing here for ${wl} yet.`}</div>`;
}

// Growth text for the stat cards: green up, red down, grey when nothing changed
const gainHtml = (d) => `<b class="${d > 0 ? 'up' : d < 0 ? 'down' : 'flat'}">${fmtG(d)}</b>`;
// the Active creators card is "pressed" while the list shows only active creators
function syncActiveCard() {
  const b = $('#k-active-card'), on = state.filters.upload.size === 1 && state.filters.upload.has('yes');
  b.classList.toggle('on', on); b.setAttribute('aria-pressed', on);
  b.title = on ? 'Showing only active creators. Click to show everyone' : `${b.dataset.tip || ''}. Click to show only active creators`;
}
function renderKpis() {
  const cs = state.creators;
  const n = cs.length;
  const shorts = cs.filter((c) => c.type === 'shorts').length;
  const subs = cs.reduce((a, c) => a + (c.subscribers || 0), 0);
  const views = cs.reduce((a, c) => a + (c.totalViews || 0), 0);
  const yes = cs.filter((c) => c.uploading === 'yes').length;
  const rare = cs.filter((c) => c.uploading === 'rare').length;
  const no = n - yes - rare;
  const w = winKey(), t = trackerTotals(w);
  const added = addedCount(28);

  $('#k-count').textContent = n.toLocaleString();
  $('#k-count-sub').innerHTML = `${(n - shorts).toLocaleString()} longform · ${shorts.toLocaleString()} shorts`;
  $('#k-count-sub').title = added ? `${added} creators added in the last 28 days` : '';
  $('#k-subs').textContent = fmtN(subs);
  $('#k-subs').title = subs.toLocaleString() + ' subscribers';
  $('#k-subs-sub').innerHTML = t.measured ? `${gainHtml(t.subs)} in ${winLabel()}` : `no ${winLabel()} data yet`;
  $('#k-views').textContent = fmtN(views);
  $('#k-views').title = views.toLocaleString() + ' views';
  $('#k-views-sub').innerHTML = t.measured ? `${gainHtml(t.views)} in ${winLabel()}` : `no ${winLabel()} data yet`;
  $('#k-subs-card').href = `#rankings?l=gains&k=subs&w=${w}`;
  $('#k-views-card').href = `#rankings?l=gains&k=views&w=${w}`;
  $('#k-active').textContent = yes.toLocaleString();
  $('#k-active-sub').textContent = n ? `${Math.round((yes / n) * 100)}%` : '';
  $('#k-active-card').dataset.tip = `${yes.toLocaleString()} active · ${rare.toLocaleString()} rarely · ${no.toLocaleString()} inactive`;
  syncActiveCard();
  const pct = (x) => (n ? (x / n) * 100 : 0);
  $('#k-meter').innerHTML = `<i style="width:${pct(yes)}%;background:var(--green)"></i><i style="width:${pct(rare)}%;background:var(--amber)"></i><i style="width:${pct(no)}%;background:var(--muted);opacity:.5"></i>`;
}

function avatarHtml(c, cls = 'av') {
  return c.avatar
    ? `<img class="${cls}" src="${esc(smallAvatar(c.avatar))}" alt="" loading="lazy" decoding="async" width="40" height="40" referrerpolicy="no-referrer" data-initial="${esc((c.name || '?')[0].toUpperCase())}">`
    : `<span class="av-ph">${esc((c.name || '?')[0].toUpperCase())}</span>`;
}

// The strip above the table: the biggest gains in the chosen period (views or subs), then "View all" → Rankings.
// It shows as many creators as fit with their whole name (at least 3); phones swipe through all of them.
const MOVERS_MAX = 8;
function renderMovers() {
  if (!state.source) return; // keeps "Loading…" until the creator list is in
  const list = $('#movers-list');
  if (state.source === 'none') { list.innerHTML = '<div class="mover-empty">Not available: the creator list didn\'t load.</div>'; return; }
  const kind = state.moversKind, w = winKey(), delta = kind === 'subs' ? subDelta : viewDelta;
  $('#movers-period').value = String(w);
  $('#movers-all').href = `#rankings?l=gains&k=${kind}&w=${w}`;
  const top = state.creators.filter((c) => !isGone(c)).map((c) => ({ c, d: delta(c) })).filter((x) => x.d != null && x.d > 0)
    .sort((a, b) => b.d - a.d).slice(0, MOVERS_MAX);
  list.innerHTML = top.length ? top.map(({ c, d }, i) => `<a class="mover" href="#c=${esc(creatorKey(c))}" data-creator="${esc(creatorKey(c))}" title="${esc(c.name)}: ${fmtG(d)} ${kind === 'subs' ? 'subscribers' : 'views'} in ${winLabel()}"><span class="mover-rank">#${i + 1}</span>${avatarHtml(c)}<span class="mover-name">${esc(c.name)}</span><span class="pill green">${fmtG(d)}</span></a>`).join('')
    : `<div class="mover-empty">No ${winLabel()} growth data yet. It builds up from the nightly updates.</div>`;
  fitMovers();
}
// Hide the movers that would be cut off (a mouse can't swipe); touch screens keep them all and scroll.
function fitMovers() {
  const list = $('#movers-list'), items = $$('.mover', list);
  items.forEach((a) => { a.hidden = false; a.classList.remove('squeeze'); });
  if (!items.length || matchMedia('(hover: none)').matches) return;
  const right = list.getBoundingClientRect().right;
  items.forEach((a, i) => { if (i >= 3 && a.getBoundingClientRect().right > right + 1) a.hidden = true; });
  // once one is hidden, all after it go too (keeps the order 1, 2, 3 … without gaps)
  const first = items.findIndex((a) => a.hidden);
  if (first > 0) items.slice(first).forEach((a) => { a.hidden = true; });
  // even the top 3 don't fit whole: let their names shorten instead of hiding any
  if (items.slice(0, 3).some((a) => a.getBoundingClientRect().right > right + 1)) items.slice(0, 3).forEach((a) => a.classList.add('squeeze'));
}


function renderUpdated() {
  const el = $('#upd-text');
  const text = !state.updatedAt ? (state.source ? 'unknown' : 'loading…') : timeAgo(state.updatedAt);
  if (el.textContent !== text) el.textContent = text; // runs every minute: only touch the page when it changes
  $('#changelog-btn').title = (state.updatedAt ? 'Last updated ' + new Date(state.updatedAt).toLocaleString() + '. ' : '') + "Click for what's new";
}

/* ═══════════════ HIGHLIGHTS ═══════════════ */
let highlightsP = null, highlightsData = null, highlightsLoaded = false;
function loadHighlights() {
  return highlightsP || (highlightsP = fetch(CONFIG.highlightsUrl, { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)).catch(() => null)
    .then((d) => { highlightsData = d; highlightsLoaded = true; renderMovers(); if (state.creators.length) renderKpis(); if (state.view === 'uploads') renderUploads(); return d; }));
}
// YouTube shows subscriber counts to 3 significant figures, so a gain of one "step" can be rounding alone
const subStep = (n) => 10 ** Math.max(0, Math.floor(Math.log10(Math.max(1, n))) - 2);
