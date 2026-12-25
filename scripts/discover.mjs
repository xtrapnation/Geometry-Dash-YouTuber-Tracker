// Finds Geometry Dash channels that aren't on the tracker yet, for the owner to review on the site.
// Runs after the nightly stats update (GitHub Actions). Never changes the creator list itself.
//
//   • every night: checks channels visitors suggested with the site's "Suggest a channel" form
//     (Firestore collection `suggestions`), then deletes the ones that were dealt with; the others stay for the next night
//   • once a week: searches YouTube for this week's GD videos and checks the channels behind them
//
// Each channel is checked the same way the big December 2026 import was: it counts only if most of its
// views AND a good share of its uploads are Geometry Dash (so variety channels with one GD hit don't).
// Results go to backups/candidates.json; the owner ticks the ones to add in the site's Review panel.
// Channels the owner dismissed are stored in tracker/data → reviewDismissed and never come back.
//
// Env: FIREBASE_SERVICE_ACCOUNT, YT_API_KEY, CANDIDATES_PATH (default backups/candidates.json),
//      SEARCH=1 to force the weekly search, DRY_RUN=1 to change nothing in Firestore.
//      HANDLED_PATH: a file for the suggestions that were dealt with. They're then only deleted by a second run,
//      `node scripts/discover.mjs --clear`, after the review list they went into is safely in the repository.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spend, refused, saveUnits } from './units.mjs';
import { isStream } from './lists.mjs';

const PROJECT = process.env.FS_PROJECT || 'gd-yt-tracker';
const ROOT = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;
const SUGGESTIONS = `${ROOT}/suggestions`;
const YT_KEY = process.env.YT_API_KEY, CLEAR = process.argv.includes('--clear');
if (!YT_KEY && !CLEAR) { console.error('YT_API_KEY is not set (add it as a GitHub secret).'); process.exit(1); }
const YT = 'https://www.googleapis.com/youtube/v3';
const OUT = process.env.CANDIDATES_PATH || 'backups/candidates.json';
const HANDLED = process.env.HANDLED_PATH || '';
const DRY_RUN = process.env.DRY_RUN === '1';
const MIN_SUBS = 1000;
const MAX_CHECKS = 220;          // channels checked per run (2 quota units each)
const DAY = 864e5;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── auth + Firestore ──────────────────────────────────────
async function getAccessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/datastore', aud: sa.token_uri || 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 })}`;
  const sig = crypto.createSign('RSA-SHA256').update(unsigned).sign(sa.private_key, 'base64url');
  const res = await fetch(sa.token_uri || 'https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${sig}` }),
  });
  const j = await res.json();
  if (!j.access_token) throw new Error('Could not get access token');
  return j.access_token;
}
function fromFs(v) {
  if (!v || 'nullValue' in v) return null;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('stringValue' in v) return v.stringValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromFs);
  if ('mapValue' in v) return Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, fromFs(x)]));
  return null;
}

