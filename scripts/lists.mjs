// The lists with an address of their own: where each one is, who is on it, and whether there are enough creators for it.
// Every link to a list goes by available(), so nothing links to a list that doesn't exist (yet).
// The pages themselves: scripts/list-pages.mjs and scripts/more-lists.mjs. This file imports nothing, so all can use it.

export const TOP_LIST = 'most-subscribed-geometry-dash-youtubers/', SPANISH_LIST = 'es/youtubers-de-geometry-dash/';
export const WATCH_LIST = 'geometry-dash-youtubers-to-watch/', RUSSIAN_LIST = 'ru/youtubery-geometry-dash/';
export const STOPPED_LIST = 'geometry-dash-youtubers-who-stopped/';
// '' = this game doesn't have that list
export const GILLA_LIST = '';
// (a new one also needs its folder in the "Commit backup + page" step of .github/workflows/update-stats.yml, and in
// NUMBERS in scripts/clean-history.mjs: its older versions may not stay in the history)

// Channels that are in the tracker and not a YouTuber of this game, so no list may say they are one (by hand, by channel id).
// They stay in the tracker itself until the owner takes them out.
const NOT_LISTED = new Set([
  'UC6Jx5dinzQkPwOMP-gYQgBw',     // GT Bicycles: a real bicycle brand ("GT")
]);

const gone = (c) => (c.goneChecks || 0) >= 2;
const speaks = (language) => (c) => (c.language || '').trim().toLowerCase() === language;
export const isSpanish = speaks('spanish'), isRussian = speaks('russian');

// Uploaded in the last 30 days (counted from the night the numbers are from)
export const isUploading = (c, now) => !!c.lastUploadAt && now - c.lastUploadAt <= 30 * 864e5 && c.videoCount !== 0;
// A video with Gilla in the title (hashtags don't count), and a channel with 3 or more among its newest videos (up to 15 are kept)
export const aboutGilla = ([, title]) => /\bgilla/i.test(String(title).replace(/#\S+/g, ''));
export const makesGilla = (p) => (p?.videos || []).filter(aboutGilla).length >= 3;

// ranked: everyone with a subscriber count, biggest first (rankCreators) · profiles: Map of channel id → v/<id>.json
// (uploading "no": the owner marked them Inactive, or the nightly update did)
// Returns a Map of address → the creators on it, biggest first, with only the lists that have enough of them.
export function available(ranked, profiles = new Map()) {
  const here = ranked.filter((c) => !gone(c) && !NOT_LISTED.has(c.channelId)), now = Math.max(0, ...ranked.map((c) => c.fetchedAt || 0)), out = new Map();
  const add = (where, least, list) => { if (where && list.length >= least) out.set(where, list); };
  add(TOP_LIST, 10, here);
  add(WATCH_LIST, 20, here.filter((c) => c.uploading !== 'no' && isUploading(c, now) && profiles.get(c.channelId)?.videos?.length));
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
