// Windows about creators: top uploads, the creator profile, compare, and #c= / #compare= links.
// Plain scripts that share one global scope, loaded in the order listed in index.html.
'use strict';

// marks the chosen button in a group of buttons, also for screen readers
const segOn = (sel, key, val) => $$(sel + ' button').forEach((b) => { const on = b.dataset[key] === String(val); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });

/* ═══════════════ TOP UPLOADS WINDOW ═══════════════ */
const ups = { win: 1, kind: 'shorts', game: '' };      // game: '' = all of them (only a tracker with more than one game has the buttons for it)
const uploadsHash = () => `uploads?w=${ups.win}&k=${ups.kind}${ups.game ? '&g=' + ups.game : ''}`;
const fmtDur = (s) => (s == null ? '' : s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);
const thumbHtml = (id) => `<img src="https://i.ytimg.com/vi/${esc(id)}/mqdefault.jpg" alt="" width="320" height="180" loading="lazy" decoding="async" referrerpolicy="no-referrer">`;
// opts from the link (#uploads?w=7&k=long); anything missing keeps its current value
function openUploads(opts = {}) {
  if (opts.w === '1' || opts.w === '7') ups.win = Number(opts.w);
  if (opts.k === 'shorts' || opts.k === 'long') ups.kind = opts.k;
  if (opts.g || opts.w || opts.k) ups.game = $$('#up-game button').some((b) => b.dataset.g === opts.g) ? opts.g : '';      // (a link without one means all)
  showView('uploads');
  renderUploads();
}
function renderUploads() {
  segOn('#up-win', 'w', ups.win);
  segOn('#up-kind', 'k', ups.kind);
  segOn('#up-game', 'g', ups.game);
  $('#up-list').classList.toggle('shorts', ups.kind === 'shorts');
  if (state.view === 'uploads' && !$('#dlg-creator').open) setHash(uploadsHash());
  const h = highlightsData;
  if (state.source === 'none') { $('#up-list').innerHTML = '<div class="rev-empty">Not available: the creator list didn\'t load.</div>'; $('#up-note').textContent = ''; return; }
  const at = h?.updatedAt ? Date.parse(h.updatedAt) : Date.now(), games = $('#up-game'), split = !!games && !!h?.topUploads?.some((v) => v.g), game = split ? ups.game : '';
  if (games) games.hidden = !split;           // (not in a file from before they were sorted by game)
  const byCh = new Map(state.creators.filter((c) => c.channelId).map((c) => [c.channelId, c]));
  if (!h?.topUploads) {        // (none, or an empty file: they get deleted when they couldn't be renewed for a month)
    $('#up-list').innerHTML = `<div class="rev-empty">${highlightsError ? `Couldn't load the top uploads. ${esc(loadErrorText(highlightsError))} <button type="button" class="link-btn" data-retry="uploads">Try again</button>` : highlightsLoaded ? 'Top uploads show up after the nightly update.' : 'Loading…'}</div>`;
    $('#up-note').textContent = '';
    return;
  }
  const seen = new Set(), list = (h.topUploads || []).filter((v) => byCh.has(v.c) && (!game || v.g === game) && v.at >= at - ups.win * 864e5 && (v.dur <= 180) === (ups.kind === 'shorts')).sort((a, b) => b.views - a.views)
    .filter((v) => !h.onePer || (!seen.has(v.c) && seen.add(v.c))).slice(0, 10);     // (one per creator, once the file is made for that)
  $('#up-list').innerHTML = list.length ? list.map((v, i) => {
    const c = byCh.get(v.c);
    const url = `https://www.youtube.com/${ups.kind === 'shorts' ? 'shorts/' : 'watch?v='}${encodeURIComponent(v.v)}`;
    return `<div class="up-row"><span class="up-n">${i + 1}</span>
      <a class="up-thumb" href="${esc(url)}" target="_blank" rel="noopener" tabindex="-1" aria-hidden="true">${ups.kind === 'shorts' ? `<picture><source media="(min-width: 1000px)" srcset="https://i.ytimg.com/vi/${esc(v.v)}/hq720.jpg">${thumbHtml(v.v)}</picture>` : thumbHtml(v.v)}<i>${fmtDur(v.dur)}</i></a>
      <div class="up-info"><a class="up-title" href="${esc(url)}" target="_blank" rel="noopener">${esc(v.t)}</a>
        <a class="up-ch" href="${esc(creatorHref(c))}" data-creator="${esc(creatorKey(c))}">${avatarHtml(c)}${esc(c.name)} · ${timeAgo(v.at)}</a></div>
      <div class="up-views">${fmtN(v.views)}<small>views</small></div></div>`;
  }).join('') : `<div class="rev-empty">No ${game ? $('.on', games).textContent + ' ' : ''}${ups.kind === 'shorts' ? 'Shorts' : 'longform videos'} posted in the ${ups.win === 1 ? 'past 24 hours' : 'past 7 days'}.</div>`;
  $('#up-note').textContent = h?.updatedAt ? `Views as of ${new Date(h.updatedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}. Shorts = videos 3 minutes or shorter.${h.onePer ? ' One video per creator. Live streams are left out.' : ''}${game ? ' The game goes by the title and its hashtags.' : ''}` : '';
}
// no large picture (YouTube then sends a grey 120 px one): the small one after all
$('#up-list').addEventListener('load', (e) => { const s = e.target.previousElementSibling; if (s?.matches('source') && e.target.naturalWidth <= 120) s.remove(); }, true);
$('#up-list').addEventListener('click', async (e) => {
  if (!e.target.closest('[data-retry]')) return;
  $('#up-list').innerHTML = '<div class="rev-empty">Loading…</div>';
  await loadHighlights();
  if (state.view === 'uploads') renderUploads();
});

/* ═══════════════ THE CREATORS' OWN FILES ═══════════════ */
// v/<channel id>.json, written nightly: banner, handle, when the channel was made, its recent videos and its history.
// profiles: channel id → the file, null when there is none (made by the next nightly update), or a promise while it
// downloads. A failed download isn't kept, so the next look tries again. app.js empties this when a new night's numbers come.
const profiles = new Map();
const profileId = (c) => (/^UC[\w-]{22}$/.test(c.channelId || '') ? c.channelId : null);
const profileNow = (c) => { const id = profileId(c), p = id ? profiles.get(id) : null; return p instanceof Promise ? undefined : p; };   // undefined = not here yet
function loadProfile(c) {      // → the file, null, or { error }
  const id = profileId(c);
  if (!id || profiles.has(id)) return Promise.resolve(id ? profiles.get(id) : null);
  const p = getJson(`v/${id}.json`).catch((e) => (e.status === 404 ? null : { error: e }))
    .then((x) => { if (profiles.get(id) === p) { if (x?.error) profiles.delete(id); else profiles.set(id, x); } return x; });
  profiles.set(id, p);
  return p;
}
// The file is often here before the window opens: it starts downloading when the mouse rests on a creator's name, or
// when a phone unfolds their row (the button for this window is in there). Not for people who asked to save data.
let warmTimer;
function warmUp(c) { if (c && !navigator.connection?.saveData) loadProfile(c); }
document.addEventListener('pointerover', (e) => {
  clearTimeout(warmTimer);
  const a = e.pointerType === 'mouse' && e.target.closest?.('[data-creator]');
  if (a) warmTimer = setTimeout(() => warmUp(findCreator(a.dataset.creator)), 120);
}, { passive: true });
$('#tbody').addEventListener('click', (e) => { const tr = !e.target.closest('[data-act="fav"], a[target]') && e.target.closest('tr[data-id]'); if (tr) warmUp(findCreator(tr.dataset.id)); });

