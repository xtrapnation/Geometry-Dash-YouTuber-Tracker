// Automatic stats updater for the GD YouTuber Tracker.
// Runs every night (GitHub Actions). Never adds, removes or reorders creators.
//
// Where things live (since v1.6):
//   Firestore tracker/data      the creator LIST + settings (name, url, type, uploading, language, …)
//                               — small, so there's room for thousands of creators
//   backups/tracker-data.json   everything incl. stats (what the site shows), written here every night
//   backups/history.json        daily subs/views for the last 35 days  → 24h/7d/28d growth + graphs
//   backups/history-weekly.json one snapshot a week, kept forever      → long-range graphs
//   backups/highlights.json     this week's top uploads + biggest single days
//   backups/auto-changes.json   names / upload statuses this job changed (shown to the owner on the site)
// Stats for a creator only stay in Firestore until the first nightly run after it was added.
//
// Automatic fields:
//   name       follows the channel's YouTube name, unless nameLocked is true (set on the site)
//   uploading  from real upload dates when uploadingMode is 'auto' (the default):
//              no upload for a year → 'no', 3+ uploads in 120 days and one in the last 60 → 'yes', else 'rare'
//
// Env vars:
//   FIREBASE_SERVICE_ACCOUNT  service-account JSON (required unless DRY_RUN=1)
//   YT_API_KEY                YouTube Data API key (GitHub secret, required)
//   FS_PROJECT                Firestore project id   (default gd-yt-tracker)
//   FS_DOC                    document path           (default tracker/data)
//   BACKUP_PATH               where to write a JSON copy of the result (optional)
//   DRY_RUN=1                 fetch + compute, but don't write to Firestore

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const PROJECT = process.env.FS_PROJECT || 'gd-yt-tracker';
const DOC = process.env.FS_DOC || 'tracker/data';
const FS_URL = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents/${DOC}`;
const YT_KEY = process.env.YT_API_KEY;
if (!YT_KEY) { console.error('YT_API_KEY is not set (add it as a GitHub secret).'); process.exit(1); }
const YT = 'https://www.googleapis.com/youtube/v3';
const DRY_RUN = process.env.DRY_RUN === '1';
const MIN_CREATORS = 50; // refuse to touch a doc that looks empty/corrupted

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
// Fields no longer used (growth comes from the history file now).
const DEAD_FIELDS = ['prevSubscribers', 'prevTotalViews', 'prevFetchedAt', 'growth30', 'views30'];
// Stats: kept in the nightly backup file, not in Firestore (see the top of this file)
const STAT_KEYS = ['subscribers', 'totalViews', 'videoCount', 'fetchedAt', 'uploads1d', 'uploads7d', 'uploads28d', 'uploadsCapped',
  'uploads120d', 'lastUploadAt', 'medianViews', 'medianOf', 'uploadWeeks', 'goneSince', 'goneChecks', 'addedAt', 'subGrowth1d', 'subGrowth7d', 'subGrowth28d', 'viewGrowth1d', 'viewGrowth7d', 'viewGrowth28d'];

// ── Creator pages (c/<handle>.html) ───────────────────────
// One small static page per creator, so search engines can find "<name> subscribers" and links shared on
// Discord / X get a preview card. The live graphs stay on the main page (#c=<channel id>).
const SITE_URL = 'https://xtrapnation.github.io/Geometry-Dash-YouTuber-Tracker/';
const pageSlug = (c) => {
  const m = /youtube\.com\/@([^/?#\s]+)/i.exec(c.url || '');
  let h = ''; try { h = m ? decodeURIComponent(m[1]).toLowerCase() : ''; } catch { h = ''; }
  // The fallback becomes a file name (c/<slug>.html) and goes into URLs / the sitemap: only accept a real
  // channel id (UC + 22 chars), never a hand-typed value that could contain "/", "..", quotes or "&".
  return /^[a-z0-9][a-z0-9._-]{0,59}$/.test(h) ? h : CHANNEL_ID.test(c.channelId || '') ? c.channelId : null;
};
const htmlEsc = (x) => String(x ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const short = (n) => { if (n == null) return '—'; const a = Math.abs(n), sg = n < 0 ? '-' : '';
  return sg + (a >= 1e9 ? +(a / 1e9).toFixed(2) + 'B' : a >= 1e6 ? +(a / 1e6).toFixed(2) + 'M' : a >= 1e3 ? +(a / 1e3).toFixed(a >= 1e5 ? 0 : 1) + 'K' : String(a)); };
const signed = (n) => (n == null ? '—' : (n > 0 ? '+' : '') + short(n));
function creatorPage(c, rank, total, near) {
  const t = c.type === 'shorts' ? 'Shorts' : 'Longform', lang = c.language || 'English';
  const title = `${c.name} – YouTube subscribers, views & growth | GD YouTuber Tracker`;
  const desc = `${c.name} has ${short(c.subscribers)} subscribers and ${short(c.totalViews)} views on YouTube${rank ? `, #${rank} of ${total.toLocaleString('en-US')} Geometry Dash YouTubers` : ''}. Daily subscriber and view growth, graphs and upload stats.`;
  const url = `${SITE_URL}c/${pageSlug(c)}`;
  const stat = (l, v, sub = '') => `<div class="s"><div class="l">${l}</div><div class="v">${v}</div>${sub ? `<div class="u">${sub}</div>` : ''}</div>`;
  const last = c.lastUploadAt ? new Date(c.lastUploadAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—';
  const ld = { '@context': 'https://schema.org', '@type': 'ProfilePage', name: title, url,
    mainEntity: { '@type': 'Person', name: c.name, image: c.avatar || undefined, sameAs: [c.url],
      interactionStatistic: [{ '@type': 'InteractionCounter', interactionType: 'https://schema.org/FollowAction', userInteractionCount: c.subscribers ?? 0 }] } };
  return `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${htmlEsc(title)}</title>
