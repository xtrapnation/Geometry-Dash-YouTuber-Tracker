// Subscriber milestones: one set of rules for the website and the milestone bot (scripts/milestones).
// The browser loads this as a plain script (window.GDMilestones); Node loads it with require().
// Change the thresholds here and both follow.
'use strict';

(function (root) {
  // Announced milestones (bot + website). Each band: [from, to, step]; the milestones are from, from+step, … up to `to`.
  // 50K–100K: 50K, 75K, 100K · 100K–1M: every 100K · 1M–5M: every 250K · 5M–10M: every 500K · 10M+: every 1M
  const ANNOUNCE_MIN = 50000;  // creators below this are never posted automatically
  const BANDS = [
    [50000, 100000, 25000],
    [100000, 1000000, 100000],
    [1000000, 5000000, 250000],
    [5000000, 10000000, 500000],
    [10000000, Infinity, 1000000],
  ];
  // Extra steps the website shows for smaller channels (never announced): 5K, 10K, 20K, 30K, 40K
  const SMALL_BANDS = [
    [5000, 10000, 5000],
    [10000, 50000, 10000],
  ];
  const bands = (opts) => (opts && opts.small ? SMALL_BANDS.concat(BANDS) : BANDS);

  // The first milestone above n. { small: true } includes the website-only steps below 50K.
  function next(n, opts) {
    let best = Infinity;
    for (const [from, to, step] of bands(opts)) {
      const m = Math.max(from, Math.floor(n / step) * step + step);
      if (m <= to && m < best) best = m;
    }
    return best === Infinity ? null : best;
  }
  // The last milestone at or below n (0 when there's none yet).
  function previous(n, opts) {
    let best = 0;
    for (const [from, to, step] of bands(opts)) {
      if (n < from) continue;
      const m = Math.min(to, Math.floor(n / step) * step);
      if (m >= from && m > best) best = m;
    }
    return best;
  }
  // Every milestone passed going from `before` to `after` (after > before), lowest first.
  function crossed(before, after, opts) {
    const out = [];
    for (let m = next(before, opts); m != null && m <= after; m = next(m, opts)) out.push(m);
    return out;
  }
  const announceable = (m) => m >= ANNOUNCE_MIN;

  const api = { ANNOUNCE_MIN, BANDS, SMALL_BANDS, next, previous, crossed, announceable };
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  else root.GDMilestones = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
