// Owner-only tools: sign-in, review queue, visitors window, editing, fetching from YouTube and raw JSON.
// Plain scripts that share one global scope, loaded in the order listed in index.html.
'use strict';

/* ═══════════════ ADMIN: AUTH ═══════════════ */
function setAdmin(on) {
  state.isOwner = on;
  document.body.classList.toggle('is-admin', on);
  const b = $('#auth-btn');
  b.textContent = on ? 'Sign out' : 'Sign in';
  if (on) { refreshReviewBadge().catch(() => {}); try { localStorage.setItem('gd-notrack', '1'); } catch (e) {} excludeThisBrowser().catch(() => {}); }
}
// Signing in stops this browser being counted from then on. This also puts the browser's anonymous id on the
// `exclude` list in tracker/analytics, so the nightly tally drops the visits it made before you signed in
// (from the last 3 days, which are still being settled) and leaves it out of the visitor lists.
async function excludeThisBrowser() {
  const vid = localStorage.getItem('gd-vid');
  if (!vid || localStorage.getItem('gd-excl') === vid) return;
  const url = `${FS_ROOT}/tracker/analytics`;
  const r = await ownerFetch(`${url}?mask.fieldPaths=exclude`);
  if (!r.ok && r.status !== 404) return;
  const cur = r.ok ? ((await r.json()).fields?.exclude?.arrayValue?.values || []).map((x) => x.stringValue).filter(Boolean) : [];
  if (!cur.includes(vid)) {
    const list = [...cur, vid].slice(-50).map((x) => ({ stringValue: x }));
    const w = await ownerFetch(`${url}?updateMask.fieldPaths=exclude`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: { exclude: { arrayValue: { values: list } } } }) });
    if (!w.ok) return;
  }
  localStorage.setItem('gd-excl', vid);
}
// Google's sign-in script (~90 KB) is only needed by the owner, so it loads after the page is ready.
let gsiP = null;
function loadGsi() {
  return gsiP || (gsiP = new Promise((res, rej) => {
    const sc = Object.assign(document.createElement('script'), { src: 'https://accounts.google.com/gsi/client', async: true, onload: res, onerror: () => { gsiP = null; rej(); } });
    document.head.appendChild(sc);
  }));
}
function signIn() {
  if (!window.google?.accounts?.oauth2) { loadGsi().catch(() => {}); toast('Google sign-in is still loading, try again in a second.'); return; }
  google.accounts.oauth2.initTokenClient({
    client_id: CONFIG.clientId,
    scope: 'openid email profile https://www.googleapis.com/auth/datastore',
    callback: async (resp) => {
      if (resp.error) { toast('Sign-in failed: ' + resp.error, 'err'); return; }
      state.token = resp.access_token;
      try {
        const info = await (await fetch('https://www.googleapis.com/oauth2/v3/userinfo', { headers: { Authorization: 'Bearer ' + state.token } })).json();
        const owner = CONFIG.owners.includes(info.sub);
        setAdmin(owner);
        if (!owner) { toast(`Signed in as ${info.name || info.email}, but this account isn't an owner.`, 'err'); return; }
        // Start editing from the freshest copy, so a tab that's been open a while can't save stale stats.
        try {
          const [latest, b] = await Promise.all([loadLive(), loadBackup().catch(() => null)]);
          if (b) { state.statsAt = Date.parse(b.updatedAt) || null; state.backupIds = new Set(b.creators.map((x) => x.channelId).filter(Boolean)); }
          const keepAv = new Map(state.creators.filter((x) => x.avatar).map((x) => [x.id, x.avatar]));
          const merged = mergeStats(latest.creators, b).map((x) => (x.avatar || !keepAv.has(x.id) ? x : { ...x, avatar: keepAv.get(x.id) }));
          setData({ ...latest, creators: merged }, 'live');
        } catch (e) {}
        toast('Signed in. Admin tools are on.', 'ok');
      } catch (e) {
        toast('Could not verify your account: ' + e.message, 'err');
      }
    },
  }).requestAccessToken();
}
function signOut() {
  state.token = null;
  setAdmin(false);
  setSync(state.source === 'live' ? 'synced' : 'local');
}
function requireOwner() {
  if (state.isOwner && state.token) return true;
  toast('Sign in as an owner first.', 'err');
  return false;
}

