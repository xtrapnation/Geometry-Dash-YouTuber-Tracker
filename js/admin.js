// Owner-only tools: sign-in, review queue, visitors window, editing, fetching from YouTube and raw JSON.
// Visitors never download this file: ownerTools() in app.js loads it once the owner needs it, and it then wires its own
// buttons (wireOwner, at the end). Like the other scripts it's a plain script in the page's shared global scope.
'use strict';

/* ═══════════════ ADMIN: AUTH ═══════════════ */
function setAdmin(on) {
  state.isOwner = on;
  document.body.classList.toggle('is-admin', on);
  signInLabels(on);
  if (!on) return;
  try { localStorage.setItem('gd-notrack', '1'); localStorage.setItem('gd-owner', '1'); } catch (e) {}     // not counted from now on, and the button stays at the top
  excludeThisBrowser().catch(() => {});
}
// Signing in stops this browser being counted from then on. This also puts the browser's anonymous id on the
// `exclude` list in tracker/analytics, so the nightly tally drops the visits it made before you signed in
// (from the last 3 days, which are still being settled) and leaves it out of the visitor lists.
async function excludeThisBrowser() {
  const vid = localStorage.getItem('gd-vid');
  if (!vid || localStorage.getItem('gd-excl') === vid) return;
  if (await saveExclude(vid, true)) localStorage.setItem('gd-excl', vid);
}
// Puts a visitor on that list or takes them off it. One at a time: each change starts from the list as the last one left it.
let excluding = Promise.resolve();
function saveExclude(vids, out) {
  vids = [].concat(vids);
  const go = async () => {
    const url = `${FS_ROOT}/tracker/analytics`, r = await ownerFetch(`${url}?mask.fieldPaths=exclude`);
    if (!r.ok && r.status !== 404) return false;
    const cur = r.ok ? ((await r.json()).fields?.exclude?.arrayValue?.values || []).map((x) => x.stringValue).filter(Boolean) : [];
    if (vids.every((v) => cur.includes(v) === out)) return true;
    const list = (out ? [...new Set([...cur, ...vids])].slice(-2000) : cur.filter((x) => !vids.includes(x))).map((x) => ({ stringValue: x }));
    return (await ownerFetch(`${url}?updateMask.fieldPaths=exclude`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: { exclude: { arrayValue: { values: list } } } }) })).ok;
  };
  return (excluding = excluding.then(go, go));
}
// Google's sign-in script (~90 KB). It starts downloading together with this file, so its window can open right from the click.
let gsiP = null;
const gsiReady = () => !!window.google?.accounts?.oauth2;
function loadGsi() {
  if (gsiReady()) return Promise.resolve();
  return gsiP || (gsiP = loadScript('https://accounts.google.com/gsi/client')
    .then(() => { if (!gsiReady()) throw new Error('blocked'); })
    .catch((e) => { gsiP = null; throw e; }));                // the next click tries again
}
// Opens Google's sign-in window, after waiting for its script if that isn't here yet. A second click never opens a second window.
let gsiWaiting = false, gsiOpenedAt = 0, pickAccount = false;     // pickAccount: the last account was the wrong one, so Google has to ask which
async function signIn() {
  if (gsiWaiting) return;
  if (Date.now() - gsiOpenedAt < 30e3) { ownerSay("Google's sign-in window is already open. It may be behind this one."); return; }
  gsiWaiting = true;
  const slow = setTimeout(() => ownerSay("Loading Google's sign-in…"), 700);
  try { await Promise.race([loadGsi(), sleep(15e3).then(() => { throw new Error('timeout'); })]); }
  catch (e) { ownerSay("Google's sign-in couldn't load. Check your connection and any ad blocker, then try again.", 'err'); return; }
  finally { clearTimeout(slow); gsiWaiting = false; }
  const closed = (text) => { gsiOpenedAt = 0; ownerSay(text, 'err'); };
  gsiOpenedAt = Date.now();
  try {
    google.accounts.oauth2.initTokenClient({
      client_id: CONFIG.clientId,
      scope: 'openid email profile https://www.googleapis.com/auth/datastore',
      ...(pickAccount ? { prompt: 'select_account' } : { prompt: '', login_hint: CONFIG.owners[0] }),     // the owner's account without asking for it every time
      callback: (resp) => { gsiOpenedAt = 0; signedIn(resp); },
      error_callback: (e) => closed(e?.type === 'popup_failed_to_open' ? "Your browser blocked Google's sign-in window. Click Sign in again, or allow pop-ups for this site."
        : e?.type === 'popup_closed' ? 'Not signed in: the Google window was closed.' : 'Sign-in failed. Please try again.'),
    }).requestAccessToken();
  } catch (e) { closed('Sign-in failed: ' + e.message); }
}
// Google's answer. Nothing changes on the page unless the account really is an owner's.
async function signedIn(resp) {
  if (!resp?.access_token) { ownerSay(resp?.error === 'access_denied' ? 'Not signed in: permission was refused.' : 'Sign-in failed: ' + (resp?.error || 'no answer from Google'), 'err'); return; }
  let who;
  try {
    const r = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', { headers: { Authorization: 'Bearer ' + resp.access_token } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    who = await r.json();
  } catch (e) { ownerSay('Could not verify your account: ' + e.message, 'err'); return; }
  if (!CONFIG.owners.includes(who.sub)) { pickAccount = true; ownerSay(`Signed in as ${who.name || who.email || 'someone else'}, but this account isn't an owner. Click Sign in again to choose another one.`, 'err'); return; }
  pickAccount = false;
  const x = { token: resp.access_token, until: Date.now() + (Number(resp.expires_in) || 3600) * 1000 };
  try { sessionStorage.setItem(SIGNIN_KEY, JSON.stringify(x)); } catch (e) {}      // (without it a refresh signs you out, that's all)
  await startOwner(x);
}
// After a refresh: carry on with the sign-in this tab had, if it still works. (Google or the database say no if it doesn't.)
async function resumeSignIn() {
  const x = savedSignIn(); if (x && !state.isOwner) await startOwner(x, true);
}
async function startOwner({ token, until }, resumed = false) {
  state.token = token;
  state.tokenUntil = until;
  setAdmin(true);
  const review = loadReviewData(true);
  let problem = null, missing = '';
  newestLoading = true;
  try { missing = await loadNewestList(); } catch (e) { problem = e; console.warn('Newest list not loaded:', e); } finally { newestLoading = false; }
  if (problem?.say) ownerSay(problem.say, 'err');
  else if (problem?.gone) { offerRestore(); ownerSay(GONE, 'err'); }
  else if (missing) { showNotice('error', missing); ownerSay(missing, 'err'); }
  else if (problem) ownerSay(`Signed in, but the newest list didn't load. ${loadErrorText(problem)} What you see may be out of date.`, 'err');
  else if (!unsaved) { if (!resumed) ownerSay(ownerWindow() ? 'Signed in again. You can carry on.' : 'Signed in. Admin tools are on.', 'ok'); }
  else if (await ownerSave()) ownerSay('Signed in again, and your last change is saved now.', 'ok');
  for (const [said, keys] of backLater) { said.remove(); offerBack(keys); }
  backLater.clear();
  await review;
  showReviewBadge();
  if (!problem && !missing) offerKept();
}
// Start editing from the newest copy, so a tab that's been open a while can't save stale stats. Nothing can be changed
// until it's there (canChange). A change that couldn't be saved before goes on top of it.
// → a warning when a good part of last night's creators isn't in the database any more, else ''
let newestLoading = false;
async function loadNewestList() {
  for (let i = 0; state.settled === false && i < 200; i++) await sleep(100);     // the page is still starting: let it finish first
  await saveQueue;                                            // (a save that's still on its way)
  const nightlyP = loadBackup().catch(() => null);
  const latest = await loadLive(), nightly = await nightlyP;
  if (nightly) { state.statsAt = Date.parse(nightly.updatedAt) || null; state.backupIds = new Set(nightly.creators.map((x) => x.channelId).filter(Boolean)); }
  // no nightly file: keep the stats that are on the screen now
  const stats = nightly || { creators: state.creators, updatedAt: state.statsAt ? new Date(state.statsAt).toISOString() : null };
  const keepAv = new Map(state.creators.filter((x) => x.avatar).map((x) => [x.id, x.avatar]));
  const newest = { ...latest, creators: mergeStats(latest.creators, stats).map((x) => (x.avatar || !keepAv.has(x.id) ? x : { ...x, avatar: keepAv.get(x.id) })) };
  if (unsaved) { state.creators = unsaved; mergeNewest(newest); } else { setData(newest, 'live'); rememberList(); }
  setSync('synced');
  const has = latest.creators.length, had = nightly?.creators.length || 0;
  return has < had * 0.9 ? `Signed in, but the database only has ${has.toLocaleString('en-US')} creators and last night it had ${had.toLocaleString('en-US')}. If you didn't remove them yourself, don't change anything yet: last night's list is still in backups/tracker-data.json.` : '';
}
// A button in the message above the list
const noticeButton = (text, fn) => $('#notice').append(' ', Object.assign(document.createElement('button'), { type: 'button', className: 'btn sm', textContent: text, onclick: (e) => whileBusy(e.currentTarget, fn) }));
// The database answers, but the list in it is gone (see loadLive). This page still has one, so that can go back.
const GONE = "The database has no list in it any more, so nothing can be saved.";
function offerRestore() {
  showNotice('error', `${GONE} The list on this page can be put back.`);
  noticeButton('Restore this list', restoreList);
}
async function restoreList() {
  if (!requireOwner()) return;
  if (newestLoading || state.fetching) { ownerSay('One moment, something is still loading.'); return; }
  // look again first: it can be back by now, and what's saved has to replace exactly the empty document that was seen here
  let gone = null;
  await saveQueue;
  const nightlyP = loadBackup().catch(() => null);
  try { await loadLive(); } catch (e) {
    gone = e.gone;
    if (!gone) { ownerSay(`Nothing was restored. ${loadErrorText(e)} Try again in a moment.`, 'err'); return; }
  }
  if (!gone) {
    $('#notice').classList.remove('show');
    await startOwner({ token: state.token, until: state.tokenUntil }, true);
    ownerSay('The database has a list again, so nothing was restored.');
    return;
  }
  const night = await nightlyP, nightAt = Date.parse(night?.updatedAt) || 0;
  if (!ownList()) {
    if (unsaved) { state.creators = unsaved; afterDataChange(); }
    else if (night && nightAt > (state.statsAt || 0)) {       // a tab that's been open for days: last night's list is newer
      state.statsAt = nightAt; state.backupIds = new Set(night.creators.map((x) => x.channelId).filter(Boolean));
      setData(night, 'backup');
    }
  }
  const has = state.creators.length, had = night?.creators.length || 0;
  if (!has) { ownerSay("There's no list on this page to restore.", 'err'); return; }
  const from = state.statsAt ? `, with the numbers from ${new Date(state.statsAt).toLocaleString()}` : '';
  if (!confirm(`Put the list on this page back in the database? It has ${has.toLocaleString('en-US')} creators${from}.${had && has !== had ? ` Last night's list had ${had.toLocaleString('en-US')}.` : ''}`)) return;
  if (!(await ownerSave(null, gone))) return;
  state.source = 'live';
  $('#notice').classList.remove('show');
  ownerSay(`✓ The list is back, with ${has.toLocaleString('en-US')} creators.`, 'ok');
}
// (asked by catchUp in app.js, before it signs out a tab whose sign-in has run out)
const ownerBusy = () => !!(ownerSaving || unsaved || newestLoading || fetchingOne.size);
function signOut() {
  try { sessionStorage.removeItem(SIGNIN_KEY); } catch (e) {}
  state.token = null;
  setAdmin(false);
  setSync(unsaved ? 'error' : state.source === 'live' ? 'synced' : 'local');
}
// Every owner request goes through here. Google's sign-in lasts an hour; after that the database answers 401.
async function ownerFetch(url, opt = {}, expired = 'Your sign-in expired. Sign in again to carry on.') {
  const token = state.token;
  const res = await fetch(url, { ...opt, headers: { ...(opt.headers || {}), Authorization: 'Bearer ' + token } });
  if (res.status === 401 && token && state.token === token) { signOut(); ownerSay(expired, 'err'); }
  return res;
}
// Can this go ahead? A sign-in that's about to run out is noticed here, before a window closes and what you typed is gone.
// Google's window opens straight away (this runs inside your click, so the browser allows it), then the button works again.
function requireOwner(spare = 60e3) {
  if (state.isOwner && state.token && Date.now() < state.tokenUntil - spare) return true;
  if (state.token) signOut();
  ownerSay('Your sign-in ran out. Sign in again, then press that button once more.', 'err');
  signIn();
  return false;
}
// The same for everything that changes the list: the newest one has to be on the page first
function canChange(spare) {
  if (!requireOwner(spare)) return false;
  if (newestLoading) { ownerSay('One moment, the newest list is still loading.'); return false; }
  if (!ownList()) {
    if (unsaved) { state.creators = unsaved; state.docUpdateTime = null; afterDataChange(); }     // (no version = the next save gets the newest list first)
    else rememberList();
  }
  return true;
}

/* ═══════════════ ADMIN: SAVING ═══════════════ */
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
// What goes into Firestore: the creator's settings. Avatars live in the nightly files, and stats in the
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

// What the database has, as far as this tab knows: one entry per creator, with its settings (no stats). Whatever is
// different on the page was done in this tab, and when somebody else saved in the meantime only that goes on top of
// their list (see mergeNewest).
let known = new Set();
const entries = new WeakMap();                                // creator on the page → its entry (not in `known`: added here)
const entryOf = (c) => { if (!entries.has(c)) entries.set(c, {}); return entries.get(c); };
let sent = [];                                                // saves that got no answer: they can have arrived all the same
const setKnown = (rows) => { sent = []; known = new Set(rows.map(([entry, db]) => Object.assign(entry, { db }))); };
const rememberList = () => setKnown(state.creators.map((c) => [entryOf(c), dbClean(c)]));
// Is that list still on the page? A tab that's left open while signed out gets a newer one by itself (see app.js).
const ownList = () => state.creators.some((c) => known.has(entries.get(c)));

// Save the list. Saves run one at a time, and each one carries the version of the database we last saw. If the nightly
// update, another tab or another device saved in the meantime it's refused instead of overwriting that; then the two
// are put together and it tries again.
// → true when the database has the change, and c (the creator it was about) is still on the list
let saveQueue = Promise.resolve(), ownerSaving = 0;
let unsaved = null;                                           // the list, when the last save failed and it has something the database doesn't
const mergeNotes = { both: new Set(), gone: new Set() };      // names, for a message once it's saved
const tell = (text) => Object.assign(new Error(text || 'said already'), { say: text });
async function ownerSave(c, empty) {
  ownerSaving++;
  const job = saveQueue.then(() => writeDoc(empty));     // (empty: see writeDoc)
  saveQueue = job.catch(() => {});                            // the next save goes ahead either way
  try { await job; }
  catch (e) {
    if (ownList()) { unsaved = state.creators; keepUnsaved(); }
    setSync('error');
    if (e.say == null) console.error(e);
    if (e.keep) showNotice('error', e.say);                    // (stays on the page, a message goes away)
    if (e.gone) offerRestore();
    if (e.say !== '') ownerSay(e.say ?? `That couldn't be saved: ${e.message}`, 'err');     // ('' = ownerFetch has said it)
    return false;
  } finally { ownerSaving--; if (rev.loaded) showReviewBadge(); }
  unsaved = null; dropKept(TAB);
  const { both, gone } = mergeNotes, names = (set) => { const l = [...set]; set.clear(); return `${l.slice(0, 3).join(', ')}${l.length > 3 ? ` and ${l.length - 3} more` : ''} ${l.length > 1 ? 'were' : 'was'}`; };
  if (both.size) toast(`${names(both)} changed somewhere else too. Your version is the one that's saved.`);
  const them = gone.size > 1 ? 'those creators' : 'that creator';
  if (gone.size) toast(`${names(gone)} removed or replaced somewhere else, so your change to ${them} isn't saved.`, 'err');
  return !c || state.creators.includes(c);
}
// It's in this browser's storage as well, for when the tab is closed before it could be saved: the list as this tab knew it
// (known) and the one with the change (a number = the same as that one in known, [number, creator] = changed, -1 = added).
// The next time the owner signs in it's only offered (offerKept), and then goes on top of the list as it is by then.
const KEPT_KEY = 'gd-tracker-v2-unsaved', TAB = Date.now().toString(36) + Math.random().toString(36).slice(2);      // ⚙️ the key must be unique per site
const kept = () => { try { return JSON.parse(localStorage.getItem(KEPT_KEY)).filter((x) => x?.doc === CONFIG.doc && Array.isArray(x.known) && Array.isArray(x.list)); } catch (e) { return []; } };
const setKept = (all) => { try { if (all.length) localStorage.setItem(KEPT_KEY, JSON.stringify(all)); else localStorage.removeItem(KEPT_KEY); return true; } catch (e) { return false; } };
const dropKept = (tab) => { const all = kept(); if (all.some((x) => x.tab === tab)) setKept(all.filter((x) => x.tab !== tab)); };
function keepUnsaved() {
  const was = [...known], at = new Map(was.map((entry, i) => [entry, i])), others = kept().filter((x) => x.tab !== TAB);
  const list = state.creators.map((c) => { const i = at.get(entryOf(c)) ?? -1; return i >= 0 && !changedKeys(dbClean(c), was[i].db).length ? i : [i, clean(c)]; });
  if (list.length === was.length && list.every(Number.isInteger)) { dropKept(TAB); return; }      // only newer stats: the next update has those anyway
  const mine = { tab: TAB, at: Date.now(), doc: CONFIG.doc, known: was.map((entry) => entry.db), list };
  if (!setKept([...others, mine])) setKept([mine]);           // (no room for all of them)
}
// What of a kept change isn't on the list now: added = creators, removed = the ones on the list, changed = [the one on the list, how it was changed, which settings]
function keptNews({ known: was, list }) {
  const rows = was.map((db) => ({ db })), now = new Map([...pairUp(state.creators, rows, nameAndNumber, (row) => row.db)].map(([c, row]) => [row, c]));
  const there = new Set(list.map((x) => (Array.isArray(x) ? x[0] : x))), added = [], changed = [];
  for (const [i, c] of list.filter(Array.isArray)) {
    if (i < 0) {
      const k = chKey(c.url);
      if (!state.creators.some((x) => (c.channelId && x.channelId === c.channelId) || (k ? chKey(x.url) === k || x.channelId === k : x.name === c.name))) added.push(c);
      continue;
    }
    const x = now.get(rows[i]), db = x && dbClean(x), keys = x ? changedKeys(dbClean(c), was[i]).filter((k) => differ(c, db, [k])) : [];
    if (keys.length) changed.push([x, c, keys]);
  }
  return { added, changed, removed: rows.filter((row, i) => !there.has(i) && now.has(row)).map((row) => now.get(row)) };
}
function offerKept() {
  if (unsaved || !state.isOwner) return;
  for (const x of kept()) {
    if (x.tab === TAB) continue;
    let news; try { news = keptNews(x); } catch (e) { console.warn('Kept change not readable:', e); dropKept(x.tab); continue; }
    const { added, changed, removed } = news;
    if (!added.length && !changed.length && !removed.length) { dropKept(x.tab); continue; }       // it's all there already
    const what = [added.length && `adds ${someNames(added)}`, removed.length && `removes ${someNames(removed)}`, changed.length && `changes ${someNames(changed.map(([c]) => c))}`].filter(Boolean).join('; ');
    showNotice('warn', `A change you made here ${timeAgo(x.at)} was never saved. It ${what}.`);
    noticeButton('Put it back', () => useKept(x.tab));
    noticeButton('Forget it', () => { if (!confirm('Forget this change for good?')) return; dropKept(x.tab); nextKept(); });
    return;
  }
}
const nextKept = () => { $('#notice').classList.remove('show'); offerKept(); };
async function useKept(tab) {
  if (!canChange()) return;
  if (state.fetching || unsaved) { ownerSay(state.fetching ? 'One moment, the fetch is still running.' : "Your last change isn't saved yet. Save that one first.", 'err'); return; }
  const x = kept().find((k) => k.tab === tab);                // (looked up again: another tab can have saved it by now)
  if (!x) { ownerSay('That change is saved already.'); nextKept(); return; }
  const { added, changed, removed } = keptNews(x);
  if (removed.length && !confirm(`This removes ${plural(removed.length, 'creator')} from the list: ${someNames(removed, 10)}. Continue?`)) return;
  for (const [c, to, keys] of changed) {
    for (const k of keys) if (to[k] == null) delete c[k]; else c[k] = to[k];
    if (keys.includes('url') && (c.channelId || '') !== (to.channelId || '')) {      // another channel: the old one's numbers aren't this one's
      c.channelId = to.channelId || ''; c.avatar = to.avatar || null;
      for (const k of STAT_FIELDS) if (k !== 'addedAt') { if (!to.channelId || to[k] === undefined) delete c[k]; else c[k] = to[k]; }
    }
    for (const f of ['subGrowth', 'viewGrowth']) if (keys.includes(f + 'ResetDay') && to[f + 'ResetDay']) for (const w of [1, 7, 28]) c[`${f}${w}d`] = null;
  }
  const gone = new Set(removed);
  state.creators = state.creators.filter((c) => !gone.has(c));
  let next = Math.max(0, ...state.creators.map((c) => c.id || 0)) + 1;
  for (const c of added) state.creators.push({ ...c, id: next++ });
  afterDataChange();
  const ok = await ownerSave();
  if (!ok) return;
  dropKept(tab);
  ownerSay('✓ That change is saved now.', 'ok');
  nextKept();
}
const LOST = "Couldn't reach the database, so this isn't saved yet. It goes along with the next change you save.";
// gone = put the list back in a database that has none (restoreList). That never goes over a list that's there after all.
async function writeDoc(gone) {
  const newest = () => loadLive().catch((e) => { throw e.gone ? Object.assign(tell(GONE), { gone: e.gone }) : tell(LOST); });
  const lost = gone ? 'No answer from the database, so the list may or may not be back. Press "Restore this list" again: that looks first.' : LOST;
  for (let tries = 1; ; tries++) {
    setSync('syncing');
    if (!state.docUpdateTime && !gone) mergeNewest(await newest());    // (the live list didn't load when signing in)
    const { keep, trimmed } = await statsToKeep();
    if (!state.token) throw tell("You're signed out, so this isn't saved yet. Sign in again and it will be.");
    // "Updated … ago" means "when the stats were last refreshed", so edits (adding, renaming,
    // deleting creators) leave it alone. Only a full Fetch sets state.updatedAt to now.
    const qs = new URLSearchParams();
    qs.append('updateMask.fieldPaths', 'creators');
    // (and when most of those stats aren't in this save, visitors still have last night's: then the time isn't in it either)
    const at = !trimmed ? state.updatedAt : gone && state.statsAt ? new Date(state.statsAt).toISOString() : null;
    if (at) qs.append('updateMask.fieldPaths', 'updatedAt');
    if (gone && !gone.updateTime) qs.append('currentDocument.exists', 'false');
    else qs.append('currentDocument.updateTime', gone ? gone.updateTime : state.docUpdateTime);
    const rows = state.creators.map((c) => [entryOf(c), dbClean(c)]);     // what the database will have if this works
    const fields = { creators: toFs(state.creators.map((c, i) => (keep.has(c.id) ? dbClean(c, keep) : rows[i][1]))) };
    if (at) fields.updatedAt = { timestampValue: at };
    // (no answer within two minutes counts as a lost connection, otherwise every save after this one would wait too)
    const res = await ownerFetch(`${FS_URL}?${qs}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields }), signal: AbortSignal.timeout?.(120e3) },
      'Your sign-in expired before this was saved. Sign in again and it will be.').catch(() => { sent.push(rows); throw tell(lost); });
    if (res.ok) {
      state.docUpdateTime = (await res.json().catch(() => { sent.push(rows); throw tell(lost); })).updateTime;
      setKnown(rows);
      setSync('synced');
      renderUpdated();
      cacheLocal();
      if (trimmed && !state.trimToastShown) { state.trimToastShown = true; toast(`Saved. The ${trimmed.toLocaleString('en-US')} refreshed stats show for you until you refresh the page, and for everyone after tonight's update.`, 'ok'); }
      return;
    }
    if (res.status === 401) throw tell('');
    const err = (await res.json().catch(() => ({}))).error;
    // (404: the whole document is gone, and newest() says so)
    if (!(err?.status === 'FAILED_PRECONDITION' || res.status === 404 || res.status === 409 || res.status === 412)) throw tell(`Cloud save failed, so this isn't saved: ${err?.message || 'HTTP ' + res.status}`);
    if (gone) throw tell('The database changed in the meantime, so the list was left alone. Reload the page to see what it has now.');
    mergeNewest(await newest());
    if (tries > 2) throw tell("Somebody else was saving at the same time, so this isn't saved yet. It goes along with the next change you save.");
  }
}

// Pairs up creators from two lists that are the same one: the same channel, else the same link, else what `number` says
// (their number on the list alone isn't enough: a new creator can get the number of one that was removed)
function pairUp(rows, others, number, settings = (x) => x) {
  const pairs = new Map(), left = new Set(others);
  const channel = (c) => c.channelId || (/\/channel\//i.test(c.url || '') ? chKey(c.url) : null);
  for (const key of [channel, (c) => chKey(c.url), number]) {
    const by = new Map();
    for (const o of left) { const k = key(settings(o)); if (k && !by.has(k)) by.set(k, o); }
    for (const r of rows) { const o = !pairs.has(r) && by.get(key(r)); if (o && left.delete(o)) pairs.set(r, o); }
  }
  return pairs;
}
const nameAndNumber = (c) => `${c.id} ${c.name}`;
// Which settings are different? (the number on the list and the channel id aren't something the owner sets)
const changedKeys = (a, b) => Object.keys({ ...a, ...b }).filter((k) => k !== 'id' && k !== 'channelId' && differ(a, b, [k]));
const someNames = (list, n = 3) => `${list.slice(0, n).map((c) => c.name).join(', ')}${list.length > n ? ` and ${(list.length - n).toLocaleString('en-US')} more` : ''}`;
const differ = (a, b, keys) => keys.some((k) => JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null));
// Somebody else saved. Start from their list, which is newer, and put on top what was done in this tab: the creators
// added, changed and removed here. Creators stay the same objects, because windows and fetches that are open hold on to them.
function mergeNewest(latest) {
  if (!ownList()) throw tell("The list was replaced in the meantime, so this can't be saved. Reload the page and do it again.");
  const theirs = latest.creators.filter((s) => s?.name), mine = new Map(state.creators.map((c) => [entryOf(c), c]));
  // Something went wrong with the database (it has happened: another site once saved its own ten creators over this list).
  // This tab may be the last place that has them all
  if (known.size > 50 && theirs.length < known.size * 0.9) throw Object.assign(tell(`The database suddenly has only ${theirs.length.toLocaleString('en-US')} of ${known.size.toLocaleString('en-US')} creators, so nothing was saved. This tab still has the whole list: press JSON, then Download, before you reload the page.`), { keep: true });
  // Exactly what a save without an answer sent? Then it did arrive, and what was done here since then goes on top of that
  const arrived = sent.find((rows) => rows.length === theirs.length && theirs.every((s, i) => { const now = dbClean(s), db = rows[i][1]; return !differ(now, db, Object.keys({ ...now, ...db })); }));
  if (arrived) setKnown(arrived);
  const before = pairUp(theirs, known, nameAndNumber, (entry) => entry.db);       // their creator → how this tab knew it (none: added somewhere else)
  // Link and name both changed somewhere else: then the number says which one it is. New creators get the highest number + 1,
  // so theirs can't be a new one as long as a creator with a higher number has been there all along.
  const found = new Set(before.values()), top = Math.max(0, ...[...before].map(([s, entry]) => (s.id === entry.db.id ? s.id : 0)));
  const byNumber = new Map([...known].filter((entry) => !found.has(entry)).map((entry) => [entry.db.id, entry]));
  for (const s of theirs) if (!before.has(s) && s.id < top && byNumber.has(s.id)) before.set(s, byNumber.get(s.id));
  const added = state.creators.filter((c) => !known.has(entryOf(c)));
  const twice = pairUp(theirs.filter((s) => !before.has(s)), added, (c) => (chKey(c.url) ? null : nameAndNumber(c)));       // added here as well
  const editing = state.creators.find((c) => c.id === state.editId), list = [], rows = [];
  for (const s of theirs) {
    const twin = twice.get(s), entry = before.get(s) || (twin ? entryOf(twin) : {});
    let c = mine.get(entry);
    if (!c && !before.has(s)) { c = { ...s, avatar: s.avatar || state.pics?.[s.channelId] || null }; entries.set(c, entry); }     // added somewhere else
    else if (c && mergeCreator(c, s, before.has(s) ? entry.db : null)) mergeNotes.both.add(c.name);
    if (c) list.push(c);                                      // (not there: removed here)
    rows.push([entry, dbClean(s)]);
  }
  const both = new Set(list);
  for (const c of state.creators) {
    const entry = entryOf(c);
    if (both.has(c)) continue;
    if (!known.has(entry)) list.push(c);                      // added here
    else { const now = dbClean(c); if (differ(now, entry.db, Object.keys({ ...now, ...entry.db }).filter((k) => k !== 'channelId'))) mergeNotes.gone.add(c.name); }     // removed somewhere else: stays removed
  }
  // two new creators can have the same number: theirs keeps it
  const used = new Set();
  let next = Math.max(0, ...list.map((c) => c.id || 0)) + 1;
  for (const c of list) { if (!Number.isInteger(c.id) || used.has(c.id)) c.id = next++; used.add(c.id); }
  if (editing) state.editId = list.includes(editing) ? editing.id : -1;           // (the edit window looks its creator up by number)
  setKnown(rows);
  state.creators = list;
  state.docUpdateTime = latest.updateTime; state.source = 'live';
  if (latest.updatedAt && (!state.updatedAt || latest.updatedAt > state.updatedAt)) state.updatedAt = latest.updatedAt;
  afterDataChange();
  if ($('#dlg-review').open) renderReview();
}
// One creator that's on both lists (c here, s there; was = what this tab started from, null if both added it). Every
// setting that wasn't changed here follows theirs, so a name from one tab and a language from another are both kept.
// → true when both changed the same thing in a different way (then c keeps what was done here)
const TOGETHER = [['name', 'nameLocked'], ['uploading', 'uploadingMode']];
function mergeCreator(c, s, was) {
  const here = dbClean(c), there = dbClean(s), link = ['url', 'channelId'], alone = new Set(Object.keys({ ...here, ...there }));
  for (const k of ['id', ...link, ...TOGETHER.flat()]) alone.delete(k);
  const take = (keys) => { for (const k of keys) if (s[k] === undefined) delete c[k]; else c[k] = s[k]; };
  let clash = false;
  for (const keys of [...TOGETHER, ...[...alone].map((k) => [k])]) {
    if (!(was ? differ(here, was, keys) : keys.some((k) => here[k] != null))) take(keys);
    else if (differ(here, there, keys) && (!was || differ(there, was, keys))) clash = true;
  }
  if (!was || c.id === was.id) c.id = s.id;
  const movedHere = was && c.url !== was.url, movedThere = was && s.url !== was.url;
  if (movedThere && !movedHere) {                             // it's another channel now: link, channel, numbers and picture go together
    take([...link, ...STAT_FIELDS]);
    c.avatar = s.avatar || state.pics?.[s.channelId] || null;
  } else if (!movedHere || c.url === s.url) {                 // the same channel: the newer numbers win
    if (s.channelId && (!c.channelId || (was && s.channelId !== was.channelId))) c.channelId = s.channelId;
    if ((s.fetchedAt || 0) > (c.fetchedAt || 0)) for (const k of STAT_FIELDS) if (s[k] !== undefined) c[k] = s[k];
  } else if (movedThere) clash = true;
  // growth that was reset, here or there, starts again from that day
  if (was) for (const f of ['subGrowth', 'viewGrowth']) if ((c[f + 'ResetDay'] || '') > (was[f + 'ResetDay'] || '')) for (const w of [1, 7, 28]) c[`${f}${w}d`] = null;
  return clash;
}

/* ═══════════════ ADMIN: MESSAGES ═══════════════ */
const ownerWindow = () => $('#dlg-edit[open], #dlg-manage[open], #dlg-review[open], #dlg-visitors[open]');
// Messages go into the open window's own line, where they stay until the next one. No window open: a toast.
function ownerSay(text, kind = '') {
  const d = ownerWindow();
  if (!d) { if (text) toast(text, kind); return; }
  let m = $('.msg', d);
  if (!m && !text) return;
  if (!m) { m = document.createElement('p'); m.setAttribute('role', 'status'); m.style.margin = '12px 0'; $('.dlg-body', d)[d.id === 'dlg-visitors' ? 'prepend' : 'append'](m); }
  m.className = `msg left ${kind}`; m.textContent = text;
  if (m.style.margin) m.hidden = !text;
}
// A button that's still busy ignores more clicks, so a double click can't do things twice. Afterwards the keyboard
// focus goes back to it, or to the list it was in when the button is gone.
async function whileBusy(btn, fn) {
  if (btn.disabled) return;
  const focused = document.activeElement === btn, list = btn.closest('[tabindex="-1"]');
  btn.disabled = true;
  try { await fn(); }
  finally {
    btn.disabled = false;
    if (focused && document.activeElement === document.body) (btn.isConnected ? btn : list)?.focus({ preventScroll: true });
  }
}

/* ═══════════════ ADMIN: REVIEW (new channels + automatic changes) ═══════════════ */
// found / flagged / returned / types / suggested / doubts: everything in the files. cands / drift / back / pending / labels: what's still waiting
// (see sortReview).
const REV_NEW = 'the new channels';                          // (what the window calls them when they can't be loaded)
const rev = { found: [], flagged: [], returned: [], types: [], suggested: [], cands: [], pending: [], changes: [], drift: [], back: [], doubts: [], labels: [], nights: [], others: [], dismissed: null, missing: [], loaded: false, all: false, html: '', open: new Set() };
// one request at a time, and reuse the result for 30 seconds (opening the panel again shows it at once)
let revLoadedAt = 0, revInFlight = null;
function loadReviewData(force = false) {
  if (!force && revInFlight) return revInFlight;
  if (!force && revLoadedAt && Date.now() - revLoadedAt < 30e3) { sortReview(); return Promise.resolve(rev); }
  const p = fetchReviewData().then((r) => { revLoadedAt = r.missing.length ? 0 : Date.now(); return r; }).finally(() => { if (revInFlight === p) revInFlight = null; });
  return (revInFlight = p);
}
// Only rows that can be shown: one damaged entry in a file mustn't keep the whole window from opening
const rowsOf = (list, fits = () => true) => (Array.isArray(list) ? list.filter((x) => typeof x?.channelId === 'string' && fits(x)) : []);
async function fetchReviewData() {
  // whatever doesn't load keeps its last known value, and the window says so
  const missing = [], lost = (what) => { missing.push(what); return null; };
  const file = (what, url) => getJson(url).catch((e) => (e.status === 404 ? {} : lost(what)));
  const mine = (what, url) => ownerFetch(url).then((r) => (r.ok ? r.json() : lost(what))).catch(() => lost(what));
  const [cands, changes, drift, labels, dis, sugg, quota, other] = await Promise.all([
    file(REV_NEW, CONFIG.candidatesUrl),
    file('the automatic changes', CONFIG.changesUrl),
    file('the nightly checks of the list', CONFIG.driftUrl),
    file('the labels that look wrong', CONFIG.labelsUrl),
    mine('the ones you dismissed before', `${FS_URL}?mask.fieldPaths=reviewDismissed`),
    mine("visitors' suggestions", `${SUGGESTIONS}?pageSize=300`),
    file('the YouTube units', CONFIG.quotaUrl),
    getJson(CONFIG.quotaOther[1]).catch(() => null),      // (only an extra)
  ]);
  if (cands) rev.found = cands.candidates || [];
  if (changes) rev.changes = changes.changes || [];
  if (drift) { rev.flagged = rowsOf(drift.flagged); rev.returned = rowsOf(drift.back, (x) => x.count > 0 && x.of > 0 && typeof x.title === 'string' && !isNaN(new Date(x.at ?? NaN))); rev.types = rowsOf(drift.types, (x) => x.field === 'type' && ['shorts', 'regular'].includes(x.from) && ['shorts', 'regular'].includes(x.to)); }
  if (labels) rev.doubts = rowsOf(labels.labels, (x) => typeof x.from === 'string' && typeof x.to === 'string' && x.to);
  if (quota) rev.nights = quota.nights || [];
  if (other) rev.others = other.nights || [];
  if (dis) rev.dismissed = new Set(fromFs(dis.fields?.reviewDismissed) || []);
  if (sugg) rev.suggested = (sugg.documents || []).map(readSuggestion);
  rev.missing = missing; rev.loaded = true;
  sortReview();
  return rev;
}
// Anyone can send a suggestion, so only the two texts the form has are taken from it, and one is deleted by its own place in the
// database: never by something that stands in it, and never anything outside the suggestions.
const SUGGESTIONS = `${FS_ROOT}/suggestions`;
const readSuggestion = (d) => {
  const text = (k, max) => { const v = d.fields?.[k]?.stringValue; return typeof v === 'string' ? v.trim().slice(0, max) : ''; };
  return { name: d.name, at: d.createTime, url: text('url', 200), note: text('note', 300) };
};
const isSuggestion = (name) => { const at = SUGGESTIONS.slice(SUGGESTIONS.indexOf('projects/')) + '/'; return typeof name === 'string' && name.startsWith(at) && name.length > at.length && !name.slice(at.length).includes('/'); };
// Two kinds of labels: the language, and with field: 'type' Shorts or Longform. One channel can have both.
const labelKey = (x) => (x.field === 'type' ? 'type:' : 'label:') + x.channelId;
const labelNow = (c, x) => (x.field === 'type' ? (c.type === 'shorts' ? 'shorts' : 'regular') : c.language || 'English');
const labelText = (x, v) => (x.field === 'type' ? { shorts: 'Shorts', regular: 'Longform' }[v] || v : v);
const biggest = (a, b) => (findCreator(b.channelId).subscribers || 0) - (findCreator(a.channelId).subscribers || 0);
// What's still waiting, compared with the list as it is now: no channels that are tracked already or that you dismissed.
// Without the dismissed list everything you ever dismissed would look new, so then nothing is offered.
function sortReview() {
  const known = new Set();                                    // @handles and channel ids on the list
  for (const c of state.creators) { const k = chKey(c.url); if (k) known.add(k); if (c.channelId) known.add(c.channelId); }
  const tracked = (url) => { const k = chKey(url); return !!k && known.has(k); };
  const no = rev.dismissed;
  rev.cands = no ? rev.found.filter((c) => { const key = c.channelId || c.key; return !no.has(key) && !known.has(key) && !tracked(c.url); }) : [];
  rev.pending = rev.suggested.filter((x) => !tracked(x.url));
  rev.drift = no ? rev.flagged.filter((x) => { const c = findCreator(x.channelId); return c && !no.has('drift:' + x.channelId) && c.uploading !== 'no'; }) : [];
  rev.back = no ? rev.returned.filter((x) => { const c = findCreator(x.channelId); return c && !no.has('back:' + x.channelId) && c.uploading === 'no' && c.uploadingMode !== 'auto'; }).sort(biggest) : [];
  const doubted = (x) => { const c = findCreator(x.channelId); return c && !no.has(labelKey(x)) && labelNow(c, x) === x.from; };
  rev.labels = no ? [...rev.doubts.filter(doubted), ...rev.types.filter(doubted).sort(biggest)] : [];
}
function showReviewBadge() {
  sortReview();
  const n = rev.cands.length + rev.pending.length + rev.drift.length + rev.back.length + rev.labels.length + state.creators.filter(isGone).length;
  const b = $('#review-badge'); b.textContent = n; b.hidden = !n;
}
async function openReview() {
  if (!requireOwner()) return;
  $('#dlg-review').showModal();
  ownerSay('');
  // show what we already have straight away, then bring it up to date
  if (rev.loaded) renderReview();
  else { $('#rev-body').innerHTML = '<div class="chart-msg" style="position:static;padding:30px">Loading…</div>'; updateReviewButtons(); }
  await loadReviewData();
  if ($('#dlg-review').open) renderReview();
}
const uplSelect = (v) => `<select data-f="uploading" aria-label="Upload status"><option value="auto"${v === 'auto' ? ' selected' : ''}>Automatic</option>${['yes', 'rare', 'no'].map((k) => `<option value="${k}"${v === k ? ' selected' : ''}>${UPLOAD[k]}</option>`).join('')}</select>`;
// What each night's YouTube units went to (backups/quota.json, scripts/units.mjs)
const UNITS_A_DAY = 10000, SEARCHES_A_DAY = 100;
const UNITS_FOR = { stats: 'Subscribers and views', uploads: 'New uploads of every channel', videos: 'Views of those videos', found: 'Looking for new channels', suggested: 'Channels visitors suggested', recheck: 'Do channels still fit? (monthly)', import: 'Channels from the import list' };
const unitsOf = (night) => Object.values(night?.units || {}).reduce((a, n) => a + n, 0);
function unitsHtml() {
  const [last] = rev.nights, day = (d) => new Date(d + 'T12:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' }), num = (n) => n.toLocaleString('en-US');
  if (!last) return `<div class="rev-sec">YouTube units</div><div class="rev-empty">${rev.missing.includes('the YouTube units') ? 'Not loaded.' : 'Counted from the next nightly update on.'}</div>`;
  const row = (label, n, of, more = '') => `<tr><th scope="row">${label}</th><td aria-hidden="true"><i style="width:${Math.min(100, (n / of) * 100).toFixed(1)}%"></i></td><td>${num(n)}${more}</td></tr>`;
  const used = unitsOf(last), other = rev.others.find((x) => x.day === last.day), left = UNITS_A_DAY - used - unitsOf(other);
  return `<div class="rev-sec">YouTube units</div>
    <p class="rev-units-p">${last.out ? '<b class="out">The units ran out.</b> ' : ''}The update of ${day(last.day)} used <b>${num(used)}</b> of the ${num(UNITS_A_DAY)} units a day that both trackers share.${other ? ` ${esc(CONFIG.quotaOther[0])} used <b>${num(unitsOf(other))}</b>${left > 0 ? `, so <b>${num(left)}</b> were left` : ''}.` : ''}${last.searches ? ` Searches have a limit of their own: <b>${num(last.searches)}</b> of ${SEARCHES_A_DAY}.` : ''} What you fetch by hand comes on top, and a night that failed completely can be missing here.</p>
    <table class="rev-units"><caption>What they went to</caption>${Object.entries(last.units).sort((a, b) => b[1] - a[1]).map(([k, n]) => row(esc(UNITS_FOR[k] || k), n, used)).join('')}</table>
    ${rev.nights.length > 1 ? `<table class="rev-units nights"><caption>Last ${Math.min(14, rev.nights.length)} nights, a full bar is ${num(UNITS_A_DAY)}</caption>${rev.nights.slice(0, 14).map((n) => row(day(n.day), unitsOf(n), UNITS_A_DAY, n.out ? ' <b class="out">ran out</b>' : '')).join('')}</table>` : ''}`;
}
const REV_CHANGES = 80, REV_FEW = 8;                          // changes, and rows of the other long lists, shown before "Show all"
function reviewHtml() {
  const ext = (url, inner) => `<a href="${esc(url)}" target="_blank" rel="noopener">${inner}</a>`;
  // an address a visitor typed: only YouTube can be clicked, anything else is just text
  const typed = (url) => { const u = fullLink(String(url || '')); let ok = false; try { ok = /(^|\.)(youtube\.com|youtu\.be)$/i.test(new URL(u).hostname); } catch (e) {} return ok ? ext(u, esc(url)) : `<span>${esc(url)}</span>`; };
  const cand = rev.cands.map((c) => {
    const key = c.channelId || c.key;
    if (!c.channelId) return `<div class="rev-row" data-key="${esc(key)}"><input type="checkbox" data-pick="lost" aria-label="Select"><span class="av-ph">?</span>
      <div class="rev-info">${typed(c.url)}<span class="src visitor">Suggested</span><span class="src low">Not found</span>
      <div class="rev-why">${esc(c.problem || '')}${c.note ? ` · “${esc(c.note)}”` : ''}</div></div><div></div></div>`;
    return `<div class="rev-row" data-key="${esc(key)}"><input type="checkbox" data-pick aria-label="Select ${esc(c.name)}">${avatarHtml(c)}
      <div class="rev-info">${ext(ytLink(c), esc(c.name))}<span class="src ${c.source === 'visitor' ? 'visitor' : 'search'}">${c.source === 'visitor' ? 'Suggested' : 'Found by search'}</span>${c.looksGD === false ? '<span class="src low">Not mostly GD</span>' : ''}
        <div class="rev-why"><b>${fmtSubs(c.subs)}</b> subs · GD: <b>${esc(c.gdViews)}%</b> of views, <b>${esc(c.gdUploads)}%</b> of uploads${c.sample?.[0] ? ` · ${esc(c.sample[0])}` : ''}</div>
        ${c.note ? `<div class="rev-why">“${esc(c.note)}”</div>` : ''}${c.looksGD === false && c.nonGd?.[0] ? `<div class="rev-why">Biggest non-GD: ${esc(c.nonGd[0])}</div>` : ''}</div>
      <div class="rev-sets"><select data-f="type" aria-label="Type"><option value="regular"${c.type !== 'shorts' ? ' selected' : ''}>Longform</option><option value="shorts"${c.type === 'shorts' ? ' selected' : ''}>Shorts</option></select>
        <input data-f="language" list="lang-list" value="${esc(c.language || 'English')}" aria-label="Language">${uplSelect(c.uploading === 'no' ? 'no' : 'auto')}</div></div>`;
  }).join('');
  const pend = rev.pending.map((p) => `<div class="rev-change"><span class="what">${p.url ? typed(p.url) : '<span>(no link in it)</span>'}${p.note ? ` · “${esc(p.note)}”` : ''}</span><span class="day">${timeAgo(p.at)}</span><button class="btn sm" type="button" data-del-sugg="${esc(p.name)}">Dismiss</button></div>`).join('');
  const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
  rev.shown = rev.all ? rev.changes : rev.changes.slice(0, REV_CHANGES);
  const changes = rev.shown.map((x, i) => {
    const c = x.channelId && findCreator(x.channelId), who = `<b>${esc(c?.name || x.name || '')}</b>`;
    const undoable = c && (x.kind === 'name' ? c.name === x.to : x.kind === 'uploading' ? c.uploading === x.to : false);
    const what = x.kind === 'name' ? `Renamed <b>${esc(x.from)}</b> → <b>${esc(x.to)}</b>`
      : x.kind === 'gone' ? `${who}: YouTube can't find this channel any more`
      : x.kind === 'back' ? `${who}: back on YouTube`
      : `${who}: ${UPLOAD[x.from] || '—'} → <b>${UPLOAD[x.to] || esc(x.to)}</b>`;
    return `<div class="rev-change"><span class="what">${what}</span><span class="day">${day.format(new Date(x.day + 'T12:00'))}</span>${undoable ? `<button class="btn sm" type="button" data-undo="${i}" title="${x.kind === 'name' ? 'Change the name back and keep it' : 'Change it back and set it by hand from now on'}">Undo</button>` : ''}</div>`;
  }).join('');
  const more = rev.changes.length > rev.shown.length ? `<div class="rev-empty"><button class="btn sm" type="button" id="rev-more">Show all ${rev.changes.length.toLocaleString('en-US')} changes</button></div>` : '';
  const goneList = state.creators.filter(isGone);
  const gone = goneList.map((c) => `<div class="rev-change"><span class="what">${ext(ytLink(c), `<b>${esc(c.name)}</b>`)} · not found since ${goneDate(c)} · ${fmtSubs(c.subscribers)} subs</span><button class="btn sm" type="button" data-remove="${c.id}">Remove</button></div>`).join('');
  const drift = rev.drift.map((x) => { const c = findCreator(x.channelId);
    return `<div class="rev-change drift"><span class="what">${ext(ytLink(c), `<b>${esc(c.name)}</b>`)} · GD: <b>${esc(x.gdUploads)}%</b> of recent uploads, <b>${esc(x.gdViews)}%</b> of views${x.nonGd?.[0] ? `<small>Biggest recent: ${esc(x.nonGd[0])}</small>` : ''}</span>
      <button class="btn sm" type="button" data-drift-stop="${c.id}" title="Keep them on the list, marked as no longer uploading GD">Stopped GD</button>
      <button class="btn sm" type="button" data-remove="${c.id}">Remove</button>
      <button class="btn sm ghost" type="button" data-drift-keep="${esc(x.channelId)}" title="They're fine, don't flag them again">Keep</button></div>`; }).join('');
  // a long list starts with its first rows, so that the new channels below aren't far away
  const few = (key, list, row, what) => (rev.open.has(key) || list.length <= REV_FEW + 2 ? list.map(row).join('') : `${list.slice(0, REV_FEW).map(row).join('')}<div class="rev-empty"><button class="btn sm" type="button" data-rev-open="${key}">Show all ${list.length.toLocaleString('en-US')} ${what}</button></div>`);
  const back = few('back', rev.back, (x) => { const c = findCreator(x.channelId);
    return `<div class="rev-change drift"><span class="what">${ext(ytLink(c), `<b>${esc(c.name)}</b>`)} · <b>${esc(x.count)}</b> of the last ${esc(x.of)} videos are GD, newest ${day.format(new Date(x.at))}<small>${esc(x.title)}</small></span>
      <button class="btn sm" type="button" data-back-auto="${esc(x.channelId)}" title="The status follows the upload dates again, every night" aria-label="Set to automatic: ${esc(c.name)}">Set to automatic</button>
      <button class="btn sm ghost" type="button" data-back-keep="${esc(x.channelId)}" title="Inactive is right, don't ask again" aria-label="Keep as Inactive: ${esc(c.name)}">Keep</button></div>`; }, 'creators');
  const labels = few('labels', rev.labels, (x) => { const c = findCreator(x.channelId);
    return `<div class="rev-change drift"><span class="what">${ext(ytLink(c), `<b>${esc(c.name)}</b>`)} · ${esc(labelText(x, x.from))} → <b>${esc(labelText(x, x.to))}</b>${x.why ? `<small>${esc(x.why)}</small>` : ''}</span>
      <button class="btn sm" type="button" data-label-fix="${esc(labelKey(x))}" aria-label="Change ${esc(c.name)} to ${esc(labelText(x, x.to))}">Change</button>
      <button class="btn sm ghost" type="button" data-label-keep="${esc(labelKey(x))}" title="It's right, don't ask again" aria-label="Keep ${esc(c.name)} as ${esc(labelText(x, x.from))}">Keep</button></div>`; }, 'labels');
  // one box ticks them all. The other button is for when only some of them are mostly GD
  const known = rev.cands.filter((c) => c.channelId), mixed = known.some((c) => c.looksGD !== false) && known.some((c) => c.looksGD === false);
  const every = rev.cands.length > 1 ? '<div class="rev-every"><label><input type="checkbox" id="rev-every"> Select all</label><span class="how">Click a row to tick it, Shift-click for all rows in between</span></div>' : '';
  const waiting = cand ? every + cand : `<div class="rev-empty">${!rev.dismissed ? 'Not shown: without the list of channels you dismissed before, those would all look new.'
    : rev.missing.includes(REV_NEW) ? 'Not loaded.' : 'Nothing waiting. The nightly update checks visitor suggestions, and searches YouTube for new GD channels once a week.'}</div>`;
  return `
    ${rev.missing.length ? `<div class="rev-change drift"><span class="what"><b>Couldn't load ${rev.missing.join(', ')}.</b> That part may be missing or out of date.</span><button class="btn sm" type="button" id="rev-retry">Try again</button></div>` : ''}
    ${gone ? `<div class="rev-sec">YouTube can't find these channels (${goneList.length})</div>${gone}` : ''}
    ${drift ? `<div class="rev-sec">May not be GD any more (${rev.drift.length})</div>${drift}` : ''}
    ${back ? `<div class="rev-sec">Marked inactive, but making GD again (${rev.back.length})${rev.back.length > 1 ? '<button class="btn sm" type="button" id="rev-back">Set all to automatic</button>' : ''}</div>${back}` : ''}
    ${labels ? `<div class="rev-sec">Labels that look wrong (${rev.labels.length})${rev.labels.length > 1 ? '<button class="btn sm" type="button" id="rev-labels">Change all</button>' : ''}</div>${labels}` : ''}
    <div class="rev-sec">New channels (${rev.cands.length})${mixed ? '<button class="btn sm" type="button" id="rev-all">Select the GD ones</button>' : ''}</div>
    ${waiting}
    ${rev.pending.length ? `<div class="rev-sec">Suggested by visitors, checked tonight (${rev.pending.length})</div>${pend}` : ''}
    <div class="rev-sec">Changed automatically, last 30 days (${rev.changes.length})</div>
    ${changes || '<div class="rev-empty">No automatic changes yet.</div>'}${more}
    ${unitsHtml()}`;
}
// Draws the window only when something in it changed, and puts back what you had ticked, chosen and typed.
function renderReview() {
  showReviewBadge();
  const html = reviewHtml(), body = $('#rev-body');
  if (html !== rev.html || !$('.rev-sec', body)) {
    const own = (el) => (el.tagName === 'SELECT' ? !el.selectedOptions[0]?.defaultSelected : el.value !== el.defaultValue);
    const kept = new Map($$('.rev-row', body).map((r) => [r.dataset.key, [$('[data-pick]', r).checked, $$('[data-f]', r).filter(own).map((el) => [el.dataset.f, el.value])]]));
    const at = document.activeElement, typing = at.closest('.rev-row')?.dataset.key, f = at.dataset.f, caret = f === 'language' ? at.selectionEnd : null;
    body.innerHTML = rev.html = html;
    for (const r of $$('.rev-row', body)) {
      const k = kept.get(r.dataset.key); if (!k) continue;
      $('[data-pick]', r).checked = k[0];
      for (const [name, v] of k[1]) $(`[data-f="${name}"]`, r).value = v;
      if (typing === r.dataset.key) { const el = f ? $(`[data-f="${f}"]`, r) : $('[data-pick]', r); el.focus({ preventScroll: true }); if (caret != null) el.setSelectionRange(caret, caret); }
    }
  }
  updateReviewButtons();
}
function updateReviewButtons() {
  const n = $$('#rev-body [data-pick]:checked').length, lost = $$('#rev-body [data-pick="lost"]:checked').length;   // (a channel that wasn't found can only be dismissed)
  $('#rev-add').textContent = n > lost ? `Add ${n - lost} selected` : 'Add selected';
  $('#rev-add').disabled = n === lost; $('#rev-dismiss').disabled = !n;
  const every = $('#rev-every'), rows = $$('#rev-body [data-pick]').length;
  if (every) { every.checked = n === rows; every.indeterminate = n > 0 && n < rows; }
}
// A click anywhere on a row ticks its box (links, menus and text fields keep their own job, and so does selecting text).
// With Shift, all rows from the last one clicked to this one get the same.
let revLast = null;
function pickRow(e) {
  const row = e.target.closest('.rev-row'), box = row && $('[data-pick]', row); if (!box) return;
  if (e.target !== box) {
    if (e.target.closest('a, button, input, select, label') || (!e.shiftKey && !getSelection().isCollapsed)) return;
    box.checked = !box.checked;
  }
  const rows = $$('#rev-body .rev-row'), from = rows.findIndex((r) => r.dataset.key === revLast), to = rows.indexOf(row);
  if (e.shiftKey && from >= 0) for (const r of rows.slice(Math.min(from, to), Math.max(from, to) + 1)) $('[data-pick]', r).checked = box.checked;
  revLast = row.dataset.key;
  updateReviewButtons();
}
async function reviewAdd() {
  if (!canChange()) return;
  let next = Math.max(0, ...state.creators.map((c) => c.id || 0)) + 1;
  const added = [];
  for (const row of $$('#rev-body .rev-row')) {
    if (!$('[data-pick]', row).checked) continue;
    const c = rev.cands.find((x) => (x.channelId || x.key) === row.dataset.key);
    if (!c || !c.channelId || findCreator(c.channelId) || trackedBy(c.url)) continue;
    const upl = $('[data-f="uploading"]', row).value;
    const o = {
      id: next++, name: c.name, url: c.url, type: $('[data-f="type"]', row).value, language: $('[data-f="language"]', row).value.trim() || 'English',
      uploading: upl === 'auto' ? c.uploading || 'rare' : upl, uploadingMode: upl === 'auto' ? 'auto' : 'manual', channelId: c.channelId,
      subscribers: c.subs ?? null, totalViews: c.views ?? null, videoCount: c.videoCount ?? null, avatar: c.avatar || null,
      fetchedAt: Math.max(Date.parse(c.checkedAt) || 0, (state.statsAt || 0) + 1),
    };
    state.creators.push(o); added.push(o.name);
  }
  if (!added.length) return;
  afterDataChange();
  const ok = await ownerSave();
  if (ok) ownerSay(`✓ Added ${added.length}: ${added.slice(0, 3).join(', ')}${added.length > 3 ? '…' : ''}`, 'ok');
  renderReview();
}
async function reviewDismiss() {
  if (!requireOwner()) return;
  const keys = $$('#rev-body .rev-row').filter((r) => $('[data-pick]', r).checked).map((r) => r.dataset.key);
  if (!keys.length || !(await addDismissed(keys))) return;
  ownerSay('');
  offerBack(keys);
  renderReview();
}
// The message after "Dismiss", with a button that takes back exactly those. Dismissing more doesn't change what it does.
// Pressed when the sign-in had run out: it's offered again after signing in (startOwner).
const backLater = new Map();                                  // the message → its channels
function offerBack(keys) {
  const said = toast(`${plural(keys.length, 'channel')} dismissed.`, 'ok', 10e3), undo = async () => {
    if (!requireOwner()) { backLater.set(said, keys); return; }
    if (await addDismissed(keys, true)) { said.remove(); ownerSay(`✓ ${plural(keys.length, 'channel')} put back`, 'ok'); }
    else if (!state.token) backLater.set(said, keys);
    else if (!said.isConnected) offerBack(keys);              // (not saved, and the button's time was up)
    renderReview();
  };
  said.append(Object.assign(document.createElement('button'), { type: 'button', className: 'btn sm', textContent: 'Undo', onclick: (e) => whileBusy(e.currentTarget, undo) }));
}
// Dismissed channels never come back from the search. Saved in tracker/data → reviewDismissed. → true when saved
// (back: takes them off that list again)
async function addDismissed(keys, back = false) {
  const job = saveQueue.then(async () => {
    for (let again = 0; ; again++) {
      const r = await ownerFetch(`${FS_URL}?mask.fieldPaths=reviewDismissed`, { signal: AbortSignal.timeout?.(60e3) });     // (saves wait for this one)
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const cur = await r.json();
      const set = new Set(fromFs(cur.fields?.reviewDismissed) || []);
      for (const k of keys) if (back) set.delete(k); else set.add(k);
      const qs = new URLSearchParams({ 'updateMask.fieldPaths': 'reviewDismissed', 'currentDocument.updateTime': cur.updateTime });
      const res = await ownerFetch(`${FS_URL}?${qs}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: { reviewDismissed: toFs([...set]) } }), signal: AbortSignal.timeout?.(60e3) });
      const doc = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (!again && (doc.error?.status === 'FAILED_PRECONDITION' || res.status === 409 || res.status === 412)) continue;   // somebody saved in between: read it again, once
        throw new Error('HTTP ' + res.status);
      }
      if (state.docUpdateTime === cur.updateTime) state.docUpdateTime = doc.updateTime;   // nothing else changed in between
      rev.dismissed = set;
      return;
    }
  });
  saveQueue = job.catch(() => {});
  ownerSaving++;
  try { await job; return true; }
  catch (e) { if (state.token) ownerSay("Couldn't save the dismissed channels: " + e.message, 'err'); return false; }
  finally { ownerSaving--; }
}
async function reviewUndo(i) {
  const x = rev.shown[i], c = x && findCreator(x.channelId);
  if (!c || !canChange()) return;
  if (x.kind === 'name') { c.name = x.from; c.nameLocked = true; }
  else { c.uploading = x.from; c.uploadingMode = 'manual'; }
  afterDataChange();
  if (await ownerSave(c)) ownerSay(x.kind === 'name' ? `Renamed back to ${x.from} and locked the name.` : `${c.name} is back to ${UPLOAD[x.from] || x.from} (set by hand now).`, 'ok');
  renderReview();
}
// (given another link and another name somewhere else in the meantime, it isn't recognised as the one that was removed here)
const removeQuestion = (c) => `Remove ${c.name} from the tracker?${c.channelId && !isGone(c) ? " It won't be suggested again." : ''}`;
// A removed channel isn't suggested again. Not one YouTube lost (it may come back), nor one that's still on the list another time.
async function rememberRemoved(c) { if (c.channelId && !isGone(c) && !findCreator(c.channelId)) await addDismissed([c.channelId]); }
const removedText = (c) => { const now = state.creators.find((x) => x.id === c.id); return now ? `${c.name} was replaced somewhere else by ${now.name}, which is still on the list.` : `Removed ${c.name}.`; };
async function removeCreator(id) {
  const c = state.creators.find((x) => x.id === id);
  if (!c || !canChange() || !confirm(removeQuestion(c))) return;
  state.creators = state.creators.filter((x) => x.id !== id);
  afterDataChange();
  if (await ownerSave()) { ownerSay(removedText(c), 'ok'); await rememberRemoved(c); }
  renderReview();
}
async function driftStop(id) {
  const c = state.creators.find((x) => x.id === id);
  if (!c || !canChange()) return;
  c.uploading = 'no'; c.uploadingMode = 'manual';
  afterDataChange();
  if (await ownerSave(c)) ownerSay(`${c.name} is now marked as stopped (set by hand).`, 'ok');
  renderReview();
}
async function driftKeep(channelId) {
  if (!requireOwner() || !(await addDismissed(['drift:' + channelId]))) return;
  renderReview();
}
// What a button is about to change, after asking the database what was kept in another tab or on another device since this page was
// opened. pick = the rows, question = what "all" asks (again when there turn out to be other rows). → null when there's nothing to do
async function stillWaiting(pick, question = null) {
  let asked = null;
  for (;;) {
    if (!canChange()) return null;
    const job = saveQueue.then(async () => {
      const r = await ownerFetch(`${FS_URL}?mask.fieldPaths=reviewDismissed`, { signal: AbortSignal.timeout?.(60e3) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      rev.dismissed = new Set(fromFs((await r.json()).fields?.reviewDismissed) || []);
    });
    saveQueue = job.catch(() => {});                          // (in line with the saves, so what was read isn't older than one of those)
    ownerSaving++;                                            // (closing the tab now would lose the change)
    try { await job; } catch (e) { if (state.token) ownerSay(`Nothing was changed: couldn't check what you kept before (${e.message}). Try again.`, 'err'); return null; }
    finally { ownerSaving--; }
    if (!canChange()) return null;                            // (the sign-in can have run out in the meantime)
    sortReview();
    const list = pick(), now = list.map((x) => (x.field || '') + x.channelId).join();
    if (!list.length) { renderReview(); ownerSay('That was dealt with somewhere else already, so nothing was changed.'); return null; }
    if (!question || asked === now) return list;
    if (!confirm(question(list.length))) { renderReview(); return null; }
    asked = now;                                              // (the question can have been open for a while: look once more)
  }
}
// Inactive by hand, but making GD again: the upload dates decide from now on
async function backAuto(pick, question) {
  const list = await stillWaiting(pick, question); if (!list) return;
  const done = [];
  for (const x of list) { const c = findCreator(x.channelId); if (c && c.uploading === 'no' && c.uploadingMode !== 'auto') { c.uploading = autoUploadingFor(c); c.uploadingMode = 'auto'; done.push(c); } }
  afterDataChange();
  const one = done.length === 1 && done[0];
  if (await ownerSave(one || undefined)) ownerSay(one ? `✓ ${one.name} is on automatic now: ${UPLOAD[one.uploading] || one.uploading}` : `✓ Set ${done.length} creators to automatic`, 'ok');
  renderReview();
}
async function backKeep(channelId) {
  if (!requireOwner() || !(await addDismissed(['back:' + channelId]))) return;
  renderReview();
}
async function labelFix(pick, question) {
  const list = await stillWaiting(pick, question); if (!list) return;
  for (const x of list) findCreator(x.channelId)[x.field === 'type' ? 'type' : 'language'] = x.to;
  afterDataChange();
  const one = list.length === 1 && findCreator(list[0].channelId);
  if (await ownerSave(one || undefined)) ownerSay(one ? `✓ ${one.name} is ${labelText(list[0], list[0].to)} now` : `✓ Changed ${list.length} labels`, 'ok');
  renderReview();
}
async function labelKeep(key) {
  if (!requireOwner() || !(await addDismissed([key]))) return;
  renderReview();
}
async function deleteSuggestion(name) {
  if (!requireOwner() || !isSuggestion(name)) return;
  // (the name goes in the request's body: in an address, some characters would make it point somewhere else)
  const res = await ownerFetch(`${FS_ROOT}:commit`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ writes: [{ delete: name }] }) }).catch(() => null);
  if (!res?.ok) { if (state.token) ownerSay("Couldn't remove that suggestion.", 'err'); return; }
  rev.suggested = rev.suggested.filter((p) => p.name !== name);
  renderReview();
}

