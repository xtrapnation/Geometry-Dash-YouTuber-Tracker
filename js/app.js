// Start-up: gets the creator list on screen and up to date, wires the buttons and starts the page. Loaded last.
// Plain scripts that share one global scope, loaded in the order listed in index.html.
'use strict';

/* ═══════════════ THE LIST ON SCREEN ═══════════════ */
function setData({ creators, updatedAt, updateTime }, source) {
  // the list from Firestore comes without pictures and last night's with only some, so use the ones known so far
  for (const c of state.creators) if (c.channelId && c.avatar) state.pics[c.channelId] = c.avatar;
  state.creators = creators.filter((c) => c && c.name).map((c) => ({ ...c, id: Number.isInteger(c.id) ? c.id : null, avatar: c.avatar || state.pics[c.channelId] || null }));
  let next = Math.max(0, ...state.creators.map((c) => c.id || 0)) + 1;
  state.creators.forEach((c) => { if (c.id == null) c.id = next++; });
  state.updatedAt = updatedAt;
  state.docUpdateTime = source === 'live' ? updateTime : null;
  state.source = source;
  afterDataChange();
  renderUpdated();
  refreshOpenWindows();
}
// The message above the list, with a Try again button if that could help
function showNotice(kind, text, retry = false) {
  const n = $('#notice');
  n.className = `notice show ${kind}`;
  n.textContent = text;
  if (retry) n.append(' ', Object.assign(document.createElement('button'), { type: 'button', className: 'btn sm', textContent: 'Try again', onclick: () => location.reload() }));
}
// When nothing could be loaded, what the message says depends on the tab: the page itself only has the top 100
function showNoList() {
  if (state.source !== 'none') return;
  const list = listView();
  if (list && !$('#tbody').rows.length) $('#notice').classList.remove('show');       // the empty table says it, with its own button
  else showNotice('warn', `Couldn't load the ${list ? 'full list, so this is only the top 100' : 'creator list'}. ${loadErrorText(state.loadError)}`, true);
}

/* ═══════════════ GETTING THE LIST ═══════════════ */
// The list is in three places: this browser's own copy from the last visit (instant), last night's file (quick, with
// all the stats), and Firestore (the owner's changes since last night, but hardly any stats). Whichever is here first
// goes on screen. Firestore is only asked for its version (tiny): the same version as a list we have = that list is
// current. Its stats can still be a day old: the nightly update saves to Firestore a few minutes before its file is
// online. So the version comes with the time of the newest stats, and last night's file is checked if ours are older.
// state.docUpdateTime is only set once what's on screen is known to match Firestore, and saving needs it, so a list
// that's out of date can never be saved over the database.
const askVersion = () => loadLiveVersion().catch((e) => { console.warn('Version check failed:', e.message); return null; });