/* ═══════════════ ADMIN: REVIEW (new channels + automatic changes) ═══════════════ */
const rev = { cands: [], pending: [], changes: [], dismissed: new Set(), drift: [] };
const ownerFetch = (url, opt = {}) => fetch(url, { ...opt, headers: { ...(opt.headers || {}), Authorization: 'Bearer ' + state.token } });
// one request at a time, and reuse the result for 30 seconds (opening the panel again shows it at once)
let revLoadedAt = 0, revInFlight = null;
function loadReviewData(force = false) {
  if (!force && revInFlight) return revInFlight;
  if (!force && revLoadedAt && Date.now() - revLoadedAt < 30e3) return Promise.resolve(rev);
  revInFlight = fetchReviewData().then((r) => { revLoadedAt = Date.now(); return r; }).finally(() => { revInFlight = null; });
  return revInFlight;
}
async function fetchReviewData() {
  const pub = (u, empty) => fetch(u, { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : empty)).catch(() => empty);
  const [cands, changes, drift, dis, pend] = await Promise.all([
    pub(CONFIG.candidatesUrl, { candidates: [] }),
    pub(CONFIG.changesUrl, { changes: [] }),
    pub(CONFIG.driftUrl, { flagged: [] }),
    ownerFetch(`${FS_URL}?mask.fieldPaths=reviewDismissed`).then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
    ownerFetch(`${FS_ROOT}/suggestions?pageSize=300`).then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
  ]);
  rev.dismissed = new Set(fromFs(dis.fields?.reviewDismissed) || []);
  rev.cands = (cands.candidates || []).filter((c) => !rev.dismissed.has(c.channelId || c.key) && !(c.channelId && findCreator(c.channelId)) && !(c.url && c.channelId && trackedBy(c.url)));
  rev.pending = (pend.documents || []).map((d) => ({ name: d.name, at: d.createTime, ...fromFs({ mapValue: { fields: d.fields || {} } }) })).filter((x) => !trackedBy(x.url || ''));
  rev.changes = changes.changes || [];
  rev.drift = (drift.flagged || []).filter((x) => findCreator(x.channelId) && !rev.dismissed.has('drift:' + x.channelId) && findCreator(x.channelId).uploading !== 'no');
  return rev;
}
async function refreshReviewBadge() {
  if (!state.isOwner) return;
  await loadReviewData();
  const n = reviewCount();
  const b = $('#review-badge'); b.textContent = n; b.hidden = !n;
}
const reviewCount = () => rev.cands.length + rev.pending.length + rev.drift.length + state.creators.filter(isGone).length;
async function openReview() {
  if (!requireOwner()) return;
  $('#rev-msg').textContent = '';
  $('#dlg-review').showModal();
  // show what we already have straight away, then bring it up to date
  if (revLoadedAt) renderReview();
  else $('#rev-body').innerHTML = '<div class="chart-msg" style="position:static;padding:30px">Loading…</div>';
  await loadReviewData();
  if ($('#dlg-review').open) renderReview();
}
const uplSelect = (v) => `<select data-f="uploading" aria-label="Upload status"><option value="auto"${v === 'auto' ? ' selected' : ''}>Automatic</option>${['yes', 'rare', 'no'].map((k) => `<option value="${k}">${UPLOAD[k]}</option>`).join('')}</select>`;
function renderReview() {
  const b = $('#review-badge'); const n = reviewCount(); b.textContent = n; b.hidden = !n;
  const cand = rev.cands.map((c) => {
    const key = c.channelId || c.key;
    if (!c.channelId) return `<div class="rev-row" data-key="${esc(key)}"><input type="checkbox" data-pick aria-label="Select"><span class="av-ph">?</span>
      <div class="rev-info"><a href="${esc(safeUrl(c.url))}" target="_blank" rel="noopener">${esc(c.url)}</a><span class="src visitor">Suggested</span><span class="src low">Not found</span>
      <div class="rev-why">${esc(c.problem || '')}${c.note ? ` · “${esc(c.note)}”` : ''}</div></div><div></div></div>`;
    return `<div class="rev-row" data-key="${esc(key)}"><input type="checkbox" data-pick aria-label="Select ${esc(c.name)}">${avatarHtml(c)}
      <div class="rev-info"><a href="${esc(safeUrl(c.url))}" target="_blank" rel="noopener">${esc(c.name)}</a><span class="src ${c.source === 'visitor' ? 'visitor' : 'search'}">${c.source === 'visitor' ? 'Suggested' : 'Found by search'}</span>${c.looksGD === false ? '<span class="src low">Not mostly GD</span>' : ''}
        <div class="rev-why"><b>${fmtSubs(c.subs)}</b> subs · GD: <b>${c.gdViews}%</b> of views, <b>${c.gdUploads}%</b> of uploads${c.sample?.[0] ? ` · ${esc(c.sample[0])}` : ''}</div>
        ${c.note ? `<div class="rev-why">“${esc(c.note)}”</div>` : ''}${c.looksGD === false && c.nonGd?.[0] ? `<div class="rev-why">Biggest non-GD: ${esc(c.nonGd[0])}</div>` : ''}</div>
      <div class="rev-sets"><select data-f="type" aria-label="Type"><option value="regular"${c.type !== 'shorts' ? ' selected' : ''}>Longform</option><option value="shorts"${c.type === 'shorts' ? ' selected' : ''}>Shorts</option></select>
        <input data-f="language" list="lang-list" value="${esc(c.language || 'English')}" aria-label="Language">${uplSelect('auto')}</div></div>`;
  }).join('');
  const pend = rev.pending.map((p) => `<div class="rev-change"><span class="what"><a href="${esc(safeUrl(p.url))}" target="_blank" rel="noopener">${esc(p.url)}</a>${p.note ? ` · “${esc(p.note)}”` : ''}</span><span class="day">${timeAgo(p.at)}</span><button class="btn sm" type="button" data-del-sugg="${esc(p.name)}">Dismiss</button></div>`).join('');
  const changes = rev.changes.slice(0, 80).map((x, i) => {
    const c = x.channelId && findCreator(x.channelId);
    const undoable = c && (x.kind === 'name' ? c.name === x.to : x.kind === 'uploading' ? c.uploading === x.to : false);
    const what = x.kind === 'name' ? `Renamed <b>${esc(x.from)}</b> → <b>${esc(x.to)}</b>`
      : x.kind === 'gone' ? `<b>${esc(c?.name || x.name || '')}</b>: YouTube can't find this channel any more`
      : x.kind === 'back' ? `<b>${esc(c?.name || x.name || '')}</b>: back on YouTube`
      : `<b>${esc(c?.name || x.name || '')}</b>: ${UPLOAD[x.from] || '—'} → <b>${UPLOAD[x.to] || x.to}</b>`;
    return `<div class="rev-change"><span class="what">${what}</span><span class="day">${new Date(x.day + 'T12:00:00Z').toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span>${undoable ? `<button class="btn sm" type="button" data-undo="${i}" title="${x.kind === 'name' ? 'Change the name back and keep it' : 'Change it back and set it by hand from now on'}">Undo</button>` : ''}</div>`;
  }).join('');
  const gone = state.creators.filter(isGone).map((c) => `<div class="rev-change"><span class="what"><a href="${esc(safeUrl(c.url))}" target="_blank" rel="noopener"><b>${esc(c.name)}</b></a> · not found since ${goneDate(c)} · ${fmtSubs(c.subscribers)} subs</span><button class="btn sm" type="button" data-remove="${c.id}">Remove</button></div>`).join('');
  const drift = rev.drift.map((x) => { const c = findCreator(x.channelId);
    return `<div class="rev-change drift"><span class="what"><a href="${esc(safeUrl(c.url))}" target="_blank" rel="noopener"><b>${esc(c.name)}</b></a> · GD: <b>${x.gdUploads}%</b> of recent uploads, <b>${x.gdViews}%</b> of views${x.nonGd?.[0] ? `<small>Biggest recent: ${esc(x.nonGd[0])}</small>` : ''}</span>
      <button class="btn sm" type="button" data-drift-stop="${c.id}" title="Keep them on the list, marked as no longer uploading GD">Stopped GD</button>
      <button class="btn sm" type="button" data-remove="${c.id}">Remove</button>
      <button class="btn sm ghost" type="button" data-drift-keep="${esc(x.channelId)}" title="They're fine, don't flag them again">Keep</button></div>`; }).join('');
  $('#rev-body').innerHTML = `
    ${gone ? `<div class="rev-sec">YouTube can't find these channels (${state.creators.filter(isGone).length})</div>${gone}` : ''}
    ${drift ? `<div class="rev-sec">May not be GD any more (${rev.drift.length})</div>${drift}` : ''}
    <div class="rev-sec">New channels (${rev.cands.length})${rev.cands.length ? '<button class="btn sm" type="button" id="rev-all">Select the GD ones</button>' : ''}</div>
    ${cand || '<div class="rev-empty">Nothing waiting. The nightly update checks visitor suggestions, and searches YouTube for new GD channels once a week.</div>'}
    ${rev.pending.length ? `<div class="rev-sec">Suggested by visitors, checked tonight (${rev.pending.length})</div>${pend}` : ''}
    <div class="rev-sec">Changed automatically, last 30 days (${rev.changes.length})</div>
    ${changes || '<div class="rev-empty">No automatic changes yet.</div>'}`;
  updateReviewButtons();
}
function updateReviewButtons() {
  const n = $$('#rev-body [data-pick]:checked').length;
  $('#rev-add').textContent = n ? `Add ${n} selected` : 'Add selected';
  $('#rev-add').disabled = !n; $('#rev-dismiss').disabled = !n;
}
async function reviewAdd() {
  if (!requireOwner()) return;
  let next = Math.max(0, ...state.creators.map((c) => c.id || 0)) + 1;
  const added = [];
  for (const row of $$('#rev-body .rev-row')) {
    if (!$('[data-pick]', row).checked) continue;
    const c = rev.cands.find((x) => (x.channelId || x.key) === row.dataset.key);
    if (!c || !c.channelId || findCreator(c.channelId) || trackedBy(c.url)) continue;
    const upl = $('[data-f="uploading"]', row).value;
    const o = {
      id: next++, name: c.name, url: c.url, type: $('[data-f="type"]', row).value, language: $('[data-f="language"]', row).value.trim() || 'English',
      uploading: upl === 'auto' ? c.uploading : upl, uploadingMode: upl === 'auto' ? 'auto' : 'manual', channelId: c.channelId,
      subscribers: c.subs ?? null, totalViews: c.views ?? null, videoCount: c.videoCount ?? null, avatar: c.avatar || null,
      fetchedAt: Math.max(Date.parse(c.checkedAt) || 0, (state.statsAt || 0) + 1),
    };
    state.creators.push(o); state.touched.add(o.id); added.push(o.name);
  }
  if (!added.length) return;
  rev.cands = rev.cands.filter((x) => !(x.channelId && findCreatorAfterAdd(x.channelId)));
  afterDataChange();
  await persist();
  $('#rev-msg').className = 'msg left ok'; $('#rev-msg').textContent = `✓ Added ${added.length}: ${added.slice(0, 3).join(', ')}${added.length > 3 ? '…' : ''}`;
  renderReview();
}
const findCreatorAfterAdd = (id) => state.creators.some((c) => c.channelId === id);
// Dismissed channels never come back from the search. Saved in tracker/data → reviewDismissed.
async function reviewDismiss() {
  if (!requireOwner()) return;
  const keys = $$('#rev-body .rev-row').filter((r) => $('[data-pick]', r).checked).map((r) => r.dataset.key);
  if (!keys.length) return;
  await addDismissed(keys);
  rev.cands = rev.cands.filter((c) => !rev.dismissed.has(c.channelId || c.key));
  $('#rev-msg').className = 'msg left ok'; $('#rev-msg').textContent = `✓ Dismissed ${keys.length}`;
  renderReview();
}
async function addDismissed(keys) {
  saveChain = saveChain.then(async () => {
    const cur = await ownerFetch(`${FS_URL}?mask.fieldPaths=reviewDismissed`).then((r) => r.json());
    const set = new Set([...(fromFs(cur.fields?.reviewDismissed) || []), ...keys]);
    const qs = new URLSearchParams({ 'updateMask.fieldPaths': 'reviewDismissed', 'currentDocument.updateTime': cur.updateTime });
    const res = await ownerFetch(`${FS_URL}?${qs}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: { reviewDismissed: toFs([...set]) } }) });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const doc = await res.json();
    if (state.docUpdateTime === cur.updateTime) state.docUpdateTime = doc.updateTime;   // nothing else changed in between
    rev.dismissed = set;
  }).catch((e) => toast('Couldn\'t save the dismissed channels: ' + e.message, 'err'));
  await saveChain;
}
async function reviewUndo(i) {
  const x = rev.changes[i]; const c = x && findCreator(x.channelId);
  if (!c || !requireOwner()) return;
  if (x.kind === 'name') { c.name = x.from; c.nameLocked = true; }
  else { c.uploading = x.from; c.uploadingMode = 'manual'; }
  state.touched.add(c.id);
  afterDataChange();
  await persist();
  toast(x.kind === 'name' ? `Renamed back to ${x.from} and locked the name.` : `${c.name} is back to ${UPLOAD[x.from]} (set by hand now).`, 'ok');
  renderReview();
}
async function removeCreator(id) {
  const c = state.creators.find((x) => x.id === id);
  if (!c || !requireOwner() || !confirm(`Remove ${c.name} from the tracker?`)) return;
  state.creators = state.creators.filter((x) => x.id !== id);
  rev.drift = rev.drift.filter((x) => x.channelId !== c.channelId);
  afterDataChange();
  await persist();
  toast(`Removed ${c.name}.`, 'ok');
  renderReview();
}
async function driftStop(id) {
  const c = state.creators.find((x) => x.id === id);
  if (!c || !requireOwner()) return;
  c.uploading = 'no'; c.uploadingMode = 'manual'; state.touched.add(c.id);
  rev.drift = rev.drift.filter((x) => x.channelId !== c.channelId);
  afterDataChange();
  await persist();
  toast(`${c.name} is now marked as stopped (set by hand).`, 'ok');
  renderReview();
}
async function driftKeep(channelId) {
  if (!requireOwner()) return;
  await addDismissed(['drift:' + channelId]);
  rev.drift = rev.drift.filter((x) => x.channelId !== channelId);
  renderReview();
}
async function deleteSuggestion(name) {
  if (!requireOwner()) return;
  const res = await ownerFetch(`https://firestore.googleapis.com/v1/${name}`, { method: 'DELETE' }).catch(() => null);
  if (!res?.ok) { toast('Couldn\'t remove that suggestion.', 'err'); return; }
  rev.pending = rev.pending.filter((p) => p.name !== name);
  renderReview();
}

