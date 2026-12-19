/**
 * D10：RSS / 播客订阅清单（OPML）。
 *
 * 资源内容统一保存为规范化 JSON：
 *   { version: 1, title, feeds: [{ title, xmlUrl, htmlUrl?, category? }] }
 * 公开地址渲染 OPML 2.0 XML；不抓取 feed、不代理音频。
 * 保存时的结构校验/归一由 zod schema 承担，zod issues 统一映射为既有中文文案
 * （DEP-P2 #9）；错误累积、字段白名单、去重保首与输出字节序均与既有实现一致。
 */

import { XMLBuilder } from 'fast-xml-parser';
import { z } from 'zod';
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

interface OpmlNormalizeResult {
  errors: string[];
  errorDetails: OpmlErrorDetail[];
  warnings: string[];
  value: string | null;
  parsed?: Record<string, unknown>;
  duplicates?: number;
}

/**
 * 未识别 zod issue 的 fail-closed 兜底文案（既有通用文案）；
 * 不透出 zod 英文消息，也不回显任何用户输入值。
 */
const OPML_FALLBACK_ERROR = '订阅清单必须是一个 JSON 对象';

/**
 * URL 语义校验（zod check）推送的自定义 issue 文案键；错误映射据此还原既有文案。
 */
const OPML_URL_ISSUE = {
  invalid: '不是合法的 URL',
  protocol: '只支持 http/https 地址',
  userinfo: '不能包含账号密码',
} as const;

/**
 * 文本字段归一：只接受字符串并 trim。
 */
function normalizeText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * 可选文本（htmlUrl）：空串归一为 undefined，交由 optional 跳过且不产生错误。
 */
function normalizeOptionalText(value: unknown): string | undefined {
  const text = normalizeText(value);
  return text ? text : undefined;
}

/**
 * 分类输入归一：null/undefined 视为缺失（空串），字符串先 trim，其余交由 zod 判型。
 */
function normalizeCategoryInput(value: unknown): unknown {
  if (value === undefined || value === null) return '';
  return typeof value === 'string' ? value.trim() : value;
}

/**
 * http(s) URL 语义校验，保持既有短路顺序：解析 → 协议 → 账号密码。
 * 空串与超长由 min/max 检查先行处理并产生专用文案，这里不再重复推送。
 */
function checkHttpUrlSemantics(payload: z.core.ParsePayload<string>): void {
  const { value } = payload;
  if (!value || value.length > OPML_MAX_URL) return;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    payload.issues.push({ code: 'custom', input: undefined, message: OPML_URL_ISSUE.invalid });
    return;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    payload.issues.push({ code: 'custom', input: undefined, message: OPML_URL_ISSUE.protocol });
    return;
  }
  if (parsed.username || parsed.password) {
    payload.issues.push({ code: 'custom', input: undefined, message: OPML_URL_ISSUE.userinfo });
  }
}

/**
 * feed 条目 schema（zod 默认 strip：未知字段与 __proto__/constructor 键不进输出）。
 * 字段顺序即错误收集顺序：title → xmlUrl → htmlUrl → category。
 */
const OPML_FEED_ITEM_SCHEMA = z.object({
  title: z.preprocess(
    normalizeText,
    z
      .string()
      .min(1, 'feed 标题不能为空')
      .max(OPML_MAX_TITLE, `feed 标题不能超过 ${OPML_MAX_TITLE} 个字符`),
  ),
  xmlUrl: z.preprocess(
    normalizeText,
    z
      .string()
      .min(1, 'xmlUrl不能为空')
      .max(OPML_MAX_URL, `xmlUrl不能超过 ${OPML_MAX_URL} 个字符`)
      .check(checkHttpUrlSemantics),
  ),
  htmlUrl: z.preprocess(
    normalizeOptionalText,
    z
      .string()
      .max(OPML_MAX_URL, `htmlUrl不能超过 ${OPML_MAX_URL} 个字符`)
      .check(checkHttpUrlSemantics)
      .optional(),
  ),
  category: z.preprocess(
    normalizeCategoryInput,
    z
      .string({ error: 'feed 分类必须是字符串' })
      .max(OPML_MAX_CATEGORY, `feed 分类不能超过 ${OPML_MAX_CATEGORY} 个字符`),
  ),
});

/**
 * 内容 schema：对象形状 + version literal + 标题（合并 fallbackTitle）+ feeds 数组规模。
 * feed 条目由调用方对本 schema 数组元素复用 OPML_FEED_ITEM_SCHEMA 逐条解析，
 * 以便部分条目失败时仍累积其余条目错误与去重统计（与既有累积语义一致）。
 */
