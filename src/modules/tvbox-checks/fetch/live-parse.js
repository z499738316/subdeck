/* S4-22 C2：M3U / TXT 直播列表解析（自 src/tvbox-checks.js 随迁，语义零改动）。 */

export function hostOf(value) {
  try {
    return new URL(String(value)).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function isUrlLike(value) {
  return /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(String(value || '').trim());
}

export function parseM3u(text, deps) {
  const lines = String(text || '')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/);
  const channels = [];
  const groups = new Set();
  let pending = null;
  let badLines = 0;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (/^#EXTM3U/i.test(line)) continue;
    if (/^#EXTINF/i.test(line)) {
      if (pending) badLines += 1;
      const comma = line.lastIndexOf(',');
      const head = comma >= 0 ? line.slice(0, comma) : line;
      const display = comma >= 0 ? line.slice(comma + 1).trim() : '';
      const attrs = {};
      for (const match of head.matchAll(/([A-Za-z0-9_-]+)="([^"]*)"/g)) {
        attrs[match[1].toLowerCase()] = match[2];
      }
      pending = {
        name: display || attrs['tvg-name'] || '',
        tvgId: attrs['tvg-id'] || '',
        group: attrs['group-title'] || '',
      };
      continue;
    }
    if (line.startsWith('#')) continue;
    if (!pending) {
      badLines += 1;
      continue;
    }
    if (!isUrlLike(line)) {
      badLines += 1;
      pending = null;
      continue;
    }
    const group = deps.clampText(pending.group, 120);
    if (group) groups.add(group);
    channels.push({
      name: deps.clampText(pending.name, 120),
      group,
      tvgId: deps.clampText(pending.tvgId, 120),
      host: hostOf(line),
      _url: line,
    });
    pending = null;
  }
  if (pending) badLines += 1;
  return {
    channels,
    groupCount: groups.size,
    badLines,
    parseStatus: channels.length ? 'ok' : 'no_channels',
    format: 'm3u',
  };
}

export function parseTxt(text, deps) {
  const lines = String(text || '')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/);
  const channels = [];
  const groups = new Set();
  let badLines = 0;
  let group = '';
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const genre = /^(.*?),(?:\s*)#genre#\s*$/i.exec(line);
    if (genre) {
      group = deps.clampText(genre[1], 120);
      if (group) groups.add(group);
      continue;
    }
    const comma = line.indexOf(',');
    if (comma <= 0) {
      badLines += 1;
      continue;
    }
    const name = deps.clampText(line.slice(0, comma), 120);
    const url = line.slice(comma + 1).trim();
    if (!name || !isUrlLike(url)) {
      badLines += 1;
      continue;
    }
    channels.push({
      name,
      group,
      tvgId: '',
      host: hostOf(url),
      _url: url,
    });
  }
  return {
    channels,
    groupCount: groups.size,
    badLines,
    parseStatus: channels.length ? 'ok' : 'no_channels',
    format: 'txt',
  };
}

/**
 * 解析 M3U / TXT 直播列表。坏行只计数并跳过，不影响其余频道。
 * 不保存完整频道 URL；返回的 _url 仅供本次运行的内存抽检使用。
 */
export function parseTvboxLiveList(text, deps) {
  const source = String(text || '');
  const trimmed = source.replace(/^\uFEFF/, '').trimStart();
  if (!trimmed) {
    return { channels: [], groupCount: 0, badLines: 0, parseStatus: 'no_channels', format: '' };
  }
  const isM3u = /^#EXTM3U/i.test(trimmed) || /^#EXTINF/im.test(trimmed);
  return isM3u ? parseM3u(source, deps) : parseTxt(source, deps);
}
