// Pictures to post: a creator, two creators side by side, or your favourites. Drawn in the browser, and only downloaded
// when somebody presses Share (sharePicture in js/app.js).
// Plain scripts that share one global scope.
'use strict';

/* ═══════════════ DRAWING ═══════════════ */
// Always dark, whatever theme the page has: YouTube's logo is the light one, which is made for a dark background.
const CARD_W = 1200, CARD_H = 630, CARD_X = 60;
const CARD = { bg: '#060a10', box: '#111926', line: '#223044', text: '#e8eef7', soft: '#a9b5c7', accent: '#29c2ee', other: '#b38cff', best: '#30d99b', gold: '#f6b524' };
const CARD_FONT = '"Plus Jakarta Sans", system-ui, "Segoe UI", Roboto, sans-serif';
const cardFont = (g, size, weight = 800) => { g.font = `${weight} ${size}px ${CARD_FONT}`; };
// A picture, or null when it can't be had. crossOrigin: without the other server's permission it isn't loaded at all,
// because one picture like that would make the whole drawing impossible to save.
const cardImage = (src, far = true, limit = 8000) => new Promise((done) => {
  if (!src) { done(null); return; }
  const img = new Image(), end = (x) => { clearTimeout(late); done(x); }, late = setTimeout(() => end(null), limit);
  if (far) { img.crossOrigin = 'anonymous'; img.referrerPolicy = 'no-referrer'; }
  img.onload = () => end(img.naturalWidth ? img : null); img.onerror = () => end(null); img.src = src;
});
// What every picture needs. Without YouTube's logo there is no picture: it has to be next to the numbers.
async function cardParts(names) {
  const text = names.join('') + 'Geometry Dash 0123456789', font = Promise.all([500, 700, 800].map((w) => document.fonts.load(`${w} 40px "Plus Jakarta Sans"`, text))).catch(() => {});
  const [yt, logo] = await Promise.all([cardImage('developed-with-youtube.png', false), cardImage('logo-192.png?v=3', false), Promise.race([font, sleep(3000)])]);
  if (!yt) throw new Error("YouTube's logo didn't load");
  return { yt, logo };
}
// Text on one line of at most `max` px: first smaller, then cut off with an ellipsis (between whole characters, so no emoji is cut in two)
function cardText(g, text, x, y, { max, size, min = Math.round(size * .6), weight = 800, color = CARD.text, align = 'left' }) {
  text = String(text).replace(/[\s\u0000-\u001f\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]+/g, ' ').trim();
  cardFont(g, size, weight);
  while (size > min && g.measureText(text).width > max) cardFont(g, --size, weight);
  if (g.measureText(text).width > max) {
    const parts = window.Intl?.Segmenter ? [...new Intl.Segmenter().segment(text)].map((s) => s.segment) : [...text];
    while (parts.length && g.measureText(parts.join('').trimEnd() + '…').width > max) parts.pop();
    text = parts.join('').trimEnd() + '…';
  }
  g.fillStyle = color; g.textAlign = align; g.fillText(text, x, y); g.textAlign = 'left';
  return { size, w: g.measureText(text).width };
}
function cardBox(g, x, y, w, h, r = 18) {
  g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}
