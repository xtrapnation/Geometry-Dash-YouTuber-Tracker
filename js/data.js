// Loading and saving data: Firestore reads/writes, the nightly backup files, the local cache, and values worked out from the data (ranks, period readiness).
// Plain scripts that share one global scope, loaded in the order listed in index.html.
'use strict';

/* ═══════════════ FIRESTORE ═══════════════ */
function fromFs(v) {
  if (!v || 'nullValue' in v) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('booleanValue' in v) return v.booleanValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromFs);
  if ('mapValue' in v) {
    const o = {};
    for (const [k, x] of Object.entries(v.mapValue.fields || {})) o[k] = fromFs(x);
    return o;
  }
  return null;
}
function toFs(x) {
  if (x == null) return { nullValue: null };
  if (typeof x === 'boolean') return { booleanValue: x };
  if (typeof x === 'number') return Number.isInteger(x) ? { integerValue: String(x) } : { doubleValue: x };
  if (typeof x === 'string') return { stringValue: x };
  if (Array.isArray(x)) return { arrayValue: { values: x.map(toFs) } };
  const fields = {};
  for (const [k, v] of Object.entries(x)) if (!k.startsWith('_') && v !== undefined) fields[k] = toFs(v);
  return { mapValue: { fields } };
}

async function loadLive() {
  const doc = await getJson(FS_URL, { cache: 'no-store', timeout: 20000 });
  const creators = fromFs(doc.fields?.creators) || [];
  if (!creators.length) throw new Error('document has no creators');
  return { creators, updatedAt: doc.fields?.updatedAt?.timestampValue || null, updateTime: doc.updateTime };
}
async function loadBackup() {
  const j = await getJson(CONFIG.backupUrl, { timeout: 25000 }); // revalidates (ETag), so unchanged = no download
  if (!Array.isArray(j.creators) || !j.creators.length) throw new Error('empty backup');
  return { creators: j.creators, updatedAt: j.updatedAt || null, docUpdateTime: j.docUpdateTime || null };
}
const pacificDay = (t) => new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
// Since v1.5 Firestore holds the creator list + settings, and the nightly file holds the stats.
// Join them: a creator's stats come from the nightly file unless Firestore has newer ones
// (creators added or fetched by hand since the last nightly update).
function mergeStats(list, backup) {
  const byCh = new Map(), byId = new Map();
  for (const b of backup?.creators || []) { if (b.channelId) byCh.set(b.channelId, b); if (Number.isInteger(b.id)) byId.set(b.id, b); }
  const statsDay = backup?.updatedAt ? pacificDay(backup.updatedAt) : null;
  return list.map((c) => {
    const b = (c.channelId && byCh.get(c.channelId)) || ((x) => (x && x.url === c.url ? x : null))(byId.get(c.id));
    const o = { ...c };
    if (b && (b.fetchedAt || 0) >= (c.fetchedAt || 0)) {
      for (const k of STAT_FIELDS) if (b[k] !== undefined) o[k] = b[k];
      if (!o.channelId && b.channelId) o.channelId = b.channelId;
    }
    if (!o.avatar && b?.avatar) o.avatar = b.avatar;
    // a growth reset made after the nightly file was written hides that file's growth numbers
    if (statsDay) for (const [k, f] of [['subGrowthResetDay', 'subGrowth'], ['viewGrowthResetDay', 'viewGrowth']]) {
      if (o[k] && o[k] >= statsDay) for (const w of [1, 7, 28]) o[`${f}${w}d`] = null;
    }
    return o;
  });
}
// ~300 bytes: just the live document's version, to decide whether a faster copy is still current.
async function loadLiveVersion() {
  // a quick question, so a short limit: if Firestore is slow the nightly file is used instead
  const doc = await getJson(`${FS_URL}?mask.fieldPaths=updatedAt`, { cache: 'no-store', timeout: 8000 });
  return { updateTime: doc.updateTime, updatedAt: doc.fields?.updatedAt?.timestampValue || null };
}
function loadLocal() {
  try {
    const raw = JSON.parse(localStorage.getItem(CONFIG.localKey));
    const creators = Array.isArray(raw) ? raw : raw?.creators;
    if (Array.isArray(creators) && creators.length) return { creators, updatedAt: raw.updatedAt || null, docUpdateTime: raw.docUpdateTime || null, statsAt: raw.statsAt || null };
  } catch (e) {}
  return null;
}
function cacheLocal() {
  // only cache copies known to match the live database version, so the next visit can show it instantly
  if (!state.docUpdateTime) return;
  try { localStorage.setItem(CONFIG.localKey, JSON.stringify({ updatedAt: state.updatedAt, docUpdateTime: state.docUpdateTime, statsAt: state.statsAt, creators: state.creators.map(clean) })); } catch (e) {}
}
// Fields no longer stored (growth now comes from the nightly history), dropped to save space.
const DEAD_FIELDS = new Set(['prevSubscribers', 'prevTotalViews', 'prevFetchedAt', 'growth30', 'views30']);
function clean(c) {
  const o = {};
  for (const [k, v] of Object.entries(c)) if (!k.startsWith('_') && !DEAD_FIELDS.has(k) && !(k === 'sbUrl' && !v)) o[k] = v;
  if (o.avatar) o.avatar = packAvatar(o.avatar);
  return o;
}
// What goes into Firestore: the creator's settings. Avatars live in backups/avatars.json and stats in the
// nightly file; only stats newer than that file (new creators, ⟳ fetches) are saved, until the next night.
function dbClean(c, keepStats) {
  const o = clean(c);
  delete o.avatar;
  if (!keepStats || !keepStats.has(c.id)) for (const k of STAT_FIELDS) delete o[k];
  return o;
}
// Which creators' stats go into Firestore: ones newer than the nightly file. If that's a lot (after a full
// Fetch), only creators the nightly file doesn't have yet, so the document stays far below 1 MB.
async function statsToKeep() {
  if (!state.statsAt || !state.backupIds) {
    try { const b = await loadBackup(); state.statsAt = Date.parse(b.updatedAt) || null; state.backupIds = new Set(b.creators.map((c) => c.channelId).filter(Boolean)); } catch (e) {}
  }
  const since = state.statsAt || Date.now() - 20 * 3600e3;
  const fresh = state.creators.filter((c) => c.subscribers != null && (c.fetchedAt || 0) > since);
  if (fresh.length <= 300 || !state.backupIds) return { keep: new Set(fresh.map((c) => c.id)), trimmed: 0 };
  const keep = fresh.filter((c) => !c.channelId || !state.backupIds.has(c.channelId));
  return { keep: new Set(keep.map((c) => c.id)), trimmed: fresh.length - keep.length };
}
async function loadAvatars() {
  try { return await getJson(CONFIG.avatarsUrl); } catch (e) { return {}; } // pictures are optional: initials show instead
}

