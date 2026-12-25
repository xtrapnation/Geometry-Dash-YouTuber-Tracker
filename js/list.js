// The creator list: filters, sorting, shareable URLs, CSV export, table rows and the Columns picker.
// Plain scripts that share one global scope, loaded in the order listed in index.html.
'use strict';

/* ═══════════════ FILTERS ═══════════════ */
function buildMsel(id, options) {
  // only rebuilt when the options changed, so an open menu isn't replaced while someone is using it
  setHtml($('.msel-panel', $('#' + id)), options.map((o) =>
    `<button type="button" class="msel-opt" data-value="${esc(o.value)}">
      <span class="box"><svg width="10" height="10" viewBox="0 0 12 12"><path d="M2.5 6.5l2.5 2.5 4.5-5" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
      ${esc(o.label)}<span class="cnt">${o.count.toLocaleString('en-US')}</span></button>`).join(''));
  updateMselLabel(id);
}
// The menu button's text, and which options are ticked
function updateMselLabel(id) {
  const root = $('#' + id);
  const key = root.dataset.key;
  const on = key === 'upload' ? [...state.filters.upload] : langsOn();
  const base = key === 'upload' ? 'Upload status' : 'Language';
  let txt = base;
  if (on.length === 1) txt = key === 'upload' ? UPLOAD[on[0]] : languages().get(on[0])?.label || on[0];
  else if (on.length > 1) txt = `${base} · ${on.length}`;
  $('.lbl', root).textContent = txt;
  $('.field-btn', root).classList.toggle('active', on.length > 0);
  for (const o of $$('.msel-opt', root)) { const yes = on.includes(o.dataset.value); o.classList.toggle('on', yes); o.setAttribute('aria-pressed', yes); }
}
// Every language in the list and how many creators have it
const languages = perList(() => {
  const counts = new Map();
  for (const c of state.creators) {
    const k = langKey(c);
    const e = counts.get(k) || { value: k, label: (c.language || 'English').trim(), count: 0 };
    e.count++;
    counts.set(k, e);
  }
  return counts;
});
// The languages picked in the menu or by the link. One that nobody in the list has (an old link) is ignored,
// instead of showing an empty list for something the menu doesn't even offer.
const langsOn = () => [...state.filters.lang].filter((v) => !state.creators.length || languages().has(v));
function renderLangFilter() {
  const opts = [...languages().values()].sort((a, b) => b.count - a.count);
  buildMsel('msel-lang', opts);
  setHtml($('#lang-list'), opts.map((o) => `<option value="${esc(o.label)}">`).join(''));
  const up = { yes: 0, rare: 0, no: 0 };
  state.creators.forEach((c) => (up[c.uploading] = (up[c.uploading] || 0) + 1));
  buildMsel('msel-upload', Object.keys(UPLOAD).map((v) => ({ value: v, label: UPLOAD[v], count: up[v] || 0 })));
}
function filtersActive() {
  return !!(state.q || state.type || state.range.subs || state.range.views || state.filters.upload.size || langsOn().length);
}

// Size & views sliders. Stepped stops so small and huge channels both get room on the slider.
const RANGE_STOPS = {
  subs: [0, 1e3, 2.5e3, 5e3, 1e4, 2.5e4, 5e4, 1e5, 2.5e5, 5e5, 1e6, 2.5e6, 5e6, 1e7, Infinity],
  // view growth since the last update; the bottom end also includes channels that lost views
  views: [-Infinity, 0, 1e4, 5e4, 1e5, 2.5e5, 5e5, 1e6, 2.5e6, 5e6, 1e7, 2.5e7, 5e7, 1e8, Infinity],
};
const RANGE_VALUE = { subs: (c) => c.subscribers, views: viewDelta };
function rangeText(key) {
  const r = state.range[key];
  if (!r) return 'Any';
  const s = RANGE_STOPS[key], lo = s[r[0]], hi = s[r[1]];
  const f = (n) => (key === 'views' ? fmtG(n) : fmtN(n));
  if (key === 'views' && r[0] === 0 && hi === 0) return 'losing / flat';
  if (hi === Infinity) return `${f(lo)}+`;
  if (r[0] === 0) return `up to ${f(hi)}`;
  return `${f(lo)} – ${f(hi)}`;
}
function syncRangeUI() {
  for (const el of $$('.rng')) {
    const key = el.dataset.key, max = RANGE_STOPS[key].length - 1;
    const [lo, hi] = state.range[key] || [0, max];
    const loIn = $('.lo', el), hiIn = $('.hi', el);
    loIn.max = hiIn.max = max;
    loIn.value = lo; hiIn.value = hi;
    // (for screen readers, which would only say "4")
    for (const [el, at] of [[loIn, lo], [hiIn, hi]]) { const v = RANGE_STOPS[key][at]; el.setAttribute('aria-valuetext', !Number.isFinite(v) || (key === 'subs' && !v) ? 'no limit' : key === 'views' ? `${fmtG(v)} views` : `${fmtN(v)} subscribers`); }
    $('.rng-fill', el).style.left = (lo / max) * 100 + '%';
    $('.rng-fill', el).style.right = (100 - (hi / max) * 100) + '%';
    $('.rng-val', el).textContent = rangeText(key);
  }
  const parts = [];
  if (state.range.subs) parts.push(`${rangeText('subs')} subs`);
  if (state.range.views) parts.push(`${rangeText('views')} view growth`);
  const btn = $('#range-drop .field-btn');
  $('.lbl', btn).textContent = parts.length ? parts.join(' · ') : 'Size & growth';
  btn.classList.toggle('active', parts.length > 0);
  btn.title = parts.join(' · ');      // (the button itself may be too narrow for it)
}

function clearFilters() {
  const pressed = document.activeElement?.closest('#clear-btn, [data-clear]');
  state.q = ''; state.type = '';
  state.range.subs = null; state.range.views = null;
  syncRangeUI();
  state.filters.upload.clear(); state.filters.lang.clear();
  $('#search').value = '';
  $$('#type-seg button').forEach((b) => b.classList.toggle('on', b.dataset.type === ''));
  updateMselLabel('msel-upload'); updateMselLabel('msel-lang');
  syncUrl();
  render();
  if (pressed && matchMedia('(hover: hover)').matches) $('#search').focus();      // the button that was pressed is gone
}
// The view (search, filters, sort, period) lives in the address bar, so a copied link opens the same list.
// Defaults are left out to keep links short. Favourites stay out: they're saved per browser.
const SORT_KEYS = ['rank', 'name', 'subscribers', 'totalViews', 'medianViews', 'videoCount', 'recent', 'subGrowth', 'viewGrowth', 'uploading'];
const SORT_LABEL = { rank: 'rank', name: 'name', subscribers: 'subscribers', totalViews: 'views', medianViews: 'views per new video', videoCount: 'uploads', recent: 'recent uploads', subGrowth: 'sub growth', viewGrowth: 'view growth', uploading: 'upload status' };
// Which way a column sorts at first: A to Z, #1 first and active first, but the biggest number first
const firstDir = (k) => (k === 'name' || k === 'rank' || k === 'uploading' ? 1 : -1);
// Safari allows 100 address changes in 30 seconds and gives an error after that, so while a slider is dragged
// or someone is typing the address follows about 3 times a second (syncUrlSoon). A few clicks in a row go right away.
let urlAt = 0, urlTimer = 0;   // urlAt moves up 350 ms with every change; it may be 4 changes ahead of the clock
function syncUrlSoon() {
  clearTimeout(urlTimer);
  const wait = urlAt - 1400 - Date.now();
  if (wait <= 0) syncUrl(); else urlTimer = setTimeout(syncUrl, wait);
}
function syncUrl() {
  clearTimeout(urlTimer);
  const u = new URL(location.href), p = u.searchParams;
  const set = (k, v) => (v ? p.set(k, v) : p.delete(k));
  set('q', state.q);
  set('type', state.type);
  set('up', [...state.filters.upload].join(','));
  set('lang', langsOn().join(','));
  set('subs', state.range.subs ? state.range.subs.join('-') : '');
  set('vg', state.range.views ? state.range.views.join('-') : '');
  set('sort', state.sortKey !== 'subscribers' || state.sortDir !== -1 ? state.sortKey + (state.sortDir === 1 ? '-asc' : '') : '');
  set('p', state.uploadWin !== 1 ? String(state.uploadWin) : '');
  const next = u.pathname + (p.toString() ? '?' + p.toString().replace(/%2C/g, ',') : '') + u.hash;
  if (next === location.pathname + location.search + location.hash) return;
  urlAt = Math.max(urlAt, Date.now()) + 350;
  // the history entry keeps what it remembers about the tab (see setHash)
  try { history.replaceState(history.state, '', next); } catch (e) {}
}
function applyUrl() {
  const p = new URL(location.href).searchParams;
  // (someone may have started typing before the scripts were here)
  const q = (p.get('q') || $('#search').value).slice(0, 80).trim(); if (q) { state.q = q; $('#search').value = q; }
  const t = p.get('type'); if (t === 'shorts' || t === 'regular') state.type = t;
  for (const v of (p.get('up') || '').split(',')) if (Object.keys(UPLOAD).includes(v)) state.filters.upload.add(v);
  for (const v of (p.get('lang') || '').toLowerCase().split(',')) if (v.trim() && v.length <= 40) state.filters.lang.add(v.trim());
  for (const [k, key] of [['subs', 'subs'], ['vg', 'views']]) {
    const m = /^(\d+)-(\d+)$/.exec(p.get(k) || ''), max = RANGE_STOPS[key].length - 1;
    if (m && +m[1] < +m[2] && +m[2] <= max && !(+m[1] === 0 && +m[2] === max)) state.range[key] = [+m[1], +m[2]];
  }
  const sm = /^(\w+?)(-asc)?$/.exec(p.get('sort') || '');
  if (sm && SORT_KEYS.includes(sm[1])) { state.sortKey = sm[1]; state.sortDir = sm[2] ? 1 : -1; }
  const w = Number(p.get('p')); if ([1, 7, 28].includes(w)) state.uploadWin = w;
  $$('#type-seg button').forEach((b) => b.classList.toggle('on', b.dataset.type === state.type));
  $$('.win-pick [data-win]').forEach((x) => x.classList.toggle('on', Number(x.dataset.win) === state.uploadWin));
  if (state.range.subs || state.range.views) syncRangeUI();
}

