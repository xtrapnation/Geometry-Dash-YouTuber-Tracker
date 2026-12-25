// The top of the page: headline stat cards, the Stats & Rankings window, the movers strip and highlights.
// Plain scripts that share one global scope, loaded in the order listed in index.html.
'use strict';

/* ═══════════════ RENDER: OVERVIEW ═══════════════ */
// Put HTML somewhere only when it's different from last time, so the browser has nothing to redo when it isn't
const setHtml = (el, html) => { if (el._html !== html) { el._html = html; el.innerHTML = html; } };
// Remembers what fn gives (for each key) until the creator list changes, so it isn't worked out again on every click
function perList(fn) {
  let v = null, known;
  return (key) => {
    if (v !== dataVersion) { v = dataVersion; known = new Map(); }
    if (!known.has(key)) known.set(key, fn(key));
    return known.get(key);
  };
}
// Whole-tracker totals for a period. Gains and losses both count.
const periodTotals = perList((w) => {
  const t = { subs: 0, views: 0, up: 0, down: 0, flat: 0, measured: 0, uploads: 0, uploaders: 0 };
  const gk = `subGrowth${w}d`, vk = `viewGrowth${w}d`, uk = `uploads${w}d`;
  for (const c of state.creators) {
    const g = c[gk], v = c[vk], u = c[uk];
    if (g != null) { t.subs += g; t.measured++; if (g > 0) t.up++; else if (g < 0) t.down++; else t.flat++; }
    if (v != null) t.views += v;
    if (u) { t.uploads += u; t.uploaders++; }
  }
  return t;
});
// The day (Pacific) of the newest stats in the list
const statsDay = perList(() => { let at = 0; for (const c of state.creators) if (c.fetchedAt > at) at = c.fetchedAt; return at ? pacificDay(at) : null; });
// Those totals, plus what's needed to compare them with the period before. That comes from the nightly job (highlights.json
// → overview, which arrives a little later). Only creators with a number for both periods can be compared, so nowSubs and
// nowViews are what just those creators gained this period, prevSubs and prevViews the period before, and `both` is how
// many they are. All null when there's nothing (fair) to compare with, or when the file is from another night than the list.
function trackerTotals(w) {
  const t = { ...periodTotals(w), nowSubs: null, nowViews: null, prevSubs: null, prevViews: null, both: null };
  const ov = highlightsData?.overview, o = ov && ov.day === statsDay() && ov.windows?.[w];
  if (!o) return t;
  if (o.nowSubs != null) [t.nowSubs, t.nowViews, t.both] = [o.nowSubs, o.nowViews, o.n ?? null];
  // older files don't have those two: then everyone's total is close enough, if nearly all of them go back that far
  else if (w === 1 || trackedTwice(w) >= t.measured * 0.9) [t.nowSubs, t.nowViews] = [t.subs, t.views];
  else return t;
  [t.prevSubs, t.prevViews] = [o.prevSubs, o.prevViews];
  return t;
}
// How many of the measured creators were already tracked before the period before this one
const trackedTwice = perList((w) => {
  const from = isoDay(dayMs(statsDay()) - 2 * w * 864e5), key = `subGrowth${w}d`;
  return state.creators.filter((c) => c[key] != null && c.addedAt && c.addedAt <= from).length;
});
// "970 of 2,129 creators": who a total covers, if that isn't everyone (new creators have no number for the whole period yet)
const coverText = (t) => (t.measured < state.creators.length ? `${t.measured.toLocaleString('en-US')} of ${state.creators.length.toLocaleString('en-US')} creators` : '');
const medianOf = (xs) => { if (!xs.length) return null; const a = [...xs].sort((x, y) => x - y), m = a.length >> 1; return a.length % 2 ? a[m] : Math.round((a[m - 1] + a[m]) / 2); };
// How much more or less than the period before, e.g. "▲11% vs the 24h before". Empty when there's nothing to compare with.
const vsPrev = (now, prev, w, both) => {
  if (now == null || prev == null || prev <= 0) return '';
  const d = ((now - prev) / prev) * 100, a = Math.abs(d);
  const tip = both ? `Compares the ${both.toLocaleString('en-US')} creators with a number for both periods` : `Compared with the ${winLabel(w)} before`;
  const by = a < 0.05 ? 'same as' : `<strong class="${d >= 0 ? 'up' : 'down'}">${d >= 0 ? '▲' : '▼'}${a >= 9.95 ? a.toFixed(0) : a.toFixed(1)}%</strong> vs`;
  return `<span title="${tip}">${by} ${wide('the ')}${winLabel(w)} before</span>`;
};
// A word that's left out on phones, where the tiles are narrow (not a <span>: those get a line of their own there)
const wide = (word) => `<i class="m-hide">${word}</i>`;
// A day from the nightly history ("2026-12-22") as text. It's that same day for everyone, wherever in the world they are.
const dayText = (day) => fmtDate(new Date(day + 'T12:00'));
// creators that joined the tracker in the last N days (not counting the ones there from the start)
const firstAdded = perList(() => { let first = null; for (const c of state.creators) if (c.addedAt && (!first || c.addedAt < first)) first = c.addedAt; return first; });
function addedCount(days, list = false) {
  const first = firstAdded(), from = isoDay(dayMs(statsDay() || pacificDay(Date.now())) - days * 864e5);     // counted back from the newest stats, like the gains
  const hits = state.creators.filter((c) => c.addedAt && c.addedAt > first && c.addedAt > from);
  return list ? hits : hits.length;
}

