// Things any visitor can send: channel suggestions. (Visits are counted in js/visits.js.)
// Plain scripts that share one global scope, loaded in the order listed in index.html.
'use strict';

/* ═══════════════ SUGGEST A CHANNEL ═══════════════ */
// same channel = same @handle or UC… id, however the link is written
const chKey = (u) => { const m = /youtube\.com\/(?:(@[^/?#\s]+)|channel\/(UC[\w-]{22}))/i.exec(u || ''); if (!m) return null; if (m[2]) return m[2]; try { return decodeURIComponent(m[1]).toLowerCase(); } catch (e) { return m[1].toLowerCase(); } };
const trackedBy = (url) => { const k = chKey(url); return k ? state.creators.find((c) => chKey(c.url) === k || c.channelId === k || handleNow(c).toLowerCase() === k) || null : null; };
function suggestionId(url) {
  const k = chKey(url); if (k) return k;
  let m = /(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|live\/))([\w-]{11})/i.exec(url); if (m) return 'v_' + m[1];
  m = /youtube\.com\/(?:c|user)\/([^/?#\s]+)/i.exec(url); if (m) return 'u_' + m[1].toLowerCase();
  return null;
}
let sugClosing = 0, sugNo = 0;       // sugNo: which opening of the form this is. A late answer to an earlier one is ignored
function openSuggest() {
  clearTimeout(sugClosing); sugNo++;
  $('#sug-url').value = ''; $('#sug-note').value = '';
  $('#sug-msg').textContent = ''; $('#sug-msg').className = 'msg';
  $('#sug-send').disabled = false;
  $('#dlg-suggest').showModal();
  $('#sug-url').focus();
}
async function sendSuggestion() {
  const msg = $('#sug-msg');
  const no = sugNo, say = (text, kind) => { if (no !== sugNo) return; msg.textContent = text; msg.className = 'msg ' + (kind || ''); };
  let url = $('#sug-url').value.trim();
  if (/^@[^\s/?#]+$/.test(url)) url = 'youtube.com/' + url;      // just the @name is fine
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url.replace(/^\/+/, '');
  url = url.replace(/^http:/i, 'https:').replace(/^https:\/\/(www\.|m\.)?youtube\.com/i, 'https://www.youtube.com');
  const id = suggestionId(url);
  if (!id || !/^https:\/\/(www\.youtube\.com|youtu\.be)\//i.test(url)) { say('That doesn\'t look like a YouTube channel. Paste a link like https://www.youtube.com/@channel, or type its @name.', 'err'); return; }
  const have = trackedBy(url);
  if (have) { say(`${have.name} is already on the tracker.`, 'ok'); return; }
  const sent = (() => { try { return JSON.parse(localStorage.getItem('gd-sugg') || '[]').filter((t) => t > Date.now() - 864e5); } catch (e) { return []; } })();
  if (sent.length >= 10) { say('Thanks! That\'s plenty for today. Try again tomorrow.', 'err'); return; }
  const note = $('#sug-note').value.trim().slice(0, 300);
  const fields = { url: { stringValue: url.slice(0, 200) } };
  if (note) fields.note = { stringValue: note };
  $('#sug-send').disabled = true;
  try {
    const res = await fetch(`${FS_ROOT}/suggestions?documentId=${encodeURIComponent(id)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields }) });
    if (res.ok) {
      try { localStorage.setItem('gd-sugg', JSON.stringify([...sent, Date.now()])); } catch (e) {}
      say('Thanks! The channel will be checked tonight and reviewed soon after.', 'ok');
      if (no === sugNo) sugClosing = setTimeout(() => $('#dlg-suggest').close(), 2200);
      return;
    }
    if (res.status === 409) say('Someone already suggested this channel. It\'s in the queue.', 'ok');
    else if (res.status === 403) say('Suggestions aren\'t switched on yet. Please try again later.', 'err');
    else say('Couldn\'t send that right now. Please try again in a minute.', 'err');
  } catch (e) { say('Couldn\'t send that right now. Check your connection and try again.', 'err'); }
  if (no === sugNo) $('#sug-send').disabled = false;
}

// A copy of the page from before js/visits.js existed (the browser keeps one for a few minutes) goes on without counting.
// js/visits.js comes right after this file and puts the real ones in their place.
for (const name of ['trackVisit', 'trackSearch', 'startVisitCounting']) window[name] = () => {};
