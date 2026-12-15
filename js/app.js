// Start-up: puts the data on screen, wires every button and starts the page. Loaded last.
// Plain scripts that share one global scope, loaded in the order listed in index.html.
'use strict';

/* ═══════════════ INIT ═══════════════ */
function setData({ creators, updatedAt, updateTime }, source) {
  // Firestore has no avatars; keep the ones already on screen, or use backups/avatars.json
  const av = { ...(state.avatars || {}) };
  for (const c of state.creators || []) if (c.channelId && c.avatar && !av[c.channelId]) av[c.channelId] = c.avatar;
  state.creators = creators.filter((c) => c && c.name).map((c) => ({ ...c, id: Number.isInteger(c.id) ? c.id : null, avatar: c.avatar || av[c.channelId] || null }));
  let next = Math.max(0, ...state.creators.map((c) => c.id || 0)) + 1;
  state.creators.forEach((c) => { if (c.id == null) c.id = next++; });
  state.updatedAt = updatedAt;
  state.docUpdateTime = source === 'live' ? updateTime : null;
  state.source = source;
  afterDataChange();
  renderUpdated();
}
function showNotice(kind, text) {
  const n = $('#notice');
  n.className = `notice show ${kind}`;
  n.textContent = text;
}
async function init() {
  applyUrl();
  // 1) Repeat visit: show the copy saved in this browser right away, check it's current in the background.
  const local = loadLocal();
  if (local) { state.statsAt = local.statsAt; setData(local, 'local'); }
  // 2) Ask Firestore only for its version (tiny), and fetch the nightly file from GitHub Pages in parallel.
  const versionP = loadLiveVersion().catch((e) => { console.warn('Version check failed:', e.message); return null; });
  let backupP = local ? null : loadBackup().catch((e) => { console.warn('Backup load failed:', e.message); return null; });
  const getBackup = () => backupP || (backupP = loadBackup().catch(() => null));
  const ver = await versionP;
  if (ver && local && local.docUpdateTime === ver.updateTime && local.statsAt) {
    state.docUpdateTime = ver.updateTime; state.source = 'live';
    setSync('synced');
    // the saved copy may predate some profile pictures: fill any gaps from backups/avatars.json
    if (state.creators.some((c) => !c.avatar)) {
      const av = await loadAvatars();
      if (state.creators.some((c) => !c.avatar && av[c.channelId])) {
        state.avatars = av;
        setData({ creators: state.creators.map(clean), updatedAt: state.updatedAt, updateTime: ver.updateTime }, 'live');
        cacheLocal();
      }
    }
    return;
  }
  if (ver) {
    const b = await getBackup();
    if (b) { state.statsAt = Date.parse(b.updatedAt) || null; state.backupIds = new Set(b.creators.map((c) => c.channelId).filter(Boolean)); }
    if (b && b.docUpdateTime && b.docUpdateTime === ver.updateTime) {
      setData({ ...b, updateTime: ver.updateTime }, 'live');
      setSync('synced');
      cacheLocal();
      return;
    }
    // 3) The list was edited since the nightly update: take the live list, with stats from the nightly file.
    try {
      const [live, av] = await Promise.all([loadLive(), loadAvatars()]);
      state.avatars = av;
      setData({ ...live, creators: mergeStats(live.creators, b) }, 'live');
      setSync('synced');
      cacheLocal();
      return;
    } catch (e) { console.warn('Live load failed:', e.message); }
  }
  // Offline / Firestore unreachable: fall back to the nightly copy, then the browser copy.
  try {
    const b = (await getBackup()) || (await loadBackup());
    setData(b, 'backup');
    setSync('local');
    showNotice('warn', `Couldn't reach the live database, so this is the daily backup from ${b.updatedAt ? new Date(b.updatedAt).toLocaleDateString() : 'recently'}.`);
    return;
  } catch (e) { console.warn('Backup load failed:', e.message); state.loadError = e; }
  if (local) {
    setSync('local');
    showNotice('warn', "Couldn't reach the live database, so this is the copy saved in your browser from your last visit.");
    return;
  }
  // Nothing loaded at all: the table area says so, with a Try again button (see emptyText).
  state.source = 'none';
  setSync('error');
  renderUpdated();
  $('#tbody').innerHTML = '';
  render();
  renderMovers();
}

