export interface OpmlFeed {
  title: string;
  xmlUrl: string;
  htmlUrl?: string;
  category?: string;
}

export interface OpmlDoc {
  version: 1;
  title: string;
  feeds: OpmlFeed[];
}

export type OpmlParseResult = { ok: true; doc: OpmlDoc } | { ok: false; error: string };

export type OpmlXmlParseResult =
  { ok: true; doc: OpmlDoc; removed: number } | { ok: false; errors: string[] };

export type OpmlImportResult =
  { ok: true; doc: OpmlDoc; content: string; removed: number } | { ok: false; errors: string[] };

export const OPML_MAX_FEEDS = 500;
export const OPML_TITLE_MAX = 100;
export const OPML_URL_MAX = 1000;
export const OPML_CATEGORY_MAX = 50;
export const OPML_MAX_CATEGORIES = 500;
export const OPML_XML_MAX_BYTES = 4 * 1024 * 1024;
export const OPML_OUTPUT_MAX_BYTES = 4 * 1024 * 1024;
export const OPML_XML_MAX_DEPTH = 10;
export const OPML_XML_MAX_NODES = 5000;
export const OPML_XML_MAX_ERRORS = 50;
export const OPML_CATEGORY_SEPARATOR = ' / ';

const OPML_TOO_LARGE_ERROR = '文件超过 4 MB，请先在本地精简后再导入';
const OPML_OUTPUT_TOO_LARGE_ERROR = 'OPML 内容超过 4 MB，请先在本地精简后再导入';
const OPML_DTD_ERROR = '文件包含 DTD 或 ENTITY，无法导入';
const OPML_MALFORMED_ERROR = '无法解析 OPML XML，请检查文件格式';
const DTD_PATTERN = /<\s*!\s*(?:DOCTYPE|ENTITY)\b/i;
export { opmlToXml } from './opml-xml-export';

export function emptyOpml(title = ''): OpmlDoc {
  return { version: 1, title: title.slice(0, OPML_TITLE_MAX), feeds: [] };
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function byteSize(value: string): number {
  if (typeof TextEncoder === 'undefined') return value.length;
  return new TextEncoder().encode(value).length;
}

function normalizeFeed(raw: unknown): OpmlFeed | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const feed: OpmlFeed = {
    title: stringValue(record.title).slice(0, OPML_TITLE_MAX),
    xmlUrl: stringValue(record.xmlUrl).trim(),
  };
  const htmlUrl = stringValue(record.htmlUrl).trim();
  const category = stringValue(record.category).trim();
  if (htmlUrl) feed.htmlUrl = htmlUrl.slice(0, OPML_URL_MAX);
  if (category) feed.category = category.slice(0, OPML_CATEGORY_MAX);
  return feed;
}

export function parseOpmlContent(raw: string): OpmlParseResult {
  const text = (raw || '').trim();
  if (!text) return { ok: true, doc: emptyOpml() };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, error: '内容不是合法的 OPML JSON，可能已损坏；可恢复版本或重新导入' };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, error: 'OPML 内容必须是对象' };
  }
  const record = value as Record<string, unknown>;
  const feedsRaw = Array.isArray(record.feeds) ? record.feeds : [];
  const feeds: OpmlFeed[] = [];
  for (let index = 0; index < feedsRaw.length; index += 1) {
    const feed = normalizeFeed(feedsRaw[index]);
    if (!feed) return { ok: false, error: `第 ${index + 1} 条 feed 格式不正确` };
    feeds.push(feed);
  }
  return {
    ok: true,
    doc: { version: 1, title: stringValue(record.title).slice(0, OPML_TITLE_MAX), feeds },
  };
}

export function serializeOpml(doc: OpmlDoc): string {
  return JSON.stringify({
    version: 1,
    title: doc.title.slice(0, OPML_TITLE_MAX),
    feeds: doc.feeds.map((feed) => {
      const item: OpmlFeed = {
        title: feed.title.trim().slice(0, OPML_TITLE_MAX),
        xmlUrl: feed.xmlUrl.trim().slice(0, OPML_URL_MAX),
      };
      if (feed.htmlUrl?.trim()) item.htmlUrl = feed.htmlUrl.trim().slice(0, OPML_URL_MAX);
      if (feed.category?.trim()) item.category = feed.category.trim().slice(0, OPML_CATEGORY_MAX);
      return item;
    }),
  });
}

