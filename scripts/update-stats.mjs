// Automatic stats updater for ChannelRanks: Geometry Dash.
// Runs every night (GitHub Actions). Never adds, removes or reorders creators.
//
// Where things live (since v1.6):
//   Firestore tracker/data      the creator LIST + settings (name, url, type, uploading, language, …)
//                               — small, so there's room for thousands of creators
//   backups/tracker-data.json   everything incl. stats (what the site shows), written here every night
//   backups/history.json        daily subs/views of the last 30 nights → 24h/7d/28d growth + graphs
//   backups/highlights.json     this week's top uploads + biggest single days
//   backups/quota.json          YouTube units used per night (scripts/units.mjs)
//   backups/auto-changes.json   names / upload statuses this job changed (shown to the owner on the site)
//   data/, v/                   smaller files only the website uses, made from the ones above (scripts/site-data.mjs)
//   c/                          one page per creator for search engines (scripts/creator-page.mjs)
//   most-subscribed-…/, es/, …  the lists with an address of their own (scripts/lists.mjs says which, scripts/list-pages.mjs makes them)
// Stats for a creator only stay in Firestore until the first nightly run after it was added.
//
// Nothing that came from YouTube is kept for more than 30 days without being read again (YouTube's Developer Policies,
// III.E.4.d): the history is 30 nights long, and the last numbers of a channel that's gone are deleted after that time.
//
// Automatic fields:
//   name       follows the channel's YouTube name, unless nameLocked is true (set on the site)
//   uploading  from real upload dates when uploadingMode is 'auto' (the default):
//              no upload for a year → 'no', 3+ uploads in 120 days and one in the last 60 → 'yes', else 'rare'
//
// Channels without an upload for over a year are read once a week instead of every night (canWait).
//
// Env vars:
//   FIREBASE_SERVICE_ACCOUNT  service-account JSON (required unless DRY_RUN=1)
//   YT_API_KEY                YouTube Data API key (GitHub secret, required)
//   FS_PROJECT                Firestore project id   (default gd-yt-tracker)
//   FS_DOC                    document path           (default tracker/data)
//   BACKUP_PATH               where to write a JSON copy of the result (optional)
//   SITE_HTML                 the site's index.html; its top 100 and links to the lists are rewritten, and data/, v/ and c/ are made next to it (optional)
//   ALLOW_REMOVAL=1           go on although over 10% of last night's channels are no longer on the list
//   DRY_RUN=1                 fetch + compute, but don't write to Firestore

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { CHANNEL_ID, isGone, esc, fmtN, fmtSubs, fmtG, ytLink, rankCreators, pageNames, writeCreatorPages, writeSitemap } from './creator-page.mjs';
import { writeListPages, listLinks } from './list-pages.mjs';
import { writeGame, GAME } from './game.mjs';
import { available, isStream, UPLOAD_GAMES, aboutTheGame } from './lists.mjs';
import { spend, refused, saveUnits } from './units.mjs';

const PROJECT = process.env.FS_PROJECT || 'gd-yt-tracker';
const DOC = process.env.FS_DOC || 'tracker/data';
const FS_URL = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents/${DOC}`;
const YT_KEY = process.env.YT_API_KEY;
if (!YT_KEY) { console.error('YT_API_KEY is not set (add it as a GitHub secret).'); process.exit(1); }
const YT = 'https://www.googleapis.com/youtube/v3';
const DRY_RUN = process.env.DRY_RUN === '1';
const MIN_CREATORS = 50; // refuse to touch a doc that looks empty/corrupted

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// fetch that tries again when the other side is briefly unavailable (3 times in all, at most a minute each)
async function steadyFetch(url, options) {
  for (let attempt = 1; ; attempt++) {
    let res = null, err = null;
    try { res = await fetch(url, { ...options, signal: AbortSignal.timeout(60000) }); } catch (e) { err = e; }
    if (res && res.status < 500 && res.status !== 429) return res;
    if (attempt === 3) { if (err) throw err; return res; }
    console.log(`${new URL(url).host} didn't answer properly (${err ? err.message : 'HTTP ' + res.status}), trying again`);
    await sleep(3000 * attempt);
  }
}

// ── Firestore value helpers ───────────────────────────────
function fromFs(v) {
  if (!v || 'nullValue' in v) return null;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('stringValue' in v) return v.stringValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromFs);
  if ('mapValue' in v) {
    const o = {};
    for (const [k, x] of Object.entries(v.mapValue.fields || {})) o[k] = fromFs(x);
    return o;
  }
  return null;
}
const intVal = (n) => (n == null ? { nullValue: null } : { integerValue: String(n) });
const strVal = (s) => ({ stringValue: s ?? '' });

// Space savers — the whole tracker lives in one Firestore document (1 MB limit).
// Avatars are stored as just the image path; the site and the static rows expand them again.
const AV_HOST = 'https://yt3.ggpht.com/', AV_TAIL = '-c-k-c0x00ffffff-no-rj';
const packAvatar = (u) => { const m = /^https:\/\/yt3\.(?:ggpht|googleusercontent)\.com\/([^=?#]+)=s\d+-c-k-c0x00ffffff-no-rj$/.exec(u || ''); return m ? m[1] : u; };
const avatarUrl = (u) => (!u ? '' : /^https?:/.test(u) ? u : AV_HOST + u + '=s240' + AV_TAIL);
// Fields that don't belong in the database: ones no longer used (growth comes from the history file now), and the current
// @handle, which is only in data/creators.json.
const DEAD_FIELDS = ['handle', 'prevSubscribers', 'prevTotalViews', 'prevFetchedAt', 'growth30', 'views30'];
// Stats: kept in the nightly backup file, not in Firestore (see the top of this file)
const STAT_KEYS = ['subscribers', 'totalViews', 'videoCount', 'fetchedAt', 'uploads1d', 'uploads7d', 'uploads28d', 'uploadsCapped',
  'uploads120d', 'lastUploadAt', 'medianViews', 'medianOf', 'uploadWeeks', 'movedOn', 'goneSince', 'goneChecks', 'addedAt', 'subGrowth1d', 'subGrowth7d', 'subGrowth28d', 'viewGrowth1d', 'viewGrowth7d', 'viewGrowth28d'];
const settingsOnly = (f) => {
  for (const k of [...STAT_KEYS, ...DEAD_FIELDS, 'avatar']) delete f[k];
  if (f.sbUrl && !f.sbUrl.stringValue) delete f.sbUrl;
};

// ── The owner saved from the site while this ran ──────────
// Their newest list, with tonight's work put on top. The owner always wins: an automatic change (name, upload status,
// channel id) is only made where that setting is still what it was when this run read it. Creators added in the
// meantime, or pointed at another channel, stay exactly as the site saved them until the next night, and deleted
// ones stay deleted. entries: everyone as this run read them, with tonight's changes and stats.
function ontoNewest(list, entries, makeEntry) {
  const byId = new Map(entries.map((e) => [e.c.id, e])), byChannel = new Map(), used = new Set();
  for (const e of entries) if (e.id && !byChannel.has(e.id)) byChannel.set(e.id, e);
  return list.map((raw) => {
    const newest = makeEntry(raw), { f, c } = newest, mine = byId.get(c.id);
    // the same creator: the same channel, or (before it has a channel id) the same number and link
    const e = mine && (c.channelId ? c.channelId === mine.id : c.url === mine.c.url) ? mine : byChannel.get(c.channelId);
    if (!e || used.has(e) || (!e.profile && (c.fetchedAt || 0) > (e.st.fetchedAt || 0))) return { ...newest, id: c.channelId || null, later: true };
    used.add(e);
    const asRead = (k) => (c[k] ?? null) === (e.c[k] ?? null), text = (k) => e.f[k]?.stringValue ?? null;
    if (e.id) f.channelId = strVal(e.id);
    if (text('name') !== (e.c.name ?? null) && asRead('name') && asRead('nameLocked')) f.name = e.f.name;
    if (asRead('uploading') && asRead('uploadingMode')) for (const k of ['uploading', 'uploadingMode']) if (text(k) !== (e.c[k] ?? null)) f[k] = e.f[k];
    settingsOnly(f);
    const st = { ...e.st };
    // growth the owner reset just now (✕) stays reset
    for (const [key, growth] of [['subGrowthResetDay', 'subGrowth'], ['viewGrowthResetDay', 'viewGrowth']]) {
      if (c[key] && !asRead(key)) for (const n of WINDOWS) st[`${growth}${n}d`] = null;
    }
    return { ...e, raw, f, c, st };
  });
}

// ── Profile extras (v/<channel id>.json) ──────────────────
// Banner, @handle, when the channel was made, its recent videos and its own history (graphs). One small file per
// creator so the site only downloads it when someone opens that creator. Channels not read tonight keep last
// night's details; the history is tonight's for everyone. Returns a Map of channel id → what's in the file.
function writeProfiles(dir, entries, now, histories, lines) {
  fs.mkdirSync(dir, { recursive: true });
  const keep = new Set(), profiles = new Map(); let written = 0;
  for (const e of entries) {
    if (!e.id || !CHANNEL_ID.test(e.id)) continue;
    keep.add(e.id + '.json');
    const file = path.join(dir, e.id + '.json');
    if (e.later && !fs.existsSync(file)) continue;   // added while this ran: nothing is known about its videos yet
    const old = e.forget ? {} : readJson(file, {});
    const before = (Array.isArray(old.videos) ? old.videos : []).filter((v) => v?.[0] && !neverStarted({ at: v[2], views: v[3], dur: v[4] }, now));
    const p = e.profile || {}, fresh = now - (old.videosAt || 0) < 25 * 864e5;      // (videos that couldn't be read again for weeks aren't shown any more)
    const stay = fresh ? before.filter((v) => e.missed?.includes(v[0])) : [];
    const out = {
      createdAt: p.createdAt ?? old.createdAt ?? null,
      handle: p.handle ?? old.handle ?? null,
      banner: e.profile ? p.banner : old.banner ?? null,
      // [video id, title, published (ms), views, length (s)], newest first, up to 15
      videos: e.videos
        ? [...new Map(e.videos.map((v) => [v.v, v])).values()].filter((v) => v.at).map((v) => [v.v, v.t.slice(0, 120), v.at, v.views, v.dur ?? null])
          .concat(stay).sort((a, b) => b[2] - a[2]).slice(0, 15)
        : fresh ? before : [],
      videosAt: e.videos && !stay.length ? now : old.videosAt ?? null,
      history: histories?.get(e.id),   // left out if it couldn't be made: the site then uses the full history files
      c: lines?.get(e.id),             // their line of the list, always tonight's (or left out): a link to them opens with it
    };
    profiles.set(e.id, out);
    const json = JSON.stringify(out);
    if (json !== JSON.stringify(old)) { fs.writeFileSync(file, json); written++; }
  }
  let removed = 0;
  for (const f of fs.readdirSync(dir)) if (f.endsWith('.json') && !keep.has(f)) { fs.unlinkSync(path.join(dir, f)); removed++; }
  console.log(`Profile files: ${written} updated, ${removed} removed, ${keep.size} in total${histories ? '' : ', without history'}`);
  return profiles;
}

// ── Service-account auth (no dependencies) ────────────────
async function getAccessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/datastore',
    aud: sa.token_uri || 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  })}`;
  const sig = crypto.createSign('RSA-SHA256').update(unsigned).sign(sa.private_key, 'base64url');
  const res = await steadyFetch(sa.token_uri || 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${unsigned}.${sig}`,
    }),
  });
  const j = await res.json();
  if (!j.access_token) throw new Error('Could not get access token: ' + JSON.stringify(j));
  return j.access_token;
}