// Brings the list on screen up to date. have = what's there already (null = nothing yet), night = get last night's
// file in any case, quiet = for a tab that was left open: no messages, and nothing changes while it's being used.
// → { changed: a different list is on screen now, night: last night's file if it was needed }
async function updateList(have, { version = askVersion(), night = !have, quiet = false } = {}) {
  let nightP = null, b = null, shown = null, changed = false;
  const getNight = () => nightP || (nightP = loadNightly().catch(() => sleep(800).then(loadNightly))      // (one more try)
    .catch((e) => { console.warn("Last night's list failed:", e.message); state.loadError = e; return null; }));
  const newer = (x) => !!x && !(have?.statsAt >= Date.parse(x.updatedAt));      // its stats are from a later night than what's there
  const mayDraw = () => (quiet ? !tabInUse() : !state.isOwner);                 // (signing in loads the newest list itself)
  const show = (data, source) => { if (quiet && !changed) forgetDownloads(); setData(data, source); changed = true; onFirstList(); };
  const useStats = (x) => { state.statsAt = Date.parse(x.updatedAt) || null; state.backupIds = new Set(x.creators.map((c) => c.channelId).filter(Boolean)); };
  const showNight = (x, source, updateTime = null) => {
    if (shown === x) { state.source = source; state.docUpdateTime = updateTime; return; }   // it's there already: nothing to draw
    shown = x; useStats(x); show({ ...x, updateTime }, source);
  };

  if (night) getNight().then((x) => { if (newer(x) && mayDraw()) showNight(x, 'nightly'); });
  const ver = await version;
  // (a minute to spare, because the two times are written by different programs)
  const statsOk = !!ver && have?.statsAt >= Date.parse(ver.updatedAt) - 6e4;
  if (!statsOk || nightP) b = await getNight();
  const done = () => ({ changed, night: b });
  if (!mayDraw()) return done();
  const oldNumbers = () => { if (!quiet && !statsOk && !b) showNotice('warn', "Couldn't load the newest numbers, so these are the ones from your last visit."); };
  if (ver && have?.docUpdateTime === ver.updateTime && !newer(b)) {             // what's there is current
    state.docUpdateTime = ver.updateTime; state.source = 'live';
    setSync('synced');
    oldNumbers();
    return done();
  }
  if (ver && b?.docUpdateTime === ver.updateTime) {                             // nothing was changed since last night
    showNight(b, 'live', ver.updateTime);
    setSync('synced');
    return done();
  }
  const stats = newer(b) ? b : have;
  if (ver && stats) {
    // The owner changed something: take the live list, with the stats from last night's file or from our own copy.
    // Never without either of them: Firestore has no stats, so everybody would have 0 subscribers.
    try {
      const live = await loadLive();
      if (live.creators.length < stats.creators.length / 2) throw new Error('the live list is far too short');
      if (!mayDraw()) return done();
      if (stats === b) useStats(b);
      show({ ...live, creators: mergeStats(live.creators, stats) }, 'live');
      setSync('synced');
      oldNumbers();
      return done();
    } catch (e) { console.warn('Live load failed:', e.message); }
  }
  // Firestore can't be reached (or there are no stats for its list): last night's list, or else our own copy
  b = await getNight();
  if (quiet) { if (newer(b) && mayDraw()) { showNight(b, 'backup'); setSync('local'); } return done(); }
  if (!mayDraw()) return done();
  if (b) {
    if (newer(b)) showNight(b, 'backup'); else state.source = 'backup';
    setSync('local');
    // (visitors see the same numbers as always, so there's nothing to warn them about)
    if (ownerBrowser()) showNotice('warn', `Couldn't reach the live database, so this is the daily backup from ${b.updatedAt ? new Date(b.updatedAt).toLocaleDateString('en-US') : 'recently'}.`);
  } else if (have) {
    setSync('local');
    showNotice('warn', "Couldn't reach the live database, so this is the copy saved in your browser from your last visit.");
  } else {
    // Nothing loaded. The top 100 that's in the page itself stays, with a message above it. Without that, the table
    // area says so (see emptyText). Both have a Try again button.
    state.source = 'none';
    setSync('error');
    renderUpdated();
    renderMovers();
    if (!$('#tbody tr .ch-name')) $('#tbody').innerHTML = '';
    render();                                                                       // (shows the message: showNoList)
  }
  return done();
}
// Once the final list is on screen: the pictures it came without, then a copy for the next visit, out of everything's way
async function finishList({ changed, night }) {
  const pics = await loadPictures(night).catch(() => false);
  if (changed || pics) whenIdle(cacheLocal);
}
// The moment there's a list to look at, even if a newer one is still on its way: open what the address says, start
// counting the visit and get what the Top uploads and Rankings tabs need.
let firstListDone = false;
function onFirstList() {
  if (firstListDone) return;
  firstListDone = true;
  const asked = location.hash;             // (the pages in c/ link to these two windows)
  for (const start of [routeHash, restorePlace, startVisitCounting, loadHighlights]) try { start(); } catch (e) { console.error(e); }
  if (asked === '#what-we-count') $('#dlg-privacy').showModal();
  if (asked === '#suggest') openSuggest();
}
// A link to a creator (#c=<channel id>): their own small file (v/) is here long before the list, and has their line of
// it. So the window opens from that, and refreshOpenWindows() puts in the rest when the list arrives.
async function openFromFile() {
  const id = readHash(location.hash).creator;
  if (!/^UC[\w-]{22}$/.test(id || '')) return;
  const f = await loadProfile({ channelId: id });
  if (f?.c?.channelId !== id || state.creators.length || $('#dlg-creator').open || readHash(location.hash).creator !== id) return;
  if (f.c.avatar) state.pics[id] = f.c.avatar;      // (the list has no picture for most: it keeps this one)
  creatorIndex = new Map([[id, f.c]]);
  missingCreator = null;
  openCreator(id, false);
}
async function init() {
  applyUrl(); showWaiting();
  const version = askVersion();            // on its way while the saved copy is being drawn
  let local = loadLocal();
  if (local) {
    try { state.statsAt = local.statsAt; state.picsAt = local.picsAt; setData(local, 'local'); onFirstList(); }
    catch (e) { console.error('Saved copy not used:', e); local = null; state.statsAt = state.picsAt = null; }
  }
  if (!local) openFromFile().catch((e) => console.warn('Not opened from their own file:', e));
  // (the script at the top of index.html has already started last night's file if the copy is from an earlier night, except for a link to a creator)
  let got = {};
  try { got = await updateList(local, { version, night: !local || Date.now() - local.statsAt > 23 * 36e5 }); } catch (e) { console.error(e); }
  onFirstList();
  state.settled = true;
  if (state.source !== 'none') retryMissingCreator();
  if (savedSignIn()) ownerTools().then(() => resumeSignIn()).catch((e) => { console.warn('Not signed in again:', e); signInLabels(state.isOwner); });
  else if (ownerBrowser()) { signInLabels(state.isOwner); whenIdle(warmOwnerTools); }
  finishList({ ...got, changed: got.changed || local?.oldFormat });
}

