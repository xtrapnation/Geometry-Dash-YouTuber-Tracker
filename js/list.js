// The creator list: filters, sorting, shareable URLs, CSV export, table rows and the Columns picker.
// Plain scripts that share one global scope, loaded in the order listed in index.html.
'use strict';

/* ═══════════════ FILTERS ═══════════════ */
function buildMsel(id, options) {
  const root = $('#' + id);
  const key = root.dataset.key;
  $('.msel-panel', root).innerHTML = options.map((o) =>
    `<button type="button" class="msel-opt${state.filters[key].has(o.value) ? ' on' : ''}" data-value="${esc(o.value)}">
      <span class="box"><svg width="10" height="10" viewBox="0 0 12 12"><path d="M2.5 6.5l2.5 2.5 4.5-5" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
      ${esc(o.label)}<span class="cnt">${o.count}</span></button>`).join('');
  updateMselLabel(id);
}
function updateMselLabel(id) {
  const root = $('#' + id);
  const key = root.dataset.key;
  const set = state.filters[key];
  const btn = $('.field-btn', root);
  const base = key === 'upload' ? 'Upload status' : 'Language';
  let txt = base;
  if (set.size === 1) {
    const v = [...set][0];
    txt = key === 'upload' ? UPLOAD[v] : (state.creators.find((c) => langKey(c) === v)?.language || v);
  } else if (set.size > 1) txt = `${base} · ${set.size}`;
  $('.lbl', root).textContent = txt;
  btn.classList.toggle('active', set.size > 0);
}
function renderLangFilter() {
  const counts = new Map();
  for (const c of state.creators) {
    const k = langKey(c);
    const e = counts.get(k) || { value: k, label: (c.language || 'English').trim(), count: 0 };
    e.count++;
    counts.set(k, e);
  }
  const opts = [...counts.values()].sort((a, b) => b.count - a.count);
  buildMsel('msel-lang', opts);
  $('#lang-list').innerHTML = opts.map((o) => `<option value="${esc(o.label)}">`).join('');
  const up = { yes: 0, rare: 0, no: 0 };
  state.creators.forEach((c) => (up[c.uploading] = (up[c.uploading] || 0) + 1));
  buildMsel('msel-upload', Object.keys(UPLOAD).map((v) => ({ value: v, label: UPLOAD[v], count: up[v] || 0 })));
}
function filtersActive() {
  return !!(state.q || state.type || state.range.subs || state.range.views || state.filters.upload.size || state.filters.lang.size);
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
}