// Saves run one at a time. Each write carries the Firestore version we last saw, so if the daily
// auto-update (or another tab) saved in the meantime, the write is rejected instead of overwriting it.
// Then we pull the newer stats in, keep our own edits, and try once more.
let saveChain = Promise.resolve();
function persist() {
  cacheLocal();
  if (!state.token) { setSync('local'); return Promise.resolve(); }
  saveChain = saveChain.then(() => writeDoc(true)).catch((e) => console.error(e));
  return saveChain;
}
// Save the creator list to Firestore. The write only succeeds if the document hasn't changed since we read it
// (currentDocument.updateTime); if someone else saved first, their newer stats are merged in and it retries once.
async function writeDoc(retry) {
  if (!state.docUpdateTime) {
    toast("The live database didn't load, so changes can't be saved. Reload the page and try again.", 'err');
    setSync('error');
    return;
  }
  setSync('syncing');
  const { keep, trimmed } = await statsToKeep();
  if (trimmed && !state.trimToastShown) { state.trimToastShown = true; toast(`Saved. The ${trimmed.toLocaleString()} refreshed stats show for you now and for everyone after tonight's update.`, 'ok'); }
  // "Updated … ago" means "when the stats were last refreshed", so edits (adding, renaming,
  // deleting creators) leave it alone. Only a full Fetch sets state.updatedAt to now.
  const qs = new URLSearchParams();
  qs.append('updateMask.fieldPaths', 'creators');
  if (state.updatedAt) qs.append('updateMask.fieldPaths', 'updatedAt');
  qs.append('currentDocument.updateTime', state.docUpdateTime);
  const fields = { creators: toFs(state.creators.map((c) => dbClean(c, keep))) };
  if (state.updatedAt) fields.updatedAt = { timestampValue: state.updatedAt };
  const res = await fetch(`${FS_URL}?${qs}`, {
    method: 'PATCH',
    headers: { Authorization: 'Bearer ' + state.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields }),
  });
  if (res.ok) {
    const doc = await res.json();
    state.docUpdateTime = doc.updateTime;
    setSync('synced');
    renderUpdated();
    cacheLocal();
    return;
  }
  const err = await res.json().catch(() => ({}));
  const status = err.error?.status || '';
  if (retry && (status === 'FAILED_PRECONDITION' || res.status === 409 || res.status === 412)) {
    const latest = await loadLive();
    mergeNewerStats(latest.creators);
    state.docUpdateTime = latest.updateTime;
    if (latest.updatedAt && (!state.updatedAt || latest.updatedAt > state.updatedAt)) state.updatedAt = latest.updatedAt;
    afterDataChange();
    return writeDoc(false);
  }
  setSync('error');
  if (res.status === 401) {
    state.token = null;
    setAdmin(false);
    toast('Your sign-in expired. Sign in again and redo your last change.', 'err');
  } else {
    toast('Cloud save failed: ' + (err.error?.message || 'HTTP ' + res.status), 'err');
  }
}
// Keep our edits (names, URLs, adds, deletes) but take any stats the server has that are newer than ours.
function mergeNewerStats(server) {
  const byId = new Map(server.map((s) => [s.id, s]));
  for (const c of state.creators) {
    const s = byId.get(c.id);
    if (!s) continue;
    // names / upload statuses the nightly job updated, unless they were edited in this tab
    if (!state.touched.has(c.id) && s.url === c.url) for (const f of ['name', 'uploading', 'uploadingMode', 'nameLocked']) if (s[f] !== undefined) c[f] = s[f];
    if ((s.fetchedAt || 0) <= (c.fetchedAt || 0)) continue;
    for (const f of STAT_FIELDS) if (s[f] !== undefined) c[f] = s[f];
    if (s.url === c.url && s.channelId) c.channelId = s.channelId;
  }
}

