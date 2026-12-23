import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { crossings, detect, eligible, loadState, MIN, rankCreators, readJson, saveState } from './core.mjs';
import { SITE_URL, pageNames, rankCreators as bySize } from '../creator-page.mjs';

// Modes:
//   detect   queue milestones crossed since the last run (runs before the nightly commit)
//   preview  render cards + captions into a folder (for checking by hand)
//   notify   open one GitHub issue per new milestone, with its card and a ready-to-copy caption,
//            so the owner gets an email / GitHub app notification and posts it themselves
const [mode, snapshotPath = 'backups/tracker-data.json',
  statePath = 'bot/milestones-state.json', arg] = process.argv.slice(2);

const RELEASE = 'milestone-cards';   // one release holds every card image (kept out of the repo's history)
const LABEL = 'milestone';
const PER_RUN = 10;                  // at most this many issues a night; the rest wait for the next run

// gh CLI (preinstalled on GitHub's runners). MILESTONE_GH swaps in a stand-in script for local tests.
function gh(args, opts = {}) {
  const [cmd, pre] = process.env.MILESTONE_GH ? [process.execPath, [process.env.MILESTONE_GH]] : ['gh', []];
  return execFileSync(cmd, [...pre, ...args], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'], ...opts });
}
// creator names are shown as plain text: no @mentions, links or formatting from a channel name
const plain = (t) => String(t ?? '').replace(/[\\`*_~[\]()<>#|!]/g, '\\$&').replace(/@/g, '@\u200b');
// for a post: the creator's own page (c/<handle>), which shows their picture when it's shared. ?ref= says in the Visitors
// window that somebody came from it
const trackerUrl = (id) => `${SITE_URL}#c=${id}`;
const shareLinks = (creators) => { const names = pageNames(bySize(creators)); return (c) => (names.has(c.channelId) ? `${SITE_URL}c/${names.get(c.channelId)}?ref=milestone` : trackerUrl(c.channelId)); };
const marker = (key) => `<!-- gd-milestone:${key} -->`;   // hidden in each issue, so a milestone is never announced twice

async function run() {
  const snapshot = readJson(snapshotPath);
  const proofPath = process.env.MILESTONE_OBSERVATIONS_PATH;
  if (process.env.GITHUB_ACTIONS === 'true' && !proofPath) throw new Error('Fresh subscriber evidence is required in Actions');
  if (proofPath) {
    const proof = readJson(proofPath);
    if (proof.updatedAt !== snapshot.updatedAt || !proof.observations) throw new Error('Subscriber evidence does not match the stats update');
    snapshot.freshObservations = proof.observations;
  }
  const state = loadState(statePath, mode === 'detect' && arg ? readJson(arg) : snapshot);
  if (mode === 'detect') {
    const n = detect(state, snapshot);
    saveState(statePath, state);
    console.log(`Queued ${n} new milestone(s)`);
    return;
  }
  if (mode === 'preview') {
    const { render, caption } = await import('./card.mjs');
    const out = arg || 'milestone-previews', link = shareLinks(snapshot.creators);
    const jobs = eligible(state, snapshot, PER_RUN);
    if (!jobs.length) { console.log('Nothing to preview'); return; }
    await fs.mkdir(out, { recursive: true });
    for (const { key, creator, event } of jobs) {
      const file = out + '/' + key.replace(':', '-');
      await fs.writeFile(file + '.png', await render(creator, event));
      await fs.writeFile(file + '.txt', caption(creator, event, link(creator)) + '\n');
    }
    console.log(`Rendered ${jobs.length} preview(s)`);
    return;
  }
  if (mode !== 'notify') throw new Error('Use detect, preview or notify');

  const repo = process.env.GITHUB_REPOSITORY;
  const owner = process.env.GITHUB_REPOSITORY_OWNER;
  if (!repo || !owner) throw new Error('GITHUB_REPOSITORY is not set (notify runs in GitHub Actions)');
  const card = await import('./card.mjs');
  const ctx = { repo, owner, card, link: shareLinks(snapshot.creators), tmp: await fs.mkdtemp(path.join(os.tmpdir(), 'cards-')) };
  setupRelease();
  let errors = 0;
  const opened = await announce(state, snapshot, ctx).catch((e) => { errors++; console.error('Milestone issues:', e.message); return 0; });
  await upcoming(state, snapshot, ctx).catch((e) => { errors++; console.error('Upcoming list:', e.message); });

  // keep the queue in the repo (this step runs after the nightly commit)
  if (process.env.GITHUB_ACTIONS === 'true') {
    execFileSync('git', ['add', '--', statePath], { stdio: 'inherit' });
    try { execFileSync('git', ['diff', '--cached', '--quiet']); }
    catch {
      execFileSync('git', ['commit', '-m', `Milestone bot: ${opened} announced`], { stdio: 'inherit' });
      // somebody else can push at the same moment, or the connection can fail: try again a few times
      for (let attempt = 1; ; attempt++) {
        try {
          execFileSync('git', ['pull', '--rebase', '--autostash'], { stdio: 'inherit' });
          execFileSync('git', ['push'], { stdio: 'inherit' });
          break;
        } catch (e) {
          if (attempt === 4) throw e;
          try { execFileSync('git', ['rebase', '--abort'], { stdio: 'ignore' }); } catch { /* there was nothing to undo */ }
          await new Promise((r) => setTimeout(r, attempt * 5000));
        }
      }
    }
  }
  if (errors) process.exitCode = 1;
}

const short = (n) => (n >= 1e6 ? +(n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? +(n / 1e3).toFixed(1) + 'K' : String(n));
const cardName = (channelId, milestone) => `${channelId}-${milestone}.png`;
const cardUrl = (ctx, file) => `https://github.com/${ctx.repo}/releases/download/${RELEASE}/${file}`;

// one-time setup: the release that stores the card images (safe to repeat)
function setupRelease() {
  try { gh(['release', 'view', RELEASE, '--json', 'tagName']); }
  catch {
    gh(['release', 'create', RELEASE, '--prerelease', '--title', 'Milestone cards',
      '--notes', 'Card images for the milestone notifications (see issues labelled "milestone"). Used by the nightly job; safe to ignore.']);
  }
}

// ── 1. One issue per milestone that was just reached ──
async function announce(state, snapshot, ctx) {
  const jobs = eligible(state, snapshot, PER_RUN);
  if (!jobs.length) { console.log('No new milestones to announce'); return 0; }
  gh(['label', 'create', LABEL, '--color', 'F6B524', '--description', 'A creator reached a subscriber milestone', '--force']);
  // milestones already announced (open or closed), in case an earlier run stopped before saving the queue
  const done = new Set();
  for (const i of JSON.parse(gh(['issue', 'list', '--label', LABEL, '--state', 'all', '--limit', '1000', '--json', 'body']))) {
    const m = /<!-- gd-milestone:([^ ]+) -->/.exec(i.body || ''); if (m) done.add(m[1]);
  }
  let opened = 0;
  for (const { key, creator, event } of jobs) {
    if (!done.has(key)) {
      const file = path.join(ctx.tmp, cardName(creator.channelId, event.milestone));
      await fs.writeFile(file, await ctx.card.render(creator, event));
      gh(['release', 'upload', RELEASE, file, '--clobber']);
      const img = cardUrl(ctx, path.basename(file));
      const text = ctx.card.caption(creator, event, ctx.link(creator)), name = plain(creator.name), n = event.milestone.toLocaleString('en-US');
      const body = [
        marker(key),
        `@${ctx.owner} **${name}** just reached **${n} subscribers** (now #${creator.rank} on the tracker).`,
        '',
        `![Milestone card: ${n} subscribers](${img})`,
        '',
        '**Caption** (copy, then attach the image):',
        '~~~~',
        text.replace(/~~~~/g, '~ ~ ~ ~'),
        '~~~~',
        `[Download the image](${img}) · [Creator on the tracker](${trackerUrl(creator.channelId)})`,
        '',
        '_Close this issue once you\'ve posted it._',
      ].join('\n');
      const url = gh(['issue', 'create', '--title', `🎉 ${String(creator.name).replace(/@/g, '@​')} hit ${n} subscribers`,
        '--label', LABEL, '--body', body]).trim();
      event.issue = url;
      opened++;
      console.log(`Opened ${url}`);
    }
    event.status = 'notified';
    event.notifiedAt = new Date().toISOString();
    saveState(statePath, state);   // saved after every issue, so a failure part-way never repeats one
  }
  console.log(`Announced ${opened} milestone(s)`);
  return opened;
}

// ── 2. "Upcoming milestones": one pinned issue, rewritten every night ──
// Speed = average daily subscriber gain over the daily history (up to the last 30 days, at least 3),
// so rounding by YouTube (3 significant figures) evens out. Channels not gaining are left out.
const UPCOMING_DAYS = 7;   // listed if expected within this many days
const PING_DAYS = 3;       // you get a notification when someone first comes within this many days
const UPCOMING_LABEL = 'upcoming-milestones';
const UPCOMING_MARK = '<!-- gd-upcoming-milestones -->';

function upcomingList(snapshot, history, now = Date.now()) {
  const days = Object.keys(history?.days || {}).sort();
  if (!days.length) return [];
  const last = days[days.length - 1], lastT = Date.parse(last + 'T12:00:00Z');
  const ranked = rankCreators(snapshot);
  const out = [];
  for (const [id, c] of ranked) {
    if (c.subscribers < 25_000) continue;
    const milestone = crossings(c.subscribers, Math.max(c.subscribers * 2, MIN + 1))[0];
    if (!milestone) continue;
    let first = null;
    for (const d of days) {
      if (lastT - Date.parse(d + 'T12:00:00Z') > 30 * 864e5) continue;
      const v = history.days[d][id]?.[0];
      if (Number.isFinite(v)) { first = [d, v]; break; }
    }
    const end = history.days[last][id]?.[0];
    if (!first || !Number.isFinite(end)) continue;
    const span = (lastT - Date.parse(first[0] + 'T12:00:00Z')) / 864e5;
    if (span < 3) continue;
    const perDay = (end - first[1]) / span;
    if (!(perDay > 0)) continue;
    const need = milestone - c.subscribers;
    const eta = need / perDay;
    if (eta > UPCOMING_DAYS) continue;
    out.push({ key: id + ':' + milestone, creator: c, milestone, need, perDay, eta, at: now + eta * 864e5 });
  }
  return out.sort((a, b) => a.eta - b.eta).slice(0, 40);
}

async function upcoming(state, snapshot, ctx) {
  const history = readJson(process.env.MILESTONE_HISTORY_PATH || 'backups/history.json');
  const list = upcomingList(snapshot, history);
  const day = (t) => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/Los_Angeles' });
  const when = (u) => (u.eta < 1 ? 'any day now' : `~${day(u.at)}`);

  // cards for everyone listed (same file the milestone issue will use later); upload only new ones
  const have = new Set((JSON.parse(gh(['release', 'view', RELEASE, '--json', 'assets'])).assets || []).map((a) => a.name));
  for (const u of list) {
    const name = cardName(u.creator.channelId, u.milestone);
    if (have.has(name)) continue;
    const file = path.join(ctx.tmp, name);
    await fs.writeFile(file, await ctx.card.render(u.creator, { milestone: u.milestone }));
    gh(['release', 'upload', RELEASE, file, '--clobber']);
  }

  const rows = list.map((u) => `| [${plain(u.creator.name)}](${trackerUrl(u.creator.channelId)}) | #${u.creator.rank} | ${short(u.creator.subscribers)} | **${short(u.milestone)}** | ${u.need.toLocaleString('en-US')} | +${Math.round(u.perDay).toLocaleString('en-US')}/day | ${when(u)} | [card](${cardUrl(ctx, cardName(u.creator.channelId, u.milestone))}) |`);
  const captions = list.map((u) => `**${plain(u.creator.name)} – ${short(u.milestone)}**\n~~~~\n${ctx.card.caption(u.creator, { milestone: u.milestone }, ctx.link(u.creator)).replace(/~~~~/g, '~ ~ ~ ~')}\n~~~~`);
  const body = [
    UPCOMING_MARK,
    `Creators expected to reach a subscriber milestone in the next ${UPCOMING_DAYS} days, based on their average daily growth. Rewritten every night; updated ${day(Date.now())}.`,
    '',
    list.length ? ['| Creator | Rank | Now | Milestone | Needs | Speed | Expected | Card |', '|---|---|---|---|---|---|---|---|', ...rows].join('\n')
      : '_Nobody is expected to reach a milestone in the next week._',
    '',
    'YouTube rounds public counts, so dates can be a day or two off either way. You get a separate issue with the card on the night each one actually crosses.',
    ...(list.length ? ['', '<details><summary>Captions, ready to copy</summary>', '', captions.join('\n\n'), '', '</details>'] : []),
    '',
    `_You're pinged in a comment when someone comes within ${PING_DAYS} days._`,
  ].join('\n');

  gh(['label', 'create', UPCOMING_LABEL, '--color', '29C2EE', '--description', 'Creators close to a subscriber milestone', '--force']);
  const open = JSON.parse(gh(['issue', 'list', '--label', UPCOMING_LABEL, '--state', 'open', '--limit', '20', '--json', 'number,body']))
    .find((i) => (i.body || '').includes(UPCOMING_MARK));
  let number = open?.number;
  if (number) gh(['issue', 'edit', String(number), '--body', body]);
  else {
    const url = gh(['issue', 'create', '--title', '📈 Upcoming milestones', '--label', UPCOMING_LABEL, '--body', body]).trim();
    number = Number(url.split('/').pop());
    try { gh(['issue', 'pin', String(number)]); } catch { /* pinning is optional */ }
  }

  // ping once per creator + milestone when they first come within PING_DAYS
  state.pinged ??= {};
  const cutoff = Date.now() - 60 * 864e5;
  for (const [k, t] of Object.entries(state.pinged)) if (Date.parse(t) < cutoff) delete state.pinged[k];
  const fresh = list.filter((u) => u.eta <= PING_DAYS && !state.pinged[u.key] && !state.events[u.key]);
  if (fresh.length) {
    gh(['issue', 'comment', String(number), '--body',
      `@${ctx.owner} coming up soon:\n\n` + fresh.map((u) => `- **${plain(u.creator.name)}** → ${short(u.milestone)} subscribers, ${when(u)} ([card](${cardUrl(ctx, cardName(u.creator.channelId, u.milestone))}))`).join('\n')]);
    for (const u of fresh) state.pinged[u.key] = new Date().toISOString();
  }
  saveState(statePath, state);
  console.log(`Upcoming: ${list.length} listed, ${fresh.length} new within ${PING_DAYS} days`);
}

run().catch(e => { console.error(e.message); process.exitCode = 1; });
