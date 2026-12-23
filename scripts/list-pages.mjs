// Lists with an address of their own, for the questions people type into Google and ChatGPT:
//
//   most-subscribed-geometry-dash-youtubers/   "most subscribed Geometry Dash YouTubers": the answer in one dated
//                                              sentence, the top 100, the biggest longform and Shorts channels
//   es/youtubers-de-geometry-dash/             the same question in Spanish: the biggest Spanish-language channels
//
// scripts/update-stats.mjs writes them every night, with the look and the number formats of the creator pages.
// By hand:  node scripts/creator-page.mjs   (rebuilds these too)

import fs from 'node:fs';
import path from 'node:path';
import { SITE_URL, TOP_LIST, SPANISH_LIST, TYPE, isGone, isSpanish, esc, full, fmtSubs, dateText, newest, rankCreators, pageNames, breadcrumbs, top } from './creator-page.mjs';

const SIZE = 100;
const DEVELOPER = 'UCz_yk8mDSAnxJq0ar66L4sw';    // RobTopGames, who makes the game: biggest channel, but not a YouTuber like the others
const CSS = `
main{max-width:860px}h2{font-size:18px;margin:30px 0 10px}.say{margin:10px 0 18px;font-size:16.5px}.in,footer a{color:var(--a)}.in{text-decoration:underline}
table,.list{width:100%;background:var(--s);border:1px solid var(--l);border-radius:12px}table{border-collapse:separate;border-spacing:0;font-variant-numeric:tabular-nums}
th,td{padding:8px 12px;text-align:left;font-weight:500;color:var(--m);white-space:nowrap}thead th{font-size:12.5px;font-weight:700}tbody>*>*{border-top:1px solid var(--l)}
td:first-child,thead th:first-child{width:1%;padding-right:2px;text-align:right}.s{text-align:right}td.s{color:var(--t);font-weight:700}
tbody th{width:99%;white-space:normal}tbody th a{display:flex;align-items:center;gap:11px;color:var(--t);font-weight:700;overflow-wrap:anywhere}tbody th a:hover{color:var(--a)}
img{flex:none;width:36px;height:36px;border-radius:50%;background:var(--s2)}
.two{display:grid;grid-template-columns:1fr 1fr;gap:0 18px}.list{list-style:none;padding:0 14px}.list a{display:flex;gap:10px;padding:8px 0;font-variant-numeric:tabular-nums}.list li+li{border-top:1px solid var(--l)}
.list i{flex:none;width:1.4em;font-style:normal;text-align:right;color:var(--m)}.list b{flex:1;min-width:0;overflow-wrap:anywhere;font-weight:600}.list a:hover b{color:var(--a)}.list span{color:var(--m)}
p+p{margin-top:10px}.btns{display:flex;flex-wrap:wrap;gap:10px;margin-top:16px}
@media(max-width:620px){.two{grid-template-columns:1fr}.x{display:none}th,td{padding:8px 9px}td:first-child,thead th:first-child{padding-left:10px}h1{font-size:23px}}`;

// 14.2M → "14.2 million". Smaller ones, which only a very short list gets to, are written out.
const inWords = (n, word) => (n >= 999.5e3 ? fmtSubs(n).replace('M', ` ${word}`) : full(n));
const picture = (c, i) => (c.avatar ? `<img src="${esc(c.avatar.replace(/=s\d+-/, '=s88-'))}" alt="" width="36" height="36"${i < 10 ? '' : ' loading="lazy"'} decoding="async" referrerpolicy="no-referrer">` : '');