function clearFilters() {
  state.q = ''; state.type = '';
  state.range.subs = null; state.range.views = null;
  syncRangeUI();
  state.filters.upload.clear(); state.filters.lang.clear();
  $('#search').value = '';
  $$('#type-seg button').forEach((b) => b.classList.toggle('on', b.dataset.type === ''));
  $$('.msel-opt').forEach((o) => o.classList.remove('on'));
  updateMselLabel('msel-upload'); updateMselLabel('msel-lang');
  syncUrl();
  render();
}
// The view (search, filters, sort, period) lives in the address bar, so a copied link opens the same list.
// Defaults are left out to keep links short. Favourites stay out: they're saved per browser.
const SORT_KEYS = ['rank', 'name', 'subscribers', 'totalViews', 'medianViews', 'videoCount', 'recent', 'subGrowth', 'viewGrowth', 'uploading'];
const SORT_LABEL = { rank: 'rank', name: 'name', subscribers: 'subscribers', totalViews: 'views', medianViews: 'views per video', videoCount: 'uploads', recent: 'recent uploads', subGrowth: 'sub growth', viewGrowth: 'view growth', uploading: 'upload status' };
function syncUrl() {
  const u = new URL(location.href), p = u.searchParams;
  const set = (k, v) => (v ? p.set(k, v) : p.delete(k));
  set('q', state.q);
  set('type', state.type);
  set('up', [...state.filters.upload].join(','));
  set('lang', [...state.filters.lang].join(','));
  set('subs', state.range.subs ? state.range.subs.join('-') : '');
  set('vg', state.range.views ? state.range.views.join('-') : '');
  set('sort', state.sortKey !== 'subscribers' || state.sortDir !== -1 ? state.sortKey + (state.sortDir === 1 ? '-asc' : '') : '');
  set('p', state.uploadWin !== 1 ? String(state.uploadWin) : '');
  const next = u.pathname + (p.toString() ? '?' + p.toString().replace(/%2C/g, ',') : '') + u.hash;
  if (next !== location.pathname + location.search + location.hash) history.replaceState(null, '', next);
}
function applyUrl() {
  const p = new URL(location.href).searchParams;
  const q = p.get('q'); if (q) { state.q = q.slice(0, 80); $('#search').value = state.q; }
  const t = p.get('type'); if (t === 'shorts' || t === 'regular') state.type = t;
  for (const [k, key] of [['up', 'upload'], ['lang', 'lang']]) for (const v of (p.get(k) || '').split(',')) if (v && /^[\w-]{1,30}$/.test(v)) state.filters[key].add(v);
  for (const [k, key] of [['subs', 'subs'], ['vg', 'views']]) {
    const m = /^(\d+)-(\d+)$/.exec(p.get(k) || ''), max = RANGE_STOPS[key].length - 1;
    if (m && +m[1] <= +m[2] && +m[2] <= max && !(+m[1] === 0 && +m[2] === max)) state.range[key] = [+m[1], +m[2]];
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
  catch (e) { const ta = Object.assign(document.createElement('textarea'), { value: text }); document.body.append(ta); ta.select(); const ok = document.execCommand('copy'); ta.remove(); return ok; }
}
// The list exactly as it's shown (filters + sort), every number in full, ready for Excel / Google Sheets
function downloadCsv() {
  const rows = sorted(filtered());
  const day = new Date().toLocaleDateString('en-CA');
  const cols = [
    ['Rank', (c) => c._rank], ['Name', (c) => c.name], ['Channel', (c) => c.url], ['Channel ID', (c) => c.channelId],
    ['Type', (c) => (c.type === 'shorts' ? 'Shorts' : 'Longform')], ['Language', (c) => c.language || 'English'],
    ['Subscribers', (c) => c.subscribers], ['Total views', (c) => c.totalViews], ['Videos', (c) => c.videoCount],
    ['Views per new video', (c) => c.medianViews],
    ['Subs gained 24h', (c) => c.subGrowth1d], ['Subs gained 7d', (c) => c.subGrowth7d], ['Subs gained 28d', (c) => c.subGrowth28d],
    ['Views gained 24h', (c) => c.viewGrowth1d], ['Views gained 7d', (c) => c.viewGrowth7d], ['Views gained 28d', (c) => c.viewGrowth28d],
    ['Uploads 24h', (c) => c.uploads1d], ['Uploads 7d', (c) => c.uploads7d], ['Uploads 28d', (c) => c.uploads28d],
    ['Uploading', (c) => UPLOAD[c.uploading] || ''], ['Last upload', (c) => (c.lastUploadAt ? new Date(c.lastUploadAt).toISOString().slice(0, 10) : '')],
    ['Added to tracker', (c) => c.addedAt || ''], ['Stats from', (c) => (c.fetchedAt ? new Date(c.fetchedAt).toISOString().slice(0, 10) : '')],
  ];
  // quote everything that needs it; a leading = + - @ is prefixed so spreadsheets don't run it as a formula
  const cell = (v) => { if (v == null) return ''; let x = String(v); if (typeof v === 'string' && /^[=+\-@]/.test(x)) x = "'" + x; return /[",\n\r]/.test(x) ? '"' + x.replace(/"/g, '""') + '"' : x; };
  const csv = '\uFEFF' + [cols.map(([h]) => h).join(','), ...rows.map((c) => cols.map(([, f]) => cell(f(c))).join(','))].join('\r\n');
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })), download: `gd-youtubers-${day}.csv` });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast(`Downloaded ${rows.length.toLocaleString()} creator${rows.length === 1 ? '' : 's'} as a spreadsheet (CSV)`, 'ok');
}
function renderSharePop() {
  const n = filtered().length, all = state.creators.length;
  const bits = [];
  if (state.q) bits.push(`“${esc(state.q)}”`);
  if (state.type) bits.push(state.type === 'shorts' ? 'Shorts' : 'Longform');
  if (state.filters.upload.size) bits.push([...state.filters.upload].map((v) => UPLOAD[v]).join('/'));
  if (state.filters.lang.size) bits.push(state.filters.lang.size + ' language' + (state.filters.lang.size > 1 ? 's' : ''));
  if (state.range.subs || state.range.views) bits.push('size/growth');
  $('#share-pop').innerHTML = `<div class="pop-title">Share &amp; export</div>
    <div class="share-what">${n === all ? `All <b>${all.toLocaleString()}</b> creators` : `<b>${n.toLocaleString()}</b> of ${all.toLocaleString()} creators`}${bits.length ? ' · ' + bits.join(' · ') : ''}<br>sorted by ${esc(SORT_LABEL[state.sortKey] || state.sortKey)} · ${winLabel()} period</div>
    <button type="button" class="share-opt" data-share="link"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/></svg><span><b>Copy link to this view</b><small>Opens with the same search, filters, sort and period</small></span></button>
    <button type="button" class="share-opt" data-share="csv"${n ? '' : ' disabled'}><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/></svg><span><b>Download as spreadsheet (CSV)</b><small>${n.toLocaleString()} rows, all numbers in full · opens in Excel / Google Sheets</small></span></button>`;
}