/* ═══════════════ CREATOR PAGE ═══════════════ */
// prof and hist: the creator's own file and the history in it (undefined while loading, null = none, { error } / { failed })
const cr = { c: null, metric: 'v', range: '28', vtab: 'latest', prof: undefined, hist: undefined, banner: '' };
const CR_METRICS = { v: 'views per day', s: 'subscribers per day', tv: 'total views', ts: 'total subscribers' };
// Nothing for a channel that's gone (the note says it). "Inactive" while they do upload means another game by now: that
// contradicts the uploads right below it, so only the owner sees it, and how a status was set as well.
function statusText(c) {
  if (isGone(c)) return '';
  const quiet = c.uploading === 'no' && c.uploads28d && !c.movedOn;
  const auto = c.uploadingMode === 'auto' || (!c.uploadingMode && c.uploading !== 'no');
  // one piece that never breaks, so "· automatic" can't end up alone on a line
  return `<span${quiet ? ' class="admin-only"' : ''} style="white-space:nowrap">${statusHtml(c)}${c.uploadingMode ? `<span class="dim admin-only" style="font-size:11.5px">&nbsp;· ${auto ? 'automatic' : 'set by hand'}</span>` : ''}</span>`;
}
// Writes a part of the page only when it's different from what this wrote there last time, so new numbers coming in
// don't redraw (or move the focus out of) parts that stay the same. crDrawn is emptied whenever a creator is opened.
const crDrawn = new Map();
function crPut(sel, html) {
  if (crDrawn.get(sel) === html) return false;
  crDrawn.set(sel, html); $(sel).innerHTML = html;
  return true;
}
// invisible text that keeps the place of a line that's still loading
const crHold = (text) => `<span style="visibility:hidden" aria-hidden="true">${text}</span>`;
// The large picture, or the first letter until it's downloaded (showPictures() in overview.js swaps it)
const bigAvatarHtml = (c) => (c.avatar
  ? `<img class="av" src="${esc(avatarUrl(c.avatar))}" alt="" width="60" height="60" decoding="async" referrerpolicy="no-referrer" data-initial="${esc(initial(c.name))}">`
  : `<span class="av-ph"${c.channelId ? ` data-pic="${esc(c.channelId)}"` : ''}>${esc(initial(c.name))}</span>`);

// Opens the window. → false when there's no such creator (it shows nothing then; what to say is up to the caller).
// push = false when the address says it already: a shared link, or the Back and Forward buttons.
function openCreator(key, push = true) {
  const c = findCreator(key);
  if (!c) return false;
  const d = $('#dlg-creator'), wasOpen = d.open;
  if (push) addCreatorStep(c);
  if (push || !wasOpen) trackVisit('creator', c.channelId);      // (Back and Forward between two that were opened: not once more)
  cr.c = c; cr.prof = profileNow(c); cr.hist = c.channelId ? historyNow([c]) : null;
  crDrawn.clear();
  drawCreator(c);
  if (!d.open) { crOpenedAt = performance.now(); d.showModal(); }
  drawCreatorFile(c);
  d.scrollTop = 0;             // it would start where the creator before was scrolled to
  if (wasOpen) $('#cr-id').focus({ preventScroll: true });    // the link that was pressed is gone: carry on at the new name
  fillProfile(c);
  return true;
}
// The second click of a double-click lands beside the window that just opened, which would close it again
let crOpenedAt = 0;
$('#dlg-creator').addEventListener('click', (e) => { if (e.target === e.currentTarget && performance.now() - crOpenedAt < 400) e.stopImmediatePropagation(); }, true);

