/*
 * 第三方资源导入实现域（S4-19 自 src/resource-import.js 整迁，
 * owner=src/resource-import.js，prep §0.4）。
 *
 * 从第三方链接导入资源内容。导入只在用户点击时发生：拉取到的内容会进入
 * 编辑器，仍需手动保存才发布。资源保存 sourceUrl 后，可在编辑器「从来源
 * 更新」重新拉取，因此公开链接始终由本机数据库提供，不会因为第三方源
 * 临时故障而不可用。
 *
 * 依赖集合与 base 相同（legado/legado-rules/proxy-rules/resources 的 KINDS/
 * tvbox/errors），仅改相对路径；本目录不复制 KINDS，不反向 import 根门面。
 */
import { HttpError } from '../../../infra/errors.js';
import {
  LEGADO_BOOK_SOURCE_KIND,
  parseBookSourceDocument,
  stringifyBookSources,
} from '../../legado/core/index.js';
import {
  RULE_TYPE_PROXY,
  isLegadoRuleType,
  normalizeRuleType,
  parseLegadoRuleDocument,
} from '../../legado/rules/index.js';

import { stringifyLegadoRules } from '../../legado/rules/merge.js';
import { normalizeRuleProviderYaml } from '../../proxy/service.js';
import { KINDS } from './constants.js';
import {
  collectTvboxWarnings,
  decodeTvboxPayload,
  fetchRemoteText,
  isTvboxMultiRepo,
  normalizeTvboxMultiRepoUrls,
  parseTvboxJson,
  resolveRelativeTvboxUrls,
  validateTvboxConfig,
} from '../../tvbox/core/index.js';
import type { FetchLike } from './service.js';

export interface ImportResourceOptions {
  url?: unknown;
  kind?: unknown;
  ruleType?: unknown;
  fetchImpl?: FetchLike | null;
  maxBytes?: number;
  signal?: AbortSignal;
}

export interface FetchedText {
  bytes?: number;
  finalUrl?: string;
  text?: string;
  contentType?: unknown;
  redirect?: unknown;
  [key: string]: unknown;
}

export interface ImportBaseResult {
  kind: string;
  ruleType?: string;
  bytes: number | undefined;
  finalUrl: string;
  suggestedName: string;
}

export interface ImportedResource extends ImportBaseResult {
  decodedKind?: string;
  warnings?: string[];
  content: string | undefined;
  format?: string;
  stats?: unknown;
}

/**
 * GitHub 的 blob / raw 页面地址返回 HTML，直接导入会失败。
 * 导入前统一转换为 raw.githubusercontent.com 地址；其他链接原样返回。
 */
export function normalizeImportUrl(value: unknown): string {
  const sourceUrl = String(value ?? '').trim();
  let parsed;
  try {
    parsed = new URL(sourceUrl);
  } catch {
    return sourceUrl;
  }
  if (!/^(?:www\.)?github\.com$/i.test(parsed.hostname)) return sourceUrl;
  const match = parsed.pathname.match(/^\/([^/]+)\/([^/]+)\/(?:blob|raw)\/(.+)$/);
  if (!match || !match[3]) return sourceUrl;
  return `https://raw.githubusercontent.com/${match[1]}/${match[2]}/${match[3]}`;
}

function suggestedNameFromUrl(finalUrl: string): string {
  try {
    const url = new URL(finalUrl);
    const last = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() || '');
    const base = last
      .replace(/\.(json|txt|list|ya?ml)$/i, '')
      .replace(/[._-]+/g, ' ')
      .trim();
    return base.slice(0, 80);
  } catch {
    return '';
  }
}

export function looksLikeHtml(text: unknown): boolean {
  const head = String(text || '')
    .trimStart()
    .slice(0, 200)
    .toLowerCase();
  return head.startsWith('<!doctype html') || head.startsWith('<html');
}

/**
 * 第三方规则集常见两种格式：逐行 text，或 rule-provider 的 YAML payload。
 * 资源编辑器统一保存逐行内容，输出时再按资源自身的 format 转换。
 */
