// The creator list in a compact form: one list per field instead of one object per creator, which more than
// halves the download. pack() and unpack() are exact opposites: every field and value survives, including fields
// added later. Used for data/creators.json (made by scripts/site-data.mjs) and for the copy the site keeps in
// the browser. The browser loads this as a plain script (window.GDPack); Node loads it with require().
'use strict';

(function (root) {
  const VERSION = 1;
  const YT = 'https://www.youtube.com/';
  // one character per creator for fields with few different values (type, language, upload counts, …)
  const CODES = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-_';
  const CODE_OF = new Map([...CODES].map((ch, i) => [ch, i]));
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const noSpaces = (s) => s.replace(/\s+/g, '');

  // Links are stored as what comes after youtube.com/. Many can be worked out from the creator's other fields:
  // 0 = /channel/<channel id>, 1 = /@<name without spaces>, 2 = the same in lower case. "=…" is a full link.
  function shortUrl(url, name, id) {
    if (typeof url !== 'string') return url;
    if (id && url === YT + 'channel/' + id) return 0;
    if (typeof name === 'string') {
      if (url === YT + '@' + noSpaces(name)) return 1;
      if (url === YT + '@' + noSpaces(name).toLowerCase()) return 2;
    }
    return url.startsWith(YT) && url[YT.length] !== '=' ? url.slice(YT.length) : '=' + url;
  }
  function fullUrl(u, name, id) {
    if (u === 0) return YT + 'channel/' + id;
    if (u === 1) return YT + '@' + noSpaces(name);
    if (u === 2) return YT + '@' + noSpaces(name).toLowerCase();
    if (typeof u !== 'string') return u;
    return u[0] === '=' ? u.slice(1) : YT + u;
  }

  // One field of every creator. The shape used depends on the values:
  //   { k: [values], s: 'one code per creator', z: code that means "doesn't have this field" }
  //   { d: [difference from the one before] }  whole numbers that go up steadily (the tracker ids)
  //   { t: [seconds] }                         times in ms that are all whole seconds
  //   { l: 12, a: [flat list] }                lists that are all the same length (uploads per week)
  //   { a: [], o: { position: value } }        a field few creators have (older versions of this file read it as "nobody has it")
  //   { a: [values] }                          anything else
  // plus m: [positions of the creators that don't have the field], where the shape can't say it itself.
  function packField(list, k) {
    const missing = [], codes = new Map();
    list.forEach((c, i) => { if (!has(c, k)) missing.push(i); });
    for (const c of list) { const j = has(c, k) ? JSON.stringify(c[k]) : ''; if (!codes.has(j)) codes.set(j, codes.size); if (codes.size > CODES.length) break; }
    if (codes.size <= CODES.length) {
      const f = { k: [...codes.keys()].map((j) => (j === '' ? null : JSON.parse(j))), s: list.map((c) => CODES[codes.get(has(c, k) ? JSON.stringify(c[k]) : '')]).join('') };
      if (missing.length) f.z = codes.get('');
      return f;
    }
    if (missing.length > list.length * 0.8) return { a: [], o: Object.fromEntries(list.flatMap((c, i) => (has(c, k) ? [[i, c[k]]] : []))) };
    const vals = list.map((c) => (has(c, k) ? c[k] : null)), m = missing.length ? { m: missing } : {};
    if (k === 'id' && vals.every(Number.isSafeInteger)) return { d: vals.map((v, i) => (i ? v - vals[i - 1] : v)), ...m };
    if (vals.every((v) => v === null || (Number.isSafeInteger(v) && v > 1e9 && v % 1000 === 0))) return { t: vals.map((v) => (v === null ? null : v / 1000)), ...m };
    const l = Array.isArray(vals[0]) ? vals[0].length : 0;
    if (l && !missing.length && vals.every((v) => Array.isArray(v) && v.length === l && v.every((x) => x === null || typeof x === 'number'))) return { l, a: vals.flat() };
    return { a: vals, ...m };
  }
  // A function that gives the field's value for creator i, or undefined when it doesn't have the field
  function fieldReader(f) {
    const miss = f.m ? new Set(f.m) : null;
    let get;
    if (f.s) get = (i) => { const n = CODE_OF.get(f.s[i]); return n === f.z ? undefined : f.k[n]; };
    else if (f.d) { const v = []; f.d.reduce((a, x, i) => (v[i] = a + x), 0); get = (i) => v[i]; }
    else if (f.t) get = (i) => (f.t[i] === null ? null : f.t[i] * 1000);
    else if (f.l) get = (i) => f.a.slice(i * f.l, (i + 1) * f.l);
    else if (f.o) get = (i) => f.o[i];
    else get = (i) => f.a[i];
    return miss ? (i) => (miss.has(i) ? undefined : get(i)) : get;
  }

  // → { v, n, ids, nu, f }: ids = the 22 characters after "UC" of every channel id in one string (spaces where a
  // creator has none), nu = name, link, name, link, …, f = the other fields. Pictures (avatar) are left out.
  function pack(creators) {
    const list = creators.map((c) => { const o = { ...c }; delete o.avatar; for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k]; return o; });
    const UC = /^UC[\w-]{22}$/;
    const out = { v: VERSION, n: list.length, ids: '', nu: [], f: {} };
    const special = { channelId: list.every((c) => UC.test(c.channelId || '') || !has(c, 'channelId')), nu: list.every((c) => typeof c.name === 'string' && has(c, 'url')) };
    if (special.channelId) out.ids = list.map((c) => (has(c, 'channelId') ? c.channelId.slice(2) : ' '.repeat(22))).join('');
    if (special.nu) out.nu = list.flatMap((c) => [c.name, shortUrl(c.url, c.name, c.channelId)]);
    const keys = new Set(list.flatMap((c) => Object.keys(c)));
    if (special.channelId) keys.delete('channelId');
    if (special.nu) { keys.delete('name'); keys.delete('url'); }
    for (const k of keys) out.f[k] = packField(list, k);
    return out;
  }
  // The creators again. pics: their pictures in the same order (short form), 0 where it isn't known yet.
  function unpack(p, pics) {
    if (!p || p.v !== VERSION || !(p.n >= 0)) throw new Error('unknown list format');
    const fields = Object.entries(p.f).map(([k, f]) => [k, fieldReader(f)]), out = new Array(p.n);
    for (let i = 0; i < p.n; i++) {
      const c = {};
      if (p.ids) { const id = p.ids.slice(i * 22, i * 22 + 22); if (id[0] !== ' ') c.channelId = 'UC' + id; }
      for (const [k, get] of fields) { const v = get(i); if (v !== undefined) c[k] = v; }
      if (p.nu.length) { c.name = p.nu[2 * i]; c.url = fullUrl(p.nu[2 * i + 1], c.name, c.channelId); }
      if (pics && pics[i]) c.avatar = pics[i];
      out[i] = c;
    }
    return out;
  }

  const api = { VERSION, pack, unpack };
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  else root.GDPack = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
