// The creator pages (c/<handle>.html): one small page per creator, so search engines can find "<name> subscribers"
// and links shared on Discord / X get a preview card. They have no graphs: a button opens the creator on the main page
// (#c=<channel id>), which has them. Their scripts count the visit (js/visits.js) and fetch what that button needs (AHEAD).
// c/index.html ("All creators") links to every one of them. The other lists for search engines: scripts/list-pages.mjs.
//
// scripts/update-stats.mjs writes them every night (and uses the helpers here for the top 100 inside index.html).
// By hand:  node scripts/creator-page.mjs            rebuilds c/, the lists and the sitemap from the last nightly update
//                                                    (no internet needed)
//           node scripts/creator-page.mjs <folder>   the same into another folder, to look at a change first

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOP_LIST, SPANISH_LIST, WATCH_LIST, RUSSIAN_LIST, GILLA_LIST, STOPPED_LIST, SMALL_LIST, isSpanish, isRussian, available, SOURCE, ytLogo } from './lists.mjs';

export const SITE_URL = 'https://channelranks.com/geometry-dash/';
export const CHANNEL_ID = /^UC[\w-]{22}$/;
export const isGone = (c) => (c.goneChecks || 0) >= 2;

// ── Text and numbers ──────────────────────────────────────
// The same formats as the site (js/core.js), so a number looks the same everywhere. Each unit starts where the one
// below would round up to a thousand: 999,500 is "1M", never "1000K".
// (a title that was cut in the middle of an emoji: half of one can't be saved)
export const esc = (s) => String(s ?? '').replace(/\p{Cs}/gu, '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
export const full = (n) => n.toLocaleString('en-US');
export function fmtN(n) {
  if (n == null) return '—';
  const a = Math.abs(n), cut = (x, d) => x.toFixed(d).replace(/\.?0+$/, '');
  const s = a >= 999.5e6 ? cut(a / 1e9, 2) + 'B' : a >= 999.5e3 ? cut(a / 1e6, 2) + 'M' : a >= 9950 ? Math.round(a / 1e3) + 'K' : a >= 1e3 ? cut(a / 1e3, 1) + 'K' : full(a);
  return (n < 0 ? '−' : '') + s;
}
// Subscriber counts: always three digits, the way YouTube rounds them (9.99K, 10.0K, 100K, 1.00M).
export function fmtSubs(n) {
  if (n == null) return '—';
  const a = Math.abs(n); let s;
  if (a >= 9.995e6) s = (a / 1e6).toFixed(1) + 'M';
  else if (a >= 999.5e3) s = (a / 1e6).toFixed(2) + 'M';
  else if (a >= 99.95e3) s = Math.round(a / 1e3) + 'K';
  else if (a >= 9.995e3) s = (a / 1e3).toFixed(1) + 'K';
  else if (a >= 1e3) s = (a / 1e3).toFixed(2) + 'K';
  else s = full(a);
  return (n < 0 ? '−' : '') + s;
}
export const fmtG = (n) => (n == null ? '—' : n === 0 ? '0' : (n > 0 ? '+' : '−') + fmtN(Math.abs(n)));
export const dateText = (t, lang = 'en-US', month = 'short') => new Date(t).toLocaleDateString(lang, { month, day: 'numeric', year: 'numeric', timeZone: 'UTC' });
// The night the numbers are from
export const newest = (creators) => Math.max(...creators.map((c) => c.fetchedAt || 0));
const pacificDay = (t) => new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
const plural = (n, word) => `${full(n)} ${word}${n === 1 ? '' : 's'}`;
// Where "Open on YouTube" goes: the channel's id never changes, while a stored link can hold an @handle it no longer has
export const ytLink = (c) => (CHANNEL_ID.test(c.channelId || '') ? 'https://www.youtube.com/channel/' + c.channelId : /^https?:\/\//i.test(c.url || '') ? c.url : null);

// ── Ranks and page names ──────────────────────────────────
// Everyone with a subscriber count, biggest first: the same order as the ranks on the site (afterDataChange in js/data.js)
export const rankCreators = (creators) => creators.filter((c) => c.subscribers != null)
  .sort((a, b) => b.subscribers - a.subscribers || (b.totalViews || 0) - (a.totalViews || 0) || a.id - b.id);

// The page name that goes with a creator's link: its @handle, or the channel id for unusual handles.
// It becomes a file name (c/<name>.html) and goes into links and the sitemap, so only a real channel id
// (UC + 22 characters) is accepted there, never a hand-typed value that could contain "/", "..", quotes or "&".
// Dots at the end are left out: chat apps take them for the end of a sentence, and the link would lead nowhere.
export function pageSlug(c) {
  const m = /youtube\.com\/@([^/?#\s]+)/i.exec(c.url || '');
  let h = ''; try { h = m ? decodeURIComponent(m[1]).toLowerCase().replace(/\.+$/, '') : ''; } catch { h = ''; }
  return /^[a-z0-9][a-z0-9._-]{0,59}$/.test(h) ? h : CHANNEL_ID.test(c.channelId || '') ? c.channelId : null;
}
// Every page's real name: Map of channel id → name. When two creators' links have the same handle, the bigger one
// gets it and the other is named after its channel id ("index" is the list of all creators, so nobody gets that).
// Anything that links to a page has to use this map.
export function pageNames(ranked) {
  const names = new Map(), used = new Set(['index']);
  for (const c of ranked) {
    if (!CHANNEL_ID.test(c.channelId || '') || names.has(c.channelId)) continue;
    const slug = pageSlug(c), name = slug && !used.has(slug) ? slug : c.channelId;
    used.add(name); names.set(c.channelId, name);
  }
  return names;
}

// ── What every page has ───────────────────────────────────
// Light or dark like the site: dark, unless the visitor picked light there (gd-theme). The colours are the site's
// (css/site.css).
const THEME = `try{if(localStorage.getItem('gd-theme')=='light'){document.documentElement.dataset.theme='light';document.querySelector('[name=theme-color]').content='#f3f6fa'}}catch(e){}`;
const CSS = `:root{color-scheme:dark;--bg:#060a10;--s:#0c121b;--s2:#18222f;--l:#1d2938;--t:#e8eef7;--m:#a9b5c7;--a:#6ad8f7;--b:#29c2ee;--bt:#03202b;--g:#30d99b;--r:#fb7185}
:root[data-theme=light]{color-scheme:light;--bg:#f3f6fa;--s:#fff;--s2:#e6ecf3;--l:#d5dee8;--t:#0d1726;--m:#3c4b61;--a:#066c91;--b:#066c91;--bt:#fff;--g:#04704e;--r:#bd183c}
*{box-sizing:border-box;margin:0}body{background:var(--bg);color:var(--t);font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
main{max-width:760px;margin:0 auto;padding:18px 16px 36px}a{color:inherit;text-decoration:none}a:focus-visible{outline:2px solid var(--a);outline-offset:2px;border-radius:6px}
header{margin-bottom:20px}.top{display:inline-block;padding:4px 0;color:var(--a);font-weight:700;font-size:15px}.m{color:var(--m);font-size:13.5px}p{overflow-wrap:anywhere}p b{unicode-bidi:isolate}
h1{font-size:26px;line-height:1.2;overflow-wrap:anywhere}h2{font-size:16px;margin:26px 0 8px}
.btn{padding:12px 18px;border-radius:11px;background:var(--s2);border:1px solid var(--l);font-weight:700;text-align:center}.btn.p{background:var(--b);color:var(--bt);border-color:var(--b)}
footer{margin-top:26px;font-size:13px;color:var(--m)}footer a{text-decoration:underline}footer p{margin-bottom:8px}.ytb{display:table;margin-bottom:6px;padding:10px 0}footer .ytb img{display:block;width:195px;height:24px;border-radius:0;background:none}:root[data-theme=light] .ytb img{filter:invert(.843)}`;
const PAGE_CSS = `
.id{display:flex;gap:16px;align-items:center}.id img{width:84px;height:84px;border-radius:50%;background:var(--s2);flex:none}.id div{min-width:0}
.tags{display:flex;gap:6px;flex-wrap:wrap;margin-top:7px;font-size:12px;color:var(--m)}.tags span{border:1px solid var(--l);border-radius:6px;padding:1px 7px}.tags .x{color:var(--r);border-color:var(--r)}
.note{margin-top:14px;padding:10px 14px;border:1px solid var(--r);border-radius:12px;font-size:13.5px}
.cards{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:20px 0 10px}.cards div,table,.list{background:var(--s);border:1px solid var(--l);border-radius:12px}
.cards div{padding:11px 14px;min-width:0}dt{font-size:12.5px;font-weight:600;color:var(--m)}.v{font-size:22px;font-weight:800;line-height:1.3;font-variant-numeric:tabular-nums}.u{font-size:12.5px;color:var(--m)}
.up,.down{font-weight:700;color:var(--g)}.down{color:var(--r)}
.gr{display:block;padding:12px 14px 10px;background:var(--s);border:1px solid var(--l);border-radius:12px}.gr svg{display:block;width:100%;height:130px;fill:none;stroke:var(--b);stroke-width:2.5;stroke-linejoin:round}.gr path{vector-effect:non-scaling-stroke}.gr .f{fill:var(--b);stroke:none;opacity:.15}.gr i{font-style:normal}.gr span{display:flex;justify-content:space-between;gap:8px;margin-top:6px;font-size:12.5px;color:var(--m)}
.btns{display:flex;gap:10px;flex-wrap:wrap;margin-top:14px}.btns .btn{flex:1 1 auto}.btns .p{flex-grow:2}
table{width:100%;border-collapse:separate;border-spacing:0;font-variant-numeric:tabular-nums}td,th{padding:9px 14px;text-align:right;font-weight:600;color:var(--m)}thead th{font-size:12.5px}tbody>*>*{border-top:1px solid var(--l)}tbody th{text-align:left;color:var(--t)}
.say{margin-top:16px}.say+.say{margin-top:8px}
.list{list-style:none;padding:0 14px}.list a,.list div{display:flex;justify-content:space-between;align-items:baseline;gap:14px;padding:10px 0}.list li+li{border-top:1px solid var(--l)}.list b{font-weight:600;min-width:0;overflow-wrap:anywhere}.list a:hover b{color:var(--a)}.list span{color:var(--m);font-size:13.5px;white-space:nowrap}
.more{display:block;width:fit-content;padding:8px 0;color:var(--a);font-weight:700;font-size:14px}.list+.more{margin-top:6px}
@media(max-width:540px){td,th{padding:9px 8px}td:last-child,th:last-child{padding-right:14px}tbody th,td:first-child{padding-left:14px}thead th{white-space:nowrap}.vids a,.vids div{display:block}.vids b,.vids span{display:block}.cards{grid-template-columns:repeat(auto-fit,minmax(min(100%,9em),1fr))}.v{font-size:20px}h1{font-size:23px}.id img{width:72px;height:72px}}
@media(max-width:420px){td,th{padding:9px 7px;font-size:13.5px}thead th{font-size:12px}}`;

const LOCALE = { es: 'es_LA', ru: 'ru_RU' };        // (for link previews)
// Everything above the page's own content: what search engines and link previews read, the look, and what this site is.
// up: the way to the site's folder · page: what the visitor counting calls this page (at most 16 characters, see
// js/visits.js) · id: the channel it's about · robots: 'noindex' keeps a page out of search engines
export function top({ title, short, desc, url, type, image, ld, css, total, page, id = '', up = '../', lang = 'en', intro, robots = 'max-image-preview:large' }) {
  return `<!DOCTYPE html>
<html lang="${lang}"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}"><meta name="robots" content="${robots}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="${type}"><meta property="og:title" content="${esc(short)}"><meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${url}"><meta property="og:site_name" content="ChannelRanks">${LOCALE[lang] ? `<meta property="og:locale" content="${LOCALE[lang]}">` : ''}
${image || `<meta property="og:image" content="${SITE_URL}preview.png?v=3"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="Geometry Dash YouTubers, ranked by subscribers, views and uploads"><meta name="twitter:card" content="summary_large_image">`}
<meta name="theme-color" content="#060a10"><link rel="icon" href="${up}favicon.ico?v=3" sizes="48x48"><link rel="icon" type="image/png" href="${up}logo-96.png?v=3"><link rel="apple-touch-icon" href="${up}apple-touch-icon.png?v=3">
<script>${THEME}</script>
<script defer src="${up}js/visits.js" data-page="${page}"${id && ` data-id="${esc(id)}"`}></script>
<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@graph': ld }).replace(/</g, '\\u003c')}</script>
<style>
${CSS}${css}
</style></head><body><main>
<header><a class="top" href="${up}"${lang === 'en' ? '' : ' hreflang="en"'}><span aria-hidden="true">← </span>ChannelRanks: Geometry Dash</a>
<p class="m">${intro || `Subscribers, views and growth of ${full(total)} Geometry Dash YouTubers, updated every night.`}</p></header>
`;
}
// The whole of channelranks.com, which every page belongs to: the same name and @id as on the front page
export const WEBSITE = { '@type': 'WebSite', '@id': 'https://channelranks.com/#website', name: 'ChannelRanks', url: 'https://channelranks.com/' };
// Where a page is on the site, for search engines: the tracker, then All creators, then the creator
export const breadcrumbs = (...steps) => ({ '@type': 'BreadcrumbList', itemListElement: [['Geometry Dash', SITE_URL], ...steps].map(([name, item], i) => ({ '@type': 'ListItem', position: i + 1, name, item })) });

// ── One creator ───────────────────────────────────────────
const gain = (n) => (n > 0 ? `<b class="up">${fmtG(n)}</b>` : n < 0 ? `<b class="down">${fmtG(n)}</b>` : fmtG(n));
const WINDOWS = [[1, '24 hours'], [7, '7 days'], [28, '28 days']];
// Views the total lost in a window because videos were unlisted or deleted: what the gain has more than the total itself
// (the nightly job leaves such a loss out of the gain; without a gain only the loss of more than half of them counts).
// h: the creator's own history in v/<channel id>.json
function viewsLost(c, h, days) {
  const gained = c[`viewGrowth${days}d`], now = (h?.views?.length || 0) - 1;
  if (c.totalViews == null) return 0;
  const start = [0, 1, 2, 3].map((k) => h?.views?.[now - days - k]).find((x) => x != null);
  if (gained == null) return c.totalViews < start / 2 ? start - c.totalViews : 0;
  const lost = start == null ? 0 : gained - (c.totalViews - start);
  return lost > 0 && lost >= 0.05 * Math.max(Math.abs(gained), lost) ? lost : 0;     // (a small one isn't worth a line, as on the site)
}
// "+2K in 7 days". Without a full week of history: the longest period there is. A creator added tonight has none
// yet, and neither has one whose growth the owner reset.
function recentGain(c, key) {
  const w = [WINDOWS[1], WINDOWS[2], WINDOWS[0]].find(([days]) => c[`${key}${days}d`] != null);
  if (w) return `${gain(c[`${key}${w[0]}d`])} in ${w[1]}`;
  return !c.addedAt || c.addedAt >= pacificDay(c.fetchedAt || 0) ? 'just added' : 'not enough history yet';
}
// Views per day over the last 28 days, as a small picture (the graph in the creator's window has the numbers: a click
// goes there). The same counting as dailyGains in js/charts.js: the nightly corrections are in it, a missed night is
// spread over its days, and it never goes below zero. '' with fewer than three days, or when nothing was watched.
const DAY = 864e5, W = 728, H = 130;
function graph(h, link) {
  const v = h?.views || [], from = Date.parse(h?.from), pts = [], first = Math.max(0, v.length - 29);
  for (let k = first, last = null; k < v.length; k++) {
    if (v[k] == null) continue;
    if (last != null) {
      const day = (i) => new Date(from + i * DAY).toISOString().slice(0, 10), a = day(last), b = day(k);
      const fixed = Object.entries(h.fixes || {}).reduce((x, [d, [shown, raw]]) => (d > a && d <= b ? x + shown - raw : x), 0);
      pts.push([(last + k) / 2 - 1 + (k - last === 1 ? .5 : 0), Math.max(0, Math.round((v[k] - v[last] + fixed) / (k - last)))]);
    }
    last = k;
  }
  const max = Math.max(...pts.map((p) => p[1]));
  if (pts.length < 3 || !(max > 0)) return '';
  const t0 = pts[0][0], t1 = pts[pts.length - 1][0], day = (t) => new Date(from + Math.round(t) * DAY).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const line = pts.map(([t, n], i) => `${i ? 'L' : 'M'}${Math.round((t - t0) / (t1 - t0) * W)} ${Math.round(H - 2 - (H - 6) * n / max)}`).join('');
  return `<h2>Views per day</h2>
<a class="gr" href="${link}" aria-label="Views per day from ${day(t0)} to ${day(t1)}, at most ${fmtN(max)}. Open the full graph"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><path class="f" d="${line}V${H}H0Z"/><path d="${line}"/></svg><span><i>${day(t0)}</i><i>up to ${fmtN(max)} a day</i><i>${day(t1)}</i></span></a>
`;
}
export const TYPE = { shorts: 'Shorts', regular: 'Longform' };
// (that address opens the explanation on the site, see init in js/app.js)
const COUNTED = 'Visits are counted without personal data: <a href="../#what-we-count">what we count</a>.';
const UPLOADS = { yes: 'Active', rare: 'Uploads rarely', no: 'Inactive' };
// The games' own channels (one on each tracker) aren't YouTubers like the others
export const OWN = { UCz_yk8mDSAnxJq0ar66L4sw: "the channel of Geometry Dash's developer", UCyOG9f8likyOBaPg7RmeUIw: 'the official Geometry Dash channel' };
// Other names a creator's channel is or was known by, for whoever searches the old one. By hand: only channel names that
// two sources (or the channel itself) confirm, never what somebody is really called.
const KNOWN_AS = {
  UCn_9mH91rLWez9SZ6AdjfYg: ['Checky'], UCIPKDdl4776Bmw7lJYvZzLg: ['GarfieldSam7'], UC_BXQNOzX7ALIf8FkDqOahQ: ['EVW'], UCFDsxSlQXpLLpVScy2NmbcQ: ['TheRealGDColon'],
  UCseHDTIJ6ecGo2WcNAFLFCg: ['MoldyMacaroniX', 'CreatorMoldy'], UCfHX3ok3eN4oHGWvR1PCOlA: ['TheRealSdslayer'], UCofE7Ujnz00NLiyqhkq9sEQ: ['MrTopi'], 'UChMfJ8DarrVRUeyg-pioHuQ': ['TriDeapthBear'],
  UC1Vqw9ZWph_NyNbRl7T1OUA: ['TDiamond', 'TheDiamondPizza'], UCP5wwq4_TAqJZHaU7_oLj4w: ['Technical49'], UCHAMs3YDbZGZ2r_Cn_1TsRw: ['JamAttack'],
};
// A name in ordinary letters, for page titles: a few channels write theirs in a fancy Unicode font (𝗙𝗿𝘆𝘇𝘇 → Fryzz)
const plain = (c) => String(c.name || '').normalize('NFKC').replace(/\p{Cs}/gu, '').replace(/\s+/g, ' ').trim() || 'YouTube channel';
// ('' when it's only a code such as "tlh", which YouTube has for some channels)
const languageOf = (c) => { const l = (c.language || 'English').trim(); return /^[a-z]{2,3}(-|$)/.test(l) ? '' : l; };
// A page with nothing to see: the channel is gone or has no public videos. It stays, but not for search engines.
const isEmpty = (c) => isGone(c) || c.videoCount === 0;
const YEAR = 365 * 864e5;

// What a creator makes, since when and the last upload, in words: different on every page. Never a video's title: here it
// would be this site saying it. The titles are in the list of videos.
function about(c, p) {
  const l = languageOf(c), kind = `${l && l !== 'English' ? `${l}-language ` : ''}${c.type === 'shorts' ? 'Shorts' : 'longform'} channel`, long = (t) => dateText(t, 'en-US', 'long');
  const since = p.createdAt ? `, on YouTube since ${new Date(p.createdAt).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })}` : '';
  const count = c.videoCount == null ? '' : c.videoCount ? `, with ${plural(c.videoCount, 'public video')}` : ', with no public videos right now';
  const last = c.lastUploadAt, latest = last ? ` Its last upload was on ${long(last)}${c.fetchedAt - last > YEAR ? ', more than a year ago' : ''}.` : '';
  return `${isGone(c) ? 'It was' : "It's"} ${/^(?!uk)[aeiou]/i.test(kind) ? 'an' : 'a'} ${esc(kind)}${since}${count}.${c.videoCount === 0 ? '' : latest}`;
}

// The tracker's styles and scripts, fetched ahead once a creator's page is ready, so its main button opens faster. Not for
// people who save data or have a very slow line, and not the list (it's big). The addresses with their ?v= come from
// index.html: after a new version run this file (node scripts/creator-page.mjs), or the pages fetch the old ones until the
// next nightly update.
const AHEAD = (() => {
  try {
    const html = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'index.html'), 'utf8'), files = [...html.matchAll(/(?:src|href)="((?:js|css)\/[^"]+)"/g)].map((m) => m[1]);
    return `<script>addEventListener('load',function(){var n=navigator.connection||{};if(!n.saveData&&!/2g/.test(n.effectiveType))${JSON.stringify(files)}.forEach(function(f){var l=document.createElement('link');l.rel='prefetch';l.as=/^css/.test(f)?'style':'script';l.href='../'+f;document.head.append(l)})})</script>\n`;
  } catch { return ''; }
})();

// c: the creator with stats and picture · name: the page's own name (pageNames) · near: [{ name, title, subscribers }]
// similar creators, alike: the same kind and language too · profile: what v/<channel id>.json has (handle, channel
// start, recent videos); may be missing · twin: another creator has the same name · lists: the ones there are (lists.mjs)
export function creatorPage({ c, name, rank, total, near = [], alike = false, profile, twin = false, lists = new Map() }) {
  const p = profile || {}, url = SITE_URL + 'c/' + name, yt = ytLink(c), all = full(total), called = plain(c), shown = String(c.name || '').trim() || called, gone = isGone(c), has = gone ? 'had' : 'has';
  const at = p.handle || (/youtube\.com\/(@[^/?#\s]+)/i.exec(c.url || '') || [])[1] || '';
  let handle = at; try { handle = decodeURIComponent(at); } catch { /* a stray %: show it as it is */ }
  const also = (KNOWN_AS[c.channelId] || []).filter((n) => ![shown, handle.slice(1)].some((x) => x.toLowerCase() === n.toLowerCase()));   // (not the name or handle it has now)
  const windows = WINDOWS.filter(([d]) => c[`subGrowth${d}d`] != null || c[`viewGrowth${d}d`] != null);
  const recent = (c.videoCount === 0 ? [] : p.videos || []).filter((v) => v?.[0]).slice(0, 5);
  const newVideos = recent[0]?.[2] && (c.fetchedAt || 0) - recent[0][2] > YEAR ? 'Latest videos' : 'Recent videos';

  // The title: with the @handle when the name alone doesn't say who it is (two have it, or it has no Latin letters),
  // and shorter for a long name. Google shows about 60 characters.
  const who = twin && handle || !/[a-z]{2}/i.test(called) && /^@[\w.-]+$/.test(handle) ? `${called} (${handle})` : called;
  const titles = [' – Geometry Dash YouTuber', ' – GD YouTuber', ''].map((end) => `${who} subscriber count${end}`), title = titles.find((t) => t.length <= 60) || titles[2];
  const facts = `${called} ${has} ${fmtSubs(c.subscribers)} subscribers${c.totalViews ? ` and ${fmtN(c.totalViews)} views` : ''}, #${full(rank)} of ${all} Geometry Dash YouTubers.${c.lastUploadAt ? ` Last upload: ${dateText(c.lastUploadAt)}.` : ''}`;
  const extra = recent.length ? newVideos.toLowerCase() : 'similar channels', more = ` ${windows.length ? 'Growth, graphs' : 'Graphs'} and ${extra}.`;
  const desc = facts + (facts.length + more.length <= 160 ? more : '');

  const ld = [
    { '@type': 'WebPage', '@id': url, url, name: title, isPartOf: WEBSITE, dateModified: c.fetchedAt ? new Date(c.fetchedAt).toISOString().slice(0, 10) : undefined, mainEntity: { '@type': 'Person', '@id': url + '#channel', name: shown, alternateName: also.length ? [handle, ...also].filter(Boolean) : handle || undefined,
      image: c.avatar || undefined, sameAs: [yt, /^@[\w.-]+$/.test(p.handle || '') && 'https://www.youtube.com/' + p.handle].filter(Boolean) } },
    breadcrumbs(['All creators', SITE_URL + 'c/'], [shown, url]),
  ];

  const card = (label, value, sub) => `<div><dt>${label}</dt><dd class="v">${value}</dd>${sub ? `<dd class="u">${sub}</dd>` : ''}</div>`;
  const typical = c.medianViews != null, empty = c.videoCount === 0 && 'no public videos';
  const mostGone = WINDOWS.every(([d]) => c[`viewGrowth${d}d`] == null) && WINDOWS.some(([d]) => viewsLost(c, p.history, d));
  const cards = [
    card('Subscribers', fmtSubs(c.subscribers), recentGain(c, 'subGrowth')),
    card('Total views', fmtN(c.totalViews), mostGone ? 'most videos were removed' : recentGain(c, 'viewGrowth')),
    card('Rank', '#' + full(rank), `of ${all} GD YouTubers`),
    // channels without enough new videos have no typical number: their average over all videos instead
    typical ? card('Views per new video', fmtN(c.medianViews), c.medianOf ? `typical, last ${plural(c.medianOf, 'video')}` : 'typical')
      : card('Average per video', c.totalViews != null && c.videoCount ? fmtN(Math.round(c.totalViews / c.videoCount)) : '—', empty || 'views, all videos together'),
    card('Videos', c.videoCount == null ? '—' : full(c.videoCount), p.createdAt ? `since ${new Date(p.createdAt).getUTCFullYear()}` : ''),
    card('Last upload', c.lastUploadAt ? dateText(c.lastUploadAt) : '—', empty || (gone || c.uploads28d == null ? '' : `${full(c.uploads28d)}${c.uploadsCapped ? '+' : ''} in the last 28 days`)),
  ].join('\n');

  const row = (label, key) => `<tr><th scope="row">${label}</th>${windows.map(([d]) => `<td>${gain(c[`${key}${d}d`])}</td>`).join('')}</tr>`;
  const growth = windows.length ? `<h2 id="g">Growth</h2>
<table aria-labelledby="g"><thead><tr><td></td>${windows.map(([, label]) => `<th scope="col">${label}</th>`).join('')}</tr></thead><tbody>${row('Subscribers', 'subGrowth')}${row('Views', 'viewGrowth')}</tbody></table>
${windows.some(([d]) => viewsLost(c, p.history, d)) ? '<p class="m">Videos were unlisted or deleted, which took views off the total. The growth leaves that out.</p>\n' : ''}` : '';
  const list = (heading, items, kind = '') => (items.length ? `<h2>${heading}</h2>\n<ul class="list${kind}">${items.map(([href, text, side]) => { const x = `<b>${esc(text)}</b><span>${side}</span>`; return href ? `<li><a href="${esc(href)}">${x}</a></li>` : `<li><div>${x}</div></li>`; }).join('\n')}</ul>\n` : '');
  const videos = list(newVideos, recent.map(([id, text, day, views]) => [gone ? '' : 'https://www.youtube.com/watch?v=' + id, text, [views && `${fmtN(views)} view${views === 1 ? '' : 's'}`, day && dateText(day)].filter(Boolean).join(' · ')]), ' vids');
  const l = languageOf(c), other = alike && l !== 'English' ? `${esc(l)}-language ` : '';
  const close = near.every((n) => n.subscribers < c.subscribers * 3 && n.subscribers > c.subscribers / 3);
  const similar = list(`${close ? 'Similar-sized' : 'More'} ${other}Geometry Dash ${alike && c.type === 'shorts' ? 'Shorts channels' : other ? 'channels' : 'YouTubers'}`, near.map((n) => [n.name, n.title, `${fmtSubs(n.subscribers)} subscribers`]));
  const link = (where, text, lang) => (lists.has(where) ? `<a class="more" href="../${where}"${lang ? ` hreflang="${lang}" lang="${lang}"` : ''}>${text}<span aria-hidden="true"> →</span></a>\n` : '');
  const others = link(TOP_LIST, 'Most subscribed Geometry Dash YouTubers') + link(WATCH_LIST, 'Geometry Dash YouTubers to watch')
    + (lists.get(SMALL_LIST)?.includes(c) ? link(SMALL_LIST, 'Small Geometry Dash YouTubers to watch') : '')
    + (lists.get(GILLA_LIST)?.slice(0, 100).includes(c) ? link(GILLA_LIST, 'Gilla YouTubers') : '')
    + (lists.get(STOPPED_LIST)?.slice(0, 50).includes(c) && !OWN[c.channelId] ? link(STOPPED_LIST, 'Geometry Dash YouTubers who stopped uploading') : '')
    + (isSpanish(c) ? link(SPANISH_LIST, 'Youtubers de Geometry Dash en español', 'es') : isRussian(c) ? link(RUSSIAN_LIST, 'Ютуберы Geometry Dash на русском', 'ru') : '');
  // who it is and the main facts in one sentence, with the full numbers and their date: what search engines and AI
  // answers can quote. (Without any videos nothing shows what the channel is about, so it isn't called a YouTuber.)
  const numbers = `${plural(c.subscribers, 'subscriber')}${c.totalViews ? ` and ${plural(c.totalViews, 'view')}` : ''}${c.fetchedAt ? ` as of ${dateText(c.fetchedAt, 'en-US', 'long')}` : ''}, #${full(rank)} of the ${all}`;
  const named = `${esc(shown)}${handle ? ` (${esc(handle)})` : ''}`, is = gone ? 'was' : 'is';
  const say = OWN[c.channelId] ? `${named} ${is} ${OWN[c.channelId]}, with ${numbers} channels in this tracker.`
    : c.videoCount === 0 ? `${named} ${has} ${numbers} channels in this tracker.`
    : `${named} ${has} ${numbers} Geometry Dash YouTubers in this tracker.`;

  const image = c.avatar && !gone && `<meta property="og:image" content="${esc(c.avatar)}"><meta property="og:image:alt" content="${esc(called)}'s YouTube profile picture"><meta name="twitter:card" content="summary">`;
  return `${top({ title, short: `${called} – ChannelRanks`, desc, url, type: 'profile', image, ld, css: PAGE_CSS, total, page: 'creator page', id: c.channelId, robots: isEmpty(c) ? 'noindex' : undefined }).replace('</head>', () => AHEAD + '</head>')}<div class="id">${c.avatar && !gone ? `<img onerror="this.remove()" src="${esc(c.avatar)}" alt="${esc(called)}'s profile picture" width="84" height="84" referrerpolicy="no-referrer">` : ''}<div><h1>${esc(shown)}</h1>
${handle || also.length ? `<p class="m">${[esc(handle), also.length && `also known as ${esc(also.join(' and '))}`].filter(Boolean).join(' · ')}</p>` : ''}
<p class="tags"><span>${TYPE[c.type] || TYPE.regular}</span>${l && `<span>${esc(l)}</span>`}${UPLOADS[c.uploading] && !gone && !(c.uploading === 'no' && c.uploads28d) ? `<span>${UPLOADS[c.uploading]}</span>` : c.uploading === 'no' && c.movedOn && !gone ? '<span>Moved on to other videos</span>' : ''}${gone ? '<span class="x">Unavailable</span>' : ''}</p></div></div>
<p class="say">${say}</p>
<p class="say">${about(c, p)}</p>
${gone ? `<p class="note">YouTube can't find this channel${c.goneSince ? ` since ${dateText(c.goneSince)}` : ''} (deleted, terminated or hidden). The numbers are from before that.</p>\n` : ''}<dl class="cards">
${cards}
</dl>
${isEmpty(c) ? '' : graph(p.history, `../#c=${esc(c.channelId)}`)}<p class="btns"><a class="btn p" href="../#c=${esc(c.channelId)}">See graphs &amp; compare<span aria-hidden="true"> →</span></a>${gone ? '' : `<a class="btn" href="${esc(yt)}">Open on YouTube</a>`}</p>
${growth}${videos}${similar}${others}<a class="more" href="./">All ${all} creators<span aria-hidden="true"> →</span></a>
<footer>${ytLogo('../')}${SOURCE.en} Growth and averages are worked out here from YouTube's numbers. YouTube rounds subscriber counts, so small changes can take a few days to show. ${COUNTED} Another game: <a href="/gorilla-tag/">Gorilla Tag YouTubers</a>.</footer>
</main></body></html>
`;
}

// ── All creators (c/index.html) ───────────────────────────
// Every page in one list, biggest first, in groups of 100. Without it, search engines only find most pages through the
// sitemap. No pictures: with this many it has to stay light. The search box opens the tracker (no script needed).
const LIST_CSS = `
main{max-width:1000px}.in{color:var(--a);text-decoration:underline}form{display:flex;gap:8px;margin:16px 0}input{flex:1;min-width:0;padding:11px 14px;border:1px solid var(--l);border-radius:11px;background:var(--s);color:var(--t);font:inherit}input::placeholder{color:var(--m);opacity:1}input:focus-visible,button:focus-visible{outline:2px solid var(--a);outline-offset:2px}button{font:inherit;cursor:pointer}
nav{display:flex;flex-wrap:wrap;gap:6px;font-size:13px;font-variant-numeric:tabular-nums}nav a{padding:5px 10px;border:1px solid var(--l);border-radius:8px;background:var(--s)}nav a:hover{color:var(--a)}
ol{list-style:none;padding:0;columns:3 230px;column-gap:26px}li{break-inside:avoid}li>*{display:flex;gap:10px;padding:5px 0;border-bottom:1px solid var(--l)}
i{flex:none;width:3em;font-style:normal;text-align:right;color:var(--m);font-variant-numeric:tabular-nums}li b{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}li a:hover b{color:var(--a)}li span{color:var(--m);font-variant-numeric:tabular-nums}
section{content-visibility:auto;contain-intrinsic-size:auto 1200px}h2{scroll-margin-top:10px}
@media(max-width:560px){h1{font-size:23px}li>*{padding:9px 0}section{contain-intrinsic-size:auto 4150px}}`;
export function allCreatorsPage(ranked, names, lists = new Map()) {
  const all = full(ranked.length), url = SITE_URL + 'c/', biggest = ranked[0], size = 100;
  const title = `List of all ${all} Geometry Dash YouTubers: names and ranks`;
  const desc = `Every Geometry Dash YouTuber in the tracker, starting with ${biggest.name} (${fmtSubs(biggest.subscribers)} subscribers): rank, subscribers and a page ${ranked.some((c) => c.subGrowth1d != null || c.subGrowth7d != null) ? 'with daily growth ' : ''}for each of them.`;
  const links = [[TOP_LIST, 'most subscribed'], [WATCH_LIST, 'YouTubers to watch'], [SMALL_LIST, 'small YouTubers to watch'], [GILLA_LIST, 'Gilla YouTubers'], [STOPPED_LIST, 'who stopped uploading'], [SPANISH_LIST, 'en español', 'es'], [RUSSIAN_LIST, 'на русском', 'ru']]
    .filter(([where]) => lists.has(where)).map(([where, text, lang]) => `<a class="in" href="../${where}"${lang ? ` hreflang="${lang}" lang="${lang}"` : ''}>${text}</a>`);
  const ld = [{ '@type': 'CollectionPage', '@id': url, url, name: title, isPartOf: WEBSITE, mainEntity: { '@type': 'ItemList', name: 'Geometry Dash YouTubers by subscribers', numberOfItems: ranked.length, itemListOrder: 'https://schema.org/ItemListOrderDescending' } }, breadcrumbs(['All creators', url])];
  const row = (c, rank) => { const name = names.get(c.channelId), text = `<i>${full(rank)}</i><b>${esc(c.name)}</b><span>${fmtSubs(c.subscribers)}</span>`; return `<li>${name ? `<a href="${name}">${text}</a>` : `<div>${text}</div>`}`; };
  const starts = ranked.map((_, i) => i).filter((i) => i % size === 0), at = newest(ranked);
  return `${top({ title, short: `List of all ${all} Geometry Dash YouTubers`, desc, url, type: 'website', ld, css: LIST_CSS, total: ranked.length, page: 'all creators' })}<h1>List of Geometry Dash YouTubers</h1>
<p class="m">The names of all ${all}, biggest first${at ? `, with numbers from ${dateText(at)}` : ''}. Open one for growth, recent videos and similar creators.${links.length ? ` Shorter lists: ${links.join(', ')}.` : ''}</p>
<form action="../" role="search"><input type="search" name="q" aria-label="Search by name" placeholder="Search by name…" autocomplete="off"><button class="btn p">Search</button></form>
<nav aria-label="Jump to a rank">${starts.map((i) => `<a href="#r${i + 1}">${full(i + 1)}</a>`).join('')}</nav>
${starts.map((i) => `<section aria-labelledby="r${i + 1}"><h2 id="r${i + 1}">${full(i + 1)} to ${full(Math.min(i + size, ranked.length))}</h2>
<ol start="${i + 1}">
${ranked.slice(i, i + size).map((c, k) => row(c, i + k + 1)).join('\n')}
</ol></section>`).join('\n')}
<footer>${ytLogo('../')}${SOURCE.en} YouTube rounds subscriber counts. ${COUNTED} Another game: <a href="/gorilla-tag/">Gorilla Tag YouTubers</a>.</footer>
</main></body></html>
`;
}

// The old address of a creator who has another @handle now: leads to the new page, and passes on where a visitor came
// from (?ref=, see js/visits.js). data-id says whose it was, so the next nights know where it has to lead.
const movedPage = (id, name) => `<!DOCTYPE html>
<html lang="en" data-id="${id}"><head><meta charset="utf-8"><title>Moved</title><meta name="robots" content="noindex">
<script>var q=location.search,h='';try{h=new URL(document.referrer).hostname}catch(e){}
if(h&&h!==location.hostname&&!/[?&](ref|utm_source)=/.test(q))q+=(q?'&':'?')+'ref='+encodeURIComponent(h.replace(/^www\\./,'').slice(0,40));
location.replace('${name}'+q+location.hash)</script>
<noscript><meta http-equiv="refresh" content="0;url=${name}"></noscript></head><body><a href="${name}">This page has moved</a></body></html>
`;

// ── All pages ─────────────────────────────────────────────
// Writes c/<name>.html for every creator with stats, c/index.html with all of them, and removes the pages of creators
// no longer tracked. profiles: Map of channel id → what v/<channel id>.json has. Returns [{ path, changed, hide }] for
// the sitemap, the page with all creators first (hide: not for search engines).
export function writeCreatorPages(dir, creators, profiles = new Map()) {
  fs.mkdirSync(dir, { recursive: true });
  const ranked = rankCreators(creators), names = pageNames(ranked), done = new Set(), out = [];
  const withPage = ranked.filter((c) => names.has(c.channelId));
  const plainName = (c) => plain(c).toLowerCase(), called = new Map();
  for (const c of withPage) called.set(plainName(c), (called.get(plainName(c)) || 0) + 1);
  const lists = available(ranked, profiles), place = new Map(ranked.map((c, i) => [c, i])), kinds = new Map();
  // Who to show as similar: the same kind (Shorts or longform) and language, when there are enough of those. Never the empty ones.
  const shown = withPage.filter((c) => !isEmpty(c)), kind = (c) => `${c.type === 'shorts'} ${languageOf(c).toLowerCase()}`;
  for (const c of shown) { if (!kinds.has(kind(c))) kinds.set(kind(c), []); kinds.get(kind(c)).push(c); }
  // A language with too few for a list of its own is shown among the English ones, so other pages link to those creators too
  for (const [k, few] of kinds) { const most = kinds.get(`${k.split(' ')[0]} english`); if (few.length < 7 && most && most !== few) most.push(...few); }
  for (const l of kinds.values()) l.sort((a, b) => place.get(a) - place.get(b));
  const write = (name, html) => {
    const file = path.join(dir, name + '.html'), old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    if (old !== html) fs.writeFileSync(file, html);
    done.add(name);
    return old !== html;
  };
  if (ranked.length) out.push({ path: 'c/', changed: write('index', allCreatorsPage(ranked, names, lists)) });
  ranked.forEach((c, i) => {
    const name = names.get(c.channelId);
    if (!name || done.has(name)) return;
    // three a bit bigger and three a bit smaller (at both ends of the list: the closest six)
    const same = (kinds.get(kind(c)) || []).filter((n) => n !== c), alike = languageOf(c) !== '' && same.length >= 6, from = alike ? same : shown.filter((n) => n !== c);
    const k = from.findIndex((n) => place.get(n) > i), start = Math.max(0, Math.min((k < 0 ? from.length : k) - 3, from.length - 6));
    const near = from.slice(start, start + 6).map((n) => ({ name: names.get(n.channelId), title: n.name || plain(n), subscribers: n.subscribers }));
    const html = creatorPage({ c, name, rank: i + 1, total: ranked.length, near, alike, profile: profiles.get(c.channelId), twin: called.get(plainName(c)) > 1, lists });
    out.push({ path: 'c/' + name, changed: write(name, html), hide: isEmpty(c) });
  });
  // A page nobody has any more: when its creator only got another handle it leads to the new page, otherwise it goes
  let removed = 0;
  for (const f of fs.readdirSync(dir)) if (f.endsWith('.html') && !done.has(f.slice(0, -5))) {
    const file = path.join(dir, f), old = fs.readFileSync(file, 'utf8'), id = (/ data-id="(UC[\w-]{22})"/.exec(old) || [])[1], now = names.get(id);
    if (!now) { fs.unlinkSync(file); removed++; } else if (old !== movedPage(id, now)) fs.writeFileSync(file, movedPage(id, now));
  }
  const made = out.slice(1);
  console.log(`Creator pages: ${made.length} (${made.filter((x) => x.changed).length} changed, ${removed} removed)`);
  return out;
}

// The sitemap: [{ path, changed, hide }]. The date says when a page last changed. One that didn't keeps the date it had,
// so search engines can rely on it. Without the creator pages (something went wrong) yesterday's is the better one.
export function writeSitemap(file, pages, day = new Date().toISOString().slice(0, 10)) {
  if (!pages.some((p) => p.path === 'c/')) { console.log('::warning::The sitemap was left as it was: the creator pages could not be made'); return; }
  const before = new Map([...(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '').matchAll(/<loc>([^<]+)<\/loc>\s*<lastmod>([^<]+)</g)].map((m) => [m[1], m[2]]));
  const urls = pages.filter((p) => !p.hide).map(({ path: p, changed }) => { const url = SITE_URL + p, at = changed ? day : before.get(url); return `  <url><loc>${url}</loc>${at ? `<lastmod>${at}</lastmod>` : ''}</url>`; });
  fs.writeFileSync(file, `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`);
}

// Run by hand: rebuild the pages from the last nightly update
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const { creators, updatedAt } = JSON.parse(fs.readFileSync(path.join(root, 'backups', 'tracker-data.json'), 'utf8'));
  const profiles = new Map();
  for (const c of creators) { try { profiles.set(c.channelId, JSON.parse(fs.readFileSync(path.join(root, 'v', c.channelId + '.json'), 'utf8'))); } catch { /* made by the next nightly update */ } }
  const to = process.argv[2] ? path.resolve(process.argv[2]) : root;
  // (no "await" here: that file needs this one to be finished first)
  Promise.all([import('./list-pages.mjs'), import('./game.mjs')]).then(([{ writeListPages }, { writeGame }]) => {
    const pages = writeCreatorPages(path.join(to, 'c'), creators, profiles);
    writeSitemap(path.join(to, 'sitemap.xml'), [{ path: '', changed: true }, writeGame(to, { updatedAt, creators }), ...writeListPages(to, creators, profiles), ...pages]);
  });
}