/* ═══════════════ SHARE & EXPORT ═══════════════ */
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; }
  catch (e) {   // older browsers: copy from a text box. It has to be inside an open window, because nothing outside that can be selected
    const ta = Object.assign(document.createElement('textarea'), { value: text }); ta.style.cssText = 'position:fixed;top:0;opacity:0';
    ($$('dialog[open]').pop() || document.body).append(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch (err) {}
    ta.remove(); return ok;
  }
}
async function copyLink(url) { if (await copyText(url)) toast('Link copied.', 'ok'); else prompt('Copy this link:', url); }
// Phones have a share menu of their own; everywhere else the link is copied
async function shareLink(title, url) {
  if (navigator.share && matchMedia('(hover: none)').matches) { try { await navigator.share({ title, url }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  await copyLink(url);
}
// A picture to post, with its own window (js/share.js, only downloaded now). kind: creator, versus or favs. When that can't
// be loaded, the link is copied.
let shareP = null, sharePress = 0;        // sharePress: which press this is. Only the last one opens, and only where it was pressed
const canPicture = (c) => !!c._rank && !isGone(c);
const sharePlace = () => [sharePress, state.view, ...$$('dialog[open]').map((d) => d.id), $('#dlg-creator').open && creatorKey(cr.c), state.view === 'compare' && cmp.list.map(creatorKey)].join();
$('#dlg-creator').addEventListener('close', (e) => { if (!e.currentTarget.open) sharePress++; });
// The button while the script is on its way: "Loading…", or just fading when it's only an icon
function shareBusy(btn, on) {
  if (!btn) return;
  if (!on) { btn.removeAttribute('aria-busy'); if (btn._label) { btn.textContent = btn._label; btn.style.minWidth = ''; btn._label = null; } return; }
  btn.setAttribute('aria-busy', 'true');
  if (!btn._label && !btn.children.length) { btn._label = btn.textContent; btn.style.minWidth = btn.offsetWidth + 'px'; btn.textContent = 'Loading…'; }
}
async function sharePicture(kind, list, link, btn = null) {
  if ($('#dlg-share')?.open) return;
  const press = ++sharePress, place = sharePlace(), mine = () => btn?._press === press; if (btn) btn._press = press;
  const slow = setTimeout(() => { if (mine()) shareBusy(btn, true); }, 250);
  if (!shareP && $('#dlg-share')) shareP = loadScript('js/share.js' + ASSET_V).then(() => true, () => { shareP = null; return false; });
  const ok = await Promise.race([shareP, sleep(10000)]);
  clearTimeout(slow); if (mine()) shareBusy(btn, false);      // (pressed again: that press takes it off)
  if (place !== sharePlace()) return;                       // (another press, or they went somewhere else meanwhile)
  if (ok) openShare(kind, list); else await copyLink(link);
}
const favsToShare = () => state.creators.filter(isFav).sort((a, b) => (b.subscribers || 0) - (a.subscribers || 0));
// #favourites=<channel ids>: opens them on another device, or for a friend. At most 100, so the link stays usable
// everywhere. What's after the # is never sent to a server.
const FAVS_MAX = 100;
const favsLink = () => `${CONFIG.siteUrl}#favourites=${favsToShare().slice(0, FAVS_MAX).map(creatorKey).join(',')}`;
async function copyFavsLink() {
  const n = favsToShare().length, link = favsLink();
  if (await copyText(link)) toast(n > FAVS_MAX ? `Link copied. It has the ${FAVS_MAX} biggest of your ${n.toLocaleString('en-US')} favourites.` : `Link copied. It opens ${n === 1 ? 'your favourite' : `your ${n} favourites`}.`, 'ok'); else prompt('Copy this link:', link);
}
// The list exactly as it's shown (filters + sort), every number in full, ready for Excel / Google Sheets
function downloadCsv() {
  const rows = sorted(filtered());
  if (!rows.length) { toast('There are no creators in this list to download.', 'err'); return; }
  const day = new Date().toLocaleDateString('en-CA');
  const cols = [
    ['Rank', (c) => c._rank], ['Name', (c) => c.name], ['Channel', ytLink], ['Channel ID', (c) => c.channelId],
    ['Type', (c) => (c.type === 'shorts' ? 'Shorts' : 'Longform')], ['Language', (c) => c.language || 'English'],
    ['Subscribers', (c) => c.subscribers], ['Total views', (c) => c.totalViews], ['Videos', (c) => c.videoCount],
    ['Views per new video', (c) => c.medianViews],
    ['Subs gained 24h', (c) => c.subGrowth1d], ['Subs gained 7d', (c) => c.subGrowth7d], ['Subs gained 28d', (c) => c.subGrowth28d],
    ['Views gained 24h', (c) => c.viewGrowth1d], ['Views gained 7d', (c) => c.viewGrowth7d], ['Views gained 28d', (c) => c.viewGrowth28d],
    ['Uploads 24h', (c) => c.uploads1d], ['Uploads 7d', (c) => c.uploads7d], ['Uploads 28d', (c) => c.uploads28d],
    ['Uploading', (c) => (UPLOAD[c.uploading] ? statusName(c) : '')], ['Last upload', (c) => (c.lastUploadAt ? new Date(c.lastUploadAt).toISOString().slice(0, 10) : '')],
    ['Added to tracker', (c) => c.addedAt || ''], ['Stats from', (c) => (c.fetchedAt ? new Date(c.fetchedAt).toISOString().slice(0, 10) : '')],
  ];
  // quote everything that needs it; a leading = + - @ is prefixed so spreadsheets don't run it as a formula
  const cell = (v) => { if (v == null) return ''; let x = String(v); if (typeof v === 'string' && /^[=+\-@]/.test(x)) x = "'" + x; return /[",\n\r]/.test(x) ? '"' + x.replace(/"/g, '""') + '"' : x; };
  const csv = '\uFEFF' + [cols.map(([h]) => h).join(','), ...rows.map((c) => cols.map(([, f]) => cell(f(c))).join(','))].join('\r\n');
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })), download: `gd-youtubers-${day}.csv` });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast(`Downloaded ${rows.length.toLocaleString('en-US')} creator${rows.length === 1 ? '' : 's'} as a spreadsheet (CSV)`, 'ok');
}
function renderSharePop() {
  const n = filtered().length, all = state.creators.length, langs = langsOn(), fav = state.favOnly;
  const bits = [];
  if (fav) bits.push('favourites');
  if (state.q) bits.push(`“${esc(state.q)}”`);
  if (state.type) bits.push(state.type === 'shorts' ? 'Shorts' : 'Longform');
  if (state.filters.upload.size) bits.push([...state.filters.upload].map((v) => UPLOAD[v]).join('/'));
  if (langs.length) bits.push(langs.length === 1 ? esc(languages().get(langs[0])?.label || langs[0]) : langs.length + ' languages');
  if (state.range.subs || state.range.views) bits.push('size/growth');
  $('#share-pop').innerHTML = `<div class="pop-title">Share &amp; export</div>
    <div class="share-what">${n === all ? `All <b>${all.toLocaleString('en-US')}</b> creators` : `<b>${n.toLocaleString('en-US')}</b> of ${all.toLocaleString('en-US')} creators`}${bits.length ? ' · ' + bits.join(' · ') : ''}<br>sorted by ${esc(SORT_LABEL[state.sortKey] || state.sortKey)} · ${winLabel()} period</div>
    ${fav ? '' : `<button type="button" class="share-opt" data-share="link"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/></svg><span><b>Copy link to this view</b><small>Opens with the same search, filters, sort and period</small></span></button>`}
    ${fav ? `<button type="button" class="share-opt" data-share="favlink"${favsToShare().length ? '' : ' disabled'}><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/></svg><span><b>Copy link to your favourites</b><small>Opens them on another phone or computer, or for a friend</small></span></button>
    <button type="button" class="share-opt" data-share="favpic"${favsToShare().some(canPicture) ? '' : ' disabled'}><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m21 16-5-5-9 9"/></svg><span><b>Picture of your favourites</b><small>Up to 12 of them, to post anywhere</small></span></button>` : ''}
    <button type="button" class="share-opt" data-share="csv"${n ? '' : ' disabled'}><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/></svg><span><b>Download as spreadsheet (CSV)</b><small>${n ? `${n.toLocaleString('en-US')} row${n === 1 ? '' : 's'}, all numbers in full · opens in Excel / Google Sheets` : 'No creators in this list'}</small></span></button>`;
}

/* ═══════════════ RENDER: TABLE ═══════════════ */
// ── Search ──
// Names in plain letters, so "duc" finds Đức, "cyberstrike" finds cyberstrıke and "twxsted" finds 𝓽𝔀𝔁𝓼𝓽𝓮𝓭
const PLAIN_LETTERS = { ı: 'i', ø: 'o', đ: 'd', ł: 'l', æ: 'ae', œ: 'oe', ß: 'ss' };
const plainText = (s) => (/^[\x00-\x7f]*$/.test(s) ? s.toLowerCase()
  : s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[ıøđłæœß]/g, (x) => PLAIN_LETTERS[x]));
const bareText = (s) => plainText(s).replace(/[^\p{L}\p{N}]+/gu, '');
// c.handle: their @handle now, when it isn't the one in their link any more (from the nightly job)
const handleNow = (c) => (c.handle ? '@' + c.handle.replace(/^@/, '') : '');
// What a creator can be found by. Worked out the first time someone searches, and again if the owner changes the name or link.
function searchText(c) {
  if (c._find && c._find.n === c.name && c._find.u === c.url && c._find.h === c.handle && c._find.i === c.channelId) return c._find;
  const name = c.name || '', handle = handleOf(c).toLowerCase(), now = handleNow(c).toLowerCase();
  return (c._find = {
    n: c.name, u: c.url, h: c.handle, i: c.channelId, name: name.toLowerCase(),
    from: Math.max(0, name.search(/[^\s\u200b-\u200f\ufeff]/)),   // where the name really starts (some begin with a space or an invisible character)
    other: [...new Set([plainText(name), handle, plainText(handle), now, plainText(now)])].join('\n'),
    keys: [chKey(c.url), c.channelId, now].map((k) => (k || '').toLowerCase()),      // for a pasted link
    bare: [...new Set([name, handle, now, ...name.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 3)].map(bareText))].filter(Boolean),            // for typing mistakes (see nearly)
  });
}
// How well a creator fits the search text q (trimmed, lower case). 3 = the name starts with it, 2 = the name has it in it,
// 1 = only the @handle or the name in plain letters does, 0 = not found. A pasted link to a channel only finds that channel.
let lastQ = '', lastPlainQ = '', lastKey = '';
function searchRank(c, q) {
  if (q !== lastQ) { lastQ = q; lastPlainQ = plainText(q) || q; lastKey = (chKey(q) || '').toLowerCase(); }
  const f = searchText(c), at = f.name.indexOf(q);
  if (lastKey) return f.keys.includes(lastKey) ? 3 : 0;
  if (at >= 0) return at <= f.from ? 3 : 2;
  return f.other.includes(q) || f.other.includes(lastPlainQ) ? 1 : 0;
}
// Letters to change, add, leave out or swap to get from a to b; 9 when it's more than max
function lettersApart(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return 9;
  let two = [], one = [...Array(b.length + 1).keys()];
  for (let i = 1; i <= a.length; i++) {
    const row = [i]; let low = i;
    for (let j = 1; j <= b.length; j++) {
      let v = Math.min(one[j] + 1, row[j - 1] + 1, one[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, two[j - 2] + 1);
      row.push(v); if (v < low) low = v;
    }
    if (low > max) return 9;
    two = one; one = row;
  }
  return one[b.length];
}
// Nobody fits the search q: creators whose name or @handle is nearly that (typing mistakes), the closest first, then the biggest
function nearly(q) {
  const t = bareText(q), max = t.length < 7 ? 1 : 2;
  if (t.length < 4 || chKey(q)) return [];
  return state.creators.map((c) => ({ c, d: Math.min(...searchText(c).bare.map((b) => lettersApart(t, b, max))) })).filter((x) => x.d <= max)
    .sort((a, b) => a.d - b.d || (b.c.subscribers || 0) - (a.c.subscribers || 0)).map((x) => x.c);
}
// The @handle that fits the search: the one in their link, or else the one they have now
function foundHandle(c, q) {
  const has = (h) => h.toLowerCase().includes(q.replace(/^@/, '')), old = handleOf(c), now = handleNow(c);
  return !has(old) && has(now) ? now : old;
}

$('#search').addEventListener('focus', () => whenIdle(() => state.creators.forEach(searchText)));   // so the first letter is as quick as the rest

// The creators that pass the search box, type, upload status, language, favourites and the range sliders.
function filtered() {
  const q = state.q.trim().toLowerCase();
  const { upload } = state.filters, lang = new Set(langsOn());
  const ranges = Object.entries(state.range).filter(([, r]) => r)
    .map(([key, r]) => [RANGE_VALUE[key], RANGE_STOPS[key][r[0]], RANGE_STOPS[key][r[1]]]);
  return state.creators.filter((c) => {
    if (q && !searchRank(c, q)) return false;
    if (state.type && c.type !== state.type) return false;
    if (state.favOnly && !state.favs.has(creatorKey(c))) return false;
    if (upload.size && !upload.has(c.uploading)) return false;
    if (lang.size && !lang.has(langKey(c))) return false;
    for (const [valueOf, lo, hi] of ranges) {
      const v = valueOf(c);
      if (v == null || v < lo || v > hi) return false;
    }
    return true;
  });
}
// Everyone's place from A to Z, worked out once per list (comparing 2,000 names with each other takes a while,
// comparing their places doesn't). Names that count as the same share a place.
const namePlace = perList(() => {
  const { compare } = new Intl.Collator(), place = new Map();
  let prev = null, at = 0;
  for (const x of state.creators.map((c) => ({ c, name: (c.name || '').toLowerCase() })).sort((a, b) => compare(a.name, b.name))) {
    if (prev != null && compare(prev, x.name)) at++;
    place.set(x.c, at); prev = x.name;
  }
  return place;
});
// The number a creator is sorted by for column k; null always sorts last (see sorted).
function sortValue(c, k) {
  switch (k) {
    case 'rank': return c._rank;
    case 'name': return namePlace().get(c);
    case 'subGrowth': return subDelta(c);
    case 'viewGrowth': return viewDelta(c);
    case 'uploading': return { yes: 0, rare: 1, no: 2 }[c.uploading] ?? 3;
    case 'recent': return c[`uploads${state.uploadWin}d`];
    default: return c[k];
  }
}
function sorted(list) {
  const { sortKey: k, sortDir: dir } = state, known = [], missing = [];
  for (const c of list) { const v = sortValue(c, k); if (v == null) missing.push(c); else known.push({ c, v }); }
  // Equal values: the bigger creator first, so ranks never show out of order (going from few subscribers to many, they count down)
  const rank = (c) => c._rank ?? 1e9, tie = k === 'subscribers' ? -dir : 1;
  known.sort((a, b) => dir * (a.v - b.v) || tie * (rank(a.c) - rank(b.c)));
  missing.sort((a, b) => rank(a) - rank(b));   // missing values always sink to the bottom
  return known.map((x) => x.c).concat(missing);
}

function recentHtml(c) {
  const n = c[`uploads${state.uploadWin}d`];
  if (n == null) return '<span class="recent-n zero">—</span>';
  const capped = state.uploadWin === 28 && c.uploadsCapped;
  return `<span class="recent-n${n === 0 ? ' zero' : ''}">${n}${capped ? '+' : ''}</span>`;
}
// Phones show one number per row: whatever the list is sorted by.
function keyHtml(c) {
  const val = (v, unit, dim) => `<span class="key-val"><span class="big${dim ? ' dim' : ''}">${v}</span>${unit ? `<span class="unit">${unit}</span>` : ''}</span>`;
  const win = state.uploadWin === 1 ? '24h' : state.uploadWin + 'd';
  switch (state.sortKey) {
    case 'totalViews': return val(fmtN(c.totalViews), 'views', c.totalViews == null);
    case 'videoCount': return val(c.videoCount == null ? '—' : c.videoCount.toLocaleString('en-US'), c.videoCount === 1 ? 'video' : 'videos', c.videoCount == null);
    case 'medianViews': return val(fmtN(c.medianViews), 'per new video', c.medianViews == null);
    case 'recent': {
      const n = c[`uploads${state.uploadWin}d`];
      return val(n == null ? '—' : n + (state.uploadWin === 28 && c.uploadsCapped ? '+' : ''), `upload${n === 1 ? '' : 's'} · ${win}`, !n);
    }
    case 'subGrowth': { const d = subDelta(c); return `<span class="key-val"><span class="pill ${growthTier(d, 1)}">${fmtG(d)}</span><span class="unit">subs · ${win}</span></span>`; }
    case 'viewGrowth': { const d = viewDelta(c); return `<span class="key-val"><span class="pill ${growthTier(d, 100)}">${fmtG(d)}</span><span class="unit">views · ${win}</span></span>`; }
    case 'uploading': return statusHtml(c);
    default: return val(fmtSubs(c.subscribers), '', c.subscribers == null);
  }
}
// Phone layout: the one number per row follows the sort; patched lazily as rows go on the page.
let keySig = '';
function updateKeyCells() { keySig = `${state.sortKey}|${state.uploadWin}`; }
function patchKey(tr) {
  if (!compact.matches || tr._key === keySig) return;
  const c = creatorById.get(Number(tr.dataset.id)); if (!c) return;
  tr.cells[2].innerHTML = keyHtml(c);
  tr._key = keySig;
}
const isGone = (c) => (c.goneChecks || 0) >= 2;
// No upload for over a year: the nightly job reads these once a week (canWait in scripts/update-stats.mjs), so they have no 24h growth
const isWeekly = (c) => !!c.lastUploadAt && !!c.fetchedAt && c.fetchedAt - c.lastUploadAt > 365 * 864e5;
const goneDate = (c) => (c.goneSince ? new Date(c.goneSince + 'T12:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '');
const isFav = (c) => state.favs.has(creatorKey(c));
const favBtn = (c) => `<button type="button" class="fav${isFav(c) ? ' on' : ''}" data-act="fav" title="${isFav(c) ? 'Remove from favourites' : 'Add to favourites'}" aria-label="Favourite ${esc(c.name)}" aria-pressed="${isFav(c)}">${isFav(c) ? '★' : '☆'}</button>`;
// Favourites are saved in this browser. The saved ones are read again before every change, because another tab may have
// added some since this page was opened (unless saving doesn't work here: then this page's own are all there is).
let favsSaved = true;
const savedFavs = () => { try { return new Set(JSON.parse(localStorage.getItem('gd-favs') || '[]')); } catch (e) { return new Set(state.favs); } };
function toggleFav(c) {
  const k = creatorKey(c), next = favsSaved ? savedFavs() : new Set(state.favs);
  if (state.favs.has(k)) next.delete(k); else next.add(k);
  keepFavs(next);
}
function keepFavs(next) {
  try { localStorage.setItem('gd-favs', JSON.stringify([...next])); favsSaved = true; } catch (e) {
    if (favsSaved) toast("Your browser isn't letting this site save, so favourites will be gone when you close or refresh the page.", 'err');
    favsSaved = false;
  }
  setFavs(next);
}
// Use these favourites from now on, and change the stars of the creators for whom that makes a difference
function setFavs(next) {
  const was = state.favs, night = favNight(), seen = favSeen(), news = favsWithNews().length; state.favs = next;
  // what somebody uploaded before they got their star isn't news
  if (night > seen.at && !news && [...next].some((k) => !was.has(k))) saveFavSeen({ at: night, before: seen.at });
  for (const c of state.creators) {
    if (was.has(creatorKey(c)) === isFav(c)) continue;
    swapButton(rowEls.get(c.id)?.querySelector('.fav'), favBtn(c));
    if (cr.c === c && $('#dlg-creator').open) swapButton($('#cr-fav'), crFavBtn(c));
  }
  if (cr.c && !state.creators.length && $('#dlg-creator').open) swapButton($('#cr-fav'), crFavBtn(cr.c));    // (opened before the list was here)
  updateFavBtn();
  if (state.favOnly) { render(); renderFavNews(); }
}
addEventListener('storage', (e) => { if (e.key === 'gd-favs') setFavs(savedFavs()); else if (e.key === 'gd-favs-seen') updateFavBtn(); });   // changed in another tab
// ── Favourites from a link (#favourites=…) ──
// Remembered until the list is complete (routeHash and retryMissingCreator in creator.js). They're only added when the
// visitor says so; ids nobody has are left out.
let linkedFavs = null, linkedLost = 0;       // linkedLost: how many in the link can't be anybody (it was cut off, say)
function askLinkedFavs() {
  const d = $('#dlg-favs'), asked = linkedFavs?.length || 0, list = [...new Set((linkedFavs || []).map(findCreator).filter(Boolean))]; linkedFavs = null;
  const lost = linkedLost + asked - list.length; linkedLost = 0;
  if (!d || !state.creators.length) return;
  if (!list.length) { if (lost) toast(`Couldn't find ${lost === 1 ? 'the creator' : 'any of the creators'} in this link. They may have been removed from the tracker.`, 'err'); return; }
  const fresh = list.filter((c) => !isFav(c)), n = fresh.length, add = $('#favs-add');
  $('#favs-title').textContent = `${plural(list.length, 'favourite')} from a link`;
  $('#favs-text').textContent = n ? `Add ${list.length === 1 ? 'it' : 'them'} to your own?${state.favs.size ? ' The ones you already have stay.' : ''}` : list.length === 1 ? 'You have this one already.' : 'You have all of them already.';
  $('#favs-list').innerHTML = list.map((c) => `<li>${avatarHtml(c)}<span>${esc(c.name)}</span>${isFav(c) ? '<i title="You have this one" aria-hidden="true">★</i><span class="sr-only">, you have this one</span>' : ''}</li>`).join('');
  $('#favs-no').textContent = n ? 'Not now' : 'Close';
  add.hidden = !n; add.textContent = n === list.length ? 'Add to my favourites' : `Add the ${n === 1 ? 'one' : n} you don't have`;
  add.onclick = () => {
    const next = favsSaved ? savedFavs() : new Set(state.favs), had = next.size;
    for (const c of fresh) next.add(creatorKey(c));
    d.close(); keepFavs(next);
    if (next.size > had) toast(`Added ${plural(next.size - had, 'favourite')}.`, 'ok');
  };
  if (!d.open) d.showModal();
  $('.dlg-body', d).scrollTop = 0;
  sayLost(lost);
}
// Replace a button with its new version; if it was picked with the keyboard, the new one is too
function swapButton(b, html) {
  if (!b) return;
  const had = document.activeElement === b, tpl = document.createElement('template');
  tpl.innerHTML = html;
  const next = tpl.content.firstElementChild;
  b.replaceWith(next);
  if (had) next.focus({ preventScroll: true });
}
// The number on the Favourites tab: the ones that are (still) on the list
function updateFavBtn() {
  const n = state.creators.length ? state.creators.filter(isFav).length : state.favs.size;
  const news = favsWithNews(), about = `New videos from ${news.length === 1 ? '1 favourite' : news.length + ' favourites'} since you last looked`;
  setHtml($('#fav-n'), !n ? '' : n + (news.length ? `<i class="fav-dot" title="${about}"></i><span class="sr-only">. ${about}</span>` : ''));
  favIntro(news);
}

