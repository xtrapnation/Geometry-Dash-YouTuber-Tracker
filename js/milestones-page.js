// The Milestones tab: who's close to their next subscriber milestone, who just passed one, and estimated dates.
// Milestone steps come from js/milestones.js (shared with the milestone bot).
// Plain scripts that share one global scope, loaded in the order listed in index.html.
'use strict';

const ms = { t: 'upcoming', sort: 'eta', min: 50000 };
// '' once there's a week of history
const msDatesSoon = () => (periodReady(7) || periodReady(28) ? '' : `Estimated dates start on ${periodReadyDate(7)}, after a week of daily counts.`);
const MS_TABS = ['upcoming', 'recent', 'predictions'], MS_SORTS = ['pct', 'left', 'eta'];
const MS_LIST_MAX = 50, MS_GROUP_MAX = 25;   // rows in Upcoming, and per group in Predictions (until "Show all")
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
  if (!ms.min) p.set('min', 'all');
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
  const known = c.subGrowth28d != null || c.subGrowth7d != null;   // false: less than 7 days of history
  return { c, subs, next, prev, left, step, pct: (subs - prev) / (next - prev), rate, days, known, soon: left <= step };
}
// Everyone with 1,000 subscribers or more, and where they stand
const msStandings = perList(() => state.creators.filter((c) => !isGone(c) && c.subscribers >= 1000).map(msInfo).filter(Boolean));
function etaText(days, soon = false, known = true) {
  if (days == null) return { main: '—', sub: known ? 'not growing' : 'not enough history yet' };
  if (days > 730) return { main: '2+ years', sub: 'at the current pace' };
  const when = new Date(Date.now() + days * 864e5);
  const inTxt = days < 14 ? `in ${plural(days, 'day')}` : days < 60 ? `in ~${Math.round(days / 7)} weeks` : `in ~${Math.round(days / 30.4)} months`;
  return { main: `~${fmtDate(when)}`, sub: inTxt + (soon ? ' or sooner' : '') };
}
const msPill = (m) => `<span class="ms-pill${GDMilestones.announceable(m) ? '' : ' small'}">${fmtN(m)}</span>`;
const msWho = (c, sub) => `<a class="ms-who" href="${esc(creatorHref(c))}" data-creator="${esc(creatorKey(c))}"><span class="ms-rank">#${c._rank ?? '—'}</span>${avatarHtml(c)}<span class="ms-nm"><b>${esc(c.name)}</b><small>${sub}</small></span></a>`;

