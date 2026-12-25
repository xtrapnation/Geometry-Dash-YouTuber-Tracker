// The lists with an address of their own: where each one is, who is on it, and whether there are enough creators for it.
// Every link to a list goes by available(), so nothing links to a list that doesn't exist (yet).
// The pages themselves: scripts/list-pages.mjs and scripts/more-lists.mjs. This file imports nothing, so all can use it.

export const TOP_LIST = 'most-subscribed-geometry-dash-youtubers/', SPANISH_LIST = 'es/youtubers-de-geometry-dash/';
export const WATCH_LIST = 'geometry-dash-youtubers-to-watch/', RUSSIAN_LIST = 'ru/youtubery-geometry-dash/';
export const STOPPED_LIST = 'geometry-dash-youtubers-who-stopped/', SMALL_LIST = 'small-geometry-dash-youtubers/';
// '' = this game doesn't have that list
export const GILLA_LIST = '';
// (a new one also needs its folder in the "Commit backup + page" step of .github/workflows/update-stats.yml, and in
// NUMBERS in scripts/clean-history.mjs: its older versions may not stay in the history)

// Channels that are in the tracker and not a YouTuber of this game, so no list may say they are one (by hand, by channel id).
// They stay in the tracker itself until the owner takes them out.
export const NOT_LISTED = new Set([
  'UC6Jx5dinzQkPwOMP-gYQgBw',     // GT Bicycles: a real bicycle brand ("GT")
  'UCgFpWCk09A3LF4EyLzRhiCA',     // Bad Ape: another game's own channel
  'UClfAVqq2tbk6MJNuRtnqhXg',     // Official V TAG: the same
]);

const gone = (c) => (c.goneChecks || 0) >= 2;
const speaks = (language) => (c) => (c.language || '').trim().toLowerCase() === language;
export const isSpanish = speaks('spanish'), isRussian = speaks('russian');