// ── What's new from the favourites ──
// gd-favs-seen: { at, before } = the night (the time of the newest numbers) the visitor last looked at the Favourites tab
// for, and the one they had looked at before that. Only these two times are kept.
let favSeenHere = {};                   // the same, where nothing can be saved
const favNight = () => state.statsAt || Date.parse(state.updatedAt) || 0;
function favSeen() {
  let x = null; try { x = JSON.parse(localStorage.getItem('gd-favs-seen')); } catch (e) {}
  if (!(x?.at >= favSeenHere.at)) x = favSeenHere.at ? favSeenHere : x || {};      // (saving can fail with an older one still there: the later look counts)
  const ok = (t) => (Number.isFinite(t) && t > 0 && t <= Math.max(Date.now(), favNight()) ? t : 0);      // (a time that's still to come is no use)
  return { at: ok(x.at), before: ok(x.before) };
}
function saveFavSeen(x) { favSeenHere = x; try { localStorage.setItem('gd-favs-seen', JSON.stringify(x)); } catch (e) {} }
// The favourites who uploaded since the visitor last looked, the newest upload first. The first time nobody did.
function favsWithNews() {
  const night = favNight(); if (!night || !state.favs.size || !state.creators.length || state.view === 'favourites') return [];
  const { at } = favSeen(); if (!at) { saveFavSeen({ at: night }); return []; }
  return state.creators.filter((c) => isFav(c) && !isGone(c) && c.lastUploadAt > at).sort((a, b) => b.lastUploadAt - a.lastUploadAt);
}
// The sentence above the list makes room for the news. It stays there unseen, so the page doesn't move.
function favIntro(news) {
  const el = $('#intro-text'); if (!el) return;       // (an older copy of the page)
  let was = $('.intro-was', el);
  if (!news.length) { if (was) { el.replaceChildren(...was.childNodes); el.classList.remove('news'); } return; }
  if (!was) { was = document.createElement('span'); was.className = 'intro-was'; was.append(...el.childNodes); el.append(was, document.createElement('span')); el.classList.add('news'); }
  const name = (c, max) => { const l = [...c.name.trim()]; return esc(l.length > max ? l.slice(0, max - 1).join('').trim() + '…' : l.join('')); }, n = news.length;
  setHtml(el.lastChild, `<a href="#favourites">${n === 2 ? `${name(news[0], 24)} and ${name(news[1], 24)}` : name(news[0], 32) + (n > 2 ? ` and ${n - 1} more of your favourites` : '')} uploaded since you last looked.</a>`);
}
// The tab itself: videos of the last 7 days and milestones. The videos are in the creators' own small files, which are
// only downloaded here.
let favNewsNo = 0, favLook = null;       // favLook: what was new before this look. It stays the same until another tab is opened, also when a newer list comes in
async function renderFavNews() {
  const box = $('#fav-news'), no = ++favNewsNo; if (!box) return;
  const night = favNight(), favs = state.creators.filter(isFav);
  box.hidden = !favs.length || !night; if (box.hidden) return;
  const seen = favSeen(); favLook ??= night > seen.at ? seen.at : seen.before;
  saveFavSeen({ at: Math.max(night, seen.at), before: favLook });
  const before = favLook, from = night - 7 * 864e5, here = () => no === favNewsNo && state.view === 'favourites';
  const who = favs.filter((c) => !isGone(c) && profileId(c) && c.lastUploadAt >= from).sort((a, b) => b.lastUploadAt - a.lastUploadAt).slice(0, 30);
  const miles = () => {
    const at = new Map(favs.filter((c) => !isGone(c)).map((c) => [c.channelId, c])), l = [];
    for (const [id, m, day] of [...msFile?.events || []].sort((a, b) => dayMs(b[2]) - dayMs(a[2]) || b[1] - a[1])) if (at.has(id) && dayMs(day) >= from) { l.push([at.get(id), m, day]); at.delete(id); }
    setHtml($('#fav-mile'), (who.length ? '<span>Last 7 days</span>' : '') + l.slice(0, 4).map(([c, m, day]) => `<a class="fav-chip" href="${esc(creatorHref(c))}" data-creator="${esc(creatorKey(c))}"><b>${esc(c.name)}</b> passed ${fmtN(m)} subscribers · ${dayText(day)}</a>`).join(''));
  };
  miles(); loadMilestones().then(() => { if (here()) miles(); });
  if (!who.length) { putFavVids(`<p>${favs.length === 1 ? "Your favourite hasn't" : `None of your ${favs.length.toLocaleString('en-US')} favourites have`} uploaded in the last 7 days.</p>`); return; }
  // Everything at once when it comes quickly. Otherwise what's there after a moment, and the rest behind it as it comes
  const files = who.map(profileNow), shown = [], draw = () => { if (here() && files.some((x) => x !== undefined)) putFavVids(favVidsHtml(who, files, before, from, shown)); };
  if (!files.includes(undefined)) { draw(); return; }
  const cards = !!$('#fav-vids a'); let late = false;
  if (!cards) putFavVids(favVidsHtml(who, null));
  const all = Promise.all(who.map((c, k) => loadProfile(c).then((x) => { files[k] = x; if (late) draw(); })));
  await Promise.race([all, sleep(cards ? 400 : 2500)]);
  late = true; draw();
}
// Puts the cards on the page. The ones that are the same stay as they are, and so does how far the strip was slid
function putFavVids(html) {
  const el = $('#fav-vids'); if (el._html === html) return;
  el._html = html;
  const tpl = document.createElement('template'); tpl.innerHTML = html;
  const strip = $('.fav-strip:not([aria-hidden])', el), next = $('.fav-strip:not([aria-hidden])', tpl.content);
  for (const x of next ? next.children : []) x._html = x.outerHTML;
  if (!strip || !next) { el.replaceChildren(tpl.content); return; }
  const had = [...strip.children].findIndex((x) => x.contains(document.activeElement)), n = next.children.length;
  [...next.children].forEach((x, i) => { const was = strip.children[i]; if (!was) strip.append(x); else if (was._html !== x._html) was.replaceWith(x); });
  while (strip.children.length > n) strip.lastChild.remove();
  if (had >= 0 && document.activeElement === document.body) focusFavVid(had);
}
// Up to 12 cards, newest first. Nobody gets a third one before everybody had two. files: undefined = still on its way,
// those get an empty card at the end. shown: the videos that are on the page already, which keep their place.
function favVidsHtml(who, files, before, from, shown = []) {
  const card = (thumb, title, meta, ch, wait = '') => `<div class="fav-vid"${wait}>${thumb}<div class="fav-vt">${title}</div><div class="vid-meta">${meta}</div>${ch}</div>`;
  const empty = (n) => card('<span class="up-thumb"></span>', '', '&nbsp;', '<span class="up-ch">&nbsp;</span>', ' aria-hidden="true"').repeat(n);
  if (!files) return `<span class="sr-only">Loading videos…</span><div class="fav-strip" aria-hidden="true">${empty(Math.min(12, who.length))}</div>`;     // empty cards of the same size
  const wait = Math.min(6, files.filter((p) => p === undefined).length);
  const all = files.flatMap((p, k) => (p?.videos || []).filter((v) => v[2] >= from).sort((a, b) => b[2] - a[2]).map(([id, t, at, views, dur], i) => ({ c: who[k], id, t, at, views, dur, i })));
  if (!all.length && !wait) return files.some((p) => p?.error) ? '<p>Couldn\'t load their videos. <button type="button" class="link-btn" data-fav-retry>Try again</button></p>' : '<p>Their newest videos show up here after the next nightly update.</p>';
  const newest = (a, b) => b.at - a.at, old = shown.map((id) => all.find((v) => v.id === id)).filter(Boolean), rest = all.filter((v) => !old.includes(v));
  const some = [...old, ...[...rest.filter((v) => v.i < 2).sort(newest), ...rest.filter((v) => v.i > 1).sort(newest)].slice(0, Math.max(0, 12 - wait - old.length)).sort(newest)];
  shown.splice(0, shown.length, ...some.map((v) => v.id));
  return `<div class="fav-strip">${some.map((v) => {
    const url = `https://www.youtube.com/watch?v=${encodeURIComponent(v.id)}`;
    return card(`<a class="up-thumb" href="${esc(url)}" target="_blank" rel="noopener" tabindex="-1" aria-hidden="true">${thumbHtml(v.id)}${v.dur ? `<i>${fmtDur(v.dur)}</i>` : ''}</a>`,
      `<a class="up-title" href="${esc(url)}" target="_blank" rel="noopener">${esc(v.t)}</a>`,
      `${before && v.at > before ? '<b class="fav-new">New</b> ' : ''}${timeAgo(v.at)} · ${fmtN(v.views)} view${v.views === 1 ? '' : 's'}`,
      `<a class="up-ch" href="${esc(creatorHref(v.c))}" data-creator="${esc(creatorKey(v.c))}">${avatarHtml(v.c)}<span>${esc(v.c.name)}</span></a>`);
  }).join('')}${empty(wait)}</div>`;
}
const crFavBtn = (c) => `<button class="btn${isFav(c) ? ' fav-on' : ''}" type="button" data-cr="fav" id="cr-fav">${isFav(c) ? '★ Favourite' : '☆ <span class="m-hide">Add to favourites</span><span class="m-show">Favourite</span>'}</button>`;
function rowHtml(c) {
  const sd = subDelta(c), vd = viewDelta(c);
  // Only label the period when it differs from the one in the column header
  const pill = (d, kind, scale) => growthCellHtml(c, d, kind, scale);
  const r = c._rank;
  const tags = [
    `<span class="tag ${c.type === 'shorts' ? 'shorts' : 'regular'}">${c.type === 'shorts' ? 'Shorts' : 'Longform'}</span>`,
    langKey(c) !== 'english' && langKey(c) !== 'curator' ? `<span class="tag lang" title="${esc(c.language)}">${esc(langCode(c))}</span>` : '',
    (c.name || '').toLowerCase() === 'xtrapnation' ? '<span class="tag curator">Creator</span>' : '',
    isGone(c) ? `<span class="tag gone" title="YouTube hasn't found this channel since ${goneDate(c)} (deleted, terminated or hidden). Stats are from before that.">Unavailable</span>` : '',
  ].join('');
  return `<tr data-id="${c.id}"${isGone(c) ? ' class="is-gone"' : ''}>
    <td class="c-rank">${rankCellHtml(c)}</td>
    <td class="c-name"><a class="ch" href="${esc(creatorHref(c))}" data-creator="${esc(creatorKey(c))}" title="Graphs &amp; details for ${esc(c.name)}">${avatarHtml(c)}
      <span class="ch-text"><span class="ch-name">${esc(c.name)}</span><span class="tags">${tags}</span></span></a><a class="yt-link" href="${esc(ytLink(c))}" target="_blank" rel="noopener" title="Open on YouTube" aria-label="Open ${esc(c.name)} on YouTube"><svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M23 7.2a3 3 0 0 0-2.1-2.1C19 4.6 12 4.6 12 4.6s-7 0-8.9.5A3 3 0 0 0 1 7.2 31 31 0 0 0 .5 12a31 31 0 0 0 .5 4.8 3 3 0 0 0 2.1 2.1c1.9.5 8.9.5 8.9.5s7 0 8.9-.5a3 3 0 0 0 2.1-2.1 31 31 0 0 0 .5-4.8 31 31 0 0 0-.5-4.8ZM9.7 15.1V8.9l5.8 3.1-5.8 3.1Z"/></svg></a>${favBtn(c)}</td>
    <td class="c-key">${keyHtml(c)}</td>
    <td class="c-sub" data-label="Subscribers"><span class="big${c.subscribers == null ? ' dim' : ''}">${fmtSubs(c.subscribers)}</span></td>
    <td class="c-views" data-label="Views"><span class="tnum${c.totalViews == null ? ' dim' : ''}">${fmtN(c.totalViews)}</span></td>
    <td class="c-vpv" data-label="Views per new video"><span class="tnum${c.medianViews == null ? ' dim' : ''}">${fmtN(c.medianViews)}</span></td>
    <td class="c-uploads" data-label="Total uploads"><span class="tnum${c.videoCount == null ? ' dim' : ''}">${c.videoCount == null ? '—' : c.videoCount.toLocaleString('en-US')}</span></td>
    <td class="c-recent" data-label="Uploads ${state.uploadWin === 1 ? '24h' : state.uploadWin + 'd'}">${recentHtml(c)}</td>
    <td class="c-g1" data-label="Sub growth">${pill(sd, 'subs', 1)}</td>
    <td class="c-g2" data-label="View growth">${pill(vd, 'views', 100)}</td>
    <td class="c-upl" data-label="Uploading">${statusHtml(c)}</td>
    <td class="c-open"><button type="button" data-act="details">Graphs &amp; details</button><a href="${esc(ytLink(c))}" target="_blank" rel="noopener">Open on YouTube ↗</a></td>
    <td class="c-admin admin-only">
      <button class="row-btn" data-act="fetch" title="Fetch this channel's stats now"><svg width="14" height="14"><use href="#i-refresh"/></svg></button>
      <button class="row-btn" data-act="edit" title="Edit"><svg width="14" height="14"><use href="#i-edit"/></svg></button>
    </td>
  </tr>`;
}

// ── Rows ──
// Only the rows near the screen are on the page: a few at first, more as you scroll down. A row is made the first
// time it's needed and then kept. Sorting and filtering only reorder rows, so nothing is parsed twice and pictures
// aren't loaded again.
let dataVersion = 0, rowsVersion = -1;
let currentRows = [], shownCount = 0;   // the creators in the list as it's filtered and sorted now, and how many of them have their row on the page
let shownView = null;                   // the search, filters and sort those rows are for
let rowH = 64;                          // how tall a row is, measured each time the list is drawn
let rowSig = '';                        // the period, sort and search a row must be up to date with before it's shown
const compact = matchMedia('(max-width: 860px)'); // phone layout: collapsible rows
const rowEls = new Map(), creatorById = new Map();
function buildRows() {
  rowEls.clear(); creatorById.clear();
  for (const c of state.creators) creatorById.set(c.id, c);
  rowsVersion = dataVersion;
}
// The rows of these creators, making the ones that don't exist yet. `old` = the rows on the page from before a newer
// list came in: the ones that would look exactly the same are used again.
function rowsFor(list, old = null) {
  const make = [];
  for (const c of list) {
    if (rowEls.has(c.id)) continue;
    const html = rowHtml(c), was = old?.get(c.id);
    if (was && was._html === html && !$('.spin', was)) rowEls.set(c.id, was); else make.push([c.id, html]);
  }
  if (make.length) {
    const tpl = document.createElement('template');
    tpl.innerHTML = make.map((x) => x[1]).join('');
    const key = `${state.sortKey}|${state.uploadWin}`;
    [...tpl.content.children].forEach((tr, i) => { tr._html = make[i][1]; tr._win = state.uploadWin; tr._key = key; rowEls.set(make[i][0], tr); });
  }
  return list.map((c) => rowEls.get(c.id)).filter(Boolean);
}
// Where the rows start and end on the screen, and how tall one is. All of it is read in one go, because reading after
// a change makes the browser lay out the page again.
function measureRows() {
  const body = $('#tbody'), n = body.rows.length, all = body.getBoundingClientRect(), end = $('#more-rows').getBoundingClientRect();
  if (n && all.height) rowH = all.height / n;
  return { on: end.width > 0, top: n ? all.top : end.top, end: end.top };   // on: false while another tab is showing
}
// Add rows until there are about 1.5 screens of them below the visible area. Runs while scrolling (see app.js).
function fillRows() {
  // someone is at the links at the bottom with the keyboard: don't push them away (unless they have scrolled on since)
  const foot = $('.foot:focus-visible, .foot :focus-visible')?.getBoundingClientRect();
  if (foot && foot.bottom > 0 && foot.top < innerHeight) return;
  if (shownCount >= currentRows.length) return;
  const at = measureRows(), short = innerHeight * 2.5 - at.end;
  if (!at.on || short <= 0) return;   // while another tab is showing nothing has a size; this runs again when the list is back
  const next = rowsFor(currentRows.slice(shownCount, shownCount + Math.max(20, Math.ceil(short / rowH))));
  next.forEach(patchRow);
  $('#tbody').append(...next);
  shownCount += next.length;
}
// Put these rows on the page in one go, so the table is never empty in between and the page stays where it's scrolled to
function putRows(rows) {
  const body = $('#tbody'), now = body.rows;
  if (now.length === rows.length && rows.every((tr, i) => now[i] === tr)) return;
  const el = document.activeElement, was = el?.closest('#tbody tr');
  if (was) el.blur();                                      // (or the browser scrolls to wherever the focused row goes)
  body.replaceChildren(...rows);
  if (!was) return;
  // someone was on a link or button in the list with the keyboard: put them back on it
  const tr = rows.find((x) => x.dataset.id === was.dataset.id);
  if (tr) $$('a, button', tr)[$$('a, button', was).indexOf(el)]?.focus({ preventScroll: true });
}
// After a newer list came in: new rows take over from the old ones what the visitor had open (phones), and the
// picture that's already loaded, so nothing blinks
function takeOver(rows, old) {
  for (const tr of rows) {
    const was = old.get(Number(tr.dataset.id)); if (!was || was === tr) continue;
    if (was.classList.contains('open')) tr.classList.add('open');
    const a = $('img.av', was), b = $('img.av', tr);
    if (a && b && a.src === b.src && a.complete && a.naturalWidth) { a.alt = b.alt; b.replaceWith(a); }
  }
}
// The rest of the work, right after the first rows are drawn: bring rows further away up to date (a few at a time, so
// the page never hangs), then add the ones just below the screen
let settling = 0;
function settleSoon() {
  cancelAnimationFrame(settling);
  settling = requestAnimationFrame(() => setTimeout(settleRows));
}
function settleRows() {
  const t = performance.now(), rows = $('#tbody').rows;
  // what's on the screen now goes first, all in one go
  const from = Math.max(0, Math.floor(-measureRows().top / rowH) - 4);
  [...rows].slice(from, from + Math.ceil(innerHeight / rowH) + 8).forEach(patchRow);
  for (const tr of rows) if (patchRow(tr) && performance.now() - t > 8) { settleSoon(); return; }
  fillRows();
}
function growthCellHtml(c, d, kind, scale) {
  return (d == null
    ? `<span class="pill t-none" title="${state.uploadWin === 1 && isWeekly(c) ? 'No upload for over a year, so checked once a week' : `Not enough history for ${winLabel()} yet`}">—</span>`
    : `<span class="pill ${growthTier(d, scale)}" title="${kind === 'subs' ? 'Subscribers' : 'Views'} gained in the last ${winLabel()}">${fmtG(d)}</span>`)
    + `<button class="row-btn x g-null admin-only" data-act="null-${kind}" title="Reset this growth: ignore everything before today (removes one-off jumps for good)">✕</button>`;
}
// Rows remember which period, sort and search they were last made for. A row is only brought up to date when it's
// about to be on the page, so switching 24h/7d/28d touches a few dozen rows, not all of them.
function patchRow(tr) {
  if (tr._sig === rowSig) return false;
  tr._sig = rowSig;
  patchPeriod(tr); patchKey(tr); patchHandle(tr);
  return true;
}
// Found by their @handle, or by a plain spelling of a fancy name: show the handle, so it's clear why they're in the list
function patchHandle(tr) {
  const q = state.q.trim().toLowerCase();
  if (!q && !tr._handle) return;
  const c = creatorById.get(Number(tr.dataset.id)); if (!c) return;
  const h = q && searchRank(c, q) === 1 ? foundHandle(c, q) : '';
  if (h === (tr._handle || '')) return;
  $('.tag.handle', tr)?.remove();
  if (h) $('.tags', tr).insertAdjacentHTML('afterbegin', `<span class="tag handle">${esc(h)}</span>`);
  tr._handle = h;
}
function patchPeriod(tr) {
  if (tr._win === state.uploadWin) return;
  const c = creatorById.get(Number(tr.dataset.id)); if (!c) return;
  const cell = (k) => tr.querySelector('.' + k);
  cell('c-rank').innerHTML = rankCellHtml(c);
  const rc = cell('c-recent'); rc.innerHTML = recentHtml(c); rc.dataset.label = `Uploads ${state.uploadWin === 1 ? '24h' : state.uploadWin + 'd'}`;
  cell('c-g1').innerHTML = growthCellHtml(c, subDelta(c), 'subs', 1);
  cell('c-g2').innerHTML = growthCellHtml(c, viewDelta(c), 'views', 100);
  tr._win = state.uploadWin;
}

/* ═══════════════ COLUMNS (show/hide, saved in this browser) ═══════════════ */
const COLS = [
  ['views', 'Views'], ['vpv', 'Per video'], ['uploads', 'Uploads'], ['recent', 'Recent uploads'],
  ['g1', 'Sub growth'], ['g2', 'View growth'], ['upl', 'Uploading'],
];
const hiddenCols = new Set((() => { try { return JSON.parse(localStorage.getItem('gd-hidecols') || '[]'); } catch (e) { return []; } })());
// Columns turned on by hand that would otherwise hide themselves (Per video, while there's no data for it)
const shownCols = new Set((() => { try { return JSON.parse(localStorage.getItem('gd-showcols') || '[]'); } catch (e) { return []; } })());
// Per video comes from the nightly job (typical views of the last 10 uploads); until a run fills it in, every
// row would show "—", so the column hides itself. It can still be switched on in Columns.
const noData = (k) => k === 'vpv' && state.creators.length > 0 && !state.creators.some((c) => c.medianViews != null);
const colHidden = (k) => hiddenCols.has(k) || (noData(k) && !shownCols.has(k));
function applyCols() {
  for (const [k] of COLS) document.body.classList.toggle('hide-' + k, colHidden(k));
}
function renderColsPop() {
  // a column the user wants but the window is too narrow for is marked, so the toggle doesn't look broken
  const tooNarrow = (k) => !colHidden(k) && getComputedStyle($(`#tbl thead th.c-${k}`)).display === 'none';
  const note = (k) => (noData(k) ? '<small title="No data for this column yet. It fills in after the nightly update">no data yet</small>' : tooNarrow(k) ? '<small title="Hidden because the window is too narrow">wider window</small>' : '');
  $('#cols-pop').innerHTML = '<div class="pop-title">Columns</div>'
    + COLS.map(([k, label]) => `<label class="col-opt"><input type="checkbox" data-col="${k}"${colHidden(k) ? '' : ' checked'}>${label}${note(k)}</label>`).join('')
    + `<div class="cols-foot"><span>Saved in this browser</span><button type="button" data-cols="all">Show all</button></div>`;
}
function setCol(k, on) {
  if (on) { hiddenCols.delete(k); shownCols.add(k); } else { hiddenCols.add(k); shownCols.delete(k); }
  try { localStorage.setItem('gd-hidecols', JSON.stringify([...hiddenCols])); localStorage.setItem('gd-showcols', JSON.stringify([...shownCols])); } catch (e) {}
  applyCols();
}
applyCols();

