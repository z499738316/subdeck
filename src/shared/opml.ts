/**
 * D10：RSS / 播客订阅清单（OPML）。
 *
 * 资源内容统一保存为规范化 JSON：
 *   { version: 1, title, feeds: [{ title, xmlUrl, htmlUrl?, category? }] }
 * 公开地址渲染 OPML 2.0 XML；不抓取 feed、不代理音频。
 */

import { XMLBuilder } from 'fast-xml-parser';
import { isPlainObject } from './object.js';

export const OPML_KIND = 'opml';
export const OPML_CONTENT_TYPE = 'application/xml; charset=utf-8';
export const OPML_CONTENT_VERSION = 1;
export const OPML_MAX_FEEDS = 500;
export const OPML_MAX_TITLE = 100;
export const OPML_MAX_CATEGORY = 50;
export const OPML_MAX_URL = 1000;

/**
 * 校验错误明细（field 相对资源内容根）。
 */
interface OpmlErrorDetail {
  field: string;
  index?: number;
  message: string;
}

/**
 * 规范化后的单个 feed。
 */
interface OpmlFeed {
  title: string;
  xmlUrl: string;
  htmlUrl?: string;
  category?: string;
}

/**
 * 容错解析后的 OPML 内容：只保证对象且 feeds 为数组，字段仍可能是任意值。
 */
interface OpmlParsedContent {
  version?: unknown;
  title?: unknown;
  feeds?: unknown;
}

/**
 * 单次归一化校验的累积状态。
 */
interface OpmlValidationState {
  errors: string[];
  errorDetails: OpmlErrorDetail[];
  feeds: OpmlFeed[];
  seen: Set<string>;
}

interface CheckHttpUrlOptions {
  field: string;
  label: string;
  errors: string[];
  errorDetails: OpmlErrorDetail[];
  index?: number;
}

interface OpmlNormalizeResult {
  errors: string[];
  errorDetails: OpmlErrorDetail[];
  warnings: string[];
  value: string | null;
  parsed?: Record<string, unknown>;
  duplicates?: number;
}

/**
 * 文本字段归一：只接受字符串并 trim。
 */
function normalizeText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * 校验 http(s) URL 并记录错误明细。
 */
function checkHttpUrl(
  value: string,
  { field, label, errors, errorDetails, index }: CheckHttpUrlOptions,
): void {
  if (!value) {
    errors.push(`${label}不能为空`);
    errorDetails.push({ field, index, message: `${label}不能为空` });
    return;
  }
  if (value.length > OPML_MAX_URL) {
    errors.push(`${label}不能超过 ${OPML_MAX_URL} 个字符`);
    errorDetails.push({ field, index, message: `${label}不能超过 ${OPML_MAX_URL} 个字符` });
    return;
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    errors.push(`${label}不是合法的 URL`);
    errorDetails.push({ field, index, message: `${label}不是合法的 URL` });
    return;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    errors.push(`${label}只支持 http/https 地址`);
    errorDetails.push({ field, index, message: `${label}只支持 http/https 地址` });
    return;
  }
  if (parsed.username || parsed.password) {
    errors.push(`${label}不能包含账号密码`);
    errorDetails.push({ field, index, message: `${label}不能包含账号密码` });
  }
}

/**
 * 读取清单标题（raw.title 优先，其次 fallbackTitle）。
 */
function readListTitle(
  parsed: Record<string, unknown>,
  fallbackTitle: unknown,
  errors: string[],
  errorDetails: OpmlErrorDetail[],
): string {
  const title = normalizeText(parsed.title) || normalizeText(fallbackTitle);
  if (!title) {
    errors.push('清单标题不能为空');
    errorDetails.push({ field: 'title', message: '清单标题不能为空' });
  } else if (title.length > OPML_MAX_TITLE) {
    errors.push(`清单标题不能超过 ${OPML_MAX_TITLE} 个字符`);
    errorDetails.push({ field: 'title', message: `清单标题不能超过 ${OPML_MAX_TITLE} 个字符` });
  }
  return title;
}

/**
 * 校验并归一 feed 标题。
 */
