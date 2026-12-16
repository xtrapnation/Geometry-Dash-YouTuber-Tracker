// The Milestones tab: who's close to their next subscriber milestone, who just passed one, and estimated dates.
// Milestone steps come from js/milestones.js (shared with the milestone bot).
// Plain scripts that share one global scope, loaded in the order listed in index.html.
'use strict';

const ms = { t: 'upcoming', sort: 'eta', min: 0 };
const MS_TABS = ['upcoming', 'recent', 'predictions'], MS_SORTS = ['pct', 'left', 'eta'];
const MS_LIST_MAX = 50;
const msOpts = { small: true };  // the website also shows steps below 50K (5K, 10K, 20K …); the bot never posts those

function openMilestones(opts = {}) {
  if (MS_TABS.includes(opts.t)) ms.t = opts.t;
  if (MS_SORTS.includes(opts.sort)) ms.sort = opts.sort;
  if (opts.min != null) ms.min = opts.min === '50k' ? 50000 : 0;
  showView('milestones');
  renderMilestones();
}
const milestonesHash = () => {
  const p = new URLSearchParams();
  if (ms.t !== 'upcoming') p.set('t', ms.t);
  if (ms.t === 'upcoming' && ms.sort !== 'eta') p.set('sort', ms.sort);
  if (ms.min) p.set('min', '50k');
  return 'milestones' + (p.toString() ? '?' + p : '');
};

// Average daily subscriber growth: the 28-day average once there's 28 days of history, else the 7-day one.
// No estimate for channels that are flat or shrinking.
function msRate(c) {
  const g28 = c.subGrowth28d, g7 = c.subGrowth7d;
  if (g28 != null) return g28 > 0 ? { perDay: g28 / 28, basis: '28-day' } : null;
  if (g7 != null && g7 > 0) return { perDay: g7 / 7, basis: '7-day' };
  return null;
}
// Where a creator stands: the next milestone, how far along they are since the last one, and an estimate
function msInfo(c) {
  const subs = c.subscribers, next = GDMilestones.next(subs, msOpts);
  if (next == null) return null;
  const prev = GDMilestones.previous(subs, msOpts), left = next - subs, step = subStep(subs);
  const rate = msRate(c);
  // daysRemaining = ceil((next milestone − current subscribers) / average daily growth)
  const days = rate ? Math.ceil(left / rate.perDay) : null;
  // YouTube shows counts rounded down to 3 significant figures, so the real count can be up to one
  // "step" higher than shown: within one step of the milestone, it may come sooner than estimated.
  return { c, subs, next, prev, left, step, pct: (subs - prev) / (next - prev), rate, days, soon: left <= step };
}
const msCandidates = () => state.creators.filter((c) => !isGone(c) && c.subscribers != null && c.subscribers >= Math.max(1000, ms.min));
const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`;
function etaText(days, soon = false) {
  if (days == null) return { main: '—', sub: 'not growing' };
  if (days > 730) return { main: '2+ years', sub: 'at the current pace' };
  const when = new Date(Date.now() + days * 864e5);
  const inTxt = days < 14 ? `in ${plural(days, 'day')}` : days < 60 ? `in ~${Math.round(days / 7)} weeks` : `in ~${Math.round(days / 30.4)} months`;
  return { main: `~${fmtDate(when)}`, sub: inTxt + (soon ? ' or sooner' : '') };
}
const msPill = (m) => `<span class="ms-pill${GDMilestones.announceable(m) ? '' : ' small'}">${fmtN(m)}</span>`;
const msWho = (c, sub) => `<a class="ms-who" href="#c=${esc(creatorKey(c))}" data-creator="${esc(creatorKey(c))}"><span class="ms-rank">#${c._rank ?? '—'}</span>${avatarHtml(c)}<span class="ms-nm"><b>${esc(c.name)}</b><small>${sub}</small></span></a>`;

