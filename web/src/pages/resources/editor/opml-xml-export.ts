import type { OpmlDoc, OpmlFeed } from './opml-content';

// eslint-disable-next-line no-control-regex -- 有意删除 XML 1.0 非法控制字符与 U+FFFE/U+FFFF
const XML_ILLEGAL_PATTERN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g;

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function xmlEscape(value: string): string {
  return value
    .replace(XML_ILLEGAL_PATTERN, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function outlineAttrs(attrs: Record<string, string | undefined>): string {
  return Object.entries(attrs)
    .filter(([, value]) => value !== undefined && value !== '')
    .map(([key, value]) => `${key}="${xmlEscape(value ?? '')}"`)
    .join(' ');
}

function renderFeedLine(feed: OpmlFeed, indent: string): string {
  const attrs = outlineAttrs({
    type: 'rss',
    text: feed.title,
    title: feed.title,
    xmlUrl: feed.xmlUrl,
    htmlUrl: feed.htmlUrl,
  });
  return `${indent}<outline ${attrs}/>`;
}

function collectRenderFeeds(doc: OpmlDoc): OpmlFeed[] {
  const rawFeeds = Array.isArray(doc.feeds) ? doc.feeds : [];
  const feeds: OpmlFeed[] = [];
  for (const feed of rawFeeds) {
    if (!feed || typeof feed !== 'object') continue;
    const title = stringValue(feed.title).trim();
    const xmlUrl = stringValue(feed.xmlUrl).trim();
    if (!title || !xmlUrl) continue;
    const htmlUrl = stringValue(feed.htmlUrl).trim();
    const category = stringValue(feed.category).trim();
    feeds.push({ title, xmlUrl, htmlUrl, category });
  }
  return feeds;
}

function groupRenderFeeds(feeds: OpmlFeed[]): {
  uncategorized: OpmlFeed[];
  categories: Array<{ name: string; feeds: OpmlFeed[] }>;
} {
  const uncategorized = feeds.filter((feed) => !feed.category);
  const groups = new Map<string, OpmlFeed[]>();
  for (const feed of feeds) {
    if (!feed.category) continue;
    const list = groups.get(feed.category);
    if (list) list.push(feed);
    else groups.set(feed.category, [feed]);
  }
  return {
    uncategorized,
    categories: Array.from(groups, ([name, list]) => ({ name, feeds: list })),
  };
}

function categoryXmlLines(name: string, feeds: OpmlFeed[]): string[] {
  const lines = [`    <outline ${outlineAttrs({ text: name, title: name })}>`];
  for (const feed of feeds) lines.push(renderFeedLine(feed, '      '));
  lines.push('    </outline>');
  return lines;
}

/**
 * 客户端/Browser 导出 OPML 2.0 XML；与后端 `renderOpmlXml` 语义一致：
 * 分类按首次出现顺序分组、无分类在前、五字符转义并剥离 XML 1.0 非法控制字符。
 */
export function opmlToXml(
  doc: OpmlDoc,
  { fallbackTitle = '' }: { fallbackTitle?: string } = {},
): string {
  const title = stringValue(doc?.title).trim() || stringValue(fallbackTitle).trim() || '订阅清单';
  const { uncategorized, categories } = groupRenderFeeds(collectRenderFeeds(doc));
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0">',
    '  <head>',
    `    <title>${xmlEscape(title)}</title>`,
    '  </head>',
    '  <body>',
  ];
  for (const feed of uncategorized) lines.push(renderFeedLine(feed, '    '));
  for (const group of categories) lines.push(...categoryXmlLines(group.name, group.feeds));
  lines.push('  </body>', '</opml>');
  return `${lines.join('\n')}\n`;
}
