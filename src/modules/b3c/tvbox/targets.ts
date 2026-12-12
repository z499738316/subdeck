/* B3c TVBox 目标提取（复制旧实现，hash 走 b3c/hash）。 */
import {
  isTvboxMultiRepo,
  normalizeTvboxMultiRepoUrls,
  parseTvboxJson,
} from '../../tvbox/core/index.js';
import { sha1Hex } from '../hash.js';

const MAX_URL_LENGTH = 2048;

/** 可探测目标（不含完整 URL 之外的任何响应内容）。 */
export interface TvboxTarget {
  type: string;
  name: string;
  targetName: string;
  hash: string;
  url: string;
  host: string;
}

export interface TvboxTargetAnalysis {
  ok: boolean;
  reasonCode: string;
  url: string;
  host: string;
}

export interface TvboxTargetsResult {
  targets: TvboxTarget[];
  multiRepo: boolean;
  parseError: string;
}

export interface TargetDeps {
  clampText(value: unknown, max?: number): string;
}

/** 资源行最小只读形状（content/sourceUrl/name 来自资源视图）。 */
export type TvboxResourceLike = {
  content?: string | null;
  sourceUrl?: string | null;
  name?: string | null;
};

function hashOf(value: unknown): string {
  return sha1Hex(value);
}

export function analyzeTvboxTargetUrl(value: unknown): TvboxTargetAnalysis {
  const url = String(value ?? '').trim();
  const base = { ok: false, reasonCode: 'invalid_url', url: '', host: '' };
  if (!url || url.length > MAX_URL_LENGTH) return base;
  // eslint-disable-next-line no-control-regex -- 有意匹配 C0 控制字符与 DEL，替换/拒绝不可见字符
  if (/[\u0000-\u001f\u007f]/.test(url)) return base;
  if (url.includes('{{') || /@js|<js/i.test(url)) return base;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return base;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return base;
  if (parsed.username || parsed.password) return base;
  return { ok: true, reasonCode: '', url, host: parsed.hostname.toLowerCase() };
}

function resolveTargetUrl(value: unknown, baseUrl: string | null | undefined): string {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) return raw;
  if (!baseUrl) return raw;
  try {
    return new URL(raw, baseUrl).href;
  } catch {
    return raw;
  }
}

/**
 * 提取一个 TVBox 资源中的可探测目标：
 * - 单仓：sites[].api、lives[].url
 * - 多仓：索引 urls[].url（只探测子项 URL，不递归展开子仓内容）
 * 跳过 @js / 非 http(s) / 相对地址无法解析的条目。
 */
export function extractTvboxTargets(
  resource: TvboxResourceLike | null | undefined,
  deps: TargetDeps,
): TvboxTargetsResult {
  const content = resource?.content || '';
  const sourceUrl = resource?.sourceUrl;
  const baseUrl = sourceUrl && /^https?:\/\//i.test(sourceUrl) ? sourceUrl : '';
  let config;
  try {
    config = parseTvboxJson(content, 'TVBox 配置');
  } catch {
    return { targets: [], multiRepo: false, parseError: 'resource_parse_error' };
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    return { targets: [], multiRepo: false, parseError: 'resource_parse_error' };
  }
  const targets: TvboxTarget[] = [];
  const seen = new Set();
  const push = (type: string, name: unknown, rawUrl: unknown) => {
    const url = resolveTargetUrl(rawUrl, baseUrl);
    const analysis = analyzeTvboxTargetUrl(url);
    if (!analysis.ok) return;
    const hash = hashOf(`${type}\n${analysis.url}`);
    if (seen.has(hash)) return;
    seen.add(hash);
    targets.push({
      type,
      name: deps.clampText(name, 120),
      targetName: deps.clampText(name || analysis.host, 120),
      hash,
      url: analysis.url,
      host: analysis.host,
    });
  };

  if (isTvboxMultiRepo(config)) {
    let children: Array<{ name?: unknown; url?: unknown }>;
    try {
      children = normalizeTvboxMultiRepoUrls(config.urls, {
        baseUrl,
        label: `TVBox 资源「${resource?.name || ''}」`,
      });
    } catch {
      children = [];
    }
    for (const child of children) push('multirepo', child.name, child.url);
    return { targets, multiRepo: true, parseError: '' };
  }

  for (const site of Array.isArray(config.sites) ? config.sites : []) {
    if (!site || typeof site !== 'object') continue;
    push('site', site.name || site.key || '', site.api);
  }
  for (const live of Array.isArray(config.lives) ? config.lives : []) {
    if (!live || typeof live !== 'object') continue;
    push('live', live.name || live.group || '', live.url);
  }
  return { targets, multiRepo: false, parseError: '' };
}
