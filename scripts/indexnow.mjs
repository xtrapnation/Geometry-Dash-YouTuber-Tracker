// Tells Bing, Yandex and other IndexNow search engines which pages changed, so they crawl them sooner.
// Free, no account needed: the key below is public on purpose (search engines fetch <key>.txt from the site
// to check the ping really comes from us). Runs after the nightly commit; never fails the stats update.
//   node scripts/indexnow.mjs        homepage, the lists + creator pages new since the previous sitemap
//                                    (every page on Sundays, Pacific time)
//   node scripts/indexnow.mjs --all  every page in sitemap.xml
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { SITE_URL as SITE } from './creator-page.mjs';

const KEY = 'dabe202c539e21816916a0ae0517c850';
const locs = (xml) => [...(xml || '').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim()).filter((u) => u.startsWith(SITE));

const sitemap = fs.readFileSync('sitemap.xml', 'utf8'), now = locs(sitemap);
let before = null;
try { before = new Set(locs(execFileSync('git', ['show', 'HEAD~1:sitemap.xml'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }))); } catch (e) {}

const sunday = new Date().toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short' }) === 'Sun';
const all = process.argv.includes('--all') || sunday || !before;
const creator = (u) => u.startsWith(SITE + 'c/') && u !== SITE + 'c/';     // one creator's page (c/ itself is the list of all of them)
const urls = all ? now : now.filter((u) => !creator(u) || !before.has(u));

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

for (let i = 0; i < urls.length; i += 10000) {
  const urlList = urls.slice(i, i + 10000);
  const res = await fetch('https://api.indexnow.org/indexnow', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ host: new URL(SITE).host, key: KEY, keyLocation: `${SITE}${KEY}.txt`, urlList }),
    signal: AbortSignal.timeout(30e3)
  }).catch((e) => ({ ok: false, status: e.message }));
  // 200/202 = accepted; 403 = key file not reachable yet; 422 = a URL outside the site; 429 = too often
  console.log(`IndexNow: sent ${urlList.length} page(s)${all ? ' (full list)' : ''} -> ${res.status}`);
}