<meta name="description" content="${htmlEsc(desc)}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="profile"><meta property="og:title" content="${htmlEsc(c.name)} – GD YouTuber Tracker"><meta property="og:description" content="${htmlEsc(desc)}">
<meta property="og:url" content="${url}"><meta property="og:site_name" content="Geometry Dash YouTuber Tracker">
${c.avatar ? `<meta property="og:image" content="${htmlEsc(c.avatar)}"><meta property="og:image:alt" content="${htmlEsc(c.name)}'s YouTube profile picture"><meta name="twitter:card" content="summary">`
    : `<meta property="og:image" content="${SITE_URL}preview.png"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image">`}
<meta name="theme-color" content="#0b1017"><link rel="icon" href="../favicon.ico" sizes="48x48"><link rel="icon" type="image/png" href="../logo-96.png"><link rel="apple-touch-icon" href="../apple-touch-icon.png">
<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>
<style>
:root{color-scheme:dark;--bg:#0b1017;--s:#121a24;--s2:#17212d;--line:#223041;--t:#e8eef5;--m:#8a9bb0;--a:#38bdf8;--g:#34d399}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--t);font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
main{max-width:760px;margin:0 auto;padding:20px 16px 40px}a{color:inherit}
.top{display:flex;justify-content:space-between;align-items:center;margin-bottom:22px;font-size:14px}.top a{color:var(--a);text-decoration:none;font-weight:700}
.id{display:flex;gap:16px;align-items:center}.id img{width:84px;height:84px;border-radius:50%;background:var(--s2)}
h1{font-size:26px;margin:0 0 6px;line-height:1.2}.tags{display:flex;gap:6px;flex-wrap:wrap;font-size:12px;color:var(--m)}.tags span{border:1px solid var(--line);border-radius:6px;padding:1px 7px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;margin:22px 0}
.s{background:var(--s);border:1px solid var(--line);border-radius:12px;padding:12px 14px}.l{font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--m)}
.v{font-size:22px;font-weight:800;margin-top:2px}.u{font-size:12.5px;color:var(--m)}.u b{color:var(--g)}
.btns{display:flex;gap:10px;flex-wrap:wrap}.btn{display:inline-block;padding:10px 16px;border-radius:10px;background:var(--s2);border:1px solid var(--line);text-decoration:none;font-weight:700}.btn.p{background:var(--a);color:#06121c;border-color:var(--a)}
h2{font-size:15px;margin:30px 0 8px;color:var(--m)}ul{list-style:none;padding:0;margin:0}li a{display:flex;justify-content:space-between;padding:8px 0;border-top:1px solid var(--line);text-decoration:none}li a:hover{color:var(--a)}li span{color:var(--m)}
footer{margin-top:30px;font-size:12.5px;color:var(--m)}
</style></head><body><main>
<div class="top"><a href="../">← Geometry Dash YouTuber Tracker</a><span>${rank ? `#${rank} of ${total.toLocaleString('en-US')}` : ''}</span></div>
<div class="id">${c.avatar ? `<img src="${htmlEsc(c.avatar)}" alt="${htmlEsc(c.name)}" width="84" height="84" referrerpolicy="no-referrer">` : ''}<div><h1>${htmlEsc(c.name)}</h1>
<div class="tags"><span>${t}</span><span>${htmlEsc(lang)}</span><span>${UPL[c.uploading] || ''}</span>${(c.goneChecks || 0) >= 2 ? '<span style="color:#fb7185">Unavailable on YouTube</span>' : ''}</div></div></div>
<div class="grid">
${stat('Subscribers', short(c.subscribers), `<b>${signed(c.subGrowth7d)}</b> in 7 days`)}
${stat('Total views', short(c.totalViews), `<b>${signed(c.viewGrowth7d)}</b> in 7 days`)}
${stat('Videos', c.videoCount == null ? '—' : c.videoCount.toLocaleString('en-US'), `${c.uploads28d ?? '—'} in the last 28 days`)}
${stat('Views per new video', short(c.medianViews), 'typical views, last 10 uploads')}
${stat('Last upload', last)}
</div>
<div class="btns"><a class="btn p" href="../#c=${htmlEsc(c.channelId || '')}">See graphs &amp; compare →</a><a class="btn" href="${htmlEsc(/^https?:\/\//i.test(c.url || '') ? c.url : '#')}" rel="noopener">Open on YouTube</a></div>
${near.length ? `<h2>Similar-sized GD YouTubers</h2><ul>${near.map((n) => `<li><a href="${htmlEsc(pageSlug(n))}"><b>${htmlEsc(n.name)}</b><span>${short(n.subscribers)} subscribers</span></a></li>`).join('')}</ul>` : ''}
<footer>Updated daily. Stats from the YouTube Data API.</footer>
</main></body></html>
`;
}
// Writes c/<slug>.html for every creator with stats, removes pages of creators no longer tracked.
// Returns [{ slug, changed }] for the sitemap.
// ── Profile extras (v/<channel id>.json) ──────────────────
// Banner, @handle, when the channel was made and its recent videos. One small file per creator so the
// site only downloads it when someone opens that creator. Channels not read tonight keep last night's file.
const CHANNEL_ID = /^UC[\w-]{22}$/;
function writeProfiles(dir, entries, now) {
  fs.mkdirSync(dir, { recursive: true });
  const keep = new Set(); let written = 0;
  for (const e of entries) {
    if (!e.id || !CHANNEL_ID.test(e.id)) continue;
    keep.add(e.id + '.json');
    const file = path.join(dir, e.id + '.json');
    const old = readJson(file, {});
    const p = e.profile || {};
    const out = {
      createdAt: p.createdAt ?? old.createdAt ?? null,
      handle: p.handle ?? old.handle ?? null,
      banner: e.profile ? p.banner : old.banner ?? null,
      // [video id, title, published (ms), views, length (s)], newest first, up to 15
      videos: e.videos
        ? [...new Map(e.videos.map((v) => [v.v, v])).values()].filter((v) => v.at).sort((a, b) => b.at - a.at).slice(0, 15)
          .map((v) => [v.v, v.t.slice(0, 120), v.at, v.views, v.dur ?? null])
        : old.videos || [],
      videosAt: e.videos ? now : old.videosAt ?? null,
    };
    const json = JSON.stringify(out);
    if (json !== JSON.stringify(old)) { fs.writeFileSync(file, json); written++; }
  }
  let removed = 0;
  for (const f of fs.readdirSync(dir)) if (f.endsWith('.json') && !keep.has(f)) { fs.unlinkSync(path.join(dir, f)); removed++; }
  console.log(`Profile files: ${written} updated, ${removed} removed, ${keep.size} in total`);
}

function writeCreatorPages(dir, creators) {
  fs.mkdirSync(dir, { recursive: true });
  // only valid channel ids: the id is the fallback file name below (no path traversal out of c/)
  const ranked = creators.filter((c) => c.subscribers != null && CHANNEL_ID.test(c.channelId || '')).sort((a, b) => b.subscribers - a.subscribers || (b.totalViews || 0) - (a.totalViews || 0));
  const out = [], used = new Set();
  ranked.forEach((c, i) => {
    let slug = pageSlug(c);
    if (!slug || used.has(slug)) slug = c.channelId;
    used.add(slug);
    const near = ranked.slice(Math.max(0, i - 3), i + 4).filter((n) => n !== c).slice(0, 6);
    const html = creatorPage(c, i + 1, ranked.length, near);
    const file = path.join(dir, slug + '.html');
    const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    if (old !== html) fs.writeFileSync(file, html);
    out.push({ slug, changed: old !== html });
  });
  let removed = 0;
  for (const f of fs.readdirSync(dir)) if (f.endsWith('.html') && !used.has(f.slice(0, -5))) { fs.unlinkSync(path.join(dir, f)); removed++; }
  console.log(`Creator pages: ${out.length} (${out.filter((x) => x.changed).length} changed, ${removed} removed)`);
  return out;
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
  const res = await fetch(sa.token_uri || 'https://oauth2.googleapis.com/token', {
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

async function ytGet(url) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
      const j = await r.json();
      if (j.error) {
        const reason = j.error.errors?.[0]?.reason;
        if (reason === 'quotaExceeded') throw Object.assign(new Error('YouTube quota exceeded'), { fatal: true });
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
      const subs = parseInt(item.statistics?.subscriberCount);
      const views = parseInt(item.statistics?.viewCount);
      const vids = parseInt(item.statistics?.videoCount);
      map[item.id] = {
        subscribers: isNaN(subs) ? null : subs,
        totalViews: isNaN(views) ? null : views,
        videoCount: isNaN(vids) ? null : vids,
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
  };
}

// 'yes' / 'rare' / 'no' from upload dates (used when a creator's uploadingMode is 'auto')
function autoUploading(r, now) {
  if (!r || r.lastUploadAt == null) return 'no';
  const age = (now - r.lastUploadAt) / 864e5;
  if (age > 365) return 'no';
  if (age <= 60 && r.uploads120d >= 3) return 'yes';
  return 'rare';
}

// ISO 8601 duration → seconds (PT1M5S → 65)
const durSec = (d) => { const m = /P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(d || ''); return m ? ((+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0)) : null; };
async function videoDetails(ids) {
  const out = [];
  for (let i = 0; i < ids.length; i += 50) {
    const j = await ytGet(`${YT}/videos?part=snippet,statistics,contentDetails&id=${ids.slice(i, i + 50).join(',')}&maxResults=50&key=${YT_KEY}`);
    for (const v of j.items || []) {
      out.push({ v: v.id, c: v.snippet?.channelId, t: v.snippet?.title || '', at: Date.parse(v.snippet?.publishedAt) || null,
        views: parseInt(v.statistics?.viewCount) || 0, dur: durSec(v.contentDetails?.duration) });
    }
    await sleep(80);
  }
  return out;
}

// ── Daily history → 24h / 7d / 28d growth ─────────────────
// history.json = { days: { "YYYY-MM-DD" (Pacific): { channelId: [subscribers, views] } } }
// Kept in the repo (not Firestore: 35 days × 900 channels would blow Firestore's 1 MB doc limit).
const HISTORY_DAYS = 35;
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
//  • a big one-day jump (3× a typical day and 10K+) has the remembered views taken off it first;
//  • a very big one-day jump (8× typical, 50K+) on a day with no upload in the 4 days before, that falls back
//    the next day, is videos being made public again: only a typical day counts.
// A video going viral ramps up over several days, so it isn't caught by the last rule.
// Returns { day: [shownGain, rawGain, kind] } for the days that were changed.
function viewFixes(days, vals, uploadDays, knownSince) {
  const raw = [];
  for (let k = 1; k < days.length; k++) {
    const a = vals[k - 1], b = vals[k];
    raw.push(a != null && b != null && days[k] === shiftDay(days[k - 1], -1) ? b - a : null);
  }
  const pos = raw.filter((g) => g != null && g >= 0).sort((x, y) => x - y);
  if (!pos.length) return {};
  const med = pos[Math.floor(pos.length / 2)];
  const fixes = {};
  let hidden = 0;
  raw.forEach((g, k) => {
    if (g == null) return;
    const day = days[k + 1];
    if (g < 0) { hidden += med - g; fixes[day] = [med, g, 'drop']; return; }
    if (g <= Math.max(3 * med, 10000)) return;
    let back = Math.min(g - med, hidden), kind = 'back';
    const next = raw[k + 1];
    const quiet = day > knownSince && ![0, 1, 2, 3, 4].some((n) => uploadDays.has(shiftDay(day, n)));
    if (quiet && g > Math.max(8 * med, 50000) && next != null && next < 3 * med + 1000) { back = g - med; kind = 'relist'; }
    if (back > 0) { hidden = Math.max(0, hidden - back); fixes[day] = [g - back, g, kind]; }
  });
  return fixes;
}

// Snapshot from exactly N days ago, or the closest one up to 3 days older than that.
function snapshotFor(history, today, n) {
  for (let extra = 0; extra <= 3; extra++) {
    const day = shiftDay(today, n + extra);
    if (history.days[day]) return { day, snap: history.days[day] };
  }
  return null;
}

// ── Weekly history (kept forever, for long-range graphs) ──
// history-weekly.json = { days: { "YYYY-MM-DD": { channelId: [subscribers, views] } } }, one day per week
function loadWeekly(file, backupPath) {
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  // First run: one snapshot per week from earlier commits of the daily backup file
  const weekly = { days: {} };
  try {
    const log = execSync(`git log --reverse --format=%H -- "${backupPath}"`, { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
    let last = '';
    for (const hash of log) {
      let snap;
      try { snap = JSON.parse(execSync(`git show ${hash}:"${backupPath}"`, { encoding: 'utf8', maxBuffer: 64e6 })); } catch { continue; }
      if (!snap.updatedAt) continue;
      const day = pacificDay(snap.updatedAt);
      if (last && day < shiftDay(last, -7)) continue;     // keep one per 7 days
      const d = {};
      for (const c of snap.creators || []) if (c.channelId && c.subscribers != null) d[c.channelId] = [c.subscribers, c.totalViews ?? null];
      if (Object.keys(d).length) { weekly.days[day] = d; last = day; }
    }
    console.log(`Seeded weekly history with ${Object.keys(weekly.days).length} week(s) from git backups`);
  } catch (e) {
    console.log('No git history for weekly seed:', e.message.split('\n')[0]);
  }
  return weekly;
}

// ── Static top-100 table rows ─────────────────────────────
// Same markup and number formatting as the live page, so the swap to the interactive
// table is invisible. Written between <!-- TOP100:START --> and <!-- TOP100:END -->.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
function fmtN(n) {
  if (n == null) return '—';
  const a = Math.abs(n); let s;
  if (a >= 1e9) s = (a / 1e9).toFixed(2).replace(/\.?0+$/, '') + 'B';
  else if (a >= 1e6) s = (a / 1e6).toFixed(2).replace(/\.?0+$/, '') + 'M';
  else if (a >= 1e3) s = Math.round(a / 1e3) + 'K';
  else s = a.toLocaleString('en-US');
  return (n < 0 ? '-' : '') + s;
}
function fmtSubs(n) {
  if (n == null) return '—';
  const a = Math.abs(n); let s;
  if (a >= 10e6) s = (a / 1e6).toFixed(1) + 'M';
  else if (a >= 1e6) s = (a / 1e6).toFixed(2) + 'M';
  else if (a >= 1e5) s = Math.round(a / 1e3) + 'K';
  else if (a >= 1e4) s = (a / 1e3).toFixed(1) + 'K';
  else if (a >= 1e3) s = (a / 1e3).toFixed(2) + 'K';
  else s = a.toLocaleString('en-US');
  return (n < 0 ? '-' : '') + s;
}
const fmtG = (n) => (n == null ? '—' : n === 0 ? '0' : (n > 0 ? '+' : '-') + fmtN(Math.abs(n)));
function tier(n, scale = 1) {
  if (n == null) return 't-none';
  if (n < 0) return 't-neg';
  for (const [min, cls] of [[200000, 't-mega'], [100000, 't-100k'], [50000, 't-big'], [25000, 't-good'], [10000, 't-small']]) if (n >= min * scale) return cls;
  return 't-none';
}
const LANG = { english: 'EN', spanish: 'ES', russian: 'RU', vietnamese: 'VI', german: 'DE', polish: 'PL', french: 'FR', japanese: 'JA', portuguese: 'PT', korean: 'KO', indonesian: 'ID', finnish: 'FI' };
const UPL = { yes: 'Active', rare: 'Rarely', no: 'Inactive' };
function staticRow(c, rank) {
  const lang = (c.language || 'English').trim().toLowerCase();
  const safeUrl = /^https?:\/\//i.test(c.url || '') ? c.url : '#';
  // the per-period value is always written now; null means "—" (e.g. after a growth reset), so no fallback
  const sd = c.subGrowth1d ?? null;
  const vd = c.viewGrowth1d ?? null;
  const pill = (d, scale) => (d == null ? '<span class="pill t-none">—</span>' : `<span class="pill ${tier(d, scale)}">${fmtG(d)}</span>`);
  const initial = esc((c.name || '?')[0].toUpperCase());
  const avatar = c.avatar
    ? `<img class="av" src="${esc(avatarUrl(c.avatar).replace(/=s\d+-/, '=s88-'))}" alt="${esc(c.name)}" loading="lazy" decoding="async" width="40" height="40" referrerpolicy="no-referrer" data-initial="${initial}">`
    : `<span class="av-ph">${initial}</span>`;
  const tags = `<span class="tag ${c.type === 'shorts' ? 'shorts' : 'regular'}">${c.type === 'shorts' ? 'Shorts' : 'Longform'}</span>`
    + (lang !== 'english' && lang !== 'curator' ? `<span class="tag lang" title="${esc(c.language)}">${esc(LANG[lang] || lang.slice(0, 2).toUpperCase())}</span>` : '');
  return `<tr data-id="${c.id}">`
    + `<td class="c-rank"><span class="rank${rank <= 3 ? ' r' + rank : ''}">${rank}</span></td>`
    + `<td class="c-name"><a class="ch" href="${c.channelId && pageSlug(c) ? 'c/' + esc(pageSlug(c)) : esc(safeUrl)}">${avatar}<span class="ch-text"><span class="ch-name">${esc(c.name)}</span><span class="tags">${tags}</span></span></a></td>`
    + `<td class="c-key"><span class="key-val"><span class="big">${fmtSubs(c.subscribers)}</span></span></td>`
    + `<td class="c-sub" data-label="Subscribers"><span class="big">${fmtSubs(c.subscribers)}</span></td>`
    + `<td class="c-views" data-label="Views"><span class="tnum">${fmtN(c.totalViews)}</span></td>`
    + `<td class="c-vpv" data-label="Views per video"><span class="tnum">${fmtN(c.medianViews)}</span></td>`
    + `<td class="c-uploads" data-label="Total uploads"><span class="tnum">${c.videoCount == null ? '—' : c.videoCount.toLocaleString('en-US')}</span></td>`
    + `<td class="c-recent" data-label="Uploads 24h"><span class="recent-n${c.uploads1d ? '' : ' zero'}">${c.uploads1d ?? '—'}</span></td>`
    + `<td class="c-g1" data-label="Sub growth">${pill(sd, 1)}</td>`
    + `<td class="c-g2" data-label="View growth">${pill(vd, 100)}</td>`
    + `<td class="c-upl" data-label="Uploading"><span class="status ${esc(c.uploading)}"><i></i>${UPL[c.uploading] || '—'}</span></td>`
    + `</tr>`;
}
function writeStaticTop(file, creators) {
  const html = fs.readFileSync(file, 'utf8');
  const start = html.indexOf('<!-- TOP100:START'), end = html.indexOf('<!-- TOP100:END -->');
  if (start < 0 || end < start) { console.log(`No TOP100 markers in ${file}, skipping static list`); return; }
  const startEnd = html.indexOf('-->', start) + 3;
  // START comment not closed before END: rewriting would duplicate the END marker, so leave the page alone
  if (startEnd > end) { console.log(`TOP100:START comment in ${file} is not closed, skipping static list`); return; }
  const top = creators.filter((c) => c.subscribers != null).sort((a, b) => b.subscribers - a.subscribers).slice(0, 100);
  const rows = top.map((c, i) => '\n          ' + staticRow(c, i + 1)).join('');
  let out = html.slice(0, startEnd) + rows + '\n          ' + html.slice(end);
  // Headline numbers in the overview tiles (the live page overwrites these on load)
  const sum = (k) => creators.reduce((a, c) => a + (c[k] || 0), 0);
  const active = creators.filter((c) => c.uploading === 'yes').length;
  const tiles = { 'k-count': creators.length.toLocaleString('en-US'), 'k-subs': fmtN(sum('subscribers')), 'k-views': fmtN(sum('totalViews')), 'k-active': `${active}` };
  for (const [id, text] of Object.entries(tiles)) {
    out = out.replace(new RegExp(`(<span class="kpi-val" id="${id}">)[^<]*(</span>)`), `$1${text}$2`);
  }
  fs.writeFileSync(file, out);
  console.log(`Wrote ${top.length} static rows into ${file}`);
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

  // 1. Read the current document (raw Firestore format, so untouched settings round-trip exactly)
  const res = await fetch(FS_URL, { headers: authHeader });
  if (!res.ok) throw new Error(`Firestore read failed: HTTP ${res.status}`);
  const doc = await res.json();
  const rawCreators = doc.fields?.creators?.arrayValue?.values || [];
  if (rawCreators.length < MIN_CREATORS) {
    throw new Error(`Only ${rawCreators.length} creators in ${DOC} — refusing to write. Check the database.`);
  }
  console.log(`Read ${rawCreators.length} creators from ${DOC} (updateTime ${doc.updateTime})`);

  // 1b. Last night's stats (Firestore only holds settings, plus stats for creators added since then)
  const prev = readJson(BACKUP_PATH, { creators: [] });
  const prevByCh = new Map(), prevById = new Map();
  for (const c of prev.creators || []) { if (c.channelId) prevByCh.set(c.channelId, c); if (Number.isInteger(c.id)) prevById.set(c.id, c); }

  // 2. Every creator: settings (raw Firestore fields) + stats (newest of Firestore / last backup)
  const entries = rawCreators.map((raw) => {
    const c = fromFs(raw);
    const f = raw.mapValue.fields;
    const old = (c.channelId && prevByCh.get(c.channelId)) || ((p) => (p && p.url === c.url ? p : null))(prevById.get(c.id));
    const src = old && (old.fetchedAt || 0) >= (c.fetchedAt || 0) ? old : c;
    const st = {};
    for (const k of STAT_KEYS) st[k] = src[k] ?? null;
    if (st.uploadsCapped == null) st.uploadsCapped = false;
    for (const k of [...STAT_KEYS, ...DEAD_FIELDS, 'avatar']) delete f[k];   // Firestore keeps settings only
    if (f.sbUrl && !f.sbUrl.stringValue) delete f.sbUrl;
    return { raw, f, c, st, old };
  });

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
  const ids = [...new Set(entries.filter((e) => e.id).map((e) => e.id))];
  const stats = await fetchStats(ids);

  // 3b. Recent uploads per channel (failures leave the previous numbers in place)
  const now = Date.now();
  const milestoneObservations = Object.create(null);
  const statIds = Object.keys(stats);
  let recentFailed = 0;
  for (let i = 0; i < statIds.length; i += 10) {
    await Promise.all(statIds.slice(i, i + 10).map(async (id) => {
      try { stats[id].recent = await recentUploads(id, now); }
      catch (err) { if (err.fatal) throw err; recentFailed++; }
    }));
    await sleep(100);
  }
  console.log(`Counted recent uploads for ${statIds.length - recentFailed} channels${recentFailed ? `, ${recentFailed} failed` : ''}`);

  // avatars live in a repo file next to the backup (channelId → short avatar path)
  const AVATARS_PATH = process.env.AVATARS_PATH || (BACKUP_PATH ? path.join(dir, 'avatars.json') : '');
  const avatars = readJson(AVATARS_PATH, {});

  // 4. Apply stats + the automatic name / upload status
  const today = pacificDay(now);
  const changes = [];
  let updated = 0, unchanged = 0, migrated = 0;
  const failed = [];
  for (const e of entries) {
    const s = e.id && stats[e.id];
    const { f, st, c } = e;
    if (e.id) f.channelId = strVal(e.id);
    if (!s) {
      failed.push(c.name);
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
      const { weekIds, uploadDays, uploadsKnownSince, medianIds, ...r } = s.recent;
      e.uploadDays = new Set(uploadDays); e.uploadsKnownSince = uploadsKnownSince; e.medianIds = medianIds;
      Object.assign(st, r);
      e.weekIds = weekIds;
    }
    st.fetchedAt = now;
    e.profile = s.profile;

    // name follows YouTube unless the owner locked it
    if (s.title && s.title.trim() && s.title !== c.name && !c.nameLocked) {
      changes.push({ day: today, channelId: e.id, kind: 'name', from: c.name, to: s.title });
      f.name = strVal(s.title);
    }
    // upload status from upload dates. First run: creators already marked "stopped" although they still
    // upload were set by hand (e.g. no longer GD) → keep those manual; everything else becomes automatic.
    if (s.recent) {
      const auto = autoUploading(st, now);
      let mode = c.uploadingMode;
      if (mode !== 'auto' && mode !== 'manual') {
        mode = c.uploading === 'no' && auto !== 'no' ? 'manual' : 'auto';
        f.uploadingMode = strVal(mode);
        migrated++;
      }
      if (mode === 'auto' && auto !== c.uploading) {
        changes.push({ day: today, channelId: e.id, kind: 'uploading', from: c.uploading || null, to: auto, name: s.title || c.name });
        f.uploading = strVal(auto);
      }
    }
  }
  console.log(`Stats changed for ${updated}, unchanged ${unchanged}, not found ${failed.length}`);
  if (failed.length) console.log('Not found:', failed.join(', '));
  if (migrated) console.log(`Set the upload-status mode for ${migrated} creators (first run of automatic statuses)`);
  console.log(`Automatic changes: ${changes.filter((x) => x.kind === 'name').length} names, ${changes.filter((x) => x.kind === 'uploading').length} upload statuses`);
  const goneNow = entries.filter((e) => (e.st.goneChecks || 0) >= 2).length;
  if (goneNow) console.log(`${goneNow} channel(s) YouTube hasn't found for 2+ nights (shown as unavailable)`);
  if (failed.length > entries.length / 2) {
    throw new Error('More than half the channels failed — not writing, something is wrong (quota? API key?).');
  }

  // 4b. History + windowed growth (subGrowth1d/7d/28d, viewGrowth1d/7d/28d)
  let history = null, overview = null;
  if (process.env.HISTORY_PATH) {
    history = loadHistory(process.env.HISTORY_PATH, BACKUP_PATH || 'backups/tracker-data.json');
    const snapToday = {};
    for (const e of entries) if (e.id && e.st.subscribers != null) snapToday[e.id] = [e.st.subscribers, e.st.totalViews];
    const have = {};
    // A growth reset set from the site (✕ / ↺) is a day before which history is ignored for that
    // channel, so a one-off jump can't come back. Windows that would reach past it show "—".
    const resetDay = (f, key) => (f[key] && 'stringValue' in f[key] ? f[key].stringValue : '');
    for (const n of WINDOWS) {
      const base = snapshotFor(history, today, n);
      have[n] = !!base;
      for (const e of entries) {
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
    writeJson(process.env.HISTORY_PATH, history);

    // view growth without unlisted / re-listed videos (see viewFixes)
    const hDays = Object.keys(history.days).sort();
    const allFixes = {};
    let fixedChannels = 0;
    for (const e of entries) {
      if (!e.id) continue;
      const vals = hDays.map((d) => history.days[d][e.id]?.[1] ?? null);
      const fx = viewFixes(hDays, vals, e.uploadDays || new Set(), e.uploadDays ? e.uploadsKnownSince : '9999');
      if (!Object.keys(fx).length) continue;
      allFixes[e.id] = fx; fixedChannels++;
      for (const n of WINDOWS) {
        const base = snapshotFor(history, today, n);
        if (!base || e.st[`viewGrowth${n}d`] == null) continue;
        let corr = 0;
        for (const [d, [shown, rawG]] of Object.entries(fx)) if (d > base.day && d <= today) corr += shown - rawG;
        e.st[`viewGrowth${n}d`] += corr;
      }
    }
    writeJson(path.join(path.dirname(process.env.HISTORY_PATH), 'view-fixes.json'), { updatedAt: new Date(now).toISOString(), fixes: allFixes });
    console.log(`View clean-up: ${fixedChannels} channel(s) had unlisted / re-listed videos taken out`);
    console.log(`History: ${Object.keys(history.days).length} day(s). Growth available for: ${WINDOWS.filter((n) => have[n]).map((n) => n + 'd').join(', ') || 'none yet'}`);

    // weekly snapshots, kept forever (graphs on the creator pages)
    const WEEKLY_PATH = process.env.HISTORY_WEEKLY_PATH || path.join(path.dirname(process.env.HISTORY_PATH), 'history-weekly.json');
    const weekly = loadWeekly(WEEKLY_PATH, BACKUP_PATH || 'backups/tracker-data.json');
    const lastWeek = Object.keys(weekly.days).sort().pop();
    if (!lastWeek || today >= shiftDay(lastWeek, -7)) weekly.days[today] = snapToday;
    writeJson(WEEKLY_PATH, weekly);
    console.log(`Weekly history: ${Object.keys(weekly.days).length} snapshot(s)`);

    // When each creator joined the tracker: the first snapshot it appears in (new ones: tonight).
    // Creators in the very first snapshot were there from the start, so they don't count as new.
    const allDays = [...new Set([...Object.keys(weekly.days), ...Object.keys(history.days)])].sort();
    const since = allDays[0] || today;
    for (const e of entries) {
      if (!e.id || e.st.addedAt) continue;
      e.st.addedAt = allDays.find((d) => (history.days[d] || weekly.days[d])?.[e.id]) || today;
    }
    // Whole-tracker totals for the site's overview: gains in each window (the same corrected per-creator
    // numbers as the table), how many grew / shrank, and the same-length window before for comparison.
    const snapAt = (day) => {
      for (let k = 0; k <= 3; k++) { const d = shiftDay(day, k); if (history.days[d]) return { day: d, snap: history.days[d] }; }
      for (let k = -3; k <= 3; k++) { const d = shiftDay(day, k); if (weekly.days[d]) return { day: d, snap: weekly.days[d] }; }
      return null;
    };
    const windows = {};
    for (const n of WINDOWS) {
      const w = { subs: 0, views: 0, up: 0, down: 0, flat: 0, measured: 0, prevSubs: null, prevViews: null };
      for (const e of entries) {
        const g = e.st[`subGrowth${n}d`], v = e.st[`viewGrowth${n}d`];
        if (g != null) { w.subs += g; w.measured++; if (g > 0) w.up++; else if (g < 0) w.down++; else w.flat++; }
        if (v != null) w.views += v;
      }
      const b1 = snapAt(shiftDay(today, n)), b2 = snapAt(shiftDay(today, 2 * n));
      if (have[n] && b1 && b2 && b2.day < b1.day) {
        let ps = 0, pv = 0;
        for (const [id, x] of Object.entries(b1.snap)) {
          const y = b2.snap[id]; if (!y) continue;
          if (x[0] != null && y[0] != null) ps += x[0] - y[0];
          if (x[1] != null && y[1] != null) {
            pv += x[1] - y[1];
            for (const [d, [shown, rawG]] of Object.entries(allFixes[id] || {})) if (d > b2.day && d <= b1.day) pv += shown - rawG;
          }
        }
        w.prevSubs = ps; w.prevViews = pv;
      }
      windows[n] = w;
    }
    const added = (days) => entries.filter((e) => e.st.addedAt && e.st.addedAt > since && e.st.addedAt >= shiftDay(today, days)).length;
    overview = { day: today, since, windows, added: { 1: added(1), 7: added(7), 28: added(28) } };
    console.log(`Overview: +${windows[1].subs} subs in 24h, ${added(28)} creators added in 28 days`);
  }

  // 4c. Highlights: this week's biggest uploads + the biggest single days in the daily history
  try {
    const weekIds = entries.flatMap((e) => e.weekIds || []);
    const vids = await videoDetails([...new Set([...weekIds, ...entries.flatMap((e) => e.medianIds || [])])]);
    // views per new video: the median of the channel's last 10 uploads (2+ days old, last 6 months).
    // The median, so one viral video doesn't make the channel look bigger than it is.
    const viewsById = new Map(vids.filter((v) => v.dur > 0).map((v) => [v.v, v.views]));
    let withMedian = 0;
    for (const e of entries) {
      if (!e.medianIds) continue;                       // not fetched tonight: keep last night's numbers
      const vs = e.medianIds.map((id) => viewsById.get(id)).filter((x) => x != null).sort((a, b) => a - b);
      if (vs.length >= 3) { e.st.medianViews = vs.length % 2 ? vs[(vs.length - 1) / 2] : Math.round((vs[vs.length / 2 - 1] + vs[vs.length / 2]) / 2); e.st.medianOf = vs.length; withMedian++; }
      else { e.st.medianViews = null; e.st.medianOf = vs.length; }
    }
    console.log(`Views per new video: worked out for ${withMedian} channels`);
    // recent videos per channel for the creator profiles (only channels whose uploads were read tonight)
    const byCh = new Map();
    for (const v of vids) { if (!v.c) continue; if (!byCh.has(v.c)) byCh.set(v.c, []); byCh.get(v.c).push(v); }
    for (const e of entries) if (e.medianIds || e.weekIds) e.videos = byCh.get(e.id) || [];
    // top 10 of each: posted in the last 24h / 7d × Shorts (3 min or less) / longform. Saved as one list;
    // the site splits it again. Live streams and premieres that haven't started (no length yet) are left out.
    const week = new Set(weekIds);
    const recent = vids.filter((v) => week.has(v.v) && v.at && v.at >= now - 7 * 864e5 && v.dur > 0).sort((a, b) => b.views - a.views);
    const keep = new Map();
    for (const days of [1, 7]) for (const shorts of [true, false]) {
      recent.filter((v) => v.at >= now - days * 864e5 && (v.dur <= 180) === shorts).slice(0, 10).forEach((v) => keep.set(v.v, v));
    }
    const topUploads = [...keep.values()].sort((a, b) => b.views - a.views);
    writeJson(path.join(dir, 'highlights.json'), { updatedAt: new Date(now).toISOString(), topUploads, overview });
    console.log(`Highlights: ${vids.length} uploads this week checked, top ${topUploads.length} saved`);
  } catch (err) {
    if (err.fatal) throw err;
    console.log('Highlights skipped:', err.message);
  }

  // automatic changes log (last 30 days) — the site shows it to the owner
  const CHANGES_PATH = path.join(dir, 'auto-changes.json');
  const log = readJson(CHANGES_PATH, { changes: [] });
  log.changes = [...changes, ...(log.changes || []).filter((x) => x.day !== today)].filter((x) => x.day >= shiftDay(today, 30));
  writeJson(CHANGES_PATH, log);

  const updatedAt = new Date().toISOString();
  if (AVATARS_PATH) {
    writeJson(AVATARS_PATH, avatars);
    console.log(`Wrote ${Object.keys(avatars).length} avatars to ${AVATARS_PATH}`);
  }

  // full creator objects (settings + stats + avatar) for the backup and the static rows
  const full = (e) => { const c = { ...fromFs(e.raw), ...e.st }; const a = avatars[e.id]; if (a) c.avatar = avatarUrl(a); return c; };

  // 5. The nightly file — what the site shows. Its docUpdateTime tells the site whether it is still
  //    current (no edits since), so it's rewritten after the save below with the saved version.
  const writeBackup = (docUpdateTime) => {
    if (!BACKUP_PATH) return;
    writeJson(BACKUP_PATH, { updatedAt, docUpdateTime: docUpdateTime || null, creators: entries.map(full) });
    console.log('Wrote backup to', BACKUP_PATH, docUpdateTime ? `(version ${docUpdateTime})` : '');
  };
  writeBackup(null);

  // 5b. Static top-100 rows inside index.html (for search engines and the first paint) + sitemap date
  if (process.env.SITE_HTML) writeStaticTop(process.env.SITE_HTML, entries.map(full));
  let pages = [];
  if (process.env.SITE_HTML) {
    try { pages = writeCreatorPages(path.join(path.dirname(process.env.SITE_HTML), 'c'), entries.map(full)); }
    catch (err) { console.log('Creator pages skipped:', err.message); }
  }
  if (process.env.SITE_HTML) {
    try { writeProfiles(path.join(path.dirname(process.env.SITE_HTML), 'v'), entries, now); }
    catch (err) { console.log('Profile files skipped:', err.message); }
  }
  if (process.env.SITEMAP) {
    const day = new Date().toISOString().slice(0, 10);
    const urls = [`  <url>\n    <loc>${SITE_URL}</loc>\n    <lastmod>${day}</lastmod>\n    <changefreq>daily</changefreq>\n    <priority>1.0</priority>\n  </url>`]
      .concat(pages.map((pg) => `  <url>\n    <loc>${SITE_URL}c/${pg.slug}</loc>${pg.changed ? `\n    <lastmod>${day}</lastmod>` : ''}\n  </url>`));
    fs.writeFileSync(process.env.SITEMAP, `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`);
  }

  const bytes = Buffer.byteLength(JSON.stringify(entries.map((e) => e.raw)));
  console.log(`Firestore creator list: ${entries.length} creators, ~${Math.round(bytes / 1024)} KB as JSON (settings only)`);
  if (DRY_RUN) { console.log('DRY_RUN=1 — not writing to Firestore.'); return; }

  // 6. Write back. updateMask = only these two fields; the updateTime precondition
  //    makes the write fail (instead of overwriting) if someone saved from the site mid-run.
  const qs = new URLSearchParams();
  qs.append('updateMask.fieldPaths', 'creators');
  qs.append('updateMask.fieldPaths', 'updatedAt');
  qs.append('currentDocument.updateTime', doc.updateTime);
  const w = await fetch(`${FS_URL}?${qs}`, {
    method: 'PATCH',
    headers: { ...authHeader, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fields: {
        creators: { arrayValue: { values: entries.map((e) => e.raw) } },
        updatedAt: { timestampValue: updatedAt },
      },
    }),
  });
  if (!w.ok) throw new Error(`Firestore write failed: HTTP ${w.status} ${await w.text()}`);
  const saved = await w.json().catch(() => ({}));
  console.log(`Saved ${entries.length} creators to ${DOC} at ${updatedAt}`);
  writeBackup(saved.updateTime);
  // Workflow-only evidence of this run's actual subscriber readings. Never deploy this sidecar.
  if (process.env.MILESTONE_OBSERVATIONS_PATH) {
    try { writeJson(process.env.MILESTONE_OBSERVATIONS_PATH, { updatedAt, observations: milestoneObservations }); }
    catch (err) { console.warn('Milestone observations skipped:', err.message); }
  }
}

main().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