/* ═══════════════ COMPACT ROWS (saved in this browser) ═══════════════ */
function applyCompact() {
  document.body.classList.toggle('compact-rows', state.compactRows);
  const b = $('#compact-btn'); b.classList.toggle('on', state.compactRows); b.setAttribute('aria-pressed', state.compactRows);
}
function toggleCompact() {
  state.compactRows = !state.compactRows;
  try { localStorage.setItem('gd-compact', state.compactRows ? '1' : '0'); } catch (e) {}
  applyCompact();
  fillRows();  // shorter rows: more of them fit on screen
}
applyCompact();

// The box under the table: no matches, no favourites yet, or the list couldn't load at all.
// Favourites with fewer than 5 in it: the biggest active creators, to star with one click
function renderFavStart() {
  const box = $('#fav-start'); if (!box) return;      // (an older copy of the page)
  box.hidden = !state.favOnly || filtersActive() || currentRows.length >= 5;
  if (box.hidden) return;
  const big = state.creators.filter((c) => c.uploading === 'yes' && !isGone(c) && !isFav(c)).sort((a, b) => a._rank - b._rank);
  const list = ['regular', 'shorts'].flatMap((t) => big.filter((c) => c.type === t).slice(0, 6)).sort((a, b) => a._rank - b._rank);
  setHtml(box, `<h3>Add a creator</h3><div>${list.map((c) => `<button type="button" data-star="${esc(creatorKey(c))}" aria-label="Add ${esc(c.name)} to favourites">${avatarHtml(c)}<span><b>${esc(c.name)}</b><small>${fmtSubs(c.subscribers)} subscribers</small></span><i aria-hidden="true">☆</i></button>`).join('')}</div>`);
}
$('#fav-start')?.addEventListener('click', (e) => {
  const b = e.target.closest('[data-star]'), c = b && findCreator(b.dataset.star); if (!c) return;
  const at = $$('#fav-start button').indexOf(b);
  toggleFav(c); $$('#fav-start button')[at]?.focus({ preventScroll: true });
});
$('#fav-news')?.addEventListener('click', (e) => { if (e.target.closest('[data-fav-retry]')) { putFavVids(''); $('#fav-news-h').focus({ preventScroll: true }); renderFavNews(); } });
// Closing a creator who isn't a favourite any more: the card they were opened from is gone, so the keyboard goes on next to it
let favFrom = 0;
$('#fav-news')?.addEventListener('click', (e) => { const v = e.target.closest('.fav-vid'); favFrom = v ? [...v.parentNode.children].indexOf(v) : 0; });
$('#dlg-creator').addEventListener('close', (e) => { const d = e.currentTarget, at = document.activeElement; if (!d.open && state.view === 'favourites' && (at === document.body || d.contains(at))) focusFavVid(favFrom); });      // (at first the focus can still be in the closed window)
function focusFavVid(at) {
  const all = $$('#fav-vids .fav-vid .up-ch[href]');
  ($('#fav-news').hidden ? $('#tabs a.on') : all[Math.min(at, all.length - 1)] || $('#fav-news-h'))?.focus({ preventScroll: true });
}
function emptyText() {
  const failed = state.source === 'none', fav = state.favOnly && (!state.favs.size || !filtersActive());
  $('#empty-h').textContent = failed ? "Couldn't load the creator list" : fav ? 'No favourites yet' : state.favOnly ? 'None of your favourites match' : 'No creators match';
  $('#empty-p').textContent = failed ? `${loadErrorText(state.loadError)} Check your connection, then try again.`
    : fav ? 'Press ☆ next to a creator to keep them here with their latest numbers. Favourites are saved in this browser.' : 'Try a different search or clear the filters.';
  $('#retry-load').hidden = !failed;
  $('#empty [data-clear]').hidden = failed || fav;
  $('#empty .empty-suggest').hidden = failed || state.favOnly;
  // the ones the filters hide, or else the ones with nearly that name
  const q = failed || state.favOnly ? '' : state.q.trim().toLowerCase(), hidden = q ? state.creators.filter((c) => searchRank(c, q)).sort((a, b) => (b.subscribers || 0) - (a.subscribers || 0)) : [], some = (hidden.length || !q ? hidden : nearly(q)).slice(0, 3);
  const near = $('#empty-near') || {}; near.hidden = !some.length;
  setHtml(near, some.length ? `<span>${hidden.length ? 'Hidden by your filters:' : 'Did you mean:'}</span> ${some.map((c) => `<button type="button" class="btn" data-near="${esc(c.name)}">${esc(c.name)}</button>`).join(' ')}` : '');
}
// Searched, sorted or filtered before the list is there: say that it's coming, or the page seems to ignore it
function showWaiting() {
  const loading = !state.source, asked = filtersActive() || state.sortKey !== 'subscribers' || state.sortDir !== -1 || winKey() !== 1;
  const el = $('#waiting'), text = loading && asked ? `Loading the full list. ${state.q ? 'Your search works' : 'Your choice shows'} as soon as it is here.` : '';
  $('#tbody').classList.toggle('waiting', !!text);
  if (el && el.textContent !== text) { if (text && el.firstChild) el.firstChild.textContent = text; else el.innerHTML = text && `<span>${text}</span>`; }     // (a new <span> would fade in again)
  if (loading) markControls();
}
// Show the list as it's searched, filtered and sorted now
function render() {
  syncActiveCard(); showWaiting();
  $('#clear-btn').classList.toggle('show', filtersActive());
  const on = [state.type, state.filters.upload.size, langsOn().length, state.range.subs || state.range.views].filter(Boolean).length;
  const more = $('#filters-btn'); if (more) { more.textContent = on ? `Filters (${on})` : 'Filters'; more.classList.toggle('on', on > 0); }
  // Still loading, or nothing could be loaded: leave the placeholder rows (or the nightly top 100) in place. Search,
  // filters and sort are already saved in state and get applied as soon as the data arrives.
  if (!state.source || (state.source === 'none' && !state.creators.length)) {
    if (state.source) {
      // The top 100 that's in the page can't be searched, sorted or shown for another period: then the message replaces it
      if (filtersActive() || state.favOnly || state.sortKey !== 'subscribers' || state.sortDir !== -1 || winKey() !== 1) $('#tbody').textContent = '';
      const rows = $$('#tbody .ch-name').length;
      if (!rows) emptyText();
      $('#empty').classList.toggle('show', !rows);
      $('#count').textContent = rows ? `Top ${rows}` : '';
      markControls(); showNoList();
    }
    syncUrlSoon(); return;
  }
  let old = null;
  if (rowsVersion !== dataVersion) {   // a newer list came in
    old = new Map([...$('#tbody').rows].map((tr) => [Number(tr.dataset.id), tr]));
    buildRows(); applyCols(); updateFavBtn();
    $('#tbody').classList.remove('early');
  }
  if (compact.matches) updateKeyCells();
  currentRows = sorted(filtered());
  showRows(old);

  const n = currentRows.length, total = state.creators.length;
  $('#empty').classList.toggle('show', !n);
  if (!n) emptyText();
  renderFavStart();
  setHtml($('#count'), !total ? '' : n === total ? `<b>${total.toLocaleString('en-US')}</b> creators` : `<b>${n.toLocaleString('en-US')}</b> of ${total.toLocaleString('en-US')}`);
  $('.rng-count').textContent = total ? `${n.toLocaleString('en-US')} creator${n === 1 ? ' matches' : 's match'}` : '';
  syncUrlSoon();
  markControls();
}
// Put the first rows of the list on the page: the ones on the screen now, the rest a moment later (settleRows), so typing
// and sorting feel instant. A new search, filter or sort starts at its first row. With newer stats or another period
// it's still the same list, so the visitor keeps the place they scrolled to and the rows they had.
function showRows(old) {
  const view = JSON.stringify([state.q, state.type, [...state.filters.upload], langsOn(), state.range, state.sortKey, state.sortDir, state.favOnly]);
  // (the first list has the same rows as the page itself, unless someone has searched, filtered or sorted already)
  const same = shownView === null ? !filtersActive() && state.sortKey === 'subscribers' && state.sortDir === -1 : view === shownView;
  shownView = view;
  rowSig = [state.uploadWin, compact.matches && state.sortKey, state.q].join('|');
  const at = measureRows();
  let top = at.top;
  if (!same && at.on) {
    const bar = Math.max($('#hdr').getBoundingClientRect().bottom, $('#tbl th').getBoundingClientRect().bottom);   // what's pinned above the rows
    if (top < bar - 1) { scrollBy(0, top - bar); top = bar; }
  }
  const last = Math.max(10, Math.ceil((innerHeight - top) / rowH) + 4);   // the last row that's on the screen, and a few to spare
  const rows = rowsFor(currentRows.slice(0, same && at.on ? Math.max(last, shownCount) : last), old);
  rows.slice(Math.max(0, Math.floor(-top / rowH) - 4), last).forEach(patchRow);
  putRows(rows);
  if (old) takeOver(rows, old);
  shownCount = rows.length;
  settleSoon();
}
// A refresh, or coming back from another page, goes on at the same place in the list: how many rows there were and how far
// it was scrolled is kept for this tab (from where the list starts: a message above it can come or go). app.js calls restorePlace once the first list is on the page.
addEventListener('pagehide', () => {
  try {
    if (listView()) sessionStorage.setItem('list-place', JSON.stringify({ at: location.href, rows: shownCount, top: $('#tbody').getBoundingClientRect().top }));
    else sessionStorage.removeItem('list-place');
  } catch (e) {}
});
function restorePlace() {
  let was = null; try { was = JSON.parse(sessionStorage.getItem('list-place')); } catch (e) {}
  if (was?.at !== location.href || !listView() || (performance.getEntriesByType('navigation')[0]?.type ?? 'navigate') === 'navigate') return;
  const more = rowsFor(currentRows.slice(shownCount, Math.min(was.rows, 500)));      // (more than that would take too long)
  more.forEach(patchRow);
  $('#tbody').append(...more);
  shownCount += more.length;
  scrollBy(0, $('#tbody').getBoundingClientRect().top - was.top);
}
// Show which sort, type and period are on
let shownControls = '';
function markControls() {
  const now = [state.sortKey, state.sortDir, state.type, state.uploadWin].join('|');
  if (now === shownControls) return;
  shownControls = now;
  $$('#type-seg button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.type === state.type));
  $$('.win-pick [data-win]').forEach((b) => b.setAttribute('aria-pressed', Number(b.dataset.win) === state.uploadWin));
  $$('#tbl th[data-sort]').forEach((th) => {
    const on = th.dataset.sort === state.sortKey;
    th.classList.toggle('sorted', on);
    th.setAttribute('aria-sort', on ? (state.sortDir === 1 ? 'ascending' : 'descending') : 'none');
    $('.arrow', th).textContent = on ? (state.sortDir === 1 ? '↑' : '↓') : '';
  });
  const ms = $('#m-sort');
  if ([...ms.options].some((o) => o.value === state.sortKey)) ms.value = state.sortKey;
  $('#m-dir').textContent = state.sortDir === 1 ? '↑' : '↓';
}
function flashRow(id) {
  const tr = $(`#tbody tr[data-id="${id}"]`);
  if (tr) { tr.classList.remove('flash'); void tr.offsetWidth; tr.classList.add('flash'); }
}