function checkFeedTitle(
  feed: Record<string, unknown>,
  index: number,
  field: string,
  errors: string[],
  errorDetails: OpmlErrorDetail[],
): string {
  const feedTitle = normalizeText(feed.title);
  if (!feedTitle) {
    errors.push(`第 ${index + 1} 个 feed 标题不能为空`);
    errorDetails.push({ field: `${field}.title`, index, message: 'feed 标题不能为空' });
  } else if (feedTitle.length > OPML_MAX_TITLE) {
    errors.push(`第 ${index + 1} 个 feed 标题不能超过 ${OPML_MAX_TITLE} 个字符`);
    errorDetails.push({
      field: `${field}.title`,
      index,
      message: `feed 标题不能超过 ${OPML_MAX_TITLE} 个字符`,
    });
  }
  return feedTitle;
}

/**
 * 读取并校验 feed 分类；缺省返回空串。
 */
function readFeedCategory(
  feed: Record<string, unknown>,
  index: number,
  field: string,
  errors: string[],
  errorDetails: OpmlErrorDetail[],
): string {
  if (feed.category === undefined || feed.category === null) return '';
  if (typeof feed.category !== 'string') {
    errors.push(`第 ${index + 1} 个 feed 的分类必须是字符串`);
    errorDetails.push({
      field: `${field}.category`,
      index,
      message: 'feed 分类必须是字符串',
    });
    return '';
  }
  const category = feed.category.trim();
  if (category.length > OPML_MAX_CATEGORY) {
    errors.push(`第 ${index + 1} 个 feed 的分类不能超过 ${OPML_MAX_CATEGORY} 个字符`);
    errorDetails.push({
      field: `${field}.category`,
      index,
      message: `feed 分类不能超过 ${OPML_MAX_CATEGORY} 个字符`,
    });
  }
  return category;
}

/** 校验单个 feed 并（在合法且非重复时）追加到 state.feeds；返回去重计数 0/1。 */
function collectFeedItem(
  feed: Record<string, unknown>,
  index: number,
  state: OpmlValidationState,
): number {
  const { errors, errorDetails, feeds, seen } = state;
  const field = `feeds[${index}]`;
  if (!isPlainObject(feed)) {
    errors.push(`第 ${index + 1} 个 feed 必须是对象`);
    errorDetails.push({ field, index, message: `第 ${index + 1} 个 feed 必须是对象` });
    return 0;
  }
  const feedTitle = checkFeedTitle(feed, index, field, errors, errorDetails);
  const xmlUrl = normalizeText(feed.xmlUrl);
  checkHttpUrl(xmlUrl, {
    field: `${field}.xmlUrl`,
    label: `第 ${index + 1} 个 feed 的 xmlUrl`,
    errors,
    errorDetails,
    index,
  });
  const htmlUrl = normalizeText(feed.htmlUrl);
  if (htmlUrl) {
    checkHttpUrl(htmlUrl, {
      field: `${field}.htmlUrl`,
      label: `第 ${index + 1} 个 feed 的 htmlUrl`,
      errors,
      errorDetails,
      index,
    });
  }
  const category = readFeedCategory(feed, index, field, errors, errorDetails);
  if (!xmlUrl || !feedTitle) return 0;
  if (seen.has(xmlUrl)) return 1;
  seen.add(xmlUrl);
  const item: OpmlFeed = { title: feedTitle, xmlUrl };
  if (htmlUrl) item.htmlUrl = htmlUrl;
  if (category) item.category = category;
  feeds.push(item);
  return 0;
}

/**
 * 校验 feeds 数组结构并逐条归一化；feeds 非数组时返回 null。
 */
