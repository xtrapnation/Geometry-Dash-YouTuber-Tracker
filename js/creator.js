// Windows about creators: top uploads, the creator profile, compare, and #c= / #compare= links.
// Plain scripts that share one global scope, loaded in the order listed in index.html.
'use strict';

/* ═══════════════ TOP UPLOADS WINDOW ═══════════════ */
const ups = { win: 1, kind: 'shorts' };
const fmtDur = (s) => (s == null ? '' : s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);
function openUploads() {
  showView('uploads');
  renderUploads();
}
function renderUploads() {
  $$('#up-win button').forEach((b) => b.classList.toggle('on', Number(b.dataset.w) === ups.win));
  $$('#up-kind button').forEach((b) => b.classList.toggle('on', b.dataset.k === ups.kind));
  const h = highlightsData;
  const at = h?.updatedAt ? Date.parse(h.updatedAt) : Date.now();
  const byCh = new Map(state.creators.filter((c) => c.channelId).map((c) => [c.channelId, c]));
  if (!h) { $('#up-list').innerHTML = `<div class="rev-empty">${highlightsLoaded ? 'Top uploads show up after the nightly update.' : 'Loading…'}</div>`; $('#up-note').textContent = ''; return; }
  const list = (h.topUploads || []).filter((v) => byCh.has(v.c) && v.at >= at - ups.win * 864e5 && (v.dur <= 180) === (ups.kind === 'shorts')).sort((a, b) => b.views - a.views).slice(0, 10);
  $('#up-list').innerHTML = list.length ? list.map((v, i) => {
    const c = byCh.get(v.c);
    const url = `https://www.youtube.com/${ups.kind === 'shorts' ? 'shorts/' : 'watch?v='}${encodeURIComponent(v.v)}`;
    return `<div class="up-row"><span class="up-n">${i + 1}</span>
      <a class="up-thumb" href="${esc(url)}" target="_blank" rel="noopener"><img src="https://i.ytimg.com/vi/${esc(v.v)}/mqdefault.jpg" alt="" loading="lazy" referrerpolicy="no-referrer"><i>${fmtDur(v.dur)}</i></a>
      <div class="up-info"><a class="up-title" href="${esc(url)}" target="_blank" rel="noopener">${esc(v.t)}</a>
        <a class="up-ch" href="#c=${esc(creatorKey(c))}" data-creator="${esc(creatorKey(c))}">${avatarHtml(c)}${esc(c.name)} · ${timeAgo(v.at)}</a></div>
      <div class="up-views">${fmtN(v.views)}<small>views</small></div></div>`;
  }).join('') : `<div class="rev-empty">No ${ups.kind === 'shorts' ? 'Shorts' : 'longform videos'} posted in the ${ups.win === 1 ? 'past 24 hours' : 'past 7 days'}.</div>`;
  $('#up-note').textContent = h?.updatedAt ? `Views as of ${new Date(h.updatedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}. Shorts = videos 3 minutes or shorter.` : '';
}