/** 编辑器写回口径：空清单归一为空内容（与新建/导入空 OPML 一致），保存 200。 */
export function serializeOpmlEditor(doc: OpmlDoc): string {
  return doc.feeds.length === 0 ? '' : serializeOpml(doc);
}

function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
}

export function validateOpmlDoc(doc: OpmlDoc): string[] {
  // 空清单是合法空态（R1）：不显示空态校验；显式清空已有清单由编辑器清空守卫处理。
  if (doc.feeds.length === 0) return [];
  const issues: string[] = [];
  const title = doc.title.trim();
  if (!title) issues.push('标题不能为空');
  if (title.length > OPML_TITLE_MAX) issues.push(`标题不能超过 ${OPML_TITLE_MAX} 个字符`);
  if (doc.feeds.length > OPML_MAX_FEEDS) issues.push(`feed 最多 ${OPML_MAX_FEEDS} 条`);
  const categories = new Set<string>();
  const seen = new Set<string>();
  doc.feeds.forEach((feed, index) => {
    if (!feed.title.trim()) issues.push(`第 ${index + 1} 条 feed 标题不能为空`);
    if (feed.title.trim().length > OPML_TITLE_MAX) {
      issues.push(`第 ${index + 1} 条 feed 标题不能超过 ${OPML_TITLE_MAX} 个字符`);
    }
    const url = feed.xmlUrl.trim();
    if (!url) issues.push(`第 ${index + 1} 条 feed 地址不能为空`);
    else if (url.length > OPML_URL_MAX) {
      issues.push(`第 ${index + 1} 条 feed 地址不能超过 ${OPML_URL_MAX} 个字符`);
    } else if (!isHttpUrl(url)) {
      issues.push(`第 ${index + 1} 条 feed 地址必须是 http(s) 且不能包含凭据`);
    }
    const htmlUrl = feed.htmlUrl?.trim() ?? '';
    if (htmlUrl.length > OPML_URL_MAX) {
      issues.push(`第 ${index + 1} 条 feed 网页地址不能超过 ${OPML_URL_MAX} 个字符`);
    } else if (htmlUrl && !isHttpUrl(htmlUrl)) {
      issues.push(`第 ${index + 1} 条 feed 网页地址必须是 http(s) 且不能包含凭据`);
    }
    const category = feed.category?.trim() ?? '';
    if (category.length > OPML_CATEGORY_MAX) {
      issues.push(`第 ${index + 1} 条 feed 分组不能超过 ${OPML_CATEGORY_MAX} 个字符`);
    }
    if (category) categories.add(category);
    if (url) {
      if (seen.has(url)) issues.push(`第 ${index + 1} 条 feed 地址重复`);
      seen.add(url);
    }
  });
  if (categories.size > OPML_MAX_CATEGORIES) {
    issues.push(`分组最多 ${OPML_MAX_CATEGORIES} 个`);
  }
  return issues;
}

export function dedupeOpmlFeeds(doc: OpmlDoc): { doc: OpmlDoc; removed: number } {
  const seen = new Set<string>();
  const feeds = doc.feeds.filter((feed) => {
    const key = feed.xmlUrl.trim();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { doc: { ...doc, feeds }, removed: doc.feeds.length - feeds.length };
}

function dedupeImportFeeds(feeds: OpmlFeed[]): { feeds: OpmlFeed[]; removed: number } {
  const seen = new Set<string>();
  const kept: OpmlFeed[] = [];
  let removed = 0;
  for (const feed of feeds) {
    const key = feed.xmlUrl.trim();
    if (key && seen.has(key)) {
      removed += 1;
      continue;
    }
    if (key) seen.add(key);
    kept.push(feed);
  }
  return { feeds: kept, removed };
}

export function addOpmlFeed(doc: OpmlDoc, feed: OpmlFeed = { title: '', xmlUrl: '' }): OpmlDoc {
  if (doc.feeds.length >= OPML_MAX_FEEDS) return doc;
  return { ...doc, feeds: [...doc.feeds, feed] };
}

export function updateOpmlFeed(doc: OpmlDoc, index: number, patch: Partial<OpmlFeed>): OpmlDoc {
  return {
    ...doc,
    feeds: doc.feeds.map((feed, current) => (current === index ? { ...feed, ...patch } : feed)),
  };
}

export function removeOpmlFeed(doc: OpmlDoc, index: number): OpmlDoc {
  return { ...doc, feeds: doc.feeds.filter((_, current) => current !== index) };
}

export function moveOpmlFeed(doc: OpmlDoc, index: number, delta: number): OpmlDoc {
  const target = index + delta;
  if (index < 0 || index >= doc.feeds.length || target < 0 || target >= doc.feeds.length)
    return doc;
  const feeds = [...doc.feeds];
  const [moved] = feeds.splice(index, 1);
  if (!moved) return doc;
  feeds.splice(target, 0, moved);
  return { ...doc, feeds };
}

interface BoundedAttr {
  present: boolean;
  value: string;
  tooLong: boolean;
}

/** 按上限读取并校验属性，避免把超长属性值复制进解析中间结构。 */
function boundedAttr(element: Element, name: string, maxLength: number): BoundedAttr {
  const raw = element.getAttribute(name) || '';
  const value = raw.trim();
  if (!value) return { present: false, value: '', tooLong: false };
  if (value.length > maxLength) return { present: true, value: '', tooLong: true };
  return { present: true, value, tooLong: false };
}

function findChild(parent: Element, name: string): Element | null {
  const children = parent.children;
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index];
    if (child && child.localName?.toLowerCase() === name) return child;
  }
  return null;
}

