// The creator pages (c/<handle>.html): one small page per creator, so search engines can find "<name> subscribers"
// and links shared on Discord / X get a preview card. They have no graphs: a button opens the creator on the main page
// (#c=<channel id>), which has them. Their only script counts the visit (js/visits.js).
// c/index.html ("All creators") links to every one of them. The other lists for search engines: scripts/list-pages.mjs.
//
// scripts/update-stats.mjs writes them every night (and uses the helpers here for the top 100 inside index.html).
// By hand:  node scripts/creator-page.mjs            rebuilds c/, the lists and the sitemap from the last nightly update
//                                                    (no internet needed)
//           node scripts/creator-page.mjs <folder>   the same into another folder, to look at a change first

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SITE_URL = 'https://xtrapnation.github.io/Geometry-Dash-YouTuber-Tracker/';
export const CHANNEL_ID = /^UC[\w-]{22}$/;
export const isGone = (c) => (c.goneChecks || 0) >= 2;
// The lists with an address of their own (scripts/list-pages.mjs)
export const TOP_LIST = 'most-subscribed-geometry-dash-youtubers/', SPANISH_LIST = 'es/youtubers-de-geometry-dash/';

// ── Text and numbers ──────────────────────────────────────
// The same formats as the site (js/core.js), so a number looks the same everywhere. Each unit starts where the one
// below would round up to a thousand: 999,500 is "1M", never "1000K".
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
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
export function pageSlug(c) {
  const m = /youtube\.com\/@([^/?#\s]+)/i.exec(c.url || '');
  let h = ''; try { h = m ? decodeURIComponent(m[1]).toLowerCase() : ''; } catch { h = ''; }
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
header{margin-bottom:20px}.top{display:inline-block;padding:4px 0;color:var(--a);font-weight:700;font-size:15px}.m{color:var(--m);font-size:13.5px}
h1{font-size:26px;line-height:1.2;overflow-wrap:anywhere}h2{font-size:16px;margin:26px 0 8px}
.btn{padding:12px 18px;border-radius:11px;background:var(--s2);border:1px solid var(--l);font-weight:700;text-align:center}.btn.p{background:var(--b);color:var(--bt);border-color:var(--b)}
footer{margin-top:26px;font-size:13px;color:var(--m)}footer a{text-decoration:underline}footer p{margin-bottom:8px}`;
const PAGE_CSS = `
.id{display:flex;gap:16px;align-items:center}.id img{width:84px;height:84px;border-radius:50%;background:var(--s2);flex:none}.id div{min-width:0}
.tags{display:flex;gap:6px;flex-wrap:wrap;margin-top:7px;font-size:12px;color:var(--m)}.tags span{border:1px solid var(--l);border-radius:6px;padding:1px 7px}.tags .x{color:var(--r);border-color:var(--r)}
.note{margin-top:14px;padding:10px 14px;border:1px solid var(--r);border-radius:12px;font-size:13.5px}
.cards{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:20px 0 10px}.cards div,table,.list{background:var(--s);border:1px solid var(--l);border-radius:12px}
.cards div{padding:11px 14px;min-width:0}dt{font-size:12.5px;font-weight:600;color:var(--m)}.v{font-size:22px;font-weight:800;line-height:1.3;font-variant-numeric:tabular-nums}.u{font-size:12.5px;color:var(--m)}
.up,.down{font-weight:700;color:var(--g)}.down{color:var(--r)}
.btns{display:flex;gap:10px;flex-wrap:wrap;margin-top:14px}.btns .btn{flex:1 0 auto}.btns .p{flex-grow:2}
table{width:100%;border-collapse:separate;border-spacing:0;font-variant-numeric:tabular-nums}td,th{padding:9px 14px;text-align:right;font-weight:600;color:var(--m)}thead th{font-size:12.5px}tbody>*>*{border-top:1px solid var(--l)}tbody th{text-align:left;color:var(--t)}
.say{margin-top:16px}
.list{list-style:none;padding:0 14px}.list a{display:flex;justify-content:space-between;align-items:baseline;gap:14px;padding:10px 0}.list li+li{border-top:1px solid var(--l)}.list b{font-weight:600;min-width:0;overflow-wrap:anywhere}.list a:hover b{color:var(--a)}.list span{color:var(--m);font-size:13.5px;white-space:nowrap}
.more{display:block;width:fit-content;padding:8px 0;color:var(--a);font-weight:700;font-size:14px}.list+.more{margin-top:6px}
@media(max-width:540px){.cards{grid-template-columns:1fr 1fr}.v{font-size:20px}h1{font-size:23px}.id img{width:72px;height:72px}}`;

// Everything above the page's own content: what search engines and link previews read, the look, and what this site is.
// up: the way to the site's folder · page: what the visitor counting calls this page (at most 16 characters, see
// js/visits.js) · id: the channel it's about
export function top({ title, short, desc, url, type, image, ld, css, total, page, id = '', up = '../', lang = 'en', intro }) {
  return `<!DOCTYPE html>
<html lang="${lang}"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="${type}"><meta property="og:title" content="${esc(short)}"><meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${url}"><meta property="og:site_name" content="Geometry Dash YouTuber Tracker">
${image || `<meta property="og:image" content="${SITE_URL}preview.png"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image">`}
<meta name="theme-color" content="#060a10"><link rel="icon" href="${up}favicon.ico" sizes="48x48"><link rel="icon" type="image/png" href="${up}logo-96.png"><link rel="apple-touch-icon" href="${up}apple-touch-icon.png">
<script>${THEME}</script>
<script defer src="${up}js/visits.js" data-page="${page}"${id && ` data-id="${esc(id)}"`}></script>
<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@graph': ld }).replace(/</g, '\\u003c')}</script>
<style>
${CSS}${css}
</style></head><body><main>
<header><a class="top" href="${up}"><span aria-hidden="true">← </span>Geometry Dash YouTuber Tracker</a>
<p class="m">${intro || `Subscribers, views and growth of ${full(total)} Geometry Dash YouTubers, updated every night.`}</p></header>
`;
}
// Where a page is on the site, for search engines: the tracker, then All creators, then the creator
export const breadcrumbs = (...steps) => ({ '@type': 'BreadcrumbList', itemListElement: [['GD YouTuber Tracker', SITE_URL], ...steps].map(([name, item], i) => ({ '@type': 'ListItem', position: i + 1, name, item })) });

// ── One creator ───────────────────────────────────────────
const gain = (n) => (n > 0 ? `<b class="up">${fmtG(n)}</b>` : n < 0 ? `<b class="down">${fmtG(n)}</b>` : fmtG(n));
const WINDOWS = [[1, '24 hours'], [7, '7 days'], [28, '28 days']];
// "+2K in 7 days". Without a full week of history: the longest period there is. A creator added tonight has none
// yet, and neither has one whose growth the owner reset.
function recentGain(c, key) {
  const w = [WINDOWS[1], WINDOWS[2], WINDOWS[0]].find(([days]) => c[`${key}${days}d`] != null);
  if (w) return `${gain(c[`${key}${w[0]}d`])} in ${w[1]}`;
  return !c.addedAt || c.addedAt >= pacificDay(c.fetchedAt || 0) ? 'just added' : 'not enough history yet';
}
export const TYPE = { shorts: 'Shorts', regular: 'Longform' };
export const isSpanish = (c) => /^spanish$/i.test((c.language || '').trim());
// (that address opens the explanation on the site, see init in js/app.js)
const COUNTED = 'Visits are counted without personal data: <a href="../#what-we-count">what we count</a>.';
const UPLOADS = { yes: 'Active', rare: 'Uploads rarely', no: 'Inactive' };

// c: the creator with stats and picture · name: the page's own name (pageNames) · near: [{ name, title, subscribers }]
// similar creators · profile: what v/<channel id>.json has (handle, channel start, recent videos); may be missing ·
// twin: another creator has the same name
export function creatorPage({ c, name, rank, total, near = [], profile, twin = false }) {
  const p = profile || {}, url = SITE_URL + 'c/' + name, yt = ytLink(c), all = full(total);
  const desc = `${c.name} has ${fmtSubs(c.subscribers)} subscribers${c.totalViews ? ` and ${fmtN(c.totalViews)} views` : ''} on YouTube, #${full(rank)} of ${all} Geometry Dash YouTubers. Daily subscriber and view growth, graphs and upload stats.`;
  const at = p.handle || (/youtube\.com\/(@[^/?#\s]+)/i.exec(c.url || '') || [])[1] || '';
  let handle = at; try { handle = decodeURIComponent(at); } catch { /* a stray %: show it as it is */ }
  const title = `${c.name}${twin && handle ? ` (${handle})` : ''} subscriber count – Geometry Dash YouTuber`;

  const ld = [
    { '@type': 'WebPage', name: title, url, description: desc, dateModified: c.fetchedAt ? new Date(c.fetchedAt).toISOString().slice(0, 10) : undefined, about: { '@type': 'Person', name: c.name, alternateName: handle || undefined,
      image: c.avatar || undefined, sameAs: [yt, /^@[\w.-]+$/.test(p.handle || '') && 'https://www.youtube.com/' + p.handle].filter(Boolean) } },
    breadcrumbs(['All creators', SITE_URL + 'c/'], [c.name, url]),
  ];

  const card = (label, value, sub) => `<div><dt>${label}</dt><dd class="v">${value}</dd>${sub ? `<dd class="u">${sub}</dd>` : ''}</div>`;
  const typical = c.medianViews != null, empty = c.videoCount === 0 && 'no public videos';
  const cards = [
    card('Subscribers', fmtSubs(c.subscribers), recentGain(c, 'subGrowth')),
    card('Total views', fmtN(c.totalViews), recentGain(c, 'viewGrowth')),
    card('Rank', '#' + full(rank), `of ${all} GD YouTubers`),
    // channels without enough new videos have no typical number: their average over all videos instead
    typical ? card('Views per new video', fmtN(c.medianViews), c.medianOf ? `typical, last ${plural(c.medianOf, 'upload')}` : 'typical')
      : card('Average per video', c.totalViews != null && c.videoCount ? fmtN(Math.round(c.totalViews / c.videoCount)) : '—', empty || 'views, all videos together'),
    card('Videos', c.videoCount == null ? '—' : full(c.videoCount), p.createdAt ? `since ${new Date(p.createdAt).getUTCFullYear()}` : ''),
    card('Last upload', c.lastUploadAt ? dateText(c.lastUploadAt) : '—', empty || (c.uploads28d == null ? '' : `${full(c.uploads28d)}${c.uploadsCapped ? '+' : ''} in the last 28 days`)),
  ].join('\n');

  const windows = WINDOWS.filter(([d]) => c[`subGrowth${d}d`] != null || c[`viewGrowth${d}d`] != null);
  const row = (label, key) => `<tr><th scope="row">${label}</th>${windows.map(([d]) => `<td>${gain(c[`${key}${d}d`])}</td>`).join('')}</tr>`;
  const growth = windows.length ? `<h2 id="g">Growth</h2>
<table aria-labelledby="g"><thead><tr><td></td>${windows.map(([, label]) => `<th scope="col">${label}</th>`).join('')}</tr></thead><tbody>${row('Subscribers', 'subGrowth')}${row('Views', 'viewGrowth')}</tbody></table>
` : '';
  const list = (heading, items) => (items.length ? `<h2>${heading}</h2>\n<ul class="list">${items.map(([href, text, side]) => `<li><a href="${esc(href)}"><b>${esc(text)}</b><span>${side}</span></a></li>`).join('\n')}</ul>\n` : '');
  const videos = list('Recent videos', (p.videos || []).slice(0, 5).map(([id, text, , views]) => ['https://www.youtube.com/watch?v=' + id, text, views ? `${fmtN(views)} view${views === 1 ? '' : 's'}` : '']));
  const similar = list('Similar-sized GD YouTubers', near.map((n) => [n.name, n.title, `${fmtSubs(n.subscribers)} subscribers`]));
  const gone = isGone(c);
  // the main facts as a sentence with the full numbers and their date: what search engines and AI answers can quote
  const say = `${c.fetchedAt ? `As of ${dateText(c.fetchedAt, 'en-US', 'long')}, ` : ''}${esc(c.name)} ${gone ? 'had' : 'has'} ${plural(c.subscribers, 'subscriber')}${c.totalViews ? ` and ${plural(c.totalViews, 'view')}` : ''} on YouTube, #${full(rank)} of the ${all} Geometry Dash YouTubers in this tracker.`;

  const image = c.avatar && `<meta property="og:image" content="${esc(c.avatar)}"><meta property="og:image:alt" content="${esc(c.name)}'s YouTube profile picture"><meta name="twitter:card" content="summary">`;
  return `${top({ title, short: `${c.name} – GD YouTuber Tracker`, desc, url, type: 'profile', image, ld, css: PAGE_CSS, total, page: 'creator page', id: c.channelId })}<div class="id">${c.avatar ? `<img src="${esc(c.avatar)}" alt="${esc(c.name)}'s profile picture" width="84" height="84" referrerpolicy="no-referrer">` : ''}<div><h1>${esc(c.name)}</h1>
${handle ? `<p class="m">${esc(handle)}</p>` : ''}
<p class="tags"><span>${TYPE[c.type] || TYPE.regular}</span><span>${esc((c.language || 'English').trim())}</span>${UPLOADS[c.uploading] ? `<span>${UPLOADS[c.uploading]}</span>` : ''}${gone ? '<span class="x">Unavailable</span>' : ''}</p></div></div>
<p class="say">${say}</p>
${gone ? `<p class="note">YouTube can't find this channel${c.goneSince ? ` since ${dateText(c.goneSince)}` : ''} (deleted, terminated or hidden). The numbers are from before that.</p>\n` : ''}<dl class="cards">
${cards}
</dl>
<p class="btns"><a class="btn p" href="../#c=${esc(c.channelId)}">See graphs &amp; compare<span aria-hidden="true"> →</span></a><a class="btn" href="${esc(yt)}">Open on YouTube</a></p>
${growth}${videos}${similar}<a class="more" href="../${TOP_LIST}">Most subscribed Geometry Dash YouTubers<span aria-hidden="true"> →</span></a>
${isSpanish(c) ? `<a class="more" href="../${SPANISH_LIST}" hreflang="es" lang="es">Youtubers de Geometry Dash en español<span aria-hidden="true"> →</span></a>\n` : ''}<a class="more" href="./">All ${all} creators<span aria-hidden="true"> →</span></a>
<footer>The numbers come from the YouTube Data API. YouTube rounds subscriber counts, so small changes can take a few days to show. ${COUNTED}</footer>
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
export function allCreatorsPage(ranked, names) {
  const all = full(ranked.length), url = SITE_URL + 'c/', biggest = ranked[0], size = 100;
  const title = `List of all ${all} Geometry Dash YouTubers | GD YouTuber Tracker`;
  const desc = `Every Geometry Dash YouTuber in the tracker, starting with ${biggest.name} (${fmtSubs(biggest.subscribers)} subscribers): rank, subscribers and a page with daily growth for each of them.`;
  const ld = [{ '@type': 'CollectionPage', name: title, url, description: desc, mainEntity: { '@type': 'ItemList', name: 'Geometry Dash YouTubers by subscribers', numberOfItems: ranked.length, itemListOrder: 'https://schema.org/ItemListOrderDescending' } }, breadcrumbs(['All creators', url])];
  const row = (c, rank) => { const name = names.get(c.channelId), text = `<i>${full(rank)}</i><b>${esc(c.name)}</b><span>${fmtSubs(c.subscribers)}</span>`; return `<li>${name ? `<a href="${name}">${text}</a>` : `<div>${text}</div>`}`; };
  const starts = ranked.map((_, i) => i).filter((i) => i % size === 0), at = newest(ranked);
  return `${top({ title, short: `List of all ${all} Geometry Dash YouTubers`, desc, url, type: 'website', ld, css: LIST_CSS, total: ranked.length, page: 'all creators' })}<h1>List of Geometry Dash YouTubers</h1>
<p class="m">All ${all} of them, biggest first${at ? `, with numbers from ${dateText(at)}` : ''}. Open one for growth, recent videos and similar creators. Only the biggest: <a class="in" href="../${TOP_LIST}">top 100</a>, <a class="in" href="../${SPANISH_LIST}" hreflang="es">Spanish-language top 100</a>.</p>
<form action="../" role="search"><input type="search" name="q" aria-label="Search by name" placeholder="Search by name…" autocomplete="off"><button class="btn p">Search</button></form>
<nav aria-label="Jump to a rank">${starts.map((i) => `<a href="#r${i + 1}">${full(i + 1)}</a>`).join('')}</nav>
${starts.map((i) => `<section aria-labelledby="r${i + 1}"><h2 id="r${i + 1}">${full(i + 1)} to ${full(Math.min(i + size, ranked.length))}</h2>
<ol start="${i + 1}">
${ranked.slice(i, i + size).map((c, k) => row(c, i + k + 1)).join('\n')}
</ol></section>`).join('\n')}
<footer>The numbers come from the YouTube Data API. YouTube rounds subscriber counts. ${COUNTED}</footer>
</main></body></html>
`;
}

// ── All pages ─────────────────────────────────────────────
// Writes c/<name>.html for every creator with stats, c/index.html with all of them, and removes the pages of creators
// no longer tracked. profiles: Map of channel id → what v/<channel id>.json has. Returns [{ path, changed }] for the
// sitemap, the page with all creators first.
export function writeCreatorPages(dir, creators, profiles = new Map()) {
  fs.mkdirSync(dir, { recursive: true });
  const ranked = rankCreators(creators), names = pageNames(ranked), done = new Set(), out = [];
  const withPage = ranked.filter((c) => names.has(c.channelId));
  const plainName = (c) => c.name.trim().toLowerCase(), called = new Map();
  for (const c of withPage) called.set(plainName(c), (called.get(plainName(c)) || 0) + 1);
  const write = (name, html) => {
    const file = path.join(dir, name + '.html'), old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    if (old !== html) fs.writeFileSync(file, html);
    done.add(name);
    return old !== html;
  };
  if (ranked.length) out.push({ path: 'c/', changed: write('index', allCreatorsPage(ranked, names)) });
  ranked.forEach((c, i) => {
    const name = names.get(c.channelId);
    if (!name || done.has(name)) return;
    // three a bit bigger and three a bit smaller (at both ends of the list: the closest six)
    const k = withPage.indexOf(c), from = Math.max(0, Math.min(k - 3, withPage.length - 7));
    const near = withPage.slice(from, from + 7).filter((n) => n.channelId !== c.channelId).slice(0, 6).map((n) => ({ name: names.get(n.channelId), title: n.name, subscribers: n.subscribers }));
    out.push({ path: 'c/' + name, changed: write(name, creatorPage({ c, name, rank: i + 1, total: ranked.length, near, profile: profiles.get(c.channelId), twin: called.get(plainName(c)) > 1 })) });
  });
  let removed = 0;
  for (const f of fs.readdirSync(dir)) if (f.endsWith('.html') && !done.has(f.slice(0, -5))) { fs.unlinkSync(path.join(dir, f)); removed++; }
  const made = out.slice(1);
  console.log(`Creator pages: ${made.length} (${made.filter((x) => x.changed).length} changed, ${removed} removed)`);
  return out;
}

// The sitemap: [{ path, changed }]. The date says when a page last changed. One that didn't keeps the date it had, so
// search engines can rely on it.
export function writeSitemap(file, pages, day = new Date().toISOString().slice(0, 10)) {
  const before = new Map([...(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '').matchAll(/<loc>([^<]+)<\/loc>\s*<lastmod>([^<]+)</g)].map((m) => [m[1], m[2]]));
  const urls = pages.map(({ path: p, changed }) => { const url = SITE_URL + p, at = changed ? day : before.get(url); return `  <url><loc>${url}</loc>${at ? `<lastmod>${at}</lastmod>` : ''}</url>`; });
  fs.writeFileSync(file, `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`);
}

// Run by hand: rebuild the pages from the last nightly update
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const { creators } = JSON.parse(fs.readFileSync(path.join(root, 'backups', 'tracker-data.json'), 'utf8'));
  const profiles = new Map();
  for (const c of creators) { try { profiles.set(c.channelId, JSON.parse(fs.readFileSync(path.join(root, 'v', c.channelId + '.json'), 'utf8'))); } catch { /* made by the next nightly update */ } }
  const to = process.argv[2] ? path.resolve(process.argv[2]) : root;
  // (no "await" here: that file needs this one to be finished first)
  import('./list-pages.mjs').then(({ writeListPages }) => {
    const pages = writeCreatorPages(path.join(to, 'c'), creators, profiles);
    writeSitemap(path.join(to, 'sitemap.xml'), [{ path: '', changed: true }, ...writeListPages(to, creators), ...pages]);
  });
}