function buildOpmlContentSchema(fallbackTitle: string) {
  return z.object(
    {
      version: z.optional(z.literal(OPML_CONTENT_VERSION)),
      title: z.preprocess(
        (value) => normalizeText(value) || fallbackTitle,
        z
          .string()
          .min(1, '清单标题不能为空')
          .max(OPML_MAX_TITLE, `清单标题不能超过 ${OPML_MAX_TITLE} 个字符`),
      ),
      feeds: z
        .array(z.unknown())
        .min(1, '订阅清单至少需要 1 个 feed')
        .max(OPML_MAX_FEEDS, `订阅清单最多支持 ${OPML_MAX_FEEDS} 个 feed`),
    },
    { error: OPML_FALLBACK_ERROR },
  );
}

/**
 * 把内容级 zod issue 映射为既有 errors[]/errorDetails 文案。
 * 表内覆盖本 schema 可产生的全部 issue code；未识别类型 fail-closed 落兜底文案。
 */
function pushMappedContentIssue(
  issue: z.core.$ZodIssue,
  errors: string[],
  errorDetails: OpmlErrorDetail[],
): void {
  const detail = (field: string, message: string): void => {
    errors.push(message);
    errorDetails.push({ field, message });
  };
  const key = issue.path.map(String).join('.');
  if (key === '') return detail('content', OPML_FALLBACK_ERROR);
  if (key === 'version') return detail('version', '订阅清单 version 只支持 1');
  if (key === 'title') {
    if (issue.code === 'too_small') return detail('title', '清单标题不能为空');
    if (issue.code === 'too_big') {
      return detail('title', `清单标题不能超过 ${OPML_MAX_TITLE} 个字符`);
    }
    return detail('title', OPML_FALLBACK_ERROR);
  }
  if (key === 'feeds') {
    if (issue.code === 'invalid_type') return detail('feeds', 'feeds 字段必须是数组');
    if (issue.code === 'too_small') return detail('feeds', '订阅清单至少需要 1 个 feed');
    if (issue.code === 'too_big') {
      return detail('feeds', `订阅清单最多支持 ${OPML_MAX_FEEDS} 个 feed`);
    }
    return detail('feeds', OPML_FALLBACK_ERROR);
  }
  return detail(key, OPML_FALLBACK_ERROR);
}

/**
 * URL 类 issue 映射的定位上下文（条目序号、字段路径与累积容器）。
 */
interface OpmlUrlIssueContext {
  segment: string;
  n: number;
  field: string;
  index: number;
  errors: string[];
  errorDetails: OpmlErrorDetail[];
}

/**
 * xmlUrl/htmlUrl 的 issue 映射：errors 与明细文案同形（都带「第 N 个 feed 的 …」前缀）。
 */
function pushMappedUrlIssue(issue: z.core.$ZodIssue, ctx: OpmlUrlIssueContext): void {
  const { segment, n, field, index, errors, errorDetails } = ctx;
  const push = (message: string): void => {
    errors.push(message);
    errorDetails.push({ field, index, message });
  };
  const prefix = `第 ${n} 个 feed 的 ${segment}`;
  if (issue.code === 'too_small') return push(`${prefix}不能为空`);
  if (issue.code === 'too_big') return push(`${prefix}不能超过 ${OPML_MAX_URL} 个字符`);
  if (issue.code === 'custom' && issue.message === OPML_URL_ISSUE.invalid) {
    return push(`${prefix}不是合法的 URL`);
  }
  if (issue.code === 'custom' && issue.message === OPML_URL_ISSUE.protocol) {
    return push(`${prefix}只支持 http/https 地址`);
  }
  if (issue.code === 'custom' && issue.message === OPML_URL_ISSUE.userinfo) {
    return push(`${prefix}不能包含账号密码`);
  }
  return push(OPML_FALLBACK_ERROR);
}

/**
 * 把 feed 条目级 zod issue 映射为既有 errors[]/errorDetails 文案。
 * 「第 N 个 feed …」前缀与字段路径（feeds[N].title 等）保持既有实现逐字节一致；
 * title/category 的明细文案不带前缀，URL 类明细文案带前缀。
 */
