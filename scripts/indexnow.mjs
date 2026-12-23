// Tells Bing, Yandex and other IndexNow search engines which pages changed, so they crawl them sooner.
// Free, no account needed: the key below is public on purpose (search engines fetch <key>.txt from the site
// to check the ping really comes from us). Runs after the nightly commit; never fails the stats update.
//   node scripts/indexnow.mjs        homepage, the lists of the biggest creators + pages new since the previous sitemap
//                                    (every page on Sundays, Pacific time)
//   node scripts/indexnow.mjs --all  every page in sitemap.xml
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { SITE_URL as SITE, TOP_LIST, SPANISH_LIST } from './creator-page.mjs';

const KEY = 'dabe202c539e21816916a0ae0517c850';
const locs = (xml) => [...(xml || '').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim()).filter((u) => u.startsWith(SITE));

const now = locs(fs.readFileSync('sitemap.xml', 'utf8'));
let before = null;
try { before = new Set(locs(execFileSync('git', ['show', 'HEAD~1:sitemap.xml'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }))); } catch (e) {}

const sunday = new Date().toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short' }) === 'Sun';
const all = process.argv.includes('--all') || sunday || !before;
const nightly = [SITE, SITE + TOP_LIST, SITE + SPANISH_LIST];
const urls = all ? now : now.filter((u) => nightly.includes(u) || !before.has(u));

for (let i = 0; i < urls.length; i += 10000) {
  const urlList = urls.slice(i, i + 10000);
  const res = await fetch('https://api.indexnow.org/indexnow', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ host: new URL(SITE).host, key: KEY, keyLocation: `${SITE}${KEY}.txt`, urlList })
  }).catch((e) => ({ ok: false, status: e.message }));
  // 200/202 = accepted; 403 = key file not reachable yet; 422 = a URL outside the site; 429 = too often
  console.log(`IndexNow: sent ${urlList.length} page(s)${all ? ' (full list)' : ''} -> ${res.status}`);
}