// The profile picture in a circle around (x, y), or the first letter of the name
function cardFace(g, img, c, x, y, r, ring = null) {
  if (ring) { g.beginPath(); g.arc(x, y, r + 7, 0, 7); g.fillStyle = ring; g.fill(); }
  g.save(); g.beginPath(); g.arc(x, y, r, 0, 7); g.fillStyle = '#223044'; g.fill(); g.clip();
  if (img) { const s = Math.max(2 * r / img.naturalWidth, 2 * r / img.naturalHeight), w = img.naturalWidth * s, h = img.naturalHeight * s; g.drawImage(img, x - w / 2, y - h / 2, w, h); }
  else { g.textBaseline = 'middle'; cardText(g, initial(c.name.trim()), x, y + r * .06, { max: 2 * r, size: Math.round(r), color: CARD.soft, align: 'center' }); }
  g.restore();
}
const cardBg = (g) => {
  g.fillStyle = CARD.bg; g.fillRect(0, 0, CARD_W, CARD_H);
  const glow = g.createRadialGradient(180, -80, 0, 180, -80, 760); glow.addColorStop(0, 'rgba(41, 194, 238, .20)'); glow.addColorStop(1, 'rgba(41, 194, 238, 0)');
  g.fillStyle = glow; g.fillRect(0, 0, CARD_W, CARD_H);
};
// The day the numbers are from. Creators who are read once a week can have older ones: then the first and the last day
function cardDate(list) {
  const ts = list.map((c) => c.fetchedAt || favNight()).filter(Boolean), a = Math.min(...ts), b = Math.max(...ts);
  const day = (t, o) => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...o }), year = { year: 'numeric' };
  return day(a, year) === day(b, year) ? day(b, year) : `${day(a, new Date(a).getFullYear() === new Date(b).getFullYear() ? {} : year)} to ${day(b, year)}`;
}
// Along the bottom: this site's address, then the date and YouTube's logo. Its word is 28px high here (at least 20 is
// their rule) with 30px or more of nothing around it.
function cardFoot(g, { yt, logo }, list) {
  const y = 578;
  g.fillStyle = CARD.line; g.fillRect(CARD_X, 520, CARD_W - 2 * CARD_X, 1);
  if (logo) g.drawImage(logo, CARD_X, y - 27, 54, 54);
  g.textBaseline = 'middle';
  cardText(g, new URL(CONFIG.siteUrl).host + new URL(CONFIG.siteUrl).pathname.replace(/\/$/, ''), CARD_X + (logo ? 68 : 0), y + 2, { max: 400, size: 23, weight: 700 });
  const w = 273, h = w * yt.naturalHeight / yt.naturalWidth, x = CARD_W - CARD_X - w;
  g.drawImage(yt, x, y - h / 2, w, h);
  cardText(g, `Numbers from ${cardDate(list)}`, x - 36, y - 13, { max: 285, size: 21, weight: 500, color: CARD.soft, align: 'right' });
  cardText(g, 'Ranks by ChannelRanks', x - 36, y + 15, { max: 285, size: 21, weight: 500, color: CARD.soft, align: 'right' });
}
const rankedCount = () => state.creators.filter((c) => c._rank).length;
const cardRank = (c) => `#${c._rank.toLocaleString('en-US')} of ${rankedCount().toLocaleString('en-US')}`;
const cardStats = (c) => [['subscribers', fmtSubs(c.subscribers), c.subscribers], ['total views', fmtN(c.totalViews), c.totalViews], [c.videoCount === 1 ? 'video' : 'videos', c.videoCount == null ? '—' : c.videoCount.toLocaleString('en-US'), c.videoCount]];

