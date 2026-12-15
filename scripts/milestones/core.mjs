import fs from 'node:fs';
import path from 'node:path';

export const MIN = 50_000;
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
  const out = [MIN, 75_000].filter(n => previous < n && n <= current);
  for (const [start, end, step] of [
    [100_000, 1_000_000, 100_000], [1_250_000, 5_000_000, 250_000],
    [5_500_000, 10_000_000, 500_000], [11_000_000, current, 1_000_000]
  ]) {
    for (let n = Math.max(start, (Math.floor(previous / step) + 1) * step);
      n <= Math.min(end, current); n += step) out.push(n);
  }
  return out;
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