function collectNormalizedFeeds(
  parsed: Record<string, unknown>,
  {
    errors,
    errorDetails,
    warnings,
  }: { errors: string[]; errorDetails: OpmlErrorDetail[]; warnings: string[] },
): { feeds: OpmlFeed[]; duplicates: number } | null {
  if (!Array.isArray(parsed.feeds)) {
    errors.push('feeds 字段必须是数组');
    errorDetails.push({ field: 'feeds', message: 'feeds 字段必须是数组' });
    return null;
  }
  if (parsed.feeds.length === 0) {
    errors.push('订阅清单至少需要 1 个 feed');
    errorDetails.push({ field: 'feeds', message: '订阅清单至少需要 1 个 feed' });
  } else if (parsed.feeds.length > OPML_MAX_FEEDS) {
    errors.push(`订阅清单最多支持 ${OPML_MAX_FEEDS} 个 feed`);
    errorDetails.push({ field: 'feeds', message: `订阅清单最多支持 ${OPML_MAX_FEEDS} 个 feed` });
  }
  const state: OpmlValidationState = { errors, errorDetails, feeds: [], seen: new Set() };
  let duplicates = 0;
  parsed.feeds.forEach((feed, index) => {
    duplicates += collectFeedItem(feed, index, state);
  });
  if (duplicates > 0) {
    warnings.push(`已按 xmlUrl 去重 ${duplicates} 条，保留首次出现的条目`);
  }
  return { feeds: state.feeds, duplicates };
}

/**
 * 校验并归一化 OPML 资源内容。
 * 返回 value 为规范化 JSON 字符串；校验失败时 errors 非空、value 为 null。
 */
export function normalizeOpmlContent(
  raw: unknown,
  { fallbackTitle = '' }: { fallbackTitle?: unknown } = {},
): OpmlNormalizeResult {
  const errors: string[] = [];
  const errorDetails: OpmlErrorDetail[] = [];
  const warnings: string[] = [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(String(raw ?? ''));
  } catch {
    errors.push('订阅清单内容不是合法 JSON');
    errorDetails.push({ field: 'content', message: '订阅清单内容不是合法 JSON' });
    return { errors, errorDetails, warnings, value: null };
  }
  if (!isPlainObject(parsed)) {
    errors.push('订阅清单必须是一个 JSON 对象');
    errorDetails.push({ field: 'content', message: '订阅清单必须是一个 JSON 对象' });
    return { errors, errorDetails, warnings, value: null };
  }
  if (parsed.version !== undefined && parsed.version !== OPML_CONTENT_VERSION) {
    errors.push('订阅清单 version 只支持 1');
    errorDetails.push({ field: 'version', message: '订阅清单 version 只支持 1' });
  }

  const title = readListTitle(parsed, fallbackTitle, errors, errorDetails);
  const feedsResult = collectNormalizedFeeds(parsed, { errors, errorDetails, warnings });
  if (!feedsResult) return { errors, errorDetails, warnings, value: null };
  if (errors.length) return { errors, errorDetails, warnings, value: null };

  const value = {
    version: OPML_CONTENT_VERSION,
    title,
    feeds: feedsResult.feeds,
  };
  return {
    errors,
    errorDetails,
    warnings,
    value: `${JSON.stringify(value, null, 2)}\n`,
    parsed: value,
    duplicates: feedsResult.duplicates,
  };
}

/**
 * 容错解析已保存内容；损坏时返回空清单，公开地址仍输出合法 OPML。
 */
