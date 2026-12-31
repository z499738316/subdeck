/*
 * 虚拟客户端模拟响应解析与计数（Phase 4 批 2，F-6）：
 * - YAML 使用既有 `yaml` 默认选项（含默认别名上限），不放宽；JSON 使用内置 JSON.parse；
 * - 只解析一次并在计数后丢弃引用；解析产物不进入任何报告字段；
 * - 返回的计数只含数值，不含任何正文派生字符串。
 */
import { parse as parseYaml } from 'yaml';

export interface MihomoCounts {
  nodes: number;
  nodeProviders: number;
  groups: number;
  rules: number;
  ruleProviders: number;
}

export interface TvboxCounts {
  sources: number;
  sites: number;
  parses: number;
  lives: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function countArray(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

/** provider 段为映射时按键数计，为数组时按元素数计。 */
function countProvider(value: unknown): number {
  if (Array.isArray(value)) return value.length;
  if (isPlainObject(value)) return Object.keys(value).length;
  return 0;
}

export function parseProfileDocument(
  text: string,
): { ok: true; counts: MihomoCounts } | { ok: false } {
  let document: unknown;
  try {
    document = parseYaml(text);
  } catch {
    return { ok: false };
  }
  if (!isPlainObject(document)) return { ok: false };
  return {
    ok: true,
    counts: {
      nodes: countArray(document.proxies),
      nodeProviders: countProvider(document['proxy-providers']),
      groups: countArray(document['proxy-groups']),
      rules: countArray(document.rules),
      ruleProviders: countProvider(document['rule-providers']),
    },
  };
}

export function parseTvboxDocument(
  text: string,
  variant: 'multi' | 'single',
): { ok: true; counts: TvboxCounts } | { ok: false } {
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    return { ok: false };
  }
  if (!isPlainObject(document)) return { ok: false };
  if (variant === 'multi') {
    if (!Array.isArray(document.urls)) return { ok: false };
    return {
      ok: true,
      counts: { sources: document.urls.length, sites: 0, parses: 0, lives: 0 },
    };
  }
  if (!Array.isArray(document.sites)) return { ok: false };
  return {
    ok: true,
    counts: {
      sources: 0,
      sites: document.sites.length,
      parses: countArray(document.parses),
      lives: countArray(document.lives),
    },
  };
}

export function parseBookSourceDocument(text: string): { ok: true; count: number } | { ok: false } {
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    return { ok: false };
  }
  if (!Array.isArray(document)) return { ok: false };
  return { ok: true, count: document.length };
}

/** OpenAI/Anthropic 兼容模型清单：object:"list" + data[] 每项 id 为非空字符串。 */
export function parseModelListDocument(text: string): { ok: true; count: number } | { ok: false } {
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    return { ok: false };
  }
  if (!isPlainObject(document) || document.object !== 'list') return { ok: false };
  if (!Array.isArray(document.data)) return { ok: false };
  for (const item of document.data) {
    if (!isPlainObject(item)) return { ok: false };
    if (typeof item.id !== 'string' || item.id.length === 0) return { ok: false };
  }
  return { ok: true, count: document.data.length };
}