/* ═══════════════ CREATOR PAGE ═══════════════ */
const cr = { c: null, metric: 'v', range: '30', vtab: 'latest', prof: null };
function statusText(c) {
  const auto = c.uploadingMode === 'auto' || (!c.uploadingMode && c.uploading !== 'no');
  return `<span class="status ${esc(c.uploading)}"><i></i>${UPLOAD[c.uploading] || '—'}</span>${c.uploadingMode ? `<span class="dim" style="font-size:11.5px"> · ${auto ? 'automatic' : 'set by hand'}</span>` : ''}`;
}
function openCreator(key, push = true) {
  const c = findCreator(key);
  if (!c) return;
  cr.c = c;
  trackVisit('creator', c.channelId);
  setTitle(`${c.name} – YouTube subscribers & growth`);
  const tags = `<span class="tag ${c.type === 'shorts' ? 'shorts' : 'regular'}">${c.type === 'shorts' ? 'Shorts' : 'Longform'}</span>` + `<span class="tag lang">${esc(c.language || 'English')}</span>`;
  $('#cr-id').innerHTML = `${c.avatar ? `<img class="av" src="${esc(avatarUrl(c.avatar))}" alt="" referrerpolicy="no-referrer" data-initial="${esc((c.name || '?')[0].toUpperCase())}">` : `<span class="av-ph">${esc((c.name || '?')[0].toUpperCase())}</span>`}
    <div><h2 id="cr-name">${esc(c.name)}</h2><div class="cr-meta"><span class="rank${c._rank && c._rank <= 3 ? ' r' + c._rank : ''}">#${c._rank ?? '—'}</span>${rankDeltaHtml(c)}${tags}${statusText(c)}</div><div class="cr-sub" id="cr-sub">${handleOf(c) ? `<span>${esc(handleOf(c))}</span>` : ''}</div></div>`;
  $('#cr-banner').hidden = true; $('#cr-banner').style.backgroundImage = '';
  $('#cr-growth').innerHTML = growthTableHtml(c, null); $('#cr-growth-note').textContent = ''; $('#cr-rankline').innerHTML = '';
  $('#cr-videos').innerHTML = '<div class="empty-note">Loading videos…</div>';
  fillProfile(c);
  const goneNote = isGone(c) ? `<p class="gone-note">YouTube can't find this channel since ${goneDate(c)}. It was deleted, terminated or hidden, so these are its last known stats.</p>` : '';
  $('#cr-actions').innerHTML = goneNote + `${safeUrl(c.url) !== '#' ? `<a class="btn primary" href="${esc(c.url)}" target="_blank" rel="noopener">Open on YouTube ↗</a>` : ''}
    ${crFavBtn(c)}
    <button class="btn" type="button" data-cr="compare">Compare<span class="m-hide"> with…</span></button>
    <button class="btn" type="button" data-cr="share">Copy link</button>
    <button class="btn admin-only" type="button" data-cr="edit">Edit</button>`;
  const last = c.lastUploadAt ? timeAgo(c.lastUploadAt) : '—';
  // each card: a big number and one or two short notes (7d / 28d / 90d / 1y gains are in the Growth table below)
  const day = (g) => (g == null ? 'no 24h change yet' : `<b${g === 0 ? ' class="flat"' : ''}>${fmtG(g)}</b> in 24h`);
  $('#cr-stats').innerHTML = [
    ['Subscribers', fmtSubs(c.subscribers), [day(c.subGrowth1d)]],
    ['Total views', fmtN(c.totalViews), [day(c.viewGrowth1d)]],
    ['Per new video', fmtN(c.medianViews), [c.medianOf ? `typical of last <b>${c.medianOf}</b>` : c.medianOf === 0 ? 'no uploads in 6 months' : 'after the nightly update']],
    ['Videos', c.videoCount == null ? '—' : c.videoCount.toLocaleString(), [`<b>${c.uploads7d ?? '—'}</b> this week`, ...(c.lastUploadAt ? [`last ${last}`] : [])]],
  ].map(([l, v, sub]) => `<div class="cr-stat"><div class="l">${l}</div><div class="v">${v}</div><div class="s">${sub.map((x) => `<span>${x}</span>`).join('')}</div></div>`).join('');
  $('#cr-weeks').innerHTML = weeksHtml(c);
  $$('#cr-metric button').forEach((b) => b.classList.toggle('on', b.dataset.m === cr.metric));
  $$('#cr-range button').forEach((b) => b.classList.toggle('on', b.dataset.r === cr.range));
  const d = $('#dlg-creator');
  if (!d.open) d.showModal();
  if (push) setHash(`c=${encodeURIComponent(creatorKey(c))}`);
  renderCreatorChart();
}
// @handle from the channel link (the profile file has YouTube's own one)
const handleOf = (c) => { const m = /youtube\.com\/(@[^/?#\s]+)/i.exec(c.url || ''); try { return m ? decodeURIComponent(m[1]) : ''; } catch (e) { return m[1]; } };
// v/<channel id>.json, written nightly: banner, handle, when the channel was made, its recent videos
const profiles = new Map();
function loadProfile(c) {
  if (!c.channelId || !/^UC[\w-]{22}$/.test(c.channelId)) return Promise.resolve(null);
  if (!profiles.has(c.channelId)) {
    // null = no file yet (made by the next nightly update); { error } = the download failed (not kept, so it's retried)
    profiles.set(c.channelId, getJson(`v/${c.channelId}.json`).catch((e) => { if (e.status === 404) return null; profiles.delete(c.channelId); return { error: e }; }));
  }
  return profiles.get(c.channelId);
}
// the year only when it isn't this year (always for month-only dates)
const fmtDate = (t, withDay = true) => new Date(t).toLocaleDateString(undefined, { month: 'short', ...(withDay ? { day: 'numeric' } : {}), ...(!withDay || new Date(t).getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
// value of a channel nearest to a date, from the daily and weekly snapshots (within `tol` days)
function snapNear(h, id, t, tol) {
  let best = null;
  for (const src of [h.daily, h.weekly]) for (const d of Object.keys(src)) {
    const v = src[d][id]; if (!v) continue;
    const dt = Math.abs(dayMs(d) - t);
    if (dt <= tol * 864e5 && (!best || dt < best.dt)) best = { dt, t: dayMs(d), v };
  }
  return best;
}
function firstSeen(h, id) {
  const ds = [...Object.keys(h.weekly), ...Object.keys(h.daily)].filter((d) => (h.weekly[d] || h.daily[d])?.[id]).sort();
  return ds[0] ? dayMs(ds[0]) : null;
}
// Growth over 7 / 28 / 90 / 365 days: gain, % and per day. 7d and 28d come from the nightly job (they
// include its corrections); 90d and 1 year are worked out from the snapshots once there's enough history.
function growthTableHtml(c, h) {
  const nowT = c.fetchedAt || Date.now();
  const cell = (gain, base, days) => {
    if (gain == null) return '<td title="Not enough history yet"><span class="gv na">—</span><span class="gs">not yet</span></td>';
    const pct = base > 0 ? (gain / base) * 100 : null;
    const pctTxt = pct == null ? '' : `${pct > 0 ? '+' : pct < 0 ? '−' : ''}${Math.abs(pct) >= 10 ? Math.abs(pct).toFixed(0) : Math.abs(pct).toFixed(1)}%`;
    const perDay = gain / days;
    if (gain === 0) return '<td><span class="gv">0</span><span class="gs">no change</span></td>';
    return `<td title="${pctTxt ? pctTxt + ', ' : ''}about ${fmtG(Math.round(perDay))} a day"><span class="gv ${gain > 0 ? 'pos' : gain < 0 ? 'neg' : ''}">${fmtG(gain)}</span><span class="gs">${pctTxt ? `<span>${pctTxt}</span>` : ''}<span>${fmtG(Math.round(perDay))}/day</span></span></td>`;
  };
  const row = (label, now, k, idx) => `<tr><td>${label}</td>${[7, 28, 90, 365].map((w) => {
    if (w <= 28) { const g = c[`${k}${w}d`]; return cell(g, now != null && g != null ? now - g : null, w); }
    if (!h || now == null) return cell(null);
    const b = snapNear(h, c.channelId, nowT - w * 864e5, w >= 365 ? 10 : 5);
    if (!b || b.v[idx] == null) return cell(null);
    return cell(now - b.v[idx], b.v[idx], Math.max(1, Math.round((nowT - b.t) / 864e5)));
  }).join('')}</tr>`;
  return `<table><thead><tr><th></th><th>7 days</th><th>28 days</th><th>90 days</th><th>1 year</th></tr></thead><tbody>
    ${row('<span class="m-hide">Subscribers</span><span class="m-show">Subs</span>', c.subscribers, 'subGrowth', 0)}${row('Views', c.totalViews, 'viewGrowth', 1)}</tbody></table>`;
}
// Rank by subscribers on each day of the daily history, among the creators tracked now. Creators added
// later (or missing a night) use their nearest known count, so old ranks are measured against the same list
// as today's. The filled-in table is worked out once per history load.
const subsByDay = new WeakMap();
function filledSubs(h) {
  if (subsByDay.has(h)) return subsByDay.get(h);
  const days = Object.keys(h.daily).sort();
  const ids = state.creators.filter((x) => x.channelId).map((x) => [x.channelId, x.subscribers]);
  const rows = days.map(() => new Map());
  for (const [id, live] of ids) {
    const v = days.map((d) => h.daily[d][id]?.[0] ?? null);
    let prev = null; const after = new Array(days.length);
    for (let k = days.length - 1, nxt = null; k >= 0; k--) { if (v[k] != null) nxt = v[k]; after[k] = nxt; }
    for (let k = 0; k < days.length; k++) { if (v[k] != null) prev = v[k]; const x = v[k] ?? after[k] ?? prev ?? live; if (x != null) rows[k].set(id, x); }
  }
  const out = { days, rows };
  subsByDay.set(h, out);
  return out;
}
// [day, rank] for one creator: on each day they were measured, 1 + the number of tracked channels with more subs
// (using filledSubs, so the field is the same list of channels every day).
function rankHistory(h, c) {
  const { days, rows } = filledSubs(h), out = [];
  days.forEach((d, k) => {
    if (!h.daily[d][c.channelId]) return;                  // only days this creator was really measured
    const me = rows[k].get(c.channelId); if (me == null) return;
    let r = 1; for (const [id, v] of rows[k]) if (id !== c.channelId && v > me) r++;
    out.push([dayMs(d), r]);
  });
  return out;
}
async function fillProfile(c) {
  let [prof, h] = await Promise.all([loadProfile(c), c.channelId ? loadHistory() : null]);
  if (cr.c !== c) return;
  if (h?.failed) { h = null; $('#cr-growth-note').textContent = "Couldn't load the history, so longer periods are missing. Try again under the graph."; }
  // header line: @handle · joined YouTube · tracked since
  const since = h && c.channelId ? firstSeen(h, c.channelId) : null;
  const handle = prof?.handle || handleOf(c);
  $('#cr-sub').innerHTML = [
    handle ? `<span>${esc(handle.startsWith('@') ? handle : '@' + handle)}</span>` : '',
    prof?.createdAt ? `<span>Joined YouTube <b>${fmtDate(prof.createdAt, false)}</b></span>` : '',
    since ? `<span>Tracked since <b>${fmtDate(since)}</b></span>` : '',
  ].join('');
  if (prof?.banner) {
    const w = innerWidth <= 560 ? 'w640' : 'w1060';
    const img = new Image(); img.referrerPolicy = 'no-referrer';
    img.onload = () => { if (cr.c === c) { $('#cr-banner').style.backgroundImage = `url("${img.src}")`; $('#cr-banner').hidden = false; } };
    img.src = `${prof.banner}=${w}-fcrop64=1,00005a57ffffa5a8-k-c0xffffffff-no-nd-rj`;
  }
  if (h) {
    $('#cr-growth').innerHTML = growthTableHtml(c, h);
    if (since && Date.now() - since < 365 * 864e5) $('#cr-growth-note').textContent = '90 days and 1 year fill in as the history builds up';
    const rk = rankHistory(h, c);
    if (rk.length >= 2) {
      const first = rk[0], best = rk.reduce((a, b) => (b[1] < a[1] ? b : a)), now = c._rank ?? rk[rk.length - 1][1];
      const moved = first[1] - now;
      $('#cr-rankline').innerHTML = !moved && best[1] >= now
        ? `Rank <b>#${now}</b>, unchanged since ${fmtDate(first[0])}`
        : `Rank <b>#${now}</b> now · <b>#${first[1]}</b> on ${fmtDate(first[0])}${moved ? ` <span class="rk-d ${moved > 0 ? 'up' : 'down'}" style="display:inline">${moved > 0 ? '▲' : '▼'}${Math.abs(moved)}</span>` : ''}${best[1] < now ? ` · best <b>#${best[1]}</b> on ${fmtDate(best[0])}` : ''}`;
    }
  }
  cr.prof = prof;
  renderCreatorVideos();
}
function renderCreatorVideos() {
  const box = $('#cr-videos'), prof = cr.prof, c = cr.c;
  $$('#cr-vtab button').forEach((b) => b.classList.toggle('on', b.dataset.v === cr.vtab));
  const vids = (prof?.videos || []).map(([id, t, at, views, dur]) => ({ id, t, at, views, dur }));
  if (prof?.error) {
    box.innerHTML = `<div class="empty-note">Couldn't load their videos. ${esc(loadErrorText(prof.error))} <button type="button" class="link-btn" data-retry="videos">Try again</button></div>`;
    return;
  }
  if (!vids.length) {
    box.innerHTML = `<div class="empty-note">${!prof ? 'Recent videos show up here after the next nightly update.' : 'No uploads in the last 6 months.'}</div>`;
    return;
  }
  const list = cr.vtab === 'top' ? [...vids].sort((a, b) => b.views - a.views).slice(0, 5) : vids.slice(0, 6);
  box.innerHTML = list.map((v) => `<div class="up-row">
      <a class="up-thumb" href="https://www.youtube.com/watch?v=${esc(v.id)}" target="_blank" rel="noopener"><img src="https://i.ytimg.com/vi/${esc(v.id)}/mqdefault.jpg" alt="" loading="lazy">${v.dur ? `<i>${fmtDur(v.dur)}</i>` : ''}</a>
      <div class="up-info"><a class="up-title" href="https://www.youtube.com/watch?v=${esc(v.id)}" target="_blank" rel="noopener">${esc(v.t)}</a>
        <div class="vid-meta">${timeAgo(v.at)}${v.dur != null && v.dur > 0 && v.dur <= 180 ? ' · Short' : ''}<span class="m-show"> · <b>${fmtN(v.views)}</b> views</span></div></div>
      <div class="up-views">${fmtN(v.views)}<small>views</small></div></div>`).join('')
    + `<div class="foot-note">${cr.vtab === 'top' ? `Most viewed of their last ${vids.length} uploads` : `Their ${list.length} newest uploads`}${prof.videosAt ? ` · views as of ${fmtDate(prof.videosAt)}` : ''}</div>`;
}
async function renderCreatorChart() {
  const c = cr.c; if (!c) return;
  const box = $('#cr-chart');
  $('#cr-sum').innerHTML = ''; $('#cr-key').innerHTML = '';
  if (!c.channelId) { box.innerHTML = '<div class="chart-msg">The graph appears after this creator\'s first nightly update.</div>'; return; }
  if (!historyData) box.innerHTML = CHART_LOADING;
  const h = await loadHistory();
  if (cr.c !== c) return;
  if (h.failed) { box.innerHTML = chartErrorHtml(h.failed); $('#cr-peak').innerHTML = ''; return; }
  const total = cr.metric[0] === 't', i = cr.metric.endsWith('s') ? 1 : 2, unit = i === 1 ? 'subscribers' : 'views';
  updateRangeButtons('#cr-range', h, cr.range, (r) => { cr.range = r; $$('#cr-range button').forEach((x) => x.classList.toggle('on', x.dataset.r === r)); });
  $('#cr-sum').innerHTML = periodSummaryHtml(h, c, i, cr.range);
  if (total) {
    // the readout also says how much it changed since the point before
    const raw = seriesFor(h, c, cr.range).filter((p) => p[i] != null);
    const pts = raw.map((p, k) => {
      const q = raw[k - 1], gap = q ? Math.round((p[0] - q[0]) / 864e5) : 0;
      return [p[0], p[i], `${fmtDate(p[0])}${q ? ` · ${fmtG(p[i] - q[i])} ${gap > 1 ? `in ${gap} days` : 'that day'}` : ''}`];
    });
    drawChart(box, [{ name: c.name, color: 'var(--accent)', pts }], fmtN, false, { area: true, unit });
    $('#cr-key').innerHTML = chartKeyHtml(box._kinds || new Set());
    $('#cr-peak').innerHTML = '';
    return;
  }
  const pts = dailyGains(seriesFor(h, c, cr.range, true), i, i === 2 ? h.fixes[c.channelId] : null);
  drawChart(box, [{ name: c.name, color: 'var(--accent)', pts }], fmtN, false, { zero: true, area: true, unit, peak: true });
  $('#cr-key').innerHTML = chartKeyHtml(box._kinds || new Set());
  // the best day in view, marked with the gold dot (weekly stretches are averages, so they don't count)
  const days = pts.filter((p) => p[3] !== 'avg');
  const best = days.length ? days.reduce((a, b) => (b[1] > a[1] ? b : a)) : null;
  const avg = pts.length ? pts.reduce((a, p) => a + p[1], 0) / pts.length : 0;
  $('#cr-peak').innerHTML = best && best[1] > 0
    ? `<i></i>Best day: <b>${fmtDate(best[0])}</b>, ${fmtG(best[1])} ${unit}${avg > 0 && best[1] > avg * 3 ? ` · ${Math.round(best[1] / avg)}× a typical day` : ''} · average <b>${fmtN(Math.round(avg))}</b> a day`
    : '';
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
  const d = (t) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return `<div class="cr-weeks-head"><span><b>Uploads per week</b> · last 12 weeks</span><span>about <b>${avg >= 10 ? Math.round(avg) : avg.toFixed(1)}</b> a week</span></div>
    <div class="wk">${weeks.map((x) => `<span class="${x.n == null ? 'unknown' : ''}" title="${d(x.end - 7 * 864e5 + 864e5)} – ${d(x.end)}: ${x.n == null ? 'not counted' : x.n + ' upload' + (x.n === 1 ? '' : 's')}"><i style="height:${x.n == null ? 4 : Math.max(3, (x.n / max) * 100)}%"></i></span>`).join('')}</div>
    <div class="wk-axis"><span>${d(weeks[0].end - 6 * 864e5)}</span><span>this week</span></div>`;
}

/* ═══════════════ COMPARE ═══════════════ */
const CMP_COLORS = ['var(--accent)', 'var(--gold)', 'var(--rose)', 'var(--green)'];
const cmp = { list: [], metric: 'vd', range: '30' };
function openCompare(keys = [], push = true) {
  cmp.list = [...new Set(keys)].map(findCreator).filter(Boolean).slice(0, 4);
  showView('compare');
  renderCompare(push);
  // a phone would pop its keyboard up over the page, so only focus with a mouse
  if (cmp.list.length < 4 && matchMedia('(hover: hover)').matches) setTimeout(() => $('#cmp-input').focus(), 50);
}
function renderCompare(push = true) {
  $('#cmp-chips').innerHTML = cmp.list.map((c, i) => `<span class="cmp-chip"><i style="background:${CMP_COLORS[i]}"></i>${avatarHtml(c)}${esc(c.name)}<button type="button" data-rm="${i}" aria-label="Remove ${esc(c.name)}">✕</button></span>`).join('');
  $('#cmp-input').disabled = cmp.list.length >= 4;
  $('#cmp-input').placeholder = cmp.list.length >= 4 ? 'Up to 4 creators' : cmp.list.length ? 'Add another creator…' : 'Search for a creator to compare…';
  $$('#cmp-metric button').forEach((b) => b.classList.toggle('on', b.dataset.m === cmp.metric));
  $$('#cmp-range button').forEach((b) => b.classList.toggle('on', b.dataset.r === cmp.range));
  setTitle(cmp.list.length ? `Compare ${cmp.list.map((c) => c.name).join(' vs ')}` : 'Compare creators');
  if (push) setHash(cmp.list.length ? `compare=${cmp.list.map((c) => encodeURIComponent(creatorKey(c))).join(',')}` : 'compare');
  const rows = [
    ['Rank', (c) => c._rank, (v) => (v == null ? '—' : '#' + v), 'low'],
    ['Subscribers', (c) => c.subscribers, fmtSubs],
    ['Total views', (c) => c.totalViews, fmtN],
    ['Videos', (c) => c.videoCount, (v) => (v == null ? '—' : v.toLocaleString())],
    ['Subs gained, 24h', (c) => c.subGrowth1d, fmtG],
    ['Subs gained, 7d', (c) => c.subGrowth7d, fmtG],
    ['Sub growth, 7d', (c) => (c.subGrowth7d != null && c.subscribers > c.subGrowth7d ? c.subGrowth7d / (c.subscribers - c.subGrowth7d) : null), (v) => (v == null ? '—' : `${v >= 0 ? '+' : '−'}${(Math.abs(v) * 100).toFixed(Math.abs(v) >= 0.1 ? 0 : 1)}%`)],
    ['Subs gained, 28d', (c) => c.subGrowth28d, fmtG],
    ['Views gained, 24h', (c) => c.viewGrowth1d, fmtG],
    ['Views gained, 7d', (c) => c.viewGrowth7d, fmtG],
    ['Views gained, 28d', (c) => c.viewGrowth28d, fmtG],
    ['Views per new video', (c) => c.medianViews, fmtN],
    ['Uploads, 28d', (c) => c.uploads28d, (v) => (v == null ? '—' : v)],
    ['Uploads a week', (c) => { const k = (c.uploadWeeks || []).filter((x) => x != null); return k.length ? k.reduce((a, x) => a + x, 0) / k.length : null; }, (v) => (v == null ? '—' : v >= 10 ? Math.round(v) : v.toFixed(1))],
  ];
  $('#cmp-table').innerHTML = cmp.list.length ? `<table><thead><tr><th></th>${cmp.list.map((c, i) => `<th title="${esc(c.name)}"><i style="background:${CMP_COLORS[i]}"></i><span class="cmp-nm">${esc(c.name)}</span></th>`).join('')}</tr></thead><tbody>${rows.map(([l, get, f, dir]) => {
    const vals = cmp.list.map(get); const ok = vals.filter((v) => v != null);
    const best = ok.length > 1 ? (dir === 'low' ? Math.min(...ok) : Math.max(...ok)) : null;
    return `<tr><td>${l}</td>${vals.map((v) => `<td class="${v != null && v === best ? 'best' : ''}">${f(v)}</td>`).join('')}</tr>`;
  }).join('')}</tbody></table>` : '';
  renderCompareChart();
}
async function renderCompareChart() {
  const box = $('#cmp-chart');
  $('#cmp-key').innerHTML = '';
  if (!cmp.list.length) { box.innerHTML = '<div class="chart-msg">Pick two or more creators to compare.</div>'; return; }
  if (!historyData) box.innerHTML = CHART_LOADING;
  const list = cmp.list;
  const h = await loadHistory();
  if (list !== cmp.list) return;
  if (h.failed) { box.innerHTML = chartErrorHtml(h.failed); return; }
  updateRangeButtons('#cmp-range', h, cmp.range, (r) => { cmp.range = r; $$('#cmp-range button').forEach((x) => x.classList.toggle('on', x.dataset.r === r)); });
  const i = cmp.metric[0] === 's' ? 1 : 2, perDay = cmp.metric.length > 1;
  const unit = i === 1 ? 'subscribers' : 'views';
  drawChart(box, list.map((c, k) => ({
    name: c.name, color: CMP_COLORS[k],
    pts: perDay ? dailyGains(seriesFor(h, c, cmp.range, true), i, i === 2 ? h.fixes[c.channelId] : null)
      : seriesFor(h, c, cmp.range).filter((p) => p[i] != null).map((p) => [p[0], p[i]]),
  })), fmtN, false, perDay ? { zero: true, unit } : { unit });
  $('#cmp-key').innerHTML = chartKeyHtml(box._kinds || new Set());
}
function compareSuggest() {
  const q = $('#cmp-input').value.trim().toLowerCase();
  const box = $('#cmp-sugg');
  if (!q) { box.classList.remove('open'); return; }
  const have = new Set(cmp.list);
  const hits = state.creators.filter((c) => !have.has(c) && (c.name || '').toLowerCase().includes(q))
    .sort((a, b) => ((b.name || '').toLowerCase().startsWith(q) - (a.name || '').toLowerCase().startsWith(q)) || (b.subscribers || 0) - (a.subscribers || 0)).slice(0, 8);
  box.innerHTML = hits.length ? hits.map((c, i) => `<button type="button" class="${i ? '' : 'on'}" data-add="${esc(creatorKey(c))}">${avatarHtml(c)}${esc(c.name)}<small>${fmtSubs(c.subscribers)}</small></button>`).join('') : '<div class="empty-note" style="padding:8px">No creators match.</div>';
  box.classList.add('open');
}

/* ═══════════════ TABS AND LINKS (#rankings, #compare=…, #c=…) ═══════════════ */
// Each tab has its own address (#rankings, #compare, #uploads, #favourites; Creators has none), so the back
// button and shared links work. A creator (#c=…) opens in a window on top of whichever tab is showing.
const VIEW_TITLES = { rankings: 'Rankings', uploads: 'Top uploads', milestones: 'Subscriber milestones', favourites: 'Your favourites' };
const viewTitle = () => (state.view === 'compare' ? (cmp.list.length ? `Compare ${cmp.list.map((c) => c.name).join(' vs ')}` : 'Compare creators') : VIEW_TITLES[state.view] || '');
const viewHash = () => (state.view === 'creators' ? '' : state.view === 'compare' && cmp.list.length ? `compare=${cmp.list.map((c) => encodeURIComponent(creatorKey(c))).join(',')}`
  : state.view === 'rankings' ? rankingsHash() : state.view === 'milestones' ? milestonesHash() : state.view);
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
  if (state.favOnly !== fav) { state.favOnly = fav; render(); }
  if (v !== prev) {
    scrollTo(0, 0);
    const t = $('#tabs a.on'), bar = $('#tabs .tabs-in');  // on a phone the tab row scrolls sideways
    if (t && bar) bar.scrollLeft = Math.max(0, t.offsetLeft - (bar.clientWidth - t.offsetWidth) / 2);
  }
  if (!$('#dlg-creator').open) setTitle(viewTitle());
  if (v === 'creators') requestAnimationFrame(fitMovers);  // it can't measure while the tab is hidden
}
// the history entry remembers its tab, so going back to a creator shows the tab it was opened from underneath
function setHash(h) {
  const url = h ? '#' + h : location.pathname + location.search;
  if (location.hash !== (h ? '#' + h : '')) history.replaceState({ view: state.view }, '', url);
}
// The link to share for a creator: their own page (c/<handle>, which has a preview card) once the nightly job made it
function creatorLink(c) {
  const slug = pageSlug(c);
  return c.medianOf !== undefined && slug ? new URL('c/' + slug, CONFIG.siteUrl).href : CONFIG.siteUrl + '#c=' + encodeURIComponent(creatorKey(c));
}
// a tab's address can carry its settings after a "?": #rankings?l=pct&k=views&w=7, #milestones?t=recent&sort=eta
function openView(v, push = true, opts = {}) {
  if (v === 'compare') openCompare(cmp.list.map(creatorKey), push);
  else if (v === 'rankings') openRankings(opts);
  else if (v === 'uploads') openUploads();
  else if (v === 'milestones') openMilestones(opts);
  else showView(v === 'favourites' ? v : 'creators');
}
function routeHash() {
  const raw = decodeURIComponent(location.hash.slice(1));
  const q = raw.indexOf('?'), h = q < 0 ? raw : raw.slice(0, q);
  const opts = q < 0 ? {} : Object.fromEntries(new URLSearchParams(raw.slice(q + 1)));
  if (h.startsWith('c=')) {
    const under = history.state?.view;
    if (under && under !== state.view) openView(under, false);
    openCreator(h.slice(2), false);
    return;
  }
  if ($('#dlg-creator').open) $('#dlg-creator').close();  // e.g. the back button while a creator is open
  if (h.startsWith('compare')) { const keys = h.slice(8).split(',').filter(Boolean); if (keys.length) cmp.list = keys.map(findCreator).filter(Boolean).slice(0, 4); openView('compare'); }
  else openView(h, true, opts);
  if (!h && location.href.endsWith('#')) setHash('');
}
