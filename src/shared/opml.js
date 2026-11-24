/**
 * D10：RSS / 播客订阅清单（OPML）。
 *
 * 资源内容统一保存为规范化 JSON：
 *   { version: 1, title, feeds: [{ title, xmlUrl, htmlUrl?, category? }] }
 * 公开地址渲染 OPML 2.0 XML；不抓取 feed、不代理音频。
 */

export const OPML_KIND = 'opml';
export const OPML_CONTENT_TYPE = 'application/xml; charset=utf-8';
export const OPML_CONTENT_VERSION = 1;
export const OPML_MAX_FEEDS = 500;
export const OPML_MAX_TITLE = 100;
export const OPML_MAX_CATEGORY = 50;
export const OPML_MAX_URL = 1000;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function checkHttpUrl(value, { field, label, errors, errorDetails, index }) {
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
  let parsed;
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

function readListTitle(parsed, fallbackTitle, errors, errorDetails) {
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

function checkFeedTitle(feed, index, field, errors, errorDetails) {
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

function readFeedCategory(feed, index, field, errors, errorDetails) {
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
function collectFeedItem(feed, index, state) {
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
  const item = { title: feedTitle, xmlUrl };
  if (htmlUrl) item.htmlUrl = htmlUrl;
  if (category) item.category = category;
  feeds.push(item);
  return 0;
}

/** 校验 feeds 数组结构并逐条归一化；feeds 非数组时返回 null。 */
function collectNormalizedFeeds(parsed, { errors, errorDetails, warnings }) {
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
  const state = { errors, errorDetails, feeds: [], seen: new Set() };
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
export function normalizeOpmlContent(raw, { fallbackTitle = '' } = {}) {
  const errors = [];
  const errorDetails = [];
  const warnings = [];

  let parsed;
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

/** 容错解析已保存内容；损坏时返回空清单，公开地址仍输出合法 OPML。 */
export function parseOpmlContent(raw) {
  try {
    const parsed = JSON.parse(String(raw ?? ''));
    if (!isPlainObject(parsed) || !Array.isArray(parsed.feeds)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function opmlStats(raw) {
  const parsed = parseOpmlContent(raw);
  if (!parsed) return { feeds: 0, categories: 0, entries: 0 };
  const feeds = parsed.feeds.filter(
    (feed) => isPlainObject(feed) && normalizeText(feed.title) && normalizeText(feed.xmlUrl)
  );
  const categories = new Set();
  for (const feed of feeds) {
    const category = normalizeText(feed.category);
    if (category) categories.add(category);
  }
  return { feeds: feeds.length, categories: categories.size, entries: feeds.length };
}

/** 按 XML 1.0 规则去掉非法控制字符；Tab / LF / CR 保留。 */
export function stripXmlControlCharacters(value) {
  return String(value ?? '').replace(
    /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, // eslint-disable-line no-control-regex -- 有意删除 XML 1.0 非法控制字符与 U+FFFE/U+FFFF
    ''
  );
}

export function escapeXml(value) {
  return stripXmlControlCharacters(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function outlineAttrs(attrs) {
  return Object.entries(attrs)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([key, value]) => `${key}="${escapeXml(value)}"`)
    .join(' ');
}

function collectRenderFeeds(parsed) {
  const rawFeeds = Array.isArray(parsed?.feeds) ? parsed.feeds : [];
  const feeds = [];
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

function groupFeedsByCategory(feeds) {
  const uncategorized = feeds.filter((feed) => !feed.category);
  const categoryOrder = [];
  const byCategory = new Map();
  for (const feed of feeds) {
    if (!feed.category) continue;
    if (!byCategory.has(feed.category)) {
      byCategory.set(feed.category, []);
      categoryOrder.push(feed.category);
    }
    byCategory.get(feed.category).push(feed);
  }
  return { uncategorized, categoryOrder, byCategory };
}

function feedOutline(feed, indent) {
  const attrs = outlineAttrs({
    type: 'rss',
    text: feed.title,
    title: feed.title,
    xmlUrl: feed.xmlUrl,
    htmlUrl: feed.htmlUrl,
  });
  return `${indent}<outline ${attrs}/>`;
}

function categoryOutlineLines(category, feeds) {
  const lines = [`    <outline ${outlineAttrs({ text: category, title: category })}>`];
  for (const feed of feeds) lines.push(feedOutline(feed, '      '));
  lines.push('    </outline>');
  return lines;
}

/**
 * 渲染 OPML 2.0。category 相同的 feed 归入同一个嵌套 outline；
 * 首个分类出现的顺序决定分类顺序，分类内部保持源顺序，无分类 feed 排在最前。
 */
export function renderOpmlXml(raw, { fallbackTitle = '' } = {}) {
  const parsed = parseOpmlContent(raw);
  const title = normalizeText(parsed?.title) || normalizeText(fallbackTitle) || '订阅清单';
  const { uncategorized, categoryOrder, byCategory } = groupFeedsByCategory(
    collectRenderFeeds(parsed)
  );

  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0">',
    '  <head>',
    `    <title>${escapeXml(title)}</title>`,
    '  </head>',
    '  <body>',
  ];

  for (const feed of uncategorized) {
    lines.push(feedOutline(feed, '    '));
  }
  for (const category of categoryOrder) {
    lines.push(...categoryOutlineLines(category, byCategory.get(category)));
  }

  lines.push('  </body>', '</opml>');
  return `${lines.join('\n')}\n`;
}
