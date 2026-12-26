'use strict';

const REPOSITORY = 'yeguoyy/crosshair';
const RELEASES = 'https://github.com/' + REPOSITORY + '/releases';
const API = 'https://api.github.com/repos/' + REPOSITORY + '/releases';
const VERSION = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;

function newerVersion(a, b) {
  return a.localeCompare(b, 'en', { numeric: true }) > 0;
}

function installerName(version) {
  if (!VERSION.test(version)) throw new Error('版本号无效');
  return `Crosshair.Setup.${version}.exe`;
}

function decodeEntities(text) {
  const entities = { lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", nbsp: ' ', amp: '&' };
  return text.replace(/&(lt|gt|quot|apos|#39|nbsp|amp);/g, (_, name) => entities[name]);
}

// GitHub embeds escaped HTML in Atom. Only plain text reaches the workbench.
function atomText(content) {
  return decodeEntities(decodeEntities(content)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<h([1-6])\b[^>]*>/gi, (_, level) => '\n' + '#'.repeat(Number(level)) + ' ')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<\/(?:p|li|h[1-6]|div)>/gi, '\n')
    .replace(/<[^>]*>/g, ''));
}

function parseRelease(tag, body, date) {
  if (!tag?.startsWith('v') || !VERSION.test(tag.slice(1))) return null;
  const version = tag.slice(1);
  const metadata = {};
  const notes = [];
  for (const line of body.split(/\r?\n/)) {
    const text = line.trim();
    const field = /^(versionName|versionCode|exe-sha256)\s*[:：]\s*(.*)$/i.exec(text);
    if (field) metadata[field[1].toLowerCase()] = field[2].trim();
    else if (text && !/^#\s/.test(text)) notes.push(text);
  }
  if (metadata.versionname && metadata.versionname !== version) return null;
  const code = Number(metadata.versioncode);
  const digest = metadata['exe-sha256'];
  return {
    version,
    code: Number.isSafeInteger(code) && code > 0 ? code : 0,
    sha256: metadata.versionname && /^[a-f0-9]{64}$/i.test(digest) ? digest.toLowerCase() : null,
    date: date?.slice(0, 10) || '',
    notes: notes.join('\n').slice(0, 12000),
  };
}

function parseAtom(xml) {
  const releases = [];
  const prefix = RELEASES + '/tag/';
  for (const [, entry] of xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)) {
    const link = entry.match(/<link\b[^>]*href="([^"]+)"/i)?.[1];
    if (!link?.startsWith(prefix)) continue;
    const content = entry.match(/<content\b[^>]*>([\s\S]*?)<\/content>/i)?.[1];
    const date = entry.match(/<updated>([^<]+)<\/updated>/i)?.[1];
    const release = parseRelease(link.slice(prefix.length), atomText(content || ''), date);
    if (release) releases.push(release);
  }
  return releases;
}

function recent(releases) {
  const unique = new Map();
  for (const release of releases) {
    if (release) unique.set(release.version, release);
  }
  if (!unique.size) throw new Error('暂无可用版本信息');
  return [...unique.values()].sort((a, b) =>
    b.version.localeCompare(a.version, 'en', { numeric: true })).slice(0, 8);
}

async function fetchReleases(request, currentVersion) {
  async function get(url, method = 'GET') {
    const response = await request(url, { method, signal: AbortSignal.timeout(15000), cache: 'no-store' });
    if (!response.ok) throw new Error('GitHub HTTP ' + response.status);
    return response;
  }

  try {
    const feed = await get(RELEASES + '.atom');
    const releases = recent(parseAtom(await feed.text()));
    // Atom omits the prerelease flag. Only the current stable release serves this versioned asset.
    if (newerVersion(releases[0].version, currentVersion)) {
      await get(RELEASES + '/latest/download/' + installerName(releases[0].version), 'HEAD');
    }
    return releases;
  } catch {
    const response = await get(API + '?per_page=20');
    const data = await response.json();
    return recent(data.filter(item => !item.draft && !item.prerelease)
      .map(item => parseRelease(item.tag_name, item.body || '', item.published_at)));
  }
}

module.exports = { RELEASES, installerName, newerVersion, fetchReleases };