/* ═══════════════ STATS & RANKINGS WINDOW ═══════════════ */
const rk = { win: 1, list: 'gains', kind: 'views' };
const RK_TOP = 100;  // how many creators each ranking lists
const RK_LISTS = ['gains', 'pct', 'small', 'declines', 'uploads', 'new'];
// opts from the link (#rankings?l=pct&k=views&w=7); anything missing keeps its current value
function openRankings(opts = {}) {
  const w = Number(opts.w);
  rk.win = [1, 7, 28].includes(w) ? w : state.view === 'rankings' ? rk.win : winKey();
  if (RK_LISTS.includes(opts.l)) rk.list = opts.l;
  if (opts.k === 'subs' || opts.k === 'views') rk.kind = opts.k;
  const fromLink = opts.l && state.view !== 'rankings' && !history.state;   // a tap on “View all” (not Back or Forward: those come with a state)
  showView('rankings');
  renderRankings();
  if (fromLink && compact.matches) scrollBy(0, $('#rk-tabs').getBoundingClientRect().top - $('#tabs').offsetHeight - 12);
  if (highlightsError) loadHighlights();   // the comparison with the period before couldn't be downloaded: try once more
}
const rankingsHash = () => `rankings?l=${rk.list}&k=${rk.kind}&w=${rk.win}`;
const medianGain = perList((w) => medianOf(state.creators.map((c) => c[`subGrowth${w}d`]).filter((x) => x != null)));
function renderRankings() {
  const w = rk.win, wl = winLabel(w);
  if (state.view === 'rankings' && !$('#dlg-creator').open) setHash(rankingsHash());
  const mark = (sel, attr, isOn) => $$(sel + ' button').forEach((b) => { const on = isOn(b); b.classList.toggle('on', on); b.setAttribute(attr, on); });
  mark('#rk-win', 'aria-pressed', (b) => Number(b.dataset.w) === w);
  mark('#rk-tabs', 'aria-selected', (b) => b.dataset.l === rk.list);
  mark('#rk-kind', 'aria-pressed', (b) => b.dataset.k === rk.kind);
  $('#rk-kind').hidden = ['declines', 'uploads', 'new'].includes(rk.list);
  if (!state.source || state.source === 'none') {   // no list yet (or it didn't load), which isn't the same as "nobody gained anything"
    $('#rk-asof').textContent = ''; $('#rk-desc').textContent = '';
    setHtml($('#rk-kpis'), `<div class="empty-note">${state.source ? "Not available: the creator list didn't load." : 'Loading…'}</div>`);
    setHtml($('#rk-list'), '');
    return;
  }
  const t = trackerTotals(w), n = state.creators.length, added = addedCount(w), cover = coverText(t);
  $('#rk-asof').textContent = state.updatedAt ? `As of ${new Date(numbersFrom()).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} · ${n.toLocaleString('en-US')} creators` : '';
  const hours = highlightsData?.overview?.day === statsDay() && highlightsData.overview.windows?.[1]?.hours;      // after a late or missed night
  if (w === 1 && hours && Math.abs(hours - 24) > 2) $('#rk-asof').textContent += ` · 24h covers ${Math.round(hours)} hours`;
  const tile = (l, v, sub) => `<div class="cr-stat"><div class="l">${l}</div><div class="v">${v}</div><div class="s">${sub}</div></div>`;
  const from = (vs) => vs + (cover ? `<div>${wide('from ')}${cover}</div>` : '') || 'all creators together';
  setHtml($('#rk-kpis'), !t.measured ? `<div class="empty-note">No ${wl} growth data yet. It builds up from the nightly updates.</div>` : [
    tile('Subs gained', fmtG(t.subs), from(vsPrev(t.nowSubs, t.prevSubs, w, t.both))),
    tile('Views gained', fmtG(t.views), from(vsPrev(t.nowViews, t.prevViews, w, t.both))),
    tile('Subs per creator', fmtG(Math.round(t.subs / t.measured)), `average · median <b>${fmtG(medianGain(w))}</b>`),
    tile('Up / down', `${t.up.toLocaleString('en-US')} <span class="dim" style="font-size:.6em">/ ${t.down.toLocaleString('en-US')}</span>`, `gained / lost subs${t.flat ? ` · <b>${t.flat.toLocaleString('en-US')}</b> same` : ''}`),
    tile('Uploads', t.uploads.toLocaleString('en-US'), `by <b>${t.uploaders.toLocaleString('en-US')}</b> creator${t.uploaders === 1 ? '' : 's'}`),
    tile('New creators', added ? '+' + added.toLocaleString('en-US') : '0', 'joined the tracker'),
  ].join(''));
  // rankings
  if (innerWidth <= 560) $('#rk-kpis').tabIndex = 0; else $('#rk-kpis').removeAttribute('tabindex');      // phones: they slide sideways, with the arrow keys too
  // (only subscribers can go down: lost views are taken out every night, so for views Declines would always be empty)
  const L = rk.list, isSubs = L === 'declines' || rk.kind === 'subs';
  const growthKey = (isSubs ? 'subGrowth' : 'viewGrowth') + w + 'd', size = (c) => (isSubs ? c.subscribers : c.totalViews);
  const sizeText = (c) => (isSubs ? fmtSubs(c.subscribers) : fmtN(c.totalViews));
  const live = state.creators.filter((c) => !isGone(c));
  const colour = (d) => tier(d, (isSubs ? 1 : 100) * w);   // by this window's period, which can differ from the list's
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
    rows = live.filter((c) => c[growthKey] > 0).sort((a, b) => b[growthKey] - a[growthKey] || a._rank - b._rank).slice(0, RK_TOP)
      .map((c) => ({ c, val: `<span class="pill ${colour(c[growthKey])}">${fmtG(c[growthKey])}</span>`, sub: `${sizeText(c)} ${unit}` }));
  } else if (L === 'pct' || L === 'small') {
    const small = L === 'small';
    desc = small ? `Fastest growing channels under ${isSubs ? '100K subscribers' : '5M total views'}, ${wl}` : `Biggest growth compared to their size, ${wl} (${isSubs ? '10K+ subscribers' : '500K+ total views'})`;
    rows = pctList(small ? 1000 : 10000, small ? 100000 : Infinity).slice(0, RK_TOP)
      .map(({ c, v, d }) => ({ c, val: `<span class="pill green">${pctTxt(v)}</span>`, sub: `${fmtG(d)} ${unit} · now ${sizeText(c)}` }));
  } else if (L === 'declines') {
    desc = `Most subscribers lost in ${wl}`;
    rows = live.filter((c) => c[growthKey] < 0).sort((a, b) => a[growthKey] - b[growthKey] || a._rank - b._rank).slice(0, RK_TOP)
      .map((c) => ({ c, val: `<span class="pill t-neg">${fmtG(c[growthKey])}</span>`, sub: `${sizeText(c)} ${unit}` }));
  } else if (L === 'uploads') {
    const k = `uploads${w}d`;
    desc = `Most videos uploaded in ${wl}`;
    rows = live.filter((c) => c[k] > 0).sort((a, b) => b[k] - a[k] || (b.subscribers || 0) - (a.subscribers || 0)).slice(0, RK_TOP)
      .map((c) => ({ c, val: `<span class="pill plain">${c[k]}${w === 28 && c.uploadsCapped ? '+' : ''} video${c[k] === 1 ? '' : 's'}</span>`, sub: `${fmtSubs(c.subscribers)} subscribers` }));
  } else if (L === 'new') {
    desc = 'Added to the tracker in the last 28 days, newest first';
    rows = addedCount(28, true).sort((a, b) => (b.addedAt || '').localeCompare(a.addedAt || '') || (b.subscribers || 0) - (a.subscribers || 0)).slice(0, RK_TOP)
      .map((c) => ({ c, val: `<span class="pill plain">${dayText(c.addedAt)}</span>`, sub: `${fmtSubs(c.subscribers)} subscribers` }));
  }
  $('#rk-desc').textContent = desc;
  const jumpy = isSubs && w === 1 && L !== 'uploads' && L !== 'new' ? '<p class="ms-note">YouTube rounds subscriber counts, so daily gains come in jumps. 7 or 28 days is more accurate.</p>' : '';
  // who can't be in it: added after the period began, so there's no number for it yet (a few of them don't matter)
  const past = w === 1 ? '24 hours' : `${w} days`, start = isoDay(dayMs(statsDay() || pacificDay(Date.now())) - w * 864e5);
  const late = rows.length && L !== 'uploads' && L !== 'new' ? live.filter((c) => c[growthKey] == null && c.addedAt > start).length : 0;
  const fresh = late > live.length * 0.05 ? `<p class="ms-note">${late.toLocaleString('en-US')} creators aren't in this list yet: they were added to the tracker less than ${past} ago.</p>` : '';
  setHtml($('#rk-list'), jumpy + fresh + '<div>' + (rows.length ? rows.map(({ c, val, sub }, i) => `<a class="rk-row" href="${esc(creatorHref(c))}" data-creator="${esc(creatorKey(c))}"><span class="n">${i + 1}</span>${avatarHtml(c)}<span class="nm"><b>${esc(c.name)}</b><small>${sub}</small></span>${val}</a>`).join('')
    : `<div class="empty-note">${L === 'new' ? 'No creators added in the last 28 days (this fills in after the next nightly update).' : L === 'declines' && t.measured ? `Nobody lost subscribers in the past ${past}.` : `Nothing here for ${wl} yet.`}</div>`) + '</div>');
}