// Both pages are put together the same way. link: a creator's own page, from here
function rows(list, link, cells) {
  return list.map((c, i) => `<tr><td>${i + 1}</td><th scope="row"><a href="${esc(link(c))}">${picture(c, i)}${esc(c.name)}</a></th><td class="s">${fmtSubs(c.subscribers)}</td>${cells(c).map((x) => `<td class="x">${x}</td>`).join('')}</tr>`).join('\n');
}
const table = (heads, body) => `<table><thead><tr>${heads.map((h, i) => `<th scope="col"${i === 2 ? ' class="s"' : i > 2 ? ' class="x"' : ''}>${h}</th>`).join('')}</tr></thead><tbody>
${body}
</tbody></table>`;
const shortList = (list, link) => `<ol class="list">${list.map((c, i) => `<li><a href="${esc(link(c))}"><i>${i + 1}</i><b>${esc(c.name)}</b><span>${fmtSubs(c.subscribers)}</span></a></li>`).join('\n')}</ol>`;
const data = ({ title, url, desc, at, lang, count }) => ({ '@type': 'CollectionPage', name: title, url, description: desc, inLanguage: lang, dateModified: new Date(at).toISOString().slice(0, 10),
  mainEntity: { '@type': 'ItemList', name: title, numberOfItems: count, itemListOrder: 'https://schema.org/ItemListOrderDescending' } });

export function mostSubscribedPage(ranked, names) {
  const list = ranked.slice(0, SIZE), at = newest(ranked), url = SITE_URL + TOP_LIST, up = '../', link = (c) => `${up}c/${names.get(c.channelId)}`;
  const title = `Most subscribed Geometry Dash YouTubers (${new Date(at).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })})`;
  const desc = `The ${list.length} most subscribed Geometry Dash YouTubers, updated every night: ${list.slice(0, 3).map((c, i) => `${i + 1}. ${c.name} (${fmtSubs(c.subscribers)})`).join(', ')}. With Shorts or longform, language and last upload.`;
  const million = (c) => inWords(c.subscribers, 'million'), who = (c) => `<b>${esc(c.name)}</b>`;
  const [a, b, c] = list[0].channelId === DEVELOPER ? list.slice(1) : list, date = dateText(at, 'en-US', 'long');
  const say = list[0].channelId === DEVELOPER
    ? `As of ${date}, the most subscribed Geometry Dash channel is ${who(list[0])}, run by the game's developer, with ${million(list[0])} subscribers. The most subscribed Geometry Dash YouTuber after that is ${who(a)} with ${million(a)}, followed by ${who(b)} (${million(b)}) and ${who(c)} (${million(c)}).`
    : `As of ${date}, the most subscribed Geometry Dash YouTuber is ${who(a)} with ${million(a)} subscribers, followed by ${who(b)} (${million(b)}) and ${who(c)} (${million(c)}).`;
  const only = (type) => ranked.filter((x) => (x.type === 'shorts') === (type === 'shorts')).slice(0, 10);
  const ld = [data({ title, url, desc, at, lang: 'en', count: list.length }), breadcrumbs(['Most subscribed', url])];
  return `${top({ title, short: 'Most subscribed Geometry Dash YouTubers', desc, url, type: 'website', ld, css: CSS, total: ranked.length, page: 'most subscribed', up })}<h1>Most subscribed Geometry Dash YouTubers</h1>
<p class="say">${say}</p>
${table(['#', 'Channel', 'Subscribers', 'Type', 'Language', 'Last upload'], rows(list, link, (x) => [TYPE[x.type] || TYPE.regular, esc((x.language || 'English').trim()), x.lastUploadAt ? dateText(x.lastUploadAt) : '—']))}
<div class="two"><section><h2>Top 10 longform channels</h2>
${shortList(only('regular'), link)}</section>
<section><h2>Top 10 Shorts channels</h2>
${shortList(only('shorts'), link)}</section></div>
<h2>How this list works</h2>
<p>These are the biggest of the ${full(ranked.length)} channels in the tracker. A channel is in it when Geometry Dash is most of what it uploads, or what it became known for; ones that have stopped stay on the list. The numbers come from YouTube every night. YouTube rounds subscriber counts, so channels that are close together can swap places.</p>
<p>Is somebody missing? <a class="in" href="${up}#suggest">Suggest a channel</a>.</p>
<p class="btns"><a class="btn p" href="${up}">Open the tracker<span aria-hidden="true"> →</span></a><a class="btn" href="${up}c/">All ${full(ranked.length)} creators</a><a class="btn" href="${up}${SPANISH_LIST}" hreflang="es" lang="es">En español</a></p>
<footer>The numbers come from the YouTube Data API. Visits are counted without personal data: <a href="${up}#what-we-count">what we count</a>. Another game: <a href="/gorilla-tag/most-subscribed-gorilla-tag-youtubers/">most subscribed Gorilla Tag YouTubers</a>.</footer>
</main></body></html>
`;
}

