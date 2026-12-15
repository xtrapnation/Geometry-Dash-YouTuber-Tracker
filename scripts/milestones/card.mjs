import sharp from 'sharp';

const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
const graphemes = s => [...new Intl.Segmenter('en', {granularity:'grapheme'}).segment(String(s))].map(x => x.segment);
const clean = s => String(s ?? 'Unknown creator').replace(/[\x00-\x1f\x7f]/g, ' ').trim() || 'Unknown creator';

async function avatarImage(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.port || u.username || u.password ||
        !['yt3.ggpht.com', 'yt3.googleusercontent.com'].includes(u.hostname)) return null;
    const res = await fetch(u, { redirect:'error', signal:AbortSignal.timeout(6000) });
    if (!res.ok || !res.body) return null;
    const chunks = [];
    let size = 0;
    for await (const chunk of res.body) {
      size += chunk.length;
      if (size > 2_000_000) return null;
      chunks.push(Buffer.from(chunk));
    }
    return await sharp(Buffer.concat(chunks), {limitInputPixels: 4_000_000, failOn:'error'})
      .resize(300, 300, { fit:'cover' }).removeAlpha().png().toBuffer();
  } catch { return null; }
}

const rgb = (c, a = 1) => 'rgb(' + c.map(v => Math.round(v * a)).join(',') + ')';
export async function render(creator, event, getAvatar = avatarImage) {
  const name = clean(creator.name);
  const input = creator.avatar ? await getAvatar(creator.avatar) : null;
  let tone = [137, 67, 234], accent = [199, 255, 75];
  if (input) {
    const { dominant } = await sharp(input).stats();
    const raw = [dominant.r, dominant.g, dominant.b];
    if (Math.max(...raw) - Math.min(...raw) >= 24) {
      tone = raw.map(v => Math.round(24 + v * .86));
      const brightest = Math.max(...tone);
      accent = tone.map(v => Math.round(156 + v * 99 / brightest));
    }
  }
  const glyphs = graphemes(name);
  const label = esc(glyphs.length > 35 ? glyphs.slice(0, 34).join('') + '…' : name);
  const namePx = Math.max(28, Math.min(87, Math.floor(1060 / Math.min(35, glyphs.length))));
  const milestone = event.milestone.toLocaleString('en-US');
  const milestonePx = Math.min(180, Math.floor(1550 / milestone.length));
  const color = rgb(accent);
  const avatar = input ? '<image x="450" y="188" width="300" height="300" clip-path="url(#pfp)" xlink:href="data:image/png;base64,'
    + input.toString('base64') + '"/>' : '<text x="600" y="387" text-anchor="middle" fill="' + color + '" font-size="124">'
    + esc(glyphs[0]?.toUpperCase() ?? '?') + '</text>';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="1200" height="1200" viewBox="0 0 1200 1200">
  <defs>
    <pattern id="tiles" width="128" height="128" patternUnits="userSpaceOnUse"><rect x="4" y="4" width="120" height="120" rx="8" fill="none" stroke="#fff" stroke-opacity=".11" stroke-width="3"/><path d="M22 104V28h79M29 96h68V36" fill="none" stroke="#fff" stroke-opacity=".06" stroke-width="4"/></pattern>
    <radialGradient id="glow"><stop stop-color="${rgb(tone, .58)}"/><stop offset="1" stop-color="#0b0815"/></radialGradient>
    <clipPath id="pfp"><rect x="450" y="188" width="300" height="300" rx="64"/></clipPath>
  </defs>
  <rect width="1200" height="1200" fill="#10091e"/><rect width="1200" height="1200" fill="url(#glow)"/>
  <rect width="1200" height="1200" fill="url(#tiles)"/>
  <rect x="44" y="44" width="1112" height="1112" rx="32" fill="#100d18" fill-opacity=".29" stroke="${color}" stroke-opacity=".43" stroke-width="3"/>
  <g font-family="DejaVu Sans,sans-serif" font-weight="bold">
    <text x="87" y="118" fill="#fff" opacity=".8" font-size="24" letter-spacing="4">GD YOUTUBER TRACKER</text>
    <rect x="907" y="81" width="205" height="60" rx="15" fill="${color}"/>
    <text x="1009" y="124" text-anchor="middle" fill="#120f1b" font-size="36">#${creator.rank}</text>
    <rect x="441" y="179" width="318" height="318" rx="73" fill="#160f24" stroke="${color}" stroke-width="5"/>
    ${avatar}
    <text x="600" y="633" text-anchor="middle" fill="#fff" font-size="${namePx}">${label}</text>
    <text x="600" y="855" text-anchor="middle" fill="${color}" font-size="${milestonePx}">${milestone}</text>
    <text x="600" y="929" text-anchor="middle" fill="#fff" font-size="37" letter-spacing="10">SUBSCRIBERS</text>
    <path d="M458 1026H742" stroke="${color}" stroke-opacity=".55" stroke-width="3"/>
    <text x="600" y="1082" text-anchor="middle" fill="#fff" opacity=".8" font-size="23" letter-spacing="5">CREATOR MILESTONE</text>
  </g></svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

export function caption(creator, event) {
  const name = graphemes(clean(creator.name)).slice(0, 52).join('');
  return `🎉 ${name} hit ${event.milestone.toLocaleString('en-US')} subscribers on YouTube!\nRank #${creator.rank} on the GD YouTuber Tracker.\n\nhttps://xtrapnation.github.io/Geometry-Dash-YouTuber-Tracker/#c=${creator.channelId}\n#GeometryDash`;
}