// Growth text for the stat cards: green up, red down, grey when nothing changed
const gainHtml = (d) => `<b class="${d > 0 ? 'up' : d < 0 ? 'down' : 'flat'}">${fmtG(d)}</b>`;
// the Active creators card is "pressed" while the list shows only active creators
let activeTip = '', activeTitle = '';   // "1,167 active · 510 rarely · 452 inactive", and the whole text of its tooltip
function syncActiveCard() {
  const b = $('#k-active-card'), on = state.filters.upload.size === 1 && state.filters.upload.has('yes');
  b.classList.toggle('on', on); b.setAttribute('aria-pressed', on);
  const title = on ? 'Showing only active creators. Click to show everyone' : `${activeTip}Click to show only active creators`;
  if (title !== activeTitle) b.title = activeTitle = title;
}
const listTotals = perList(() => {
  const t = { shorts: 0, subs: 0, views: 0, yes: 0, rare: 0 };
  for (const c of state.creators) {
    if (c.type === 'shorts') t.shorts++;
    t.subs += c.subscribers || 0; t.views += c.totalViews || 0;
    if (c.uploading === 'yes') t.yes++; else if (c.uploading === 'rare') t.rare++;
  }
  return t;
});
function renderKpis() {
  const n = state.creators.length;
  if (!n) { syncActiveCard(); return; }   // no list yet: last night's numbers stay (they're in the page itself)
  const { shorts, subs, views, yes, rare } = listTotals(), no = n - yes - rare, long = n - shorts;
  const w = winKey(), t = trackerTotals(w), added = addedCount(28);

  setHtml($('#k-count'), n.toLocaleString('en-US'));
  // phones only have room for the short version
  setHtml($('#k-count-sub'), `<span class="m-hide">${long.toLocaleString('en-US')} longform · ${shorts.toLocaleString('en-US')} shorts</span><span class="m-show">${Math.round((shorts / n) * 100)}% shorts</span>`);
  $('#k-count-sub').title = [`${long.toLocaleString('en-US')} longform · ${shorts.toLocaleString('en-US')} shorts`, added ? `${added.toLocaleString('en-US')} creators added in the last 28 days` : ''].filter(Boolean).join(' · ');
  setHtml($('#k-subs'), fmtN(subs));
  $('#k-subs').title = subs.toLocaleString('en-US') + ' subscribers';
  setHtml($('#k-views'), fmtN(views));
  $('#k-views').title = views.toLocaleString('en-US') + ' views';
  // When a good part of the creators has no number for this period yet, the card says how many it's from, on the same line
  // if there's room and else below it (a few that were just added don't matter: then it's only in the tooltip)
  const cover = coverText(t), from = t.measured < n * 0.95 ? `<span class="kpi-cover"> <span>(${cover})</span></span>` : '';
  for (const [el, d] of [[$('#k-subs-sub'), t.subs], [$('#k-views-sub'), t.views]]) {
    setHtml(el, t.measured ? `${gainHtml(d)} in ${winLabel()}${from}` : `no ${winLabel()} data yet`);
    el.title = t.measured && cover ? `From ${cover}. The others haven't been tracked that long yet` : '';
  }
  $('#k-subs-card').href = `#rankings?l=gains&k=subs&w=${w}`;
  $('#k-views-card').href = `#rankings?l=gains&k=views&w=${w}`;
  setHtml($('#k-active'), yes.toLocaleString('en-US'));
  setHtml($('#k-active-sub'), `${Math.round((yes / n) * 100)}%`);
  activeTip = `${yes.toLocaleString('en-US')} active · ${rare.toLocaleString('en-US')} rarely · ${no.toLocaleString('en-US')} inactive. `;
  syncActiveCard();
  const pct = (x) => (x / n) * 100;
  setHtml($('#k-meter'), `<i style="width:${pct(yes)}%;background:var(--green)"></i><i style="width:${pct(rare)}%;background:var(--amber)"></i><i style="width:${pct(no)}%;background:var(--muted);opacity:.5"></i>`);
}