// In Spanish from top to bottom, except the pages it links to: those say (en inglés). Numbers and dates the way Latin
// America writes them (4.86 M), like YouTube there.
export function spanishPage(ranked, names) {
  const ours = ranked.filter(isSpanish), list = ours.slice(0, SIZE), at = newest(ranked), url = SITE_URL + SPANISH_LIST, up = '../../', link = (c) => `${up}c/${names.get(c.channelId)}`;
  const title = 'Youtubers de Geometry Dash en español con más suscriptores', million = (c) => inWords(c.subscribers, 'millones'), who = (c) => `<b>${esc(c.name)}</b>`;
  const desc = `Los ${list.length} youtubers de Geometry Dash en español con más suscriptores, actualizado cada noche: ${list.slice(0, 3).map((c, i) => `${i + 1}. ${c.name} (${fmtSubs(c.subscribers)})`).join(', ')}.`;
  const date = dateText(at, 'es-419', 'long'), [a, b, c] = list;
  const ld = [data({ title, url, desc, at, lang: 'es', count: list.length }), breadcrumbs(['Youtubers de Geometry Dash', url])];
  const TIPO = { shorts: 'Shorts', regular: 'Videos largos' };
  return `${top({ title, short: title, desc, url, type: 'website', ld, css: CSS, total: ranked.length, page: 'spanish', up, lang: 'es', intro: `Suscriptores, vistas y crecimiento de ${full(ranked.length)} youtubers de Geometry Dash. Se actualiza cada noche.` })}<h1>${title}</h1>
<p class="say">Al ${date}, el youtuber de Geometry Dash en español con más suscriptores es ${who(a)}, con ${million(a)}. Le siguen ${who(b)} (${million(b)}) y ${who(c)} (${million(c)}).</p>
${table(['#', 'Canal', 'Suscriptores', 'Tipo', 'Último video'], rows(list, link, (x) => [TIPO[x.type] || TIPO.regular, x.lastUploadAt ? dateText(x.lastUploadAt, 'es-419') : '—']))}
<h2>Los 10 canales de Geometry Dash más grandes del mundo</h2>
${shortList(ranked.slice(0, 10), link)}
<h2>Cómo funciona esta lista</h2>
<p>El tracker sigue a ${full(ranked.length)} canales de Geometry Dash, y ${full(ours.length)} de ellos son en español. Un canal aparece cuando Geometry Dash es la mayor parte de lo que sube, o aquello por lo que se hizo conocido; los que ya no suben videos siguen en la lista. Los números vienen de YouTube cada noche. YouTube redondea los suscriptores, así que dos canales muy parecidos pueden cambiar de lugar.</p>
<p>¿Falta alguien? <a class="in" href="${up}#suggest" hreflang="en">Sugiere un canal</a> (en inglés).</p>
<p class="btns"><a class="btn p" href="${up}" hreflang="en">Abrir el tracker (en inglés)</a><a class="btn" href="${up}${TOP_LIST}" hreflang="en">Top 100 mundial (en inglés)</a></p>
<footer>Los números vienen de la API de datos de YouTube. Contamos las visitas sin datos personales: <a href="${up}#what-we-count" hreflang="en">qué contamos</a> (en inglés). Otro juego: <a href="/gorilla-tag/es/youtubers-de-gorilla-tag/">youtubers de Gorilla Tag</a>.</footer>
</main></body></html>
`;
}

// Writes both pages into the site's folder. Returns [{ path, changed }] for the sitemap.
export function writeListPages(site, creators) {
  const ranked = rankCreators(creators), names = pageNames(ranked), listed = ranked.filter((c) => names.has(c.channelId) && !isGone(c)), out = [];
  const write = (where, html) => {
    const file = path.join(site, where, 'index.html'), old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    if (old !== html) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, html); }
    out.push({ path: where, changed: old !== html });
  };
  if (listed.length >= 10) write(TOP_LIST, mostSubscribedPage(listed, names));
  if (listed.filter(isSpanish).length >= 10) write(SPANISH_LIST, spanishPage(listed, names));
  console.log(`Lists of the biggest creators: ${out.length}`);
  return out;
}
