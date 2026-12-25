// Files made only for the website, so a visit downloads as little as possible. Everything here is worked out from
// the files in backups/, which stay exactly as they are (other projects read those).
//
//   data/creators.json     the creator list with tonight's stats, packed (js/pack.js), plus the profile pictures
//                          needed first (top 100, top movers, top uploads, creators added in the last days). "handle" = the @handle a channel has now, when its link has another one
//   data/avatars.json      every profile picture, in the same order as the list
//   data/milestones.json   the newest subscriber milestones (the "Recently achieved" list)
//   data/front.json        for the front page of channelranks.com (its own repository): the ten biggest creators, the
//                          newest milestones and this week's most watched longform videos
//   data/names.json        for the search box there: every creator's name, page and subscribers, in the order of the ranks
//   v/<channel id>.json    "history": that creator's own daily numbers and rank (graphs, growth table)
//                          "c": their line of the list, so a link to them opens before the list is there (js/app.js)
//
// scripts/update-stats.mjs calls this every night. If something goes wrong the packed list is deleted instead of
// left out of date: the site then uses backups/tracker-data.json, just slower.
//
// By hand:  node scripts/site-data.mjs     rebuilds all of it from the last nightly update (no internet needed)

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const require = createRequire(import.meta.url);
const GDPack = require('../js/pack.js');
const GDMilestones = require('../js/milestones.js');
import { rankCreators, pageNames } from './creator-page.mjs';
import { isStream } from './lists.mjs';