export function parseOpmlContent(raw: unknown): OpmlParsedContent | null {
  try {
    const parsed = JSON.parse(String(raw ?? ''));
    if (!isPlainObject(parsed) || !Array.isArray(parsed.feeds)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * 统计可用 feed 数与分类数。
 */
export function opmlStats(raw: unknown): { feeds: number; categories: number; entries: number } {
  const parsed = parseOpmlContent(raw);
  if (!parsed) return { feeds: 0, categories: 0, entries: 0 };
  // 边界：parseOpmlContent 已保证 feeds 是数组，这里仅恢复元素类型。
  const feeds = (parsed.feeds as Array<Record<string, unknown>>).filter(
    (feed) => isPlainObject(feed) && normalizeText(feed.title) && normalizeText(feed.xmlUrl),
  );
  const categories = new Set();
  for (const feed of feeds) {
    const category = normalizeText(feed.category);
    if (category) categories.add(category);
  }
  return { feeds: feeds.length, categories: categories.size, entries: feeds.length };
}

/**
 * 按 XML 1.0 规则去掉非法控制字符；Tab / LF / CR 保留。
 */
export function stripXmlControlCharacters(value: unknown): string {
  return String(value ?? '').replace(
    /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, // eslint-disable-line no-control-regex -- 有意删除 XML 1.0 非法控制字符与 U+FFFE/U+FFFF
    '',
  );
}

/**
 * XML 文本转义（含控制字符剥离）。
 */
export function escapeXml(value: unknown): string {
  return stripXmlControlCharacters(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * 拼接 outline 属性；跳过 undefined/null/空串，转义交由 XMLBuilder。
 */
function outlineAttrs(attrs: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === '') continue;
    out[`@_${key}`] = stripXmlControlCharacters(value);
  }
  return out;
}

/**
 * 收集可渲染 feed（跳过坏条目）。
 */
function collectRenderFeeds(parsed?: OpmlParsedContent | null): OpmlFeed[] {
  const rawFeeds = Array.isArray(parsed?.feeds) ? parsed.feeds : [];
  const feeds: OpmlFeed[] = [];
  for (const feed of rawFeeds) {
    if (!isPlainObject(feed)) continue;
    const feedTitle = normalizeText(feed.title);
    const xmlUrl = normalizeText(feed.xmlUrl);
    if (!feedTitle || !xmlUrl) continue;
    feeds.push({
      title: feedTitle,
      xmlUrl,
      htmlUrl: normalizeText(feed.htmlUrl),
      category: normalizeText(feed.category),
    });
  }
  return feeds;
}

/**
 * 按分类分组：无分类在前，分类按首次出现顺序，组内保持源顺序。
 */
function groupFeedsByCategory(feeds: OpmlFeed[]): {
  uncategorized: OpmlFeed[];
  categoryOrder: string[];
  byCategory: Map<string, OpmlFeed[]>;
} {
  const uncategorized = feeds.filter((feed) => !feed.category);
  const categoryOrder: string[] = [];
  const byCategory = new Map<string, OpmlFeed[]>();
  for (const feed of feeds) {
    if (!feed.category) continue;
    let list = byCategory.get(feed.category);
    if (!list) {
      list = [];
      byCategory.set(feed.category, list);
      categoryOrder.push(feed.category);
    }
    list.push(feed);
  }
  return { uncategorized, categoryOrder, byCategory };
}

const XML_BUILDER = new XMLBuilder({
  format: true,
  indentBy: '  ',
  suppressEmptyNode: true,
  processEntities: true,
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
});

/**
 * 渲染单个 feed 的 outline 节点。
 */
function feedOutline(feed: OpmlFeed): Record<string, unknown> {
  return outlineAttrs({
    type: 'rss',
    text: feed.title,
    title: feed.title,
    xmlUrl: feed.xmlUrl,
    htmlUrl: feed.htmlUrl,
  });
}

/**
 * 渲染分类分组节点（分类 outline 包裹 feed）。
 */
function categoryOutline(category: string, feeds: OpmlFeed[]): Record<string, unknown> {
  return {
    ...outlineAttrs({ text: category, title: category }),
    outline: feeds.map(feedOutline),
  };
}

/**
 * 渲染 OPML 2.0。category 相同的 feed 归入同一个嵌套 outline；
 * 首个分类出现的顺序决定分类顺序，分类内部保持源顺序，无分类 feed 排在最前。
 * XML 序列化/转义由 fast-xml-parser XMLBuilder 负责；本模块不引入 XML 解析。
 */
export function renderOpmlXml(
  raw: unknown,
  { fallbackTitle = '' }: { fallbackTitle?: unknown } = {},
): string {
  const parsed = parseOpmlContent(raw);
  const title = normalizeText(parsed?.title) || normalizeText(fallbackTitle) || '订阅清单';
  const { uncategorized, categoryOrder, byCategory } = groupFeedsByCategory(
    collectRenderFeeds(parsed),
  );
  const outlines: Record<string, unknown>[] = uncategorized.map(feedOutline);
  for (const category of categoryOrder) {
    const categoryFeeds = byCategory.get(category);
    if (!categoryFeeds) continue;
    outlines.push(categoryOutline(category, categoryFeeds));
  }
  const body: Record<string, unknown> = outlines.length
    ? { outline: outlines }
    : { '#text': '\n  ' };
  const document = {
    '?xml': { '@_version': '1.0', '@_encoding': 'UTF-8' },
    opml: {
      '@_version': '2.0',
      head: { title: stripXmlControlCharacters(title) },
      body,
    },
  };
  return XML_BUILDER.build(document);
}