// A tab that's been left open for days catches up when you come back to it: once a newer night's list is out, that goes
// on screen. It looks at most every 10 minutes, and leaves the page alone while it's being used for something.
const tabInUse = () => document.hidden || !!state.token || !!$('dialog[open]');
let lastLook = 0, lookAgain = false;       // lookAgain: there was no connection yet, so try again in a minute
async function catchUp() {
  // The owner's sign-in has run out: then this is a tab like any other again, unless something is still going on in it
  if (state.token && Date.now() > state.tokenUntil && !document.hidden && !$('dialog[open]') && !state.fetching && !ownerBusy()) signOut();
  if (!state.settled || tabInUse() || Date.now() - (state.statsAt || 0) < 24.5 * 36e5 || Date.now() - lastLook < 10 * 6e4) return;
  lastLook = Date.now();
  const had = state.creators.length, got = await updateList(had ? { ...state } : null, { night: true, quiet: true });
  lookAgain = !got.night; if (lookAgain) lastLook = 0;
  if (notSaved()) setSync('error');                                    // (still not saved, whatever list is on screen)
  if (!got.changed) return;
  if (!had) { routeHash(); retryMissingCreator(); }                    // the first list there is: now a link to a creator can be opened
  $('#notice').classList.remove('show');
  loadHighlights();
  finishList(got);
}
// what the tabs and windows have downloaded so far is from the older night too: they get it again when they need it
function forgetDownloads() { try { highlightsP = null; historyP = null; profiles.clear(); msFileP = null; } catch (e) { console.warn(e); } }

/* ═══════════════ OWNER TOOLS ═══════════════ */
// js/admin.js and its styles are only downloaded when someone goes for a sign-in button (or once the page is quiet in
// the owner's own browsers), so visitors never load them. admin.js wires its own buttons and gets Google's sign-in script.
// gd-owner: the owner has signed in here (gd-excl: the same, from before that mark existed). gd-notrack doesn't say so,
// because any visitor can ask not to be counted.
const ownerBrowser = () => { try { return !!(localStorage.getItem('gd-owner') || localStorage.getItem('gd-excl')); } catch (e) { return false; } };
// Google's sign-in, kept for this tab only and no longer than it works (an hour), so a refresh or a look at another
// tracker doesn't sign the owner out. js/admin.js saves it, goes on with it (resumeSignIn) and removes it at sign-out.
const SIGNIN_KEY = 'gd-owner-signin';
const savedSignIn = () => { try { const x = JSON.parse(sessionStorage.getItem(SIGNIN_KEY)); return x?.token && Date.now() < x.until - 6e4 ? x : null; } catch (e) { return null; } };
function signInLabels(on) {
  const top = $('#auth-btn'), foot = $('#owner-link');
  top.textContent = on ? 'Sign out' : 'Sign in';
  if (on) top.hidden = false;                                 // visitors never see it; where the owner signed in once it stays
  if (foot) foot.textContent = on ? 'Sign out' : 'Owner sign-in';
}
const notSaved = () => typeof unsaved !== 'undefined' && !!unsaved;     // the owner's last change (js/admin.js, if that's loaded)
let ownerToolsP = null;
function ownerTools() {
  return ownerToolsP || (ownerToolsP = Promise.all([
    typeof signIn === 'function' || loadScript('js/admin.js' + ASSET_V),
    loadStyle('css/admin.css' + ASSET_V).catch(() => {}),       // (they work without it, just not as pretty)
  ]).catch((e) => { ownerToolsP = null; throw e; }));
}
const warmOwnerTools = () => ownerTools().catch(() => {});
function wireSignIn() {
  // The button at the top is for the owner's browsers; everyone else has a quiet one at the bottom of the page.
  const top = $('#auth-btn'), foot = $('#owner-link');
  top.hidden = !!foot && !ownerBrowser();
  if (savedSignIn()) { signInLabels(true); warmOwnerTools(); }                  // (the rest follows once the list is there, see init)
  for (const b of [top, foot]) {
    if (!b) continue;
    // start before the click: browsers only let Google's window open for a moment after it
    for (const ev of ['pointerenter', 'focus', 'touchstart']) b.addEventListener(ev, warmOwnerTools, { once: true, passive: true });
    b.addEventListener('click', () => ownerTools().then(() => {
      if (!state.isOwner && !savedSignIn()) signIn();
      else if (!notSaved() || confirm("Your last change isn't saved yet. Sign out anyway? It's kept in this browser until you sign in again.")) signOut();
    },
      () => toast("Couldn't load the owner tools. Check your connection and try again.", 'err')));
  }
}