// One creator: banner, picture, name, place and three numbers
async function creatorCard(g, [c]) {
  // (a banner that doesn't come soon is left out: the picture is fine without)
  const banner = async () => { const prof = await Promise.race([loadProfile(c), sleep(3000)]); return cardImage(prof?.banner ? `${prof.banner}=w1060-fcrop64=1,00005a57ffffa5a8-k-c0xffffffff-no-nd-rj` : '', true, 3000); };
  const [parts, top, face] = await Promise.all([cardParts([c.name]), banner(), cardImage(avatarUrl(c.avatar))]);
  cardBg(g);
  const h = 178;
  if (top) { const s = Math.max(CARD_W / top.naturalWidth, h / top.naturalHeight), w = top.naturalWidth * s, t = top.naturalHeight * s; g.save(); g.beginPath(); g.rect(0, 0, CARD_W, h); g.clip(); g.drawImage(top, (CARD_W - w) / 2, (h - t) / 2, w, t); g.restore(); }
  else {     // no banner: a quiet pattern in the site's colour
    const f = g.createLinearGradient(0, 0, CARD_W, h); f.addColorStop(0, 'rgba(41, 194, 238, .42)'); f.addColorStop(1, 'rgba(41, 194, 238, .10)'); g.fillStyle = f; g.fillRect(0, 0, CARD_W, h);
    g.save(); g.beginPath(); g.rect(0, 0, CARD_W, h); g.clip(); g.strokeStyle = 'rgba(255, 255, 255, .07)'; g.lineWidth = 5;
    for (const [x, y, s] of [[430, -40, 120], [600, 70, 150], [800, -60, 170], [1010, 40, 110], [1120, 110, 130]]) { cardBox(g, x, y, s, s, 12); g.stroke(); }
    g.restore();
  }
  cardFace(g, face, c, CARD_X + 92, 214, 92, CARD.bg);
  g.textBaseline = 'alphabetic';
  cardText(g, c.name, 274, 256, { max: CARD_W - CARD_X - 274, size: 56, min: 34 });
  const n = cardText(g, `#${c._rank.toLocaleString('en-US')}`, 274, 304, { max: 300, size: 32, color: c._rank <= 3 ? CARD.gold : CARD.accent });
  cardText(g, `of ${rankedCount().toLocaleString('en-US')} Geometry Dash YouTubers`, 274 + n.w + 10, 304, { max: 640, size: 29, weight: 500, color: CARD.soft });
  const w = (CARD_W - 2 * CARD_X - 40) / 3;
  cardStats(c).forEach(([label, value], i) => {
    const x = CARD_X + i * (w + 20);
    cardBox(g, x, 344, w, 146); g.fillStyle = CARD.box; g.fill(); g.strokeStyle = CARD.line; g.lineWidth = 1; g.stroke();
    cardText(g, value, x + 28, 418, { max: w - 56, size: 60 });
    cardText(g, label, x + 28, 462, { max: w - 56, size: 27, weight: 500, color: CARD.soft });
  });
  cardFoot(g, parts, [c]);
}
// Two creators. As on the Compare tab, the better number of the two is green
async function versusCard(g, two) {
  const [parts, ...faces] = await Promise.all([cardParts(two.map((c) => c.name)), ...two.map((c) => cardImage(avatarUrl(c.avatar)))]);
  cardBg(g);
  const at = [318, CARD_W - 318], rows = two.map((c) => [['rank', '#' + c._rank.toLocaleString('en-US'), -c._rank], ...cardStats(c)]);
  two.forEach((c, i) => {
    cardFace(g, faces[i], c, at[i], 122, 78, i ? CARD.other : CARD.accent);
    g.textBaseline = 'alphabetic';
    cardText(g, c.name, at[i], 256, { max: 490, size: 44, min: 28, align: 'center' });
  });
  g.textBaseline = 'middle'; cardText(g, 'vs', CARD_W / 2, 124, { max: 100, size: 46, color: CARD.soft, align: 'center' });
  rows[0].forEach(([label], r) => {
    const y = 284 + r * 57;
    cardBox(g, CARD_X, y, CARD_W - 2 * CARD_X, 50, 12); g.fillStyle = CARD.box; g.fill();
    cardText(g, label === 'video' ? 'videos' : label, CARD_W / 2, y + 26, { max: 200, size: 28, weight: 500, color: CARD.soft, align: 'center' });
    two.forEach((c, i) => { const v = rows[i][r][2], o = rows[1 - i][r][2]; cardText(g, rows[i][r][1], at[i], y + 27, { max: 300, size: 35, color: v != null && o != null && v > o ? CARD.best : CARD.text, align: 'center' }); });
  });
  cardFoot(g, parts, two);
}
// Up to 12 favourites, the biggest first
async function favCard(g, list) {
  const some = list.slice(0, 12), n = some.length;
  const [parts, ...faces] = await Promise.all([cardParts(some.map((c) => c.name)), ...some.map((c) => cardImage(avatarUrl(c.avatar)))]);
  cardBg(g);
  g.textBaseline = 'alphabetic';
  cardText(g, `My favourite Geometry Dash YouTuber${list.length === 1 ? '' : 's'}`, CARD_X, 84, { max: 860, size: 42 });
  if (list.length > n) cardText(g, `${n} of my ${list.length.toLocaleString('en-US')}`, CARD_W - CARD_X, 82, { max: 200, size: 25, weight: 500, color: CARD.soft, align: 'right' });
  // few of them: big pictures with the name below. More: smaller ones in rows of three with the name next to them
  const up = n <= 4 || n === 7 || n === 8, cols = n <= 4 ? n : up ? 4 : 3, rows = Math.ceil(n / cols), w = (CARD_W - 2 * CARD_X) / cols, h = 390 / rows;
  some.forEach((c, i) => {
    const row = Math.floor(i / cols), left = row === rows - 1 && up ? (cols * rows - n) * w / 2 : 0, x = CARD_X + left + (i % cols) * w, y = 118 + row * h, subs = `${fmtSubs(c.subscribers)}`;
    if (up) {
      const big = rows === 1, r = big ? 118 : 56, size = big ? 36 : 25;
      cardFace(g, faces[i], c, x + w / 2, y + r + (big ? 18 : 4), r);
      g.textBaseline = 'alphabetic';
      cardText(g, c.name, x + w / 2, y + 2 * r + (big ? 72 : 38), { max: Math.min(w - 22, 700), size, min: big ? 24 : 21, align: 'center' });
      cardText(g, big ? subs + ' subscribers' : subs + ' subs', x + w / 2, y + 2 * r + (big ? 110 : 68), { max: w - 20, size: big ? 27 : 23, weight: 500, color: CARD.soft, align: 'center' });
    } else {
      const r = rows === 2 ? 66 : rows === 3 ? 48 : 40, tx = x + 2 * r + 18, max = w - 2 * r - 34, mid = y + h / 2;
      cardFace(g, faces[i], c, x + r, mid, r);
      g.textBaseline = 'alphabetic';
      cardText(g, c.name, tx, mid - 3, { max, size: rows === 2 ? 30 : 28, min: 22 });
      cardText(g, subs + ' subs', tx, mid + 30, { max, size: 24, weight: 500, color: CARD.soft });
    }
  });
  cardFoot(g, parts, some);
}

