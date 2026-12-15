import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { detect, eligible, loadState, readJson, saveState } from './core.mjs';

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
    const out = arg || 'milestone-previews';
    const jobs = eligible(state, snapshot, PER_RUN);
    if (!jobs.length) { console.log('Nothing to preview'); return; }
    await fs.mkdir(out, { recursive: true });
    for (const { key, creator, event } of jobs) {
      const file = out + '/' + key.replace(':', '-');
      await fs.writeFile(file + '.png', await render(creator, event));
      await fs.writeFile(file + '.txt', caption(creator, event) + '\n');
    }
    console.log(`Rendered ${jobs.length} preview(s)`);
    return;
  }
  if (mode !== 'notify') throw new Error('Use detect, preview or notify');

  const jobs = eligible(state, snapshot, PER_RUN);
  if (!jobs.length) { console.log('No new milestones to announce'); return; }
  const repo = process.env.GITHUB_REPOSITORY;
  const owner = process.env.GITHUB_REPOSITORY_OWNER;
  if (!repo || !owner) throw new Error('GITHUB_REPOSITORY is not set (notify runs in GitHub Actions)');
  const { render, caption } = await import('./card.mjs');

  // one-time setup: the release that stores the card images, and the issue label (both safe to repeat)
  try { gh(['release', 'view', RELEASE, '--json', 'tagName']); }
  catch {
    gh(['release', 'create', RELEASE, '--prerelease', '--title', 'Milestone cards',
      '--notes', 'Card images for the milestone notifications (see issues labelled "milestone"). Used by the nightly job; safe to ignore.']);
  }
  gh(['label', 'create', LABEL, '--color', 'F6B524', '--description', 'A creator reached a subscriber milestone', '--force']);
  // milestones already announced (open or closed), in case an earlier run stopped before saving the queue
  const done = new Set();
  for (const i of JSON.parse(gh(['issue', 'list', '--label', LABEL, '--state', 'all', '--limit', '1000', '--json', 'body']))) {
    const m = /<!-- gd-milestone:([^ ]+) -->/.exec(i.body || ''); if (m) done.add(m[1]);
  }

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'cards-'));
  let opened = 0;
  for (const { key, creator, event } of jobs) {
    if (!done.has(key)) {
      const file = path.join(tmp, key.replace(':', '-') + '.png');
      await fs.writeFile(file, await render(creator, event));
      gh(['release', 'upload', RELEASE, file, '--clobber']);
      const img = `https://github.com/${repo}/releases/download/${RELEASE}/${path.basename(file)}`;
      const text = caption(creator, event), name = plain(creator.name), n = event.milestone.toLocaleString('en-US');
      const body = [
        marker(key),
        `@${owner} **${name}** just reached **${n} subscribers** (now #${creator.rank} on the tracker).`,
        '',
        `![Milestone card: ${n} subscribers](${img})`,
        '',
        '**Caption** (copy, then attach the image):',
        '~~~~',
        text.replace(/~~~~/g, '~ ~ ~ ~'),
        '~~~~',
        `[Download the image](${img}) · [Creator on the tracker](https://xtrapnation.github.io/Geometry-Dash-YouTuber-Tracker/#c=${creator.channelId})`,
        '',
        '_Close this issue once you\'ve posted it._',
      ].join('\n');
      const url = gh(['issue', 'create', '--title', `🎉 ${String(creator.name).replace(/@/g, '@\u200b')} hit ${n} subscribers`,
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

  // keep the queue in the repo (this step runs after the nightly commit)
  if (process.env.GITHUB_ACTIONS === 'true') {
    execFileSync('git', ['add', '--', statePath], { stdio: 'inherit' });
    execFileSync('git', ['commit', '-m', `Milestones announced: ${jobs.length}`], { stdio: 'inherit' });
    execFileSync('git', ['pull', '--rebase', '--autostash'], { stdio: 'inherit' });
    execFileSync('git', ['push'], { stdio: 'inherit' });
  }
}

run().catch(e => { console.error(e.message); process.exitCode = 1; });