function pushMappedFeedIssue(
  issue: z.core.$ZodIssue,
  index: number,
  errors: string[],
  errorDetails: OpmlErrorDetail[],
): void {
  const n = index + 1;
  const field = `feeds[${index}]`;
  const push = (detailField: string, message: string, listMessage: string): void => {
    errors.push(listMessage);
    errorDetails.push({ field: detailField, index, message });
  };
  const segment = typeof issue.path[0] === 'string' ? issue.path[0] : '';
  if (!segment) return push(field, `第 ${n} 个 feed 必须是对象`, `第 ${n} 个 feed 必须是对象`);
  const itemField = `${field}.${segment}`;
  if (segment === 'title') {
    if (issue.code === 'too_small') {
      return push(itemField, 'feed 标题不能为空', `第 ${n} 个 feed 标题不能为空`);
    }
    if (issue.code === 'too_big') {
      return push(
        itemField,
        `feed 标题不能超过 ${OPML_MAX_TITLE} 个字符`,
        `第 ${n} 个 feed 标题不能超过 ${OPML_MAX_TITLE} 个字符`,
      );
    }
    return push(itemField, OPML_FALLBACK_ERROR, OPML_FALLBACK_ERROR);
  }
  if (segment === 'xmlUrl' || segment === 'htmlUrl') {
    return pushMappedUrlIssue(issue, { segment, n, field: itemField, index, errors, errorDetails });
  }
  if (segment === 'category') {
    if (issue.code === 'invalid_type') {
      return push(itemField, 'feed 分类必须是字符串', `第 ${n} 个 feed 的分类必须是字符串`);
    }
    if (issue.code === 'too_big') {
      return push(
        itemField,
        `feed 分类不能超过 ${OPML_MAX_CATEGORY} 个字符`,
        `第 ${n} 个 feed 的分类不能超过 ${OPML_MAX_CATEGORY} 个字符`,
      );
    }
    return push(itemField, OPML_FALLBACK_ERROR, OPML_FALLBACK_ERROR);
  }
  return push(itemField, OPML_FALLBACK_ERROR, OPML_FALLBACK_ERROR);
}

/**
 * 逐条解析 feeds 并累积错误与去重统计（顺序：条目序 → title→xmlUrl→htmlUrl→category）。
 * 去重参与规则与既有实现一致：只要条目是对象且 title/xmlUrl trim 后非空即参与
 * （字段是否合法不影响参与），重复 xmlUrl 保留首次出现的条目。
 */
function collectOpmlFeeds(
  rawFeeds: unknown[],
  errors: string[],
  errorDetails: OpmlErrorDetail[],
): { feeds: OpmlFeed[]; duplicates: number } {
  const feeds: OpmlFeed[] = [];
  const seen = new Set<string>();
  let duplicates = 0;
  rawFeeds.forEach((rawFeed, index) => {
    const outcome = OPML_FEED_ITEM_SCHEMA.safeParse(rawFeed);
    if (!outcome.success) {
      for (const issue of outcome.error.issues) {
        pushMappedFeedIssue(issue, index, errors, errorDetails);
      }
    }
    if (!isPlainObject(rawFeed)) return;
    const title = normalizeText(rawFeed.title);
    const xmlUrl = normalizeText(rawFeed.xmlUrl);
    if (!title || !xmlUrl) return;
    if (seen.has(xmlUrl)) {
      duplicates += 1;
      return;
    }
    seen.add(xmlUrl);
    if (!outcome.success) return;
    const { htmlUrl, category } = outcome.data;
    const item: OpmlFeed = { title: outcome.data.title, xmlUrl };
    if (htmlUrl) item.htmlUrl = htmlUrl;
    if (category) item.category = category;
    feeds.push(item);
  });
  return { feeds, duplicates };
}

/**
 * 校验并归一化 OPML 资源内容（zod schema + 错误映射）。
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
  const contentOutcome = buildOpmlContentSchema(normalizeText(fallbackTitle)).safeParse(parsed);
  if (!contentOutcome.success) {
    for (const issue of contentOutcome.error.issues) {
      pushMappedContentIssue(issue, errors, errorDetails);
    }
  }
  const rawFeeds =
    isPlainObject(parsed) && Array.isArray(parsed.feeds) ? (parsed.feeds as unknown[]) : [];
  const { feeds, duplicates } = collectOpmlFeeds(rawFeeds, errors, errorDetails);
  if (duplicates > 0) {
    warnings.push(`已按 xmlUrl 去重 ${duplicates} 条，保留首次出现的条目`);
  }
  if (errors.length || !contentOutcome.success) {
    return { errors, errorDetails, warnings, value: null };
  }
  const value = { version: OPML_CONTENT_VERSION, title: contentOutcome.data.title, feeds };
  return {
    errors,
    errorDetails,
    warnings,
    value: `${JSON.stringify(value, null, 2)}\n`,
    parsed: value,
    duplicates,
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