function wire() {
  // header
  $('#auth-btn').addEventListener('click', () => (state.isOwner ? signOut() : signIn()));
  $('#fetch-btn').addEventListener('click', fetchAll);
  $('#fetch-stop').addEventListener('click', () => { state.stopFetch = true; setFetch('Stopping…', 1); });
  $('#manage-btn').addEventListener('click', openManage);
  $('#add-btn').addEventListener('click', () => openEdit(null));
  $('#legend-btn').addEventListener('click', () => $('#dlg-legend').showModal());
  $('#foot-legend').addEventListener('click', (e) => { e.preventDefault(); $('#dlg-legend').showModal(); });
  $('#theme-btn').addEventListener('click', () => {
    const light = document.documentElement.dataset.theme !== 'light';
    if (light) document.documentElement.dataset.theme = 'light'; else delete document.documentElement.dataset.theme;
    try { localStorage.setItem(CONFIG.themeKey, light ? 'light' : 'dark'); } catch (e) {}
  });
  $('#version-txt').textContent = 'v' + UPDATES[0].version;
  const relDate = (d) => new Date(d + 'T12:00:00Z').toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  $('#changelog-list').innerHTML = UPDATES.map((u) => `<div class="log-item"><b>v${esc(u.version)}</b><span>${u.date ? `<time datetime="${esc(u.date)}">${relDate(u.date)}</time>` : ''}${esc(u.text)}</span></div>`).join('');
  $('#changelog-btn').addEventListener('click', (e) => { e.stopPropagation(); $('#changelog').classList.toggle('open'); });

  // movers tabs
  $('#movers-seg').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    state.moversKind = b.dataset.kind;
    $$('#movers-seg button').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-selected', x === b); });
    renderMovers();
  });

  // toolbar
  const onSearch = debounce(() => render(), 60);
  $('#search').addEventListener('input', (e) => { state.q = e.target.value.trim(); onSearch(); });
  $('#type-seg').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    state.type = b.dataset.type;
    $$('#type-seg button').forEach((x) => x.classList.toggle('on', x === b));
    render();
  });
  // Size & views sliders
  const onRange = debounce(() => { render(); $('.rng-count').textContent = `${currentRows.length} match`; }, 40);
  for (const el of $$('.rng')) {
    const key = el.dataset.key, max = RANGE_STOPS[key].length - 1;
    const loIn = $('.lo', el), hiIn = $('.hi', el);
    const update = (moved) => {
      let lo = Number(loIn.value), hi = Number(hiIn.value);
      if (lo > hi) { if (moved === loIn) lo = hi; else hi = lo; }   // handles can't cross
      state.range[key] = lo === 0 && hi === max ? null : [lo, hi];
      syncRangeUI();
      onRange();
    };
    loIn.addEventListener('input', () => update(loIn));
    hiIn.addEventListener('input', () => update(hiIn));
  }
  $('#rng-reset').addEventListener('click', () => { state.range.subs = null; state.range.views = null; syncRangeUI(); onRange(); });
  syncRangeUI();
  $$('.msel').forEach((m) => {
    $('.field-btn', m).addEventListener('click', (e) => {
      e.stopPropagation();
      const open = m.classList.contains('open');
      $$('.msel.open').forEach((x) => x.classList.remove('open'));
      m.classList.toggle('open', !open);
    });
    $('.msel-panel', m).addEventListener('click', (e) => {
      e.stopPropagation();
      const o = e.target.closest('.msel-opt'); if (!o) return;
      const set = state.filters[m.dataset.key];
      const v = o.dataset.value;
      set.has(v) ? set.delete(v) : set.add(v);
      o.classList.toggle('on', set.has(v));
      updateMselLabel(m.id);
      render();
    });
  });
  $('#m-sort').addEventListener('change', (e) => {
    state.sortKey = e.target.value;
    state.sortDir = state.sortKey === 'name' ? 1 : -1;
    render();
  });
  $('#m-dir').addEventListener('click', () => { state.sortDir *= -1; render(); });
  compact.addEventListener('change', () => { if (compact.matches) { updateKeyCells(); render(); } });
  // load more rows as the end of the list comes into view
  new IntersectionObserver((entries) => { if (entries[0].isIntersecting) fillRows(); }, { rootMargin: '0px 0px 1500px 0px' }).observe($('#more-rows'));
  addEventListener('scroll', () => { if (shownCount < currentRows.length) fillRows(); }, { passive: true });
  $('#period-note').addEventListener('click', (e) => {
    const b = e.target.closest('[data-win-switch]');
    if (b) $(`.period [data-win="${b.dataset.winSwitch}"]`).click();
  });
  $('#clear-btn').addEventListener('click', clearFilters);
  $('[data-clear]').addEventListener('click', clearFilters);
  document.addEventListener('click', () => {
    $$('.msel.open').forEach((x) => x.classList.remove('open'));
    $('#changelog').classList.remove('open');
  });

  // table
  $$('.win-pick').forEach((p) => p.addEventListener('click', (e) => {
    const b = e.target.closest('[data-win]'); if (!b) return;
    e.stopPropagation();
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
  }));
  $('#tbl thead').addEventListener('click', (e) => {
    const reset = e.target.closest('[data-reset]');
    if (reset) { e.stopPropagation(); nullify(reset.dataset.reset, null); return; }
    const th = e.target.closest('th[data-sort]'); if (!th) return;
    const k = th.dataset.sort;
    if (state.sortKey === k) state.sortDir *= -1;
    else { state.sortKey = k; state.sortDir = (k === 'name' || k === 'rank' || k === 'uploading') ? 1 : -1; }
    render();
  });
  $('#share-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    const pop = $('#share-pop'), open = !pop.classList.contains('open');
    if (open) { renderSharePop(); $('#cols-pop').classList.remove('open'); }
    pop.classList.toggle('open', open); $('#share-btn').setAttribute('aria-expanded', open);
  });
  $('#share-pop').addEventListener('click', async (e) => {
    e.stopPropagation();
    const b = e.target.closest('[data-share]'); if (!b) return;
    const close = () => { $('#share-pop').classList.remove('open'); $('#share-btn').setAttribute('aria-expanded', false); };
    if (b.dataset.share === 'csv') { downloadCsv(); close(); return; }
    syncUrl();
    const u = new URL(location.href); u.hash = '';
    if (await copyText(u.toString())) toast('Link copied. It opens this exact list.', 'ok'); else toast('Couldn\'t copy. Copy the address bar instead.', 'err');
    close();
  });
  document.addEventListener('click', () => { $('#share-pop').classList.remove('open'); $('#share-btn').setAttribute('aria-expanded', false); });
  $('#cols-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    const pop = $('#cols-pop'), open = !pop.classList.contains('open');
    if (open) { renderColsPop(); $('#share-pop').classList.remove('open'); }
    pop.classList.toggle('open', open); $('#cols-btn').setAttribute('aria-expanded', open);
  });
  $('#cols-pop').addEventListener('click', (e) => e.stopPropagation());
  $('#cols-pop').addEventListener('change', (e) => { const k = e.target.dataset.col; if (k) { setCol(k, e.target.checked); renderColsPop(); } });
  $('#cols-pop').addEventListener('click', (e) => {
    if (e.target.closest('[data-cols="all"]')) { hiddenCols.clear(); setCol('views', true); renderColsPop(); }
  });
  const closeCols = () => { $('#cols-pop').classList.remove('open'); $('#cols-btn').setAttribute('aria-expanded', false); };
  document.addEventListener('click', closeCols);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeCols(); });

  $('#tbody').addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    const link = e.target.closest('a.ch[data-creator]');
    if (link && !compact.matches && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.button === 0) { e.preventDefault(); openCreator(link.dataset.creator); return; }
    if (b && b.dataset.act === 'fav') e.stopPropagation();
    if (b && b.dataset.act === 'details') { e.preventDefault(); e.stopPropagation(); const tr = b.closest('tr'); const c = state.creators.find((x) => x.id === Number(tr.dataset.id)); if (c) openCreator(creatorKey(c)); return; }
    if (!b) {
      // Phones: tapping a row opens/closes its details (the "Open on YouTube" link inside still works)
      if (!compact.matches) {
        // desktop: the whole row opens the creator, unless it was a link/button or the user is selecting text
        if (e.target.closest('a, button') || String(getSelection()).trim()) return;
        const tr = e.target.closest('tr[data-id]'); const c = tr && creatorById.get(Number(tr.dataset.id));
        if (c) openCreator(creatorKey(c));
        return;
      }
      if (e.target.closest('.c-open a')) return;
      const tr = e.target.closest('tr'); if (!tr) return;
      e.preventDefault();
      tr.classList.toggle('open');
      return;
    }
    e.preventDefault();
    const id = Number(b.closest('tr').dataset.id);
    const act = b.dataset.act;
    if (act === 'fav') { const c = state.creators.find((x) => x.id === id); if (c) toggleFav(c); return; }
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

  // dialogs
  $$('dialog').forEach((d) => {
    d.addEventListener('click', (e) => { if (e.target === d || e.target.closest('[data-close]')) d.close(); });
  });
  $('#edit-form').addEventListener('submit', (e) => { e.preventDefault(); saveEdit(); });
  $('#e-delete').addEventListener('click', deleteEdit);
  $('#json-apply').addEventListener('click', applyJson);
  $('#json-download').addEventListener('click', downloadJson);
  $('#json-copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('#json').value); $('#json-msg').className = 'msg left ok'; $('#json-msg').textContent = '✓ Copied'; } catch (e) {}
  });

  // keyboard: "/" focuses search, Esc clears it
  document.addEventListener('keydown', (e) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
    if (e.key === '/' && !typing && !document.querySelector('dialog[open]')) { e.preventDefault(); $('#search').focus(); }
    if (e.key === 'Escape' && document.activeElement === $('#search') && state.q) { $('#search').value = ''; state.q = ''; render(); }
  });

  // sticky offsets follow the real header/toolbar heights
  const ro = new ResizeObserver(() => {
    document.documentElement.style.setProperty('--hdr-h', $('#hdr').offsetHeight + 'px');
    document.documentElement.style.setProperty('--tb-h', $('#toolbar').offsetHeight + 'px');
  });
  ro.observe($('#hdr')); ro.observe($('#toolbar'));


  // ── Tooltips: any element with a title gets the site's own tooltip instead of the browser's ──
  {
    const box = $('#tipbox'); let cur = null, timer = 0;
    const hide = () => { clearTimeout(timer); box.classList.remove('show'); cur = null; };
    document.addEventListener('pointerover', (e) => {
      if (e.pointerType === 'touch') return;
      const el = e.target.closest('[title], [data-tip]');
      if (el === cur) return;
      hide();
      if (!el) return;
      if (el.hasAttribute('title')) { const t = el.getAttribute('title'); el.removeAttribute('title'); if (t) el.dataset.tip = t; }
      if (!el.dataset.tip) return;
      cur = el;
      timer = setTimeout(() => {
        if (cur !== el || !el.isConnected) return;
        const host = el.closest('dialog[open]') || document.body;   // open dialogs sit above everything else
        if (box.parentNode !== host) host.appendChild(box);
        box.textContent = el.dataset.tip;
        const r = el.getBoundingClientRect(), bw = box.offsetWidth, bh = box.offsetHeight;
        let top = r.bottom + 8; if (top + bh > innerHeight - 6) top = r.top - bh - 8;
        box.style.left = Math.max(6, Math.min(innerWidth - bw - 6, r.left + r.width / 2 - bw / 2)) + 'px';
        box.style.top = top + 'px';
        box.classList.add('show');
      }, 350);
    });
    document.addEventListener('pointerout', (e) => { if (cur && !cur.contains(e.relatedTarget)) hide(); });
    addEventListener('scroll', hide, { passive: true, capture: true });
    document.addEventListener('pointerdown', hide);
  }

  // ── v1.5 ──
  // creator links outside the table (top movers, highlights)
  document.addEventListener('click', (e) => {
    const a = e.target.closest('[data-creator]');
    if (!a || a.closest('#tbody') || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    for (const d of ['#dlg-compare', '#dlg-uploads']) if ($(d).open) $(d).close();
    openCreator(a.dataset.creator);
  });
  $('#cr-actions').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-cr]'); if (!b || !cr.c) return;
    const c = cr.c;
    if (b.dataset.cr === 'fav') { toggleFav(c); return; }
    if (b.dataset.cr === 'compare') { $('#dlg-creator').close(); openCompare([creatorKey(c)]); }
    else if (b.dataset.cr === 'edit') { $('#dlg-creator').close(); openEdit(c.id); }
    else if (b.dataset.cr === 'share') {
      // the nightly job makes a page per creator (c/<handle>) — those links get a preview card on Discord / X
      const slug = pageSlug(c);
      const url = c.medianOf !== undefined && slug ? new URL('c/' + slug, location.origin + location.pathname).href : location.origin + location.pathname + '#c=' + encodeURIComponent(creatorKey(c));
      try { await navigator.clipboard.writeText(url); toast('Link copied.', 'ok'); } catch (err) { prompt('Copy this link:', url); }
    }
  });
  const segPick = (id, fn) => $(id).addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) fn(b); });
  segPick('#up-win', (b) => { ups.win = Number(b.dataset.w); renderUploads(); });
  segPick('#up-kind', (b) => { ups.kind = b.dataset.k; renderUploads(); });
  segPick('#rk-win', (b) => { rk.win = Number(b.dataset.w); renderRankings(); });
  segPick('#rk-kind', (b) => { rk.kind = b.dataset.k; renderRankings(); });
  $('#rk-tabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { rk.list = b.dataset.l; renderRankings(); } });
  $('#rk-list').addEventListener('click', (e) => {
    const a = e.target.closest('a[data-creator]'); if (!a || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault(); $('#dlg-rank').close(); openCreator(a.dataset.creator);
  });
  segPick('#cr-vtab', (b) => { cr.vtab = b.dataset.v; renderCreatorVideos(); });
  segPick('#cr-metric', (b) => { cr.metric = b.dataset.m; $$('#cr-metric button').forEach((x) => x.classList.toggle('on', x === b)); renderCreatorChart(); });
  segPick('#cr-range', (b) => { cr.range = b.dataset.r; $$('#cr-range button').forEach((x) => x.classList.toggle('on', x === b)); renderCreatorChart(); });
  segPick('#cmp-metric', (b) => { cmp.metric = b.dataset.m; $$('#cmp-metric button').forEach((x) => x.classList.toggle('on', x === b)); renderCompareChart(); });
  segPick('#cmp-range', (b) => { cmp.range = b.dataset.r; $$('#cmp-range button').forEach((x) => x.classList.toggle('on', x === b)); renderCompareChart(); });
  $('#compare-btn').addEventListener('click', () => openCompare(cmp.list.map(creatorKey)));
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
  $('#dlg-compare').addEventListener('click', (e) => { if (!e.target.closest('.cmp-search')) $('#cmp-sugg').classList.remove('open'); });
  for (const id of ['#dlg-creator', '#dlg-compare']) $(id).addEventListener('close', () => {
    // back to the title of whatever is still open underneath, or the page's own
    if ($('#dlg-creator').open && cr.c) setTitle(`${cr.c.name} – YouTube subscribers & growth`);
    else if ($('#dlg-compare').open) setTitle(cmp.list.length ? `Compare ${cmp.list.map((c) => c.name).join(' vs ')}` : 'Compare creators');
    else setTitle('');
    if (/^#(c=|compare)/.test(location.hash) && !$('#dlg-creator').open && !$('#dlg-compare').open) setHash('');
  });
  addEventListener('hashchange', routeHash);
  addEventListener('resize', debounce(() => { if ($('#dlg-creator').open) renderCreatorChart(); if ($('#dlg-compare').open) renderCompareChart(); }, 150));
  $('#spot-tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.tab === 'uploads') { openUploads(); return; }
    if (b.dataset.tab === 'rankings') { openRankings(); return; }
    state.spotTab = b.dataset.tab;
    $$('#spot-tabs button').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-selected', x === b); });
    renderMovers();
  });
  $('#fav-btn').addEventListener('click', () => { state.favOnly = !state.favOnly; updateFavBtn(); render(); });
  updateFavBtn();
  $('#visitors-btn').addEventListener('click', openVisitors);
  $('#vis-body').addEventListener('click', (e) => { const b = e.target.closest('#vis-range button'); if (!b) return; vis.range = b.dataset.r === 'all' ? 'all' : Number(b.dataset.r); renderVisitors(); });
  // suggest
  $('#suggest-btn').addEventListener('click', openSuggest);
  document.addEventListener('click', (e) => { const a = e.target.closest('[data-suggest]'); if (a) { e.preventDefault(); openSuggest(); } });
  $('#sug-form').addEventListener('submit', (e) => { e.preventDefault(); sendSuggestion(); });
  // review (owner)
  $('#review-btn').addEventListener('click', openReview);
  $('#rev-add').addEventListener('click', reviewAdd);
  $('#rev-dismiss').addEventListener('click', reviewDismiss);
  $('#rev-body').addEventListener('change', (e) => { if (e.target.matches('[data-pick]')) updateReviewButtons(); });
  $('#rev-body').addEventListener('click', (e) => {
    if (e.target.id === 'rev-all') { $$('#rev-body .rev-row').forEach((r) => { const c = rev.cands.find((x) => (x.channelId || x.key) === r.dataset.key); $('[data-pick]', r).checked = !!(c && c.channelId && c.looksGD !== false); }); updateReviewButtons(); return; }
    const u = e.target.closest('[data-undo]'); if (u) { reviewUndo(Number(u.dataset.undo)); return; }
    const d = e.target.closest('[data-del-sugg]'); if (d) { deleteSuggestion(d.dataset.delSugg); return; }
    const rm = e.target.closest('[data-remove]'); if (rm) { removeCreator(Number(rm.dataset.remove)); return; }
    const ds = e.target.closest('[data-drift-stop]'); if (ds) { driftStop(Number(ds.dataset.driftStop)); return; }
    const dk = e.target.closest('[data-drift-keep]'); if (dk) driftKeep(dk.dataset.driftKeep);
  });
  // edit: changing the name ticks "keep this name"
  $('#e-name').addEventListener('input', (e) => { if (state.editId != null && e.target.value.trim() !== e.target.dataset.orig) $('#e-lock').checked = true; });

  // load failures: the whole list (reload the page), or one download inside a window
  $('#retry-load').addEventListener('click', () => location.reload());
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-retry]'); if (!b) return;
    if (b.dataset.retry === 'history') {
      if ($('#dlg-creator').open && cr.c) { $('#cr-growth-note').textContent = ''; renderCreatorChart(); fillProfile(cr.c); }
      if ($('#dlg-compare').open) renderCompareChart();
    }
    if (b.dataset.retry === 'videos' && cr.c) { $('#cr-videos').innerHTML = '<div class="empty-note">Loading videos…</div>'; fillProfile(cr.c); }
  });

  setInterval(renderUpdated, 60000);
}

wire();
init().finally(() => {
  routeHash();
  startVisitCounting();
  loadHighlights();
  const idle = window.requestIdleCallback || ((f) => setTimeout(f, 1500));
  idle(() => loadGsi().catch(() => {}), { timeout: 4000 });
});
['pointerenter', 'focus', 'touchstart'].forEach((ev) => $('#auth-btn').addEventListener(ev, () => loadGsi().catch(() => {}), { once: true, passive: true }));
