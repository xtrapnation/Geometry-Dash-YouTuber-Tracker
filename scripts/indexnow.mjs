// Tells Bing, Yandex and other IndexNow search engines which pages changed, so they crawl them sooner.
// Free, no account needed: the key below is public on purpose (search engines fetch KEY_FILE to check the ping
// really comes from us). It is at the root of channelranks.com, in the front page's repository,
// and all trackers share it. Runs after the nightly commit; never fails the stats update.
//   node scripts/indexnow.mjs        homepage, the lists + creator pages new since the previous sitemap
//                                    (every page on Sundays, Pacific time)
//                                    SITEMAP_BEFORE: a file with the previous one, which the workflow saves before it
//                                    commits (scripts/clean-history.mjs takes it out of the history right after)
//   node scripts/indexnow.mjs --all  every page in sitemap.xml
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { SITE_URL as SITE } from './creator-page.mjs';

const KEY = 'f67f18233fac04dfa6df0faeaa8d417f', KEY_FILE = `${new URL(SITE).origin}/${KEY}.txt`;
const locs = (xml) => [...(xml || '').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim()).filter((u) => u.startsWith(SITE));

const sitemap = fs.readFileSync('sitemap.xml', 'utf8'), now = locs(sitemap);
let before = null;       // null: not known, so nothing says which creators are new
try {
  const old = locs(process.env.SITEMAP_BEFORE ? fs.readFileSync(process.env.SITEMAP_BEFORE, 'utf8') : execFileSync('git', ['show', 'HEAD~1:sitemap.xml'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 28 }));
  if (old.length) before = new Set(old);
} catch (e) {}

const sunday = new Date().toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short' }) === 'Sun';
const all = process.argv.includes('--all') || sunday;
const creator = (u) => u.startsWith(SITE + 'c/') && u !== SITE + 'c/';     // one creator's page (c/ itself is the list of all of them)
const urls = all ? now : now.filter((u) => !creator(u) || (before && !before.has(u)));
if (!all && !before) console.log('IndexNow: the previous sitemap isn\'t there, so only the homepage and the lists are sent');

// GitHub needs a few minutes to put tonight's pages online, and a search engine that comes right away would find last
// night's, or nothing at all for a new creator. So wait until the sitemap that's online is tonight's: 6 minutes at most,
// because the job has a time limit and more to do after this.
const start = Date.now(), WAIT = 6 * 60e3;
for (let live = false; !live;) {
  const left = WAIT - (Date.now() - start);
  if (left <= 0) { console.log('IndexNow: tonight\'s sitemap isn\'t online yet, going ahead anyway'); break; }
  live = await fetch(`${SITE}sitemap.xml?t=${Date.now()}`, { signal: AbortSignal.timeout(Math.min(left, 20e3)) }).then(async (r) => r.ok && (await r.text()) === sitemap).catch(() => false);
  if (live) console.log(`IndexNow: tonight's pages are online (waited ${Math.round((Date.now() - start) / 1000)}s)`);
  else await new Promise((go) => setTimeout(go, Math.max(0, Math.min(20e3, WAIT - (Date.now() - start)))));
}

// A search engine that doesn't find the key remembers that, and refuses everything after it. So never send without it.
const keyThere = await fetch(KEY_FILE, { signal: AbortSignal.timeout(20e3) }).then(async (r) => r.status === 200 && (await r.text()).trim() === KEY).catch(() => false);
if (!keyThere) { console.log('::warning::IndexNow: the key file is not online, nothing sent'); process.exit(0); }

for (let i = 0; i < urls.length; i += 10000) {
  const urlList = urls.slice(i, i + 10000);
  const res = await fetch('https://api.indexnow.org/indexnow', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ host: new URL(SITE).host, key: KEY, keyLocation: KEY_FILE, urlList }),
    signal: AbortSignal.timeout(30e3)
  }).catch((e) => ({ ok: false, status: e.message }));
  // 200/202 = accepted; 403 = key file not reachable yet; 422 = a URL outside the site; 429 = too often
  console.log(`IndexNow: sent ${urlList.length} page(s)${all ? ' (full list)' : ''} -> ${res.status}`);
  if (![200, 202].includes(res.status)) console.log(`::warning::IndexNow answered ${res.status}: ${(await res.text?.().catch(() => '') || '').replace(/\s+/g, ' ').slice(0, 200)}`);
}