// ── YouTube helpers ───────────────────────────────────────
function parseUrl(url) {
  if (!url) return null;
  const u = url.replace(/\/+$/, '');
  const mh = u.match(/youtube\.com\/@([^/?#]+)/);
  if (mh) {
    let h = mh[1];
    try { h = decodeURIComponent(h); } catch {}
    return { type: 'handle', raw: h };
  }
  const mc = u.match(/youtube\.com\/channel\/(UC[^/?#]+)/);
  if (mc) return { type: 'channelId', raw: mc[1] };
  return null;
}

const USED_FOR = { channels: 'stats', playlistItems: 'uploads', videos: 'videos' };
async function ytGet(url) {
  const kind = USED_FOR[/\/v3\/(\w+)/.exec(url)[1]];
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      spend(kind);
      const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
      const j = await r.json();
      if (j.error) {
        const reason = j.error.errors?.[0]?.reason;
        if (reason === 'quotaExceeded') { refused(kind); throw Object.assign(new Error('YouTube quota exceeded'), { fatal: true }); }
        throw new Error(j.error.message);
      }
      return j;
    } catch (e) {
      if (e.fatal || attempt === 3) throw e;
      await sleep(1000 * attempt);
    }
  }
}

async function resolveHandle(handle) {
  const j = await ytGet(`${YT}/channels?part=id&forHandle=${encodeURIComponent(handle)}&key=${YT_KEY}`);
  return j.items?.[0]?.id || null;
}

async function fetchStats(ids) {
  const map = {};
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    // brandingSettings (the banner) rides along in the same call: the quota cost is per call, not per part
    const j = await ytGet(`${YT}/channels?part=statistics,snippet,brandingSettings&id=${chunk.join(',')}&maxResults=50&key=${YT_KEY}`);
    for (const item of j.items || []) {
      // a channel can hide its subscriber count, and YouTube then says 0: that's "unknown" (the last known number stays)
      const hiddenSubs = !!item.statistics?.hiddenSubscriberCount, subs = hiddenSubs ? NaN : parseInt(item.statistics?.subscriberCount);
      const views = parseInt(item.statistics?.viewCount);
      const vids = parseInt(item.statistics?.videoCount);
      map[item.id] = {
        subscribers: isNaN(subs) ? null : subs,
        totalViews: isNaN(views) ? null : views,
        videoCount: isNaN(vids) ? null : vids,
        hiddenSubs,
        avatar: item.snippet?.thumbnails?.medium?.url || item.snippet?.thumbnails?.default?.url || null,
        title: item.snippet?.title || null,
        // for the creator profile (v/<channel id>.json)
        profile: {
          createdAt: Date.parse(item.snippet?.publishedAt) || null,
          handle: item.snippet?.customUrl || null,
          banner: /^https:\/\/yt3\.(?:ggpht|googleusercontent)\.com\/[\w-]+$/.test(item.brandingSettings?.image?.bannerExternalUrl || '') ? item.brandingSettings.image.bannerExternalUrl : null,
        },
      };
    }
    await sleep(150);
  }
  return map;
}

// Count uploads in the last 1/7/28 days from the channel's "uploads" playlist.
// 1 quota unit per page of 50 videos; stops as soon as it reaches videos older than 28 days.
// Up to 1,000 recent videos. Pages are only read while the videos are still inside 28 days,
// so this only costs extra for channels that really upload that much (e.g. ~300/month).
const RECENT_PAGES = 20;
async function recentUploads(channelId, now) {
  const cutoff = now - 28 * 86400000;
  const weeksBack = now - 84 * 864e5;            // 12 weeks, for the uploads-per-week graph
  const vids = [];                               // [videoId, time], newest first
  const times = [], all = [], week = [];
  let pageToken = '', capped = false, complete = false;
  for (let page = 0; page < RECENT_PAGES; page++) {
    let j;
    try {
      j = await ytGet(`${YT}/playlistItems?part=contentDetails&maxResults=50&playlistId=UU${channelId.slice(2)}${pageToken ? '&pageToken=' + pageToken : ''}&key=${YT_KEY}`);
    } catch (e) {
      if (e.fatal) throw e;
      if (/cannot be found|not found/i.test(e.message)) { complete = true; break; } // no uploads playlist = no videos
      throw e;
    }
    const items = j.items || [];
    for (const it of items) {
      const t = Date.parse(it.contentDetails?.videoPublishedAt);
      if (isNaN(t)) continue;
      all.push(t);
      if (it.contentDetails?.videoId) vids.push([it.contentDetails.videoId, t]);
      if (t >= cutoff) times.push(t);
      if (t >= now - 7 * 864e5 && it.contentDetails?.videoId) week.push(it.contentDetails.videoId);
    }
    const oldest = Date.parse(items[items.length - 1]?.contentDetails?.videoPublishedAt);
    if (!j.nextPageToken) complete = true;
    if (!j.nextPageToken || isNaN(oldest) || oldest < weeksBack) break;
    pageToken = j.nextPageToken;
    if (page === RECENT_PAGES - 1) capped = true;
  }
  const within = (days) => times.filter((t) => t >= now - days * 86400000).length;
  return {
    uploads1d: within(1), uploads7d: within(7), uploads28d: within(28), uploadsCapped: capped,
    // the first page alone (50 videos) is enough for these: 3+ in 120 days and the newest upload
    uploads120d: all.filter((t) => t >= now - 120 * 864e5).length,
    lastUploadAt: all.length ? Math.max(...all) : null,
    weekIds: week,
    // upload days (Pacific), and how far back that list is complete, for the view-count clean-up
    uploadDays: [...new Set(all.map(pacificDay))],
    uploadsKnownSince: complete || !all.length ? '0000-00-00' : pacificDay(Math.min(...all)),
    // uploads in each of the last 12 weeks (index 0 = this week); null where the list didn't reach back that far
    uploadWeeks: Array.from({ length: 12 }, (_, k) => {
      const end = now - k * 7 * 864e5, start = end - 7 * 864e5;
      if (!complete && all.length && Math.min(...all) > start) return null;
      return all.filter((t) => t > start && t <= end).length;
    }),
    // the 10 newest uploads that are 2+ days old (fresh videos haven't had time to get views), last 6 months
    medianIds: vids.filter(([, t]) => t <= now - 2 * 864e5 && t >= now - 180 * 864e5).slice(0, 10).map(([id]) => id),
    // the 5 newest, however old: what a channel that rarely uploads shows on its own page
    lastIds: [...vids].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([id]) => id),
    listed: vids.sort((a, b) => b[1] - a[1]), complete,
  };
}

// A stream that was planned but never started has no length and no views. YouTube lists it as an upload, which it isn't.
// (After a day: one that's on right now, or a video that has just come out, stays.)
const neverStarted = (v, now) => !(v.dur > 0) && !v.views && v.at < now - 864e5;
// Takes those (empty: their ids) out of the numbers that recentUploads counted
function withoutEmpty(st, { listed, complete, old }, empty, now) {
  for (const [id, t] of listed) {
    if (!empty.has(id)) continue;
    const days = (now - t) / 864e5, week = Math.floor(days / 7);
    for (const n of [7, 28, 120]) if (days <= n && st[`uploads${n}d`]) st[`uploads${n}d`]--;
    if (st.uploadWeeks?.[week]) st.uploadWeeks[week]--;
  }
  const first = listed.find(([id]) => !empty.has(id));
  st.lastUploadAt = first ? first[1] : complete ? null : old ?? st.lastUploadAt;
}

// Which of the uploads are streams that never started is only known when their details were read. A night on which that failed keeps
// what was known before (e.uploads.was) instead of counting all of them again. st.uploadsFrom: the last night it did work.
// nights: how long that's better than tonight's own count. Returns whether the old numbers were put back.
const FROM_UPLOADS = ['uploads1d', 'uploads7d', 'uploads28d', 'uploadsCapped', 'uploads120d', 'uploadWeeks', 'lastUploadAt', 'medianViews', 'medianOf'];
function keepUploads({ st, uploads }, nights, now) {
  st.uploadsFrom = uploads.from;
  if (now - uploads.from >= nights * 864e5 - 12 * 36e5) return false;
  for (const k of FROM_UPLOADS) st[k] = uploads.was[k];
  return true;
}

// 'yes' / 'rare' / 'no' from upload dates (used when a creator's uploadingMode is 'auto')
function autoUploading(r, now) {
  if (!r || r.lastUploadAt == null) return 'no';
  const age = (now - r.lastUploadAt) / 864e5;
  if (age > 365) return 'no';
  if (age <= 60 && r.uploads120d >= 3) return 'yes';
  return 'rare';
}

// Channels that haven't uploaded for over a year are read once a week: each on its own night of the week, so that 7 and 28
// days of growth go exactly from one reading to another, or as soon as a week has gone by (when that night was missed).
// In between their last numbers stay, there's no 24h growth and nothing of them goes into the history.
// Read every night all the same: a channel whose status still has to become 'no', one YouTube couldn't find last time,
// and one that hides its subscribers (how long the last known number may stay is counted in nights).
const weekNight = (id) => [...id].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) % 9973, 7) % 7;
function canWait({ id, c, st }, now) {
  if (!id || !st.fetchedAt || !st.lastUploadAt || now - st.lastUploadAt <= 365 * 864e5 || st.goneSince || st.hiddenSince) return false;
  if (c.uploading !== 'no' && c.uploadingMode !== 'manual') return false;
  const night = (t) => Date.parse(pacificDay(t)) / 864e5, since = night(now) - night(st.fetchedAt);
  return since < 1 || (since < 7 && night(now) % 7 !== weekNight(id));
}

