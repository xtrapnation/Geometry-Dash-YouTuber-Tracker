// How many YouTube units a night used, and on what: for the owner's Review window (js/admin.js).
//
//   backups/quota.json   { nights: [{ day, units: { stats, uploads, … }, searches, out }] }, newest first, 30 nights at most.
//                        day: in California, where YouTube's day begins · out: YouTube said that the day's units were used up
//
// All trackers together have 10,000 units a day. A search doesn't use any: YouTube counts those apart (100 a day).
// Numbers only, never a key or an address. Several runs on one day are added up.
import fs from 'node:fs';
import path from 'node:path';

const NIGHTS = 30;
let units = {}, searches = 0, out = false;

// One question to YouTube. kind: what it was for (the names are in js/admin.js), 'search' for a search
export const spend = (kind) => { if (kind === 'search') searches++; else units[kind] = (units[kind] || 0) + 1; };
// …which it didn't answer because the units (or the searches) of today are used up. That one isn't counted.
export const refused = (kind) => { if (kind === 'search') searches--; else { units[kind]--; out = true; } };

// Adds what was used since the last time to the file. It's only for the owner to look at, so it never stops an update.
export function saveUnits(dir) {
  if (!Object.values(units).some(Boolean) && !searches && !out) return;
  try {
    const file = path.join(dir, 'quota.json'), day = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
    let nights = []; try { nights = JSON.parse(fs.readFileSync(file, 'utf8')).nights.filter((n) => n?.day); } catch { /* the first time */ }
    const was = nights.find((n) => n.day === day), now = { day, units: { ...was?.units } };
    for (const [kind, n] of Object.entries(units)) if (n) now.units[kind] = (now.units[kind] || 0) + n;
    if (searches || was?.searches) now.searches = (was?.searches || 0) + searches;
    if (out || was?.out) now.out = true;
    nights = [now, ...nights.filter((n) => n !== was)].sort((a, b) => (a.day < b.day ? 1 : -1)).slice(0, NIGHTS);
    fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, JSON.stringify({ nights }) + '\n');
    units = {}; searches = 0; out = false;
  } catch (err) { console.log(`::warning::YouTube units not noted: ${err.message}`); }
}