function renderMilestones() {
  if (state.view !== 'milestones') return;
  $$('#ms-tabs button').forEach((b) => { const on = b.dataset.t === ms.t; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); });
  $$('#ms-size button').forEach((b) => { const on = Number(b.dataset.min) === ms.min; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
  $('#ms-sort').value = ms.sort;
  $('#ms-sort-wrap').hidden = ms.t !== 'upcoming';
  if (!$('#dlg-creator').open) setHash(milestonesHash());
  const box = $('#ms-list'), note = $('#ms-note');
  if (!state.source) { box.innerHTML = '<div class="empty-note">Loading…</div>'; note.textContent = ''; return; }
  if (ms.t === 'recent') { renderRecentMilestones(); return; }
  const all = msCandidates().map(msInfo).filter(Boolean);
  if (ms.t === 'upcoming') {
    const by = { pct: (a, b) => b.pct - a.pct || b.subs - a.subs, left: (a, b) => a.left - b.left || b.subs - a.subs,
      eta: (a, b) => (a.days ?? Infinity) - (b.days ?? Infinity) || b.pct - a.pct }[ms.sort];
    const rows = all.sort(by).slice(0, MS_LIST_MAX);
    note.innerHTML = `The ${rows.length} creators ${ms.sort === 'eta' ? 'expected to reach' : 'closest to'} their next milestone${ms.min ? ' (50K+ subscribers)' : ''}. Dates are <b>estimates</b> from recent average daily growth.`;
    box.innerHTML = rows.length ? `<div class="ms-row ms-headrow" aria-hidden="true"><span>Creator</span><span>Next</span><span>Remaining</span><span>Progress</span><span>Estimate</span></div>`
      + rows.map(upcomingRow).join('') : '<div class="empty-note">No creators to show.</div>';
    return;
  }
  // predictions: everyone with an estimate in the next year, grouped by when
  const est = all.filter((x) => x.days != null && x.days <= 365).sort((a, b) => a.days - b.days || b.subs - a.subs);
  const groups = [['Next 7 days', 7], ['Next 30 days', 30], ['Next 3 months', 91], ['Later this year', 365]];
  let from = -1, html = '';
  for (const [label, to] of groups) {
    const g = est.filter((x) => x.days > from && x.days <= to); from = to;
    if (!g.length) continue;
    html += `<div class="ms-group"><h3>${label}<span>${g.length.toLocaleString()}</span></h3>${g.slice(0, 25).map(predictionRow).join('')}${g.length > 25 ? `<div class="empty-note">and ${(g.length - 25).toLocaleString()} more</div>` : ''}</div>`;
  }
  note.innerHTML = `<b>Estimates only.</b> Based on each creator's average daily growth over the last 28 days (or 7 days until there's 28 days of history). YouTube rounds public subscriber counts, so dates can be off, and growth changes. Channels that aren't growing get no estimate.`;
  box.innerHTML = html || '<div class="empty-note">No estimates yet. They need a few days of growth history.</div>';
}
function upcomingRow(x) {
  const { c, subs, next, left, step, pct, days, soon } = x, eta = etaText(days, soon);
  const approx = step > 1 ? `<span title="YouTube rounds counts, so this can be off by up to ${fmtN(step)}">~</span>` : '';
  return `<div class="ms-row">${msWho(c, `${fmtSubs(subs)} subscribers`)}
    <span class="ms-next">${msPill(next)}</span>
    <span class="ms-left" data-label="Remaining"><span>${approx}${left.toLocaleString()}</span></span>
    <span class="ms-prog" data-label="Progress"><span class="ms-bar-track"><i style="width:${Math.min(100, Math.max(2, pct * 100)).toFixed(1)}%"></i></span><span class="ms-pct">${Math.floor(pct * 100)}%</span></span>
    <span class="ms-eta" data-label="Estimate"${soon ? ' title="YouTube rounds counts down, so the real count may already be closer"' : ''}><span><b>${eta.main}</b><small>${eta.sub}</small></span></span></div>`;
}
function predictionRow(x) {
  const { c, subs, next, days, rate, soon } = x, eta = etaText(days, soon);
  return `<div class="ms-row ms-pred">${msWho(c, `${fmtSubs(subs)} now · +${fmtN(Math.round(rate.perDay))}/day (${rate.basis} average)`)}
    <span class="ms-next">${msPill(next)}</span>
    <span class="ms-eta"><span><b>${eta.main}</b><small>${eta.sub}</small></span></span></div>`;
}

// Recently achieved: the first snapshot at or above each milestone. A creator who dips back under and
// passes it again isn't counted twice (only a new highest count can cross a milestone).
let msRecentCache = null;
async function renderRecentMilestones() {
  const box = $('#ms-list'), note = $('#ms-note');
  if (!historyData) box.innerHTML = '<div class="empty-note">Loading history…</div>';
  note.textContent = '';
  const h = await loadHistory();
  if (ms.t !== 'recent' || state.view !== 'milestones') return;
  if (h.failed) { box.innerHTML = `<div class="empty-note">Couldn't load the history. ${esc(loadErrorText(h.failed))} <button type="button" class="btn sm" data-ms-retry>Try again</button></div>`; return; }
  if (!msRecentCache || msRecentCache.v !== dataVersion) {
    const events = [];
    for (const c of state.creators) {
      if (!c.channelId || isGone(c)) continue;
      const pts = seriesFor(h, c, 'all');
      let high = null;
      for (const [t, subs] of pts) {
        if (subs == null) continue;
        if (high != null && subs > high) for (const m of GDMilestones.crossed(high, subs, msOpts)) events.push({ c, m, t });
        if (high == null || subs > high) high = subs;
      }
    }
    events.sort((a, b) => b.t - a.t || b.m - a.m);
    const days = Object.keys(h.daily).sort(), weeks = Object.keys(h.weekly).sort();
    msRecentCache = { v: dataVersion, events, since: weeks[0] || days[0] || null };
  }
  const list = msRecentCache.events.filter((e) => e.m >= ms.min).slice(0, 100);
  const since = msRecentCache.since ? fmtDate(dayMs(msRecentCache.since)) : null;
  note.innerHTML = `Milestones passed since the tracker's history began${since ? ` (${since})` : ''}, newest first. The date is the first nightly snapshot at or above the milestone.`;
  box.innerHTML = list.length ? `<div class="ms-row ms-rec ms-headrow" aria-hidden="true"><span>Creator</span><span>Milestone</span><span>First recorded</span><span>Now</span><span></span></div>`
    + list.map(({ c, m, t }) => `<div class="ms-row ms-rec">${msWho(c, c.type === 'shorts' ? 'Shorts' : 'Longform')}
      <span class="ms-next">${msPill(m)}</span>
      <span class="ms-date" data-label="First recorded">${fmtDate(t)}</span>
      <span class="ms-now" data-label="Now">${fmtSubs(c.subscribers)}</span>
      <button type="button" class="btn sm ms-share" data-ms-share="${esc(creatorKey(c))}" data-m="${m}" aria-label="Share ${esc(c.name)} reaching ${fmtN(m)}">Share</button></div>`).join('')
    : '<div class="empty-note">No milestones passed in the tracked history yet.</div>';
}
async function shareMilestone(key, m) {
  const c = findCreator(key); if (!c) return;
  const text = `${c.name} reached ${fmtN(m)} subscribers on YouTube! 🎉`, url = creatorLink(c);
  if (navigator.share && matchMedia('(hover: none)').matches) { try { await navigator.share({ title: text, text, url }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  if (await copyText(`${text} ${url}`)) toast('Copied. Paste it anywhere to share.', 'ok');
}

// controls
$('#ms-tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-t]'); if (b) { ms.t = b.dataset.t; renderMilestones(); } });
$('#ms-tabs').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
  const i = MS_TABS.indexOf(ms.t), n = (i + (e.key === 'ArrowRight' ? 1 : -1) + MS_TABS.length) % MS_TABS.length;
  ms.t = MS_TABS[n]; renderMilestones(); $(`#ms-tabs [data-t="${ms.t}"]`).focus();
});
$('#ms-size').addEventListener('click', (e) => { const b = e.target.closest('[data-min]'); if (b) { ms.min = Number(b.dataset.min); renderMilestones(); } });
$('#ms-sort').addEventListener('change', (e) => { ms.sort = e.target.value; renderMilestones(); });
$('#ms-list').addEventListener('click', (e) => {
  const s = e.target.closest('[data-ms-share]'); if (s) { shareMilestone(s.dataset.msShare, Number(s.dataset.m)); return; }
  if (e.target.closest('[data-ms-retry]')) renderMilestones();
});