/* ═══════════════ THE WINDOW ═══════════════ */
// kind → who's in the picture, and the words around it
const CARDS = {
  creator: { draw: creatorCard, name: ([c]) => c.name, file: ([c]) => pageSlug(c) || 'creator', link: ([c]) => creatorLink(c),
    alt: ([c]) => `${c.name}: ${cardStats(c).map(([l, v]) => `${v} ${l}`).join(', ')}. ${cardRank(c)} Geometry Dash YouTubers.` },
  versus: { draw: versusCard, name: (l) => l.map((c) => c.name).join(' vs '), file: (l) => l.map((c) => pageSlug(c) || 'creator').join('-vs-'), link: compareLink,
    alt: (l) => l.map((c) => `${c.name}: #${c._rank}, ${cardStats(c).map(([k, v]) => `${v} ${k}`).join(', ')}.`).join(' ') },
  favs: { draw: favCard, name: () => 'your favourites', file: () => 'favourites', link: favsLink,
    alt: (l) => `My favourite Geometry Dash YouTubers: ${l.slice(0, 12).map((c) => `${c.name} (${fmtSubs(c.subscribers)})`).join(', ')}.` },
};
const toFile = (canvas, type, quality) => new Promise((yes, no) => canvas.toBlob((b) => (b ? yes(b) : no(new Error('no picture'))), type, quality));
let shareNo = 0, shareUrl = null, shareNow = null;       // shareNo: which opening of the window this is. Closing it stops the one that's being drawn
const dropShareUrl = () => { if (shareUrl) URL.revokeObjectURL(shareUrl); shareUrl = null; };
async function openShare(kind, list) {
  const d = $('#dlg-share'), k = CARDS[kind]; if (d.open) return;
  const no = ++shareNo, pic = $('#share-pic'), name = k.name(list), link = k.link(list);
  dropShareUrl();
  shareNow = { link, name, file: null, png: null };
  $('#share-title').textContent = `Share ${name}`;
  pic.innerHTML = '<span role="status">Drawing the picture…</span>';
  const buttons = (ready) => {
    const phone = ready && matchMedia('(hover: none)').matches && navigator.canShare?.({ files: [shareNow.file] }), copy = window.ClipboardItem && navigator.clipboard?.write;
    $('#share-btns').innerHTML = (phone ? '<button class="btn primary" type="button" data-sh="share">Share</button>' : '')
      + (copy ? `<button class="btn${phone ? '' : ' primary'}" type="button" data-sh="copy"${ready ? '' : ' disabled'}>Copy picture</button>` : '')
      + `<button class="btn${phone || copy ? '' : ' primary'}" type="button" data-sh="save"${ready ? '' : ' disabled'}>Save picture</button><button class="btn" type="button" data-sh="link">Copy link</button>`;
  };
  buttons(false);
  d.showModal();
  try {
    const canvas = Object.assign(document.createElement('canvas'), { width: CARD_W, height: CARD_H }), g = canvas.getContext('2d');
    await k.draw(g, list); if (no !== shareNo) return;
    const [jpg, png] = await Promise.all([toFile(canvas, 'image/jpeg', .92), window.ClipboardItem ? toFile(canvas, 'image/png') : null]);
    if (no !== shareNo) return;
    shareNow.file = new File([jpg], `${k.file(list).slice(0, 80)}-channelranks.jpg`, { type: 'image/jpeg' }); shareNow.png = png;
    shareUrl = URL.createObjectURL(jpg);
    const img = Object.assign(new Image(CARD_W, CARD_H), { alt: k.alt(list), src: shareUrl }); await img.decode?.().catch(() => {}); if (no !== shareNo) return;
    pic.replaceChildren(img);
    const had = document.activeElement?.dataset?.sh;
    buttons(true); if (had) $(`#share-btns [data-sh="${had}"]`)?.focus();
  } catch (e) {
    console.warn('No picture:', e); if (no !== shareNo) return;
    pic.innerHTML = '<span role="status">The picture couldn\'t be made. The link still works.</span>';
    $$('#share-btns button:not([data-sh="link"])').forEach((b) => b.remove());
    $('#share-btns button').classList.add('primary');
  }
}
$('#dlg-share').addEventListener('close', (e) => {
  if (e.currentTarget.open) return;                      // opened again before this arrived
  shareNo++; shareNow = null; $('#share-pic').textContent = '';
  dropShareUrl();
});
$('#share-btns').addEventListener('click', async (e) => {
  const what = e.target.closest('[data-sh]')?.dataset.sh, x = shareNow; if (!what || !x) return;
  if (what === 'link') { copyLink(x.link); return; }
  if (what === 'share') { try { await navigator.share({ files: [x.file], text: x.link }); } catch (err) { if (err.name !== 'AbortError') toast("That didn't work here. Use Save picture instead.", 'err'); } return; }
  if (what === 'copy') {
    try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': x.png })]); toast('Picture copied. Paste it into a chat.', 'ok'); }
    catch (err) { toast("That didn't work here. Use Save picture instead.", 'err'); }
    return;
  }
  const a = Object.assign(document.createElement('a'), { href: shareUrl, download: x.file.name });
  e.currentTarget?.append(a); a.click(); a.remove();
});
