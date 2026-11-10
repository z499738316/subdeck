import { HEALTH_MAX_BYTES, HEALTH_TIMEOUT_MS } from '../constants.js';
import { resolveToolIo } from '../io.js';
import { clipText, decodeHtmlEntities, htmlToText } from './text.js';

export function scoreApiCandidate(url, evidence) {
  const haystack = `${url} ${evidence}`;
  let score = 0;
  if (/provide\/vod/i.test(url)) score += 6;
  if (/api\.php/i.test(url)) score += 4;
  if (/[?&]ac=(list|videolist|detail)/i.test(url) || /ac=(list|videolist|detail)/i.test(url))
    score += 3;
  if (/at=(json|xml)/i.test(url)) score += 2;
  if (/collect|caiji|采集/i.test(haystack)) score += 2;
  if (/api|vod|json|xml/i.test(url)) score += 1;
  if (/\.(css|js|png|jpe?g|gif|svg|ico|woff2?|ttf|mp4|m3u8)(\?|$)/i.test(url)) score -= 5;
  return score;
}

export function extractApiCandidates(html, baseUrl) {
  const source = decodeHtmlEntities(String(html ?? ''));
  const found = new Map();

  const add = (rawValue, evidence = '') => {
    const raw = String(rawValue ?? '').trim();
    if (!raw || raw.length > 2048) return;
    if (!/api|vod|provide|collect|caiji|json|xml/i.test(`${raw} ${evidence}`)) return;
    let resolved;
    try {
      resolved = new URL(raw, baseUrl);
    } catch {
      return;
    }
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return;
    resolved.hash = '';
    const href = resolved.href;
    const score = scoreApiCandidate(href, evidence);
    if (score <= 0) return;
    const previous = found.get(href);
    if (!previous || previous.score < score) {
      found.set(href, {
        url: href,
        score,
        evidence: clipText(evidence.replace(/\s+/g, ' ').trim(), 120),
      });
    }
  };

  const attrRe = /\b(?:href|src|data-[\w-]+)\s*=\s*["']([^"']+)["']/gi;
  let match;
  while ((match = attrRe.exec(source))) {
    add(match[1], source.slice(Math.max(0, match.index - 80), match.index + match[0].length + 80));
  }

  const urlRe = /(?:https?:)?\/\/[^\s"'<>\\]+/gi;
  while ((match = urlRe.exec(source))) {
    add(match[0], source.slice(Math.max(0, match.index - 60), match.index + match[0].length + 60));
  }

  const relativeRe = /["'](\/[^"'<> ]*(?:api|provide\/vod)[^"'<> ]*)["']/gi;
  while ((match = relativeRe.exec(source))) {
    add(match[1], source.slice(Math.max(0, match.index - 60), match.index + match[0].length + 60));
  }

  return [...found.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, 20)
    .map(({ url, evidence, score }) => ({ url, evidence, score }));
}

export function commonApiGuesses(finalUrl) {
  let origin;
  try {
    origin = new URL(finalUrl).origin;
  } catch {
    return [];
  }
  return [
    `${origin}/api.php/provide/vod/at/json/`,
    `${origin}/api.php/provide/vod/?ac=list`,
    `${origin}/api.php/provide/vod/`,
  ].map((url) => ({ url, note: '常见苹果CMS 路径，需探测确认，不能直接当作可用接口' }));
}

export function withAcList(rawUrl) {
  const url = new URL(rawUrl);
  if (!url.searchParams.has('ac')) url.searchParams.set('ac', 'list');
  return url.href;
}

export function parseCmsJson(text) {
  const value = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value;
}

export function summarizeCmsJson(data) {
  const classes = Array.isArray(data.class)
    ? data.class
    : Array.isArray(data.classes)
      ? data.classes
      : [];
  const list = Array.isArray(data.list) ? data.list : Array.isArray(data.data) ? data.data : [];
  const classNames = classes
    .map((item) => (item && (item.type_name || item.name || item.type_id)) || '')
    .map((item) => String(item).trim())
    .filter(Boolean)
    .slice(0, 40);
  const titles = list
    .map((item) => (item && (item.vod_name || item.name || item.title)) || '')
    .map((item) => String(item).trim())
    .filter(Boolean)
    .slice(0, 10);
  const playFroms = [];
  for (const item of list) {
    const value = item && (item.vod_play_from || item.play_from);
    if (!value) continue;
    for (const part of String(value).split('$$$')) {
      const name = part.trim();
      if (name && !playFroms.includes(name)) playFroms.push(name);
    }
  }
  const total = Number(data.total ?? data.pagecount ?? data.count ?? list.length);
  return {
    isCms: classes.length > 0 || list.length > 0,
    classes: classNames,
    total: Number.isFinite(total) ? total : list.length,
    sampleTitles: titles,
    playFroms: playFroms.slice(0, 12),
    fields: Object.keys(data).slice(0, 30),
  };
}

export function summarizeCmsXml(text) {
  const source = String(text ?? '');
  const looksLikeXml = /<\s*(rss|list|xml|videos?)\b/i.test(source.slice(0, 3000));
  if (!looksLikeXml) return null;
  const classes = [];
  const classRe = /<\s*ty\b[^>]*>([\s\S]*?)<\s*\/\s*ty\s*>/gi;
  let match;
  while ((match = classRe.exec(source)) && classes.length < 40) {
    const name = htmlToText(match[1]).trim();
    if (name) classes.push(name);
  }
  const titles = [];
  const nameRe = /<\s*name\b[^>]*>([\s\S]*?)<\s*\/\s*name\s*>/gi;
  while ((match = nameRe.exec(source)) && titles.length < 10) {
    const name = htmlToText(match[1]).trim();
    if (name) titles.push(name);
  }
  const totalMatch = source.match(/<list\b[^>]*\btotal=["']?(\d+)/i);
  return {
    isCms: classes.length > 0 || titles.length > 0 || looksLikeXml,
    classes,
    total: totalMatch ? Number(totalMatch[1]) : titles.length,
    sampleTitles: titles,
    playFroms: [],
    fields: ['xml'],
  };
}

/**
 * 识别 CMS JSON/XML 响应。返回 { tvbox: true }、{ summary, format } 或 null。
 * 与旧 toolProbeTvboxApi / probeCmsSite 的内联分支完全一致。
 */
export function detectCmsResponse(text) {
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      const data = parseCmsJson(text);
      if (data) {
        if (Array.isArray(data.sites) || Array.isArray(data.urls)) {
          return { tvbox: true };
        }
        return { summary: summarizeCmsJson(data), format: 'json' };
      }
    } catch {
      /* 继续尝试 XML */
    }
  }
  const summary = summarizeCmsXml(text);
  return summary ? { summary, format: 'xml' } : null;
}

/** 对单个 TVBox 采集接口做可用性探测；不抛出业务错误。 */
export async function probeCmsSite(api, ctx) {
  const started = Date.now();
  let response;
  try {
    response = await resolveToolIo(ctx).fetchRemoteText(withAcList(api), {
      maxBytes: HEALTH_MAX_BYTES,
      timeoutMs: HEALTH_TIMEOUT_MS,
      userAgent: 'Sub-Deck AI Assistant',
      headers: {
        accept: 'application/json,application/xml,text/xml,text/plain,*/*',
      },
    });
  } catch (err) {
    return { ok: false, latencyMs: Date.now() - started, error: clipText(err.message, 200) };
  }

  const text = response.text.trim();
  const detected = detectCmsResponse(text);
  if (detected?.tvbox) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      error: '返回的是 TVBox 配置，不是 CMS 采集接口',
    };
  }
  if (!detected) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      bytes: response.bytes,
      error: '响应不是可识别的 CMS JSON/XML',
    };
  }
  const { summary, format } = detected;
  return {
    ok: summary.isCms !== false,
    latencyMs: Date.now() - started,
    format,
    total: summary.total,
    classes: summary.classes.slice(0, 8),
    sampleTitles: summary.sampleTitles.slice(0, 3),
    playFroms: summary.playFroms.slice(0, 5),
  };
}