// Uploaded in the last 30 days (counted from the night the numbers are from)
export const isUploading = (c, now) => !!c.lastUploadAt && now - c.lastUploadAt <= 30 * 864e5 && c.videoCount !== 0;
// A video with Gilla in the title (hashtags don't count), and a channel with 3 or more among its newest videos (up to 15 are kept)
export const aboutGilla = ([, title]) => /\bgilla/i.test(String(title).replace(/#\S+/g, ''));
export const makesGilla = (p) => (p?.videos || []).filter(aboutGilla).length >= 3;
// Was this video a live stream? live: what YouTube says. Premieres count as live there too, so the length or the title has to
// agree; undefined for videos read before 25 December 2026, when this wasn't asked for yet
const LIVE_WORDS = /🔴|\blive\b|stream|directo|en vivo|\bjoin\b|with (viewers|fans)|стрим|powered by liv/i;
export const isStream = ({ t = '', dur = 0, live }) => live !== false && (dur > 3600 || (dur > (live ? 180 : 1200) && LIVE_WORDS.test(t)));
// The games Top uploads can be narrowed to, and how a title says which one it is: the first that fits (null = there's only one)
export const UPLOAD_GAMES = null;

// Does a video's title name the game, or something in it? (GAME_WORDS_ARE says it on the page)
const GAME_WORDS = /geometry\s?dash|\bgd\b|gdps|robtop|\bdemons?\b|\blevels?\b|\bnivel(es)?\b|\b\d\d+(\.\d+)?\s?%|\bspam|\bspikes?\b|\bclicks?\b|\bwave\b|scatman|hardest|verif|victor|frame.?perfect|difficulty face|stereo madness|back on track|clubstep|blast processing|deadlocked|bloodbath|\bgrief\b|дэш|демон|уров(ень|ни|н)/i;
export const GAME_WORDS_ARE = 'Geometry Dash (or something in it, such as a level, a demon or a percentage)';
// …and not another big game as well (the game's name is a popular hashtag under Lego, Roblox and Clash Royale videos)
const OTHER_GAMES = /clash ?royale|brawl ?stars|minecraft|roblox|fortnite|\bgta ?[56v]?\b|hello ?neighbor|\bosu\b/i;
export const aboutTheGame = ([, title]) => GAME_WORDS.test(title) && !OTHER_GAMES.test(title);
// Some channels moved on to something else, or never were about the game: at least one in four of the newest videos
// (up to 15 are kept) has to name it. Below that, a channel is still in the tracker and in the other lists.
export const stillAboutIt = (videos) => videos.filter(aboutTheGame).length * 4 >= videos.length;

// ranked: everyone with a subscriber count, biggest first (rankCreators) · profiles: Map of channel id → v/<id>.json
// (uploading "no": the owner marked them Inactive, or the nightly update did)
// Returns a Map of address → the creators on it, biggest first, with only the lists that have enough of them.
export function available(ranked, profiles = new Map()) {
  const here = ranked.filter((c) => !gone(c) && !NOT_LISTED.has(c.channelId)), now = Math.max(0, ...ranked.map((c) => c.fetchedAt || 0)), out = new Map();
  const add = (where, least, list) => { if (where && list.length >= least) out.set(where, list); };
  add(TOP_LIST, 10, here);
  add(WATCH_LIST, 20, here.filter((c) => c.uploading !== 'no' && isUploading(c, now) && profiles.get(c.channelId)?.videos?.length));
  // (they need a video about the game from the last 30 days, not just any video: it's the one the page shows)
  // (typical views from fewer than five videos say too little to put a channel above another)
  add(SMALL_LIST, 20, here.filter((c) => { const videos = profiles.get(c.channelId)?.videos; return c.subscribers < 10000 && c.uploading !== 'no' && isUploading(c, now) && c.medianOf >= 5 && videos?.length && stillAboutIt(videos) && videos.some((v) => aboutTheGame(v) && now - v[2] <= 30 * 864e5); }));
  add(GILLA_LIST, 25, here.filter((c) => c.uploading !== 'no' && now - c.lastUploadAt <= 180 * 864e5 && makesGilla(profiles.get(c.channelId))));      // (not the ones that stopped)
  add(STOPPED_LIST, 20, here.filter((c) => c.videoCount > 0 && c.lastUploadAt && now - c.lastUploadAt > 365 * 864e5));
  add(SPANISH_LIST, 10, here.filter(isSpanish));
  add(RUSSIAN_LIST, 10, here.filter(isRussian));
  return out;
}

// At the bottom of every page with numbers: whose they are, and what is this site's own work
const TERMS = 'https://www.youtube.com/t/terms', PRIVACY = 'https://policies.google.com/privacy';
// YouTube's own logo, linked to YouTube (their rules: as it is, the word at least 20px high). The colours are in creator-page.mjs.
export const ytLogo = (up) => `<a class="ytb" href="https://www.youtube.com/" target="_blank" rel="noopener"><img src="${up}developed-with-youtube.png" width="195" height="24" alt="Developed with YouTube" loading="lazy"></a>`;
export const SOURCE = {
  en: `The numbers come from the YouTube Data API (<a href="${TERMS}">YouTube's terms</a>, <a href="${PRIVACY}">Google's privacy policy</a>). The order and the labels are made here, not by YouTube. By using ChannelRanks you agree to the <a href="/privacy/">privacy policy and terms</a>.`,
  es: `Los números vienen de la API de datos de YouTube (<a href="${TERMS}">condiciones de YouTube</a>, <a href="${PRIVACY}">política de privacidad de Google</a>). El orden y las etiquetas son nuestros, no de YouTube. Al usar ChannelRanks aceptas la <a href="/privacy/" hreflang="en">política de privacidad y las condiciones</a> (en inglés).`,
  ru: `Данные получены через YouTube Data API (<a href="${TERMS}">условия использования YouTube</a>, <a href="${PRIVACY}">политика конфиденциальности Google</a>). Места в списке и формат каналов определяем мы, а не YouTube. Пользуясь ChannelRanks, вы соглашаетесь с <a href="/privacy/" hreflang="en">политикой конфиденциальности и условиями</a> (на английском).`,
};