function hasParserError(doc: Document): boolean {
  const root = doc.documentElement;
  if (!root) return true;
  if (root.localName?.toLowerCase() === 'parsererror') return true;
  if (doc.getElementsByTagName('parsererror').length > 0) return true;
  if (doc.querySelector('parsererror')) return true;
  return (
    typeof doc.getElementsByTagNameNS === 'function' &&
    doc.getElementsByTagNameNS('*', 'parsererror').length > 0
  );
}

function parseXmlDocument(
  raw: string,
): { ok: true; doc: Document } | { ok: false; errors: string[] } {
  if (typeof DOMParser === 'undefined') return { ok: false, errors: [OPML_MALFORMED_ERROR] };
  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(raw, 'application/xml');
  } catch {
    return { ok: false, errors: [OPML_MALFORMED_ERROR] };
  }
  if (hasParserError(doc)) return { ok: false, errors: [OPML_MALFORMED_ERROR] };
  return { ok: true, doc };
}

function readXmlTitle(root: Element): { title: string; tooLong: boolean } {
  const head = findChild(root, 'head');
  const title = head ? findChild(head, 'title') : null;
  const value = (title?.textContent ?? '').trim();
  if (value.length > OPML_TITLE_MAX) return { title: '', tooLong: true };
  return { title: value, tooLong: false };
}

interface OpmlXmlState {
  feeds: OpmlFeed[];
  errors: string[];
  nodes: number;
  categories: number;
  feedCount: number;
  aborted: boolean;
}

function pushXmlError(state: OpmlXmlState, message: string): void {
  if (state.errors.length >= OPML_XML_MAX_ERRORS) {
    state.aborted = true;
    return;
  }
  state.errors.push(message);
  if (state.errors.length >= OPML_XML_MAX_ERRORS) state.aborted = true;
}

function readOutlineLabelLimited(
  element: Element,
  maxLength: number,
): { label: string; tooLong: boolean } {
  for (const name of ['title', 'text']) {
    const raw = element.getAttribute(name) || '';
    const value = raw.trim();
    if (!value) continue;
    if (value.length > maxLength) return { label: '', tooLong: true };
    return { label: value, tooLong: false };
  }
  return { label: '', tooLong: false };
}