// ISO 8601 duration → seconds (PT1M5S → 65)
const durSec = (d) => { const m = /P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(d || ''); return m ? ((+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0)) : null; };
async function videoDetails(ids) {
  const out = [];
  for (let i = 0; i < ids.length; i += 50) {
    const j = await ytGet(`${YT}/videos?part=snippet,statistics,contentDetails,liveStreamingDetails&id=${ids.slice(i, i + 50).join(',')}&maxResults=50&key=${YT_KEY}`);
    for (const v of j.items || []) {
      // (an answer with parts missing says nothing about the video, so it wasn't read)
      if (!v.snippet || !v.statistics || (!v.contentDetails && parseInt(v.statistics.viewCount) > 0)) continue;
      out.push({ v: v.id, c: v.snippet?.channelId, t: v.snippet?.title || '', at: Date.parse(v.snippet?.publishedAt) || null,
        views: parseInt(v.statistics?.viewCount) || 0, dur: durSec(v.contentDetails?.duration), live: !!v.liveStreamingDetails });
    }
    await sleep(80);
  }
  // (a few can be gone, but not most of them. With only a handful that does happen)
  if (ids.length >= 20 && out.length < ids.length / 2) throw new Error(`YouTube only gave ${out.length} of ${ids.length} videos`);
  return out;
}

// ── Daily history → 24h / 7d / 28d growth ─────────────────
// history.json = { days: { "YYYY-MM-DD" (Pacific): { channelId: [subscribers, views] } }, at: { "YYYY-MM-DD": when that was read (ms) } }
// Kept in the repo (not Firestore: 30 days × 900 channels would blow Firestore's 1 MB doc limit).
// 30 nights, tonight's included: a night's numbers are deleted when they're 30 days old, and that's as long as they may be kept.
const HISTORY_DAYS = 29;
const OLDEST = HISTORY_DAYS * 864e5;                        // for everything else that couldn't be read again
const WINDOWS = [1, 7, 28];
const pacificDay = (t) => new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
const shiftDay = (day, n) => new Date(Date.parse(day + 'T00:00:00Z') - n * 864e5).toISOString().slice(0, 10);