// Profile picture, or the first letter of the name. data-pic marks letters that get their picture once it's downloaded.
const initial = (name) => ([...(name || '?')][0] || '?').toUpperCase();
function avatarHtml(c, cls = 'av') {
  return c.avatar
    ? `<img class="${cls}" src="${esc(smallAvatar(c.avatar))}" alt="" loading="lazy" decoding="async" width="40" height="40" referrerpolicy="no-referrer" data-initial="${esc(initial(c.name))}">`
    : `<span class="av-ph"${c.channelId ? ` data-pic="${esc(c.channelId)}"` : ''}>${esc(initial(c.name))}</span>`;
}
// The rest of the pictures arrived: swap the letters for them, on the page and in list rows that aren't on it now
function showPictures() {
  const rows = [...rowEls.values()].map((tr) => $('.av-ph[data-pic]', tr)).filter(Boolean);
  const tpl = document.createElement('template');
  for (const el of new Set([...$$('.av-ph[data-pic]'), ...rows])) {
    const c = findCreator(el.dataset.pic); if (!c?.avatar) continue;
    tpl.innerHTML = el.closest('#cr-id') ? bigAvatarHtml(c) : avatarHtml(c);
    el.replaceWith(tpl.content.firstChild);
  }
}

// The strip above the table: the biggest gains in the chosen period (views or subs), then "View all" → Rankings.
// It shows as many creators as fit with their whole name (at least 3); phones swipe through all of them.
const MOVERS_MAX = 8;
function renderMovers() {
  if (!state.source) return; // keeps "Loading…" until the creator list is in
  const list = $('#movers-list');
  if (state.source === 'none') { setHtml(list, '<div class="mover-empty">Not available: the creator list didn\'t load.</div>'); return; }
  const kind = state.moversKind, w = winKey(), delta = kind === 'subs' ? subDelta : viewDelta;
  $('#movers-period').value = String(w);
  $('#movers-all').href = `#rankings?l=gains&k=${kind}&w=${w}`;
  const top = state.creators.filter((c) => !isGone(c)).map((c) => ({ c, d: delta(c) })).filter((x) => x.d != null && x.d > 0)
    .sort((a, b) => b.d - a.d || a.c._rank - b.c._rank).slice(0, MOVERS_MAX);
  const html = top.length ? top.map(({ c, d }, i) => `<a class="mover" href="${esc(creatorHref(c))}" data-creator="${esc(creatorKey(c))}" title="${esc(c.name)}: ${fmtG(d)} ${kind === 'subs' ? 'subscribers' : 'views'} in ${winLabel()}"><span class="mover-rank">#${i + 1}</span>${avatarHtml(c)}<span class="mover-name">${esc(c.name)}</span><span class="pill green">${fmtG(d)}</span></a>`).join('')
    : `<div class="mover-empty">No ${winLabel()} growth data yet. It builds up from the nightly updates.</div>`;
  if (list._html === html) return;   // the same creators and numbers as before
  setHtml(list, html);
  fitMovers();
}
// Hide the movers that would be cut off (a mouse can't swipe); touch screens keep them all and scroll.
const noMouse = matchMedia('(hover: none)');
function fitMovers() {
  const list = $('#movers-list'), items = $$('.mover', list);
  items.forEach((a) => { a.hidden = false; a.classList.remove('squeeze'); });
  if (!items.length || noMouse.matches) return;
  // measure all of them first and change things after, so the browser lays the strip out once instead of once per creator
  const right = list.getBoundingClientRect().right + 1;
  const fits = items.map((a) => a.getBoundingClientRect().right <= right);
  // from the first one that's cut off, all after it go too (keeps the order 1, 2, 3 … without gaps); the top 3 always stay
  const cut = fits.indexOf(false, 3);
  if (cut > 0) items.slice(cut).forEach((a) => { a.hidden = true; });
  // even the top 3 don't fit whole: let their names shorten instead of hiding any
  if (fits.slice(0, 3).includes(false)) items.slice(0, 3).forEach((a) => a.classList.add('squeeze'));
}
// names get wider once the web font is in (it can come in several parts: Latin letters first, others when they're needed)
document.fonts?.addEventListener?.('loadingdone', () => fitMovers());


