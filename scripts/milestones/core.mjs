import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

// thresholds are shared with the website: js/milestones.js
const Milestones = createRequire(import.meta.url)('../../js/milestones.js');
// fail loudly (no milestones queued) if the shared file changes shape, instead of comparing against undefined
if (!Number.isSafeInteger(Milestones?.ANNOUNCE_MIN) || typeof Milestones.crossed !== 'function') {
  throw new Error('js/milestones.js must export ANNOUNCE_MIN and crossed()');
}

export const MIN = Milestones.ANNOUNCE_MIN;
const count = n => Number.isSafeInteger(n) && n >= 0 && n <= 10_000_000_000;
const channel = c => /^UC[\w-]{22}$/.test(c?.channelId ?? '');
const available = c => channel(c) && count(c.subscribers) && (c.goneChecks ?? 0) < 2;
const tracked = s => {
  if (!Array.isArray(s?.creators)) throw new Error('Invalid tracker snapshot');
  return s.creators;
};
const observed = (c, asOf) => available(c) && Number.isFinite(c.fetchedAt)
  && c.fetchedAt >= asOf - 3_600_000 && c.fetchedAt <= asOf;

export function crossings(previous, current) {
  if (!count(previous) || !count(current) || current < MIN || current <= previous) return [];
  return Milestones.crossed(previous, current);
}

export function observations(snapshot) {
  const asOf = Date.parse(snapshot.updatedAt);
  if (!Number.isFinite(asOf)) throw new Error('Invalid snapshot date');
  if (snapshot.freshObservations !== undefined) {
    return Object.fromEntries(tracked(snapshot).filter(c => {
      const row = snapshot.freshObservations[c.channelId];
      return observed(c, asOf) && row?.count === c.subscribers && row.at === c.fetchedAt;
    }).map(c => [c.channelId, { count: c.subscribers, at: c.fetchedAt }]));
  }
  return Object.fromEntries(tracked(snapshot).filter(c => observed(c, asOf))
    .map(c => [c.channelId, { count: c.subscribers, at: c.fetchedAt }]));
}

export function rankCreators(snapshot) {
  const ranked = tracked(snapshot).filter(c => count(c.subscribers))
    .sort((a, b) => b.subscribers - a.subscribers || (b.totalViews || 0) - (a.totalViews || 0) || a.id - b.id);
  const out = new Map();
  ranked.forEach((c, i) => { if (available(c) && !out.has(c.channelId)) out.set(c.channelId, { ...c, rank: i + 1 }); });
  return out;
}

export function detect(state, snapshot) {
  const now = observations(snapshot);
  const ranked = rankCreators(snapshot);
  let added = 0;
  // the counts of channels that weren't read for 30 days (removed, or gone from YouTube) aren't kept
  for (const [id, obs] of Object.entries(state.baseline)) if (!now[id] && obs.at <= Date.parse(snapshot.updatedAt) - 29 * 864e5) delete state.baseline[id];
  for (const [id, obs] of Object.entries(now)) {
    const prev = state.baseline[id];
    if (prev && prev.at >= obs.at) continue;
    state.baseline[id] = obs;
    if (!prev || !ranked.has(id)) continue;
    for (const milestone of crossings(prev.count, obs.count)) {
      const key = id + ':' + milestone;
      if (Object.hasOwn(state.events, key)) continue;
      state.events[key] = { channelId: id, milestone, detectedAt: snapshot.updatedAt, status: 'queued' };
      added++;
    }
  }
  return added;
}

export function eligible(state, snapshot, limit = 4) {
  const ranked = rankCreators(snapshot);
  const fresh = observations(snapshot);
  return Object.entries(state.events).sort((a, b) => a[1].detectedAt.localeCompare(b[1].detectedAt))
    .flatMap(([key, event]) => {
      const creator = ranked.get(event.channelId);
      return event.status === 'queued' && count(event.milestone) && event.milestone >= MIN
        && fresh[event.channelId]?.count >= event.milestone && creator?.subscribers >= event.milestone
        && key === event.channelId + ':' + event.milestone ? [{ key, event, creator }] : [];
    }).slice(0, limit);
}

export const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'));
export function loadState(p, previous) {
  if (!fs.existsSync(p)) return { version: 1, baseline: observations(previous), events: {} };
  const s = readJson(p);
  if (s?.version !== 1 || !s.baseline || !s.events) throw new Error('Invalid milestone state; refusing to reset it');
  return s;
}
export function saveState(p, s) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = p + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2) + '\n');
  fs.renameSync(tmp, p);
}

export async function publishOnce({ event, prepare, post, persist, now = () => new Date().toISOString() }) {
  if (event.status !== 'queued') throw new Error('Only queued events can be published');
  const mediaId = await prepare();
  event.status = 'attempting';
  event.attemptedAt = now();
  await persist(); // Must be durable before contacting the post endpoint.
  const postId = await post(mediaId);
  if (!/^\d+$/.test(postId ?? '')) throw new Error('X returned no post ID; reconcile before retrying');
  event.status = 'posted';
  event.postId = postId;
  event.postedAt = now();
  await persist();
}