// The four cards. Again when the history is here: that's what knows that videos were removed
function drawStats(c) {
  // views per new video: the middle one of their last uploads (2+ days old, last 6 months), from 3 uploads on
  const lately = c.lastUploadAt && (c.fetchedAt || Date.now()) - c.lastUploadAt < 180 * 864e5;
  const typical = c.videoCount === 0 ? 'no public videos' : c.medianOf == null ? 'after the nightly update' : c.medianViews != null ? `typical of last <b>${c.medianOf}</b>` : lately ? 'too few new videos' : 'no uploads in 6 months';
  // each card: a big number and one or two short notes (7d / 28d / 90d / 1y gains are in the Growth table below)
  const day = (g) => (g == null ? (isWeekly(c) ? 'checked once a week' : 'no 24h change yet') : `<b${g === 0 ? ' class="flat"' : ''}>${fmtG(g)}</b> in 24h`);
  crPut('#cr-stats', [
    ['Subscribers', fmtSubs(c.subscribers), [day(c.subGrowth1d)]],
    ['Total views', fmtN(c.totalViews), [mostRemoved(cr.hist, c, 1) ? `${wide('most ')}videos ${wide('were ')}removed` : day(c.viewGrowth1d)]],
    ['Per new video', fmtN(c.medianViews), [typical]],
    ['Videos', c.videoCount == null ? '—' : c.videoCount.toLocaleString('en-US'), [`<b>${c.uploads7d ?? '—'}</b> this week`, ...(c.lastUploadAt ? [`last upload ${timeAgo(c.lastUploadAt)}`] : [])]],
  ].map(([l, v, sub]) => `<div class="cr-stat"><div class="l">${l}</div><div class="v">${v}</div><div class="s">${sub.map((x) => `<span>${x}</span>`).join('')}</div></div>`).join(''));
}
// Everything in the window that comes from the creator list
function drawCreator(c) {
  setTitle(`${c.name} – YouTube subscribers & growth`);
  const tags = `<span class="tag ${c.type === 'shorts' ? 'shorts' : 'regular'}">${c.type === 'shorts' ? 'Shorts' : 'Longform'}</span>` + `<span class="tag lang">${esc(c.language || 'English')}</span>`;
  if (crPut('#cr-id', `${bigAvatarHtml(c)}
    <div><h2 id="cr-name">${esc(c.name)}</h2><div class="cr-meta"><span class="rank${c._rank && c._rank <= 3 ? ' r' + c._rank : ''}">#${c._rank ?? '—'}</span>${rankDeltaHtml(c)}${tags}${statusText(c)}</div><div class="cr-sub" id="cr-sub"></div></div>`)) crDrawn.delete('#cr-sub');
  const goneNote = isGone(c) ? `<p class="gone-note">YouTube hasn't found this channel since ${goneDate(c)}. It was deleted, terminated or hidden, so these are its last known stats.</p>`
    : c.videoCount === 0 ? `<p class="gone-note quiet">This channel has no public videos right now, so YouTube counts 0 views.${c.viewGrowth7d > 0 || c.viewGrowth28d > 0 ? ' The growth below is from before that.' : ''}</p>` : '';
  crPut('#cr-actions', goneNote + `${ytLink(c) !== '#' && !isGone(c) ? `<a class="btn primary" href="${esc(ytLink(c))}" target="_blank" rel="noopener">Open on YouTube ↗</a>` : ''}
    ${crFavBtn(c)}
    <button class="btn" type="button" data-cr="compare">Compare<span class="m-hide"> with…</span></button>
    <button class="btn" type="button" data-cr="share">${canPicture(c) ? 'Share' : 'Copy link'}</button>
    <button class="btn admin-only" type="button" data-cr="edit">Edit</button>`);
  drawStats(c);
  crPut('#cr-next', nextMilestoneHtml(c));
  crPut('#cr-weeks', weeksHtml(c));
  crPut('#cr-similar', similarHtml(c));
}
// Their next milestone and when that could be, as on the Milestones tab (msInfo in milestones-page.js)
function nextMilestoneHtml(c) {
  const m = !isGone(c) && c.subscribers >= 1000 && msInfo(c); if (!m) return '';
  const when = m.days == null ? '' : m.days > 730 ? '2+ years' : `~${fmtDate(Date.now() + m.days * 864e5, m.days <= 60)}`;
  return `<div class="cr-next"><span>Next milestone <b>${fmtN(m.next)}</b></span><span class="ms-bar-track" aria-hidden="true"><i style="width:${Math.min(100, Math.max(2, m.pct * 100)).toFixed(1)}%"></i></span><span>${fmtN(m.left)} to go${when ? ` · <span class="nb">${when} (estimate)</span>` : ''}</span></div>`;
}
// Where to go on from here: creators like this one, and who is right above and below in the ranking
const byRank = perList(() => state.creators.filter((c) => c._rank).sort((a, b) => a._rank - b._rank));
// Six of the same type and language, three a bit bigger and three a bit smaller (at both ends of the list: the closest
// six). With fewer than six of those: out of everybody. The pages in c/ do it much the same way (scripts/creator-page.mjs).
function similarTo(c) {
  const all = byRank().filter((x) => x !== c && x.uploading !== 'no' && !isGone(x) && x.videoCount !== 0);
  const same = all.filter((x) => x.type === c.type && langKey(x) === langKey(c)), alike = same.length >= 6, from = alike ? same : all;
  const k = from.findIndex((x) => x._rank > c._rank), start = Math.max(0, Math.min((k < 0 ? from.length : k) - 3, from.length - 6));
  return { alike, list: from.slice(start, start + 6) };
}
function similarHtml(c) {
  if (!c._rank) return '';                 // (not in the ranking, or the list isn't here yet)
  const { alike, list } = similarTo(c), close = list.every((x) => x.subscribers < c.subscribers * 3 && x.subscribers > c.subscribers / 3);
  const title = `${close ? alike ? 'Similar' : 'Similar-sized' : 'More'}${alike ? `${langKey(c) === 'english' ? '' : ' ' + esc(c.language)} ${c.type === 'shorts' ? 'Shorts' : 'longform'}` : ''} channels`;
  const link = (x, html) => `<a href="${esc(creatorHref(x))}" data-creator="${esc(creatorKey(x))}">${html}</a>`;
  const beside = (x, arrow) => (x ? link(x, `<i aria-hidden="true">${arrow}</i>${avatarHtml(x)}<span><small>#${x._rank}</small><b>${esc(x.name)}</b></span>`) : '<span></span>');
  return (list.length ? `<h3 class="cr-sec">${title}</h3><div class="cr-near">${list.map((x) => link(x, `${avatarHtml(x)}<b>${esc(x.name)}</b><small>${fmtSubs(x.subscribers)}<span class="sr-only"> subscribers</span></small>`)).join('')}</div>` : '')
    + `<nav class="cr-beside" aria-label="Next to them in the ranking">${beside(byRank()[c._rank - 2], '↑')}${beside(byRank()[c._rank], '↓')}</nav>`;
}
// @handle from the channel link (the profile file has YouTube's own one)
const handleOf = (c) => { const m = /youtube\.com\/(@[^/?#\s]+)/i.exec(c.url || ''); try { return m ? decodeURIComponent(m[1]) : ''; } catch (e) { return m[1]; } };
// A moment, in the reader's own time (for a day in the history: fmtDay in charts.js). The year only when it isn't this
// year, and always for month-only dates.
const fmtDate = (() => {
  const make = (o) => new Intl.DateTimeFormat('en-US', { month: 'short', ...o });
  const day = make({ day: 'numeric' }), dayAndYear = make({ day: 'numeric', year: 'numeric' }), month = make({ year: 'numeric' });
  return (t, withDay = true) => (!withDay ? month : new Date(t).getFullYear() !== new Date().getFullYear() ? dayAndYear : day).format(new Date(t));
})();
function firstSeen(h, id) {
  const ds = Object.keys(h.daily).filter((d) => h.daily[d][id]).sort();
  return ds[0] ? dayMs(ds[0]) : null;
}
// The snapshot the nightly job counts a 7 or 28 day gain from: that many days back, or up to 3 more after missed nights
function snapBefore(h, c, w) {
  const day = dayMs(pacificDay(c.fetchedAt || Date.now()));
  for (let n = w; n <= w + 3; n++) { const v = h.daily[isoDay(day - n * 864e5)]?.[c.channelId]; if (v) return v; }
  return null;
}
// No view gain for this period, and less than half of the views there were before it: most of the videos are gone
const mostRemoved = (h, c, w) => c[`viewGrowth${w}d`] == null && c.totalViews != null && !!h && !h.failed && c.totalViews < snapBefore(h, c, w)?.[1] / 2;
// Growth over 7 and 28 days: gain, % and per day, from the nightly job (with its corrections).
// h = undefined while the history is still loading.
function growthTableHtml(c, h) {
  // (no gain, and less than half of the views there were before: most of the videos are gone, which says more than "not yet")
  const lost = '<td title="Most of its videos were unlisted or deleted"><span class="gv na">—</span><span class="gs">videos removed</span></td>';
  const none = '<td title="Not enough history yet"><span class="gv na">—</span><span class="gs">not yet</span></td>';
  const cell = (gain, base, days) => {
    if (gain == null) return none;
    const pct = base > 0 ? (gain / base) * 100 : null;
    const pctTxt = pct == null || Math.abs(pct) < 0.05 ? '' : fmtPct(pct);
    const perDay = gain / days;
    if (gain === 0) return '<td><span class="gv">0</span><span class="gs">no change</span></td>';
    return `<td title="${pctTxt ? pctTxt + ', ' : ''}about ${fmtG(Math.round(perDay))} a day"><span class="gv ${gain > 0 ? 'pos' : gain < 0 ? 'neg' : ''}">${fmtG(gain)}</span><span class="gs">${pctTxt ? `<span>${pctTxt}</span>` : ''}<span>${fmtG(Math.round(perDay))}/day</span></span></td>`;
  };
  const row = (label, now, k, idx) => [label, ...[7, 28].map((w) => {
    // (the % is of the count at the start, as above the graph: a corrected view gain can't be taken off today's count for that)
    const g = c[`${k}${w}d`]; if (idx === 1 && mostRemoved(h, c, w)) return lost;
    return cell(g, now != null && g != null ? (h && snapBefore(h, c, w)?.[idx]) ?? now - g : null, w);
  })];
  const rows = [row('<span class="m-hide">Subscribers</span><span class="m-show">Subs</span>', c.subscribers, 'subGrowth', 0), row('Views', c.totalViews, 'viewGrowth', 1)];
  // only the periods there's a number for; none yet: no table
  const cols = [1, 2].filter((i) => rows.some((r) => r[i] !== none));
  return cols.length ? `<table><thead><tr><th scope="col"><span class="sr-only">Gained in</span></th>${cols.map((i) => `<th scope="col">${['7 days', '28 days'][i - 1]}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr><td role="rowheader">${r[0]}</td>${cols.map((i) => r[i]).join('')}</tr>`).join('')}</tbody></table>` : '';
}
// [day, rank] for one creator, for each day they were measured.
// The nightly job counts these for the creators' own files; only the full history files need counting here.
function rankHistory(h, c) {
  if (h.ranks) return h.ranks[c.channelId] || [];
  const { days, ranks } = ranksByDay(h), out = [];
  days.forEach((d, k) => {
    const r = h.daily[d][c.channelId]?.[0] != null && ranks[k].get(c.channelId);      // only days this creator was really measured
    if (r) out.push([dayMs(d), r]);
  });
  return out;
}
// Everyone's rank on each day of the full daily history, among the creators tracked now and in the order of the list
// (subscribers, then views). Creators added later (or missing a night) use their nearest known numbers, so old ranks
// are measured against the same list as today's. The same rules as creatorHistories in scripts/site-data.mjs.
// Worked out once per history load.
const dayRanks = new WeakMap();
function ranksByDay(h) {
  if (dayRanks.has(h)) return dayRanks.get(h);
  const days = Object.keys(h.daily).sort();
  const near = (id, i, live) => {
    const v = days.map((d) => h.daily[d][id]?.[i] ?? null), after = new Array(days.length);
    for (let k = days.length - 1, nxt = null; k >= 0; k--) { if (v[k] != null) nxt = v[k]; after[k] = nxt; }
    let prev = null; return v.map((x, k) => { if (x != null) prev = x; return x ?? after[k] ?? prev ?? live ?? 0; });
  };
  const all = state.creators.filter((x) => x.channelId && x.subscribers != null).map((x) => ({ id: x.channelId, no: x.id, subs: near(x.channelId, 0, x.subscribers), views: near(x.channelId, 1, x.totalViews) }));
  const ranks = days.map((_, k) => new Map(all.sort((a, b) => b.subs[k] - a.subs[k] || b.views[k] - a.views[k] || a.no - b.no).map((x, i) => [x.id, i + 1])));
  const out = { days, ranks };
  dayRanks.set(h, out);
  return out;
}
function rankLineHtml(c, h) {
  const rk = rankHistory(h, c);
  if (rk.length < 2) return '';
  const first = rk[0], best = rk.reduce((a, b) => (b[1] < a[1] ? b : a)), now = c._rank ?? rk[rk.length - 1][1];
  const moved = first[1] - now;
  return !moved && best[1] >= now
    ? `Rank <b>#${now}</b>, unchanged since ${fmtDay(first[0])}`
    : `Rank <b>#${now}</b> now · <b>#${first[1]}</b> on ${fmtDay(first[0])}${moved ? ` <span class="rk-d ${moved > 0 ? 'up' : 'down'}" style="display:inline">${moved > 0 ? '▲' : '▼'}${Math.abs(moved)}</span>` : ''}${best[1] < now && best[1] < first[1] ? ` · best <b>#${best[1]}</b> on ${fmtDay(best[0])}` : ''}`;
}
// Downloads the creator's file and fills in the rest of the window. Also what "Try again" does after a failed download.
async function fillProfile(c) {
  const key = creatorKey(c), again = cr.prof?.error || cr.hist?.failed;
  if (cr.prof?.error) cr.prof = undefined;
  if (cr.hist?.failed) cr.hist = undefined;
  if (again) drawCreatorFile(c);
  if (cr.prof !== undefined && cr.hist !== undefined) return;
  const [prof, hist] = await Promise.all([loadProfile(c), c.channelId ? historyFor([c]) : null]);
  if (creatorKey(cr.c) !== key || !$('#dlg-creator').open) return;   // closed, or another creator was opened meanwhile
  cr.prof = prof; cr.hist = hist;
  drawCreatorFile(cr.c);                                             // cr.c can be a newer copy of the same creator by now
}
// Everything in the window that comes from that file. While it's loading each part already takes up its space.
function drawCreatorFile(c) {
  const { prof, hist } = cr, loading = hist === undefined, h = hist?.failed ? null : hist;
  drawBanner(prof);
  // header line: @handle · joined YouTube · tracked since
  const since = dayMs(c.addedAt) || (h ? firstSeen(h, c.channelId) : null), handle = prof?.handle || handleOf(c);
  crPut('#cr-sub', [
    handle ? `<span>${esc(handle.startsWith('@') ? handle : '@' + handle)}</span>` : '',
    prof === undefined ? crHold('Joined YouTube Jan 2020') : prof?.createdAt ? `<span>Joined YouTube <b>${fmtDate(prof.createdAt, false)}</b></span>` : '',
    since ? `<span>Tracked since <b>${fmtDay(since)}</b></span>` : loading ? crHold('Tracked since Nov 26') : '',
  ].join(''));
  $('#cr-growth-note').textContent = hist?.failed ? "Couldn't load the history, so longer periods are missing. Try again under the graph." : '';
  drawStats(c);
  const table = growthTableHtml(c, h);
  crPut('#cr-growth', table); if ($('#cr-growth-h')) $('#cr-growth-h').hidden = !table;
  crPut('#cr-rankline', loading ? crHold(`Rank #${c._rank ?? 1} now · #${c._rank ?? 1} on Nov 26 ▲1`) : h ? rankLineHtml(c, h) : '');
  renderCreatorChart();
  renderCreatorVideos();
}
// Most creators have a banner, so its place is kept until their file says that there is none
function drawBanner(prof) {
  const el = $('#cr-banner'), src = prof?.banner ? `${prof.banner}=${matchMedia('(max-width: 560px)').matches ? 'w640' : 'w1060'}-fcrop64=1,00005a57ffffa5a8-k-c0xffffffff-no-nd-rj` : '';
  el.hidden = !src && prof !== undefined;
  if (cr.banner === src) return;
  cr.banner = src; el.style.backgroundImage = '';
  if (!src) return;
  const img = new Image(); img.referrerPolicy = 'no-referrer';
  img.onload = () => { if (cr.banner === src) el.style.backgroundImage = `url("${src}")`; };
  img.onerror = () => { if (cr.banner === src) { el.hidden = true; cr.banner = null; } };
  img.src = src;
}
// YouTube doesn't say which videos are Shorts. Up to a minute nearly always is one; up to 3 minutes only counts on a
// channel that makes Shorts.
const isShort = (dur, c) => dur > 0 && dur <= (c.type === 'shorts' ? 180 : 60);
function renderCreatorVideos() {
  const prof = cr.prof, c = cr.c, box = $('#cr-videos');
  segOn('#cr-vtab', 'v', cr.vtab);
  const draw = (html) => { if (box._html !== html) { box._html = html; box.innerHTML = html; } };
  if (prof === undefined) {     // empty rows of the same size; the list already knows how many recent uploads there are
    const n = Math.min(6, c.videoCount ?? 1);
    draw('<span class="sr-only">Loading videos…</span>' + (n ? `<div class="up-row" aria-hidden="true"><span class="up-thumb"></span><div class="up-info">${crHold('<span class="up-title">Loading</span><span class="vid-meta">yesterday</span>')}</div><div class="up-views">${crHold('100K<small>views</small>')}</div></div>`.repeat(n) + `<div class="foot-note">${crHold('Their newest uploads')}</div>` : `<div class="empty-note">${crHold('No uploads')}</div>`));
    return;
  }
  if (prof?.error) {
    draw(`<div class="empty-note">Couldn't load their videos. ${esc(loadErrorText(prof.error))} <button type="button" class="link-btn" data-retry="videos">Try again</button></div>`);
    box._html = null;           // "Try again" writes in this box too
    return;
  }
  const vids = (prof?.videos || []).map(([id, t, at, views, dur]) => ({ id, t, at, views, dur }));
  if (!vids.length) {
    draw(`<div class="empty-note">${c.videoCount === 0 ? 'No public videos right now.' : !prof ? 'Recent videos show up here after the next nightly update.' : c.lastUploadAt ? `No recent videos. Their last upload was ${timeAgo(c.lastUploadAt)}.` : 'No uploads in the last 6 months.'}</div>`);
    return;
  }
  const list = cr.vtab === 'top' ? [...vids].sort((a, b) => b.views - a.views).slice(0, 6) : vids.slice(0, 6);
  const gone = isGone(c);        // (their videos went with the channel: no picture, no link)
  draw(list.map((v) => `<div class="up-row${gone ? ' no-pic' : ''}">
      ${gone ? '' : `<a class="up-thumb" href="https://www.youtube.com/watch?v=${esc(v.id)}" target="_blank" rel="noopener" tabindex="-1" aria-hidden="true">${thumbHtml(v.id)}${v.dur ? `<i>${fmtDur(v.dur)}</i>` : ''}</a>`}
      <div class="up-info">${gone ? `<span class="up-title">${esc(v.t)}</span>` : `<a class="up-title" href="https://www.youtube.com/watch?v=${esc(v.id)}" target="_blank" rel="noopener">${esc(v.t)}</a>`}
        <div class="vid-meta">${timeAgo(v.at)}${isShort(v.dur, c) ? ' · Short' : ''}<span class="m-show"> · <b>${fmtN(v.views)}</b> views</span></div></div>
      <div class="up-views">${fmtN(v.views)}<small>views</small></div></div>`).join('')
    + `<div class="foot-note">${vids.length === 1 ? 'Their newest upload' : cr.vtab === 'top' ? `Most viewed of their last ${vids.length} uploads` : `Their ${list.length} newest uploads`}${prof.videosAt ? ` · views as of ${fmtDate(prof.videosAt)}` : ''}</div>`);
}
function renderCreatorChart() {
  const c = cr.c, h = cr.hist, box = $('#cr-chart'); if (!c) return;
  const total = cr.metric[0] === 't', i = cr.metric.endsWith('s') ? 1 : 2, unit = i === 1 ? 'subscribers' : 'views';
  // the lines above and below the graph (the key keeps its place when there's nothing to explain)
  const around = (sum, key, peak) => { $('#cr-sum').innerHTML = sum; $('#cr-key').innerHTML = key || crHold('averaged'); $('#cr-peak').innerHTML = peak; };
  segOn('#cr-metric', 'm', cr.metric);
  const removed = i === 2 && mostRemoved(h, c, Number(cr.range)), summary = () => (removed ? `Most videos were removed, so there is no number for the last ${cr.range} days` : periodSummaryHtml(h, c, i, cr.range));
  // fewer than three nights: no graph can be drawn, whichever button is pressed
  $('#dlg-creator .chart-box').classList.toggle('young', !!h && !h.failed && seriesFor(h, c, 'all').length < 3);
  segOn('#cr-range', 'r', cr.range);
  if (!c.channelId) { chartMessage(box, '<div class="chart-msg">The graph appears after this creator\'s first nightly update.</div>'); around('', '', ''); return; }
  if (!h) {
    chartMessage(box, CHART_LOADING);
    // (as long as the real text will be: only 7 days have a stretch before them to compare with)
    const N = Number(cr.range) || 0, had = (dayMs(pacificDay(state.statsAt || Date.now())) - dayMs(CONFIG.historyStart)) / 864e5, gain = c[`${i === 1 ? 'sub' : 'view'}Growth${N}d`] ?? 1e5;
    around(crHold(`${fmtG(gain)} ${unit} ${had < N ? 'since Nov 26' : `in the last ${N} days`} (+1.0%) · about ${fmtG(Math.round(gain / (N || 1)))} a day${N > 14 || had < N ? '' : had < 2 * N ? ` · the ${N} days before aren't tracked yet` : ` · ▲ 10% vs the ${N} days before`}`), '', total ? '' : crHold(`<i></i>Best day: Nov 26, +100K ${unit}`));
    return;
  }
  if (h.failed) { chartMessage(box, chartErrorHtml(h.failed)); around('', '', ''); return; }
  if (!chartChanged(box, [creatorKey(c), c.name, c.subscribers, c.totalViews, c.fetchedAt, cr.metric, cr.range])) return;
  const label = `${c.name}: ${CR_METRICS[cr.metric]}, ${RANGE_NAMES[cr.range]}`;
  if (total) {
    // the readout also says how much it changed since the point before
    const raw = seriesFor(h, c, cr.range).filter((p) => p[i] != null);
    const pts = raw.map((p, k) => {
      const q = raw[k - 1], gap = q ? Math.round((p[0] - q[0]) / 864e5) : 0;
      return [p[0], p[i], `${fmtDay(p[0])}${q ? ` · ${fmtG(p[i] - q[i])} ${gap > 1 ? `in ${gap} days` : 'that day'}` : ''}`];
    });
    drawChart(box, [{ name: c.name, color: 'var(--accent)', pts }], fmtN, false, { area: true, unit, label });
    // YouTube's total also drops when videos are unlisted or deleted. The line above leaves that out, the graph can't
    const g = periodGain(h, c, i, cr.range), fixed = g?.fixed || 0;
    around(summary(), chartKeyHtml(box._kinds), removed || Math.abs(fixed) < 0.05 * Math.max(Math.abs(g?.gain || 0), Math.abs(fixed)) || !fixed ? ''
      : `The total also ${fixed > 0 ? `lost <b>${fmtN(fixed)}</b> views when videos were unlisted or deleted` : `got <b>${fmtN(-fixed)}</b> views from videos made public again`}. The number above the graph leaves that out.`);
    return;
  }
  const pts = dailyGains(seriesFor(h, c, cr.range, true), i, i === 2 ? h.fixes[c.channelId] : null);
  // The best day in view gets the gold dot. Weekly stretches are averages, so they don't count, and one step up in a
  // subscriber count (3.65M → 3.66M) is YouTube's rounding rather than a good day.
  const top = pts.filter((p) => p[3] !== 'avg').reduce((a, b) => (a && a[1] >= b[1] ? a : b), null);
  const best = top && top[1] >= (i === 1 ? 2 * subStep(c.subscribers || 0) : 1) ? top : null;
  const g = periodGain(h, c, i, cr.range), avg = g ? g.gain / g.days : 0;
  // (no upload for over a year: read once a week, so 7 days are one number)
  const few = pts.length < 2 && cr.range === '7' && isWeekly(c) && '<div class="chart-msg">Checked once a week, so there\'s no graph of 7 days. Pick 28d for one.</div>';
  const message = noChangeHtml(h, [c], i, cr.range), sum = summary(), note = i === 1 && pts.length > 1 && roundedNote([c]);
  drawChart(box, [{ name: c.name, color: 'var(--accent)', pts }], fmtN, false, { zero: true, area: true, unit, peak: best, label, message: message || few });
  around(message ? crHold(sum) : sum, chartKeyHtml(box._kinds), message || pts.length < 2 ? '' : best
    ? `<i></i>Best day: <b>${fmtDay(best[0])}</b>, ${fmtG(best[1])} ${unit}${avg > 0 && best[1] > avg * 3 ? ` · ${Math.round(best[1] / avg)}× a typical day` : ''}`
    : note ? `${note}, so the graph moves in jumps.` : '');
}

// Uploads per week, last 12 weeks (oldest on the left), from the nightly job
function weeksHtml(c) {
  const w = c.uploadWeeks;
  if (!Array.isArray(w) || !w.length) return '';
  const end = c.fetchedAt || Date.now();
  const weeks = w.map((n, k) => ({ n, end: end - k * 7 * 864e5 })).reverse();
  const known = weeks.filter((x) => x.n != null);
  const max = Math.max(1, ...known.map((x) => x.n));
  const avg = known.length ? known.reduce((a, x) => a + x.n, 0) / known.length : 0;
  const d = (t) => shortDay.format(t);
  return `<div class="cr-weeks-head"><span><b>Uploads per week</b> · last 12 weeks</span><span>${avg ? `about <b>${avg >= 10 ? Math.round(avg) : avg.toFixed(1)}</b> a week` : 'no uploads'}</span></div>
    <div class="wk" role="img" aria-label="Uploads per week, oldest week first: ${weeks.map((x) => x.n ?? 'not counted').join(', ')}">${weeks.map((x) => `<span class="${x.n == null ? 'unknown' : ''}" title="${d(x.end - 7 * 864e5 + 864e5)} – ${d(x.end)}: ${x.n == null ? 'not counted' : x.n + ' upload' + (x.n === 1 ? '' : 's')}"><i style="height:${x.n == null ? 4 : Math.max(3, (x.n / max) * 100)}%"></i></span>`).join('')}</div>
    <div class="wk-axis"><span>${d(weeks[0].end - 6 * 864e5)}</span><span>this week</span></div>`;
}

/* ═══════════════ COMPARE ═══════════════ */
const CMP_COLORS = ['var(--accent)', 'var(--gold)', 'var(--rose)', 'var(--text)'];
const CMP_METRICS = { vd: 'views per day', sd: 'subscribers per day', v: 'total views', s: 'total subscribers' };
// missing: creators in a compare link who aren't in the list yet ({ key, at: their place in the link }). Someone who was
// added since last night only comes with the live list, so until the list is complete they stay in the address.
const cmp = { list: [], missing: [], metric: 'vd', range: '28' };
// opts from the link (#compare=A,B?m=sd&r=7); anything missing keeps its current value (older links can say 30, 90 or all)
function openCompare(keys = [], push = true, opts = {}) {
  if (Object.hasOwn(CMP_METRICS, opts.m)) cmp.metric = opts.m;
  if (opts.r) cmp.range = Object.hasOwn(RANGE_NAMES, opts.r) ? opts.r : '28';
  keys = [...new Set(keys)];
  cmp.list = [...new Set(keys.map(findCreator).filter(Boolean))].slice(0, 4);
  const lost = keys.map((key, at) => ({ key, at })).filter((x) => !findCreator(x.key));
  cmp.missing = state.settled ? [] : lost;
  if (state.settled) sayLost(lost.length);
  showView('compare');
  renderCompare(push);
  // a phone would pop its keyboard up over the page, so only focus with a mouse
  if (cmp.list.length < 4 && matchMedia('(hover: hover)').matches) setTimeout(() => $('#cmp-input').focus(), 50);
}
function sayLost(n) {
  if (n && state.creators.length) toast(`Couldn't find ${n === 1 ? 'one' : n} of the creators in this link. They may have been removed from the tracker.`, 'err');
}
// who is being compared, as in the address
function compareKeys() {
  const keys = cmp.list.map(creatorKey);
  for (const x of cmp.missing) keys.splice(x.at, 0, x.key);
  return keys;
}
// Whoever was missing and is in the list by now joins the others, at their place in the link. → true if somebody did
function addMissing() {
  const list = [...cmp.list], left = [];
  for (const x of cmp.missing) {
    const c = findCreator(x.key);
    if (!c) left.push(x); else if (!list.includes(c)) list.splice(x.at - left.length, 0, c);
  }
  const found = left.length < cmp.missing.length;
  if (found) { cmp.list = list.slice(0, 4); cmp.missing = left; }
  return found;
}
function renderCompare(push = true) {
  const chips = $('#cmp-chips'), hadFocus = chips.contains(document.activeElement);
  const write = (el, html) => { if (el._html !== html) { el._html = html; el.innerHTML = html; } };
  write(chips, cmp.list.map((c, i) => `<span class="cmp-chip"><i style="background:${CMP_COLORS[i]}"></i>${avatarHtml(c)}${esc(c.name)}<button type="button" data-rm="${i}" aria-label="Remove ${esc(c.name)}">✕</button></span>`).join(''));
  if ($('#cmp-share')) $('#cmp-share').hidden = cmp.list.length < 2;
  const input = $('#cmp-input');
  input.disabled = cmp.list.length >= 4;
  input.placeholder = cmp.list.length >= 4 ? 'Up to 4 creators' : cmp.list.length ? 'Add another creator…' : 'Search for a creator to compare…';
  // the ✕ that was pressed is gone, so the keyboard goes on in the search box (on a phone that would open the keyboard)
  if (hadFocus && !chips.contains(document.activeElement) && matchMedia('(hover: hover)').matches) input.focus();
  if (!$('#dlg-creator').open) setTitle(viewTitle());
  if (push) setHash(viewHash());
  const rows = [
    ['Rank', (c) => c._rank, (v) => (v == null ? '—' : '#' + v), 'low'],
    ['Subscribers', (c) => c.subscribers, fmtSubs],
    ['Total views', (c) => c.totalViews, fmtN],
    ['Videos', (c) => c.videoCount, (v) => (v == null ? '—' : v.toLocaleString('en-US'))],
    ['Subs gained, 24h', (c) => c.subGrowth1d, fmtG],
    ['Subs gained, 7d', (c) => c.subGrowth7d, fmtG],
    ['Sub growth, 7d', (c) => (c.subGrowth7d != null && c.subscribers > c.subGrowth7d ? c.subGrowth7d / (c.subscribers - c.subGrowth7d) : null), (v) => (v == null ? '—' : fmtPct(v * 100))],
    ['Subs gained, 28d', (c) => c.subGrowth28d, fmtG],
    ['Views gained, 24h', (c) => c.viewGrowth1d, fmtG],
    ['Views gained, 7d', (c) => c.viewGrowth7d, fmtG],
    ['Views gained, 28d', (c) => c.viewGrowth28d, fmtG],
    ['Views per new video', (c) => c.medianViews, fmtN],
    ['Uploads, 28d', (c) => c.uploads28d, (v) => (v == null ? '—' : v)],
    ['Uploads a week', (c) => { const k = (c.uploadWeeks || []).filter((x) => x != null); return k.length ? k.reduce((a, x) => a + x, 0) / k.length : null; }, (v) => (v == null ? '—' : v >= 10 ? Math.round(v) : v.toFixed(1))],
  ];
  write($('#cmp-table'), cmp.list.length ? `<table><thead><tr><th scope="col"><span class="sr-only">Stat</span></th>${cmp.list.map((c, i) => `<th scope="col" title="${esc(c.name)}"><i style="background:${CMP_COLORS[i]}"></i><a class="cmp-nm" href="${esc(creatorHref(c))}" data-creator="${esc(creatorKey(c))}">${esc(c.name)}</a></th>`).join('')}</tr></thead><tbody>${rows.map(([l, get, f, dir]) => {
    const vals = cmp.list.map(get); const ok = vals.filter((v) => v != null);
    // the best one is green, but not when they're all the same: then nobody is ahead
    const best = new Set(ok).size > 1 ? (dir === 'low' ? Math.min(...ok) : Math.max(...ok)) : null;
    return `<tr><td role="rowheader">${l}</td>${vals.map((v) => `<td class="${v != null && v === best ? 'best' : ''}">${f(v)}</td>`).join('')}</tr>`;
  }).join('')}</tbody></table>` : '');
  renderCompareChart();
}
// Nobody picked yet: three pairs of longform creators and three of Shorts creators next to each other in size (and first your own two biggest favourites)
const compareStartHtml = perList(() => {
  const active = state.creators.filter((c) => c.uploading === 'yes' && c.channelId && c.subscribers && !isGone(c)).sort((a, b) => b.subscribers - a.subscribers);
  const pairs = ['regular', 'shorts'].flatMap((type) => { const l = active.filter((c) => c.type === type).slice(0, 6); return [0, 2, 4].filter((i) => l[i + 1]).map((i) => [l[i], l[i + 1]]); });
  const favs = active.filter(isFav).slice(0, 2); if (favs.length === 2) pairs.unshift(favs);
  return pairs.length ? `<p>Search for creators above, or start with one of these:</p><div>${pairs.map(([a, b]) => `<a href="#compare=${esc(a.channelId)},${esc(b.channelId)}"><span class="cmp-two">${avatarHtml(a)}${avatarHtml(b)}</span><span><b>${esc(a.name)}</b> vs <b>${esc(b.name)}</b><small>${fmtSubs(a.subscribers)} and ${fmtSubs(b.subscribers)} subscribers</small></span></a>`).join('')}</div>` : '';
});
async function renderCompareChart() {
  const box = $('#cmp-chart'), keys = () => cmp.list.map(creatorKey).join(), asked = keys();
  segOn('#cmp-metric', 'm', cmp.metric); segOn('#cmp-range', 'r', cmp.range);
  const key = (html) => { $('#cmp-key').innerHTML = html || crHold('averaged'); };
  const start = !cmp.list.length && !cmp.missing.length && state.creators.length ? compareStartHtml() : '';
  const pairs = $('#cmp-start');
  if (pairs) { pairs.hidden = !start; $('#pg-compare .chart-box').hidden = !!start; if (start) { setHtml(pairs, start); return; } }
  if (!cmp.list.length) {
    chartMessage(box, cmp.missing.length && state.source !== 'none' ? CHART_LOADING : `<div class="chart-msg">${state.source === 'none' ? "Not available: the creator list didn't load." : 'Pick two or more creators to compare.'}</div>`);
    $('#cmp-key').innerHTML = ''; return;
  }
  let h = historyNow(cmp.list);
  if (!h) {
    chartMessage(box, CHART_LOADING); key('');
    h = await historyFor(cmp.list);
    if (keys() !== asked || state.view !== 'compare') return;       // other creators were picked, or another tab
    if (h.failed) { chartMessage(box, chartErrorHtml(h.failed)); return; }
  }
  if (!chartChanged(box, [cmp.list.map((c) => [creatorKey(c), c.name, c.subscribers, c.totalViews, c.fetchedAt]), cmp.metric, cmp.range])) return;
  const i = cmp.metric[0] === 's' ? 1 : 2, perDay = cmp.metric.length > 1;
  const unit = i === 1 ? 'subscribers' : 'views', label = `${cmp.list.map((c) => c.name).join(' and ')}: ${CMP_METRICS[cmp.metric]}, ${RANGE_NAMES[cmp.range]}`;
  drawChart(box, cmp.list.map((c, k) => ({
    name: c.name, color: CMP_COLORS[k],
    pts: perDay ? dailyGains(seriesFor(h, c, cmp.range, true), i, i === 2 ? h.fixes[c.channelId] : null)
      : seriesFor(h, c, cmp.range).filter((p) => p[i] != null).map((p) => [p[0], p[i]]),
  })), fmtN, false, perDay ? { zero: true, unit, label, message: noChangeHtml(h, cmp.list, i, cmp.range) } : { unit, label });
  key(chartKeyHtml(box._kinds));
}
// Suggestions while typing: best match first (searchRank in list.js), then the biggest channel. Someone who was only
// found by their @handle shows it, so it's clear why they're in the list.
function compareSuggest() {
  const q = $('#cmp-input').value.trim().toLowerCase();
  const box = $('#cmp-sugg');
  box.classList.toggle('open', !!q);
  if (q) {
    const have = new Set(cmp.list), plain = q.replace(/^@/, '');
    const hits = state.creators.filter((c) => !have.has(c)).map((c) => ({ c, r: searchRank(c, q) })).filter((x) => x.r)
      .sort((a, b) => b.r - a.r || (b.c.subscribers || 0) - (a.c.subscribers || 0)).slice(0, 8);
    box.innerHTML = hits.length ? hits.map(({ c, r }, i) => {
      const at = r === 1 ? foundHandle(c, q) : '';
      return `<button type="button" role="option" tabindex="-1" id="cmp-opt-${i}" class="${i ? '' : 'on'}" data-add="${esc(creatorKey(c))}">${avatarHtml(c)}${esc(c.name)}${at && at.toLowerCase().includes(plain) ? `<span class="tag handle">${esc(at)}</span>` : ''}<small>${fmtSubs(c.subscribers)}<span class="sr-only"> subscribers</span></small></button>`;
    }).join('') : '<div class="empty-note" role="option" aria-disabled="true" style="padding:8px">' + (state.source === 'none' ? "Not available: the creator list didn't load." : 'No creators match.') + '</div>';
  }
  syncSuggest();
}
// Screen readers: the search box says whether its list is open and which creator is marked. app.js moves the mark with
// the arrow keys and adds or closes on Enter, Esc and clicks; this passes the outcome on.
function syncSuggest() {
  const box = $('#cmp-sugg'), input = $('#cmp-input'), open = box.classList.contains('open'), on = open && $('.on', box);
  input.setAttribute('aria-expanded', open);
  if (on) input.setAttribute('aria-activedescendant', on.id); else input.removeAttribute('aria-activedescendant');
  $$('[data-add]', box).forEach((b) => b.setAttribute('aria-selected', b === on));
}
for (const [k, v] of Object.entries({ role: 'combobox', 'aria-autocomplete': 'list', 'aria-controls': 'cmp-sugg', 'aria-expanded': 'false' })) $('#cmp-input').setAttribute(k, v);
$('#cmp-sugg').setAttribute('role', 'listbox'); $('#cmp-sugg').setAttribute('aria-label', 'Creators');
$('#cmp-input').addEventListener('keydown', () => setTimeout(syncSuggest));
// a ready-made pair: like picking the two in the search box, so without a step for the Back button (a new tab still works)
$('#cmp-start')?.addEventListener('click', (e) => {
  const a = e.target.closest('a'); if (!a || e.ctrlKey || e.metaKey || e.shiftKey) return;
  e.preventDefault(); openCompare(readHash(a.hash).keys);
});
$('#pg-compare').addEventListener('click', () => setTimeout(syncSuggest));
// moving on with Tab closes the list
$('.cmp-search').addEventListener('focusout', (e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) { $('#cmp-sugg').classList.remove('open'); syncSuggest(); } });

/* ═══════════════ NEW NUMBERS CAME IN ═══════════════ */
// The creator list was replaced (last night's numbers over the saved copy, then the live list): use the new objects in
// the open creator window and in compare. Only what's different is redrawn. This isn't a visit, and the address stays.
function refreshOpenWindows() {
  const was = cr.c, c = was && findCreator(creatorKey(was));
  if (c && c !== was) {
    const found = creatorKey(c) !== creatorKey(was);         // they have a channel id now, so there can be a file with their graphs
    cr.c = c;
    if (found) cr.prof = cr.hist = undefined;
    if ($('#dlg-creator').open) { drawCreator(c); drawCreatorFile(c); if (found) fillProfile(c); }
  }
  const list = cmp.list.map((x) => findCreator(creatorKey(x))), changed = list.some((x, i) => x !== cmp.list[i]);
  if (changed) cmp.list = list.filter(Boolean);
  if ((addMissing() || changed) && state.view === 'compare') renderCompare(false);
}

/* ═══════════════ TABS AND LINKS (#rankings, #compare=…, #c=…) ═══════════════ */
// Each tab has its own address (#rankings, #compare, #uploads, #favourites; Creators has none), so the back
// button and shared links work. A creator (#c=…) opens in a window on top of whichever tab is showing.
const VIEW_TITLES = { rankings: 'Rankings', uploads: 'Top uploads', milestones: 'Subscriber milestones', favourites: 'Your favourites' };
const viewTitle = () => (state.view === 'compare' ? (cmp.list.length ? `Compare ${cmp.list.map((c) => c.name).join(' vs ')}` : 'Compare creators') : VIEW_TITLES[state.view] || '');
const viewHash = () => (state.view === 'creators' ? '' : state.view === 'compare' && compareKeys().length ? `compare=${compareKeys().map(encodeURIComponent).join(',')}?m=${cmp.metric}&r=${cmp.range}`
  : state.view === 'rankings' ? rankingsHash() : state.view === 'milestones' ? milestonesHash() : state.view === 'uploads' ? uploadsHash() : state.view);
const listView = () => state.view === 'creators' || state.view === 'favourites';
function showView(v) {
  const prev = state.view;
  trackVisit('view', v);
  state.view = v;
  document.body.dataset.view = v;
  $$('#tabs a').forEach((a) => { const on = a.dataset.view === v; a.classList.toggle('on', on); if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  $$('.page').forEach((p) => { p.hidden = p.id !== 'pg-' + v; });
  // Favourites is the creator list showing only your starred creators
  const fav = v === 'favourites';
  if (state.favOnly !== fav) { state.favOnly = fav; renderCounts(); render(); }
  if (fav) renderFavNews(); else favLook = null;
  if (fav || prev === 'favourites') updateFavBtn();
  showNoList();
  if (v !== prev) {
    scrollTo(0, 0);
    const t = $('#tabs a.on'), bar = $('#tabs .tabs-in');  // on a phone the tab row scrolls sideways
    if (t && bar) bar.scrollLeft = Math.max(0, t.offsetLeft - (bar.clientWidth - t.offsetWidth) / 2);
  }
  if (!$('#dlg-creator').open) setTitle(viewTitle());
  if (v === 'creators') requestAnimationFrame(fitMovers);  // it can't measure while the tab is hidden
}
// Puts a tab's address in the address bar without adding a step to the history (and tidies away a lone "#").
// Not while the address belongs to a creator: their step is just being removed, the tab is only put back underneath
// them, or they aren't in the list yet.
function setHash(h) {
  if (leavingCreator || openingUnder || missingCreator != null) return;
  const hash = h ? '#' + h : '';
  if (location.hash !== hash || (!hash && location.href.endsWith('#'))) history.replaceState({ view: state.view }, '', hash || location.pathname + location.search);
}
const compareLink = (list) => `${CONFIG.siteUrl}#compare=${list.map((c) => encodeURIComponent(creatorKey(c))).join(',')}`;
// The link to share for a creator: their own page has a preview card
const creatorLink = (c) => new URL(creatorHref(c), CONFIG.siteUrl).href;

// Opening a creator from the page adds a step to the tab's history, so the Back button (or a phone's back gesture)
// closes the window instead of leaving the site. The step remembers which tab is underneath (view), with its settings
// (under) and how far it was scrolled (y). pop = closing the window goes back to that step. A shared #c= link has no
// step of its own: closing it only puts the tab's address back (the "close" listener in app.js).
// From one creator to another is a step too, so Back shows the one before; pop counts them, and closing leaves all of them.
let leavingCreator = 0;   // a timer while the step of a closed creator is being removed (going back takes a moment)
function addCreatorStep(c) {
  if (leavingCreator) return;                     // added as soon as the old one is gone, see creatorLeft()
  const url = '#c=' + encodeURIComponent(creatorKey(c)), at = location.hash.startsWith('#c=') && history.state;
  if (location.hash === url) return;
  history.pushState({ view: state.view, under: viewHash(), y: Math.round(scrollY), ...at, pop: (at?.pop || 0) + 1 }, '', url);
}
$('#dlg-creator').addEventListener('close', (e) => {
  if (e.currentTarget.open) { e.stopImmediatePropagation(); return; }                      // opened again before this arrived
  if (leavingCreator || !history.state?.pop || !location.hash.startsWith('#c=')) return;   // Back did it, or a shared link
  leavingCreator = setTimeout(creatorLeft, 1000);   // in case the browser never says that it went back
  history.go(-history.state.pop);
});
function creatorLeft() {
  clearTimeout(leavingCreator); leavingCreator = 0;
  if ($('#dlg-creator').open) addCreatorStep(cr.c);                 // another one was opened in the meantime
  else if (location.hash.startsWith('#c=')) setHash(viewHash());
}
addEventListener('popstate', () => { if (leavingCreator) creatorLeft(); });

const VIEWS = ['creators', 'rankings', 'uploads', 'compare', 'milestones', 'favourites'];
// What an address means: "rankings?l=pct&k=views&w=7" → { view, opts }, "compare=A,B?m=sd&r=7" → { view, keys, opts }, "c=A" → { creator }.
// view is null for a tab that doesn't exist. A link that got damaged on the way (a stray %) is read as it is.
const plainHash = (h) => { try { return decodeURIComponent(h); } catch (e) { return h; } };
function readHash(hash) {
  const raw = plainHash(hash.replace(/^#/, '')), q = raw.indexOf('?'), name = q < 0 ? raw : raw.slice(0, q);
  const opts = q < 0 ? {} : Object.fromEntries(new URLSearchParams(raw.slice(q + 1)));
  if (name.startsWith('c=')) return { raw, creator: name.slice(2) };
  if (/^compare(=|$)/.test(name)) return { raw, view: 'compare', keys: name.slice(8).split(',').filter(Boolean), opts };
  const favs = /^favourites=(.*)$/s.exec(name);        // (only what can be an id: a channel's, or the tracker's own number)
  if (favs) {
    const all = [...new Set(favs[1].split(',').map((x) => x.trim()).filter(Boolean))], ids = all.filter((x) => /^(UC[\w-]{22}|\d{1,9})$/.test(x));
    return { raw: 'favourites', view: 'favourites', opts: {}, favs: ids.slice(0, FAVS_MAX), lost: all.length - ids.length };
  }
  return { raw, view: !name ? 'creators' : VIEWS.includes(name) ? name : null, opts };
}
// a tab's address can carry its settings after a "?": #rankings?l=pct&k=views&w=7, #milestones?t=recent&sort=eta
function openView(v, push = true, opts = {}) {
  if (v === 'compare') openCompare(compareKeys(), push, opts);
  else if (v === 'rankings') openRankings(opts);
  else if (v === 'uploads') openUploads(opts);
  else if (v === 'milestones') openMilestones(opts);
  else showView(v === 'favourites' ? v : 'creators');
}
// Opens the tab an address names, unless it's showing exactly that already: closing a creator with the Back button
// leaves the tab as it was, without redrawing it or moving the page. → false then
function openTab(to, always = false) {
  if (!always && to.view === state.view && to.raw === plainHash(viewHash())) return false;
  if (to.keys?.length) openCompare(to.keys, true, to.opts); else openView(to.view, true, to.opts);
  return true;
}
// Follows the address: when the page opens, and after every click on a link, Back and Forward
let routedOnce = false, openingUnder = false;
function routeHash() {
  const to = readHash(location.hash), d = $('#dlg-creator'), first = !routedOnce;
  routedOnce = true; missingCreator = null;
  if (to.creator != null) {
    // back at a creator from another tab, or a reload: the tab they were opened from goes underneath again
    const step = history.state;
    if (step?.view) {
      openingUnder = true;
      const moved = openTab(readHash(step.under ?? step.view));
      openingUnder = false;
      if (moved && step.y) scrollTo(0, step.y);
    }
    if (d.open && creatorKey(cr.c) === to.creator) return;         // it's there already
    if (openCreator(to.creator, false)) return;
    if (d.open) d.close();
    missingCreator = to.creator;
    if (state.settled) retryMissingCreator();                      // otherwise once the list is complete
    return;
  }
  if (d.open) d.close();       // e.g. the back button while a creator is open
  if (to.view) openTab(to, first);
  else if (first || !document.getElementById(to.raw)) openView('creators');       // no such tab (or else a link to a place on this page)
  if (!to.view || !to.raw || to.favs) setHash(viewHash());
  if (to.favs) { linkedFavs = to.favs; linkedLost = to.lost; if (state.settled) askLinkedFavs(); }     // otherwise once the list is complete
}
// A shared link to a creator who isn't in the list: remembered until the list is complete, because someone added since
// last night only comes with the live list. app.js calls this when it is; if they still aren't there, it says so.
let missingCreator = null;
function retryMissingCreator() {
  if (linkedFavs) askLinkedFavs();
  if (cmp.missing.length) {               // the same for a compare link: whoever isn't there now isn't in the tracker
    addMissing(); sayLost(cmp.missing.length); cmp.missing = [];
    if (state.view === 'compare') renderCompare(!$('#dlg-creator').open);
  }
  const key = missingCreator; missingCreator = null;
  if (key == null || !state.creators.length || readHash(location.hash).creator !== key) return;
  if (openCreator(key, false)) return;
  toast("Couldn't find that creator. They may have been removed from the tracker.", 'err');
  setHash(viewHash());
}