const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
const isGone = (c) => (c.goneChecks || 0) >= 2;
const packAvatar = (u) => { const m = /^https:\/\/yt3\.(?:ggpht|googleusercontent)\.com\/([^=?#]+)=s\d+-c-k-c0x00ffffff-no-rj$/.exec(u || ''); return m ? m[1] : u; };
function writeFile(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const json = JSON.stringify(data) + '\n';
  fs.writeFileSync(file, json);
  return Buffer.byteLength(json);
}

// { daily, fixes } from the nightly history files in backups/
export function readHistory(dir) {
  const h = {
    daily: readJson(path.join(dir, 'history.json'), {}).days || {},
    fixes: readJson(path.join(dir, 'view-fixes.json'), {}).fixes || {},
  };
  // without it every creator would get an empty graph; better to leave the files alone (the site has a fallback)
  if (!Object.keys(h.daily).length) throw new Error('no daily history in ' + path.join(dir, 'history.json'));
  return h;
}

// Every creator's own history: Map of channel id →
//   { since, from, subs: [], views: [], rank: [], weekly: [], fixes }
// from (and since) = the first night in the history; the lists have one entry per day from there to the newest night
// (null where there's no number). weekly is always empty: pages opened before 26 December 2026 still ask for it.
export function creatorHistories(creators, { daily, fixes }) {
  const days = Object.keys(daily).sort();
  const from = days[0] || null, since = from;
  const pos = new Map();   // day → its place in the lists
  if (from) for (let t = Date.parse(from + 'T00:00:00Z'), end = Date.parse(days[days.length - 1] + 'T00:00:00Z'); t <= end; t += 864e5) pos.set(new Date(t).toISOString().slice(0, 10), pos.size);

  // Ranks are counted among the creators tracked now, in the order of the list (subscribers, then views: rankCreators in
  // creator-page.mjs). Ones that were added later (or missed a night) use their nearest known numbers, so an old rank is
  // measured against the same list as today's. The site has the same rules (ranksByDay in js/creator.js).
  const near = (id, i, now) => {
    const v = days.map((d) => daily[d][id]?.[i] ?? null), after = new Array(days.length);
    for (let k = days.length - 1, nxt = null; k >= 0; k--) { if (v[k] != null) nxt = v[k]; after[k] = nxt; }
    let prev = null; return v.map((x, k) => { if (x != null) prev = x; return x ?? after[k] ?? prev ?? now ?? 0; });
  };
  const all = creators.filter((c) => c.channelId && c.subscribers != null).map((c) => ({ id: c.channelId, no: c.id, subs: near(c.channelId, 0, c.subscribers), views: near(c.channelId, 1, c.totalViews) }));
  const ranks = days.map((_, k) => new Map(all.sort((a, b) => b.subs[k] - a.subs[k] || b.views[k] - a.views[k] || a.no - b.no).map((x, i) => [x.id, i + 1])));

  const out = new Map();
  for (const id of new Set(creators.map((c) => c.channelId).filter(Boolean))) {
    const subs = Array(pos.size).fill(null), views = [...subs], rank = [...subs];
    days.forEach((d, k) => {
      const x = daily[d][id]; if (!x) return;
      const i = pos.get(d);
      subs[i] = x[0]; views[i] = x[1] ?? null;
      if (x[0] != null) rank[i] = ranks[k].get(id) ?? null;
    });
    const h = { since, from, subs, views, rank, weekly: [] };
    if (fixes[id]) h.fixes = fixes[id];
    out.set(id, h);
  }
  return out;
}

// Every creator's own line of the list, with their rank: Map of channel id → the creator (nobody without a subscriber count)
export const ownLines = (creators) => new Map(rankCreators(creators).map((c, i) => [c.channelId, { ...c, avatar: c.avatar ? packAvatar(c.avatar) : undefined, _rank: i + 1 }]).filter(([id]) => id));

// The newest milestones, newest first: [[channel id, milestone, day], …]. Only a new highest count can pass one, so
// dipping under and back over doesn't count twice. Keeps enough for the list with all sizes and the 50K+ list.
// before: the events in last night's file. One that was found keeps its day. After 30 days, when the history doesn't go back to
// it any more, it leaves the list.
export function recentMilestones(creators, { daily }, before = [], keep = 150) {
  const days = Object.keys(daily).sort();
  before = before.filter((e) => !days.length || e[2] >= days[0]);
  const nights = days.map((d) => [d, daily[d]]);
  const events = [], found = new Map();       // channel id → milestone → day
  // (a full list: the ones that fell off its end can't come back a few days later than they were)
  const full = before.length >= keep ? before.reduce((d, e) => (e[2] < d ? e[2] : d), '9999') : '', end = full && new Date(Date.parse(full) + 7 * 864e5).toISOString().slice(0, 10);
  for (const [id, m, day] of before) { if (!found.has(id)) found.set(id, new Map()); found.get(id).set(m, day); }
  for (const c of creators) {
    if (!c.channelId || isGone(c)) continue;
    const had = found.get(c.channelId) || new Map(), now = new Map();
    let high = null;
    for (const [day, snap] of nights) {
      const subs = snap[c.channelId]?.[0]; if (subs == null) continue;
      if (high != null && subs > high) for (const m of GDMilestones.crossed(high, subs, { small: true })) now.set(m, day);
      if (high == null || subs > high) high = subs;
    }
    // (days that are still in the daily history are worked out again, in case it was corrected)
    for (const [m, day] of had) if (!days.length || day <= days[0]) now.set(m, day);
    for (const [m, day] of now) if (day >= end || had.has(m)) events.push([c.channelId, m, day]);
  }
  events.sort((a, b) => (a[2] === b[2] ? b[1] - a[1] : a[2] < b[2] ? 1 : -1));
  const big = new Set(events.filter((e) => GDMilestones.announceable(e[1])).slice(0, keep));
  return { since: days[0] || null, events: events.filter((e, i) => i < keep || big.has(e)) };
}

// The @handle a channel has now, where the link on the list doesn't have it (it changed, or the link goes by the channel's
// id): for the search. Only in data/creators.json, and it comes from last night's or tonight's v/<channel id>.json.
function newHandle(c, dir) {
  const now = c.channelId && readJson(path.join(dir, c.channelId + '.json'), {}).handle;
  if (!now || !/^@./.test(now)) return null;
  let at = (/youtube\.com\/(@[^/?#\s]+)/i.exec(c.url || '') || [])[1] || ''; try { at = decodeURIComponent(at); } catch { /* a stray % */ }
  return now.toLowerCase() === at.toLowerCase() ? null : now;
}

// data/creators.json. Throws (and removes the old file) rather than publish a list that doesn't unpack to exactly
// the same creators.
export function writeList(dataDir, { updatedAt, docUpdateTime, creators }, topUploads = []) {
  const file = path.join(dataDir, 'creators.json');
  try {
    const plain = JSON.parse(JSON.stringify(creators)).map(({ avatar, handle, ...c }) => { const h = newHandle(c, path.join(dataDir, '..', 'v')); return h ? { ...c, handle: h } : c; });
    const list = GDPack.pack(plain);
    if (!isDeepStrictEqual(GDPack.unpack(JSON.parse(JSON.stringify(list))), plain)) throw new Error('the packed list does not match the original');
    // Pictures for the creators a visitor sees first; the rest come from avatars.json a moment later. New creators
    // are in here too, so someone who comes back every day never needs that bigger file.
    const first = new Set([...creators].filter((c) => c.subscribers != null).sort((a, b) => b.subscribers - a.subscribers).slice(0, 100));
    const lately = new Date(Date.parse(updatedAt) - 5 * 864e5).toISOString().slice(0, 10);
    creators.filter((c) => c.addedAt >= lately).sort((a, b) => (a.addedAt < b.addedAt ? 1 : -1)).slice(0, 100).forEach((c) => first.add(c));
    for (const k of ['subGrowth', 'viewGrowth']) for (const w of [1, 7, 28]) creators.filter((c) => c[`${k}${w}d`] > 0 && !isGone(c)).sort((a, b) => b[`${k}${w}d`] - a[`${k}${w}d`]).slice(0, 8).forEach((c) => first.add(c));
    const ups = new Set(topUploads.map((v) => v.c));
    const pics = creators.map((c) => (c.avatar && (first.has(c) || ups.has(c.channelId)) ? packAvatar(c.avatar) : 0));
    return writeFile(file, { updatedAt, docUpdateTime: docUpdateTime || null, list, pics });
  } catch (err) {
    fs.rmSync(file, { force: true });
    throw err;
  }
}
export function writePictures(dataDir, { updatedAt, creators }) {
  return writeFile(path.join(dataDir, 'avatars.json'), { updatedAt, pics: creators.map((c) => (c.avatar ? packAvatar(c.avatar) : 0)) });
}
export function writeMilestones(dataDir, creators, history) {
  const file = path.join(dataDir, 'milestones.json');
  let before = [];
  try { before = JSON.parse(fs.readFileSync(file, 'utf8')).events.filter((e) => Array.isArray(e) && e.length === 3); } catch { /* the first time */ }
  return writeFile(file, recentMilestones(creators, history, before));
}

// data/front.json and data/names.json. A page name of '' means the creator has no page of their own.
//   front: { updatedAt, creators, top: [{ rank, name, page, subs, pic }], milestones: [{ name, page, pic, subs, day }],
//            videos: [{ id, title, name, page, views, at }] }
//   names: { updatedAt, list: [[name, page, subscribers] | 0, …] }   (0 = gone from YouTube, so the places stay right)
export function writeFront(dataDir, { updatedAt, creators }, { events = [] } = {}, topUploads = []) {
  const ranked = rankCreators(creators), names = pageNames(ranked), page = (c) => names.get(c.channelId) || '', byId = new Map(ranked.filter((c) => !isGone(c)).map((c) => [c.channelId, c]));
  const who = (c) => ({ name: c.name, page: page(c), pic: c.avatar ? packAvatar(c.avatar) : '' });
  const top = ranked.map((c, i) => ({ rank: i + 1, ...who(c), subs: c.subscribers, gone: isGone(c) })).filter((x) => !x.gone).slice(0, 10).map(({ gone, ...x }) => x);
  const milestones = events.filter(([id, m]) => GDMilestones.announceable(m) && byId.has(id)).slice(0, 8).map(([id, m, day]) => ({ ...who(byId.get(id)), subs: m, day }));
  // one video per creator. Without Shorts (their pictures are upright), live streams, and creators marked as not making the game any more
  const seen = new Set(), week = Date.parse(updatedAt) - 7 * 864e5;
  const videos = topUploads.filter((v) => v.dur > 180 && !isStream(v) && v.at >= week && byId.has(v.c) && byId.get(v.c).uploading !== 'no').sort((a, b) => b.views - a.views).filter((v) => !seen.has(v.c) && seen.add(v.c)).slice(0, 4)
    .map((v) => ({ id: v.v, title: v.t, name: byId.get(v.c).name, page: page(byId.get(v.c)), views: v.views, at: v.at }));
  return writeFile(path.join(dataDir, 'front.json'), { updatedAt, creators: creators.length, top, milestones, videos })
    + writeFile(path.join(dataDir, 'names.json'), { updatedAt, list: ranked.map((c) => (isGone(c) ? 0 : [c.name, page(c), c.subscribers])) });
}

// Run by hand: rebuild everything from the last nightly update
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), backups = path.join(root, 'backups'), data = path.join(root, 'data');
  const nightly = JSON.parse(fs.readFileSync(path.join(backups, 'tracker-data.json'), 'utf8'));
  const history = readHistory(backups), kb = (n) => `${Math.round(n / 1024)} KB`;
  console.log('data/creators.json  ', kb(writeList(data, nightly, readJson(path.join(backups, 'highlights.json'), {}).topUploads)));
  console.log('data/avatars.json   ', kb(writePictures(data, nightly)));
  console.log('data/milestones.json', kb(writeMilestones(data, nightly.creators, history)));
  console.log('data/front.json and names.json', kb(writeFront(data, nightly, readJson(path.join(data, 'milestones.json'), {}), readJson(path.join(backups, 'highlights.json'), {}).topUploads)));
  const lines = ownLines(nightly.creators); let n = 0;
  for (const [id, h] of creatorHistories(nightly.creators, history)) {
    const file = path.join(root, 'v', id + '.json'), prof = readJson(file, null);
    if (!prof) continue;    // made by the next nightly update
    const json = JSON.stringify({ ...prof, history: h, c: lines.get(id) });
    if (json !== fs.readFileSync(file, 'utf8')) { fs.writeFileSync(file, json); n++; }
  }
  console.log(`v/*.json              ${n} updated`);
}
