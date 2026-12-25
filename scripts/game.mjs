// The daily game: "Who has more subscribers?" (higher-or-lower/). Ten pairs a day, the same for everybody, from easy to
// close, and an endless round after that. js/game.js plays it, from the small file this makes every night:
//
//   data/game.json   { day, updatedAt, pairs: [[left, right], …], pool: [[name, page, subscribers, picture], …] }
//                    left and right are places in the pool. Only tonight's numbers are in it, never older ones.
//
// scripts/update-stats.mjs calls writeGame every night. By hand:  node scripts/creator-page.mjs

import fs from 'node:fs';
import path from 'node:path';
import { SITE_URL, WEBSITE, fmtSubs, rankCreators, pageNames, isGone, breadcrumbs, top } from './creator-page.mjs';
import { TOP_LIST, SOURCE, NOT_LISTED } from './lists.mjs';

// Not in the game either, but still on the lists until the owner decides: big channels whose stored videos are all about something else
const NOT_PLAYED = new Set([
  'UCrcfRtdHb11YJEloTSaOYvw',     // Dark Monkey Music: techno mixes
  'UCJrMVqLPFxvAcHWNtFd8zzQ',     // The Gorilla Pack: food
]);

export const GAME = 'higher-or-lower/';
const POOL = 300, ROUNDS = 10;
const CLOSEST = 1.08;       // YouTube rounds its counts: two channels closer than this may be the other way round
const PICTURES = 'https://yt3.ggpht.com/';
const pacificDay = (t) => new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });

// Always the same numbers for the same text: the day decides which pairs there are
function dice(text) {
  let a = 2166136261;
  for (const ch of text) a = Math.imul(a ^ ch.codePointAt(0), 16777619);
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
}

// Ten pairs: the first is about five to one, the last about 1.15 to one. Nobody is in two of them, and most are channels
// people know: the bigger ones are picked more often.
export function drawPairs(pool, day) {
  const roll = dice(`${SITE_URL} ${day}`), used = new Set(), pairs = [];
  const someone = () => Math.floor(pool.length * roll() ** 2.2);
  for (let round = 0; round < ROUNDS; round++) {
    const want = 5 * (1.15 / 5) ** (round / (ROUNDS - 1)); let best = null;
    for (let tries = 0; tries < 400; tries++) {
      const a = someone(), b = someone(), [big, small] = [Math.min(a, b), Math.max(a, b)];
      if (big === small || used.has(big) || used.has(small)) continue;
      const times = pool[big].subscribers / pool[small].subscribers;
      if (times < CLOSEST || fmtSubs(pool[big].subscribers) === fmtSubs(pool[small].subscribers)) continue;
      const off = Math.abs(Math.log(times / want));
      if (!best || off < best.off) best = { off, big, small };
      if (off < 0.06) break;
    }
    if (!best) return null;
    used.add(best.big).add(best.small);
    pairs.push(roll() < 0.5 ? [best.big, best.small] : [best.small, best.big]);
  }
  return pairs;
}

// The ten pairs a second run on the same day keeps: whoever has played already would find other answers otherwise. Only a
// pair with somebody who is gone, or with the same number twice by now, gets another one in its place.
function samePairs(old, day, pool) {
  if (old?.day !== day || old.pairs?.length !== ROUNDS) return null;
  const place = new Map(pool.map((c, i) => [c.page, i]));
  const pairs = old.pairs.map((p) => p.map((i) => place.get(old.pool?.[i]?.[1])));
  const fine = ([a, b]) => a != null && b != null && fmtSubs(pool[a].subscribers) !== fmtSubs(pool[b].subscribers);
  if (pairs.every(fine)) return pairs;
  const used = new Set(pairs.filter(fine).flat()), spare = [0, 1, 2, 3, 4, 5].flatMap((n) => { const p = drawPairs(pool, `${day} ${n}`); return p ? p.map((x, i) => [i, x]) : []; });
  for (const [i, p] of pairs.entries()) if (!fine(p)) {
    // (as hard as the one it replaces: from the same place in another draw)
    const other = spare.filter(([, x]) => !x.some((k) => used.has(k))).sort((x, y) => Math.abs(x[0] - i) - Math.abs(y[0] - i))[0];
    if (!other) return null;
    pairs[i] = other[1]; used.add(other[1][0]).add(other[1][1]);
  }
  return pairs;
}