function addXmlFeed(
  element: Element,
  xmlUrl: BoundedAttr,
  category: string,
  state: OpmlXmlState,
): void {
  state.feedCount += 1;
  const ordinal = state.feedCount;
  if (ordinal > OPML_MAX_FEEDS) {
    pushXmlError(state, `Feed 最多 ${OPML_MAX_FEEDS} 条`);
    state.aborted = true;
    return;
  }
  const prefix = `第 ${ordinal} 条 feed`;
  let invalid = false;
  const titleInfo = readOutlineLabelLimited(element, OPML_TITLE_MAX);
  if (titleInfo.tooLong) {
    pushXmlError(state, `${prefix} 标题不能超过 ${OPML_TITLE_MAX} 个字符`);
    invalid = true;
  } else if (!titleInfo.label) {
    pushXmlError(state, `${prefix} 标题不能为空`);
    invalid = true;
  }
  if (xmlUrl.tooLong) {
    pushXmlError(state, `${prefix} 地址不能超过 ${OPML_URL_MAX} 个字符`);
    invalid = true;
  } else if (!isHttpUrl(xmlUrl.value)) {
    pushXmlError(state, `${prefix} 地址必须是 http(s) 且不能包含凭据`);
    invalid = true;
  }
  const htmlUrl = boundedAttr(element, 'htmlUrl', OPML_URL_MAX);
  if (htmlUrl.tooLong) {
    pushXmlError(state, `${prefix} 网页地址不能超过 ${OPML_URL_MAX} 个字符`);
    invalid = true;
  } else if (htmlUrl.present && !isHttpUrl(htmlUrl.value)) {
    pushXmlError(state, `${prefix} 网页地址必须是 http(s) 且不能包含凭据`);
    invalid = true;
  }
  if (invalid) return;
  const feed: OpmlFeed = { title: titleInfo.label, xmlUrl: xmlUrl.value };
  if (htmlUrl.present) feed.htmlUrl = htmlUrl.value;
  if (category) feed.category = category;
  state.feeds.push(feed);
}

function hasOutlineChild(element: Element): boolean {
  const children = element.children;
  for (let index = 0; index < children.length; index += 1) {
    if (children[index]?.localName?.toLowerCase() === 'outline') return true;
  }
  return false;
}

function joinCategoryPath(current: string, label: string): string | null {
  if (!label) return current;
  const next = current ? `${current}${OPML_CATEGORY_SEPARATOR}${label}` : label;
  return next.length > OPML_CATEGORY_MAX ? null : next;
}

function collectOutline(
  element: Element,
  category: string,
  depth: number,
  state: OpmlXmlState,
): void {
  const xmlUrl = boundedAttr(element, 'xmlUrl', OPML_URL_MAX);
  if (xmlUrl.present) {
    addXmlFeed(element, xmlUrl, category, state);
    return;
  }
  if (!hasOutlineChild(element)) return;
  state.categories += 1;
  if (state.categories > OPML_MAX_CATEGORIES) {
    pushXmlError(state, `分组最多 ${OPML_MAX_CATEGORIES} 个`);
    state.aborted = true;
    return;
  }
  const labelInfo = readOutlineLabelLimited(element, OPML_CATEGORY_MAX);
  if (labelInfo.tooLong) {
    pushXmlError(state, `OPML 分组不能超过 ${OPML_CATEGORY_MAX} 个字符`);
    state.aborted = true;
    return;
  }
  const nextCategory = joinCategoryPath(category, labelInfo.label);
  if (nextCategory === null) {
    pushXmlError(state, `OPML 分组不能超过 ${OPML_CATEGORY_MAX} 个字符`);
    state.aborted = true;
    return;
  }
  collectOutlines(element, nextCategory, depth + 1, state);
}

function collectOutlines(
  parent: Element,
  category: string,
  depth: number,
  state: OpmlXmlState,
): void {
  if (state.aborted) return;
  if (depth > OPML_XML_MAX_DEPTH) {
    pushXmlError(state, `OPML 分类层级不能超过 ${OPML_XML_MAX_DEPTH} 层`);
    state.aborted = true;
    return;
  }
  const children = parent.children;
  for (let index = 0; index < children.length; index += 1) {
    state.nodes += 1;
    if (state.nodes > OPML_XML_MAX_NODES) {
      pushXmlError(state, `OPML 节点数不能超过 ${OPML_XML_MAX_NODES} 个`);
      state.aborted = true;
      return;
    }
    const child = children[index];
    if (!child || child.localName?.toLowerCase() !== 'outline') continue;
    collectOutline(child, category, depth, state);
    if (state.aborted) return;
  }
}

function cleanImportFeed(feed: OpmlFeed): OpmlFeed {
  const next: OpmlFeed = { title: feed.title.trim(), xmlUrl: feed.xmlUrl.trim() };
  const htmlUrl = (feed.htmlUrl ?? '').trim();
  const category = (feed.category ?? '').trim();
  if (htmlUrl) next.htmlUrl = htmlUrl;
  if (category) next.category = category;
  return next;
}

