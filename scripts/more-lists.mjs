// More lists with an address of their own (their addresses, and who is on them: scripts/lists.mjs):
//
//   to watch      the biggest channels that uploaded in the last 30 days, with their newest video: 25 with long videos
//                 and 25 with Shorts
//   most viewed   by total views instead of subscribers
//   gilla         the biggest YouTubers making Gilla videos (Gorilla Tag only)
//   russian       the biggest Russian-language channels, in Russian
//
// scripts/list-pages.mjs writes them every night together with its own. The two files import each other, so nothing
// from there may be used here before a function is called.

import { SITE_URL, TYPE, esc, full, fmtN, fmtSubs, dateText, newest, breadcrumbs, top } from './creator-page.mjs';
import { LIST_PAGE_CSS, inWords, rows, table, data, otherLists } from './list-pages.mjs';
import { TOP_LIST, WATCH_LIST, VIEWED_LIST, GILLA_LIST, RUSSIAN_LIST, SOURCE } from './lists.mjs';

const SIZE = 100, WATCH_SIZE = 25;
const OTHER_GAME = { name: 'Gorilla Tag', top: '/gorilla-tag/most-subscribed-gorilla-tag-youtubers/', watch: '/gorilla-tag/gorilla-tag-youtubers-to-watch/' };
// Does a video's title name the game, or something in it? (GAME_WORDS_ARE says it on the page)
const GAME_WORDS = /geometry\s?dash|\bgd\b|gdps|robtop|\bdemons?\b|\blevels?\b|\bnivel(es)?\b|\b\d\d+(\.\d+)?\s?%|\bspam|\bspikes?\b|\bclicks?\b|\bwave\b|scatman|hardest|verif|victor|frame.?perfect|difficulty face|stereo madness|back on track|clubstep|blast processing|deadlocked|bloodbath|\bgrief\b|дэш|демон|уров(ень|ни|н)/i;
const GAME_WORDS_ARE = 'Geometry Dash (or something in it, such as a level, a demon or a percentage)';
// …and not another big game as well (the game's name is a popular hashtag under Lego, Roblox and Clash Royale videos)
const OTHER_GAMES = /clash ?royale|brawl ?stars|minecraft|roblox|fortnite|\bgta ?[56v]?\b|hello ?neighbor/i;
const aboutTheGame = ([, title]) => GAME_WORDS.test(title) && !OTHER_GAMES.test(title);
// The same test as makesGilla in scripts/lists.mjs, for one video
const aboutGilla = ([, title]) => /\bgilla/i.test(String(title).replace(/#\S+/g, ''));

// The newest video goes under the channel's name on phones
const VIDEO_CSS = `
tbody th{width:42%}td.k{width:57%;white-space:normal;font-size:14px;line-height:1.4}.k a{color:var(--a);overflow-wrap:anywhere}.k a:hover{text-decoration:underline}.k span{display:block;font-size:13px;margin-top:2px}
@media(max-width:620px){tr{display:grid;grid-template-columns:40px 1fr auto}td:first-child,thead th:first-child,tbody th{width:auto}tbody td{padding-top:15px}tbody th{padding-bottom:2px}tr .k{grid-column:2/4;width:auto;border:0;padding:2px 9px 11px 56px}thead th{padding-bottom:0}thead .k{padding-left:9px}}
@media(max-width:380px){tr{grid-template-columns:38px 1fr auto}tbody td{padding-top:11px}tr .k{padding:2px 6px 11px 42px}thead .k{padding-left:6px}}`;

const who = (c) => `<b>${esc(c.name)}</b>`;
const month = (at) => new Date(at).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
// "A (1), B (2) and C (3)", also when there are only one or two
const inARow = (items, and = 'and') => (items.length > 1 ? `${items.slice(0, -1).join(', ')} ${and} ${items.at(-1)}` : items.join(''));
// The two lists with a video: it's the first column after the subscribers, and stays on phones
const VIDEO = { keep: [0] };
const withVideo = (heading, list, link, cell) => table(['#', 'Channel', 'Subscribers', heading], rows(list, link, (c) => [cell(c)], VIDEO), VIDEO);
const videoCell = ([id, title, at], extra = '') => `<a href="https://www.youtube.com/watch?v=${esc(id)}">${esc(title)}</a><span>${dateText(at)}${extra}</span>`;

// Under every list in English
const ending = ({ up, total, lists, here, other }) => `<p>Is somebody missing? <a class="in" href="${up}#suggest">Suggest a channel</a>.</p>
<p class="btns"><a class="btn p" href="${up}">Open the tracker<span aria-hidden="true"> →</span></a><a class="btn" href="${up}c/">All ${full(total)} creators</a></p>
${otherLists(lists, up, here, 'en')}
<footer>${SOURCE.en} YouTube rounds subscriber counts. Visits are counted without personal data: <a href="${up}#what-we-count">what we count</a>. Another game: ${other}.</footer>
</main></body></html>
`;
const otherTop = () => `<a href="${OTHER_GAME.top}">most subscribed ${OTHER_GAME.name} YouTubers</a>`;

// ── To watch ──────────────────────────────────────────────
// Some channels moved on to something else, or never were about the game: at least one in three of the newest videos
// (up to 15 are kept) has to name it. Below that, a channel is still in the tracker and in the other lists.
const stillAboutIt = (videos) => videos.filter(aboutTheGame).length * 3 >= videos.length;

export function watchPage({ ranked, names, lists, profiles }, uploading) {
  const videos = (c) => profiles.get(c.channelId).videos, at = newest(ranked), url = SITE_URL + WATCH_LIST, up = '../', link = (c) => `${up}c/${names.get(c.channelId)}`;
  const list = uploading.filter((c) => stillAboutIt(videos(c))), shorts = list.filter((c) => c.type === 'shorts').slice(0, WATCH_SIZE), long = list.filter((c) => c.type !== 'shorts').slice(0, WATCH_SIZE);
  if (!shorts.length && !long.length) return null;
  const h1 = 'Geometry Dash YouTubers to watch right now', title = `${h1} (${month(at)})`;
  const desc = `Geometry Dash YouTubers who uploaded in the last 30 days, biggest first, each with their newest video. Long videos: ${long.slice(0, 3).map((c) => c.name).join(', ')}. Shorts: ${shorts.slice(0, 3).map((c) => c.name).join(', ')}.`;
  const first = [[long[0], 'for long videos'], [shorts[0], 'for Shorts']].filter(([c]) => c).map(([c, what]) => `${who(c)} ${what} (${inWords(c.subscribers, 'million')} subscribers)`);
  const part = (id, heading, channels) => (channels.length ? `<h2 id="${id}">${heading}</h2>
${withVideo('Newest video', channels, link, (c) => { const language = (c.language || 'English').trim(); return videoCell(videos(c)[0], /^english$/i.test(language) ? '' : ` · ${esc(language)}`); })}
` : '');
  const ld = [data({ title, url, at, lang: 'en', count: long.length + shorts.length }), breadcrumbs(['YouTubers to watch', url])];
  return `${top({ title, short: h1, desc, url, type: 'website', ld, css: LIST_PAGE_CSS + VIDEO_CSS, total: ranked.length, page: 'to watch', up })}<h1>${h1}</h1>
<p class="say">As of ${dateText(at, 'en-US', 'long')}, the biggest Geometry Dash channel${first.length > 1 ? 's' : ''} with new videos ${first.length > 1 ? 'are' : 'is'} ${inARow(first)}. Everyone below uploaded in the last 30 days. The order is by subscribers, not our opinion.</p>
${first.length > 1 ? '<p class="go">Two lists: <a class="in" href="#long">channels with long videos</a> and <a class="in" href="#shorts">Shorts channels</a>.</p>\n' : ''}${part('long', 'Channels with long videos', long)}${part('shorts', 'Shorts channels', shorts)}<h2>How this list works</h2>
<p>These are the ${WATCH_SIZE} biggest channels of each kind that uploaded in the last 30 days and are still about the game: at least one in three of their newest videos has ${GAME_WORDS_ARE} in the title, and no other big game. A channel that stops uploading leaves the list by itself.</p>
<p>It goes by subscribers only, so it says who is big and uploading, not who is best. Smaller channels can be just as much fun: they are all in the tracker.</p>
${ending({ up, total: ranked.length, lists, here: WATCH_LIST, other: `<a href="${OTHER_GAME.watch}">${OTHER_GAME.name} YouTubers to watch</a>` })}`;
}

// ── Most viewed ───────────────────────────────────────────
const viewsInWords = (n) => fmtN(n).replace('B', ' billion').replace('M', ' million');

export function mostViewedPage({ ranked, names, lists }, byViews) {
  const list = byViews.slice(0, SIZE), at = newest(ranked), url = SITE_URL + VIEWED_LIST, up = '../', link = (c) => `${up}c/${names.get(c.channelId)}`, [a, ...more] = list.slice(0, 3);
  const h1 = 'Most viewed Geometry Dash YouTubers', title = `${h1} (${month(at)})`;
  const desc = `The ${list.length} most viewed Geometry Dash YouTubers by total channel views, updated every night: ${list.slice(0, 3).map((c, i) => `${i + 1}. ${c.name} (${fmtN(c.totalViews)})`).join(', ')}.`;
  const ld = [data({ title, url, at, lang: 'en', count: list.length }), breadcrumbs(['Most viewed', url])];
  return `${top({ title, short: h1, desc, url, type: 'website', ld, css: LIST_PAGE_CSS, total: ranked.length, page: 'most viewed', up })}<h1>${h1}</h1>
<p class="say">As of ${dateText(at, 'en-US', 'long')}, the most viewed Geometry Dash channel is ${who(a)} with ${viewsInWords(a.totalViews)} views${more.length ? `, followed by ${inARow(more.map((c) => `${who(c)} (${viewsInWords(c.totalViews)})`))}` : ''}.</p>
${table(['#', 'Channel', 'Total views', 'Subscribers', 'Type'], rows(list, link, (c) => [fmtSubs(c.subscribers), TYPE[c.type] || TYPE.regular], { main: (c) => fmtN(c.totalViews) }))}
<h2>How this list works</h2>
<p>These are the channels with the most views of the ${full(ranked.length)} in the tracker. The number is the one YouTube gives for a whole channel: all its public videos together, Shorts and long ones, also those about other games.</p>
<p>Many views and many subscribers aren't the same thing, so the order differs from the <a class="in" href="${up}${TOP_LIST}">most subscribed Geometry Dash YouTubers</a>.</p>
${ending({ up, total: ranked.length, lists, here: VIEWED_LIST, other: otherTop() })}`;
}

// ── Gilla ─────────────────────────────────────────────────
// (says nothing about who makes Gilla, and never how many Gilla videos a channel has)
export function gillaPage({ ranked, names, lists, profiles }, makers) {
  const list = makers.slice(0, SIZE), at = newest(ranked), url = SITE_URL + GILLA_LIST, up = '../', link = (c) => `${up}c/${names.get(c.channelId)}`, [a, ...more] = list.slice(0, 3);
  const h1 = 'Biggest Gilla YouTubers', title = `${h1} (${month(at)})`, million = (c) => inWords(c.subscribers, 'million');
  const desc = `The ${list.length} biggest YouTubers making Gilla videos, by subscribers, updated every night: ${list.slice(0, 3).map((c, i) => `${i + 1}. ${c.name} (${fmtSubs(c.subscribers)})`).join(', ')}. With their newest Gilla video.`;
  const ld = [data({ title, url, at, lang: 'en', count: list.length }), breadcrumbs(['Gilla YouTubers', url])];
  return `${top({ title, short: h1, desc, url, type: 'website', ld, css: LIST_PAGE_CSS + VIDEO_CSS, total: ranked.length, page: 'gilla', up })}<h1>${h1}</h1>
<p class="say">As of ${dateText(at, 'en-US', 'long')}, the most subscribed YouTuber making Gilla videos is ${who(a)} with ${million(a)} subscribers${more.length ? `, followed by ${inARow(more.map((c) => `${who(c)} (${million(c)})`))}` : ''}.</p>
${withVideo('Newest Gilla video', list, link, (c) => videoCell(profiles.get(c.channelId).videos.find(aboutGilla)))}
<h2>How this list works</h2>
<p>Gilla (or Gilla VR) is a virtual reality game that many Geometry Dash YouTubers play as well. A channel is in this list when at least three of its newest videos have Gilla in the title; hashtags don't count. When it moves on to other games, it leaves the list by itself.</p>
<p>The order is by subscribers, and those are for the whole channel, not only for its Gilla videos. It says who is biggest, not who is best.</p>
${ending({ up, total: ranked.length, lists, here: GILLA_LIST, other: otherTop() })}`;
}

// ── Russian ───────────────────────────────────────────────
// In Russian from top to bottom, except the pages it links to: those say (на английском). Numbers and dates the way
// YouTube writes them in Russian (943 тыс., 1,20 млн). By language, not by country. "каналов: 69" and not "69 каналов":
// so no word has to change its ending with the number.
export function russianPage({ ranked, names, lists }, ours) {
  const list = ours.slice(0, SIZE), at = newest(ranked), url = SITE_URL + RUSSIAN_LIST, up = '../../', link = (c) => `${up}c/${names.get(c.channelId)}`, [a, ...more] = list.slice(0, 3);
  const subs = (n) => n.toLocaleString('ru-RU', n < 1000 ? {} : { notation: 'compact', minimumSignificantDigits: 3, maximumSignificantDigits: 3 }), num = (n) => n.toLocaleString('ru-RU', { useGrouping: 'always' });
  const title = 'Русскоязычные ютуберы Geometry Dash: топ по подписчикам', date = dateText(at, 'ru-RU', 'long').replace(/\sг\.$/, ' года');
  const desc = `Топ русскоязычных ютуберов Geometry Dash по числу подписчиков, обновляется каждую ночь: ${list.slice(0, 3).map((c, i) => `${i + 1}. ${c.name} – ${subs(c.subscribers)}`).join(', ')}`;
  const ld = [data({ title, url, at, lang: 'ru', count: list.length }), breadcrumbs(['Русскоязычные ютуберы Geometry Dash', url])];
  const FORMAT = { shorts: 'Shorts', regular: 'Длинные видео' };
  return `${top({ title, short: title, desc, url, type: 'website', ld, css: LIST_PAGE_CSS, total: ranked.length, page: 'russian', up, lang: 'ru', intro: `Подписчики, просмотры и прирост ютуберов Geometry Dash. Каналов в трекере: ${num(ranked.length)}. Обновляется каждую ночь.` })}<h1>${title}</h1>
<p class="say">По данным на ${date} самый популярный русскоязычный ютубер Geometry Dash — ${who(a)} (${subs(a.subscribers)} подписчиков).${more.length > 1 ? ` Дальше идут ${inARow(more.map((c) => `${who(c)} (${subs(c.subscribers)})`), 'и')}.` : ''}</p>
${table(['№', 'Канал', 'Подписчики', 'Формат', 'Последнее видео'], rows(list, link, (c) => [FORMAT[c.type] || FORMAT.regular, c.lastUploadAt ? dateText(c.lastUploadAt, 'ru-RU') : '—'], { main: (c) => subs(c.subscribers) }))}
<h2>Топ-10 каналов по Geometry Dash в мире</h2>
<ol class="list">${ranked.slice(0, 10).map((c, i) => `<li><a href="${esc(link(c))}" hreflang="en"><i>${i + 1}</i><b>${esc(c.name)}</b><span>${subs(c.subscribers)}</span></a></li>`).join('\n')}</ol>
<p class="m">Страницы каналов – на английском.</p>
<h2>Как составлен этот список</h2>
<p>Всего в трекере каналов по Geometry Dash: ${num(ranked.length)}, из них на русском языке: ${num(ours.length)}. Важен язык видео, а не страна автора. Канал попадает в список, если большинство его видео посвящено Geometry Dash или если он стал известен благодаря этой игре. Каналы, на которых больше не выходят видео, тоже остаются в списке. Данные обновляются с YouTube каждую ночь. YouTube округляет число подписчиков, поэтому близкие по размеру каналы могут меняться местами.</p>
<p>Кого-то не хватает? <a class="in" href="${up}#suggest" hreflang="en">Предложите канал</a> (на английском).</p>
<p class="btns"><a class="btn p" href="${up}" hreflang="en">Открыть трекер (на английском)</a></p>
${otherLists(lists, up, RUSSIAN_LIST, 'ru')}
<footer>${SOURCE.ru} Посещения считаются без персональных данных: <a href="${up}#what-we-count" hreflang="en">что мы считаем</a> (на английском). Другая игра: <a href="${OTHER_GAME.top}" hreflang="en">топ ютуберов ${OTHER_GAME.name}</a> (на английском).</footer>
</main></body></html>
`;
}

// ctx: { ranked: everyone, biggest first · names: pageNames(ranked) · lists: available(…) · profiles }.
// Returns [[address, html], …], only for the lists this game has and that have enough creators.
export function morePages(ctx) {
  return [[WATCH_LIST, watchPage], [VIEWED_LIST, mostViewedPage], [GILLA_LIST, gillaPage], [RUSSIAN_LIST, russianPage]].flatMap(([where, page]) => {
    const list = (where && ctx.lists.get(where) || []).filter((c) => ctx.names.has(c.channelId)), html = list.length ? page(ctx, list) : null;
    return html ? [[where, html]] : [];
  });
}