/* ═══════════════ RENDER: TABLE ═══════════════ */
// The creators that pass the search box, type, upload status, language, favourites and the range sliders.
function filtered() {
  const q = state.q.toLowerCase();
  const { upload, lang } = state.filters;
  const ranges = Object.entries(state.range).filter(([, r]) => r)
    .map(([key, r]) => [RANGE_VALUE[key], RANGE_STOPS[key][r[0]], RANGE_STOPS[key][r[1]]]);
  return state.creators.filter((c) => {
    if (q && !(c.name || '').toLowerCase().includes(q)) return false;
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
// The number (or text) a creator is sorted by for column k; null always sorts last (see sorted).
function sortValue(c, k) {
  switch (k) {
    case 'rank': return c._rank;
    case 'name': return (c.name || '').toLowerCase();
    case 'subGrowth': return subDelta(c);
    case 'viewGrowth': return viewDelta(c);
    case 'uploading': return { yes: 0, rare: 1, no: 2 }[c.uploading] ?? 3;
    case 'recent': return c[`uploads${state.uploadWin}d`];
    default: return c[k];
  }
}
function sorted(list) {
  const { sortKey: k, sortDir: dir } = state;
  return list.sort((a, b) => {
    const av = sortValue(a, k), bv = sortValue(b, k);
    if (av == null && bv == null) return 0;
    if (av == null) return 1;          // missing values always sink to the bottom
    if (bv == null) return -1;
    if (typeof av === 'string') return dir * av.localeCompare(bv);
    return dir * (av - bv);
  });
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
    case 'videoCount': return val(c.videoCount == null ? '—' : c.videoCount.toLocaleString(), 'videos', c.videoCount == null);
    case 'medianViews': return val(fmtN(c.medianViews), 'per video', c.medianViews == null);
    case 'recent': {
      const n = c[`uploads${state.uploadWin}d`];
      return val(n == null ? '—' : n + (state.uploadWin === 28 && c.uploadsCapped ? '+' : ''), `uploads · ${win}`, !n);
    }
    case 'subGrowth': { const d = subDelta(c); return `<span class="key-val"><span class="pill ${growthTier(d, 1)}">${fmtG(d)}</span><span class="unit">subs · ${win}</span></span>`; }
    case 'viewGrowth': { const d = viewDelta(c); return `<span class="key-val"><span class="pill ${growthTier(d, 100)}">${fmtG(d)}</span><span class="unit">views · ${win}</span></span>`; }
    case 'uploading': return `<span class="status ${esc(c.uploading)}"><i></i>${UPLOAD[c.uploading] || '—'}</span>`;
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
const goneDate = (c) => (c.goneSince ? new Date(c.goneSince + 'T12:00:00Z').toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '');
const isFav = (c) => state.favs.has(creatorKey(c));
const favBtn = (c) => `<button type="button" class="fav${isFav(c) ? ' on' : ''}" data-act="fav" title="${isFav(c) ? 'Remove from favourites' : 'Add to favourites'}" aria-label="Favourite ${esc(c.name)}" aria-pressed="${isFav(c)}">${isFav(c) ? '★' : '☆'}</button>`;
function toggleFav(c) {
  const k = creatorKey(c);
  if (state.favs.has(k)) state.favs.delete(k); else state.favs.add(k);
  try { localStorage.setItem('gd-favs', JSON.stringify([...state.favs])); } catch (e) {}
  const tr = rowEls.get(c.id); const b = tr?.querySelector('.fav'); if (b) b.outerHTML = favBtn(c);
  updateFavBtn();
  if (state.favOnly) render();
  if (cr.c === c && $('#dlg-creator').open) $('#cr-fav').outerHTML = crFavBtn(c);
}
function updateFavBtn() {
  const n = state.favs.size;
  $('#fav-n').textContent = n ? n : '';
}
const crFavBtn = (c) => `<button class="btn${isFav(c) ? ' fav-on' : ''}" type="button" data-cr="fav" id="cr-fav">${isFav(c) ? '★ Favourite' : '☆ <span class="m-hide">Add to favourites</span><span class="m-show">Favourite</span>'}</button>`;
function rowHtml(c) {
  const sd = subDelta(c), vd = viewDelta(c);
  // Only label the period when it differs from the one in the column header
  const pill = growthCellHtml;
  const r = c._rank;
  const tags = [
    `<span class="tag ${c.type === 'shorts' ? 'shorts' : 'regular'}">${c.type === 'shorts' ? 'Shorts' : 'Longform'}</span>`,
    langKey(c) !== 'english' && langKey(c) !== 'curator' ? `<span class="tag lang" title="${esc(c.language)}">${esc(langCode(c))}</span>` : '',
    (c.name || '').toLowerCase() === 'xtrapnation' ? '<span class="tag curator">Creator</span>' : '',
    isGone(c) ? `<span class="tag gone" title="YouTube can't find this channel since ${goneDate(c)} (deleted, terminated or hidden). Stats are from before that.">Unavailable</span>` : '',
  ].join('');
  return `<tr data-id="${c.id}"${isGone(c) ? ' class="is-gone"' : ''}>
    <td class="c-rank">${rankCellHtml(c)}</td>
    <td class="c-name"><a class="ch" href="#c=${esc(creatorKey(c))}" data-creator="${esc(creatorKey(c))}" title="Graphs &amp; details for ${esc(c.name)}">${avatarHtml(c)}
      <span class="ch-text"><span class="ch-name">${esc(c.name)}</span><span class="tags">${tags}</span></span></a><a class="yt-link" href="${esc(safeUrl(c.url))}" target="_blank" rel="noopener" title="Open on YouTube" aria-label="Open ${esc(c.name)} on YouTube"><svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M23 7.2a3 3 0 0 0-2.1-2.1C19 4.6 12 4.6 12 4.6s-7 0-8.9.5A3 3 0 0 0 1 7.2 31 31 0 0 0 .5 12a31 31 0 0 0 .5 4.8 3 3 0 0 0 2.1 2.1c1.9.5 8.9.5 8.9.5s7 0 8.9-.5a3 3 0 0 0 2.1-2.1 31 31 0 0 0 .5-4.8 31 31 0 0 0-.5-4.8ZM9.7 15.1V8.9l5.8 3.1-5.8 3.1Z"/></svg></a>${favBtn(c)}</td>
    <td class="c-key">${keyHtml(c)}</td>
    <td class="c-sub" data-label="Subscribers"><span class="big${c.subscribers == null ? ' dim' : ''}">${fmtSubs(c.subscribers)}</span></td>
    <td class="c-views" data-label="Views"><span class="tnum${c.totalViews == null ? ' dim' : ''}">${fmtN(c.totalViews)}</span></td>
    <td class="c-vpv" data-label="Views per video"><span class="tnum${c.medianViews == null ? ' dim' : ''}">${fmtN(c.medianViews)}</span></td>
    <td class="c-uploads" data-label="Total uploads"><span class="tnum${c.videoCount == null ? ' dim' : ''}">${c.videoCount == null ? '—' : c.videoCount.toLocaleString()}</span></td>
    <td class="c-recent" data-label="Uploads ${state.uploadWin === 1 ? '24h' : state.uploadWin + 'd'}">${recentHtml(c)}</td>
    <td class="c-g1" data-label="Sub growth">${pill(sd, 'subs', 1)}</td>
    <td class="c-g2" data-label="View growth">${pill(vd, 'views', 100)}</td>
    <td class="c-upl" data-label="Uploading"><span class="status ${esc(c.uploading)}"><i></i>${UPLOAD[c.uploading] || '—'}</span></td>
    <td class="c-open"><button type="button" data-act="details">Graphs &amp; details</button><a href="${esc(safeUrl(c.url))}" target="_blank" rel="noopener">Open on YouTube ↗</a></td>
    <td class="c-admin admin-only">
      <button class="row-btn" data-act="fetch" title="Fetch this channel's stats now"><svg width="14" height="14"><use href="#i-refresh"/></svg></button>
      <button class="row-btn" data-act="edit" title="Edit"><svg width="14" height="14"><use href="#i-edit"/></svg></button>
    </td>
  </tr>`;
}

// Rows are built once per data change and kept. Sorting and filtering only reorder
// the existing rows, so nothing is re-parsed and avatars aren't reloaded.
let dataVersion = 0, rowsVersion = -1;
let currentRows = [], shownCount = 0;
const CHUNK = 40;  // rows per batch: about 3 screens; more are added well before you scroll to them
// Add rows in chunks until there's ~1.5 screens of rows below the visible area.
function fillRows() {
  const sentinel = $('#more-rows');
  while (shownCount < currentRows.length && (shownCount === 0 || sentinel.getBoundingClientRect().top < innerHeight * 2.5)) {
    const next = rowsFor(currentRows.slice(shownCount, shownCount + CHUNK));
    for (const tr of next) { patchPeriod(tr); patchKey(tr); }
    $('#tbody').append(...next);
    shownCount += next.length;
  }
}
const compact = matchMedia('(max-width: 860px)'); // phone layout: collapsible rows
const rowEls = new Map(), creatorById = new Map();
// Rows are created only when they're first needed on the page (then kept for later sorts),
// so loading 2,000+ creators doesn't build 2,000+ rows up front.
function buildRows() {
  rowEls.clear(); creatorById.clear();
  for (const c of state.creators) creatorById.set(c.id, c);
  rowsVersion = dataVersion;
}
function rowsFor(list) {
  const missing = list.filter((c) => !rowEls.has(c.id));
  if (missing.length) {
    const tpl = document.createElement('template');
    tpl.innerHTML = missing.map(rowHtml).join('');
    const sig = `${state.sortKey}|${state.uploadWin}`;
    for (const tr of tpl.content.children) { tr._win = state.uploadWin; tr._key = sig; rowEls.set(Number(tr.dataset.id), tr); }
  }
  return list.map((c) => rowEls.get(c.id)).filter(Boolean);
}
function growthCellHtml(d, kind, scale) {
  return (d == null
    ? `<span class="pill t-none" title="Not enough history for ${winLabel()} yet">—</span>`
    : `<span class="pill ${growthTier(d, scale)}" title="${kind === 'subs' ? 'Subscribers' : 'Views'} gained in the last ${winLabel()}">${fmtG(d)}</span>`)
    + `<button class="row-btn x g-null admin-only" data-act="null-${kind}" title="Reset this growth: ignore everything before today (removes one-off jumps for good)">✕</button>`;
}
// Rows remember which period their growth/upload cells show; a row is patched only when it's
// about to be put on the page, so switching 24h/7d/28d touches ~100 rows, not all of them.
function patchPeriod(tr) {
  if (tr._win === state.uploadWin) return;
  const c = creatorById.get(Number(tr.dataset.id)); if (!c) return;
  const cell = (k) => tr.querySelector('.' + k);
  cell('c-rank').innerHTML = rankCellHtml(c);
  const rc = cell('c-recent'); rc.innerHTML = recentHtml(c); rc.dataset.label = `Uploads ${state.uploadWin === 1 ? '24h' : state.uploadWin + 'd'}`;
  cell('c-g1').innerHTML = growthCellHtml(subDelta(c), 'subs', 1);
  cell('c-g2').innerHTML = growthCellHtml(viewDelta(c), 'views', 100);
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
function emptyText() {
  const failed = state.source === 'none', fav = state.favOnly && !state.favs.size;
  $('#empty-h').textContent = failed ? "Couldn't load the creator list" : fav ? 'No favourites yet' : 'No creators match';
  $('#empty-p').textContent = failed ? `${loadErrorText(state.loadError)} Check your connection, then try again.`
    : fav ? 'Click the ☆ next to a creator, or Favourite on their page, to add them here. Favourites are saved in this browser.' : 'Try a different search or clear the filters.';
  $('#retry-load').hidden = !failed;
  $('#empty [data-clear]').hidden = failed || fav;
  $('#empty .empty-suggest').hidden = failed || fav;
}
function render() {
  emptyText();
  applyCols();
  syncActiveCard();
  // Still loading: leave the placeholder rows (or the nightly top 100) in place. Search, filters and sort
  // are already saved in state and get applied as soon as the data arrives.
  if (!state.source) { $('#clear-btn').classList.toggle('show', filtersActive()); syncUrl(); return; }
  if (rowsVersion !== dataVersion) buildRows();
  if (compact.matches) updateKeyCells();
  const data = sorted(filtered());
  // Only rows near the screen are on the page: a batch now, more as you scroll down.
  // That keeps every sort/search/filter cheap instead of re-laying-out all 900+ rows.
  currentRows = data; // creators; their rows are made/fetched in fillRows
  shownCount = 0;
  $('#tbody').replaceChildren();
  fillRows();
  $('#empty').classList.toggle('show', !data.length && !!state.source);
  const total = state.creators.length;
  $('#count').innerHTML = data.length === total ? `<b>${total}</b> creators` : `<b>${data.length}</b> of ${total}`;
  $('#clear-btn').classList.toggle('show', filtersActive());
  syncUrl();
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