function readOpmlBody(root: Element, body: Element): OpmlXmlParseResult {
  const titleInfo = readXmlTitle(root);
  const state: OpmlXmlState = {
    feeds: [],
    errors: [],
    nodes: 0,
    categories: 0,
    feedCount: 0,
    aborted: false,
  };
  collectOutlines(body, '', 1, state);
  const errors = [...state.errors];
  if (titleInfo.tooLong) {
    errors.push(`OPML 标题不能超过 ${OPML_TITLE_MAX} 个字符`);
  } else if (!state.aborted && state.feedCount > 0 && !titleInfo.title) {
    errors.push('OPML 标题不能为空');
  }
  if (errors.length) return { ok: false, errors };
  const deduped = dedupeImportFeeds(state.feeds);
  const doc: OpmlDoc = {
    version: 1,
    title: titleInfo.title,
    feeds: deduped.feeds.map((feed) => cleanImportFeed(feed)),
  };
  if (byteSize(serializeOpml(doc)) > OPML_OUTPUT_MAX_BYTES) {
    return { ok: false, errors: [OPML_OUTPUT_TOO_LARGE_ERROR] };
  }
  return { ok: true, doc, removed: deduped.removed };
}

function parseXmlImport(raw: string): OpmlXmlParseResult {
  if (byteSize(raw) > OPML_XML_MAX_BYTES) return { ok: false, errors: [OPML_TOO_LARGE_ERROR] };
  if (DTD_PATTERN.test(raw)) return { ok: false, errors: [OPML_DTD_ERROR] };
  const parsed = parseXmlDocument(raw);
  if (!parsed.ok) return parsed;
  const root = parsed.doc.documentElement;
  if (!root || root.localName?.toLowerCase() !== 'opml') {
    return { ok: false, errors: ['OPML 根节点必须是 opml'] };
  }
  const body = findChild(root, 'body');
  if (!body) return { ok: false, errors: ['OPML 缺少 body 节点'] };
  return readOpmlBody(root, body);
}

function parseJsonImport(raw: string): OpmlImportResult {
  const parsed = parseOpmlContent(raw);
  if (!parsed.ok) return { ok: false, errors: [parsed.error] };
  if (parsed.doc.feeds.length > OPML_MAX_FEEDS) {
    return { ok: false, errors: [`Feed 最多 ${OPML_MAX_FEEDS} 条`] };
  }
  const deduped = dedupeImportFeeds(parsed.doc.feeds);
  const doc: OpmlDoc = { ...parsed.doc, feeds: deduped.feeds };
  const errors = validateOpmlDoc(doc);
  if (errors.length) return { ok: false, errors };
  // 空清单与新建空 OPML 资源同口径：归一为空内容（''），保存 200 且不触发 0 feed 校验。
  const content = doc.feeds.length === 0 ? '' : serializeOpml(doc);
  if (byteSize(content) > OPML_OUTPUT_MAX_BYTES) {
    return { ok: false, errors: [OPML_OUTPUT_TOO_LARGE_ERROR] };
  }
  return { ok: true, doc, content, removed: deduped.removed };
}

/** 解析单份 OPML XML（仅本地 DOMParser，不展开实体/不发网络请求）。 */
export function parseOpmlXml(raw: string): OpmlXmlParseResult {
  return parseXmlImport(String(raw ?? ''));
}

/** 按内容自动识别 OPML XML 或 content JSON，归一为规范 JSON 字符串。 */
export function parseOpmlImport(raw: string): OpmlImportResult {
  const input = String(raw ?? '');
  if (byteSize(input) > OPML_XML_MAX_BYTES) return { ok: false, errors: [OPML_TOO_LARGE_ERROR] };
  const trimmed = input.trim();
  if (!trimmed.startsWith('<')) return parseJsonImport(input);
  const parsed = parseXmlImport(input);
  if (!parsed.ok) return parsed;
  // 空清单与新建空 OPML 资源同口径：归一为空内容（''），保存 200 且导出仍为合法 XML。
  const content = parsed.doc.feeds.length === 0 ? '' : serializeOpml(parsed.doc);
  if (byteSize(content) > OPML_OUTPUT_MAX_BYTES) {
    return { ok: false, errors: [OPML_OUTPUT_TOO_LARGE_ERROR] };
  }
  return {
    ok: true,
    doc: parsed.doc,
    content,
    removed: parsed.removed,
  };
}