/* ═══════════════ ADMIN: VISITORS WINDOW ═══════════════ */
const vis = { A: null, range: 30 };
const fmtTime = (sec) => { sec = Math.round(sec || 0); if (sec < 60) return sec + 's'; const m = Math.floor(sec / 60); if (m < 60) return m + 'm' + (sec % 60 && m < 10 ? ' ' + (sec % 60) + 's' : ''); const h = Math.floor(m / 60); return h + 'h' + (m % 60 ? ' ' + (m % 60) + 'm' : ''); };
// the analytics doc is big, so it is kept for a minute; reopening the window in that time shows it at once
let visAnalyticsAt = 0;
async function openVisitors() {
  if (!requireOwner()) return;
  $('#dlg-visitors').showModal();
  const fresh = vis.A !== undefined && vis.A !== null && Date.now() - visAnalyticsAt < 60e3;
  if (!fresh) {
    if (!vis.A) $('#vis-body').innerHTML = '<div class="chart-msg" style="position:static;padding:30px">Loading…</div>';
    try {
      const r = await ownerFetch(`${FS_ROOT}/tracker/analytics`);
      if (r.status === 404) { vis.A = null; }
      else if (!r.ok) throw new Error('HTTP ' + r.status);
      else {
        const doc = await r.json();
        vis.A = JSON.parse(doc.fields?.json?.stringValue || 'null');
        vis.excl = new Set((doc.fields?.exclude?.arrayValue?.values || []).map((x) => x.stringValue));
        const mine = localStorage.getItem('gd-vid'); if (mine) vis.excl.add(mine);
        if (vis.A) {     // hide your own browsers now, without waiting for the nightly tally
          for (const k of Object.keys(vis.A.visitors || {})) if (vis.excl.has(k)) delete vis.A.visitors[k];
          for (const [k, x] of Object.entries(vis.A.raw || {})) if (vis.excl.has(x[0])) delete vis.A.raw[k];
        }
      }
      visAnalyticsAt = Date.now();
    } catch (e) { $('#vis-body').innerHTML = `<div class="rev-empty">Couldn't load the visitor numbers: ${esc(e.message)}</div>`; return; }
  }
  renderVisitors();
  // "on the site now" and today's visits: the last values stay on screen while the new ones load
  loadLiveVisits().then(() => { if ($('#dlg-visitors').open) renderVisitors(); }).catch(() => {});
}
// Visit records not added up yet (the count runs every 30 minutes). Each open tab sends one when the visit
// starts and every 5 minutes while it's in use, so a record from the last 6 minutes means someone is on the site.
async function loadLiveVisits() {
  const docs = []; let pageToken = '';
  do {
    const r = await ownerFetch(`${FS_ROOT}/visits?pageSize=300&mask.fieldPaths=v&mask.fieldPaths=s&mask.fieldPaths=t&mask.fieldPaths=nw${pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : ''}`);
    if (!r.ok) return;
    const j = await r.json();
    docs.push(...(j.documents || []));
    pageToken = j.nextPageToken || '';
  } while (pageToken && docs.length < 3000);
  const excl = vis.excl || new Set(), now = Date.now();
  const mine = docs.filter((d) => !excl.has(d.fields?.v?.stringValue));
  vis.live = {
    now: new Set(mine.filter((d) => now - Date.parse(d.createTime) < 6 * 60e3).map((d) => d.fields.v.stringValue)).size,
    pending: new Set(mine.map((d) => d.fields?.s?.stringValue)).size,
    visits: {},       // visitId -> [visitor, start, new], for visits not added up yet
  };
  for (const d of mine) {
    const f = d.fields || {}, sid = f.s?.stringValue, t = Number(f.t?.integerValue);
    if (!sid || !t) continue;
    const o = vis.live.visits[sid];
    vis.live.visits[sid] = [f.v.stringValue, o ? Math.min(o[1], t) : t, !!f.nw?.booleanValue || !!o?.[2]];
  }
}
// hours are stored in Pacific time; show them in the viewer's own time
function pacificToLocalShift() {
  const now = new Date();
  const pac = new Date(now.toLocaleString('en-US', { timeZone: 'America/Los_Angeles' }));
  const loc = new Date(now.toLocaleString('en-US'));
  return Math.round((loc - pac) / 36e5);
}
// ── Hour by hour: one day at a time (your time), or the typical day over the chosen range ──
const pacificHourOf = (t) => Number(new Date(t).toLocaleString('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', hourCycle: 'h23' }));
// [visits, visitors, new visitors] for the hour starting at hs, or null if there's no record of it
function visHour(A, hs, visits) {
  const settleBefore = pacificDay(Date.parse(A.updatedAt || Date.now()) - 3 * 864e5);
  if (pacificDay(hs) >= settleBefore) {           // still settling: count from each visit (exact, includes visits not added up yet)
    const he = hs + 36e5, p = new Set(), w = new Set(); let n = 0;
    for (const [v, t, nw] of visits) if (t >= hs && t < he) { n++; p.add(v); if (nw) w.add(v); }
    return [n, p.size, w.size];
  }
  const h = A.hourly?.[Math.floor(hs / 36e5)];
  if (h) return h;
  const d = A.days?.[pacificDay(hs)];             // older than the hourly record: visits only, from the day totals
  if (d?.hours) return [d.hours[pacificHourOf(hs)] || 0, null, null];
  return null;
}
function visDayStart(back) { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - back); return d.getTime(); }
function visHourlyHtml(A, typical) {
  const day = vis.day ?? 0, now = Date.now();
  const btns = [...Array(7).keys()].map((b) => [b, b === 0 ? 'Today' : b === 1 ? 'Yesterday' : new Date(visDayStart(b)).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' })]);
  btns.push(['typ', 'Typical day']);
  const seg = `<div class="seg" id="vis-days">${btns.map(([b, l]) => `<button data-d="${b}" class="${String(day) === String(b) ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  let rows, title, sub, dayPeople = null;
  if (day === 'typ') {
    rows = typical.map((n) => ({ v: n, p: null, w: null, fut: false }));
    title = 'Typical day'; sub = `all visits per hour, ${vis.range === 'all' ? 'all time' : 'last ' + vis.range + ' days'} added together · your time`;
  } else {
    const start = visDayStart(day);
    const all = new Map(Object.entries(A.raw || {}).map(([sid, r]) => [sid, [r[0], r[1], r[4]]]));
    for (const [sid, r] of Object.entries(vis.live?.visits || {})) if (!all.has(sid)) all.set(sid, r);
    const visits = [...all.values()];
    rows = [...Array(24).keys()].map((i) => {
      const hs = start + i * 36e5;            // (a daylight-saving day is off by an hour; good enough here)
      if (hs > now) return { fut: true };
      const h = visHour(A, hs, visits);
      return h ? { v: h[0], p: h[1], w: h[2], now: now < hs + 36e5 } : { none: true };
    });
    // different visitors over the whole day: exact when every hour of it is still made of single visits
    const settleBefore = pacificDay(Date.parse(A.updatedAt || now) - 3 * 864e5);
    if (pacificDay(start) >= settleBefore) dayPeople = new Set(visits.filter(([, t]) => t >= start && t < start + 864e5).map(([v]) => v)).size;
    const d = new Date(start);
    title = day === 0 ? 'Today' : day === 1 ? 'Yesterday' : d.toLocaleDateString(undefined, { weekday: 'long' });
    sub = d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }) + ' · your time';
  }
  const known = rows.filter((r) => r.v != null);
  const tot = (k) => known.reduce((a, r) => a + (r[k] || 0), 0);
  const hasP = known.some((r) => r.p != null);
  const max = Math.max(4, ...known.map((r) => r.v));
  const step = max <= 8 ? 2 : max <= 20 ? 5 : max <= 50 ? 10 : Math.ceil(max / 5 / 10) * 10;
  const top = Math.ceil(max / step) * step;
  const W = 1000, H = 300, x = (i) => ((i + 0.5) / 24) * W, y = (n) => H - (n / top) * H;
  // one path per run of known hours (gaps where there's no record)
  const runs = (key) => { const out = []; let cur = []; rows.forEach((r, i) => { if (r[key] != null) cur.push([x(i), y(r[key])]); else if (cur.length) { out.push(cur); cur = []; } }); if (cur.length) out.push(cur); return out; };
  const line = (pts) => 'M' + pts.map(([a, b]) => `${a.toFixed(1)},${b.toFixed(1)}`).join('L');
  const area = (pts) => `${line(pts)}L${pts[pts.length - 1][0].toFixed(1)},${H}L${pts[0][0].toFixed(1)},${H}Z`;
  const firstFut = rows.findIndex((r) => r.fut);
  const futX = firstFut < 0 ? null : (firstFut / 24) * W;
  const hl = (h) => new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: 'numeric' });
  const grid = [...Array(top / step + 1).keys()].map((k) => k * step);
  const svg = `<svg class="vh-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
      ${grid.map((g) => `<line x1="0" x2="${W}" y1="${y(g)}" y2="${y(g)}" class="vh-grid"/>`).join('')}
      ${futX != null ? `<rect x="${futX}" y="0" width="${W - futX}" height="${H}" class="vh-fut"/>` : ''}
      ${runs('v').map((r) => `<path d="${area(r)}" class="vh-area"/><path d="${line(r)}" class="vh-line v"/>`).join('')}
      ${hasP ? runs('p').map((r) => `<path d="${line(r)}" class="vh-line p"/>`).join('') : ''}
      ${hasP ? runs('w').map((r) => `<path d="${line(r)}" class="vh-line w"/>`).join('') : ''}
    </svg>`;
  const dots = rows.map((r, i) => r.v == null ? '' : `<i class="vh-dot${r.now ? ' now' : ''}" style="left:${(x(i) / W) * 100}%;top:${(y(r.v) / H) * 100}%"></i>`).join('');
  const cols = rows.map((r, i) => {
    const tip = r.fut ? `${hl(i)}: hasn't happened yet` : r.none ? `${hl(i)}: no record` : `${hl(i)}${r.now ? ' (so far)' : ''}: ${r.v} visit${r.v === 1 ? '' : 's'}${r.p != null ? ` · ${r.p} visitor${r.p === 1 ? '' : 's'} · ${r.w} new` : ''}`;
    return `<span title="${tip}"></span>`;
  }).join('');
  const busiest = known.length ? rows.reduce((b, r, i) => (r.v != null && r.v > (rows[b]?.v ?? -1) ? i : b), 0) : -1;
  const legend = `<span class="vh-leg"><i class="v"></i>Visits${hasP ? '<i class="p"></i>Visitors<i class="w"></i>New visitors' : ''}</span>`;
  const sum = known.length
    ? `<div class="vh-sum"><div><b>${tot('v').toLocaleString()}</b><span>visits</span></div>${dayPeople != null ? `<div><b>${dayPeople.toLocaleString()}</b><span>different visitors</span></div>` : ''}${hasP && day !== 'typ' ? `<div><b>${tot('w').toLocaleString()}</b><span>new visitors</span></div>` : ''}${known.some((r) => r.v) ? `<div><b>${hl(busiest)}</b><span>busiest hour</span></div>` : ''}</div>`
    : '';
  return visCard(title, sub, `
    <div class="vh-top">${seg}${legend}</div>
    ${sum}
    <div class="vh-chart">
      <div class="vh-y">${grid.slice().reverse().map((g) => `<span>${g}</span>`).join('')}</div>
      <div class="vh-plot">${svg}${dots}${futX != null ? `<div class="vh-futlbl" style="left:${(futX / W) * 100}%">later today</div>` : ''}<div class="vh-cols">${cols}</div>
        ${!known.length ? '<div class="vh-empty">No visits recorded for this day</div>' : ''}</div>
    </div>
    <div class="vh-x">${[0, 3, 6, 9, 12, 15, 18, 21].map((h) => `<span style="left:${(x(h) / W) * 100}%">${hl(h)}</span>`).join('')}</div>`);
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('#vis-days button'); if (!b || !vis.A) return;
  vis.day = b.dataset.d === 'typ' ? 'typ' : Number(b.dataset.d);
  $('#vis-hourly').innerHTML = visHourlyHtml(vis.A, vis.typical);
});
// while the window is open, refresh "on the site now" and today's hours every minute
setInterval(() => {
  if (!$('#dlg-visitors')?.open || !vis.A || !state.isOwner || document.visibilityState !== 'visible') return;
  loadLiveVisits().then(() => {
    const el = $('#vis-live'); if (el) el.innerHTML = visLiveHtml();
    if ((vis.day ?? 0) === 0 && $('#vis-hourly')) $('#vis-hourly').innerHTML = visHourlyHtml(vis.A, vis.typical);
  }).catch(() => {});
}, 60e3);
const visLiveHtml = () => (vis.live ? `<b class="${vis.live.now ? 'on' : ''}"><i></i>${vis.live.now.toLocaleString()} on the site now</b>${vis.live.pending ? ` · ${vis.live.pending.toLocaleString()} visit${vis.live.pending === 1 ? '' : 's'} not added up yet` : ''} · ` : '') + `Updated ${timeAgo(vis.A.updatedAt)} · added up every 30 minutes`;
// Visitors window layout: groups (big heading) hold cards (one chart or list each, with their own title)
const visGroup = (title, sub, inner) => `<section class="vis-group"><h3 class="vis-gh">${title}${sub ? `<span>${sub}</span>` : ''}</h3>${inner}</section>`;
const visCard = (title, sub, inner, cls = '') => `<div class="vis-card ${cls}"><div class="vis-ch"><h4>${title}</h4>${sub ? `<span>${sub}</span>` : ''}</div>${inner}</div>`;
let visPeople = [], visPeopleFor = null;
function peopleOf(A) {
  const ppl = new Map(Object.entries(A.visitors || {}).map(([id, p]) => [id, { id, first: p[0], last: p[1], visits: p[2], sec: p[3], days: p[4], seen: new Set([p[1]]) }]));
  for (const [v, t, sec] of Object.values(A.raw || {})) {
    const day = pacificDay(t);
    const p = ppl.get(v) || { id: v, first: day, last: day, visits: 0, sec: 0, days: 0, seen: new Set() };
    if (!p.seen.has(day)) { p.seen.add(day); p.days++; }
    if (day < p.first) p.first = day;
    if (day > p.last) p.last = day;
    p.visits++; p.sec += sec;
    ppl.set(v, p);
  }
  return [...ppl.values()];
}
function renderVisitors() {
  const A = vis.A, body = $('#vis-body');
  if (!A || !Object.keys(A.days || {}).length) {
    body.innerHTML = `<div class="rev-empty">No visitor numbers yet. Counting starts once the <b>visits</b> rule is added in Firebase (see HOW-TO-UPLOAD.md), and the first totals appear the morning after.</div>`;
    return;
  }
  const today = pacificDay(Date.now());
  const dayBefore = (n) => pacificDay(Date.now() - n * 864e5);
  // everyone: settled visitors + visits from the last 3 days (worked out once per loaded dataset, not per redraw)
  if (visPeopleFor !== A) { visPeople = peopleOf(A); visPeopleFor = A; }
  const people = visPeople;
  const activeSince = (n) => people.filter((p) => p.last >= dayBefore(n - 1)).length;
  const days = Object.entries(A.days).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const inRange = vis.range === 'all' ? days : days.filter(([d]) => d >= dayBefore(vis.range - 1));
  const last7 = days.filter(([d]) => d >= dayBefore(6)).map(([, d]) => d);
  const visits7 = last7.reduce((a, d) => a + d.visits, 0), sec7 = last7.reduce((a, d) => a + d.seconds, 0);
  const week = people.filter((p) => p.last >= dayBefore(6));
  const returning = week.length ? week.filter((p) => p.visits > 1 || p.first < dayBefore(6)).length / week.length : 0;
  const tile = (l, v, s = '') => `<div class="cr-stat"><div class="l">${l}</div><div class="v">${v}</div>${s ? `<div class="s">${s}</div>` : ''}</div>`;
  const todayRow = A.days[dayBefore(1)];      // yesterday: the last full day (the nightly tally runs just after midnight)
  // hours (viewer's time) over the chosen range
  const shift = pacificToLocalShift();
  const hours = Array(24).fill(0);
  for (const [, d] of inRange) (d.hours || []).forEach((n, h) => { hours[((h + shift) % 24 + 24) % 24] += n; });
  const hMax = Math.max(1, ...hours);
  const hLabel = (h) => new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: 'numeric' });
  // how much people use it
  const bucket = (list, edges, get) => edges.map(([lo, hi, label]) => [label, list.filter((p) => get(p) >= lo && get(p) <= hi).length]);
  const rangePeople = vis.range === 'all' ? people : people.filter((p) => p.last >= dayBefore(vis.range - 1));
  const bv = bucket(rangePeople, [[1, 1, '1 visit'], [2, 3, '2–3 visits'], [4, 9, '4–9 visits'], [10, 29, '10–29 visits'], [30, 1e9, '30+ visits']], (p) => p.visits);
  const bt = bucket(rangePeople, [[0, 59, 'under 1 min'], [60, 299, '1–5 min'], [300, 1799, '5–30 min'], [1800, 7199, '30 min–2 h'], [7200, 1e12, '2 h+']], (p) => p.sec);
  const bars = (rows) => { const m = Math.max(1, ...rows.map((r) => r[1])); return rows.map(([l, n]) => `<div class="vis-b"><span>${l}</span><span class="track"><i style="width:${(n / m) * 100}%"></i></span><b>${n.toLocaleString()}</b></div>`).join(''); };
  const top = [...rangePeople].sort((a, b) => b.sec - a.sec).slice(0, 15);
  const detail = visitDetailHtml(inRange.map(([, x]) => x), bars);
  const recent = recentVisitsHtml(A);
  const d = (x) => new Date(x + 'T12:00:00Z').toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const legend = `<i class="dot" style="background:var(--accent)"></i>Visitors <i class="dot" style="background:var(--gold)"></i>Visits`;
  const rangeTxt = vis.range === 'all' ? 'all time' : 'last ' + vis.range + ' days';
  body.innerHTML = `
    <div class="vis-bar"><div class="seg" id="vis-range">${[[30, '30 days'], [90, '90 days'], ['all', 'All time']].map(([r, l]) => `<button data-r="${r}" class="${vis.range === r ? 'on' : ''}">${l}</button>`).join('')}</div>
      <span class="vis-live" id="vis-live">${visLiveHtml()}</span></div>
    ${visGroup('Overview', '', `
      <div class="vis-kpis">
        ${tile('Yesterday', (todayRow?.visitors ?? 0).toLocaleString(), `visitors · ${(todayRow?.visits ?? 0).toLocaleString()} visits`)}
        ${tile('Last 7 days', activeSince(7).toLocaleString(), 'different visitors')}
        ${tile('Last 30 days', activeSince(30).toLocaleString(), 'different visitors')}
        ${tile('Visits, 7 days', visits7.toLocaleString(), `${(visits7 / Math.max(1, activeSince(7))).toFixed(1)} per visitor`)}
        ${tile('Average visit', fmtTime(visits7 ? sec7 / visits7 : 0), 'active time, 7 days')}
        ${tile('Came back', Math.round(returning * 100) + '%', 'of this week\'s visitors')}
      </div>
      ${visCard('Activity per day', legend, '<div class="chart" id="vis-chart" style="height:240px"></div>')}`)}
    ${visGroup('When and how much', rangeTxt, `
      <div id="vis-hourly">${visHourlyHtml(A, (vis.typical = hours))}</div>
      <div class="vis-cols">
        ${visCard('Visits per person', '', `<div class="vis-buckets">${bars(bv)}</div>`)}
        ${visCard('Time spent per person', '', `<div class="vis-buckets">${bars(bt)}</div>`)}
      </div>`)}
    ${detail}
    ${visGroup('Visitors', 'anonymous ids, no personal data', `
      ${recent}
      ${visCard('Most active visitors', 'by total time', `<div class="vis-tblwrap"><table class="vis-table"><thead><tr><th>Visitor</th><th>Visits</th><th>Days active</th><th>Total time</th><th class="opt">Per visit</th><th class="opt">First seen</th><th>Last seen</th></tr></thead>
        <tbody>${top.map((p) => `<tr><td><code>#${esc(p.id.slice(0, 6))}</code></td><td>${p.visits}</td><td>${p.days}</td><td>${fmtTime(p.sec)}</td><td class="opt">${fmtTime(p.sec / Math.max(1, p.visits))}</td><td class="opt">${d(p.first)}</td><td>${d(p.last)}</td></tr>`).join('')}</tbody></table></div>`)}`)}
    <div class="vis-note"><b>Your own visits aren't counted.</b> Any browser you sign in on is left out, including its visits from before you signed in.
      On a phone or browser where you don't sign in, open the site once with <code>?me</code> at the end: <code>${esc(location.origin + location.pathname)}?me</code>${vis.excl?.size ? `<br>${vis.excl.size} of your browser${vis.excl.size === 1 ? ' is' : 's are'} left out.` : ''}</div>`;
  drawChart($('#vis-chart'), [
    { name: 'Visitors', color: 'var(--accent)', pts: inRange.map(([day, x]) => [dayMs(day), x.visitors]) },
    { name: 'Visits', color: 'var(--gold)', pts: inRange.map(([day, x]) => [dayMs(day), x.visits]) },
  ], fmtN, false, { zero: true });
}

// Where visitors come from, what they use and who they look at (visits recorded since this detail was added)
const VIS_SRC = { direct: 'Direct / bookmark', google: 'Google', bing: 'Bing', duckduckgo: 'DuckDuckGo', yahoo: 'Yahoo', yandex: 'Yandex', youtube: 'YouTube',
  reddit: 'Reddit', discord: 'Discord', x: 'X / Twitter', github: 'GitHub', chatgpt: 'ChatGPT', perplexity: 'Perplexity', tiktok: 'TikTok',
  facebook: 'Facebook', instagram: 'Instagram', gdbrowser: 'GDBrowser', 'creator page': 'A creator page on this site' };
const VIS_LAND = { creators: 'Creators list', creator: 'A creator (shared link)', rankings: 'Rankings', uploads: 'Top uploads', compare: 'Compare',
  milestones: 'Milestones', favourites: 'Favourites' };
const VIS_TABS = { creators: 'Creators', rankings: 'Rankings', uploads: 'Top uploads', compare: 'Compare', milestones: 'Milestones', favourites: 'Favourites' };
function visitDetailHtml(rows, bars) {
  const sum = (k) => rows.reduce((a, d) => a + (d[k] || 0), 0);
  const merge = (k) => { const m = {}; for (const d of rows) for (const [n, c] of Object.entries(d[k] || {})) m[n] = (m[n] || 0) + c; return Object.entries(m).sort((a, b) => b[1] - a[1]); };
  const visits = sum('detailed');
  if (!visits) return `${visGroup('Traffic', '', '')}<div class="rev-empty">Sources, pages, tabs, creators viewed, languages and regions are recorded for visits from now on (once the updated <b>visits</b> rule is published in Firebase). They show up here the morning after.</div>`;
  const pct = (n) => Math.round((n / visits) * 100) + '%';
  const list = (entries, label, max = 10) => { const r = entries.slice(0, max).map(([k, n]) => [label(k), n]); return r.length ? bars(r) : '<div class="empty-note">Nothing yet</div>'; };
  let langName = (c) => c; try { const dn = new Intl.DisplayNames(undefined, { type: 'language' }); langName = (c) => { try { return dn.of(c) || c; } catch (e) { return c; } }; } catch (e) {}
  const tzName = (z) => { const parts = z.split('/'); return parts.length > 1 ? `${parts[parts.length - 1].replace(/_/g, ' ')} (${parts[0]})` : z; };
  const byId = new Map(state.creators.map((c) => [c.channelId, c]));
  const cre = merge('cre').slice(0, 15);
  const lens = [0, 1, 2, 3, 4].map((i) => rows.reduce((a, d) => a + (d.lengths?.[i] || 0), 0));
  const tile = (l, v, sub) => `<div class="cr-stat"><div class="l">${l}</div><div class="v">${v}</div><div class="s">${sub}</div></div>`;
  const card = (t, sub, inner) => visCard(t, sub, `<div class="vis-buckets">${inner}</div>`);
  return `
    ${visGroup('Traffic', `${visits.toLocaleString()} visit${visits === 1 ? '' : 's'} with detail in this range`, `
      <div class="vis-cols">
        ${card('Where they come from', 'referring site or ?ref= tag', list(merge('src'), (k) => esc(VIS_SRC[k] || k)))}
        ${card('First page', 'where the visit started', list(merge('land'), (k) => esc(VIS_LAND[k] || k)))}
      </div>`)}
    ${visGroup('What visitors do', '', `
      <div class="vis-kpis four">
        ${tile('Creators opened', (sum('opened') / visits).toFixed(1), 'per visit')}
        ${tile('Searches', (sum('searches') / visits).toFixed(1), 'per visit')}
        ${tile('Left in under 10 s', pct(lens[0]), 'of visits')}
        ${tile('Stayed 5 min+', pct(lens[3] + lens[4]), 'of visits')}
      </div>
      <div class="vis-cols">
        ${card('Tabs used', 'share of visits', list(merge('tabs').map(([k, n]) => [k, n]), (k) => esc(VIS_TABS[k] || k)).replace(/<b>(\d[\d,]*)<\/b>/g, (m, n) => `<b>${pct(Number(n.replace(/,/g, '')))}</b>`))}
        ${card('Visit length', '', bars([['under 10 s', lens[0]], ['10 s–1 min', lens[1]], ['1–5 min', lens[2]], ['5–30 min', lens[3]], ['30 min+', lens[4]]]))}
      </div>
      ${visCard('Most viewed creators', 'creator windows opened, once per visit', `<div class="vis-buckets vis-cre">${cre.length ? bars(cre.map(([id, n]) => { const c = byId.get(id); return [c ? `<a href="#c=${esc(id)}" data-vis-cr>${esc(c.name)}</a>` : `<code>${esc(id.slice(0, 10))}…</code>`, n]; })) : '<div class="empty-note">No creators opened yet</div>'}</div>`)}`)}
    ${visGroup('Audience', '', `
      <div class="vis-cols">
        ${card('Languages', 'browser setting', list(merge('lang'), (k) => esc(langName(k))))}
        ${card('Regions', 'from the time zone, no location', list(merge('tz'), (k) => esc(tzName(k))))}
      </div>`)}`;
}

// Every visit from the last 3 days (kept that long before being added into the totals), newest first.
// Start time is exact; "active" is time the tab was in front and being used, so it isn't an exact leave time.
function recentVisitsHtml(A) {
  const rows = Object.values(A.raw || {}).sort((a, b) => b[1] - a[1]);
  if (!rows.length) return '';
  const byId = new Map(state.creators.map((c) => [c.channelId, c]));
  const when = (t) => new Date(t).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const tabs = (tb) => Object.entries(VISIT_TABS).filter(([, bit]) => tb & bit).map(([k]) => VIS_TABS[k]).join(', ');
  const cres = (cv) => (cv || []).map((id) => byId.get(id)).filter(Boolean).map((c) => `<a href="#c=${esc(c.channelId)}" data-vis-cr>${esc(c.name)}</a>`).join(', ');
  const tr = ([v, t, sec, mob, nw, x]) => `<tr><td>${when(t)}</td><td>${fmtTime(sec)}</td><td><code>#${esc(v.slice(0, 6))}</code>${nw ? ' <span class="vis-new">new</span>' : ''}</td>
    <td class="opt">${mob ? 'Phone' : 'Desktop'}</td><td>${x ? esc(VIS_SRC[x.r] || x.r) : '–'}</td><td class="opt">${x ? esc(VIS_LAND[x.l] || x.l) : '–'}</td>
    <td class="opt vis-wrap">${x ? esc(tabs(x.tb)) || '–' : '–'}</td><td class="vis-wrap">${x ? (x.co ? `${x.co}${x.cv?.length ? ': ' + cres(x.cv) : ''}` : '0') : '–'}</td><td class="opt">${x?.se ? x.se : x ? '0' : '–'}</td></tr>`;
  const SHOW = 50;
  return `
    <div class="vis-card"><div class="vis-ch"><h4>Recent visits</h4><span>last 3 days · your time · active = tab in front and in use</span></div>
    <div class="vis-recent"><table class="vis-table"><thead><tr><th>Started</th><th>Active</th><th>Visitor</th><th class="opt">Device</th><th>From</th><th class="opt">First page</th><th class="opt">Tabs</th><th>Creators opened</th><th class="opt">Searches</th></tr></thead>
      <tbody>${rows.slice(0, SHOW).map(tr).join('')}</tbody>
      ${rows.length > SHOW ? `<tbody class="vis-more" hidden>${rows.slice(SHOW).map(tr).join('')}</tbody>` : ''}</table></div>
    ${rows.length > SHOW ? `<button class="btn sm" type="button" id="vis-more-btn">Show all ${rows.length.toLocaleString()} visits</button>` : ''}</div>`;
}

/* ═══════════════ ADMIN: EDIT ═══════════════ */
function openEdit(id) {
  const c = id == null ? null : state.creators.find((x) => x.id === id);
  state.editId = c ? c.id : null;
  $('#edit-title').textContent = c ? 'Edit creator' : 'Add creator';
  $('#e-name').value = c?.name || '';
  $('#e-url').value = c?.url || '';
  $('#e-type').value = c?.type || 'regular';
  const mode = c ? (c.uploadingMode || (c.uploading === 'no' ? 'manual' : 'auto')) : 'auto';
  $('#e-upl').value = mode === 'auto' ? 'auto' : (c?.uploading || 'yes');
  $('#e-lock').checked = !!c?.nameLocked;
  $('#e-lock-row').style.display = c ? '' : 'none';
  $('#e-name').dataset.orig = c?.name || '';
  $('#e-lang').value = c?.language || 'English';
  $('#e-subs').value = c?.subscribers ?? '';
  $('#e-delete').style.display = c ? '' : 'none';
  $('#dlg-edit').showModal();
  $('#e-name').focus();
}
async function saveEdit() {
  if (!requireOwner()) return;
  const name = $('#e-name').value.trim();
  if (!name) { $('#e-name').focus(); return; }
  const subsRaw = $('#e-subs').value;
  const upl = $('#e-upl').value;
  const cur = state.editId != null ? state.creators.find((c) => c.id === state.editId) : null;
  const fields = {
    name,
    url: $('#e-url').value.trim(),
    type: $('#e-type').value,
    uploading: upl === 'auto' ? autoUploadingFor(cur) : upl,
    uploadingMode: upl === 'auto' ? 'auto' : 'manual',
    language: $('#e-lang').value.trim() || 'English',
    subscribers: subsRaw === '' ? null : Math.round(Number(subsRaw)),
  };
  let target;
  if (state.editId != null) {
    target = state.creators.find((c) => c.id === state.editId);
    if (!target) return;
    if (target.url !== fields.url) target.channelId = '';
    Object.assign(target, fields, { nameLocked: $('#e-lock').checked });
    if (!target.nameLocked) delete target.nameLocked;
  } else {
    // same channel already on the list (matched by its @handle or UC… id, whatever the name)
    const same = trackedBy(fields.url);
    if (same) { toast(`That channel is already on the list as "${same.name}".`, 'err'); return; }
    if (state.creators.some((c) => c.name.toLowerCase() === name.toLowerCase()) && !confirm(`There's already a creator called "${name}". Add another anyway?`)) return;
    const id = Math.max(0, ...state.creators.map((c) => c.id || 0)) + 1;
    target = { id, ...fields, totalViews: null, avatar: null, fetchedAt: null, channelId: '' };
    state.creators.push(target);
  }
  state.touched.add(target.id);
  $('#dlg-edit').close();
  afterDataChange();
  await persist();
  toast(`Saved ${name}.`, 'ok');
  if (target.url && !target.fetchedAt) fetchOne(target.id);
}
// same rule as the nightly job: nothing for a year → stopped, 3+ uploads in 120 days and one in the last 60 → active
function autoUploadingFor(c) {
  if (!c || c.lastUploadAt == null || c.uploads120d == null) return c?.uploading || 'yes';
  const age = (Date.now() - c.lastUploadAt) / 864e5;
  return age > 365 ? 'no' : age <= 60 && c.uploads120d >= 3 ? 'yes' : 'rare';
}
async function deleteEdit() {
  if (!requireOwner()) return;
  const c = state.creators.find((x) => x.id === state.editId);
  if (!c || !confirm(`Remove ${c.name} from the tracker?`)) return;
  state.creators = state.creators.filter((x) => x.id !== c.id);
  $('#dlg-edit').close();
  afterDataChange();
  await persist();
  toast(`Removed ${c.name}.`, 'ok');
}

/* ═══════════════ ADMIN: YOUTUBE FETCH ═══════════════ */
function parseUrl(url) {
  const u = (url || '').replace(/\/+$/, '');
  const mh = u.match(/youtube\.com\/@([^/?#]+)/);
  if (mh) { let h = mh[1]; try { h = decodeURIComponent(h); } catch (e) {} return { handle: h }; }
  const mc = u.match(/youtube\.com\/channel\/(UC[^/?#]+)/);
  return mc ? { channelId: mc[1] } : null;
}
async function ytGet(path) {
  const res = await fetch(`${YT}/${path}&key=${ytKey()}`);
  const j = await res.json();
  if (j.error) { ytKeyCheck(j.error.message); throw new Error(j.error.message); }
  return j;
}
async function channelIdFor(c) {
  if (c.channelId) return c.channelId;
  const p = parseUrl(c.url);
  if (!p) return null;
  if (p.channelId) return (c.channelId = p.channelId);
  const j = await ytGet(`channels?part=id&forHandle=${encodeURIComponent(p.handle)}`);
  return (c.channelId = j.items?.[0]?.id || '') || null;
}
async function statsFor(ids) {
  const out = {};
  for (let i = 0; i < ids.length && !state.stopFetch; i += 50) {
    const j = await ytGet(`channels?part=statistics,snippet&maxResults=50&id=${ids.slice(i, i + 50).join(',')}`);
    for (const it of j.items || []) {
      const subs = parseInt(it.statistics?.subscriberCount), views = parseInt(it.statistics?.viewCount);
      const vids = parseInt(it.statistics?.videoCount);
      out[it.id] = {
        subscribers: isNaN(subs) ? null : subs,
        totalViews: isNaN(views) ? null : views,
        videoCount: isNaN(vids) ? null : vids,
        avatar: it.snippet?.thumbnails?.medium?.url || it.snippet?.thumbnails?.default?.url || null,
      };
    }
    setFetch(`Fetching stats… ${Math.min(i + 50, ids.length)} / ${ids.length}`, 0.3 + 0.2 * Math.min(1, (i + 50) / ids.length));
  }
  return out;
}
// Count a channel's uploads in the last 1/7/28 days from its "uploads" playlist (1 quota unit per page of 50).
async function recentUploads(channelId, now) {
  const cutoff = now - 28 * 86400000;
  const times = [];
  let pageToken = '', capped = false;
  for (let page = 0; page < RECENT_PAGES; page++) {
    const res = await fetch(`${YT}/playlistItems?part=contentDetails&maxResults=50&playlistId=UU${channelId.slice(2)}${pageToken ? '&pageToken=' + pageToken : ''}&key=${ytKey()}`);
    const j = await res.json();
    if (j.error) {
      if (res.status === 404) break;            // channel has no uploads playlist (no videos)
      ytKeyCheck(j.error.message);
      throw new Error(j.error.message);
    }
    const items = j.items || [];
    for (const it of items) {
      const t = Date.parse(it.contentDetails?.videoPublishedAt);
      if (!isNaN(t) && t >= cutoff) times.push(t);
    }
    const oldest = Date.parse(items[items.length - 1]?.contentDetails?.videoPublishedAt);
    if (!j.nextPageToken || isNaN(oldest) || oldest < cutoff) break;
    pageToken = j.nextPageToken;
    if (page === RECENT_PAGES - 1) capped = true;
  }
  const within = (days) => times.filter((t) => t >= now - days * 86400000).length;
  return { uploads1d: within(1), uploads7d: within(7), uploads28d: within(28), uploadsCapped: capped };
}
// Growth is computed nightly from history by the GitHub Action; a manual fetch only refreshes the numbers.
function applyStats(c, s, now) {
  if (s.subscribers != null) c.subscribers = s.subscribers;
  if (s.totalViews != null) c.totalViews = s.totalViews;
  if (s.avatar) c.avatar = s.avatar;
  if (s.videoCount != null) c.videoCount = s.videoCount;
  if (s.recent) Object.assign(c, s.recent);
  c.fetchedAt = now;
}
function setFetch(msg, frac) {
  $('#fetch-msg').textContent = msg;
  $('#fetch-fill').style.width = Math.round(frac * 100) + '%';
}
async function fetchAll() {
  if (!requireOwner() || state.fetching) return;
  state.fetching = true; state.stopFetch = false;
  $('#fetch-btn').disabled = true;
  $('#fetch-bar').classList.add('show');
  try {
    const need = state.creators.filter((c) => !c.channelId && parseUrl(c.url));
    for (let i = 0; i < need.length && !state.stopFetch; i += 10) {
      await Promise.all(need.slice(i, i + 10).map((c) => channelIdFor(c).catch(() => null)));
      setFetch(`Looking up channel IDs… ${Math.min(i + 10, need.length)} / ${need.length}`, 0.3 * Math.min(1, (i + 10) / need.length));
      await sleep(120);
    }
    const ids = [...new Set(state.creators.map((c) => c.channelId).filter(Boolean))];
    const stats = await statsFor(ids);
    const now = Date.now();
    const statIds = Object.keys(stats);
    for (let i = 0; i < statIds.length && !state.stopFetch; i += 10) {
      await Promise.all(statIds.slice(i, i + 10).map(async (id) => {
        try { stats[id].recent = await recentUploads(id, now); } catch (e) {}
      }));
      setFetch(`Counting recent uploads… ${Math.min(i + 10, statIds.length)} / ${statIds.length}`, 0.5 + 0.45 * Math.min(1, (i + 10) / statIds.length));
    }
    let ok = 0;
    for (const c of state.creators) if (c.channelId && stats[c.channelId]) { applyStats(c, stats[c.channelId], now); ok++; }
    if (ok) { state.updatedAt = new Date().toISOString(); afterDataChange(); await persist(); }
    const missing = state.creators.length - ok;
    setFetch(state.stopFetch ? `Stopped. Saved ${ok} channels.` : `Done. Updated ${ok} channels${missing ? `, ${missing} not found` : ''}.`, 1);
  } catch (e) {
    setFetch('Fetch failed: ' + e.message, 1);
    toast('Fetch failed: ' + e.message, 'err');
  } finally {
    state.fetching = false;
    $('#fetch-btn').disabled = false;
    setTimeout(() => $('#fetch-bar').classList.remove('show'), 4000);
  }
}
async function fetchOne(id) {
  if (!requireOwner()) return;
  const c = state.creators.find((x) => x.id === id);
  const btn = $(`#tbody tr[data-id="${id}"] [data-act="fetch"]`);
  btn?.classList.add('spin');
  try {
    const cid = await channelIdFor(c);
    if (!cid) throw new Error(`couldn't find ${c.name}'s channel from its URL`);
    const s = (await statsFor([cid]))[cid];
    if (!s) throw new Error(`YouTube returned nothing for ${c.name}`);
    const now = Date.now();
    try { s.recent = await recentUploads(cid, now); } catch (e) {}
    applyStats(c, s, now);
    afterDataChange();
    flashRow(id);
    await persist();
  } catch (e) {
    toast('Fetch failed: ' + e.message, 'err');
    btn?.classList.remove('spin');
  }
}
async function nullify(kind, id) {
  if (!requireOwner()) return;
  const list = id == null ? state.creators : state.creators.filter((c) => c.id === id);
  if (id == null && !confirm(`Reset ${kind === 'subs' ? 'sub' : 'view'} growth for ALL creators? Growth starts counting again from today: 24h comes back tomorrow, 7d in a week, 28d in four weeks.`)) return;
  // Clear what's shown now (all periods + the old fallback) AND save today as a reset point,
  // so the nightly job ignores history before today for this channel and the value can't come back.
  const field = kind === 'subs' ? 'subGrowth' : 'viewGrowth';
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
  for (const c of list) {
    for (const w of [1, 7, 28]) c[`${field}${w}d`] = null;
    c[`${field}ResetDay`] = today;
    if (kind === 'subs') c.prevSubscribers = null; else c.prevTotalViews = null;
    if (c.prevSubscribers == null && c.prevTotalViews == null) c.prevFetchedAt = null;
  }
  afterDataChange();
  await persist();
}

/* ═══════════════ ADMIN: RAW JSON ═══════════════ */
function openManage() {
  $('#json').value = JSON.stringify(state.creators.map(clean), null, 2);
  $('#json-msg').textContent = '';
  $('#dlg-manage').showModal();
}
async function applyJson() {
  if (!requireOwner()) return;
  const msg = $('#json-msg');
  let list;
  try {
    list = JSON.parse($('#json').value);
    if (!Array.isArray(list)) throw new Error('must be a JSON array');
    if (list.some((c) => !c || typeof c.name !== 'string' || !c.name.trim())) throw new Error('every creator needs a name');
  } catch (e) {
    msg.className = 'msg left err'; msg.textContent = '✗ ' + e.message; return;
  }
  const before = state.creators.length;
  if (list.length < before * 0.9 && !confirm(`This replaces ${before} creators with ${list.length}. That removes ${before - list.length}. Continue?`)) return;
  let next = Math.max(0, ...list.map((c) => (Number.isInteger(c.id) ? c.id : 0))) + 1;
  const seen = new Set();
  state.creators = list.map((c) => {
    const o = { ...c };
    if (!Number.isInteger(o.id) || seen.has(o.id)) o.id = next++;
    seen.add(o.id);
    return o;
  });
  afterDataChange();
  await persist();
  msg.className = 'msg left ok'; msg.textContent = `✓ Saved ${state.creators.length} creators`;
  setTimeout(() => $('#dlg-manage').close(), 900);
}
function downloadJson() {
  const blob = new Blob([JSON.stringify({ updatedAt: state.updatedAt, creators: state.creators.map(clean) }, null, 2)], { type: 'application/json' });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `gd-tracker-${new Date().toISOString().slice(0, 10)}.json` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