// ── YouTube ───────────────────────────────────────────────
// what the units go to now, for the owner (scripts/units.mjs): 'suggested', 'found' (by the weekly search) or 'recheck'
let units = 0, use = 'suggested';
async function yt(pathAndQuery) {
  const kind = pathAndQuery.startsWith('search?') ? 'search' : use;
  for (let a = 1; a <= 3; a++) {
    spend(kind); if (kind !== 'search') units++;
    try {
      const r = await fetch(`${YT}/${pathAndQuery}&key=${YT_KEY}`, { signal: AbortSignal.timeout(15000) });
      const j = await r.json();
      if (j.error) {
        const reason = j.error.errors?.[0]?.reason || '';
        if (/quota/i.test(reason)) { refused(kind); throw Object.assign(new Error('YouTube quota exceeded'), { fatal: true }); }
        if (r.status === 404 || /notFound/i.test(reason)) return { items: [] };
        throw new Error(j.error.message);
      }
      return j;
    } catch (e) {
      if (e.fatal || a === 3) throw e;
      await sleep(800 * a);
    }
  }
}
const durSec = (d) => { const m = /P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(d || ''); return m ? ((+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0)) : 0; };
const packAvatar = (u) => { const m = /^https:\/\/yt3\.(?:ggpht|googleusercontent)\.com\/([^=?#]+)=s\d+-c-k-c0x00ffffff-no-rj$/.exec(u || ''); return m ? m[1] : u; };

// URL someone typed → channel id (handles, /channel/ links, video and Shorts links, old /user/ and /c/ links)
async function channelFromUrl(url) {
  const u = String(url || '').trim();
  const plain = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
  const lookUp = async (by, name) => (await yt(`channels?part=id&${by}=${encodeURIComponent(name)}`)).items?.[0]?.id || null;
  let m = /youtube\.com\/channel\/(UC[\w-]{22})/i.exec(u);
  if (m) return m[1];
  m = /youtube\.com\/(@[^/?#\s]+)/i.exec(u);
  if (m) return lookUp('forHandle', plain(m[1]));
  m = /(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|live\/))([\w-]{11})/i.exec(u);
  if (m) return (await yt(`videos?part=snippet&id=${m[1]}`)).items?.[0]?.snippet?.channelId || null;
  m = /youtube\.com\/user\/([^/?#\s]+)/i.exec(u);
  if (m) return lookUp('forUsername', plain(m[1]));
  // YouTube's API can't look up /c/Name links. Most of those channels got the same name as their @handle, so try that (then the
  // old username). It could be another channel in rare cases: the link goes into the note, so it can be compared in Review.
  m = OLD_LINK.exec(u);
  if (m) return (await lookUp('forHandle', '@' + plain(m[1]))) || lookUp('forUsername', plain(m[1]));
  return null;
}
const OLD_LINK = /youtube\.com\/c\/([^/?#\s]+)/i;

// ── Is it a GD channel? (same rules as the December 2026 import) ──
const GD = new RegExp([
  'geometry\\s*-?\\s*dash', 'geometrydash', 'geo\\s?dash', '#gd\\b', '\\bgd\\b', '\\bgmd\\b', 'gdps', 'robtop', '\\bgdl\\b', 'pointercrate', 'demonlist',
  '(extreme|insane|hard|medium|easy|platformer|legendary|mythic)\\s+demons?', '\\bdemons?\\b.*\\b100\\s?%', '\\b\\d{1,3}\\s?%.*\\b(demon|verified|verification|level)', 'new hardest',
  'grief', 'avernus', 'deadlocked', 'bloodbath', 'tartarus', 'acheron', 'sakupen', 'slaughterhouse', 'kenos', 'zodiac', 'silent clubstep', 'nine circles', 'cataclysm', 'avernus', 'abyss of darkness', 'tidal wave', 'thinking space', 'grief', 'flamewall', 'deimos', 'boobawamba',
  'stereo madness', 'back on track', 'polargeist', 'dry out', 'base after base', 'cant let go', 'xstep', 'x-step', 'clutterfunk', 'theory of everything', 'electroman', 'clubstep', 'electrodynamix', 'hexagon force', 'blast processing', 'geometrical dominator', 'deadlocked', 'fingerdash', 'dash\\b.*\\b2\\.2', 'fire in the hole', 'lobotomy',
  'meltdown', 'subzero', 'world\\s?toe?', 'gd world', 'gd lite', '\\b2\\.2\\d?\\b', '\\b2\\.11\\b', '\\b2\\.3\\b', 'vault (code|of secrets)', 'chamber of time', 'wraith', 'gauntlet', 'famidash', 'top ?1\\b', 'niveles? imposibles?', 'hardest levels?', 'dashers?', 'scatman', 'verity\\b', '\\bcubes?\\b', '\\bicons?\\b', '\\bcoins?\\b', '\\bspikes?\\b',
  'zoink', 'doggie', 'npesta', 'wpopoff', 'vortrox', 'cuatrocientos', 'spu7nix', 'viprin', 'michigun', 'sea1997', 'serponge', 'knobbelboy', 'dorami',
  'wave spam', 'spam challenge', 'swing ?copter', 'icon kit', 'user coins?', 'secret coin', 'level editor', 'layout', 'verif', '\\bdeco(ration)?\\b', 'megahack', 'geode', 'mega hack', 'cbf\\b', 'click between frames',
  'дэш|геометри|геометрі|ジオメトリ|지오메트리|지메|지대|demonio', 'nivel(es)? (extremo|imposible|demon)', 'niveau', 'poziom',
].join('|'), 'i');
const GD_STRONG = new RegExp([
  '\\b(vs\\.?|versus)\\b.{0,30}\\b(spikes?|waves?|ufo|spider|orbs?|slopes?|jump ?pads?|portals?|sawblades?|swing ?copter)\\b', '\\bdashers?\\b',
  'geometry\\s*-?\\s*dash', 'geometrydash', '#gd\\b', '\\bgd\\b', '\\bgmd\\b', 'gdps', 'robtop', 'demonlist', 'pointercrate',
  // what GD titles look like even without the game's name: completions, runs, list placements, verifications, parts in megacollabs, "Level by Creator"
  '\\bdemons?\\b', '\\bverif(y|ied|ying|ication)', '\\b\\d{1,3}\\s?%', '\\b\\d{1,2}\\s?-\\s?100\\b', '\\bfluke', '\\btop\\s?#?\\d{1,4}\\b', '\\bwaves?\\b',
  '\\b(new|next|second|third) hardest\\b', 'showcase', '\\bmy (\\d+(st|nd|rd|th) )?part in\\b', '\\b(by|por|par|von)\\s+@?[\\w.-]{2,}(\\s+(and|&)\\s+(more|others|[\\w.-]+))?',
  'zoink', 'doggie', 'conix', 'npesta', 'wpopoff', 'vortrox', 'cuatrocientos', 'spu7nix', 'viprin', 'michigun',
  'bloodbath', 'tartarus', 'acheron', 'sakupen', 'slaughterhouse', 'silent clubstep', 'cataclysm', 'flamewall', 'aeternus', 'thinking space', 'tidal wave',
  'дэш|геометри|(^|[^а-яё])гд([^а-яё]|$)|хардест|демон|ジオメトリ|지오메트리|지메',
].join('|'), 'i');
const LANG_NAMES = { en: 'English', es: 'Spanish', pt: 'Portuguese', fr: 'French', de: 'German', it: 'Italian', pl: 'Polish', ru: 'Russian', uk: 'Ukrainian', ko: 'Korean', ja: 'Japanese', vi: 'Vietnamese', id: 'Indonesian', tr: 'Turkish', nl: 'Dutch', cs: 'Czech', th: 'Thai', ar: 'Arabic', zh: 'Chinese', fil: 'Filipino', tl: 'Filipino', hi: 'Hindi', ro: 'Romanian', hu: 'Hungarian', fi: 'Finnish', iw: 'Hebrew', he: 'Hebrew', no: 'Norwegian', nb: 'Norwegian', nn: 'Norwegian' };
// any other two-letter code by its English name ('sv' = Swedish)
const langName = (code) => LANG_NAMES[code] || (/^[a-z]{2}$/.test(code) && new Intl.DisplayNames('en', { type: 'language' }).of(code)) || code;
function titleLang(texts) {
  const s = texts.join(' \n ');
  const scripts = { ru: (s.match(/[а-яё]/gi) || []).length, ko: (s.match(/[가-힯]/g) || []).length, ja: (s.match(/[぀-ヿ]/g) || []).length, zh: (s.match(/[一-鿿]/g) || []).length, th: (s.match(/[฀-๿]/g) || []).length, ar: (s.match(/[؀-ۿ]/g) || []).length };
  const latin = (s.match(/[a-z]/gi) || []).length;
  for (const [k, n] of Object.entries(scripts)) if (n > latin * 0.4 && n > 20) return k === 'zh' && scripts.ja > 5 ? 'ja' : k;
  const STOP = {
    en: /\b(the|and|this|that|with|you|my|is|are|was|but|how|what|why|in|of|to|for|every|level|beat|first|hardest|i)\b/gi,
    es: /\b(el|la|los|las|de|del|que|y|en|un|una|por|para|con|mi|es|pero|nivel|niveles|cómo|como|más|mas|nunca|todo|esto|este|cuando|difícil|jugando|hice)\b/gi,
    pt: /\b(o|os|as|do|da|dos|das|que|em|um|uma|por|para|com|meu|minha|é|não|nao|mais|fiz|jogando|nível|nivel|joguei|você|voce)\b/gi,
    fr: /\b(le|la|les|des|du|de|et|un|une|pour|avec|mon|ma|est|pas|plus|niveau|niveaux|j'ai|c'est|qui|sur|ce|cette)\b/gi,
    de: /\b(der|die|das|und|ist|ein|eine|mit|mein|nicht|ich|auf|für|von|schwerste|zu|den)\b/gi,
    pl: /\b(i|w|z|na|jest|nie|się|sie|to|mój|moj|poziom|najtrudniejszy|jak|czy)\b/gi,
  };
  const sc = {};
  for (const [k, re] of Object.entries(STOP)) sc[k] = (s.match(re) || []).length;
  sc.en *= 0.8;
  if (/[ñ¿¡]/i.test(s)) sc.es += 3;
  if (/[ãõç]/i.test(s)) sc.pt += 3;
  if (/[ąęłśźż]/i.test(s)) sc.pl += 4;
  const [top, second] = Object.entries(sc).sort((a, b) => b[1] - a[1]);
  if (!top || top[1] < 3 || top[1] / (top[1] + (second?.[1] || 0)) < 0.6) return null;
  return top[0];
}

// One channel: last 50 uploads (titles, tags, views, length) → GD shares, type, language, upload status
async function checkChannel(ch, now) {
  const list = await yt(`playlistItems?part=snippet,contentDetails&maxResults=50&playlistId=UU${ch.id.slice(2)}`);
  const ids = (list.items || []).map((it) => it.contentDetails?.videoId).filter(Boolean);
  if (!ids.length) return { videos: 0 };
  const det = await yt(`videos?part=snippet,statistics,contentDetails&id=${ids.join(',')}&maxResults=50`);
  const vids = (det.items || []).map((v) => ({
    text: `${v.snippet?.title || ''} ${(v.snippet?.tags || []).join(' ')}`,
    title: v.snippet?.title || '', at: Date.parse(v.snippet?.publishedAt) || 0,
    views: parseInt(v.statistics?.viewCount) || 0, short: durSec(v.contentDetails?.duration) <= 180,
    lang: (v.snippet?.defaultAudioLanguage || '').toLowerCase().split('-')[0],
  })).sort((a, b) => b.at - a.at);
  const nameGD = /GD|Gd(?=[^a-z]|$)|geometry|gmd|dash/.test(ch.title) || /gd\b|geometry|gmd|dash/i.test(ch.handle || '') || /geometry\s*dash|\bgd\b/i.test(ch.description || '');
  const strong = vids.filter((v) => GD_STRONG.test(v.text)).length / vids.length;
  const weakOk = nameGD || strong >= 0.2;
  for (const v of vids) v.gd = GD_STRONG.test(v.text) || (weakOk && GD.test(v.text));
  const upShare = vids.filter((v) => v.gd).length / vids.length;
  // where the views come from, with each video capped at 3× the median so one viral video can't decide it
  const med = [...vids].map((v) => v.views).sort((a, b) => a - b)[Math.floor(vids.length / 2)] || 1;
  const w = (v) => Math.min(v.views, med * 3);
  const allW = vids.reduce((a, v) => a + w(v), 0) || 1;
  const gdW = vids.filter((v) => v.gd).reduce((a, v) => a + w(v), 0);
  const gdViews = gdW / allW;
  const shortsW = vids.filter((v) => v.gd && v.short).reduce((a, v) => a + w(v), 0);
  const type = gdW ? (shortsW / gdW > 0.5 ? 'shorts' : 'regular') : (vids.filter((v) => v.short).length > vids.length / 2 ? 'shorts' : 'regular');
  // language: what the creator set as the audio language, else the titles, else English
  const votes = {};
  for (const v of vids) if (v.lang && v.lang !== 'zxx' && v.lang !== 'und') votes[v.lang] = (votes[v.lang] || 0) + 1;
  const nVotes = Object.values(votes).reduce((a, b) => a + b, 0);
  const [aTop, aN] = Object.entries(votes).sort((a, b) => b[1] - a[1])[0] || [null, 0];
  let lang = 'en';
  if (aTop && aTop !== 'en' && nVotes >= 3 && aN / nVotes >= 0.6) lang = aTop;
  else { const tl = titleLang(vids.slice(0, 40).map((v) => v.title)); if (tl && tl !== 'en') lang = tl; }
  // uploading, from GD uploads: none in a year (or the newest ones aren't GD any more) → stopped
  const gdRec = vids.filter((v) => v.gd);
  const lastGD = gdRec[0] ? (now - gdRec[0].at) / DAY : Infinity;
  const last10 = vids.slice(0, 10);
  let uploading;
  if (last10.length >= 5 && (now - vids[0].at) / DAY <= 365 && last10.filter((v) => v.gd).length / last10.length < 0.3) uploading = 'no';
  else if (lastGD > 365) uploading = 'no';
  else if (lastGD <= 60 && gdRec.filter((v) => (now - v.at) / DAY <= 120).length >= 3) uploading = 'yes';
  else uploading = 'rare';
  return {
    videos: vids.length, gdViews, gdUploads: upShare, nameGD, type, uploading,
    language: langName(lang),
    sample: gdRec.slice(0, 3).map((v) => v.title.slice(0, 90)),
    nonGd: vids.filter((v) => !v.gd).sort((a, b) => b.views - a.views).slice(0, 2).map((v) => v.title.slice(0, 90)),
  };
}
const looksGD = (r) => r.videos >= 3 && ((r.gdViews >= 0.5 && r.gdUploads >= 0.4) || (r.nameGD && r.gdUploads >= 0.5 && r.gdViews >= 0.3));

// The newest videos of a tracked channel, as the nightly update stored them (v/<channel id>.json): [id, title, date, views, seconds]
const profileOf = (id) => { try { return JSON.parse(fs.readFileSync(path.join(path.dirname(OUT), '../v', id + '.json'), 'utf8')); } catch { return {}; } };
// Those have titles only, no tags, so just the words that say it clearly
const aboutGame = (title) => /geometry\s*-?\s*dash|geometrydash|геометри|ジオメトリ|지오메트리|지메|#gd\b|\bgd\b|gdps|\bdemons?\b|100\s?%/i.test(title);
// Somebody set this creator to Inactive by hand, and nothing looks at that again. Are at least half of their newest videos about the
// game, and half of the ones from the last 90 days? → what the owner's Review says about it, else null
function backAgain(c, now) {
  const vids = (profileOf(c.channelId).videos || []).filter((v) => typeof v?.[1] === 'string'), ours = vids.filter((v) => aboutGame(v[1]));
  const recent = (list) => list.filter((v) => now - v[2] < 90 * DAY).length;
  if (!recent(ours) || ours.length < vids.length / 2 || recent(ours) < recent(vids) / 2) return null;
  return { channelId: c.channelId, name: c.name, count: ours.length, of: vids.length, title: ours[0][1].slice(0, 90), at: ours[0][2] };
}

// The label says Shorts or Longform. Do the stored videos say the other one? Only when it's clear: at least 8 of them, and four in five
// of the videos and of their views are up to 60 seconds (Shorts) or over 3 minutes (Longform). Streams are left out (isStream).
function otherType(c) {
  const all = (profileOf(c.channelId).videos || []).filter((v) => v?.[4] > 0), vids = all.filter((v) => !isStream({ t: String(v[1]), dur: v[4] }));
  if (vids.length < 8) return null;
  const from = c.type === 'shorts' ? 'shorts' : 'regular', to = from === 'shorts' ? 'regular' : 'shorts', views = (list) => list.reduce((n, v) => n + (v[3] || 0), 0);
  const fit = vids.filter((v) => (to === 'shorts' ? v[4] <= 60 : v[4] > 180));
  if (fit.length < vids.length * 0.8 || views(fit) < views(vids) * 0.8) return null;
  return { channelId: c.channelId, name: c.name, field: 'type', from, to, why: `${fit.length} of ${vids.length} videos are ${to === 'shorts' ? 'up to 60 seconds' : 'over 3 minutes'}${vids.length < all.length ? ' (streams not counted)' : ''}.` };
}

// The weekly search: popular GD videos of the last 7 days, in the languages GD YouTube is big in
const SEARCHES = [
  ['geometry dash', ''], ['geometry dash shorts', ''], ['geometry dash extreme demon', ''], ['geometry dash level', ''],
  ['geometry dash 2.2', ''], ['gd demon', ''], ['geometry dash español', 'es'], ['geometry dash nivel', 'es'],
  ['geometry dash português', 'pt'], ['geometry dash français', 'fr'], ['geometry dash deutsch', 'de'],
  ['geometry dash polski', 'pl'], ['геометри даш', 'ru'], ['지오메트리 대시', 'ko'], ['ジオメトリーダッシュ', 'ja'],
];

async function main() {
  const now = Date.now();
  const sa = process.env.FIREBASE_SERVICE_ACCOUNT ? JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT) : null;
  if (!sa && !DRY_RUN) throw new Error('FIREBASE_SERVICE_ACCOUNT is not set');
  const auth = sa ? { Authorization: 'Bearer ' + (await getAccessToken(sa)) } : {};

  const doc = await (await fetch(`${ROOT}/tracker/data`, { headers: auth })).json();
  const creators = fromFs(doc.fields?.creators) || [];
  if (creators.length < 50) throw new Error('creator list looks empty — stopping');
  const tracked = new Set(creators.map((c) => c.channelId).filter(Boolean));
  const trackedHandles = new Set(creators.map((c) => (/@([^/?#]+)/.exec(c.url || '') || [])[1]).filter(Boolean).map((h) => { try { return decodeURIComponent(h).toLowerCase(); } catch { return h.toLowerCase(); } }));
  const dismissed = new Set(fromFs(doc.fields?.reviewDismissed) || []);
  try { for (const id of JSON.parse(fs.readFileSync(path.join(path.dirname(OUT), 'removed.json'), 'utf8'))) dismissed.add(id); } catch {}      // channels the owner removed before 25 Dec 2026

  const prev = (() => { try { return JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch { return { candidates: [] }; } })();
  const keep = new Map();
  for (const c of prev.candidates || []) {
    const key = c.channelId || c.key;
    if (!key || tracked.has(key) || dismissed.has(key)) continue;          // (without a channelId the key can still be one: see cantAdd)
    keep.set(key, c);
  }

  // 1. visitor suggestions. One is only deleted (at the very end) once it was dealt with: the channel was checked, is tracked or
  //    was dismissed already, or stands in the review list with the reason why not. If YouTube doesn't answer or tonight's limit
  //    is reached, it stays for the next night. After 14 days it goes to the review list unchecked, so nothing piles up.
  const toCheck = new Map();      // channelId → { source, note, foundAt, from: the suggestions it came from }
  const open = new Map();         // suggestions not dealt with yet: document name → { name, at, url, note }
  const done = [];
  const urlKey = (s) => 'url:' + String(s.url || '').slice(0, 200);
  const dealtWith = (s) => { open.delete(s.name); done.push(s.name); };
  const cantAdd = (s, problem, key = urlKey(s), url = s.url) => {
    if (!dismissed.has(key) && !keep.get(key)?.channelId) keep.set(key, { key, channelId: null, url, name: url, source: 'visitor', note: s.note || keep.get(key)?.note || '', foundAt: s.at, problem });
    dealtWith(s);
  };
  const NOT_FOUND = "couldn't find this channel on YouTube";
  let sugg = { documents: [] };
  if (sa) sugg = await (await fetch(`${SUGGESTIONS}?pageSize=300`, { headers: auth })).json();
  for (const d of sugg.documents || []) {
    // anyone can send one, so only the two texts the site's form has are taken from it
    const text = (k, max) => { const v = d.fields?.[k]?.stringValue; return typeof v === 'string' ? v.trim().slice(0, max) : ''; };
    const s = { url: text('url', 200), note: text('note', 300), name: d.name, at: d.createTime };
    if (!s.url) { done.push(s.name); continue; }          // not from the form: nothing to check
    open.set(s.name, s);
    let id = null;
    try { id = await channelFromUrl(s.url); } catch (e) { if (e.fatal) throw e; continue; }
    if (!id) { cantAdd(s, NOT_FOUND); continue; }
    if (tracked.has(id) || dismissed.has(id)) { dealtWith(s); continue; }
    const had = toCheck.get(id) || keep.get(id), old = OLD_LINK.exec(s.url);
    const note = [s.note, old && `suggested as youtube.com/c/${old[1]}`].filter(Boolean).join(' · ');
    toCheck.set(id, { source: 'visitor', note: note || had?.note || '', foundAt: had?.foundAt || s.at, from: [...(had?.from || []), s] });
  }
  console.log(`Visitor suggestions: ${open.size + done.length}`);

  // 2. weekly YouTube search (also re-checks the channels still waiting for review)
  const lastSearch = Date.parse(prev.lastSearchAt || 0) || 0;
  let doSearch = process.env.SEARCH === '1' || now - lastSearch > 6.5 * DAY;
  if (doSearch) {
    use = 'found';
    const after = new Date(now - 7 * DAY).toISOString();
    for (const [q, lang] of SEARCHES) {
      try {
        const j = await yt(`search?part=snippet&type=video&maxResults=50&order=viewCount&publishedAfter=${after}&q=${encodeURIComponent(q)}${lang ? '&relevanceLanguage=' + lang : ''}`);
        for (const it of j.items || []) {
          const id = it.snippet?.channelId;
          if (id && !tracked.has(id) && !dismissed.has(id) && !toCheck.has(id)) toCheck.set(id, { source: 'search', foundAt: new Date(now).toISOString() });
        }
      } catch (e) {
        // (the searches have a limit of their own: the rest goes on, and the search gets another try tomorrow)
        if (e.fatal) { console.log("::warning::YouTube's searches for today are used up, so the weekly search for new channels isn't complete"); doSearch = false; break; }
        console.log(`Search "${q}" failed: ${e.message}`);
      }
      await sleep(200);
    }
    for (const [key, c] of keep) if (c.channelId && !toCheck.has(c.channelId)) toCheck.set(c.channelId, { source: c.source, note: c.note, foundAt: c.foundAt });
    console.log(`Search found ${toCheck.size} channels to look at`);
  }

  // 3. channel stats, then a closer look at the ones big enough
  const idList = [...toCheck.keys()];
  const info = new Map();
  for (let i = 0; i < idList.length; i += 50) {
    const j = await yt(`channels?part=snippet,statistics&id=${idList.slice(i, i + 50).join(',')}&maxResults=50`);
    for (const it of j.items || []) info.set(it.id, it);
    await sleep(120);
  }
  for (const [id, { from = [] }] of toCheck) {          // suggested, but there's nothing to check
    const it = info.get(id);
    for (const s of from) {
      if (!it) cantAdd(s, NOT_FOUND);
      else if (it.statistics?.hiddenSubscriberCount) cantAdd(s, `"${it.snippet?.title || 'this channel'}" hides its subscriber count, so it can't be ranked`, id, `https://www.youtube.com/channel/${id}`);
    }
  }
  const suggested = (x) => (x.meta.from ? 1 : 0);       // new suggestions first, and of those the ones waiting longest
  const queue = idList
    .map((id) => ({ id, it: info.get(id), meta: toCheck.get(id) }))
    .filter((x) => x.it && !(x.it.statistics?.hiddenSubscriberCount))
    .filter((x) => x.meta.source === 'visitor' || (parseInt(x.it.statistics?.subscriberCount) || 0) >= MIN_SUBS)
    .sort((a, b) => suggested(b) - suggested(a) || (suggested(a) && Date.parse(a.meta.foundAt) - Date.parse(b.meta.foundAt))
      || (b.meta.source === 'visitor') - (a.meta.source === 'visitor') || (parseInt(b.it.statistics.subscriberCount) || 0) - (parseInt(a.it.statistics.subscriberCount) || 0))
    .slice(0, MAX_CHECKS);
  let added = 0, rejected = 0;
  for (const { id, it, meta } of queue) {
    const ch = { id, title: it.snippet?.title || '', handle: it.snippet?.customUrl || '', description: it.snippet?.description || '' };
    let r; use = meta.source === 'visitor' ? 'suggested' : 'found';
    try { r = await checkChannel(ch, now); } catch (e) { if (e.fatal) throw e; continue; }
    for (const s of meta.from || []) { keep.delete(urlKey(s)); dealtWith(s); }
    const subs = parseInt(it.statistics?.subscriberCount) || 0;
    const gd = looksGD(r);
    if (!gd && meta.source !== 'visitor') { keep.delete(id); rejected++; continue; }
    const handle = ch.handle && ch.handle.startsWith('@') ? ch.handle : ch.handle ? '@' + ch.handle : '';
    keep.set(id, {
      channelId: id, name: ch.title, url: handle ? `https://www.youtube.com/${handle}` : `https://www.youtube.com/channel/${id}`,
      subs, views: parseInt(it.statistics?.viewCount) || 0, videoCount: parseInt(it.statistics?.videoCount) || 0,
      avatar: packAvatar(it.snippet?.thumbnails?.medium?.url || it.snippet?.thumbnails?.default?.url || ''),
      type: r.type || 'regular', language: r.language || 'English', uploading: r.uploading || 'rare',
      gdViews: Math.round((r.gdViews || 0) * 100), gdUploads: Math.round((r.gdUploads || 0) * 100), looksGD: gd,
      sample: r.sample || [], nonGd: r.nonGd || [], source: meta.source, note: meta.note || '',
      foundAt: meta.foundAt || new Date(now).toISOString(), checkedAt: new Date(now).toISOString(),
    });
    added++;
  }
  console.log(`Checked ${added + rejected}: ${added} waiting for review, ${rejected} not GD enough. ~${units} quota units.`);

  for (const s of [...open.values()]) if (now - Date.parse(s.at) > 14 * DAY) cantAdd(s, "couldn't be checked for 14 days");
  if (open.size) console.log(`${open.size} suggestions couldn't be checked tonight and stay for the next night`);

  // (YouTube's numbers aren't kept for more than 30 days: one that couldn't be checked again for that long leaves the list)
  const fresh = (x) => !x.checkedAt || now - Date.parse(x.checkedAt) < 30 * DAY;
  const candidates = [...keep.values()].filter((c) => !tracked.has(c.channelId || c.key) && fresh(c)).sort((a, b) => (b.subs || 0) - (a.subs || 0));
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify({ updatedAt: new Date(now).toISOString(), lastSearchAt: doSearch ? new Date(now).toISOString() : prev.lastSearchAt || null, candidates }) + '\n');
  console.log(`Wrote ${candidates.length} candidates to ${OUT}`);

  // 3. Drift check: are tracked channels still mostly GD? A different 1/30 of them every night, so each
  //    channel is looked at about once a month (~70 channels, ~140 quota units a night). Flagged ones show up
  //    in the owner's Review panel; "Keep" there adds drift:<channelId> to reviewDismissed.
  const DRIFT = path.join(path.dirname(OUT), 'drift.json');
  const driftPrev = (() => { try { return JSON.parse(fs.readFileSync(DRIFT, 'utf8')); } catch { return { flagged: [] }; } })();
  const bucket = (id) => [...id].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) % 9973, 7) % 30;
  const todayBucket = Math.floor(now / DAY) % 30;
  const todays = creators.filter((c) => c.channelId && bucket(c.channelId) === todayBucket);
  const flagged = new Map((driftPrev.flagged || []).filter((x) => tracked.has(x.channelId) && !dismissed.has('drift:' + x.channelId)).map((x) => [x.channelId, x]));
  let driftChecked = 0; use = 'recheck';
  for (const c of todays) {
    let r;
    try { r = await checkChannel({ id: c.channelId, title: c.name || '', handle: (/@([^/?#]+)/.exec(c.url || '') || [])[1] || '', description: '' }, now); }
    catch (e) { if (e.fatal) throw e; continue; }
    driftChecked++;
    flagged.delete(c.channelId);
    if (dismissed.has('drift:' + c.channelId) || !r.videos || r.videos < 10) continue;
    // only channels that are clearly not GD now: under 35% of recent uploads AND of where the views come from
    if (!looksGD(r) && r.gdUploads < 0.35 && r.gdViews < 0.35) {
      flagged.set(c.channelId, { channelId: c.channelId, name: c.name, url: c.url, gdViews: Math.round(r.gdViews * 100), gdUploads: Math.round(r.gdUploads * 100),
        nonGd: r.nonGd || [], sample: r.sample || [], checkedAt: new Date(now).toISOString() });
    }
  }
  // …and the other way round: Inactive by hand, but making GD again. Every night anew, from the stored videos (no YouTube calls).
  // Not the flagged ones: there most of the last 50 videos are something else. "Keep" in Review adds back:<channelId> to reviewDismissed.
  const back = creators.filter((c) => c.channelId && c.uploading === 'no' && c.uploadingMode !== 'auto' && !flagged.has(c.channelId) && !dismissed.has('back:' + c.channelId)).map((c) => backAgain(c, now)).filter(Boolean);
  // Shorts / Longform labels the videos contradict, the same way. "Keep" adds type:<channelId>. The label itself is only changed by the owner.
  const types = creators.filter((c) => c.channelId && !dismissed.has('type:' + c.channelId)).map(otherType).filter(Boolean);
  fs.writeFileSync(DRIFT, JSON.stringify({ updatedAt: new Date(now).toISOString(), flagged: [...flagged.values()].filter(fresh), back, types }) + '\n');
  console.log(`Marked inactive, but making GD again: ${back.length}. Shorts / Longform labels that look wrong: ${types.length}`);
  console.log(`Drift check: ${driftChecked} tracked channels rechecked, ${flagged.size} flagged as maybe not GD any more`);

  // Who was looked at for the first list of a new tracker (scripts/import.mjs): after 30 days only that and the answer, no numbers
  try {
    const file = path.join(path.dirname(OUT), 'import-report.json'), r = JSON.parse(fs.readFileSync(file, 'utf8')), at = ['id', 'name', 'result'].map((k) => r.columns.indexOf(k));
    if (r.columns.length > 3 && now - Date.parse(r.at) > 29 * DAY) fs.writeFileSync(file, JSON.stringify({ ...r, columns: at.map((i) => r.columns[i]), rows: r.rows.map((x) => at.map((i) => x[i])) }) + '\n');
  } catch { /* this tracker has none */ }

  // 4. processed suggestions are now in the candidates file → remove them from Firestore
  if (DRY_RUN) return;
  if (HANDLED) fs.writeFileSync(HANDLED, JSON.stringify(done)); else await clear(done, auth);
}

// Only suggestions, and with the name in the request's body: in an address, some characters would make it point somewhere else
const isSuggestion = (name) => { const at = SUGGESTIONS.slice(SUGGESTIONS.indexOf('projects/')) + '/'; return typeof name === 'string' && name.startsWith(at) && name.length > at.length && !name.slice(at.length).includes('/'); };
async function clear(names, auth) {
  for (const name of names.filter(isSuggestion)) await fetch(`${ROOT}:commit`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ writes: [{ delete: name }] }) }).catch(() => {});
}
async function clearHandled() {
  if (!HANDLED || !fs.existsSync(HANDLED)) { console.log('No suggestions to clear'); return; }
  const names = JSON.parse(fs.readFileSync(HANDLED, 'utf8'));
  if (names.length) await clear(names, { Authorization: 'Bearer ' + (await getAccessToken(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT))) });
  console.log(`Cleared ${names.length} suggestions that were dealt with`);
}

(CLEAR ? clearHandled() : main()).then(() => saveUnits(path.dirname(OUT)), (e) => { console.error('FAILED:', e.message); saveUnits(path.dirname(OUT)); process.exit(1); });