function loadHistory(file, backupPath) {
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  // First run: rebuild the past from earlier commits of the daily backup file
  const history = { days: {} };
  try {
    const log = execSync(`git log --reverse --format=%H -- "${backupPath}"`, { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
    for (const hash of log) {                                   // oldest first → keep the first snapshot of each day
      const snap = JSON.parse(execSync(`git show ${hash}:"${backupPath}"`, { encoding: 'utf8', maxBuffer: 64e6 }));
      const day = pacificDay(snap.updatedAt);
      if (history.days[day]) continue;
      history.days[day] = {};
      for (const c of snap.creators || []) {
        if (c.channelId && c.subscribers != null) history.days[day][c.channelId] = [c.subscribers, c.totalViews ?? null];
      }
    }
    console.log(`Seeded history from ${Object.keys(history.days).length} day(s) of git backups`);
  } catch (e) {
    console.log('No git history to seed from:', e.message.split('\n')[0]);
  }
  return history;
}

// ── Cleaning up view counts ──
// A channel's total views drop when it unlists or deletes videos, and jump when it makes them public again.
// Neither is real growth. Going through the daily history for one channel:
//  • a drop day counts as a typical day for that channel (the median of its normal days), and the views
//    taken away are remembered;
//  • a big one-day jump (3× a typical day and 10K+) has the remembered views taken off it first, but never the views
//    its recent videos got that day (videoGain): those are real;
//  • a very big one-day jump (8× typical, 50K+) on a day with no upload in the 4 days before, that falls back
//    the next day, is videos being made public again: only a typical day counts (or what its recent videos got).
// A video going viral ramps up over several days, so it isn't caught by the last rule.
// before = what this returned last night. Only for days that are still in the history; and there, a day on which videos
// came back stays corrected when the day they were hidden is too long ago to see.
// gained = { day: views the recent videos got }, where that's known.
// weekly: this channel may be read once a week, so it's the gain since its last reading that's looked at, however many
// nights that is (compared with as many typical days). For the others the same goes for a gap of up to 4 days after missed nights.
// Returns { day: [shownGain, rawGain, kind] } for the days that were changed.
function viewFixes(days, vals, uploadDays, knownSince, before = {}, gained = {}, weekly = false) {
  if (weekly) { const own = vals.map((v, k) => k).filter((k) => vals[k] != null); days = own.map((k) => days[k]); vals = own.map((k) => vals[k]); }
  const raw = [], nights = [];
  for (let k = 1; k < days.length; k++) {
    const a = vals[k - 1], b = vals[k];
    nights.push((Date.parse(days[k]) - Date.parse(days[k - 1])) / 864e5);
    raw.push(a != null && b != null && (nights[k - 1] <= 4 || weekly) ? b - a : null);
  }
  const fixes = {};
  const pos = raw.map((g, k) => (g == null || (nights[k] > 1 && !weekly) ? null : g / nights[k])).filter((g) => g != null && g >= 0).sort((x, y) => x - y);
  if (!pos.length) return fixes;
  const typical = pos[Math.floor(pos.length / 2)];
  let hidden = 0;
  raw.forEach((g, k) => {
    if (g == null) return;
    const day = days[k + 1], med = Math.round(typical * nights[k]);
    if (g < 0) { hidden += med - g; fixes[day] = [med, g, 'drop']; return; }
    if (g <= Math.max(3 * med, 10000)) return;
    const most = Math.max(0, g - Math.max(med, gained[day] || 0));     // (what can be videos made public again)
    let back = Math.min(most, hidden), kind = 'back';
    const next = raw[k + 1], was = before[day];
    const quiet = day > knownSince ? ![0, 1, 2, 3, 4].some((n) => uploadDays.has(shiftDay(day, n))) : was?.[2] === 'relist';
    const sure = weekly || (nights[k] === 1 && nights[k + 1] === 1);        // (whether a jump fell back the next day can't be told across a missed night)
    if (quiet && sure && g > Math.max(8 * med, 50000) && next != null && next < 3 * Math.round(typical * nights[k + 1]) + 1000) { back = most; kind = 'relist'; }
    else if (was?.[2] === 'back') back = Math.max(back, Math.min(most, was[1] - was[0]));
    if (back > 0) { hidden = Math.max(0, hidden - back); fixes[day] = [g - back, g, kind]; }
  });
  return fixes;
}

// The views a channel's recent videos got since last night. videos: tonight's · old: last night's v/<channel id>.json.
// One that came out since then counts in full. An older one that wasn't there last night was made public again: not counted.
function videoGain(videos, old, today) {
  if (!videos || !Array.isArray(old?.videos) || !old.videosAt || pacificDay(old.videosAt) !== shiftDay(today, 1)) return 0;
  const was = new Map(old.videos.map((v) => [v[0], v[3]]));
  return Math.max(0, [...new Map(videos.map((v) => [v.v, v])).values()].reduce((sum, v) => sum + (was.has(v.v) ? v.views - was.get(v.v) : v.at > old.videosAt ? v.views : 0), 0));
}

// Snapshot from exactly N days ago, or the closest one up to 3 days older than that.
function snapshotFor(history, today, n) {
  for (let extra = 0; extra <= 3; extra++) {
    const day = shiftDay(today, n + extra);
    if (history.days[day]) return { day, snap: history.days[day] };
  }
  return null;
}

// ── index.html: top 100, tiles and top movers ─────────────
// The page as it arrives (search engines read this, and visitors see it until the script has the list) shows the
// same rows and numbers the script draws a moment later, so nothing changes on screen when it takes over. Keep
// these in step with rowHtml and renderTable (js/list.js), renderKpis and renderMovers (js/overview.js).
function tier(n, scale = 1) {
  if (n == null) return 't-none';
  if (n < 0) return 't-neg';
  if (n === 0) return 't-zero';
  for (const [min, cls] of [[10000, 't-mega'], [5000, 't-100k'], [1000, 't-big'], [500, 't-good'], [100, 't-small']]) if (n >= min * scale) return cls;
  return 't-none';
}
const LANG = { english: 'EN', spanish: 'ES', russian: 'RU', vietnamese: 'VI', german: 'DE', polish: 'PL', french: 'FR', japanese: 'JA', portuguese: 'PT', korean: 'KO', indonesian: 'ID', finnish: 'FI', italian: 'IT', turkish: 'TR', arabic: 'AR' };
const UPL = { yes: 'Active', rare: 'Rarely', no: 'Inactive' };
// pic: only what a first screen shows gets its picture in the page itself. The others would share a phone's line with the
// scripts and the list, and js/list.js puts them all in as soon as the list is there.
function avatarHtml(c, pic = true) {
  const letter = esc(([...(c.name || '?')][0] || '?').toUpperCase());   // [...] so an emoji isn't cut in half
  return pic && c.avatar
    ? `<img class="av" src="${esc(avatarUrl(c.avatar).replace(/=s\d+-(.*)$/, '=s88-$1-l80'))}" alt="" loading="lazy" decoding="async" width="40" height="40" referrerpolicy="no-referrer" data-initial="${letter}">`
    : `<span class="av-ph">${letter}</span>`;
}
const pageLink = (c, names) => (names.has(c.channelId) ? 'c/' + names.get(c.channelId) : ytLink(c) || '#');
// Places moved in the last 24h, only among creators with a 24h number, so newly added channels don't make everyone else
// look like they dropped. The site counts among everyone (computeRankDeltas in js/data.js): for the top 100 that's the same.
function rankMoves(creators) {
  const had = creators.filter((c) => c.subscribers != null && c.subGrowth1d != null);
  const order = (subs, views) => [...had].sort((a, b) => subs(b) - subs(a) || views(b) - views(a) || a.id - b.id);
  const now = new Map(order((c) => c.subscribers, (c) => c.totalViews || 0).map((c, i) => [c, i]));
  const before = order((c) => c.subscribers - c.subGrowth1d, (c) => (c.totalViews || 0) - (c.viewGrowth1d || 0));
  return new Map(before.map((c, i) => [c, i - now.get(c)]));
}
function staticRow(c, rank, move, names) {
  const lang = (c.language || 'English').trim().toLowerCase();
  // the per-period value is always written now; null means "—" (e.g. after a growth reset), so no fallback
  const pill = (d, scale) => `<span class="pill ${tier(d, scale)}">${fmtG(d)}</span>`;
  const num = (cls, v, text) => `<span class="${cls}${v == null ? ' dim' : ''}">${text}</span>`;
  const moved = move ? `<span class="rk-d ${move > 0 ? 'up' : 'down'}" title="${move > 0 ? 'Up' : 'Down'} ${Math.abs(move)} place${Math.abs(move) === 1 ? '' : 's'} in the last 24h">${move > 0 ? '▲' : '▼'}${Math.abs(move)}</span>` : '';
  const tags = `<span class="tag ${c.type === 'shorts' ? 'shorts' : 'regular'}">${c.type === 'shorts' ? 'Shorts' : 'Longform'}</span>`
    + (lang !== 'english' && lang !== 'curator' ? `<span class="tag lang" title="${esc(c.language)}">${esc(LANG[lang] || lang.slice(0, 2).toUpperCase())}</span>` : '')
    + ((c.name || '').toLowerCase() === 'xtrapnation' ? '<span class="tag curator">Creator</span>' : '')
    + (isGone(c) ? '<span class="tag gone" title="YouTube can\'t find this channel (deleted, terminated or hidden). Stats are from before that.">Unavailable</span>' : '');
  return `<tr data-id="${c.id}"${isGone(c) ? ' class="is-gone"' : ''}>`
    + `<td class="c-rank"><span class="rank${rank <= 3 ? ' r' + rank : ''}">${rank}</span>${moved}</td>`
    + `<td class="c-name"><a class="ch" href="${esc(pageLink(c, names))}">${avatarHtml(c, rank <= 6)}<span class="ch-text"><span class="ch-name">${esc(c.name)}</span><span class="tags">${tags}</span></span></a></td>`
    + `<td class="c-key"><span class="key-val">${num('big', c.subscribers, fmtSubs(c.subscribers))}</span></td>`
    + `<td class="c-sub" data-label="Subscribers">${num('big', c.subscribers, fmtSubs(c.subscribers))}</td>`
    + `<td class="c-views" data-label="Views">${num('tnum', c.totalViews, fmtN(c.totalViews))}</td>`
    + `<td class="c-vpv" data-label="Views per video">${num('tnum', c.medianViews, fmtN(c.medianViews))}</td>`
    + `<td class="c-uploads" data-label="Total uploads">${num('tnum', c.videoCount, c.videoCount == null ? '—' : c.videoCount.toLocaleString('en-US'))}</td>`
    + `<td class="c-recent" data-label="Uploads 24h"><span class="recent-n${c.uploads1d ? '' : ' zero'}">${c.uploads1d ?? '—'}</span></td>`
    + `<td class="c-g1" data-label="Sub growth">${pill(c.subGrowth1d, 1)}</td>`
    + `<td class="c-g2" data-label="View growth">${pill(c.viewGrowth1d, 100)}</td>`
    + `<td class="c-upl" data-label="Uploading"><span class="status ${esc(c.uploading)}"><i></i>${c.uploading === 'no' && c.movedOn ? 'Moved on' : UPL[c.uploading] || '—'}</span></td>`
    + `</tr>`;
}
// Replace what's inside the element with this id. Leaves the page alone if it isn't there (or never closed).
function setInner(html, id, inner) {
  const open = new RegExp(`<([a-z][a-z0-9]*)\\b[^>]*\\sid="${id}"[^>]*>`).exec(html);
  if (!open) return html;
  const tags = new RegExp(`<(/?)${open[1]}\\b[^>]*>`, 'g'), from = tags.lastIndex = open.index + open[0].length;
  for (let depth = 1, t = tags.exec(html); t; t = tags.exec(html)) {
    depth += t[1] ? -1 : 1;
    if (!depth) return html.slice(0, from) + inner + html.slice(t.index);
  }
  return html;
}
function writeStaticTop(file, creators, names) {
  const html = fs.readFileSync(file, 'utf8');
  const start = html.indexOf('<!-- TOP100:START'), end = html.indexOf('<!-- TOP100:END -->');
  if (start < 0 || end < start) { console.log(`No TOP100 markers in ${file}, skipping static list`); return; }
  const startEnd = html.indexOf('-->', start) + 3;
  // START comment not closed before END: rewriting would duplicate the END marker, so leave the page alone
  if (startEnd > end) { console.log(`TOP100:START comment in ${file} is not closed, skipping static list`); return; }
  const top = rankCreators(creators).slice(0, 100), moves = rankMoves(creators);
  const rows = top.map((c, i) => '\n          ' + staticRow(c, i + 1, moves.get(c), names)).join('');
  let out = html.slice(0, startEnd) + rows + '\n          ' + html.slice(end);

  // Headline numbers and the top movers above the table
  const n = creators.length, count = (f) => creators.filter(f).length, sum = (k) => creators.reduce((a, c) => a + (c[k] || 0), 0);
  const num = (x) => x.toLocaleString('en-US'), pct = (x) => (n ? (x / n) * 100 : 0);
  const shorts = count((c) => c.type === 'shorts'), yes = count((c) => c.uploading === 'yes'), rare = count((c) => c.uploading === 'rare');
  // when a good part of the creators has no 24h number yet, the card says how many it's from (as renderKpis does)
  const measured = count((c) => c.subGrowth1d != null), from = measured < n * 0.95 ? `<span class="kpi-cover"> <span>(${num(measured)} of ${num(n)} creators)</span></span>` : '';
  const gained = (k) => { const d = sum(k); return measured ? `<b class="${d > 0 ? 'up' : d < 0 ? 'down' : 'flat'}">${fmtG(d)}</b> in 24h${from}` : 'no 24h data yet'; };
  const bar = (x, colour) => `<i style="width:${pct(x).toFixed(2)}%;background:${colour}"></i>`;
  const movers = creators.filter((c) => c.viewGrowth1d > 0 && !isGone(c)).sort((a, b) => b.viewGrowth1d - a.viewGrowth1d).slice(0, 8);
  const parts = {
    'upd-text': new Date(Math.max(...creators.map((c) => c.fetchedAt || 0)) || Date.now()).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/Los_Angeles' }),
    'brand-count': n >= 100 ? num(Math.floor(n / 100) * 100) + '+' : num(n),
    'k-count': num(n),   // (phones only have room for the short version below it)
    'k-count-sub': `<span class="m-hide">${num(n - shorts)} longform · ${num(shorts)} shorts</span><span class="m-show">${Math.round(pct(shorts))}% shorts</span>`,
    'k-subs': fmtN(sum('subscribers')), 'k-subs-sub': gained('subGrowth1d'),
    'k-views': fmtN(sum('totalViews')), 'k-views-sub': gained('viewGrowth1d'),
    'k-active': num(yes), 'k-active-sub': `${Math.round(pct(yes))}%`,
    'count': `<b>${num(n)}</b> creators`,
    'k-meter': bar(yes, 'var(--green)') + bar(rare, 'var(--amber)') + bar(n - yes - rare, 'var(--muted);opacity:.5'),
  };
  if (movers.length) parts['movers-list'] = movers.map((c, i) => `<a class="mover" href="${esc(pageLink(c, names))}"><span class="mover-rank">#${i + 1}</span>${avatarHtml(c, i < 4)}<span class="mover-name">${esc(c.name)}</span><span class="pill green">${fmtG(c.viewGrowth1d)}</span></a>`).join('');
  for (const [id, inner] of Object.entries(parts)) out = setInner(out, id, inner);
  out = out.replace(/(<input id="search"[^>]* placeholder=")[^"]*"/, `$1Search ${num(n)} creators…"`);
  // the same rounded number in the descriptions for search engines and link previews
  out = out.replace(/for (?:[\d,]+\+?|the biggest) (Geometry Dash (?:and Gilla )?YouTubers)/g, (_, who) => `for ${parts['brand-count']} ${who}`);
  fs.writeFileSync(file, out);
  console.log(`Wrote ${top.length} static rows into ${file}`);
}

// The links to the lists at the bottom of the page. Only the ones with a page made tonight; without any (or without the
// markers) the page stays as it is.
function writeListLinks(file, lists) {
  const html = fs.readFileSync(file, 'utf8'), links = lists.size ? listLinks(lists) : '';
  if (!links) { console.log(`No lists, so the links to them in ${file} stay as they are`); return; }
  if (!/<!-- LISTS:START -->[\s\S]*?<!-- LISTS:END -->/.test(html)) { console.log(`No LISTS markers in ${file}, skipping the links to the lists`); return; }
  const out = html.replace(/(<!-- LISTS:START -->)[\s\S]*?(<!-- LISTS:END -->)/, (_, start, end) => start + links + end);
  if (out !== html) fs.writeFileSync(file, out);
}

// ── Main ──────────────────────────────────────────────────
const readJson = (file, fallback) => { try { return file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback; } catch { return fallback; } };
const writeJson = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(data) + '\n'); };

async function main() {
  const sa = process.env.FIREBASE_SERVICE_ACCOUNT ? JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT) : null;
  if (!sa && !DRY_RUN) throw new Error('FIREBASE_SERVICE_ACCOUNT is not set');
  const token = sa ? await getAccessToken(sa) : null;
  const authHeader = token ? { Authorization: 'Bearer ' + token } : {};
  const BACKUP_PATH = process.env.BACKUP_PATH || '';
  const dir = BACKUP_PATH ? path.dirname(BACKUP_PATH) : 'backups';

  // 1. Last night's stats (Firestore only holds settings, plus stats for creators added since then)
  const prev = readJson(BACKUP_PATH, { creators: [] });
  const prevByCh = new Map(), prevById = new Map();
  for (const c of prev.creators || []) { if (c.channelId) prevByCh.set(c.channelId, c); if (Number.isInteger(c.id)) prevById.set(c.id, c); }

  // 1b. The current document (raw Firestore format, so untouched settings round-trip exactly)
  const readList = async () => {
    const res = await steadyFetch(FS_URL, { headers: authHeader });
    if (!res.ok) throw new Error(`Firestore read failed: HTTP ${res.status}`);
    const doc = await res.json(), list = doc.fields?.creators?.arrayValue?.values || [];
    if (list.length < MIN_CREATORS) throw new Error(`Only ${list.length} creators in ${DOC} — refusing to write. Check the database.`);
    // a list that lost many of last night's channels is more likely damaged than meant that way
    const here = new Set(list.map((v) => v.mapValue?.fields?.channelId?.stringValue)), kept = [...prevByCh.keys()].filter((id) => here.has(id)).length;
    if (kept < prevByCh.size * 0.9 && process.env.ALLOW_REMOVAL !== '1') {
      throw new Error(`Only ${kept} of last night's ${prevByCh.size} channels are still in ${DOC} — refusing to write. Check the database. If they were removed on purpose: Actions tab, "Run workflow", tick "Many creators were removed on purpose".`);
    }
    console.log(`Read ${list.length} creators from ${DOC} (updateTime ${doc.updateTime})`);
    return { list, version: doc.updateTime };
  };
  let { list, version } = await readList();

  // 2. Every creator: settings (raw Firestore fields) + stats (newest of Firestore / last backup)
  const makeEntry = (raw) => {
    const c = fromFs(raw);
    const old = (c.channelId && prevByCh.get(c.channelId)) || ((p) => (p && p.url === c.url ? p : null))(prevById.get(c.id));
    const src = old && (old.fetchedAt || 0) >= (c.fetchedAt || 0) ? old : c;
    const st = {};
    for (const k of STAT_KEYS) st[k] = src[k] ?? null;
    if (st.uploadsCapped == null) st.uploadsCapped = false;
    if (src.hiddenSince) st.hiddenSince = src.hiddenSince;
    if (src.uploadsFrom) st.uploadsFrom = src.uploadsFrom;
    return { raw, f: raw.mapValue.fields, c, st, old };
  };
  let entries = list.map(makeEntry);
  for (const e of entries) settingsOnly(e.f);

  const toResolve = [];
  for (const e of entries) {
    if (e.c.channelId) { e.id = e.c.channelId; continue; }
    const p = parseUrl(e.c.url);
    if (!p) continue;
    if (p.type === 'channelId') e.id = p.raw;
    else toResolve.push(e), (e.handle = p.raw);
  }
  console.log(`${entries.length - toResolve.length} have a cached channel id, resolving ${toResolve.length} @handles…`);
  for (let i = 0; i < toResolve.length; i += 10) {
    await Promise.all(toResolve.slice(i, i + 10).map(async (e) => {
      try { e.id = await resolveHandle(e.handle); } catch (err) { if (err.fatal) throw err; }
    }));
    await sleep(150);
  }

  // 3. Fetch stats in batches of 50
  const quiet = entries.filter((e) => canWait(e, Date.now()));
  for (const e of quiet) e.waits = true;
  if (quiet.length) console.log(`${quiet.length} channels without an upload for over a year aren't read tonight (once a week is enough)`);
  const ids = [...new Set(entries.filter((e) => e.id && !e.waits).map((e) => e.id))];
  const stats = await fetchStats(ids);

  // 3b. Recent uploads per channel (failures leave the previous numbers in place)
  const now = Date.now();
  const milestoneObservations = Object.create(null);
  const statIds = Object.keys(stats);
  let recentFailed = 0, usedUp = false;      // usedUp: today's YouTube units ran out. Subscribers and views are in by then, so the night goes on without the rest
  for (let i = 0; i < statIds.length && !usedUp; i += 10) {
    await Promise.all(statIds.slice(i, i + 10).map(async (id) => {
      try { stats[id].recent = await recentUploads(id, now); }
      catch (err) { if (err.fatal) usedUp = true; }
    }));
    await sleep(100);
  }
  recentFailed = statIds.filter((id) => !stats[id].recent).length;
  if (usedUp) console.log(`::warning::YouTube's units for today ran out: subscribers and views are tonight's, the uploads of ${recentFailed} channels are last night's`);
  console.log(`Counted recent uploads for ${statIds.length - recentFailed} channels${recentFailed ? `, ${recentFailed} failed` : ''}`);

  // avatars live in a repo file next to the backup (channelId → short avatar path)
  const AVATARS_PATH = process.env.AVATARS_PATH || (BACKUP_PATH ? path.join(dir, 'avatars.json') : '');
  const avatars = readJson(AVATARS_PATH, {});

  // 4. Apply stats + the automatic name / upload status
  const today = pacificDay(now);
  let changes = [];
  let updated = 0, unchanged = 0, migrated = 0;
  const failed = [], forgotten = [], forgetIds = new Set();
  // Numbers that couldn't be read again for 30 days are deleted: the stats, the picture, the profile and the history.
  const forget = (e) => {
    for (const k of STAT_KEYS) if (!['goneSince', 'goneChecks', 'addedAt'].includes(k)) e.st[k] = null;
    e.st.uploadsCapped = false; delete e.st.uploadsFrom; e.forget = true; delete avatars[e.id]; forgotten.push(e.c.name);
    if (e.id) forgetIds.add(e.id);
  };
  for (const e of entries) {
    const s = e.id && stats[e.id];
    const { f, st, c } = e;
    if (e.id) f.channelId = strVal(e.id);
    if (e.waits) continue;
    if (!s) {
      failed.push(c.name);
      if (st.fetchedAt && st.fetchedAt <= now - OLDEST) forget(e);
      // YouTube answered but doesn't know this channel (deleted, terminated or hidden), or its @handle no longer
      // exists. Shown as unavailable on the site after 2 nights in a row, so a one-off hiccup doesn't count.
      if (e.id || e.handle) {
        st.goneSince = st.goneSince || today;
        st.goneChecks = (st.goneChecks || 0) + 1;
        if (st.goneChecks === 2) changes.push({ day: today, channelId: e.id || '', kind: 'gone', from: '', to: '', name: c.name, url: c.url });
      }
      continue;
    }
    if (st.goneSince) {
      if ((st.goneChecks || 0) >= 2) changes.push({ day: today, channelId: e.id, kind: 'back', from: '', to: '', name: c.name });
      delete st.goneSince; delete st.goneChecks;
    }
    // The owner hid the subscriber count: the last known number stays for as long as it may be kept
    if (!s.hiddenSubs || st.subscribers == null) delete st.hiddenSince;
    else if ((st.hiddenSince = st.hiddenSince || today) <= shiftDay(today, HISTORY_DAYS)) { forget(e); delete st.hiddenSince; }
    const sChg = s.subscribers != null && st.subscribers != null && st.subscribers !== s.subscribers;
    const vChg = s.totalViews != null && st.totalViews != null && st.totalViews !== s.totalViews;
    if (sChg || vChg) updated++; else unchanged++;
    if (s.subscribers != null) {
      st.subscribers = s.subscribers;
      if (e.id && Number.isSafeInteger(s.subscribers)) {
        milestoneObservations[e.id] = { count: s.subscribers, at: now };
      }
    }
    if (s.totalViews != null) st.totalViews = s.totalViews;
    if (s.videoCount != null) st.videoCount = s.videoCount;
    const av = s.avatar || c.avatar || avatars[e.id] || '';
    if (av && e.id) avatars[e.id] = packAvatar(av);
    if (s.recent) {
      const { weekIds, uploadDays, uploadsKnownSince, medianIds, lastIds, listed, complete, ...r } = s.recent;
      e.uploadDays = new Set(uploadDays); e.uploadsKnownSince = uploadsKnownSince; e.medianIds = medianIds; e.lastIds = lastIds;
      e.uploads = { listed, complete, old: st.lastUploadAt, from: st.uploads28d != null && (st.uploadsFrom || st.fetchedAt) || null, was: Object.fromEntries(FROM_UPLOADS.map((k) => [k, st[k]])) };
      Object.assign(st, r);
      e.weekIds = weekIds;
    } else if (st.uploads28d != null) st.uploadsFrom ||= st.fetchedAt || now;      // (last night's stay)
    st.fetchedAt = now;
    e.profile = s.profile;

    // name follows YouTube unless the owner locked it
    if (s.title && s.title.trim() && s.title !== c.name && !c.nameLocked) {
      changes.push({ day: today, channelId: e.id, kind: 'name', from: c.name, to: s.title });
      f.name = strVal(s.title);
    }
  }
  console.log(`Stats changed for ${updated}, unchanged ${unchanged}, not found ${failed.length}`);
  if (failed.length) console.log('Not found:', failed.join(', '));
  const hiding = entries.filter((e) => stats[e.id]?.hiddenSubs);
  if (forgotten.length) console.log(`Not read for ${HISTORY_DAYS} days, so the old numbers were deleted: ${forgotten.join(', ')}`);
  if (hiding.length) console.log(`Subscriber count hidden, last known number kept: ${hiding.map((e) => e.c.name).join(', ')}`);
  const goneNow = entries.filter((e) => (e.st.goneChecks || 0) >= 2).length;
  if (goneNow) console.log(`${goneNow} channel(s) YouTube hasn't found for 2+ nights (shown as unavailable)`);
  if (failed.length > entries.length / 2) {
    throw new Error('More than half the channels failed — not writing, something is wrong (quota? API key?).');
  }

  // 4a. The recent videos: for the highlights, the profiles and what they gained since last night. When too much couldn't
  //     be read, last night's highlights stay instead of a list with most of it missing.
  let vids = null, weekIds = [];
  try {
    if (recentFailed > statIds.length * 0.1) throw new Error(`the uploads of ${recentFailed} of ${statIds.length} channels couldn't be read`);
    weekIds = entries.flatMap((e) => e.weekIds || []);
    const asked = new Set([...weekIds, ...entries.flatMap((e) => e.medianIds || [])]);
    vids = await videoDetails([...asked]);
    // views per new video: the median of the channel's last 10 uploads (2+ days old, last 6 months).
    // The median, so one viral video doesn't make the channel look bigger than it is. Live streams get other numbers than
    // videos do, so they only count for a channel that has fewer than 3 videos among those 10.
    const byId = new Map(vids.filter((v) => v.dur > 0).map((v) => [v.v, v]));
    let withMedian = 0;
    for (const e of entries) {
      if (!e.medianIds) continue;                       // not fetched tonight: keep last night's numbers
      const found = e.medianIds.map((id) => byId.get(id)).filter(Boolean), own = found.filter((v) => !isStream(v));
      const vs = (own.length >= 3 ? own : found).map((v) => v.views).sort((a, b) => a - b);
      if (vs.length >= 3) { e.st.medianViews = vs.length % 2 ? vs[(vs.length - 1) / 2] : Math.round((vs[vs.length / 2 - 1] + vs[vs.length / 2]) / 2); e.st.medianOf = vs.length; withMedian++; }
      else { e.st.medianViews = null; e.st.medianOf = vs.length; }
    }
    console.log(`Views per new video: worked out for ${withMedian} channels`);
    // The newest videos of channels that rarely upload, for their profiles. Only an extra: asked for last and kept out of
    // everything else here, and when YouTube stops answering (or the quota is used up) the update goes on without them.
    const quiet = [...new Set(entries.flatMap((e) => e.lastIds || []))].filter((id) => !asked.has(id)), missed = new Set(quiet), older = [];
    try {
      for (let i = 0; i < quiet.length; i += 50) {
        const ids = quiet.slice(i, i + 50);
        older.push(...await videoDetails(ids));
        for (const id of ids) missed.delete(id);
      }
    } catch (err) { console.log(`::warning::${missed.size} videos of channels that rarely upload not read tonight: ${err.message}`); }
    console.log(`Newest videos of channels that rarely upload: ${older.length} read`);
    // recent videos per channel for the creator profiles (only channels whose uploads were read tonight)
    const byCh = new Map(); let neverOn = 0;
    for (const v of [...vids, ...older]) { if (!v.c) continue; if (!byCh.has(v.c)) byCh.set(v.c, []); byCh.get(v.c).push(v); }
    const got = new Set([...vids, ...older].map((v) => v.v)); let kept = 0;
    for (const e of entries) {
      if (!e.medianIds && !e.weekIds) continue;
      // Something wasn't in YouTube's answers: when it stopped answering, last night's numbers stay for as long as they may. When it did
      // answer, but not about this video, it can be gone for good, so then only for a few nights.
      const lost = [...new Set([...e.weekIds, ...e.medianIds, ...e.lastIds])].filter((id) => !got.has(id));
      if (lost.length && e.uploads.from) { e.unread = keepUploads(e, lost.some((id) => missed.has(id)) ? HISTORY_DAYS : 3, now); if (e.unread) kept++; }
      else delete e.st.uploadsFrom;
      const read = byCh.get(e.id) || [], empty = new Set(read.filter((v) => neverStarted(v, now)).map((v) => v.v));
      e.videos = read.filter((v) => !empty.has(v.v));
      e.missed = lost.filter((id) => e.unread || missed.has(id));   // (not read because of a failure just now: last night's stay)
      if (empty.size && !e.unread) { withoutEmpty(e.st, e.uploads, empty, now); neverOn += empty.size; }
    }
    if (neverOn) console.log(`Streams that never started: ${neverOn}, not counted as uploads`);
    if (kept) console.log(`::warning::YouTube didn't say enough about the newest videos of ${kept} channels: their upload numbers and status are last night's`);
  } catch (err) {
    vids = null;
    console.log('::warning::Highlights skipped, last night\'s stay:', err.message);
    for (const e of entries) if (e.uploads?.from) e.unread = keepUploads(e, HISTORY_DAYS, now);
  }
  // What wasn't read again for 30 days is deleted, like everything else
  for (const e of entries) {
    if (!e.st.uploadsFrom || now - e.st.uploadsFrom < OLDEST) continue;
    for (const k of e.uploads ? ['medianViews', 'medianOf', 'movedOn'] : [...FROM_UPLOADS, 'movedOn']) e.st[k] = k === 'uploadsCapped' ? false : null;
  }

  // Upload status from upload dates. First run: creators already marked "stopped" although they still
  // upload were set by hand (e.g. no longer GD) → keep those manual; everything else becomes automatic.
  for (const { id, c, f, st, unread } of entries) {
    const s = id && stats[id];
    if (!s?.recent || unread) continue;
    const auto = autoUploading(st, now);
    let mode = c.uploadingMode;
    if (mode !== 'auto' && mode !== 'manual') {
      mode = c.uploading === 'no' && auto !== 'no' ? 'manual' : 'auto';
      f.uploadingMode = strVal(mode);
      migrated++;
    }
    if (mode === 'auto' && auto !== c.uploading) {
      changes.push({ day: today, channelId: id, kind: 'uploading', from: c.uploading || null, to: auto, name: s.title || c.name });
      f.uploading = strVal(auto);
    }
  }
  // Marked as stopped, but still uploading: the site then says "Moved on" instead of "Inactive" when fewer than one in four
  // of the newest 15 videos are about the game, as for the list of YouTubers to watch. (Last night's answer stays for a channel whose videos weren't read.)
  let moved = 0;
  for (const { f, st, videos, unread } of entries) {
    if (!videos || unread) continue;
    const newest = [...videos].sort((a, b) => b.at - a.at).slice(0, 15), about = newest.filter((v) => aboutTheGame([v.v, v.t])).length;
    st.movedOn = f.uploading?.stringValue === 'no' && st.uploads28d > 0 && newest.length > 0 && about * 4 < newest.length ? true : null;
    if (st.movedOn) moved++;
  }
  if (moved) console.log(`Moved on (still uploading, but not about the game): ${moved}`);
  if (migrated) console.log(`Set the upload-status mode for ${migrated} creators (first run of automatic statuses)`);
  console.log(`Automatic changes: ${changes.filter((x) => x.kind === 'name').length} names, ${changes.filter((x) => x.kind === 'uploading').length} upload statuses`);

  // 4b. History + windowed growth (subGrowth1d/7d/28d, viewGrowth1d/7d/28d)
  let history = null, overview = null;
  if (process.env.HISTORY_PATH) {
    history = loadHistory(process.env.HISTORY_PATH, BACKUP_PATH || 'backups/tracker-data.json');
    for (const day of Object.values(history.days)) for (const id of forgetIds) delete day[id];
    const snapToday = {};
    for (const e of entries) if (e.id && !e.waits && e.st.subscribers != null) snapToday[e.id] = [e.st.subscribers, e.st.totalViews];
    const have = {}, bases = {};
    // A growth reset set from the site (✕ / ↺) is a day before which history is ignored for that
    // channel, so a one-off jump can't come back. Windows that would reach past it show "—".
    const resetDay = (f, key) => (f[key] && 'stringValue' in f[key] ? f[key].stringValue : '');
    // The night a channel's growth counts from. One that's read once a week isn't in every night's numbers: when it wasn't
    // read that night (another one was missed, or it has just come back), its own reading closest to it counts.
    const past = Object.keys(history.days).sort();
    const baseFor = (e, n) => {
      const base = bases[n];
      if (!base || !e.id || base.snap[e.id] || !past.some((d) => d < base.day && history.days[d][e.id])) return base;
      const day = (n > 7 ? [1, -1, 2, -2, 3, -3] : [1, 2, 3, -1]).map((k) => shiftDay(base.day, k)).find((d) => d < today && history.days[d]?.[e.id]);
      return day ? { day, snap: history.days[day] } : base;
    };
    for (const n of WINDOWS) {
      bases[n] = snapshotFor(history, today, n);
      have[n] = !!bases[n];
      for (const e of entries) {
        if (e.waits) {     // the growth up to its last reading stays, unless that's older than a day or the owner reset it since
          const read = pacificDay(e.st.fetchedAt), late = n === 1 && read !== today;
          for (const k of ['subGrowth', 'viewGrowth']) if (late || shiftDay(read, n) < resetDay(e.f, k + 'ResetDay')) e.st[`${k}${n}d`] = null;
          continue;
        }
        const base = (e.bases ||= {})[n] = n > 1 ? baseFor(e, n) : bases[n];
        const cur = snapToday[e.id], old = base && e.id ? base.snap[e.id] : null;
        const subOk = !base || base.day >= resetDay(e.f, 'subGrowthResetDay');
        const viewOk = !base || base.day >= resetDay(e.f, 'viewGrowthResetDay');
        e.st[`subGrowth${n}d`] = subOk && cur && old && old[0] != null ? cur[0] - old[0] : null;
        e.st[`viewGrowth${n}d`] = viewOk && cur && old && old[1] != null && cur[1] != null ? cur[1] - old[1] : null;
      }
    }
    // Keep each day's FIRST snapshot (the midnight one). A manual run later in the day only adds
    // channels that weren't in it yet, so it can't shorten tomorrow's 24h window.
    const existing = history.days[today];
    if (!existing) history.days[today] = snapToday;
    else for (const [id, v] of Object.entries(snapToday)) if (!(id in existing)) existing[id] = v;
    for (const day of Object.keys(history.days)) if (day < shiftDay(today, HISTORY_DAYS)) delete history.days[day];
    // When each night was read: an update can start hours late, and then a day isn't 24 hours. For last night it's also known without
    // the list of times, if its numbers are still the ones in last night's file (no second run that day).
    history.at ||= {};
    if (!existing) history.at[today] = now;
    const lastAt = Math.max(0, ...[...prevByCh.values()].map((c) => c.fetchedAt || 0)), lastDay = lastAt && pacificDay(lastAt), last = history.days[lastDay];
    if (last && !history.at[lastDay] && [...prevByCh].every(([id, c]) => !last[id] || c.fetchedAt !== lastAt || last[id][1] === c.totalViews)) history.at[lastDay] = lastAt;
    for (const day of Object.keys(history.at)) if (!history.days[day]) delete history.at[day];
    writeJson(process.env.HISTORY_PATH, history);

    // view growth without unlisted / re-listed videos (see viewFixes)
    const FIXES_PATH = path.join(path.dirname(process.env.HISTORY_PATH), 'view-fixes.json');
    const { fixes: earlier = {}, gained: known = {} } = readJson(FIXES_PATH, {});
    // What the recent videos got each day is kept with the fixes: all days are worked out again every night, and later on
    // it can't be seen any more. Only for channels that have fixes; the others don't need it.
    const gained = {}, profileDir = process.env.SITE_HTML && path.join(path.dirname(process.env.SITE_HTML), 'v');
    const hDays = Object.keys(history.days).sort();
    const allFixes = {};
    let fixedChannels = 0;
    for (const e of entries) {
      if (!e.id) continue;
      // Most of its videos are gone: from a day before that until now, a gain or a loss says nothing about what people watch
      if (!e.waits && e.st.totalViews != null) for (const n of WINDOWS) if (e.st.totalViews < e.bases[n]?.snap[e.id]?.[1] / 2) e.st[`viewGrowth${n}d`] = null;
      const vals = hDays.map((d) => history.days[d][e.id]?.[1] ?? null);
      const got = Object.fromEntries(Object.entries(known[e.id] || {}).filter(([d]) => d >= hDays[0]));
      // (a second run on the same day: that day's numbers are the first one's)
      const tonight = !existing && profileDir && e.videos ? videoGain(e.videos, readJson(path.join(profileDir, e.id + '.json'), null), today) : 0;
      if (tonight) got[today] = tonight;
      const fx = viewFixes(hDays, vals, e.uploadDays || new Set(), e.uploadDays ? e.uploadsKnownSince : '9999', earlier[e.id], got, !!e.st.lastUploadAt && now - e.st.lastUploadAt > 365 * 864e5);
      if (!Object.keys(fx).length) continue;
      allFixes[e.id] = fx; fixedChannels++;
      if (Object.keys(got).length) gained[e.id] = got;
      if (e.waits) continue;            // (they're in its growth already)
      for (const n of WINDOWS) {
        const base = e.bases[n];
        if (!base || e.st[`viewGrowth${n}d`] == null) continue;
        let corr = 0;
        for (const [d, [shown, rawG]] of Object.entries(fx)) if (d > base.day && d <= today) corr += shown - rawG;
        e.st[`viewGrowth${n}d`] += corr;
      }
    }
    writeJson(FIXES_PATH, { updatedAt: new Date(now).toISOString(), fixes: allFixes, gained });
    console.log(`View clean-up: ${fixedChannels} channel(s) had unlisted / re-listed videos taken out`);
    console.log(`History: ${Object.keys(history.days).length} day(s). Growth available for: ${WINDOWS.filter((n) => have[n]).map((n) => n + 'd').join(', ') || 'none yet'}`);

    // When each creator joined the tracker: the first snapshot it appears in (new ones: tonight).
    // Creators in the very first snapshot were there from the start, so they don't count as new.
    const since = hDays[0] || today;
    for (const e of entries) {
      if (!e.id || e.st.addedAt) continue;
      e.st.addedAt = hDays.find((d) => history.days[d][e.id]) || today;
    }
    // Whole-tracker totals for the site's overview: gains in each window (the same corrected per-creator
    // numbers as the table), how many grew / shrank, and the same-length window before for comparison.
    const snapAt = (day) => {
      for (let k = 0; k <= 3; k++) { const d = shiftDay(day, k); if (history.days[d]) return { day: d, snap: history.days[d] }; }
      return null;
    };
    const windows = {};
    for (const n of WINDOWS) {
      const w = { subs: 0, views: 0, up: 0, down: 0, flat: 0, measured: 0, prevSubs: null, prevViews: null, nowSubs: null, nowViews: null, n: 0 };
      for (const e of entries) {
        const g = e.st[`subGrowth${n}d`], v = e.st[`viewGrowth${n}d`];
        if (g != null) { w.subs += g; w.measured++; if (g > 0) w.up++; else if (g < 0) w.down++; else w.flat++; }
        if (v != null) w.views += v;
      }
      const b1 = snapAt(shiftDay(today, n)), b2 = snapAt(shiftDay(today, 2 * n));
      if (have[n] && b1 && b2 && b2.day < b1.day) {
        // The gains of only the creators that have a number for both periods, and how many that are: compared with the
        // totals above, everyone added in between would look like growth. A growth reset counts for both periods too.
        let ps = 0, pv = 0;
        w.nowSubs = w.nowViews = 0;
        for (const e of entries) {
          const x = b1.snap[e.id], y = b2.snap[e.id], g = e.st[`subGrowth${n}d`], v = e.st[`viewGrowth${n}d`];
          if (!x || !y) continue;
          if (g != null && x[0] != null && y[0] != null && b2.day >= resetDay(e.f, 'subGrowthResetDay')) { w.nowSubs += g; ps += x[0] - y[0]; w.n++; }
          if (v != null && x[1] != null && y[1] != null && b2.day >= resetDay(e.f, 'viewGrowthResetDay')) {
            w.nowViews += v; pv += x[1] - y[1];
            for (const [d, [shown, rawG]] of Object.entries(allFixes[e.id] || {})) if (d > b2.day && d <= b1.day) pv += shown - rawG;
          }
        }
        // The period before isn't always as long (a night was late or missed), so it's counted as if it were. For 24 hours a few
        // hours make all the difference: without the exact times there's no comparison. For longer periods the days will do then.
        const t1 = history.at[b1.day], t2 = history.at[b2.day], len = (from, to) => (Date.parse(to) - Date.parse(from)) / 864e5;
        const scale = t1 && t2 ? (now - t1) / (t1 - t2) : n > 1 ? len(b1.day, today) / len(b2.day, b1.day) : null;
        if (scale) { w.prevSubs = Math.round(ps * scale); w.prevViews = Math.round(pv * scale); }
        else w.nowSubs = w.nowViews = null;
      }
      if (n === 1 && b1 && history.at[b1.day]) w.hours = Math.round((now - history.at[b1.day]) / 36e5);       // how long "24h" really is tonight
      windows[n] = w;
    }
    const added = (days) => entries.filter((e) => e.st.addedAt && e.st.addedAt > since && e.st.addedAt > shiftDay(today, days)).length;
    overview = { day: today, since, windows, added: { 1: added(1), 7: added(7), 28: added(28) } };
    console.log(`Overview: +${windows[1].subs} subs in 24h, ${added(28)} creators added in 28 days`);
  }

  // 4c. Highlights: this week's biggest uploads + the biggest single days in the daily history
  if (vids) try {
    // top 10 of each: posted in the last 24h / 7d × Shorts (3 min or less) / longform, one video per creator (and all of that
    // again for each game, see UPLOAD_GAMES). Saved as one list; the site splits it again. Live streams are left out, and
    // premieres that haven't started (no length yet).
    const week = new Set(weekIds);
    const recent = vids.filter((v) => week.has(v.v) && v.at && v.at >= now - 7 * 864e5 && v.dur > 0 && !isStream(v)).sort((a, b) => b.views - a.views);
    const keep = new Map(), games = Object.entries(UPLOAD_GAMES || {});
    for (const v of recent) { const g = games.find(([, words]) => words.test(v.t)); if (g) v.g = g[0]; }
    for (const game of ['', ...games.map(([g]) => g)]) for (const days of [1, 7]) for (const shorts of [true, false]) {
      const seen = new Set();
      recent.filter((v) => v.at >= now - days * 864e5 && (v.dur <= 180) === shorts && (!game || v.g === game) && !seen.has(v.c) && seen.add(v.c)).slice(0, 10).forEach((v) => keep.set(v.v, v));
    }
    const topUploads = [...keep.values()].sort((a, b) => b.views - a.views);
    writeJson(path.join(dir, 'highlights.json'), { updatedAt: new Date(now).toISOString(), onePer: true, topUploads, overview });
    console.log(`Highlights: ${vids.length} uploads this week checked, top ${topUploads.length} saved`);
  } catch (err) {
    if (err.fatal) throw err;
    console.log('Highlights skipped:', err.message);
  }
  // (last night's stay when they couldn't be made, but not for more than 30 days. An empty file, so that it's saved like the others)
  const HIGHLIGHTS = path.join(dir, 'highlights.json'), madeAt = Date.parse(readJson(HIGHLIGHTS, {}).updatedAt);
  if (now - madeAt >= OLDEST) { writeJson(HIGHLIGHTS, {}); console.log('::warning::The top uploads were a month old, so they were deleted'); }

  // automatic changes log (last 30 days) — the site shows it to the owner
  const CHANGES_PATH = path.join(dir, 'auto-changes.json');
  const writeChanges = () => {
    const log = readJson(CHANGES_PATH, { changes: [] });
    log.changes = [...changes, ...(log.changes || []).filter((x) => x.day !== today)].filter((x) => x.day >= shiftDay(today, 30));
    writeJson(CHANGES_PATH, log);
  };
  writeChanges();
  saveUnits(dir);       // (nothing is asked of YouTube after this)

  const updatedAt = new Date().toISOString();
  if (AVATARS_PATH) {
    writeJson(AVATARS_PATH, avatars);
    console.log(`Wrote ${Object.keys(avatars).length} avatars to ${AVATARS_PATH}`);
  }

  // full creator objects (settings + stats + avatar) for the backup and the website's files
  const fullCreators = () => entries.map((e) => { const c = { ...fromFs(e.raw), ...e.st }; const a = avatars[e.id]; if (a) c.avatar = avatarUrl(a); return c; });
  let creators = fullCreators();

  // Smaller files that only the website uses (scripts/site-data.mjs). They're extras: when one can't be made, the
  // run's page says so and that file is removed, so the site uses the full ones in backups/ instead (slower, but
  // never out of date) or, for the few without a full one, last night's stays. The update itself always goes on.
  const siteDir = process.env.SITE_HTML && BACKUP_PATH ? path.dirname(process.env.SITE_HTML) : null, dataDir = siteDir && path.join(siteDir, 'data');
  let siteData = null, siteDataError = null;
  if (siteDir) try { siteData = await import('./site-data.mjs'); } catch (err) { siteDataError = err; }
  const extra = (what, file, make) => {
    if (!siteDir) return null;
    try { if (siteDataError) throw siteDataError; return make(); }
    catch (err) {
      console.log(`::warning::${what} not made tonight, the site uses last night's or the full files instead: ${String(err?.message ?? err).split('\n')[0]}`);
      if (file) try { fs.rmSync(path.join(dataDir, file), { force: true }); } catch { /* nothing there */ }
      return null;
    }
  };

  // 5. The nightly file — what the site shows. Its docUpdateTime tells the site whether it is still
  //    current (no edits since), so it's rewritten after the save below with the saved version.
  const writeBackup = (docUpdateTime) => {
    if (!BACKUP_PATH) return;
    writeJson(BACKUP_PATH, { updatedAt, docUpdateTime: docUpdateTime || null, creators });
    console.log('Wrote backup to', BACKUP_PATH, docUpdateTime ? `(version ${docUpdateTime})` : '');
    // the same list, packed small: this is what visitors download
    extra('data/creators.json', 'creators.json', () => siteData.writeList(dataDir, { updatedAt, docUpdateTime, creators }, readJson(path.join(dir, 'highlights.json'), {}).topUploads));
  };
  // 5b. Everything else that's made from the list: the website's small files, the page itself (top 100, tiles, top
  //     movers: for search engines and the first paint), the profile files, the creator pages and the sitemap
  const writeSite = () => {
    extra('data/avatars.json', 'avatars.json', () => siteData.writePictures(dataDir, { updatedAt, creators }));
    // (read back from the files written above, so running scripts/site-data.mjs by hand gives exactly the same result)
    // (when the milestones can't be made, last night's stay: older ones can't be worked out again from the history)
    const nights = extra('The history for the website', null, () => siteData.readHistory(dir));
    if (nights) extra('data/milestones.json', null, () => siteData.writeMilestones(dataDir, creators, nights));
    // (when this can't be made, last night's stays: the front page says which day its numbers are from)
    extra('data/front.json', null, () => siteData.writeFront(dataDir, { updatedAt, creators }, readJson(path.join(dataDir, 'milestones.json'), {}), readJson(path.join(dir, 'highlights.json'), {}).topUploads));
    const histories = nights && extra("Each creator's own history (v/)", null, () => siteData.creatorHistories(creators, nights));
    let pages = [], lists = [], game = null;   // null: couldn't be made
    if (process.env.SITE_HTML) {
      const site = path.dirname(process.env.SITE_HTML); let profiles;
      try { writeStaticTop(process.env.SITE_HTML, creators, pageNames(rankCreators(creators))); }
      catch (err) { console.log('::warning::Static top 100 skipped:', err.message); }
      try { profiles = writeProfiles(path.join(site, 'v'), entries, now, histories, siteData?.ownLines(creators)); }
      catch (err) {
        console.log('::warning::Profile files skipped:', err.message);
        // last night's, for the pages below: some lists go by the videos in them
        profiles = new Map(entries.filter((e) => CHANNEL_ID.test(e.id || '')).map((e) => [e.id, readJson(path.join(site, 'v', e.id + '.json'), null)]).filter(([, p]) => p));
      }
      try { pages = writeCreatorPages(path.join(site, 'c'), creators, profiles); }
      catch (err) { pages = null; console.log('::warning::Creator pages skipped:', err.message); }
      try { lists = writeListPages(site, creators, profiles); }
      catch (err) { lists = null; console.log('::warning::The lists of creators skipped:', err.message); }
      try { game = writeGame(site, { updatedAt, creators }); }
      catch (err) { console.log('::warning::The daily game skipped, the last one stays:', err.message); if (fs.existsSync(path.join(site, GAME, 'index.html'))) game = { path: GAME, changed: false }; }
      const made = new Set((lists || []).filter((p) => !p.hide).map((p) => p.path));
      try { writeListLinks(process.env.SITE_HTML, new Map([...available(rankCreators(creators), profiles)].filter(([where]) => made.has(where)))); }
      catch (err) { console.log('::warning::Links to the lists skipped:', err.message); }
    }
    if (!process.env.SITEMAP) return;
    if (pages && lists) writeSitemap(process.env.SITEMAP, [{ path: '', changed: true }, ...(game ? [game] : []), ...lists, ...pages]);
    else console.log('::warning::Sitemap left as it was: not all of the pages in it could be made');   // (never one without them)
  };
  writeBackup(null);
  writeSite();

  const bytes = Buffer.byteLength(JSON.stringify(entries.map((e) => e.raw)));
  console.log(`Firestore creator list: ${entries.length} creators, ~${Math.round(bytes / 1024)} KB as JSON (settings only)`);
  if (DRY_RUN) { console.log('DRY_RUN=1 — not writing to Firestore.'); return; }

  // 6. Write back. updateMask = only these two fields; the updateTime precondition makes the write fail (instead of
  //    overwriting) if someone saved from the site since the list was read. Then tonight's work goes on top of their
  //    newest list and it's tried again: without that, one edit at the wrong moment would cost the whole night.
  const save = () => {
    const qs = new URLSearchParams();
    qs.append('updateMask.fieldPaths', 'creators');
    qs.append('updateMask.fieldPaths', 'updatedAt');
    qs.append('currentDocument.updateTime', version);
    return steadyFetch(`${FS_URL}?${qs}`, {
      method: 'PATCH',
      headers: { ...authHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          creators: { arrayValue: { values: entries.map((e) => e.raw) } },
          updatedAt: { timestampValue: updatedAt },
        },
      }),
    });
  };
  const tonight = entries;
  let w = await save();
  for (let again = 1; !w.ok; again++) {
    const text = await w.text(), changed = w.status === 409 || w.status === 412 || text.includes('FAILED_PRECONDITION');
    if (!changed || again > 3) throw new Error(`Firestore write failed: HTTP ${w.status} ${text}`);
    console.log(`Someone saved from the site while this ran: trying again on top of their list (${again} of 3)`);
    ({ list, version } = await readList());
    entries = ontoNewest(list, tonight, makeEntry);
    w = await save();
  }
  const saved = await w.json().catch(() => ({}));
  console.log(`Saved ${entries.length} creators to ${DOC} at ${updatedAt}`);
  if (entries === tonight) writeBackup(saved.updateTime);
  else {
    console.log(`${entries.filter((e) => e.later).length} creator(s) on it are new to this run and get their numbers next night. Making the files again`);
    // automatic changes that weren't made after all (the owner had just set that name or status) leave the log too
    const setting = new Map(entries.map((e) => [e.id, e.f]));
    changes = changes.filter((x) => !['name', 'uploading'].includes(x.kind) || setting.get(x.channelId)?.[x.kind]?.stringValue === x.to);
    writeChanges();
    creators = fullCreators();
    writeBackup(saved.updateTime);
    writeSite();
  }
  // Workflow-only evidence of this run's actual subscriber readings. Never deploy this sidecar.
  if (process.env.MILESTONE_OBSERVATIONS_PATH) {
    try { writeJson(process.env.MILESTONE_OBSERVATIONS_PATH, { updatedAt, observations: milestoneObservations }); }
    catch (err) { console.warn('Milestone observations skipped:', err.message); }
  }
}

main().catch((e) => { console.error('FAILED:', e.message); saveUnits(path.dirname(process.env.BACKUP_PATH || 'backups/x')); process.exit(1); });
