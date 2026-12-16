import { HttpError } from '../../../infra/errors.js';
import { HEALTH_MAX_BYTES, HEALTH_TIMEOUT_MS } from '../constants.js';
import { resolveToolIo } from '../io.js';
import { isToolTimeoutError } from '../read-limited.js';
import { clipText, decodeHtmlEntities, htmlToText } from './text.js';
import type { ToolContextView } from './shared.js';

/** CMS 响应摘要：字段由 summarizeCmsJson/summarizeCmsXml 归一产出。 */
type CmsSummary = {
  isCms: boolean;
  classes: string[];
  total: number;
  sampleTitles: string[];
  playFroms: string[];
  fields: string[];
};

/** 识别结果：tvbox=true 表示看起来是 TVBox 配置；否则给出 CMS 摘要与格式。 */
type CmsDetection =
  | { tvbox: true; summary?: CmsSummary; format?: string }
  | { tvbox?: false; summary: CmsSummary; format: string };

/** 单站点探测结果：成功/失败分支共用同一对象形状（键集与 base 一致）。 */
export type CmsProbeResult = {
  ok: boolean;
  latencyMs?: number;
  bytes?: number;
  error?: string;
  format?: string;
  total?: number;
  classes?: string[];
  sampleTitles?: string[];
  playFroms?: string[];
};

/** 候选接口视图：url/evidence/score 由 extractApiCandidates 产出（note 仅供展示字段读取）。 */
type ApiCandidate = { url: string; evidence: string; score: number; note?: unknown };

function scoreApiCandidate(url: string, evidence: string): number {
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

export function extractApiCandidates(html: unknown, baseUrl: unknown): ApiCandidate[] {
  const source = decodeHtmlEntities(String(html ?? ''));
  const found = new Map<string, ApiCandidate>();

  const add = (rawValue: unknown, evidence = '') => {
    const raw = String(rawValue ?? '').trim();
    if (!raw || raw.length > 2048) return;
    if (!/api|vod|provide|collect|caiji|json|xml/i.test(`${raw} ${evidence}`)) return;
    let resolved: URL;
    try {
      // 边界：baseUrl 为调用方传入的页面地址（base 同样直接交给 URL 构造器；非法值由 catch 回落）。
      resolved = new URL(raw, baseUrl as string | URL);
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
  let match: RegExpExecArray | null;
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

export function commonApiGuesses(finalUrl: unknown): Array<{ url: string; note: string }> {
  let origin: string;
  try {
    origin = new URL(String(finalUrl)).origin;
  } catch {
    return [];
  }
  return [
    `${origin}/api.php/provide/vod/at/json/`,
    `${origin}/api.php/provide/vod/?ac=list`,
    `${origin}/api.php/provide/vod/`,
  ].map((url) => ({ url, note: '常见苹果CMS 路径，需探测确认，不能直接当作可用接口' }));
}

export function withAcList(rawUrl: string): string {
  const url = new URL(rawUrl);
  if (!url.searchParams.has('ac')) url.searchParams.set('ac', 'list');
  return url.href;
}

export function parseCmsJson(text: string): Record<string, unknown> | null {
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  // 边界：JSON.parse 结果已判定为非数组对象；按既有动态字段读取（同 base）。
  return value as Record<string, unknown>;
}

export function summarizeCmsJson(data: Record<string, unknown>): CmsSummary {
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
  const playFroms: string[] = [];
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

export function summarizeCmsXml(text: unknown): CmsSummary | null {
  const source = String(text ?? '');
  const looksLikeXml = /<\s*(rss|list|xml|videos?)\b/i.test(source.slice(0, 3000));
  if (!looksLikeXml) return null;
  const classes: string[] = [];
  const classRe = /<\s*ty\b[^>]*>([\s\S]*?)<\s*\/\s*ty\s*>/gi;
  let match: RegExpExecArray | null;
  while ((match = classRe.exec(source)) && classes.length < 40) {
    const name = htmlToText(match[1]).trim();
    if (name) classes.push(name);
  }
  const titles: string[] = [];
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
export function detectCmsResponse(text: string): CmsDetection | null {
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

/** 探测失败文案：超时固定文案，其他只保留已脱敏的固定消息，不拼接目标信息。 */
function probeErrorMessage(err: unknown): string {
  if (isToolTimeoutError(err)) return '请求超时';
  if (err instanceof HttpError) {
    if (/超时/.test(err.message)) return '请求超时';
    return clipText(err.message, 200);
  }
  const name = (err as { name?: unknown } | null | undefined)?.name;
  return name === 'AbortError' || name === 'TimeoutError' ? '请求超时' : '请求失败';
}

/** 对单个 TVBox 采集接口做可用性探测；不抛出业务错误。 */
export async function probeCmsSite(api: string, ctx: unknown): Promise<CmsProbeResult> {
  const started = Date.now();
  const io = resolveToolIo(ctx as ToolContextView);
  let response;
  try {
    response = await io.fetchRemoteText(withAcList(api), {
      maxBytes: HEALTH_MAX_BYTES,
      timeoutMs: io.timeoutMs ?? HEALTH_TIMEOUT_MS,
      userAgent: 'Sub-Deck AI Assistant',
      headers: {
        accept: 'application/json,application/xml,text/xml,text/plain,*/*',
      },
    });
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      error: probeErrorMessage(err),
    };
  }

  const text = response.text.trim();
  const detected = detectCmsResponse(text);
  if (!detected) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      bytes: response.bytes,
      error: '响应不是可识别的 CMS JSON/XML',
    };
  }
  if (detected.tvbox) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      error: '返回的是 TVBox 配置，不是 CMS 采集接口',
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