/* ═══════════════ ADMIN: VISITORS WINDOW ═══════════════ */
// A = the totals document, version = which copy of it, live = visits not added up yet, all = "Show all visits" was clicked,
// out = visitors removed since the page was opened (id -> their visits), so they can be put back
const vis = { A: null, range: 30, day: 0, excl: new Set(), version: null, live: null, all: false, out: new Map(), said: null };
const fmtTime = (sec) => { sec = Math.round(sec || 0); if (sec < 60) return sec + 's'; const m = Math.floor(sec / 60); if (m < 60) return m + 'm' + (sec % 60 && m < 10 ? ' ' + (sec % 60) + 's' : ''); const h = Math.floor(m / 60); return h + 'h' + (m % 60 ? ' ' + (m % 60) + 'm' : ''); };
// Working out the Pacific day of a moment is slow (dates with a time zone), and there are thousands of visits.
// Pacific days start on a whole hour, so one answer per hour is enough.
const visDays = new Map();
function visDay(t) { const h = Math.floor(t / 36e5); let d = visDays.get(h); if (!d) visDays.set(h, (d = pacificDay(t))); return d; }
// the analytics doc is big, so it is kept for a minute; reopening the window in that time shows it at once
let visAnalyticsAt = 0, visLoading = null;
const loadVisitors = () => visLoading || (visLoading = fetchVisitors().finally(() => { visLoading = null; }));
async function fetchVisitors() {
  const r = await ownerFetch(`${FS_ROOT}/tracker/analytics`);
  if (!r.ok && r.status !== 404) throw Object.assign(new Error('HTTP ' + r.status), { status: r.status });
  const doc = r.ok ? await r.json() : {}, A = JSON.parse(doc.fields?.json?.stringValue || 'null');
  const excl = new Set((doc.fields?.exclude?.arrayValue?.values || []).map((x) => x.stringValue));
  const mine = localStorage.getItem('gd-vid'); if (mine) excl.add(mine);
  const was = vis.out; vis.out = new Map();
  if (A) for (const k of excl) { const x = takeOut(A, k); if (was.has(k) && Object.keys(x.raw).length) vis.out.set(k, x); }      // hidden now, without waiting for the next count
  Object.assign(vis, { A, excl, version: doc.updateTime || null });
  visAnalyticsAt = Date.now();
}
// Takes a visitor out of the totals on screen, the days' numbers included, and gives back what was taken. The days are made
// of the same visits by scripts/analytics.mjs (addVisit, addDetails), so what counts there is taken off here.
function takeOut(A, id) {
  const x = { id, person: A.visitors?.[id], raw: {}, taken: [] }, days = new Map();
  if (A.visitors) delete A.visitors[id];
  for (const [k, v] of Object.entries(A.raw || {})) if (v[0] === id) { x.raw[k] = v; delete A.raw[k]; }
  const less = (o, k, n = 1) => { n = Math.min(n || 0, o?.[k] || 0); if (n > 0) { o[k] -= n; x.taken.push([o, k, n]); } };
  for (const [, t, sec, mob, nw, e] of Object.values(x.raw)) {
    const day = visDay(t), d = A.days?.[day]; if (!d) continue;
    if (!days.has(d)) { days.set(d, false); less(d, 'visitors'); }
    if (nw && !days.get(d)) { days.set(d, true); less(d, 'newVisitors'); }
    less(d, 'visits'); less(d, 'seconds', sec); if (mob) less(d, 'mobile');
    less(d.hours, pacificHourOf(t)); less(d.lengths, sec < 10 ? 0 : sec < 60 ? 1 : sec < 300 ? 2 : sec < 1800 ? 3 : 4);
    if (!e) continue;
    less(d, 'detailed'); less(d, 'opened', e.co); less(d, 'searches', e.se);
    less(d.src, e.r || 'direct'); less(d.land, e.l || 'creators'); less(d.lang, e.lg); less(d.tz, e.z);
    for (const [name, bit] of Object.entries(VISIT_TABS)) if (e.tb & bit) less(d.tabs, name);
    for (const c of e.cv || []) less(d.cre, c);
  }
  return x;
}
// ...and puts it back
function putBack(A, x) {
  Object.assign(A.raw, x.raw);
  if (x.person) (A.visitors = A.visitors || {})[x.id] = x.person;
  for (const [o, k, n] of x.taken) o[k] += n;
}
// "Remove" next to a visit: you, or a robot. All visits of that visitor go, and later ones aren't counted. The numbers
// on screen follow at once, the saved ones at the next count (scripts/analytics.mjs). Until then "Undo" brings everything back.
async function removeVisitor(id, out) {
  if (!requireOwner()) return;
  const show = (gone) => {
    if (gone) { vis.out.set(id, takeOut(vis.A, id)); vis.excl.add(id); }
    else { const x = vis.out.get(id); if (x) putBack(vis.A, x); vis.out.delete(id); vis.excl.delete(id); }
    visPeopleFor = null; renderVisitors();
    $(`.vis-recent [data-vis-out="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
  };
  if (!vis.A || vis.out.has(id) === out) return;
  show(out);
  const n = Object.keys(vis.out.get(id)?.raw || {}).length, who = `#${id.slice(0, 6)}`;
  let ok = false; try { ok = await saveExclude(id, out); } catch (e) {}
  if (!ok && vis.out.has(id) === out) show(!out);
  vis.said = !ok ? ["Couldn't save that, so nothing changed. Try again.", 'err'] : [out ? `✓ Removed ${who} (${n} visit${n === 1 ? '' : 's'}).` : `✓ ${who} is back`, 'ok'];
  const line = $('#vis-said'); if (line) [line.textContent, line.className] = vis.said;
}
// Visitors who came straight here, were gone within 20 seconds and opened nothing, every time: nearly always robots.
// A visit that had only just begun when this was counted says nothing yet: that person can still be reading.
function quickVisitors(A) {
  const settled = Date.parse(A.updatedAt) - 10 * 60e3;
  const by = new Map(); for (const r of Object.values(A.raw || {})) by.set(r[0], [...(by.get(r[0]) || []), r]);
  const quick = ([, t, sec, , , x]) => t <= settled && !!x && x.r === 'direct' && sec < 20 && !x.co && !x.se && !(x.tb & (x.tb - 1));
  return [...by].filter(([id, rows]) => !A.visitors?.[id] && rows.every(quick)).map(([id]) => id);
}
async function removeQuick() {
  if (!requireOwner() || !vis.A) return;
  const ids = quickVisitors(vis.A); if (!ids.length) return;
  if (!confirm(`Remove ${ids.length} visitor${ids.length === 1 ? '' : 's'} from the numbers? They came straight to the site, stayed under 20 seconds and opened nothing.`)) return;
  let ok = false; try { ok = await saveExclude(ids, true); } catch (e) {}
  if (ok) for (const id of ids) { if (!vis.out.has(id)) vis.out.set(id, takeOut(vis.A, id)); vis.excl.add(id); }
  vis.said = ok ? [`✓ Removed ${ids.length} visitor${ids.length === 1 ? '' : 's'}.`, 'ok'] : ["Couldn't save that, so nothing changed. Try again.", 'err'];
  visPeopleFor = null; if ($('#dlg-visitors').open) renderVisitors();
}
async function openVisitors() {
  if (!requireOwner()) return;
  $('#dlg-visitors').showModal();
  vis.all = false; vis.said = null;
  if (vis.A) renderVisitors(); else $('#vis-body').innerHTML = '<div class="chart-msg" style="position:static;padding:30px">Loading…</div>';
  if (!vis.A || Date.now() - visAnalyticsAt >= 60e3) {
    try { await loadVisitors(); if ($('#dlg-visitors').open) renderVisitors(); }
    catch (e) {
      const text = !state.token ? 'Your sign-in expired. Sign in again to see the newest visitor numbers.' : `Couldn't load the ${vis.A ? 'newest ' : ''}visitor numbers. ${e.status < 500 ? e.message + '.' : loadErrorText(e)}`;
      if (vis.A) ownerSay(text, 'err'); else $('#vis-body').innerHTML = `<div class="rev-empty">${esc(text)}</div>`;     // (older numbers stay on screen)
      return;
    }
  }
  // "on the site now" and today's visits: the last values stay on screen while the new ones load
  loadLiveVisits().then(showLiveVisits).catch(() => {});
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
  const now = Date.now(), who = (d) => d.fields?.v?.stringValue;
  const mine = docs.filter((d) => who(d) && !vis.excl.has(who(d)));
  const live = {
    here: new Set(mine.filter((d) => now - Date.parse(d.createTime) < 6 * 60e3).map(who)),
    pending: new Map(mine.map((d) => [d.fields.s?.stringValue, who(d)])),
    // (without the visitors removed since)
    get now() { return [...this.here].filter((v) => !vis.excl.has(v)).length; },
    get waiting() { return [...this.pending.values()].filter((v) => !vis.excl.has(v)).length; },
    visits: {},       // visitId -> [visitor, start, new], for visits not added up yet
  };
  for (const d of mine) {
    const f = d.fields, sid = f.s?.stringValue, t = Number(f.t?.integerValue);
    if (!sid || !t) continue;
    const o = live.visits[sid];
    live.visits[sid] = [who(d), o ? Math.min(o[1], t) : t, !!f.nw?.booleanValue || !!o?.[2]];
  }
  vis.live = live;
  // Every record read counts towards the database's free daily limit, which the whole site shares. So with N records
  // waiting, refreshVisitors() leaves them alone for N seconds (half an hour at most).
  vis.liveAgain = now + Math.min(1800, docs.length) * 1000;
}
// Only the two places that use the live visits, so the rest of the window stays as it is (scrolled, "Show all" open)
function showLiveVisits() {
  if (!$('#dlg-visitors').open || !vis.A) return;
  const el = $('#vis-live'), hours = $('#vis-hourly');
  if (el) el.innerHTML = visLiveHtml();
  if (hours && vis.day !== 'typ') hours.innerHTML = visHourlyHtml(vis.A, vis.typical);
}
// While the window is open, every minute: "on the site now" and today's hours. The count that runs every 30 minutes takes
// the single visits away and puts them in the totals, so when there's a new version of those they're loaded again too.
async function refreshVisitors() {
  if (!$('#dlg-visitors').open || !vis.A || !state.isOwner || document.visibilityState !== 'visible') return;
  const r = await ownerFetch(`${FS_ROOT}/tracker/analytics?mask.fieldPaths=exclude`);
  if (r.ok && (await r.json()).updateTime !== vis.version) { await loadVisitors(); await loadLiveVisits(); if ($('#dlg-visitors').open) renderVisitors(); return; }
  if (Date.now() < (vis.liveAgain || 0)) return;
  await loadLiveVisits();
  showLiveVisits();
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
// The first day that's still made of single visits (they're added into the totals after 3 days)
const visSettleDay = (A) => pacificDay(Date.parse(A.updatedAt || Date.now()) - 3 * 864e5);
// [visits, visitors, new visitors] for the hour starting at hs, or null if there's no record of it
function visHour(A, hs, visits, settleDay) {
  if (visDay(hs) >= settleDay) {                  // still settling: count from each visit (exact, includes visits not added up yet)
    const he = hs + 36e5, p = new Set(), w = new Set(); let n = 0;
    for (const [v, t, nw] of visits) if (t >= hs && t < he) { n++; p.add(v); if (nw) w.add(v); }
    // (when the totals got too big, that day's first visits aren't single ones any more: the last count still knows its hours)
    const h = A.part?.[visDay(hs)] && A.hourly?.[Math.floor(hs / 36e5)];
    return [n, p.size, w.size].map((x, i) => Math.max(x, h?.[i] || 0));
  }
  const h = A.hourly?.[Math.floor(hs / 36e5)];
  if (h) return h;
  const d = A.days?.[visDay(hs)];                 // older than the hourly record: visits only, from the day totals
  if (d?.hours) return [d.hours[pacificHourOf(hs)] || 0, null, null];
  return null;
}
function visDayStart(back) { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - back); return d.getTime(); }
function visHourlyHtml(A, typical) {
  const day = vis.day, now = Date.now();
  const btns = [...Array(7).keys()].map((b) => [b, b === 0 ? 'Today' : b === 1 ? 'Yesterday' : new Date(visDayStart(b)).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' })]);
  btns.push(['typ', 'Typical day']);
  const seg = `<div class="seg" id="vis-days">${btns.map(([b, l]) => `<button data-d="${b}" class="${String(day) === String(b) ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  let rows, title, sub, dayPeople = null;
  if (day === 'typ') {
    rows = typical.map((n) => ({ v: n, p: null, w: null, fut: false }));
    title = 'Typical day'; sub = `all visits per hour, ${vis.range === 'all' ? 'all time' : 'last ' + vis.range + ' days'} added together · your time`;
  } else {
    const start = visDayStart(day), settleDay = visSettleDay(A);
    const all = new Map(Object.entries(A.raw || {}).map(([sid, r]) => [sid, [r[0], r[1], r[4]]]));
    for (const [sid, r] of Object.entries(vis.live?.visits || {})) if (!all.has(sid) && !vis.excl.has(r[0])) all.set(sid, r);
    const visits = [...all.values()];
    rows = [...Array(24).keys()].map((i) => {
      const hs = start + i * 36e5;            // (a daylight-saving day is off by an hour; good enough here)
      if (hs > now) return { fut: true };
      const h = visHour(A, hs, visits, settleDay);
      return h ? { v: h[0], p: h[1], w: h[2], now: now < hs + 36e5 } : { none: true };
    });
    // different visitors over the whole day: exact when every hour of it is still made of single visits
    const left = (t) => A.part?.[visDay(t)]?.visits;      // visits of that day that were added up early (only when the totals are full)
    if (visDay(start) >= settleDay && !left(start) && !left(start + 864e5 - 1)) dayPeople = new Set(visits.filter(([, t]) => t >= start && t < start + 864e5).map(([v]) => v)).size;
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
  const hourName = new Intl.DateTimeFormat(undefined, { hour: 'numeric' }), names = [...Array(24).keys()].map((h) => hourName.format(new Date(2000, 0, 1, h))), hl = (h) => names[h];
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
    ? `<div class="vh-sum"><div><b>${tot('v').toLocaleString('en-US')}</b><span>visits</span></div>${dayPeople != null ? `<div><b>${dayPeople.toLocaleString('en-US')}</b><span>different visitors</span></div>` : ''}${hasP && day !== 'typ' ? `<div><b>${tot('w').toLocaleString('en-US')}</b><span>new visitors</span></div>` : ''}${known.some((r) => r.v) ? `<div><b>${hl(busiest)}</b><span>busiest hour</span></div>` : ''}</div>`
    : '';
  return visCard(title, sub, `
    ${seg}
    <div class="vh-top">${sum}${legend}</div>
    <div class="vh-chart">
      <div class="vh-y">${grid.slice().reverse().map((g) => `<span>${g}</span>`).join('')}</div>
      <div class="vh-plot">${svg}${dots}${futX != null ? `<div class="vh-futlbl" style="left:${(futX / W) * 100}%">later today</div>` : ''}<div class="vh-cols">${cols}</div>
        ${!known.length ? '<div class="vh-empty">No visits recorded for this day</div>' : ''}</div>
    </div>
    <div class="vh-x">${[0, 3, 6, 9, 12, 15, 18, 21].map((h) => `<span style="left:${(x(h) / W) * 100}%">${hl(h)}</span>`).join('')}</div>`);
}
const visLiveHtml = () => (vis.live ? `<b class="${vis.live.now ? 'on' : ''}"><i></i>${vis.live.now.toLocaleString('en-US')} on the site now</b>${vis.live.waiting ? ` · ${vis.live.waiting.toLocaleString('en-US')} visit${vis.live.waiting === 1 ? '' : 's'} not added up yet` : ''} · ` : '') + `Updated ${timeAgo(vis.A.updatedAt)} · added up every 30 minutes`;
// Visitors window layout, most looked at first: the numbers and both graphs, the single visits, where people come from, what
// they do. Groups (big heading) hold cards (one chart or list each, with their own title)
const visGroup = (title, sub, inner, cls = '') => `<section class="vis-group ${cls}"><h3 class="vis-gh">${title}${sub ? `<span>${sub}</span>` : ''}</h3>${inner}</section>`;
const visCard = (title, sub, inner, cls = '') => `<div class="vis-card ${cls}"><div class="vis-ch"><h4>${title}</h4>${sub ? `<span>${sub}</span>` : ''}</div>${inner}</div>`;
let visPeople = [], visPeopleFor = null;
function peopleOf(A) {
  const ppl = new Map(Object.entries(A.visitors || {}).map(([id, p]) => [id, { id, first: p[0], last: p[1], visits: p[2], sec: p[3], days: p[4], seen: null }]));
  for (const [v, t, sec] of Object.values(A.raw || {})) {
    const day = visDay(t);
    const p = ppl.get(v) || { id: v, first: day, last: day, visits: 0, sec: 0, days: 0, seen: new Set() };
    if (!p.seen) p.seen = new Set([p.last]);
    if (!p.seen.has(day)) { p.seen.add(day); p.days++; }
    if (day < p.first) p.first = day;
    if (day > p.last) p.last = day;
    p.visits++; p.sec += sec;
    ppl.set(v, p);
  }
  return [...ppl.values()];
}
// Visitors who haven't been here for a long time leave that list and are only counted (scripts/analytics.mjs), as gone =
// { last day here: [how many came 1, 2–3, 4–9, 10–29, 30+ times, then how many stayed under 1 min, 1–5 min, 5–30 min, 30 min–2 h, 2 h+] }
const goneSince = (A, day) => Object.entries(A.gone || {}).reduce((sum, [last, g]) => (last < day ? sum : sum.map((n, i) => n + (g[i] || 0))), Array(10).fill(0));
const howMany = (gone) => gone.slice(0, 5).reduce((a, n) => a + n, 0);
function renderVisitors() {
  const A = vis.A, body = $('#vis-body');
  if (!A || !Object.keys(A.days || {}).length) {
    body.innerHTML = `<div class="rev-empty">No visitor numbers yet. Counting starts once the <b>visits</b> rule is added in Firebase, and the first totals appear the morning after.</div>`;
    return;
  }
  const now = Date.now(), dayBefore = (n) => pacificDay(now - n * 864e5);
  // everyone: settled visitors + visits from the last 3 days (worked out once per loaded dataset, not per redraw)
  if (visPeopleFor !== A) { visPeople = peopleOf(A); visPeopleFor = A; }
  const people = visPeople;
  // the first day of each stretch, worked out once (doing it again for every visitor took seconds)
  const week0 = dayBefore(6), month0 = dayBefore(29), range0 = vis.range === 'all' ? '' : dayBefore(vis.range - 1);
  const days = Object.entries(A.days).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const inRange = days.filter(([d]) => d >= range0);
  const last7 = days.filter(([d]) => d >= week0).map(([, d]) => d);
  const visits7 = last7.reduce((a, d) => a + d.visits, 0), sec7 = last7.reduce((a, d) => a + d.seconds, 0);
  const goneWeek = goneSince(A, week0), goneRange = goneSince(A, range0);
  const weekList = people.filter((p) => p.last >= week0), week = weekList.length + howMany(goneWeek), month = people.filter((p) => p.last >= month0).length + howMany(goneSince(A, month0));
  const returning = week ? (weekList.filter((p) => p.visits > 1 || p.first < week0).length + howMany(goneWeek) - goneWeek[0]) / week : 0;
  const tile = (l, v, s = '') => `<div class="cr-stat"><div class="l">${l}</div><div class="v">${v}</div>${s ? `<div class="s">${s}</div>` : ''}</div>`;
  const todayRow = A.days[dayBefore(1)];      // yesterday: the last full day (the nightly tally runs just after midnight)
  // hours (viewer's time) over the chosen range
  const shift = pacificToLocalShift();
  const hours = Array(24).fill(0);
  for (const [, d] of inRange) (d.hours || []).forEach((n, h) => { hours[((h + shift) % 24 + 24) % 24] += n; });
  // how much people use it
  const bucket = (list, edges, get, gone) => edges.map(([lo, hi, label], i) => [label, list.filter((p) => get(p) >= lo && get(p) <= hi).length + gone[i]]);
  const rangePeople = people.filter((p) => p.last >= range0);
  const bv = bucket(rangePeople, [[1, 1, '1 visit'], [2, 3, '2–3 visits'], [4, 9, '4–9 visits'], [10, 29, '10–29 visits'], [30, 1e9, '30+ visits']], (p) => p.visits, goneRange);
  const bt = bucket(rangePeople, [[0, 59, 'under 1 min'], [60, 299, '1–5 min'], [300, 1799, '5–30 min'], [1800, 7199, '30 min–2 h'], [7200, 1e12, '2 h+']], (p) => p.sec, goneRange.slice(5));
  const bars = (rows, show = (n) => n.toLocaleString('en-US')) => { const m = Math.max(1, ...rows.map((r) => r[1])); return rows.map(([l, n]) => `<div class="vis-b"><span>${l}</span><span class="track"><i style="width:${(n / m) * 100}%"></i></span><b>${show(n)}</b></div>`).join(''); };
  const top = rangePeople.sort((a, b) => b.sec - a.sec).slice(0, 12);
  const { from, use } = visitDetailHtml(inRange.map(([, x]) => x), bars);
  const recent = recentVisitsHtml(A);
  const short = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }), d = (x) => short.format(new Date(x + 'T12:00'));
  const legend = `<i class="dot" style="background:var(--accent)"></i>Visitors <i class="dot" style="background:var(--gold)"></i>Visits`;
  const rangeTxt = vis.range === 'all' ? 'all time' : 'last ' + vis.range + ' days';
  const at = $('.vis-recent', body)?.scrollTop || 0;
  const helpOpen = $('.vis-note', body)?.open;
  const focus = document.activeElement?.closest('#vis-range button')?.dataset.r;
  $('#vis-bar').innerHTML = `<div class="seg" id="vis-range">${[[30, '30 days'], [90, '90 days'], ['all', 'All time']].map(([r, l]) => `<button data-r="${r}" class="${vis.range === r ? 'on' : ''}">${l}</button>`).join('')}</div>
      <span class="vis-live" id="vis-live">${visLiveHtml()}</span>`;
  if (focus) $(`#vis-range [data-r="${focus}"]`).focus({ preventScroll: true });
  const people5 = (rows) => `<div class="vis-buckets">${bars(rows)}</div>`;
  body.innerHTML = `
    ${visGroup('Overview', '', `
      <div class="vis-kpis">
        ${tile('Yesterday', (todayRow?.visitors ?? 0).toLocaleString('en-US'), `visitors · ${(todayRow?.visits ?? 0).toLocaleString('en-US')} visits`)}
        ${tile('Last 7 days', week.toLocaleString('en-US'), 'different visitors')}
        ${tile('Last 30 days', month.toLocaleString('en-US'), 'different visitors')}
        ${tile('Visits, 7 days', visits7.toLocaleString('en-US'), `${(visits7 / Math.max(1, week)).toFixed(1)} per visitor`)}
        ${tile('Average visit', fmtTime(visits7 ? sec7 / visits7 : 0), 'active time, 7 days')}
        ${tile('Came back', Math.round(returning * 100) + '%', 'of this week\'s visitors')}
      </div>
      <div class="vis-graphs">
        ${visCard('Activity per day', legend, '<div class="chart" id="vis-chart"></div>', 'vis-daily')}
        <div id="vis-hourly">${visHourlyHtml(A, (vis.typical = hours))}</div>
      </div>`, 'first')}
    ${recent}
    ${from}
    ${visGroup('What visitors do', rangeTxt, `
      <div class="vis-do">
        ${use.tabs}
        ${use.length}
        ${visCard('Visits per person', '', people5(bv))}
        ${visCard('Time spent per person', '', people5(bt))}
        ${use.creators}
        ${visCard('Most active visitors', 'by total time', `<div class="vis-tblwrap"><table class="vis-table"><thead><tr><th>Visitor</th><th>Visits</th><th>Days</th><th>Total time</th><th class="opt">Per visit</th><th class="opt">First seen</th><th>Last seen</th></tr></thead>
          <tbody>${top.map((p) => `<tr><td><code>#${esc(p.id.slice(0, 6))}</code></td><td>${p.visits}</td><td>${p.days}</td><td>${fmtTime(p.sec)}</td><td class="opt">${fmtTime(p.sec / Math.max(1, p.visits))}</td><td class="opt">${d(p.first)}</td><td>${d(p.last)}</td></tr>`).join('')}</tbody></table></div>`, 'vis-people')}
      </div>`)}
    <details class="vis-note"${helpOpen ? ' open' : ''}><summary><b>Your own visits aren't counted.</b>${vis.excl.size ? ` ${vis.excl.size} visitor${vis.excl.size === 1 ? ' is' : 's are'} left out.` : ''}</summary>
      <p>Any browser you sign in on is left out, including its visits from before you signed in.
      On a phone or browser where you don't sign in, open the site once with <code>?me</code> at the end: <code>${esc(location.origin + location.pathname)}?me</code>.
      For anything else, use <b>Remove</b> in Recent visits. Visitors are anonymous ids, no personal data.</p></details>`;
  if (at) $('.vis-recent', body).scrollTop = at;
  drawChart($('#vis-chart'), [
    { name: 'Visitors', color: 'var(--accent)', pts: inRange.map(([day, x]) => [dayMs(day), x.visitors]) },
    { name: 'Visits', color: 'var(--gold)', pts: inRange.map(([day, x]) => [dayMs(day), x.visits]) },
  ], fmtN, false, { zero: true });
}

// Where visitors come from, what they use and who they look at (visits recorded since this detail was added)
const VIS_SRC = { direct: 'Direct / bookmark', google: 'Google', bing: 'Bing', duckduckgo: 'DuckDuckGo', yahoo: 'Yahoo', yandex: 'Yandex', youtube: 'YouTube',
  reddit: 'Reddit', discord: 'Discord', x: 'X / Twitter', github: 'GitHub', chatgpt: 'ChatGPT', gemini: 'Gemini', copilot: 'Copilot', claude: 'Claude', perplexity: 'Perplexity', tiktok: 'TikTok',
  facebook: 'Facebook', instagram: 'Instagram', gdbrowser: 'GDBrowser', 'creator page': 'A creator page on this site',
  milestone: 'A milestone post', ytprofile: 'Your YouTube profile', ytsecond: 'Your second channel' };
const VIS_LAND = { creators: 'Creators list', 'creator page': "A creator's page", 'all creators': 'List of all creators', 'most subscribed': 'Most subscribed page', spanish: 'Spanish page', russian: 'Russian page', 'to watch': 'YouTubers to watch page', small: 'Small YouTubers page', gilla: 'Gilla page', stopped: 'Stopped uploading page', 'front page': 'ChannelRanks front page',
  'top list': 'Most subscribed page', creator: 'Shared creator link', rankings: 'Rankings', uploads: 'Top uploads', compare: 'Compare',
  milestones: 'Milestones', favourites: 'Favourites', game: 'Game' };
const VIS_TABS = { creators: 'Creators', rankings: 'Rankings', uploads: 'Top uploads', compare: 'Compare', milestones: 'Milestones', favourites: 'Favourites' };
// All trackers on channelranks.com count together. A page of the Gorilla Tag one has "gt " in front of its name.
const landName = (l) => l === 'front page' || !VIS_LAND[l.replace(/^gt /, '')] ? VIS_LAND[l] || l : `${l.startsWith('gt ') ? 'Gorilla Tag' : 'Geometry Dash'}: ${VIS_LAND[l.replace(/^gt /, '')]}`;
// …and somebody a visitor looked at can be from another tracker: its list is only fetched when such an id turns up
const OTHER_TRACKERS = [['/gorilla-tag/', 'Gorilla Tag']];
let visOthers = null;                                         // channel id → { name, at, game }
async function loadVisOthers() {
  visOthers = new Map();
  await Promise.all(OTHER_TRACKERS.map(async ([at, game]) => {
    try { const j = await (await fetch(at + 'data/creators.json')).json(); for (const c of GDPack.unpack(j.list, [])) if (c.channelId) visOthers.set(c.channelId, { name: c.name, at, game }); } catch (e) {}
  }));
  if (visOthers.size && $('#dlg-visitors').open) renderVisitors();
}
function visCreator(id) {
  const c = findCreator(id); if (c) return `<a href="#c=${esc(c.channelId)}" data-vis-cr>${esc(c.name)}</a>`;
  if (!visOthers) loadVisOthers();
  const o = visOthers.get(id); return o ? `<a href="${o.at}#c=${esc(id)}" target="_blank" rel="noopener" title="${o.game}">${esc(o.name)}</a>` : '';
}
function visitDetailHtml(rows, bars) {
  const sum = (k) => rows.reduce((a, d) => a + (d[k] || 0), 0);
  const merge = (k) => { const m = {}; for (const d of rows) for (const [n, c] of Object.entries(d[k] || {})) m[n] = (m[n] || 0) + c; return Object.entries(m).filter(([, c]) => c > 0).sort((a, b) => b[1] - a[1]); };
  const visits = sum('detailed');
  if (!visits) return { use: { tabs: '', length: '', creators: '' }, from: `${visGroup('Where visitors come from', '', '')}<div class="rev-empty">Sources, pages, tabs, creators viewed, languages and regions are recorded for visits from now on (once the updated <b>visits</b> rule is published in Firebase). They show up here the morning after.</div>` };
  const pct = (n) => Math.round((n / visits) * 100) + '%';
  const list = (entries, label, show, max = 10) => { const r = entries.slice(0, max).map(([k, n]) => [label(k), n]); return r.length ? bars(r, show) : '<div class="empty-note">Nothing yet</div>'; };
  let langName = (c) => c; try { const dn = new Intl.DisplayNames(undefined, { type: 'language' }); langName = (c) => { try { return dn.of(c) || c; } catch (e) { return c; } }; } catch (e) {}
  const tzName = (z) => { const parts = z.split('/'); return parts.length > 1 ? `${parts[parts.length - 1].replace(/_/g, ' ')} (${parts[0]})` : z; };
  const cre = merge('cre').slice(0, 14);
  const lens = [0, 1, 2, 3, 4].map((i) => rows.reduce((a, d) => a + (d.lengths?.[i] || 0), 0));
  const per = (k) => (sum(k) / visits).toFixed(1);
  const card = (t, sub, inner) => visCard(t, sub, `<div class="vis-buckets">${inner}</div>`);
  return {
    from: visGroup('Where visitors come from', `${visits.toLocaleString('en-US')} visit${visits === 1 ? '' : 's'} with detail in this range`, `
      <div class="vis-cols">
        ${card('Source', 'referring site or ?ref= tag', list(merge('src'), (k) => esc(VIS_SRC[k] || k)))}
        ${card('First page', 'where the visit started', list(merge('land'), (k) => esc(landName(k)), undefined, 16))}
        ${card('Languages', 'browser setting', list(merge('lang'), (k) => esc(langName(k))))}
        ${card('Regions', 'from the time zone', list(merge('tz'), (k) => esc(tzName(k))))}
      </div>`),
    use: {
      tabs: card('Tabs used', `${per('searches')} searches per visit`, list(merge('tabs'), (k) => esc(VIS_TABS[k] || k), pct)),
      length: card('Visit length', 'share of visits', bars([['under 10 s', lens[0]], ['10 s–1 min', lens[1]], ['1–5 min', lens[2]], ['5–30 min', lens[3]], ['30 min+', lens[4]]], pct)),
      creators: visCard('Most viewed creators', `${per('opened')} opened per visit`, `<div class="vis-buckets vis-cre">${cre.length ? bars(cre.map(([id, n]) => [visCreator(id) || `<code>${esc(id.slice(0, 10))}…</code>`, n])) : '<div class="empty-note">No creators opened yet</div>'}</div>`, 'vis-most'),
    },
  };
}

// Every visit from the last 3 days (kept that long before being added into the totals), newest first.
// Start time is exact; "active" is time the tab was in front and being used, so it isn't an exact leave time.
const VIS_SHOW = 50;                                          // rows before "Show all"
function visitRowsHtml(rows) {
  const when = new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const tabs = (tb) => Object.entries(VISIT_TABS).filter(([, bit]) => tb & bit).map(([k]) => VIS_TABS[k]).join(', ');
  const cres = (cv) => (cv || []).map(visCreator).filter(Boolean).join(', ');
  return rows.map(([v, t, sec, mob, nw, x]) => { const out = vis.out.has(v); return `<tr${out ? ' class="out"' : ''}><td>${when.format(t)}</td><td>${fmtTime(sec)}</td><td><code>#${esc(v.slice(0, 6))}</code>${nw ? ' <span class="vis-new">new</span>' : ''}</td>
    <td class="opt">${mob ? 'Phone' : 'Desktop'}</td><td>${x ? esc(VIS_SRC[x.r] || x.r) : '–'}</td><td class="opt">${x ? esc(landName(String(x.l))) : '–'}</td>
    <td class="opt vis-wrap">${x ? esc(tabs(x.tb)) || '–' : '–'}</td><td class="vis-wrap">${x ? (x.co ? `${Number(x.co)}${x.cv?.length ? ': ' + cres(x.cv) : ''}` : '0') : '–'}</td><td class="opt">${x?.se ? Number(x.se) : x ? '0' : '–'}</td>
    <td><button class="btn sm ghost" type="button" data-vis-out="${esc(v)}" aria-label="${out ? 'Put back' : 'Remove'} visitor #${esc(v.slice(0, 6))}" title="${out ? 'Put this visitor back' : 'You or a robot? Removes every visit of this visitor'}">${out ? 'Undo' : 'Remove'}</button></td></tr>`; }).join('');
}
function recentVisitsHtml(A) {
  const rows = vis.recent = [...Object.values(A.raw || {}), ...[...vis.out.values()].flatMap((x) => Object.values(x.raw))].sort((a, b) => b[1] - a[1]), rest = !vis.all && rows.length > VIS_SHOW;
  if (!rows.length) return '';
  const quick = quickVisitors(A).length;
  return `
    <section class="vis-group"><div class="vis-tools"><h3 class="vis-gh">Recent visits</h3>
      ${quick ? `<button class="btn sm" type="button" id="vis-quick" title="They came straight to the site, stayed under 20 seconds and opened nothing. Those are nearly always robots.">Remove ${quick.toLocaleString('en-US')} likely robot${quick === 1 ? '' : 's'}</button>` : ''}
      ${rest ? `<button class="btn sm ghost" type="button" id="vis-more-btn">Show all ${rows.length.toLocaleString('en-US')} visits</button>` : ''}
      <span id="vis-said" role="status" class="${vis.said?.[1] || ''}">${vis.said ? esc(vis.said[0]) : 'last 3 days · your time · active = tab in front and in use'}</span></div>
    <div class="vis-recent"><table class="vis-table"><thead><tr><th>Started</th><th>Active</th><th>Visitor</th><th class="opt">Device</th><th>From</th><th class="opt">First page</th><th class="opt">Tabs</th><th>Creators opened</th><th class="opt">Searches</th><th><span class="sr-only">Remove</span></th></tr></thead>
      <tbody>${visitRowsHtml(rest ? rows.slice(0, VIS_SHOW) : rows)}</tbody></table></div></section>`;
}
function showAllVisits() {
  vis.all = true;
  $('.vis-recent tbody', $('#vis-body')).insertAdjacentHTML('beforeend', visitRowsHtml(vis.recent.slice(VIS_SHOW)));
  $('#vis-more-btn').remove();
}

/* ═══════════════ ADMIN: EDIT ═══════════════ */
// The boxes in the edit window, and what they set
const EDIT_BOXES = [[['#e-name', '#e-lock'], ['name', 'nameLocked']], [['#e-url'], ['url']], [['#e-type'], ['type']],
  [['#e-upl'], ['uploading', 'uploadingMode']], [['#e-lang'], ['language']]];
const editValue = (box) => ($(box).type === 'checkbox' ? $(box).checked : $(box).value);
let editStart = {}, editWas = {};                             // what was in them, and the creator itself, when the window opened
const editTyped = (boxes) => boxes.some((b) => editValue(b) !== editStart[b]);
// The creator the window is about. (The list can have been refreshed while it was open: then somebody else can have that number.)
const edited = () => state.creators.find((c) => c.id === state.editId && ((c.channelId && c.channelId === editWas.channelId) || c.url === editWas.url || c.name === editWas.name));
let editNo = 0;                                              // which opening of the window this is (see lookUpNew)
function openEdit(id) {
  if (!canChange()) return;
  const c = id == null ? null : state.creators.find((x) => x.id === id);
  if (id != null && !c) { toast("That creator isn't on the list any more.", 'err'); return; }
  state.editId = c ? c.id : null;
  $('#edit-title').textContent = c ? 'Edit creator' : 'Add creator';
  $('#e-name').value = c?.name || '';
  $('#e-url').value = c?.url || '';
  $('#e-type').value = c?.type || 'regular';
  const mode = c ? (c.uploadingMode || (c.uploading === 'no' ? 'manual' : 'auto')) : 'auto';
  $('#e-upl').value = mode === 'auto' ? 'auto' : (c?.uploading || 'yes');
  $('#e-lock').checked = !!c?.nameLocked;
  $('#e-lock').dataset.auto = '';
  $('#e-lock-row').style.display = c ? '' : 'none';
  $('#e-name').dataset.orig = c?.name || '';
  $('#e-lang').value = c?.language || 'English';
  $('#e-subs').value = c?.subscribers ?? '';
  $('#e-delete').style.display = c ? '' : 'none';
  // adding: the link comes first and is enough, YouTube knows the name
  const nameBox = $('#e-name'), urlBox = $('#e-url'), [nameRow, urlRow] = [nameBox, urlBox].map((x) => x.closest('label'));
  if (c) urlRow.before(nameRow); else nameRow.before(urlRow);
  nameBox.dataset.ph ??= nameBox.placeholder;
  nameBox.placeholder = c ? nameBox.dataset.ph : 'filled in from YouTube when left empty';
  nameBox.required = !!c;
  $('#e-save').textContent = c ? 'Save' : 'Add';
  editNo++; lookingUp(false);
  $('#dlg-edit').showModal();
  ownerSay('');
  editStart = Object.fromEntries(EDIT_BOXES.flatMap(([boxes]) => boxes).map((b) => [b, editValue(b)]));
  editWas = { ...c };
  (c ? nameBox : urlBox).focus();
}
// While YouTube is asked about a new creator's link: no second press, and the link stays as it is
function lookingUp(on) { const b = $('#e-save'); b.disabled = on; b.setAttribute('aria-busy', on); $('#e-url').readOnly = on; }
// A name changed by hand is kept from then on (YouTube renames don't overwrite it), unless you type the old one again
function lockTypedName() {
  if (state.editId == null) return;
  const lock = $('#e-lock'), changed = $('#e-name').value.trim() !== $('#e-name').dataset.orig.trim();
  if (changed && !lock.checked) { lock.checked = true; lock.dataset.auto = '1'; }
  else if (!changed && lock.dataset.auto) { lock.checked = false; lock.dataset.auto = ''; }
}
// "youtube.com/@name" or "@name" → the full link (without https:// it can't be opened from the list)
function fullLink(s) {
  const u = s.trim();
  return !u || /^https?:\/\//i.test(u) ? u : u[0] === '@' ? 'https://www.youtube.com/' + u : 'https://' + u.replace(/^\/+/, '');
}
// The channel behind a pasted link, asked from YouTube (1 unit, 2 for a link to a video) → { id, name, url }, null when there's none
const VIDEO_LINK = /(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|live\/))([\w-]{11})/i;
// A typed address, when it really is on YouTube and not only has that word in it, written the usual way. Else ''
function onYouTube(s) {
  let u; try { u = new URL(fullLink(s)); } catch (e) { return ''; }
  const host = /^((www\.|m\.)?youtube\.com|(www\.)?youtu\.be)$/.exec(u.hostname);
  return host && /^https?:$/.test(u.protocol) ? `https://${host[1].endsWith('.be') ? 'youtu.be' : 'www.youtube.com'}${u.pathname}${u.search}` : '';
}
async function channelAt(url) {
  const p = parseUrl(url), video = p ? null : VIDEO_LINK.exec(url)?.[1];
  const id = p?.channelId || (video && (await ytGet(`videos?part=snippet&id=${video}`)).items?.[0]?.snippet?.channelId);
  if (!id && !p?.handle) return null;
  const it = (await ytGet(`channels?part=id,snippet&${id ? 'id=' + encodeURIComponent(id) : 'forHandle=' + encodeURIComponent(p.handle)}`)).items?.[0];
  if (!it) return null;
  const handle = it.snippet?.customUrl || '';
  return { id: it.id, name: it.snippet?.title || '', url: 'https://www.youtube.com/' + (handle[0] === '@' ? handle : 'channel/' + it.id) };
}
// Adding: looks the link up first, so that no double, wrong or empty row gets on the public list.
// → the channel, only { url } when YouTube can't be asked but there's a name to go on with, null when it stops here (and it has been said why)
async function lookUpNew() {
  const box = $('#e-url'), url = onYouTube(box.value), no = editNo;
  const stop = (text, at = box) => { ownerSay(text, 'err'); at.focus(); return null; };
  const listed = (c) => stop(`That channel is already on the list as "${c.name}".`);
  if (!box.value.trim()) return stop('Paste the link to the channel first.');
  if (!parseUrl(url) && !VIDEO_LINK.test(url)) return stop("That kind of link can't be looked up. Open the channel on YouTube and copy the link with the @ in it.");
  const have = trackedBy(url); if (have) return listed(have);
  lookingUp(true);
  ownerSay('Looking the channel up on YouTube…');
  let ch = null, why = null;
  try { ch = await channelAt(url); } catch (e) { why = e; }
  if (!$('#dlg-edit').open || editNo !== no) return null;     // the window was closed in the meantime
  lookingUp(false);
  ownerSay('');
  // (a link to a video says nothing about the channel, so that one can't go on the list by its name alone)
  const typed = /^https:\/\/www\.youtube\.com\/(@[^/?#]+|channel\/UC[\w-]+)/i.exec(url)?.[0];
  if (why && !typed) return stop(`Couldn't ask YouTube (${why.message}). Try again later, or copy the link of the channel with the @ in it.`);
  if (why) return $('#e-name').value.trim() ? { url: typed } : stop(`Couldn't ask YouTube (${why.message}). Type the name yourself to add it anyway.`, $('#e-name'));
  if (!ch) return stop('YouTube has no channel at this link. Check it and try again.');
  const twin = findCreator(ch.id) || trackedBy(ch.url);
  return twin ? listed(twin) : ch;
}
async function saveEdit() {
  if ($('#e-save').disabled || !canChange()) return;
  const adding = state.editId == null, found = adding ? await lookUpNew() : {};
  if (!found || (adding && !canChange())) return;             // (asked again: the sign-in can have run out while YouTube was answering)
  const name = $('#e-name').value.trim() || found.name;
  if (!name) { $('#e-name').focus(); return; }
  const upl = $('#e-upl').value;
  const cur = state.editId != null ? edited() : null;
  if (state.editId != null && !cur) { ownerSay("This creator isn't on the list any more, so there's nothing to change.", 'err'); return; }
  const link = $('#e-url').value.trim(), typedUrl = cur && link && editTyped(['#e-url']) ? onYouTube(link) : fullLink(link);
  if (link && !typedUrl) { ownerSay("That isn't a link to YouTube. Open the channel on YouTube and copy the link with the @ in it.", 'err'); $('#e-url').focus(); return; }
  const fields = {
    name,
    url: found.url || typedUrl,
    type: $('#e-type').value,
    uploading: upl === 'auto' ? autoUploadingFor(cur) : upl,
    uploadingMode: upl === 'auto' ? 'auto' : 'manual',
    language: $('#e-lang').value.trim() || 'English',
  };
  if (cur) {
    fields.nameLocked = $('#e-lock').checked;
    // The list can have been refreshed since this window opened (signing in again does that): what changed there
    // and wasn't touched here stays as it is
    for (const [boxes, keys] of EDIT_BOXES) if (!editTyped(boxes) && differ(cur, editWas, keys)) for (const x of keys) fields[x] = cur[x];
  }
  // same channel already on the list (matched by its @handle or UC… id, whatever the name)
  const moved = !!cur && cur.url !== fields.url, was = cur?.channelId, k = chKey(fields.url);
  const same = k && (!cur || moved) && state.creators.find((c) => c !== cur && (chKey(c.url) === k || c.channelId === k));
  if (same) { ownerSay(`That channel is already on the list as "${same.name}".`, 'err'); return; }
  let target = cur;
  if (cur) {
    if (moved) cur.channelId = '';
    Object.assign(cur, fields);
    if (!cur.nameLocked) delete cur.nameLocked;
  } else {
    if (state.creators.some((c) => c.name.toLowerCase() === name.toLowerCase()) && !confirm(`There's already a creator called "${name}". Add another anyway?`)) return;
    const id = Math.max(0, ...state.creators.map((c) => c.id || 0)) + 1;
    target = { id, ...fields, subscribers: null, totalViews: null, avatar: null, fetchedAt: null, channelId: found.id || '' };
    state.creators.push(target);
  }
  $('#dlg-edit').close();
  afterDataChange();
  const saved = await ownerSave(target);
  if (saved) toast(`Saved ${target.name}.`, 'ok');
  else if (!state.isOwner || !state.creators.includes(target)) return;
  // A new link: look the channel up now, otherwise visitors would see no numbers for it until tonight. (That saves again
  // afterwards, so when it was only the database that couldn't be reached for a moment, this gets both there.)
  if (target.url && (!target.fetchedAt || moved)) fetchOne(target.id, moved ? was : '');
}
// same rule as the nightly job: nothing for a year → stopped, 3+ uploads in 120 days and one in the last 60 → active
function autoUploadingFor(c) {
  if (!c || c.lastUploadAt == null || c.uploads120d == null) return c?.uploading || 'yes';
  const age = (Date.now() - c.lastUploadAt) / 864e5;
  return age > 365 ? 'no' : age <= 60 && c.uploads120d >= 3 ? 'yes' : 'rare';
}
async function deleteEdit() {
  if (!canChange()) return;
  const c = edited();
  if (!c) { ownerSay("This creator isn't on the list any more.", 'err'); return; }
  if (!confirm(removeQuestion(c))) return;
  state.creators = state.creators.filter((x) => x.id !== c.id);
  $('#dlg-edit').close();
  afterDataChange();
  if (await ownerSave()) { toast(removedText(c), 'ok'); await rememberRemoved(c); }
}

/* ═══════════════ ADMIN: YOUTUBE FETCH ═══════════════ */
function parseUrl(url) {
  const u = (url || '').replace(/\/+$/, '');
  const mh = u.match(/youtube\.com\/@([^/?#]+)/i);
  if (mh) { let h = mh[1]; try { h = decodeURIComponent(h); } catch (e) {} return { handle: h }; }
  const mc = u.match(/youtube\.com\/channel\/(UC[^/?#]+)/i);
  return mc ? { channelId: mc[1] } : null;
}
// Ask YouTube something. A dropped connection or a hiccup on their side gets one more try. With e.stop (no key, a bad
// key, or the day's quota is used up) every other question would fail the same way, so a full fetch stops there.
async function ytGet(path) {
  for (let again = 0; ; again++) {
    let key, res, j;
    try { key = ytKey(); } catch (e) { throw Object.assign(e, { stop: true }); }
    try { res = await fetch(`${YT}/${path}&key=${key}`, { signal: AbortSignal.timeout?.(20e3) }); j = await res.json(); }
    catch (e) { if (again) throw new Error("couldn't reach YouTube"); await sleep(800); continue; }
    if (!j.error) return j;
    if (res.status >= 500 && !again) { await sleep(800); continue; }
    const text = String(j.error.message || 'HTTP ' + res.status).replace(/<[^>]*>/g, ''), why = `${text} ${j.error.errors?.[0]?.reason || ''}`;
    ytKeyCheck(why);
    const busy = /per minute|rateLimit/i.test(why), quota = busy || /quota|limitExceeded/i.test(why);
    throw Object.assign(new Error(busy ? 'too many requests at once, try again in a minute' : quota ? "today's YouTube quota is used up, it starts again at midnight Pacific" : text),
      { status: res.status, stop: quota || /api.?key|accessNotConfigured|has not been used|blocked/i.test(why) });
  }
}
async function channelIdFor(c) {
  if (c.channelId) return c.channelId;
  const { url } = c, p = parseUrl(url);
  if (!p) return null;
  if (p.channelId) return (c.channelId = p.channelId);
  const j = await ytGet(`channels?part=id&forHandle=${encodeURIComponent(p.handle)}`);
  if (c.url !== url) return channelIdFor(c);                 // the link was changed while YouTube was looking this one up
  return (c.channelId = j.items?.[0]?.id || '') || null;
}
// skipped = part of the full fetch: it can be stopped, moves the bar, and leaves out a group of 50 that YouTube didn't answer
// for (their ids go in here, with the reason as .why). Three of those in a row: there's no point in going on (.end).
async function statsFor(ids, skipped = null) {
  const out = {};
  let row = 0;
  for (let i = 0; i < ids.length && !(skipped && state.stopFetch); i += 50) {
    let j;
    try { j = await ytGet(`channels?part=statistics,snippet&maxResults=50&id=${ids.slice(i, i + 50).join(',')}`); row = 0; }
    catch (e) {
      if (!skipped || e.stop) throw e;
      skipped.why = e; skipped.end = ++row === 3;
      skipped.push(...ids.slice(i, skipped.end ? undefined : i + 50));
      if (skipped.end) break;
      j = {};
    }
    for (const it of j.items || []) {
      // (a channel can hide its subscriber count, and YouTube then says 0: the last known number stays)
      const subs = it.statistics?.hiddenSubscriberCount ? NaN : parseInt(it.statistics?.subscriberCount), views = parseInt(it.statistics?.viewCount);
      const vids = parseInt(it.statistics?.videoCount);
      out[it.id] = {
        subscribers: isNaN(subs) ? null : subs,
        totalViews: isNaN(views) ? null : views,
        videoCount: isNaN(vids) ? null : vids,
        avatar: it.snippet?.thumbnails?.medium?.url || it.snippet?.thumbnails?.default?.url || null,
      };
    }
    if (skipped) fetchProgress(`Fetching stats… ${Math.min(i + 50, ids.length)} / ${ids.length}`, 0.3 + 0.7 * Math.min(1, (i + 50) / ids.length));
  }
  return out;
}
// Count a channel's uploads in the last 1/7/28 days from its "uploads" playlist (1 quota unit per page of 50).
async function recentUploads(channelId, now) {
  const cutoff = now - 28 * 86400000;
  const times = [];
  let pageToken = '', capped = false, last = 0;
  for (let page = 0; page < RECENT_PAGES; page++) {
    let j;
    try { j = await ytGet(`playlistItems?part=contentDetails&maxResults=50&playlistId=UU${channelId.slice(2)}${pageToken ? '&pageToken=' + pageToken : ''}`); }
    catch (e) { if (e.status === 404) break; throw e; }     // 404: the channel has no uploads playlist (no videos)
    const items = j.items || [];
    for (const it of items) {
      const t = Date.parse(it.contentDetails?.videoPublishedAt);
      if (!isNaN(t) && t >= cutoff) times.push(t);
      if (t > last) last = t;
    }
    const oldest = Date.parse(items[items.length - 1]?.contentDetails?.videoPublishedAt);
    if (!j.nextPageToken || isNaN(oldest) || oldest < cutoff) break;
    pageToken = j.nextPageToken;
    if (page === RECENT_PAGES - 1) capped = true;
  }
  const within = (days) => times.filter((t) => t >= now - days * 86400000).length;
  // (no dates at all: the last upload that's known stays)
  return { uploads1d: within(1), uploads7d: within(7), uploads28d: within(28), uploadsCapped: capped, ...(last ? { lastUploadAt: last } : {}) };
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
const fetchProgress = (msg, frac) => { if (!state.stopFetch) setFetch(msg, frac); };     // "Stopping…" stays until it has
let fetchHide = 0;
// (the uploads aren't counted here: that costs a YouTube unit per channel, and the nightly update does it. One channel's own refresh button does count them)
async function fetchAll() {
  if (state.fetching || !canChange(5 * 60e3)) return;     // (it's saved at the very end, so the sign-in has to last that long)
  state.fetching = true; state.stopFetch = false;
  clearTimeout(fetchHide);
  $('#fetch-btn').disabled = true;
  $('#fetch-bar').classList.add('show');
  $('#fetch-stop').textContent = 'Stop';
  $('#fetch-msg').setAttribute('aria-busy', 'true');         // (a screen reader only gets the result, not every step)
  setFetch('Starting…', 0);
  let bad = true;                                            // something went wrong: then the result stays until it's closed
  try {
    ytKey();                                                 // no key yet: ask once, now
    let problem = null;                                      // no point in going on (see ytGet)
    let noId = 0;                                            // questions YouTube didn't answer
    const need = state.creators.filter((c) => !c.channelId && parseUrl(c.url));
    for (let i = 0; i < need.length && !state.stopFetch; i += 10) {
      await Promise.all(need.slice(i, i + 10).map((c) => channelIdFor(c).catch((e) => { if (e.stop) problem = e; else noId++; })));
      if (problem) throw problem;
      fetchProgress(`Looking up channel IDs… ${Math.min(i + 10, need.length)} / ${need.length}`, 0.3 * Math.min(1, (i + 10) / need.length));
      await sleep(120);
    }
    const ids = [...new Set(state.creators.map((c) => c.channelId).filter(Boolean))];
    const skipped = [], stats = await statsFor(ids, skipped);
    if (skipped.end) problem = skipped.why;
    const now = Date.now();
    let ok = 0, saved = true;
    const stopped = state.stopFetch;
    for (const c of state.creators) if (c.channelId && stats[c.channelId]) { applyStats(c, stats[c.channelId], now); ok++; }
    if (ok) {
      if (!stopped && !skipped.length) state.updatedAt = new Date().toISOString();     // "Updated … ago" is about the whole list, so not after half of it
      afterDataChange();
      saved = await ownerSave();
    }
    if (!ok && skipped.length) throw skipped.why;
    const out = new Set(skipped), noStats = noId + state.creators.filter((c) => out.has(c.channelId)).length, missing = state.creators.length - ok - noStats;
    const noAnswer = noStats ? plural(noStats, 'channel') : '';
    bad = !saved || (!stopped && !!(problem || noAnswer));
    const text = !saved ? `Fetched ${ok} channels, but they couldn't be saved.`
      : stopped ? `Stopped. Saved ${ok} channels.`
      : `${bad ? '' : 'Done. '}Updated ${ok} channels${missing > 0 ? `, ${missing} not found` : ''}.${noAnswer ? ` YouTube didn't answer for ${noAnswer}.` : ''}${problem ? ` Not everything was fetched: ${problem.message}.` : ''}`;
    setFetch(text, 1);
    toast(text, bad ? 'err' : 'ok');
  } catch (e) {
    setFetch('Fetch failed: ' + e.message, 1);
    toast('Fetch failed: ' + e.message, 'err');
  } finally {
    state.fetching = false; state.stopFetch = false;
    $('#fetch-btn').disabled = false;
    $('#fetch-msg').removeAttribute('aria-busy');
    if (bad) $('#fetch-stop').textContent = 'Close';
    else fetchHide = setTimeout(() => $('#fetch-bar').classList.remove('show'), 4000);
  }
}
function stopFetching() {
  if (!state.fetching) { $('#fetch-bar').classList.remove('show'); return; }       // ("Close")
  state.stopFetch = true;
  setFetch('Stopping…', 1);
}
// was = the channel id this creator had before its link was changed
const fetchingOne = new Set();
async function fetchOne(id, was = '') {
  if (fetchingOne.has(id) || !canChange()) return;
  const c = state.creators.find((x) => x.id === id);
  if (!c) return;
  const spin = (on) => $(`#tbody tr[data-id="${id}"] [data-act="fetch"]`)?.classList.toggle('spin', on);
  fetchingOne.add(id); spin(true);
  try {
    const cid = await channelIdFor(c);
    if (!cid) throw new Error(`couldn't find ${c.name}'s channel from its URL`);
    const s = (await statsFor([cid]))[cid];
    if (!s) throw new Error(`YouTube returned nothing for ${c.name}`);
    const now = Date.now();
    try { s.recent = await recentUploads(cid, now); } catch (e) {}
    if (!state.creators.includes(c) || c.channelId !== cid) return;     // removed, or its link was changed, in the meantime
    const twin = state.creators.find((x) => x !== c && x.channelId === cid);
    if (twin) toast(`${c.name} is the same channel as "${twin.name}", so it's on the list twice now.`, 'err');     // (an older @handle, so the links didn't match)
    // the link now goes to another channel: the old one's growth and upload history aren't this one's
    if (was && was !== cid) for (const k of STAT_FIELDS) if (k !== 'addedAt') delete c[k];
    applyStats(c, s, now);
    afterDataChange();
    flashRow(id);
    await ownerSave();
  } catch (e) {
    toast('Fetch failed: ' + e.message, 'err');
  } finally { fetchingOne.delete(id); spin(false); }
}
async function nullify(kind, id) {
  if (!canChange()) return;
  const list = id == null ? state.creators : state.creators.filter((c) => c.id === id);
  if (id == null && !confirm(`Reset ${kind === 'subs' ? 'sub' : 'view'} growth for ALL creators? Growth starts counting again from today: 24h comes back tomorrow, 7d in a week, 28d in four weeks.`)) return;
  // Clear what's shown now (all periods + the old fallback) AND save today as a reset point,
  // so the nightly job ignores history before today for this channel and the value can't come back.
  const field = kind === 'subs' ? 'subGrowth' : 'viewGrowth';
  const today = pacificDay(Date.now());
  if (list.every((c) => c[`${field}ResetDay`] === today && [1, 7, 28].every((w) => c[`${field}${w}d`] == null))) return;     // done already (a second click)
  const keys = [`${field}ResetDay`, ...[1, 7, 28].map((w) => `${field}${w}d`)], was = list.map((c) => [c, keys.map((k) => c[k])]);
  for (const c of list) {
    for (const w of [1, 7, 28]) c[`${field}${w}d`] = null;
    c[`${field}ResetDay`] = today;
  }
  afterDataChange();
  const saved = await ownerSave(), what = `${kind === 'subs' ? 'Sub' : 'View'} growth of ${id == null ? 'all creators' : list[0].name}`;
  const said = toast(`${what} ${saved ? 'is reset.' : "is reset on this page, but that isn't saved yet."}`, saved ? 'ok' : '', 20e3);
  said.append(Object.assign(document.createElement('button'), { type: 'button', className: 'btn sm', textContent: 'Undo', onclick: (e) => whileBusy(e.currentTarget, async () => { if (await undoNullify(was, keys, today, what)) said.remove(); }) }));
}
// Puts the numbers and the reset day back as they were (was = [creator, their values]). → false when it can't be done right now
async function undoNullify(was, keys, today, what) {
  if (!canChange()) return false;
  const back = was.filter(([c]) => state.creators.includes(c) && c[keys[0]] === today);
  if (!back.length) { toast("That can't be undone any more: the list was loaded again since.", 'err'); return true; }
  for (const [c, values] of back) keys.forEach((k, i) => { if (values[i] === undefined) delete c[k]; else c[k] = values[i]; });
  afterDataChange();
  if (await ownerSave()) toast(`${what} is back as it was.`, 'ok');
  return true;
}

/* ═══════════════ ADMIN: RAW JSON ═══════════════ */
let jsonStart = '', jsonOf = null, jsonClose = 0;            // the text, and which version of the list it is
function openManage() {
  if (!canChange()) return;
  clearTimeout(jsonClose);
  // (a row of numbers, like uploadWeeks, goes on one line: the browser gets slow with 30,000 lines more)
  $('#json').value = JSON.stringify(state.creators.map(clean), null, 2).replace(/\[\n\s+([-\d.,\s]+?)\n\s*\]/g, (m, row) => `[${row.replace(/\s+/g, ' ')}]`);
  jsonStart = $('#json').value; jsonOf = state.docUpdateTime;
  $('#dlg-manage').showModal();
  ownerSay('');
}
async function applyJson() {
  if (!canChange()) return;
  if (state.docUpdateTime !== jsonOf) { ownerSay("The list was changed since you opened this window, and this would undo that. Copy your text, then close this window and open it again.", 'err'); return; }
  let list;
  try {
    list = JSON.parse($('#json').value);
    if (list && !Array.isArray(list) && Array.isArray(list.creators)) list = list.creators;     // a file from the Download button
    if (!Array.isArray(list)) throw new Error('must be a JSON array');
    if (!list.length) throw new Error('the list is empty');
    if (list.some((c) => !c || typeof c.name !== 'string' || !c.name.trim())) throw new Error('every creator needs a name');
    const odd = list.find((c) => ['url', 'type', 'uploading', 'language'].some((k) => c[k] != null && typeof c[k] !== 'string'));
    if (odd) throw new Error(`${odd.name}: url, type, uploading and language have to be text`);     // (a number there would break the page for everyone)
    // (a field that isn't there is fine)
    for (const [k, words] of [['type', ['regular', 'shorts']], ['uploading', ['yes', 'rare', 'no']]]) {
      const c = list.find((x) => x[k] != null && !words.includes(x[k]));
      if (c) throw new Error(`${c.name}: ${k} has to be ${words.map((w) => `"${w}"`).join(' or ')}, not "${c[k]}"`);
    }
  } catch (e) {
    ownerSay('✗ ' + e.message, 'err'); return;
  }
  const old = state.creators, before = old.length;
  // another tracker's list in this window would replace this one (it has happened)
  const here = new Set(old.flatMap((c) => [c.channelId, chKey(c.url)]).filter(Boolean)), shared = list.filter((c) => here.has(c.channelId) || here.has(chKey(c.url))).length;
  if (before > 50 && shared < Math.min(before, list.length) / 2 && !confirm(`Only ${shared} of these ${list.length} creators are on this tracker. This looks like the list of another site, and it would replace this one. Continue anyway?`)) return;
  // an older file quietly takes away everybody who was added since
  const same = pairUp(list, old, nameAndNumber), stay = new Set(same.values()), removed = old.filter((c) => !stay.has(c));
  const changed = [...same].filter(([c, o]) => changedKeys(dbClean(c), dbClean(o)).length).length;
  if (removed.length && !confirm(`This adds ${plural(list.length - same.size, 'creator')}, removes ${removed.length.toLocaleString('en-US')} (${someNames(removed, 10)}) and changes ${changed.toLocaleString('en-US')}. Continue?`)) return;
  let next = Math.max(0, ...list.map((c) => (Number.isInteger(c.id) ? c.id : 0))) + 1;
  const seen = new Set();
  state.creators = list.map((c) => {
    const o = { ...c };
    if (!Number.isInteger(o.id) || seen.has(o.id)) o.id = next++;
    seen.add(o.id);
    return o;
  });
  for (const [c, o] of pairUp(state.creators, old, (x) => x.id)) entries.set(c, entryOf(o));     // (see mergeNewest)
  afterDataChange();
  if (!(await ownerSave())) return;
  jsonStart = $('#json').value; jsonOf = state.docUpdateTime;
  ownerSay(`✓ Saved ${state.creators.length} creators`, 'ok');
  jsonClose = setTimeout(() => $('#dlg-manage').close(), 900);
}
function downloadJson() {
  const blob = new Blob([JSON.stringify({ updatedAt: state.updatedAt, creators: state.creators.map(clean) }, null, 2)], { type: 'application/json' });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `gd-tracker-${new Date().toISOString().slice(0, 10)}.json` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ═══════════════ ADMIN: BUTTONS ═══════════════ */
// Everything here belongs to the owner. The sign-in button itself and the buttons in the table's rows are in app.js.
function wireOwner() {
  if (document.body.dataset.ownerWired) return;             // once, even if this file were loaded twice
  document.body.dataset.ownerWired = '1';
  const on = (sel, ev, fn) => $(sel).addEventListener(ev, fn);
  // header
  on('#fetch-btn', 'click', fetchAll);
  on('#fetch-stop', 'click', stopFetching);
  on('#manage-btn', 'click', openManage);
  on('#add-btn', 'click', () => openEdit(null));
  on('#visitors-btn', 'click', openVisitors);
  on('#review-btn', 'click', openReview);
  // edit
  on('#edit-form', 'submit', (e) => { e.preventDefault(); saveEdit(); });
  on('#e-delete', 'click', deleteEdit);
  on('#e-name', 'input', lockTypedName);
  // JSON
  on('#json-apply', 'click', () => whileBusy($('#json-apply'), applyJson));
  on('#json-download', 'click', downloadJson);
  on('#json-copy', 'click', async () => { if (await copyText($('#json').value)) ownerSay('✓ Copied', 'ok'); else ownerSay("Couldn't copy. Click in the text, then press Ctrl+A and Ctrl+C.", 'err'); });
  // A click next to a window closes it (app.js), but not when that would throw away something you typed.
  // (capture = this runs before the listener in app.js)
  // Escape is the same ("cancel"; the browser doesn't ask that for a second Escape in a row, so the key itself is caught too)
  const keepOpen = (sel, changed, text) => {
    const d = $(sel), stay = (e) => { if (changed()) { e.preventDefault(); e.stopImmediatePropagation(); ownerSay(text); } };
    d.addEventListener('click', (e) => { if (clickedBeside(d, e)) stay(e); }, true);
    d.addEventListener('cancel', (e) => { if (e.target === d) stay(e); });
    d.addEventListener('keydown', (e) => { if (e.key === 'Escape') stay(e); });
  };
  keepOpen('#dlg-edit', () => EDIT_BOXES.some(([boxes]) => editTyped(boxes)), 'Not saved yet. Save it, or press Cancel to drop it.');
  keepOpen('#dlg-manage', () => $('#json').value !== jsonStart, 'Not saved yet. Press Apply, or ✕ to drop it.');
  // visitors
  on('#dlg-visitors', 'click', (e) => {
    if (e.target.closest('[data-vis-cr]')) { $('#dlg-visitors').close(); return; }
    if (e.target.closest('#vis-more-btn')) { showAllVisits(); return; }
    const quick = e.target.closest('#vis-quick'); if (quick) { whileBusy(quick, removeQuick); return; }
    const gone = e.target.closest('[data-vis-out]'); if (gone) { removeVisitor(gone.dataset.visOut, gone.textContent !== 'Undo'); return; }
    const day = e.target.closest('#vis-days button'), range = e.target.closest('#vis-range button');
    if (day) { vis.day = day.dataset.d === 'typ' ? 'typ' : Number(day.dataset.d); $('#vis-hourly').innerHTML = visHourlyHtml(vis.A, vis.typical); }
    if (range) { vis.range = range.dataset.r === 'all' ? 'all' : Number(range.dataset.r); renderVisitors(); }
  });
  setInterval(() => refreshVisitors().catch(() => {}), 60e3);
  // review
  on('#rev-add', 'click', () => whileBusy($('#rev-add'), reviewAdd).then(updateReviewButtons));
  on('#rev-dismiss', 'click', () => whileBusy($('#rev-dismiss'), reviewDismiss).then(updateReviewButtons));
  on('#rev-body', 'change', (e) => {
    if (e.target.id === 'rev-every') for (const box of $$('#rev-body [data-pick]')) box.checked = e.target.checked;
    if (e.target.matches('[data-pick], #rev-every')) updateReviewButtons();
  });
  on('#rev-body', 'mousedown', (e) => { if (e.shiftKey && e.target.closest('.rev-row') && !e.target.closest('a, input, select')) e.preventDefault(); });      // (Shift-click would select the text in between)
  on('#rev-body', 'click', (e) => {
    const b = e.target.closest('button'); if (!b) { pickRow(e); return; }
    const d = b.dataset, run = (fn) => whileBusy(b, fn);
    if (b.id === 'rev-all') { for (const r of $$('#rev-body .rev-row')) { const c = rev.cands.find((x) => (x.channelId || x.key) === r.dataset.key); $('[data-pick]', r).checked = !!(c && c.channelId && c.looksGD !== false); } updateReviewButtons(); }
    else if (b.id === 'rev-more') { rev.all = true; renderReview(); }
    else if (b.id === 'rev-retry') run(async () => { await loadReviewData(true); renderReview(); });
    else if (d.undo) run(() => reviewUndo(Number(d.undo)));
    else if (d.delSugg) run(() => deleteSuggestion(d.delSugg));
    else if (d.remove) run(() => removeCreator(Number(d.remove)));
    else if (d.driftStop) run(() => driftStop(Number(d.driftStop)));
    else if (d.driftKeep) run(() => driftKeep(d.driftKeep));
    else if (d.revOpen) { const at = $$('#rev-body .rev-change').indexOf(b.closest('.rev-empty').previousElementSibling) + 1; rev.open.add(d.revOpen); renderReview(); $('button', $$('#rev-body .rev-change')[at])?.focus({ preventScroll: true }); }
    else if (d.backAuto) run(() => backAuto(() => rev.back.filter((x) => x.channelId === d.backAuto)));
    else if (d.backKeep) run(() => backKeep(d.backKeep));
    else if (b.id === 'rev-back') run(() => backAuto(() => rev.back.slice(), (n) => `Set ${n > 1 ? `all ${n} creators` : 'this creator'} to automatic?`));
    else if (d.labelFix) run(() => labelFix(() => rev.labels.filter((x) => labelKey(x) === d.labelFix)));
    else if (d.labelKeep) run(() => labelKeep(d.labelKeep));
    else if (b.id === 'rev-labels') run(() => labelFix(() => rev.labels.slice(), (n) => `Change ${n > 1 ? `all ${n} labels` : 'the one label'} in this list?`));
  });
  $('#rev-body').tabIndex = -1;                             // so it can take the focus when a clicked button disappears
  for (const m of ['#rev-msg', '#json-msg']) $(m).setAttribute('role', 'status');
  // closing the tab while it's saving or fetching, or with a change that couldn't be saved: the browser asks first
  window.addEventListener('beforeunload', (e) => { if (ownerSaving || unsaved || state.fetching) e.preventDefault(); });
}
wireOwner();
loadGsi().catch(() => {});                                  // (signIn says so if it really can't load)
