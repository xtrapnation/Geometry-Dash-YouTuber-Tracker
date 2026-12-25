// Loading data: from Firestore, the nightly files and the copy kept in this browser, and values worked out from the data (ranks, period readiness).
// Saving is in admin.js: only the owner needs that.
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

async function loadLive() {
  // e.gone = the database did answer, but there's no list in it: {} without the document, { updateTime } when it's empty.
  // Only then can the owner put a list back (restoreList in admin.js). No answer says nothing about the list.
  const doc = await getJson(FS_URL, { cache: 'no-store', timeout: 20000 }).catch((e) => { throw e.status === 404 ? Object.assign(e, { gone: {} }) : e; });
  const creators = fromFs(doc.fields?.creators) || [];
  if (!creators.length) throw Object.assign(new Error('document has no creators'), doc.updateTime ? { gone: { updateTime: doc.updateTime } } : {});
  return { creators, updatedAt: doc.fields?.updatedAt?.timestampValue || null, updateTime: doc.updateTime };
}
async function loadBackup() {
  const j = await getJson(CONFIG.backupUrl, { timeout: 25000 }); // revalidates (ETag), so unchanged = no download
  if (!Array.isArray(j.creators) || !j.creators.length) throw new Error('empty backup');
  return { creators: j.creators, updatedAt: j.updatedAt || null, docUpdateTime: j.docUpdateTime || null };
}
// The same list as loadBackup() in its packed form, about a third of the download. Most profile pictures aren't in
// it (loadPictures gets those a moment later). If anything is wrong with it, the full file is used instead.
async function loadNightly() {
  try {
    const j = await getJson(CONFIG.listUrl, { timeout: 25000 });
    const creators = GDPack.unpack(j.list, j.pics);
    if (!creators.length) throw new Error('empty list');
    return { creators, updatedAt: j.updatedAt || null, docUpdateTime: j.docUpdateTime || null, packed: true };
  } catch (e) {
    if (e.reason) throw e;               // offline or too slow: the bigger file won't do better
    console.warn('Packed list not used:', e.message);
    return loadBackup();
  }
}
const pacificDay = (t) => new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
// Since v1.5 Firestore holds the creator list + settings, and the nightly file holds the stats.
// Join them: a creator's stats come from the nightly file unless Firestore has newer ones
// (creators added or fetched by hand since the last nightly update).
// (backup can also be the list that's on screen or this browser's copy: then statsAt says how old its stats are)
function mergeStats(list, backup) {
  const byCh = new Map(), byId = new Map();
  for (const b of backup?.creators || []) { if (b.channelId) byCh.set(b.channelId, b); if (Number.isInteger(b.id)) byId.set(b.id, b); }
  const made = backup?.statsAt || backup?.updatedAt, statsDay = made ? pacificDay(made) : null;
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
// The copy of the list kept in this browser, so the next visit starts with something on screen.
function loadLocal() {
  try {
    const raw = JSON.parse(localStorage.getItem(CONFIG.localKey));
    if (raw?.statsAt && Date.now() - raw.statsAt > 29 * 864e5) { localStorage.removeItem(CONFIG.localKey); return null; }     // YouTube's numbers aren't kept longer than 30 days
    const creators = raw?.list ? GDPack.unpack(raw.list, raw.pics) : Array.isArray(raw) ? raw : raw?.creators;   // (the last two: copies saved before v1.6)
    if (!Array.isArray(creators) || !creators.some((c) => c.subscribers != null)) return null;   // (one without any stats is no use)
    // (copies in the old format have every picture, from the same night as their stats)
    return { creators, updatedAt: raw.updatedAt || null, docUpdateTime: raw.docUpdateTime || null, statsAt: raw.statsAt || null, picsAt: raw.picsAt || (raw.list ? null : raw.statsAt || null), oldFormat: !raw.list };
  } catch (e) {}
  return null;
}
function cacheLocal() {
  // only cache copies known to match the live database version, with their stats, so the next visit can show it instantly
  if (!state.docUpdateTime || !state.statsAt) return;
  try {
    const list = state.creators.map(clean);
    localStorage.setItem(CONFIG.localKey, JSON.stringify({ updatedAt: state.updatedAt, docUpdateTime: state.docUpdateTime, statsAt: state.statsAt, picsAt: state.picsAt, list: GDPack.pack(list), pics: list.map((c) => c.avatar || 0) }));
    localStorage.setItem(CONFIG.localAtKey, String(state.statsAt || 0));
  } catch (e) {}   // storage full or switched off: the next visit just downloads the list again
}
// Fields no longer stored (growth now comes from the nightly history), dropped to save space.
const DEAD_FIELDS = new Set(['prevSubscribers', 'prevTotalViews', 'prevFetchedAt', 'growth30', 'views30']);
function clean(c) {
  const o = {};
  for (const [k, v] of Object.entries(c)) if (!k.startsWith('_') && !DEAD_FIELDS.has(k) && !(k === 'sbUrl' && !v)) o[k] = v;
  if (o.avatar) o.avatar = packAvatar(o.avatar);
  return o;
}
// Profile pictures the list came without: { channel id: picture }. From the file that goes with tonight's packed list
// (`nightly`), or the bigger one with ids. Pictures are optional (initials show instead), so a failure gives null.
async function loadAvatars(nightly) {
  if (nightly?.packed) {
    try {
      const j = await getJson(CONFIG.picsUrl, { timeout: 30000, priority: 'low' });
      if (j.updatedAt === nightly.updatedAt && j.pics.length === nightly.creators.length) return Object.fromEntries(nightly.creators.map((c, i) => [c.channelId, j.pics[i]]).filter(([id, p]) => id && p));
    } catch (e) {}
  }
  try { return await getJson(CONFIG.avatarsUrl, { timeout: 30000, priority: 'low' }); } catch (e) { return null; }
}
// Download the pictures that are missing (or all of them once a week, since a few change every night) and put them in.
// → true if there were any. Creators added since last night don't count as missing: that file doesn't have theirs either.
async function loadPictures(nightly) {
  if (!state.creators.length || state.picsAt > (state.statsAt || 0)) return false;   // last night's are in already
  const weekOld = Date.now() - (state.picsAt || 0) > 7 * 864e5;
  if (!weekOld && !state.creators.some((c) => !c.avatar && state.backupIds?.has(c.channelId))) return false;
  const pics = await loadAvatars(nightly);
  if (!pics) return false;
  Object.assign(state.pics, pics);
  state.picsAt = Date.now();
  for (const c of state.creators) if (pics[c.channelId]) c.avatar = pics[c.channelId];
  showPictures();
  return true;
}

/* ═══════════════ DERIVED DATA ═══════════════ */
function afterDataChange() {
  dataVersion++;
  const ranked = state.creators.filter((c) => c.subscribers != null).sort((a, b) => b.subscribers - a.subscribers || (b.totalViews || 0) - (a.totalViews || 0) || a.id - b.id);
  state.creators.forEach((c) => (c._rank = null));
  ranked.forEach((c, i) => (c._rank = i + 1));
  creatorIndex = pageOwners = null;
  computeRankDeltas();
  renderCounts();
  renderKpis();
  renderMovers();
  renderLangFilter();
  renderPeriodNote();
  render();
  if (state.favOnly) renderFavNews();
  if (state.view === 'milestones') renderMilestones();
  else if (state.view === 'rankings') renderRankings();
  else if (state.view === 'uploads') renderUploads();
}
// The creator count in the header subtitle (rounded down: "2,000+") and the search box ("Search 2,043 creators…")
function renderCounts() {
  const n = state.creators.length;
  if (!n) return;
  $('#brand-count').textContent = n >= 100 ? `${(Math.floor(n / 100) * 100).toLocaleString('en-US')}+` : n.toLocaleString('en-US');
  $('#search').placeholder = state.favOnly ? 'Search your favourites…' : `Search ${n.toLocaleString('en-US')} creators…`;
}
// ── Rank movement over the chosen period ──
// Counted among everyone, like the rank itself. A creator without a number for the period goes by their longest known
// gain before it, or else by today's count, so newly added channels don't make others look like they dropped. Only
// creators with a number for the period get an arrow.
function computeRankDeltas() {
  const w = winKey(), gain = (c, k) => c[`${k}${w}d`] ?? (w === 28 ? c[k + '7d'] : null) ?? c[k + '1d'] ?? 0;
  const before = state.creators.filter((c) => c._rank).map((c) => ({ c, subs: c.subscribers - gain(c, 'subGrowth'), views: (c.totalViews || 0) - gain(c, 'viewGrowth') }))
    .sort((a, b) => b.subs - a.subs || b.views - a.views || a.c.id - b.c.id);
  state.creators.forEach((c) => (c._rankDelta = null));
  before.forEach(({ c }, i) => { if (c[`subGrowth${w}d`] != null) c._rankDelta = i + 1 - c._rank; });
}
const rankDeltaHtml = (c) => (c._rankDelta ? `<span class="rk-d ${c._rankDelta > 0 ? 'up' : 'down'}" title="${c._rankDelta > 0 ? 'Up' : 'Down'} ${Math.abs(c._rankDelta)} place${Math.abs(c._rankDelta) === 1 ? '' : 's'} in the last ${winLabel()}">${c._rankDelta > 0 ? '▲' : '▼'}${Math.abs(c._rankDelta)}</span>` : '');
const rankCellHtml = (c) => { const r = c._rank; return `<span class="rank${r && r <= 3 ? ' r' + r : ''}">${r ?? '—'}</span>${rankDeltaHtml(c)}`; };
// Creator pages: #c=<channel id> (or #c=<tracker id> for creators without one yet)
const creatorKey = (c) => c.channelId || String(c.id);
// same rule as the nightly job's page names: c/<handle>, or c/<channel id> for unusual handles
const pageSlug = (c) => { const m = /youtube\.com\/@([^/?#\s]+)/i.exec(c.url || ''); let h = ''; try { h = m ? decodeURIComponent(m[1]).toLowerCase().replace(/\.+$/, '') : ''; } catch (e) {} return /^[a-z0-9][a-z0-9._-]{0,59}$/.test(h) ? h : c.channelId || null; };
// Where a creator's link goes: their own page (c/<name>) once the nightly job has made it. That's for a new tab, a copied link
// and search engines; a normal click opens the window here instead (js/app.js). When two creators' links have the same
// handle, the bigger one has the page with that name and the other's is named after the channel id, as in scripts/creator-page.mjs.
const hasPage = (c) => c.medianOf !== undefined && c.subscribers != null && /^UC[\w-]{22}$/.test(c.channelId || '');
let pageOwners = null;    // page name → the creator who has it
function creatorHref(c) {
  if (!hasPage(c)) return '#c=' + encodeURIComponent(creatorKey(c));
  if (!pageOwners) {
    pageOwners = new Map();
    const bigger = (a, b) => (a.subscribers - b.subscribers || (a.totalViews || 0) - (b.totalViews || 0) || b.id - a.id) > 0;
    for (const x of state.creators) if (hasPage(x)) { const name = pageSlug(x), y = pageOwners.get(name); if (!y || bigger(x, y)) pageOwners.set(name, x); }
  }
  const name = pageSlug(c), owner = pageOwners.get(name);
  return 'c/' + (name !== 'index' && (!owner || owner.channelId === c.channelId) ? name : c.channelId);
}
let creatorIndex = null;
function findCreator(key) {
  if (!creatorIndex) { creatorIndex = new Map(); for (const c of state.creators) { creatorIndex.set(String(c.id), c); if (c.channelId) creatorIndex.set(c.channelId, c); } }
  return creatorIndex.get(String(key)) || null;
}

// When the nightly update runs (just after midnight in California), in the reader's own time, like "10:00"
function nightTime() {
  const day = new Date().toISOString().slice(0, 10), hour = (t) => Number(new Date(t).toLocaleString('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', hourCycle: 'h23' }));
  const t = [7, 8].map((h) => Date.parse(`${day}T0${h}:00:00Z`)).find((x) => hour(x) === 0);      // (summer and winter time)
  return new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}
if ($('#night-at')) $('#night-at').textContent = `around ${nightTime()} your time`;     // in the Legend (not in an older copy of the page)
// ── "This period fills in on …" banner ──
const periodReady = (w) => state.creators.some((c) => c[`subGrowth${w}d`] != null || c[`viewGrowth${w}d`] != null);
function periodReadyDate(w) {
  // the nightly update runs at midnight Pacific; it needs a snapshot from w days earlier
  const t = Date.parse(CONFIG.historyStart + 'T12:00:00Z') + w * 864e5;
  return new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/Los_Angeles' });
}
function renderPeriodNote() {
  $$('.win-pick [data-win]').forEach((b) => {
    const w = Number(b.dataset.win);
    const soon = !!state.source && state.source !== 'none' && !periodReady(w);
    b.classList.toggle('soon', soon);
    b.title = soon ? `${winLabel(w)} growth starts showing on ${periodReadyDate(w)}` : '';
  });
  const note = $('#period-note');
  const w = winKey();
  if (!state.source || state.source === 'none' || periodReady(w)) { note.hidden = true; return; }
  const daysHave = Math.max(0, Math.floor((Date.now() - Date.parse(CONFIG.historyStart + 'T08:00:00Z')) / 864e5));
  const due = periodReadyDate(w);
  const overdue = daysHave >= w;
  const name = w === 7 ? '7-day' : w === 28 ? '28-day' : '24-hour';
  note.innerHTML = `
    <span class="pn-ico"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg></span>
    <span>${overdue
      ? `<b>${name} growth</b> should appear after the next nightly update (around ${nightTime()} your time).`
      : `<b>${name} growth starts filling in on ${due}.</b> It needs ${w} days of daily snapshots. Until then, growth shows "—" for this period.`}</span>
    ${overdue ? '' : `<span class="pn-meter"><span><i style="width:${Math.min(100, (daysHave / w) * 100)}%"></i></span>${Math.min(daysHave, w)} of ${w} days</span>`}
    <button class="btn sm" type="button" data-win-switch="1">Show 24h</button>`;
  note.hidden = false;
}

// Growth colours are per day of the selected period, so a 7-day gain needs 7× the 24h gain for the same colour.
const growthTier = (d, base) => tier(d, base * winKey());