const GAME_CSS = `
main{max-width:860px}h1{margin-bottom:6px}.modes{display:inline-flex;gap:4px;margin:16px 0 14px;padding:4px;background:var(--s);border:1px solid var(--l);border-radius:13px}
button{font:inherit;color:inherit;cursor:pointer}button:focus-visible{outline:2px solid var(--a);outline-offset:3px}.modes button{min-height:44px;padding:0 18px;background:none;border:1px solid transparent;border-radius:9px;color:var(--m);font-weight:700}.modes .on{background:var(--s2);border-color:var(--l);color:var(--t)}
.bar{display:flex;justify-content:space-between;gap:12px;min-height:24px;font-weight:700}.bar span{color:var(--m)}.dots{display:flex;gap:5px;margin:8px 0 14px}.dots i{flex:1;height:5px;border-radius:3px;background:var(--l)}.dots .y{background:var(--g)}.dots .n{background:var(--r)}.dots .now{background:var(--m)}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:14px}.pick{display:flex;flex-direction:column;align-items:center;gap:8px;min-width:0;padding:24px 14px 18px;background:var(--s);border:2px solid var(--l);border-radius:18px;text-align:center;-webkit-tap-highlight-color:transparent}
.pick img,.pick .ph{width:112px;height:112px;border-radius:50%;background:var(--s2)}.pick .ph{display:grid;place-items:center;font-size:44px;font-weight:800;color:var(--m)}
.pick b{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;min-height:2.5em;max-width:100%;font-size:19px;line-height:1.25;overflow-wrap:anywhere}
.pick .c{min-height:1.4em;font-size:22px;font-weight:800;line-height:1.4;font-variant-numeric:tabular-nums}.pick small{min-height:1.5em;font-size:13px;color:var(--m)}.more{border-color:var(--g)}.wrong{border-color:var(--r)}.less .c{color:var(--m)}
@media(hover:hover){.pick:not(.done):hover{border-color:var(--a)}}.pick.done{cursor:default}
.under{display:flex;align-items:center;justify-content:space-between;gap:14px;min-height:62px;margin-top:14px}.under p{font-size:17px;font-weight:700}.under .btn{flex:none;min-width:130px;min-height:48px}
.score{margin:20px 0 4px;font-size:40px;font-weight:800;line-height:1.15}.btns{display:flex;flex-wrap:wrap;gap:10px;margin:16px 0}.btns .btn{min-height:48px}
.ans{list-style:none;padding:0 14px;background:var(--s);border:1px solid var(--l);border-radius:12px}.ans li{display:grid;grid-template-columns:22px 1fr 1fr;gap:4px 12px;align-items:center;padding:4px 0}.ans li+li{border-top:1px solid var(--l)}.ans i{font-style:normal;font-weight:800}.ans .y{color:var(--g)}.ans .n{color:var(--r)}
.ans a{display:flex;flex-direction:column;justify-content:center;min-width:0;min-height:48px;overflow-wrap:anywhere;line-height:1.3}.ans a:hover{color:var(--a)}.ans a span{font-size:13.5px;color:var(--m);font-variant-numeric:tabular-nums}.ans strong+span{color:var(--t);font-weight:700}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}.in{color:var(--a);text-decoration:underline}p+p{margin-top:10px}#game .ytb{margin:6px 0 0}.ytb img{display:block}
#game{min-height:500px}@media(max-width:620px){h1{font-size:23px}#game{min-height:440px}.pair{gap:10px}.pick{padding:18px 8px 12px;border-radius:15px}.pick img,.pick .ph{width:84px;height:84px}.pick b{font-size:16px}.pick .c{font-size:19px}.under{flex-direction:column;align-items:stretch;gap:10px;min-height:84px;margin-top:12px}.under p{min-height:26px;font-size:16px}.modes{display:flex}.modes button{flex:1;padding:0 8px}.btns .btn{flex:1 1 40%}}
@media(max-height:520px) and (min-width:560px){.pick{padding:10px 8px 8px;gap:4px}.pick img,.pick .ph{width:64px;height:64px}.pick b{min-height:0}.under{margin-top:8px}}@media(max-width:340px){.pick b{font-size:14.5px}.ans li{gap:4px 8px}}@media(forced-colors:active){.more{border-style:double;border-width:5px}.modes .on{border-color:Highlight}.dots .y{background:Highlight}.dots .n{background:GrayText}}`;