export function convertRuleImportContent(text: unknown): string {
  const source = String(text ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n');
  if (!source.trim()) throw new HttpError(502, '链接内容为空');
  if (looksLikeHtml(source)) {
    throw new HttpError(502, '链接返回的是网页，不是规则内容');
  }

  const yaml = normalizeRuleProviderYaml(source);
  if (yaml.detected) {
    if (!yaml.converted) throw new HttpError(502, 'YAML 中没有可识别的 payload 规则');
    return yaml.content;
  }

  const hasRule = source.split('\n').some((line) => {
    const trimmed = line.trim();
    return (
      trimmed && !trimmed.startsWith('#') && !trimmed.startsWith('//') && !trimmed.startsWith(';')
    );
  });
  if (!hasRule) throw new HttpError(502, '链接中没有可识别的规则');
  return source.endsWith('\n') ? source : `${source}\n`;
}

function convertImportedContent(
  result: ImportBaseResult,
  fetched: FetchedText,
  resourceKind: string,
  resourceRuleType: string,
): ImportedResource {
  if (resourceKind === 'tvbox_json') {
    return importTvboxContent(result, fetched);
  }

  if (resourceKind === 'rules') {
    return importRulesContent(result, fetched, resourceRuleType);
  }

  if (resourceKind === LEGADO_BOOK_SOURCE_KIND) {
    return importBookSourceContent(result, fetched);
  }

  if (looksLikeHtml(fetched.text)) {
    throw new HttpError(502, '链接返回的是网页，不是可导入的文本');
  }
  return { ...result, content: fetched.text };
}

export interface RawImportSource {
  kind: string;
  ruleType?: string;
  bytes: number | undefined;
  finalUrl: string;
  suggestedName: string;
  text: string;
}

/** 来源同步：只走上游拉取链路（SSRF/重定向/体积/超时），内容交给手动保存同套归一化校验。 */
export async function fetchRawImportSource({
  url,
  kind,
  ruleType,
  fetchImpl,
  maxBytes,
  signal,
}: ImportResourceOptions = {}): Promise<RawImportSource> {
  const sourceUrl = normalizeImportUrl(url);
  if (!sourceUrl) throw new HttpError(400, '请填写第三方链接');
  const resourceKind = String(kind || '');
  if (!KINDS.includes(resourceKind)) throw new HttpError(400, '未知的资源类型');
  const resourceRuleType =
    resourceKind === 'rules' ? normalizeRuleType(String(ruleType || RULE_TYPE_PROXY)) : '';
  const fetched = await fetchRemoteText(sourceUrl, {
    userAgent: 'Sub-Deck ResourceImport',
    ...(fetchImpl ? { fetchImpl } : {}),
    ...(maxBytes ? { maxBytes } : {}),
    ...(signal ? { signal } : {}),
  });
  return {
    kind: resourceKind,
    ...(resourceKind === 'rules' ? { ruleType: resourceRuleType } : {}),
    bytes: fetched.bytes,
    finalUrl: fetched.finalUrl,
    suggestedName: suggestedNameFromUrl(fetched.finalUrl),
    text: String(fetched.text ?? ''),
  };
}

export async function importResourceFromUrl({
  url,
  kind,
  ruleType,
  fetchImpl,
  maxBytes,
  signal,
}: ImportResourceOptions = {}): Promise<ImportedResource> {
  const sourceUrl = normalizeImportUrl(url);
  if (!sourceUrl) throw new HttpError(400, '请填写第三方链接');
  // 3.0 不保留 1.19 前的 mihomo_rules 别名；迁移后的库只有 rules。
  const resourceKind = String(kind || '');
  if (!KINDS.includes(resourceKind)) throw new HttpError(400, '未知的资源类型');
  const resourceRuleType =
    resourceKind === 'rules' ? normalizeRuleType(String(ruleType || RULE_TYPE_PROXY)) : '';

  const fetched = await fetchRemoteText(sourceUrl, {
    userAgent: 'Sub-Deck ResourceImport',
    ...(fetchImpl ? { fetchImpl } : {}),
    ...(maxBytes ? { maxBytes } : {}),
    ...(signal ? { signal } : {}),
  });
  const result = {
    kind: resourceKind,
    ...(resourceKind === 'rules' ? { ruleType: resourceRuleType } : {}),
    bytes: fetched.bytes,
    finalUrl: fetched.finalUrl,
    suggestedName: suggestedNameFromUrl(fetched.finalUrl),
  };

  return convertImportedContent(result, fetched, resourceKind, resourceRuleType);
}

function importTvboxContent(result: ImportBaseResult, fetched: FetchedText): ImportedResource {
  const decoded = decodeTvboxPayload(fetched.text);
  const config = parseTvboxJson(decoded.text, '导入的 TVBox 配置');
  if (isTvboxMultiRepo(config)) {
    /*
     * 多仓索引保存为 TVBox 源，聚合时展开为 urls。导入时就把相对子地址
     * 按最终响应地址转成绝对地址，避免来源重定向后基准地址不一致。
     */
    const warnings: never[] = [];
    const urls = normalizeTvboxMultiRepoUrls(config.urls, {
      baseUrl: fetched.finalUrl,
      label: '导入的 TVBox 多仓',
      warnings,
    });
    if (!urls.length) {
      throw new HttpError(502, '导入的 TVBox 多仓中没有可用的单资源地址');
    }
    config.urls = urls;
    return {
      ...result,
      decodedKind: decoded.kind,
      warnings,
      content: `${JSON.stringify(config, null, 2)}\n`,
    };
  }
  validateTvboxConfig(config, '导入的 TVBox 配置');
  // 资源保存后会脱离来源地址；导入时把所有相对资源路径解析为绝对地址。
  resolveRelativeTvboxUrls(config, fetched.finalUrl);
  const warnings: string[] = [];
  collectTvboxWarnings(config, '导入的 TVBox 配置', warnings);
  return {
    ...result,
    decodedKind: decoded.kind,
    warnings,
    content: `${JSON.stringify(config, null, 2)}\n`,
  };
}

function importRulesContent(
  result: ImportBaseResult,
  fetched: FetchedText,
  resourceRuleType: string,
): ImportedResource {
  if (!isLegadoRuleType(resourceRuleType)) {
    return {
      ...result,
      format: 'text',
      content: convertRuleImportContent(fetched.text),
    };
  }
  if (looksLikeHtml(fetched.text)) {
    throw new HttpError(502, '链接返回的是网页，不是规则 JSON');
  }
  let parsed;
  try {
    parsed = parseLegadoRuleDocument(fetched.text, resourceRuleType);
  } catch (err) {
    const error = err as { message?: string } | null | undefined;
    throw new HttpError(502, error?.message || '规则 JSON 解析失败');
  }
  if (parsed.errors.length) {
    throw new HttpError(502, parsed.errors[0]);
  }
  if (!parsed.items.length) {
    throw new HttpError(502, '链接中没有可用的规则');
  }
  return {
    ...result,
    warnings: parsed.warnings,
    content: stringifyLegadoRules(parsed.items),
    stats: parsed.stats,
  };
}

function importBookSourceContent(result: ImportBaseResult, fetched: FetchedText): ImportedResource {
  if (looksLikeHtml(fetched.text)) {
    throw new HttpError(502, '链接返回的是网页，不是书源 JSON');
  }
  let parsed;
  try {
    parsed = parseBookSourceDocument(fetched.text, '导入的书源');
  } catch (err) {
    const error = err as { message?: string } | null | undefined;
    throw new HttpError(502, error?.message || '书源 JSON 解析失败');
  }
  if (parsed.errors.length) {
    throw new HttpError(502, parsed.errors[0]);
  }
  if (!parsed.items.length) {
    throw new HttpError(502, '链接中没有可用的书源');
  }
  return {
    ...result,
    warnings: parsed.warnings,
    content: stringifyBookSources(parsed.items),
    stats: parsed.stats,
  };
}