function renderMilestones() {
  if (state.view !== 'milestones') return;
  $$('#ms-tabs button').forEach((b) => { const on = b.dataset.t === ms.t; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); });
  $$('#ms-size button').forEach((b) => { const on = Number(b.dataset.min) === ms.min; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
  $('#ms-sort').value = ms.sort;
  $('#ms-sort-wrap').hidden = ms.t !== 'upcoming';
  if (!$('#dlg-creator').open) setHash(milestonesHash());
  const box = $('#ms-list'), note = $('#ms-note');
  if (!state.source || state.source === 'none') {
    setHtml(box, `<div class="empty-note">${state.source ? "Not available: the creator list didn't load." : 'Loading…'}</div>`); setHtml(note, '');
    return;
  }
  if (ms.t === 'recent') { renderRecentMilestones(); return; }
  const all = msStandings().filter((x) => x.subs >= ms.min);
  if (ms.t === 'upcoming') {
    const by = { pct: (a, b) => b.pct - a.pct || b.subs - a.subs, left: (a, b) => a.left - b.left || b.subs - a.subs,
      eta: (a, b) => (a.days ?? Infinity) - (b.days ?? Infinity) || b.pct - a.pct }[ms.sort];
    const rows = all.sort(by).slice(0, MS_LIST_MAX), dated = rows.some((x) => x.days != null);
    box.classList.toggle('no-eta', !dated);
    setHtml(note, rows.length ? `The ${rows.length} creators ${ms.sort === 'eta' && dated ? 'expected to reach their next milestone soonest' : 'closest to their next milestone'}${ms.min ? ' (50K+ subscribers)' : ''}. Progress counts from their last one. ${dated ? 'Dates are <b>estimates</b> from recent average daily growth.' : msDatesSoon()}` : '');
    setHtml(box, rows.length ? `<div class="ms-row ms-headrow" aria-hidden="true"><span>Creator</span><span>Next</span><span>Remaining</span><span>Progress</span><span>Estimate</span></div>`
      + rows.map(upcomingRow).join('') : '<div class="empty-note">No creators to show.</div>');
    return;
  }
  // predictions: everyone with an estimate in the next year, grouped by when
  const est = all.filter((x) => x.days != null && x.days <= 365).sort((a, b) => a.days - b.days || b.subs - a.subs);
  const groups = [['Next 7 days', 7], ['Next 30 days', 30], ['Next 3 months', 91], ['Within a year', 365]];
  let from = -1, html = '';
  for (const [label, to] of groups) {
    const g = est.filter((x) => x.days > from && x.days <= to); from = to;
    if (!g.length) continue;
    const now = msOpen.has(label) ? g.length : MS_GROUP_MAX, rowsOf = (list) => list.map(predictionRow).join('');
    msRest.set(label, () => rowsOf(g.slice(now)));
    html += `<div class="ms-group"><h3>${label}<span>${g.length.toLocaleString('en-US')}</span></h3>${rowsOf(g.slice(0, now))}${g.length > now ? `<button type="button" class="btn sm" data-ms-more="${label}">Show all ${g.length.toLocaleString('en-US')}</button>` : ''}</div>`;
  }
  setHtml(note, `<b>Estimates only.</b> Based on each creator's average daily growth over the last 28 days (7 days for creators with less than 28 days of history). YouTube rounds public subscriber counts, so dates can be off, and growth changes. Channels that aren't growing, or were added less than a week ago, get no estimate.`);
  setHtml(box, html || `<div class="empty-note">${msDatesSoon() ? `No estimates yet. ${msDatesSoon()}` : 'No estimates to show.'}</div>`);
}
// Predictions: "Show all" under a group adds the rest of its rows, and that group stays open from then on
const msOpen = new Set(), msRest = new Map();   // the opened groups; group → makes its other rows
function showWholeGroup(btn) {
  const box = btn.closest('.ms-group'), at = $$('.ms-who', box).length;
  btn.insertAdjacentHTML('beforebegin', msRest.get(btn.dataset.msMore)()); btn.remove();
  msOpen.add(btn.dataset.msMore);
  $$('.ms-who', box)[at]?.focus({ preventScroll: true });   // the button is gone: carry on from the first new row
}
function upcomingRow(x) {
  const { c, subs, next, left, step, pct, days, soon, known } = x, eta = etaText(days, soon, known);
  const approx = step > 1 ? `<span title="YouTube rounds counts, so this can be off by up to ${fmtN(step)}">~</span>` : '';
  // (phones: "9.99K · ~10 to go" under the name, and the date or "not growing" under the milestone)
  return `<div class="ms-row">${msWho(c, `${fmtSubs(subs)}<span class="ms-long"> subscribers</span><span class="ms-short"> · ${step > 1 ? '~' : ''}${left.toLocaleString('en-US')} to go</span>`)}
    <span class="ms-next">${msPill(next)}</span>
    <span class="ms-left" data-label="Remaining"><span>${approx}${left.toLocaleString('en-US')}</span></span>
    <span class="ms-prog" data-label="Progress"><span class="ms-bar-track"><i style="width:${Math.min(100, Math.max(2, pct * 100)).toFixed(1)}%"></i></span><span class="ms-pct">${Math.floor(pct * 100)}%</span></span>
    <span class="ms-eta${days == null ? ' none' : ''}" data-label="Estimate"${soon ? ' title="YouTube rounds counts down, so the real count may already be closer"' : ''}><span><b>${eta.main}</b><small>${eta.sub}</small></span></span></div>`;
}
function predictionRow(x) {
  const { c, subs, next, days, rate, soon } = x, eta = etaText(days, soon), perDay = Math.round(rate.perDay);
  return `<div class="ms-row ms-pred">${msWho(c, `${fmtSubs(subs)}<span class="ms-long"> now</span> · ${perDay ? '+' + fmtN(perDay) : 'less than 1'}/day<span class="ms-long"> (${rate.basis} average)</span>`)}
    <span class="ms-next">${msPill(next)}</span>
    <span class="ms-eta"><span><b>${eta.main}</b><small>${eta.sub}</small></span></span></div>`;
}

// Recently achieved: the first snapshot at or above each milestone. A creator who dips back under and
// passes it again isn't counted twice (only a new highest count can cross a milestone).
// The nightly job keeps the newest ones in a small file. The whole history (a big download) is only needed when that
// file is missing, or when someone's numbers were fetched by hand after it was made: they may have passed one since.
let msFile = null, msFileP = null;      // that file; false = it isn't there
const msNeedsHistory = () => msFile === false || (!!state.statsAt && state.creators.some((c) => c.addedAt && c.fetchedAt > state.statsAt));
function loadMilestones() {
  return msFileP || (msFileP = getJson(CONFIG.milestonesUrl).then((f) => { msFile = Array.isArray(f?.events) ? f : false; }).catch((e) => {
    msFileP = null;
    if (msFile) return;   // (a tab that's been open since yesterday) the older one will do
    if (e.reason === 'offline' || e.reason === 'timeout') return { failed: e };   // the bigger files wouldn't get through either
    msFile = false;
  }));
}
// Every milestone passed, newest first: from that file ({ since, events }), or worked out from the history ({ daily })
function passedMilestones(from) {
  const events = [], known = new Map();
  for (const [id, m, day] of from.events || []) { if (!known.has(id)) known.set(id, []); known.get(id).push([m, dayMs(day)]); }
  for (const c of state.creators) {
    if (!c.channelId || isGone(c)) continue;
    if (from.events) { for (const [m, t] of known.get(c.channelId) || []) events.push({ c, m, t }); continue; }
    let high = null;
    for (const [t, subs] of seriesFor(from, c, 'all')) {
      if (subs == null) continue;
      if (high != null && subs > high) for (const m of GDMilestones.crossed(high, subs, msOpts)) events.push({ c, m, t });
      if (high == null || subs > high) high = subs;
    }
  }
  events.sort((a, b) => b.t - a.t || b.m - a.m);
  return { events, since: from.events ? from.since : Object.keys(from.daily).sort()[0] || null };
}
let msRecentCache = null;
async function renderRecentMilestones() {
  const box = $('#ms-list'), note = $('#ms-note');
  if (!(msNeedsHistory() ? historyData : msFile)) { setHtml(box, '<div class="empty-note">Loading…</div>'); setHtml(note, ''); }
  let from = msNeedsHistory() ? null : await loadMilestones() || msFile;
  if (!from) from = await loadHistory();
  if (ms.t !== 'recent' || state.view !== 'milestones') return;
  if (from.failed) { setHtml(note, ''); setHtml(box, `<div class="empty-note">Couldn't load the history. ${esc(loadErrorText(from.failed))} <button type="button" class="btn sm" data-ms-retry>Try again</button></div>`); return; }
  if (msRecentCache?.v !== dataVersion || msRecentCache.from !== from) msRecentCache = { v: dataVersion, from, ...passedMilestones(from) };
  const list = msRecentCache.events.filter((e) => e.m >= ms.min).slice(0, 100);
  const { since } = msRecentCache, all = !since || since <= CONFIG.historyStart;     // the history: all of it so far, or its last 30 nights
  setHtml(note, `Milestones passed ${all ? `since the tracker's history began${since ? ` (${dayText(since)})` : ''}` : 'in the last 30 days'}, newest first. The date is the first nightly snapshot at or above the milestone.`);
  setHtml(box, list.length ? `<div class="ms-row ms-rec ms-headrow" aria-hidden="true"><span>Creator</span><span>Milestone</span><span>First recorded</span><span>Now</span><span></span></div>`
    + list.map(({ c, m, t }) => `<div class="ms-row ms-rec">${msWho(c, `${c.type === 'shorts' ? 'Shorts' : 'Longform'}<span class="ms-short"> · ${dayText(isoDay(t))}</span>`)}
      <span class="ms-next">${msPill(m)}</span>
      <span class="ms-date" data-label="First recorded">${dayText(isoDay(t))}</span>
      <span class="ms-now" data-label="Now">${fmtSubs(c.subscribers)}</span>
      <button type="button" class="btn sm ms-share" data-ms-share="${esc(creatorKey(c))}" data-m="${m}" aria-label="Share ${esc(c.name)} reaching ${fmtN(m)}"><span class="ms-long">Share</span><svg class="ms-short" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7"/><path d="m16 6-4-4-4 4"/><path d="M12 2v13"/></svg></button></div>`).join('')
    : `<div class="empty-note">${all ? 'Nobody has passed one yet since then.' : 'No milestones passed in the last 30 days.'}</div>`);
}
async function shareMilestone(key, m) {
  const c = findCreator(key); if (!c) return;
  const text = `${c.name} reached ${fmtN(m)} subscribers on YouTube! 🎉`, url = creatorLink(c);
  if (navigator.share && matchMedia('(hover: none)').matches) { try { await navigator.share({ title: text, text, url }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  if (await copyText(`${text} ${url}`)) toast('Copied. Paste it anywhere to share.', 'ok'); else toast("Couldn't copy. Open the creator and copy the address bar instead.", 'err');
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
  const more = e.target.closest('[data-ms-more]'); if (more) { showWholeGroup(more); return; }
  if (e.target.closest('[data-ms-retry]')) renderMilestones();
});
