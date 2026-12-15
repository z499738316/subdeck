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

export const OPML_MAX_FEEDS = 500;
export const OPML_TITLE_MAX = 100;
export const OPML_URL_MAX = 1000;
export const OPML_CATEGORY_MAX = 50;

export function emptyOpml(title = ''): OpmlDoc {
  return { version: 1, title: title.slice(0, OPML_TITLE_MAX), feeds: [] };
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : '';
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
  const seen = new Set<string>();
  doc.feeds.forEach((feed, index) => {
    const prefix = `第 ${index + 1} 条 feed`;
    if (!feed.title.trim()) issues.push(`${prefix}标题不能为空`);
    if (feed.title.trim().length > OPML_TITLE_MAX)
      issues.push(`${prefix}标题不能超过 ${OPML_TITLE_MAX} 个字符`);
    const url = feed.xmlUrl.trim();
    if (!url) issues.push(`${prefix}地址不能为空`);
    else if (url.length > OPML_URL_MAX) issues.push(`${prefix}地址不能超过 ${OPML_URL_MAX} 个字符`);
    else if (!isHttpUrl(url)) issues.push(`${prefix}地址必须是 http(s) 且不能包含凭据`);
    if (feed.htmlUrl?.trim() && !isHttpUrl(feed.htmlUrl))
      issues.push(`${prefix}网页地址必须是 http(s)`);
    if ((feed.category?.trim().length || 0) > OPML_CATEGORY_MAX) {
      issues.push(`${prefix}分组不能超过 ${OPML_CATEGORY_MAX} 个字符`);
    }
    if (url) {
      if (seen.has(url)) issues.push(`${prefix}地址重复`);
      seen.add(url);
    }
  });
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

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** 预览/下载用 OPML XML；与后端发布口径一致，仅作本地预览。 */
export function opmlToXml(doc: OpmlDoc): string {
  const outlines = doc.feeds
    .map((feed) => {
      const attrs = [
        `text="${xmlEscape(feed.title)}"`,
        `title="${xmlEscape(feed.title)}"`,
        `type="rss"`,
        `xmlUrl="${xmlEscape(feed.xmlUrl)}"`,
      ];
      if (feed.htmlUrl?.trim()) attrs.push(`htmlUrl="${xmlEscape(feed.htmlUrl)}"`);
      if (feed.category?.trim()) attrs.push(`category="${xmlEscape(feed.category)}"`);
      return `    <outline ${attrs.join(' ')} />`;
    })
    .join('\n');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0">',
    '  <head>',
    `    <title>${xmlEscape(doc.title)}</title>`,
    '  </head>',
    '  <body>',
    outlines,
    '  </body>',
    '</opml>',
    '',
  ]
    .filter((line, index, all) => !(line === '' && index === all.length - 1))
    .join('\n');
}