// (YouTube's logo is in the game itself, right under the numbers: js/game.js)
function gamePage(total, at) {
  const url = SITE_URL + GAME, up = '../', title = 'Who has more subscribers? Geometry Dash YouTubers game', name = 'Who has more subscribers?';
  const desc = 'Two Geometry Dash YouTubers, one question: who has more subscribers? Ten new pairs every day, the same for everybody, and an endless round after that. Free, no account.';
  const ld = [{ '@type': 'WebPage', '@id': url, url, name: title, description: desc, isPartOf: WEBSITE, inLanguage: 'en' }, breadcrumbs([name, url])];
  return `${top({ title, short: `${name} Geometry Dash YouTubers`, desc, url, type: 'website', ld, css: GAME_CSS, total, page: 'game', up })}<h1>${name}</h1>
<p class="m">Geometry Dash YouTubers, ten new pairs every day. Subscriber counts from <span id="game-date">${new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/Los_Angeles' })}</span>.</p>
<div id="game"><noscript><p>The game needs JavaScript, and it's turned off in this browser. <a class="in" href="${up}">See the ranking instead</a>.</p></noscript></div>
<script defer src="${up}js/game.js"></script>
<h2>How it works</h2>
<p>Everybody gets the same ten pairs today. They start easy and end close. The pairs are drawn from the ${POOL} biggest channels in <a class="in" href="${up}">the tracker</a>. YouTube rounds subscriber counts, so channels that are nearly level are never put against each other.</p>
<p>Your result stays in this browser. Nobody else sees it unless you share it. Want to practise? Look at the <a class="in" href="${up}${TOP_LIST}">top 100</a> or <a class="in" href="${up}c/">all creators</a>.</p>
<footer>${SOURCE.en} Visits are counted without personal data: <a href="${up}#what-we-count">what we count</a>. Another game: <a href="/gorilla-tag/${GAME}">Gorilla Tag YouTubers</a>.</footer>
</main></body></html>
`;
}

// Writes the page and data/game.json. Returns { path, changed } for the sitemap. With too few creators it stops with an error.
export function writeGame(site, { updatedAt, creators }) {
  const ranked = rankCreators(creators), names = pageNames(ranked), called = new Set(), file = path.join(site, 'data/game.json'), page = path.join(site, GAME, 'index.html');
  const pool = [];
  for (const c of ranked) {
    const name = String(c.name || '').trim(), key = name.toLowerCase();
    if (pool.length === POOL || !c.subscribers || !name || isGone(c) || NOT_LISTED.has(c.channelId) || NOT_PLAYED.has(c.channelId) || !names.has(c.channelId) || called.has(key)) continue;       // (two with the same name can't be told apart)
    called.add(key); pool.push({ name, page: names.get(c.channelId), subscribers: c.subscribers, avatar: c.avatar || '' });
  }
  const day = pacificDay(updatedAt); let old = null;
  try { old = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* the first time */ }
  const pairs = pool.length < 60 ? null : samePairs(old, day, pool) || drawPairs(pool, day);
  if (!pairs) throw new Error(`not enough creators for a game (${pool.length})`);
  const picture = (a) => (a.startsWith(PICTURES) ? a.slice(PICTURES.length).replace(/=s\d+-.*$/, '') : '');
  const json = JSON.stringify({ day, updatedAt, pairs, pool: pool.map((c) => [c.name, c.page, c.subscribers, picture(c.avatar)]) });
  const html = gamePage(ranked.length, Date.parse(updatedAt)), was = fs.existsSync(page) ? fs.readFileSync(page, 'utf8') : null;
  fs.mkdirSync(path.dirname(page), { recursive: true }); fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, json);
  if (html !== was) fs.writeFileSync(page, html);
  console.log(`Game: ${pairs.length} pairs for ${day}, ${Math.round(json.length / 1024)} KB`);
  return { path: GAME, changed: html !== was };
}
