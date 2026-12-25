// The daily game (higher-or-lower/): two creators, tap the one with more subscribers. scripts/game.mjs makes the page and
// data/game.json, where the ten pairs of the day and the channels for the endless round are. The visitor's results stay in
// this browser: { day, got: [1, 0, …] for the pairs answered so far, best: the longest endless run }. No numbers of YouTube's.
'use strict';
(() => {
  const box = document.getElementById('game'), KEY = 'gd-game', LINK = 'https://channelranks.com/geometry-dash/higher-or-lower/';
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  // the same three digits as everywhere on the site (fmtSubs in js/core.js)
  const subs = (n) => (n >= 9.995e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 999.5e3 ? (n / 1e6).toFixed(2) + 'M' : n >= 99.95e3 ? Math.round(n / 1e3) + 'K' : n >= 9.995e3 ? (n / 1e3).toFixed(1) + 'K' : n >= 1e3 ? (n / 1e3).toFixed(2) + 'K' : String(n));
  let data = null, mode = 'daily', pair = null, picked = null, pickedAt = 0, endedAt = 0, waiting = null, run = 0, before = 0, recent = [], ended = false;
  let mine = { day: '', got: [], best: 0 };      // (kept here too, so the game works when the browser saves nothing)
  const load = () => { try { const x = JSON.parse(localStorage.getItem(KEY)); if (x && typeof x === 'object') mine = { day: String(x.day || ''), got: Array.isArray(x.got) ? x.got.slice(0, 10).map((g) => (g ? 1 : 0)) : [], best: Math.max(0, Math.floor(Number(x.best)) || 0) }; } catch (e) {} };
  // (a tab that was left open never writes over what was played with newer pairs in another one)
  const save = () => { try { const x = JSON.parse(localStorage.getItem(KEY)), later = x && String(x.day || '') > mine.day; localStorage.setItem(KEY, JSON.stringify(later ? { ...x, best: Math.max(mine.best, Number(x.best) || 0) } : mine)); } catch (e) { try { localStorage.setItem(KEY, JSON.stringify(mine)); } catch (e2) {} } };
  const who = (i) => { const [name, page, count, pic] = data.pool[i]; return { name, page, count, pic }; };
  const src = (c) => `https://yt3.ggpht.com/${c.pic}=s224-c-k-c0x00ffffff-no-rj`;
  const letter = (c) => `<span class="ph" aria-hidden="true">${esc([...c.name][0]?.toUpperCase() || '?')}</span>`;
  const fetchAhead = (p) => { for (const i of p || []) if (data.pool[i][3]) { const im = new Image(); im.referrerPolicy = 'no-referrer'; im.src = src(who(i)); } };

  // Endless: any two that aren't too close, and nobody who was in the last few. It gets closer with every right answer.
  function draw() {
    const most = Math.max(1.6, 6 - run * 0.35); let any = null;
    for (let t = 0; t < 300; t++) {
      const [a, b] = [0, 0].map(() => Math.floor(data.pool.length * Math.random() ** 1.4)), x = who(a).count, y = who(b).count, times = Math.max(x, y) / Math.min(x, y);
      if (a === b || times < 1.08 || subs(x) === subs(y)) continue;
      any = [a, b];
      if (times <= most && !recent.includes(a) && !recent.includes(b)) break;
    }
    recent = [...any, ...recent].slice(0, 24);
    return any;
  }

  const modes = () => `<div class="modes" role="group" aria-label="Kind of game"><button type="button" data-mode="daily"${mode === 'daily' ? ' class="on"' : ''} aria-pressed="${mode === 'daily'}">Today's 10</button><button type="button" data-mode="endless"${mode === 'endless' ? ' class="on"' : ''} aria-pressed="${mode === 'endless'}">Endless</button></div>`;
  const logo = `<a class="ytb" href="https://www.youtube.com/" target="_blank" rel="noopener"><img src="../developed-with-youtube.png" width="195" height="24" alt="Developed with YouTube"></a>`;
  const card = (i, side) => { const c = who(i); return `<button type="button" class="pick" data-side="${side}">${c.pic ? `<img src="${esc(src(c))}" alt="" width="112" height="112" referrerpolicy="no-referrer">` : letter(c)}<b dir="auto">${esc(c.name)}</b><span class="c"></span><small></small></button>`; };
  const progress = () => (mode === 'daily'
    ? `<div class="bar"><div>Pair ${mine.got.length + 1} of ${data.pairs.length}</div><span>${mine.got.filter(Boolean).length} right</span></div><div class="dots" aria-hidden="true">${data.pairs.map((_, i) => `<i class="${i < mine.got.length ? (mine.got[i] ? 'y' : 'n') : i === mine.got.length ? 'now' : ''}"></i>`).join('')}</div>`
    : `<div class="bar" style="margin-bottom:14px"><div>${run} in a row</div><span>Your best: ${mine.best}</span></div>`);

  // where the keyboard goes: the first card of a new pair, unless this is the start of the visit
  function show(focus = true) {
    ended = mode === 'daily' && mine.got.length >= data.pairs.length; picked = null;
    if (ended) return showEnd(focus);
    pair = mode === 'daily' ? data.pairs[mine.got.length] : draw();
    box.innerHTML = `${modes()}${progress()}<div class="pair" role="group" aria-label="Who has more subscribers?">${pair.map((i, side) => card(i, side)).join('')}</div>
<div class="under"><p role="status">Tap the one with more subscribers</p></div>${logo}`;
    if (focus) box.querySelector('.pick').focus({ preventScroll: true });
    if (mode === 'daily') fetchAhead(data.pairs[mine.got.length + 1]);
  }

  function pick(side) {
    if (picked != null) { if (performance.now() - pickedAt > 700) next(); return; }     // (a double tap doesn't skip the answer)
    picked = side; pickedAt = performance.now();
    const c = pair.map(who), more = c[0].count > c[1].count ? 0 : 1, right = side === more, over = mode === 'endless' && !right;
    if (mode === 'daily') mine.got.push(right ? 1 : 0); else if (right) { run++; mine.best = Math.max(mine.best, run); }
    save();
    box.querySelectorAll('.pick').forEach((b, i) => {
      b.classList.add('done', i === more ? 'more' : 'less'); if (i === side && !right) b.classList.add('wrong');
      b.setAttribute('aria-disabled', 'true');
      b.querySelector('.c').textContent = subs(c[i].count);
      b.querySelector('small').textContent = i === side ? 'Your pick' : '';
    });
    const last = mode === 'daily' && mine.got.length === data.pairs.length, top = document.createElement('div');
    top.innerHTML = progress();
    if (mode === 'endless') box.querySelector('.bar').replaceWith(top.querySelector('.bar'));
    else { box.querySelector('.bar span').textContent = `${mine.got.filter(Boolean).length} right`; box.querySelectorAll('.dots i')[mine.got.length - 1].className = right ? 'y' : 'n'; }
    box.querySelector('.under').innerHTML = `<p role="status"></p><button type="button" class="btn p" data-next>${last ? 'See how you did' : over ? 'Play again' : 'Next'}</button>`;
    // (put in a moment later, or screen readers don't notice that it's new)
    const says = `${right ? 'Right.' : 'Not this time.'} ${esc(c[more].name)} has more<span class="sr">: ${subs(c[more].count)}, and ${esc(c[1 - more].name)} has ${subs(c[1 - more].count)}</span>.${over ? ` You got ${run} in a row${run > before ? ', your best so far' : ''}.` : ''}`;
    const p = box.querySelector('.under p'); requestAnimationFrame(() => { p.innerHTML = says; });
    box.querySelector('[data-next]').focus({ preventScroll: true });
    box.querySelector('.under').scrollIntoView({ block: 'nearest' });      // (a phone on its side: the answer is below the cards)
    if (over) run = -1;                                      // (the next one starts from nothing)
  }
  function next() { if (run < 0) { run = 0; before = mine.best; } if (waiting) use(waiting); else show(); }

  function showEnd(focus) {
    endedAt = performance.now();
    const right = mine.got.filter(Boolean).length, n = data.pairs.length;
    const touch = matchMedia('(pointer: coarse)').matches && !!navigator.share;
    const line = (i, more) => { const c = who(i); return `<a href="../c/${encodeURIComponent(c.page)}">${more ? `<strong dir="auto">${esc(c.name)}</strong>` : `<b dir="auto" style="font-weight:500">${esc(c.name)}</b>`}<span>${subs(c.count)}</span></a>`; };
    box.innerHTML = `${modes()}<p class="score" tabindex="-1">${right} out of ${n}</p><p class="m">New ones come once a day.</p>
<div class="btns"><button type="button" class="btn p" data-share>${touch ? 'Share' : 'Copy result'}</button><button type="button" class="btn" data-mode="endless">Play endless</button></div><p class="m" role="status" id="said"></p>
<h2>The answers</h2><ol class="ans">${data.pairs.map(([a, b], i) => { const x = who(a).count > who(b).count; return `<li><i class="${mine.got[i] ? 'y' : 'n'}"><span aria-hidden="true">${mine.got[i] ? '✓' : '✗'}</span><span class="sr">${mine.got[i] ? 'Right' : 'Wrong'}</span></i>${line(a, x)}${line(b, !x)}</li>`; }).join('')}</ol>${logo}`;
    if (focus) box.querySelector('.score').focus({ preventScroll: true });
    const top = box.getBoundingClientRect().top; if (focus && top < 0) scrollBy({ top: top - 12 });
  }

  async function share() {
    const day = new Date(data.day + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    const text = `Who has more subscribers? Geometry Dash YouTubers, ${day}\n${mine.got.filter(Boolean).length} out of ${data.pairs.length}  ${mine.got.map((g) => (g ? '●' : '○')).join('')}\n${LINK}`, said = document.getElementById('said');
    if (matchMedia('(pointer: coarse)').matches && navigator.share) { try { await navigator.share({ text }); return; } catch (e) { if (e.name === 'AbortError') return; } }
    try { await navigator.clipboard.writeText(text); said.textContent = 'Copied. Paste it into a chat.'; } catch (e) { prompt('Copy your result:', text.replace(/\n/g, ' ')); }
  }

  box.addEventListener('click', (e) => {
    // (the second tap of a double tap doesn't open a creator, and doesn't skip the answer)
    if (e.target.closest('.ans a') && performance.now() - endedAt < 500) return e.preventDefault();
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.side) pick(Number(b.dataset.side));
    else if ('next' in b.dataset) { if (performance.now() - pickedAt > 250) next(); }
    else if ('share' in b.dataset) share();
    else if (b.dataset.mode && (b.dataset.mode !== mode || ended)) { mode = b.dataset.mode; run = 0; before = mine.best; if (waiting) use(waiting); else show(false); box.querySelector(`.modes [data-mode="${mode}"]`).focus({ preventScroll: true }); }
  });
  // left and right arrow: from one card to the other
  box.addEventListener('keydown', (e) => {
    if (e.repeat && /^(Enter| )$/.test(e.key)) return e.preventDefault();         // (a key that's held down plays one answer, not all of them)
    if (/^Arrow(Left|Right)$/.test(e.key) && e.target.closest('.pick')) { e.preventDefault(); box.querySelectorAll('.pick')[e.key === 'ArrowLeft' ? 0 : 1].focus(); }
  });
  // a picture that isn't there any more: the first letter instead
  box.addEventListener('error', (e) => { const b = e.target.tagName === 'IMG' && e.target.closest('.pick'); if (b) e.target.outerHTML = letter(who(pair[b.dataset.side])); }, true);

  const failed = () => { box.innerHTML = '<p role="alert" style="margin-top:20px">The game couldn\'t be loaded. Try again later.</p><p><a class="in" href="../">See the ranking instead</a></p>'; };
  box.innerHTML = '<p class="m" style="margin-top:20px">Loading…</p>';
  // new pairs: never in the middle of an answer. Then they wait for the next step
  const busy = () => mode === 'endless' ? run !== 0 || picked != null : !ended && picked != null;
  function use(j) {
    waiting = null; data = j; load();
    if (mine.day !== data.day) { mine.day = data.day; mine.got = []; }
    const date = document.getElementById('game-date'); if (date) date.textContent = new Date(data.updatedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/Los_Angeles' });
    show(false);
  }
  const start = () => fetch('../data/game.json').then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); }).then((j) => {
    const n = j?.pool?.length;
    if (!n || j.pairs?.length !== 10 || !j.pairs.flat().every((i) => j.pool[i]) || Date.now() - Date.parse(j.updatedAt) > 30 * 864e5) throw new Error('nothing to play with');
    if (data?.day === j.day) return;
    if (data && busy()) waiting = j; else use(j);
  }).catch((e) => { console.warn('Game:', e.message); if (!data) failed(); });
  start();
  // a tab that was left open: the new pairs, once there are some. And two tabs with the game: both know what was answered
  document.addEventListener('visibilitychange', () => { if (!document.hidden && data && Date.now() - Date.parse(data.updatedAt) > 24 * 36e5) start(); });
  addEventListener('storage', (e) => { if (e.key !== KEY || !data) return; const had = mine.got.length, day = mine.day, got = mine.got; load(); if (mine.day !== data.day) { if (mine.day > data.day) start(); mine.day = day; mine.got = got; } if (mode === 'daily' && picked == null && mine.got.length !== had) show(false); });
})();