/* ═══════════════ MENUS AND TOOLTIPS ═══════════════ */
// Filter drop-downs, What's new, Share and Columns: [button, the element that gets .open, what to do before it opens].
// A click anywhere else closes them, and so does Escape.
let menus = [];
// On touch screens Back (Android) closes the open menu too, instead of leaving the page: that's what a CloseWatcher is for.
const backCloses = new Map();     // open menu → its CloseWatcher
const setMenu = (m, open) => {
  const [btn, box] = m, watch = backCloses.get(m);
  box.classList.toggle('open', open); btn.setAttribute('aria-expanded', open);
  if (!open && watch) { backCloses.delete(m); watch.destroy(); }
  else if (open && !watch && window.CloseWatcher && noMouse.matches) {
    const w = new CloseWatcher(); backCloses.set(m, w);
    w.onclose = () => { if (backCloses.get(m) === w) { backCloses.delete(m); setMenu(m, false); } };
  }
};
const openMenus = () => menus.filter(([, box]) => box.classList.contains('open'));
const closeMenus = () => openMenus().forEach((m) => setMenu(m, false));
function wireMenus() {
  menus = [
    ...$$('.msel').map((m) => [$('.field-btn', m), m]),
    [$('#changelog-btn'), $('#changelog'), renderUpdates],
    [$('#share-btn'), $('#share-pop'), renderSharePop],
    [$('#cols-btn'), $('#cols-pop'), renderColsPop],
  ];
  for (const m of menus) {
    setMenu(m, false);
    m[0].addEventListener('click', () => { const open = !m[1].classList.contains('open'); if (open) m[2]?.(); setMenu(m, open); });
  }
  // phones: the tap beside a menu only closes it, it doesn't also open the creator under the finger
  document.addEventListener('click', (e) => {
    if (!compact.matches || !openMenus().length || e.target.closest('.toolbar, .pop-wrap, .hdr')) return;
    e.preventDefault(); e.stopPropagation(); closeMenus();
  }, true);
  document.addEventListener('click', (e) => {
    const at = e.composedPath();     // (where the click was, even if that part has been redrawn since)
    for (const m of openMenus()) if (!at.includes(m[0]) && !at.includes(m[1])) setMenu(m, false);
  });
  // moving on with Tab closes a menu too, or it covers what comes next (not a tap: the click listeners above decide about those)
  let tabbed = false;
  document.addEventListener('keydown', (e) => { tabbed = e.key === 'Tab'; }, true);
  document.addEventListener('pointerdown', () => { tabbed = false; }, true);
  document.addEventListener('focusin', (e) => { if (tabbed) for (const m of openMenus()) if (!m[0].contains(e.target) && !m[1].contains(e.target)) setMenu(m, false); });
  document.addEventListener('keydown', (e) => {
    const [m] = openMenus(); if (e.key !== 'Escape' || !m) return;
    e.preventDefault();
    closeMenus();
    const at = document.activeElement;
    if (!at || at === document.body || m[1].contains(at)) m[0].focus();   // carry on from the button that opened it
  });
}
// Was this a click next to the window (dialog) d? Not when it began inside it, like selecting text and letting go outside.
let pressedOn = null;
addEventListener('pointerdown', (e) => { pressedOn = e.target; }, true);
function clickedBeside(d, e) {
  const r = d.getBoundingClientRect(), beganInside = pressedOn !== d && d.contains(pressedOn);
  return e.target === d && !beganInside && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom);
}
// Phones: pulling a window down by its title (or the banner above it) closes it, like the handle on it promises. Not the
// owner's windows, and not a form with something typed in it. Everything else in a window scrolls as always.
function wireSwipes() {
  let d = null, id = 0, x = 0, y = 0, down = 0, closing = null, timer = 0;       // closing: the window that's sliding away
  const back = (win) => { win.style.transform = win.style.transition = ''; };
  const slide = (win, to) => { win.style.transition = 'transform .2s'; win.style.transform = to; };
  const snapBack = (win) => { slide(win, ''); setTimeout(() => { if (d !== win && closing !== win) back(win); }, 200); };
  // however it was closed, the next time it opens in its place
  document.addEventListener('close', (e) => {
    if (!e.target.matches?.('dialog')) return;
    if (closing === e.target) { clearTimeout(timer); closing = null; }
    if (d === e.target) d = null;
    back(e.target);
  }, true);
  document.addEventListener('pointerdown', (e) => {
    if (closing) return;
    if (d) { const win = d; d = null; if (down) snapBack(win); return; }     // a second finger: never mind
    const grip = e.pointerType === 'touch' && innerWidth <= 560 && e.target.closest('dialog:not(#dlg-edit, #dlg-manage, #dlg-review, #dlg-visitors) :is(.dlg-head, .cr-banner)');
    if (grip) { d = grip.closest('dialog'); id = e.pointerId; x = e.clientX; y = e.clientY; down = 0; }
  });
  document.addEventListener('pointermove', (e) => {
    if (!d || e.pointerId !== id) return;
    const dy = e.clientY - y;
    if (!down) { if (Math.abs(e.clientX - x) > 10 && Math.abs(e.clientX - x) > dy) { d = null; return; } if (dy < 8) return; }
    down = Math.max(1, dy); d.style.transition = 'none'; d.style.transform = `translateY(${down}px)`;
  });
  const end = (e) => {
    if (!d || e.pointerId !== id) return;
    const win = d; d = null;
    if (!down) return;
    if (e.type !== 'pointerup' || down <= 90 || $$('form :is(input, textarea)', win).some((i) => i.value)) { snapBack(win); return; }
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { win.close(); back(win); return; }
    closing = win; slide(win, 'translateY(100%)');
    timer = setTimeout(() => { closing = null; win.close(); back(win); }, 200);
  };
  for (const ev of ['pointerup', 'pointercancel']) document.addEventListener(ev, end);
}
function renderUpdates() {
  const day =(d) => new Date(d + 'T12:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  $('#changelog-list').innerHTML = UPDATES.map((u) => `<div class="log-item"><b>v${esc(u.version)}</b><span>${u.date ? `<time datetime="${esc(u.date)}">${day(u.date)}</time>` : ''}${esc(u.text)}</span></div>`).join('');
}

// Any element with a title gets the site's own tooltip instead of the browser's
function wireTooltips() {
  const box = $('#tipbox'), texts = new WeakMap(); let cur = null, timer = 0;
  // Screen readers only find the box while it's showing. The element it belongs to points at it for that time.
  const hide = () => { clearTimeout(timer); box.classList.remove('show'); box.setAttribute('aria-hidden', 'true'); cur?.removeAttribute('aria-describedby'); cur = null; };
  hide();
  document.addEventListener('pointerover', (e) => {
    if (e.pointerType === 'touch') return;
    const el = e.target.closest('[title], [data-tip]');
    if (el === cur) return;
    hide();
    if (!el) return;
    if (el.hasAttribute('title')) {
      const t = el.getAttribute('title');
      el.removeAttribute('title'); texts.set(el, t);
      if (t && !el.dataset.tip) el.dataset.tip = t;             // (marks it as having one, see th[data-tip] in the styles)
    }
    const text = texts.get(el) ?? el.dataset.tip; if (!text) return;
    cur = el;
    timer = setTimeout(() => {
      if (cur !== el || !el.isConnected) return;
      const host = el.closest('dialog[open]') || document.body;   // open dialogs sit above everything else
      if (box.parentNode !== host) host.appendChild(box);
      box.textContent = text;
      const r = el.getBoundingClientRect(), bw = box.offsetWidth, bh = box.offsetHeight;
      let top = r.bottom + 8; if (top + bh > innerHeight - 6) top = r.top - bh - 8;
      box.style.left = Math.max(6, Math.min(innerWidth - bw - 6, r.left + r.width / 2 - bw / 2)) + 'px';
      box.style.top = top + 'px';
      box.classList.add('show'); box.removeAttribute('aria-hidden'); el.setAttribute('aria-describedby', box.id);
    }, 350);
  });
  document.addEventListener('pointerout', (e) => { if (cur && !cur.contains(e.relatedTarget)) hide(); });
  addEventListener('scroll', hide, { passive: true, capture: true });
  document.addEventListener('pointerdown', hide);
  document.addEventListener('keydown', hide);
}

/* ═══════════════ BUTTONS ═══════════════ */
function wire() {
  // header
  wireSignIn();
  $('#legend-btn').addEventListener('click', () => $('#dlg-legend').showModal());
  $('#foot-legend').addEventListener('click', (e) => { e.preventDefault(); $('#dlg-legend').showModal(); });
  // light / dark, also for the bar around the page on phones (index.html has the dark colour)
  const root = document.documentElement;
  const themeColor = () => { const bg = getComputedStyle(root).getPropertyValue('--bg').trim(); if (bg) $('meta[name="theme-color"]')?.setAttribute('content', bg); };
  if (root.dataset.theme) themeColor();
  $('#theme-btn').addEventListener('click', () => {
    const light = root.dataset.theme !== 'light';
    if (light) root.dataset.theme = 'light'; else delete root.dataset.theme;
    themeColor();
    try { localStorage.setItem(CONFIG.themeKey, light ? 'light' : 'dark'); } catch (e) {}
  });
  $('#version-txt').textContent = 'v' + UPDATES[0].version;
  wireMenus();

  // movers tabs
  $('#movers-seg').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    state.moversKind = b.dataset.kind;
    $$('#movers-seg button').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); });
    renderMovers();
  });
  // the movers' period is the page's period (it also sets the table's growth columns)
  $('#movers-period').addEventListener('change', (e) => $(`.toolbar .win-pick [data-win="${e.target.value}"]`).click());
  // stat cards: Active creators filters the list to active creators (click again to undo)
  $('#k-active-card').addEventListener('click', () => {
    const on = state.filters.upload.size === 1 && state.filters.upload.has('yes');
    state.filters.upload.clear(); if (!on) state.filters.upload.add('yes');
    renderLangFilter(); renderKpis(); render();
    if (!on) $(compact.matches ? '.filters' : '#toolbar').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  });
  $('#compact-btn').addEventListener('click', toggleCompact);

  // toolbar
  const onSearch = debounce(() => render(), 60);
  $('#search').addEventListener('input', (e) => { state.q = e.target.value.trim(); onSearch(); trackSearch(state.q); });
  // Enter: on to the first result (a second Enter opens it). On a phone it only puts the keyboard away
  $('#search').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing || !state.q) return;
    e.preventDefault(); render();
    if (matchMedia('(hover: none)').matches) e.target.blur(); else $('#tbody a.ch')?.focus();
  });
  $('#type-seg').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    state.type = b.dataset.type;
    $$('#type-seg button').forEach((x) => x.classList.toggle('on', x === b));
    render();
  });
  // Size & views sliders
  const onRange = debounce(() => render(), 40);
  for (const el of $$('.rng')) {
    const key = el.dataset.key, max = RANGE_STOPS[key].length - 1;
    const loIn = $('.lo', el), hiIn = $('.hi', el);
    const update = (moved) => {
      let lo = Number(loIn.value), hi = Number(hiIn.value);
      if (lo >= hi) { if (moved === loIn) lo = hi - 1; else hi = lo + 1; }   // handles can't cross or meet
      state.range[key] = lo === 0 && hi === max ? null : [lo, hi];
      syncRangeUI();
      onRange();
    };
    loIn.addEventListener('input', () => update(loIn));
    hiIn.addEventListener('input', () => update(hiIn));
  }
  $('#rng-reset').addEventListener('click', () => { state.range.subs = null; state.range.views = null; syncRangeUI(); onRange(); });
  syncRangeUI();
  $$('.msel-panel').forEach((p) => p.addEventListener('click', (e) => {
    const o = e.target.closest('.msel-opt'); if (!o) return;
    const m = p.closest('.msel'), set = state.filters[m.dataset.key], v = o.dataset.value;
    set.has(v) ? set.delete(v) : set.add(v);
    o.classList.toggle('on', set.has(v));
    updateMselLabel(m.id);
    render();
  }));
  $('#m-sort').addEventListener('change', (e) => {
    state.sortKey = e.target.value;
    state.sortDir = firstDir(state.sortKey);
    render();
  });
  $('#m-dir').addEventListener('click', () => { state.sortDir *= -1; render(); });
  // On phones a row opens and closes, and its link says which of the two it is.
  const sayOpen = (tr) => { const a = $('.ch', tr); if (compact.matches) a?.setAttribute('aria-expanded', tr.classList.contains('open')); else a?.removeAttribute('aria-expanded'); };
  new MutationObserver((ms) => { if (compact.matches) for (const m of ms) for (const tr of m.addedNodes) if (tr.cells) sayOpen(tr); }).observe($('#tbody'), { childList: true });
  compact.addEventListener('change', () => { $$('#tbody tr').forEach(sayOpen); if (compact.matches) { updateKeyCells(); render(); } });
  // load more rows as the end of the list comes into view (the scroll listener is for big jumps, like the End key)
  new IntersectionObserver((entries) => { if (entries[0].isIntersecting) fillRows(); }, { rootMargin: '0px 0px 1500px 0px' }).observe($('#more-rows'));
  addEventListener('scroll', () => { if (shownCount < currentRows.length && listView()) fillRows(); }, { passive: true });
  // (the list waits while a link at the bottom has the keyboard's focus, see fillRows: scrolling ends that)
  for (const ev of ['wheel', 'touchmove']) addEventListener(ev, () => { const at = document.activeElement; if (at?.closest('.foot')) at.blur(); }, { passive: true });
  $('#period-note').addEventListener('click', (e) => {
    const b = e.target.closest('[data-win-switch]');
    if (b) $(`.period [data-win="${b.dataset.winSwitch}"]`).click();
  });
  $('#filters-btn')?.addEventListener('click', (e) => e.currentTarget.setAttribute('aria-expanded', $('.filters').classList.toggle('open')));
  $('#clear-btn').addEventListener('click', clearFilters);
  $('[data-clear]').addEventListener('click', clearFilters);
  $('#empty-near')?.addEventListener('click', (e) => { const b = e.target.closest('[data-near]'); if (!b) return; const name = b.dataset.near; clearFilters(); state.q = $('#search').value = name; render(); $('#search').focus({ preventScroll: true }); });
  $('.toolbar .win-pick').addEventListener('click', (e) => {
    const b = e.target.closest('[data-win]'); if (!b) return;
    state.uploadWin = Number(b.dataset.win);
    $$('.win-pick [data-win]').forEach((x) => x.classList.toggle('on', Number(x.dataset.win) === state.uploadWin));
    // growth, recent uploads, top movers, tiles and the growth slider all follow the period —
    // only those cells change, so patch them instead of rebuilding every row
    computeRankDeltas();
    updateKeyCells(); // rows patch themselves lazily (see patchPeriod)
    renderKpis();
    renderMovers();
    renderPeriodNote();
    render();
    syncRangeUI();
  });
  $('#share-pop').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-share]'); if (!b) return;
    if (b.dataset.share === 'csv') { downloadCsv(); closeMenus(); return; }
    if (b.dataset.share === 'favlink') { copyFavsLink(); closeMenus(); return; }
    if (b.dataset.share === 'favpic') { closeMenus(); $('#share-btn').focus({ preventScroll: true }); sharePicture('favs', favsToShare().filter(canPicture), favsLink(), $('#share-btn')); return; }
    syncUrl();
    const u = new URL(location.search, CONFIG.siteUrl);
    if (await copyText(u.toString())) toast('Link copied. It opens this exact list.', 'ok'); else toast('Couldn\'t copy. Copy the address bar instead.', 'err');
    closeMenus();
  });
  $('#cols-pop').addEventListener('change', (e) => { const k = e.target.dataset.col; if (k) { setCol(k, e.target.checked); renderColsPop(); $(`#cols-pop [data-col="${k}"]`).focus(); } });     // (the box is a new one now)
  $('#cols-pop').addEventListener('click', (e) => {
    if (e.target.closest('[data-cols="all"]')) { hiddenCols.clear(); setCol('views', true); renderColsPop(); $('#cols-pop [data-cols]').focus(); }
  });

  // table (the buttons to edit, fetch and reset are only there for the owner; what they do is in admin.js)
  $('#tbl thead').addEventListener('click', (e) => {
    const reset = e.target.closest('[data-reset]');
    if (reset) { nullify(reset.dataset.reset, null); return; }
    const th = e.target.closest('th[data-sort]'); if (!th) return;
    const k = th.dataset.sort;
    if (state.sortKey === k) state.sortDir *= -1;
    else { state.sortKey = k; state.sortDir = firstDir(k); }
    render();
  });
  $('#tbody').addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    const link = e.target.closest('a.ch[data-creator]');
    if (link && !compact.matches && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.button === 0) { e.preventDefault(); openCreator(link.dataset.creator); return; }
    if (!b) {
      // Phones: tapping a row opens/closes its details (the "Open on YouTube" link inside still works)
      if (!compact.matches) {
        // desktop: the whole row opens the creator, unless it was a link/button or the user is selecting text
        if (e.target.closest('a, button') || String(getSelection()).trim()) return;
        const tr = e.target.closest('tr[data-id]'); const c = tr && creatorById.get(Number(tr.dataset.id));
        if (c) openCreator(creatorKey(c));
        return;
      }
      if (e.target.closest('.c-open a') || state.source === 'none') return;   // (without the list, the top 100 are links to the creators' own pages)
      if (link && (e.ctrlKey || e.metaKey || e.shiftKey)) return;             // (a small window on a computer: a new tab)
      const tr = e.target.closest('tr'); if (!tr) return;
      e.preventDefault();
      tr.classList.toggle('open'); sayOpen(tr);
      return;
    }
    e.preventDefault();
    const id = Number(b.closest('tr').dataset.id), act = b.dataset.act;
    if (act === 'fav' || act === 'details') { const c = creatorById.get(id); if (c && act === 'fav') toggleFav(c); else if (c) openCreator(creatorKey(c)); return; }
    if (act === 'edit') openEdit(id);
    else if (act === 'fetch') fetchOne(id);
    else if (act === 'null-subs') nullify('subs', id);
    else if (act === 'null-views') nullify('views', id);
  });
  // broken avatar → initial letter (one listener for every image instead of one per row)
  document.addEventListener('error', (e) => {
    const img = e.target;
    if (img.tagName === 'IMG' && img.dataset.initial) {
      const ph = Object.assign(document.createElement('span'), { className: 'av-ph', textContent: img.dataset.initial });
      img.replaceWith(ph);
    }
  }, true);

  // dialogs: a click next to one closes it (not the second one of a double-click on the button that opened it), and any button with data-open-dialog="its-id" opens it
  $$('dialog').forEach((d) => {
    d.addEventListener('click', (e) => { if ((e.detail < 2 && clickedBeside(d, e)) || e.target.closest('[data-close]')) d.close(); });
  });
  wireSwipes();
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-open-dialog]'), d = b && document.getElementById(b.dataset.openDialog);
    if (d && !d.open) { e.preventDefault(); d.showModal(); }
  });

  // keyboard: "/" focuses search, Esc clears it (unless it just closed a menu)
  document.addEventListener('keydown', (e) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
    if (e.key === '/' && !typing && !$('dialog[open]') && listView()) { e.preventDefault(); $('#search').focus(); }
    if (e.key === 'Escape' && !e.defaultPrevented && document.activeElement === $('#search') && state.q) { $('#search').value = ''; state.q = ''; render(); }
  });

  // Sticky offsets follow the real header/toolbar heights (all read first, then only written when they changed)
  const refit = debounce(fitMovers, 120); let was = '';
  const ro = new ResizeObserver(() => {
    // --hdr-top-h: on phones the header slides up by the brand row's height, so only the tabs stay pinned
    const now = [['--hdr-h', $('#hdr').offsetHeight], ['--tb-h', $('#toolbar').offsetHeight], ['--hdr-top-h', $('#tabs').offsetTop]];
    if (String(now) !== was) { was = String(now); for (const [k, px] of now) root.style.setProperty(k, px + 'px'); }
    refit();
  });
  ro.observe($('#hdr')); ro.observe($('#toolbar'));
  document.fonts?.addEventListener('loadingdone', refit);  // names get wider once the web font is in
  // Graphs are drawn to size. Only the width matters: phones also report a "resize" when their address bar slides away.
  let width = innerWidth;
  addEventListener('resize', debounce(() => {
    if (listView()) fillRows();                            // a taller window has room for more rows
    if (innerWidth === width) return;
    width = innerWidth;
    if ($('#dlg-creator').open) renderCreatorChart();
    if (state.view === 'compare') renderCompareChart();
  }, 150));
  wireTooltips();

  // creator links outside the table (top movers, highlights)
  document.addEventListener('click', (e) => {
    const a = e.target.closest('[data-creator]');
    if (!a || a.closest('#tbody') || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    openCreator(a.dataset.creator);
  });
  $('#cr-actions').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-cr]'); if (!b || !cr.c) return;
    const c = cr.c;
    if (b.dataset.cr === 'fav') { toggleFav(c); return; }
    if (b.dataset.cr === 'compare') {
      // joins the creators that are being compared already, if there's room; otherwise it's the first of a new comparison
      const now = cmp.list.map(creatorKey), key = creatorKey(c);
      const keys = now.includes(key) ? now : now.length < 4 ? [...now, key] : [key];
      $('#dlg-creator').close(); location.hash = 'compare=' + keys.map(encodeURIComponent).join(',');
    }
    else if (b.dataset.cr === 'edit') { $('#dlg-creator').close(); openEdit(c.id); }
    else if (b.dataset.cr === 'share') {
      // the nightly job makes a page per creator (c/<handle>) — those links get a preview card on Discord / X
      const url = creatorLink(c);
      if (canPicture(c)) sharePicture('creator', [c], url, b); else copyLink(url);
    }
  });
  // (which button is on is marked by the code that draws that part)
  const segPick = (id, fn) => $(id).addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) fn(b); });
  segPick('#up-win', (b) => { ups.win = Number(b.dataset.w); renderUploads(); });
  segPick('#up-kind', (b) => { ups.kind = b.dataset.k; renderUploads(); });
  if ($('#up-game')) segPick('#up-game', (b) => { ups.game = b.dataset.g; renderUploads(); });
  segPick('#rk-win', (b) => { rk.win = Number(b.dataset.w); renderRankings(); });
  segPick('#rk-kind', (b) => { rk.kind = b.dataset.k; renderRankings(); });
  segPick('#rk-tabs', (b) => { rk.list = b.dataset.l; renderRankings(); });
  segPick('#cr-vtab', (b) => { cr.vtab = b.dataset.v; renderCreatorVideos(); });
  segPick('#cr-metric', (b) => { cr.metric = b.dataset.m; renderCreatorChart(); });
  segPick('#cr-range', (b) => { cr.range = b.dataset.r; renderCreatorChart(); });
  segPick('#cmp-metric', (b) => { cmp.metric = b.dataset.m; setHash(viewHash()); renderCompareChart(); });
  segPick('#cmp-range', (b) => { cmp.range = b.dataset.r; setHash(viewHash()); renderCompareChart(); });
  // two of them: a picture. More don't fit in one, so the link
  $('#cmp-share')?.addEventListener('click', () => {
    const l = cmp.list, url = compareLink(l);
    if (l.length === 2 && l.every(canPicture)) sharePicture('versus', l, url, $('#cmp-share')); else shareLink(l.map((c) => c.name).join(' vs '), url);
  });
  $('#cmp-chips').addEventListener('click', (e) => { const b = e.target.closest('[data-rm]'); if (!b) return; const n = Number(b.dataset.rm); cmp.list = cmp.list.filter((c, i) => i !== n); renderCompare(); });
  const cmpAdd = (key) => { const c = findCreator(key); if (c && cmp.list.length < 4 && !cmp.list.includes(c)) { cmp.list = [...cmp.list, c]; renderCompare(); } $('#cmp-input').value = ''; $('#cmp-sugg').classList.remove('open'); $('#cmp-input').focus(); };
  $('#cmp-input').addEventListener('input', compareSuggest);
  $('#cmp-input').addEventListener('keydown', (e) => {
    const items = $$('#cmp-sugg [data-add]'); const on = items.findIndex((x) => x.classList.contains('on'));
    if (e.key === 'Enter') { e.preventDefault(); if (items[Math.max(0, on)]) cmpAdd(items[Math.max(0, on)].dataset.add); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (!items.length) return; const n = (on + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length; items.forEach((x, i) => x.classList.toggle('on', i === n)); }
    else if (e.key === 'Escape' && $('#cmp-sugg').classList.contains('open')) { e.preventDefault(); e.stopPropagation(); $('#cmp-sugg').classList.remove('open'); }
  });
  $('#cmp-sugg').addEventListener('click', (e) => { const b = e.target.closest('[data-add]'); if (b) cmpAdd(b.dataset.add); });
  $('#pg-compare').addEventListener('click', (e) => { if (!e.target.closest('.cmp-search')) $('#cmp-sugg').classList.remove('open'); });
  $('#dlg-creator').addEventListener('close', () => {
    // back to the tab underneath: its title and its address
    setTitle(viewTitle());
    if (/^#c=/.test(location.hash)) setHash(viewHash());
  });
  // (both: when the ?… part of the address changes too, going back or forward only says "popstate". "hashchange" comes a
  // moment later: when the address has changed again by then, it's about a place that was already left)
  // (the windows without an address of their own don't stay open over another tab. The owner's do: there may be typing in them)
  addEventListener('popstate', () => { for (const id of ['share', 'favs', 'legend', 'suggest', 'privacy']) $('#dlg-' + id)?.close(); routeHash(); syncUrl(); });      // (syncUrl: the address says which search and filters are on now)
  addEventListener('hashchange', (e) => { if (e.newURL === location.href) routeHash(); });
  updateFavBtn();
  // suggest
  $('#suggest-btn').addEventListener('click', openSuggest);
  document.addEventListener('click', (e) => { const a = e.target.closest('[data-suggest]'); if (a) { e.preventDefault(); openSuggest(); } });
  $('#sug-form').addEventListener('submit', (e) => { e.preventDefault(); sendSuggestion(); });

  // load failures: the whole list (reload the page), or one download inside a window
  $('#retry-load').addEventListener('click', () => location.reload());
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-retry]'); if (!b) return;
    if (b.dataset.retry === 'history') {
      if ($('#dlg-creator').open && cr.c) { $('#cr-growth-note').textContent = ''; renderCreatorChart(); fillProfile(cr.c); }
      if (state.view === 'compare') renderCompareChart();
    }
    if (b.dataset.retry === 'videos' && cr.c) { $('#cr-videos').innerHTML = '<div class="empty-note">Loading videos…</div>'; fillProfile(cr.c); }
  });

  document.addEventListener('visibilitychange', catchUp);
  let tick = Date.now();
  setInterval(() => {
    renderUpdated();
    if (lookAgain || Date.now() - tick > 5 * 6e4) catchUp();            // the computer was asleep: that's coming back to the tab as well
    tick = Date.now();
  }, 6e4);
}

wire();
init();