// When the numbers on screen are from, for "Updated … ago". Normally that's updatedAt, but when most creators' numbers are
// clearly older than that (more than an hour), it's the time of the middle one.
const middleFetch = perList(() => medianOf(state.creators.map((c) => c.fetchedAt).filter(Boolean)));
const numbersFrom = () => { const at = middleFetch(); return at && Date.parse(state.updatedAt) - at > 36e5 ? at : state.updatedAt; };
function renderUpdated() {
  const el = $('#upd-text');
  // (until the list is there, or when it can't be loaded: the date of the numbers in the page itself)
  const text = state.updatedAt ? timeAgo(numbersFrom()) : el.textContent;
  if (el.textContent !== text) el.textContent = text; // runs every minute: only touch the page when it changes
  $('#changelog-btn').title = (state.updatedAt ? 'Last updated ' + new Date(numbersFrom()).toLocaleString('en-US') + '. ' : '') + "Click for what's new";
}

/* ═══════════════ HIGHLIGHTS ═══════════════ */
let highlightsP = null, highlightsData = null, highlightsLoaded = false;
let highlightsError = null;   // why the download failed. Calling loadHighlights() again gives it another try
function loadHighlights() {
  if (highlightsP) return highlightsP;
  highlightsLoaded = false; highlightsError = null;
  const p = highlightsP = getJson(CONFIG.highlightsUrl).then((d) => { highlightsData = d; }, (e) => {
    if (e.status !== 404) highlightsError = e;   // (404: there just isn't one yet)
    if (highlightsP === p) highlightsP = null;
  }).then(() => {
    highlightsLoaded = true;
    if (state.view === 'uploads') renderUploads();
    else if (state.view === 'rankings' && state.source) renderRankings();   // its "vs the 24h before" numbers come from here
    return highlightsData;
  });
  return p;
}
// YouTube shows subscriber counts to 3 significant figures, so a gain of one "step" can be rounding alone
const subStep = (n) => 10 ** Math.max(0, Math.floor(Math.log10(Math.max(1, n))) - 2);

// the arrow keys go through the ranking lists, like the tabs on the Milestones page
$('#rk-tabs').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
  e.preventDefault();
  const i = RK_LISTS.indexOf(rk.list), n = (i + (e.key === 'ArrowRight' ? 1 : -1) + RK_LISTS.length) % RK_LISTS.length;
  rk.list = RK_LISTS[n]; renderRankings(); $(`#rk-tabs [data-l="${rk.list}"]`).focus();
});