/* ═══════════════ DERIVED DATA ═══════════════ */
function afterDataChange() {
  dataVersion++;
  const ranked = state.creators.filter((c) => c.subscribers != null).sort((a, b) => b.subscribers - a.subscribers || (b.totalViews || 0) - (a.totalViews || 0) || a.id - b.id);
  state.creators.forEach((c) => (c._rank = null));
  ranked.forEach((c, i) => (c._rank = i + 1));
  creatorIndex = null;
  computeRankDeltas();
  renderCounts();
  renderKpis();
  renderMovers();
  renderLangFilter();
  renderPeriodNote();
  render();
  if (state.view === 'milestones') renderMilestones();
  else if (state.view === 'rankings') renderRankings();
}
// The creator count in the header subtitle (rounded down: "2,000+") and the search box ("Search 2,043 creators…")
function renderCounts() {
  const n = state.creators.length;
  if (!n) return;
  $('#brand-count').textContent = n >= 100 ? `${(Math.floor(n / 100) * 100).toLocaleString()}+` : n.toLocaleString();
  $('#search').placeholder = `Search ${n.toLocaleString()} creators…`;
}
// ── Rank movement over the chosen period ──
// Compared only among creators that have growth for the period (so newly added channels don't make
// everyone else look like they dropped). Ties broken by views, like the rank itself.
function computeRankDeltas() {
  const sub = (c) => c[`subGrowth${winKey()}d`], view = (c) => c[`viewGrowth${winKey()}d`];
  const old = state.creators.filter((c) => c.subscribers != null && sub(c) != null);
  const order = (s, v) => [...old].sort((a, b) => s(b) - s(a) || v(b) - v(a) || a.id - b.id);
  const now = order((c) => c.subscribers, (c) => c.totalViews || 0);
  const before = order((c) => c.subscribers - sub(c), (c) => (c.totalViews || 0) - (view(c) || 0));
  state.creators.forEach((c) => (c._rankDelta = null));
  now.forEach((c, i) => (c._rNow = i));
  before.forEach((c, i) => (c._rankDelta = i - c._rNow));
}
const rankDeltaHtml = (c) => (c._rankDelta ? `<span class="rk-d ${c._rankDelta > 0 ? 'up' : 'down'}" title="${c._rankDelta > 0 ? 'Up' : 'Down'} ${Math.abs(c._rankDelta)} place${Math.abs(c._rankDelta) === 1 ? '' : 's'} in the last ${winLabel()}">${c._rankDelta > 0 ? '▲' : '▼'}${Math.abs(c._rankDelta)}</span>` : '');
const rankCellHtml = (c) => { const r = c._rank; return `<span class="rank${r && r <= 3 ? ' r' + r : ''}">${r ?? '—'}</span>${rankDeltaHtml(c)}`; };
// Creator pages: #c=<channel id> (or #c=<tracker id> for creators without one yet)
const creatorKey = (c) => c.channelId || String(c.id);
// same rule as the nightly job's page names: c/<handle>, or c/<channel id> for unusual handles
const pageSlug = (c) => { const m = /youtube\.com\/@([^/?#\s]+)/i.exec(c.url || ''); let h = ''; try { h = m ? decodeURIComponent(m[1]).toLowerCase() : ''; } catch (e) {} return /^[a-z0-9][a-z0-9._-]{0,59}$/.test(h) ? h : c.channelId || null; };
let creatorIndex = null;
function findCreator(key) {
  if (!creatorIndex) { creatorIndex = new Map(); for (const c of state.creators) { creatorIndex.set(String(c.id), c); if (c.channelId) creatorIndex.set(c.channelId, c); } }
  return creatorIndex.get(String(key)) || null;
}

// ── "This period fills in on …" banner ──
const periodReady = (w) => state.creators.some((c) => c[`subGrowth${w}d`] != null || c[`viewGrowth${w}d`] != null)
  || (w === 1 && state.creators.some((c) => c.prevSubscribers != null));
function periodReadyDate(w) {
  // the nightly update runs at midnight Pacific; it needs a snapshot from w days earlier
  const t = Date.parse(CONFIG.historyStart + 'T12:00:00Z') + w * 864e5;
  return new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/Los_Angeles' });
}
function renderPeriodNote() {
  $$('.win-pick [data-win]').forEach((b) => {
    const w = Number(b.dataset.win);
    const soon = !!state.source && !periodReady(w);
    b.classList.toggle('soon', soon);
    b.title = soon ? `${winLabel(w)} growth starts showing on ${periodReadyDate(w)}` : '';
  });
  const note = $('#period-note');
  const w = winKey();
  if (!state.source || periodReady(w)) { note.hidden = true; return; }
  const daysHave = Math.max(0, Math.floor((Date.now() - Date.parse(CONFIG.historyStart + 'T08:00:00Z')) / 864e5));
  const due = periodReadyDate(w);
  const overdue = daysHave >= w;
  const name = w === 7 ? '7-day' : w === 28 ? '28-day' : '24-hour';
  note.innerHTML = `
    <span class="pn-ico"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg></span>
    <span>${overdue
      ? `<b>${name} growth</b> should appear after the next nightly update (midnight Pacific).`
      : `<b>${name} growth starts filling in on ${due}.</b> It needs ${w} days of daily snapshots, which are saved every night at midnight Pacific. Until then, growth shows "—" for this period.`}</span>
    ${overdue ? '' : `<span class="pn-meter"><span><i style="width:${Math.min(100, (daysHave / w) * 100)}%"></i></span>${Math.min(daysHave, w)} of ${w} days</span>`}
    <button class="btn sm" type="button" data-win-switch="1">Show 24h</button>`;
  note.hidden = false;
}

// Growth colours are per day of the selected period, so a 7-day gain needs 7× the 24h gain for the same colour.
const growthTier = (d, base) => tier(d, base * winKey());
