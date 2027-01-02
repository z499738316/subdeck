/*
 * WebDAV PROPFIND XML 解析与 href 映射（从 client.ts 拆出以满足单文件规模约束）：
 * 禁用 DTD/实体展开、畸形实体 fail-closed、条目上限 truncated、仅配置目录下最终包名。
 */
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { parseFinalName } from '../retention.js';
import { sameOrigin } from './url.js';

const MAX_LIST_ENTRIES = 1000;
const MAX_XML_NESTING = 8192;
const XML_ENTITY = /&(?:(#x[0-9a-f]+)|(#\d+)|(amp|lt|gt|quot|apos));/gi;
const PROPFIND_XML_PARSER = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
  processEntities: false,
  htmlEntities: false,
  commentPropName: false,
  cdataPropName: false,
  allowBooleanAttributes: true,
  maxNestedTags: MAX_XML_NESTING,
});

type OrderedXmlNode = Record<string, unknown>;

function decodeCodePoint(raw: number): string | null {
  if (!Number.isSafeInteger(raw) || raw <= 0 || raw > 0x10ffff) return null;
  if (raw >= 0xd800 && raw <= 0xdfff) return null;
  if (raw < 0x20 && raw !== 0x9 && raw !== 0xa && raw !== 0xd) return null;
  return String.fromCodePoint(raw);
}

function decodeXmlEntity(match: string, hex?: string, dec?: string, named?: string): string {
  if (hex) return decodeCodePoint(Number.parseInt(hex.slice(2), 16)) ?? match;
  if (dec) return decodeCodePoint(Number.parseInt(dec.slice(1), 10)) ?? match;
  switch (String(named).toLowerCase()) {
    case 'amp':
      return '&';
    case 'lt':
      return '<';
    case 'gt':
      return '>';
    case 'quot':
      return '"';
    case 'apos':
      return "'";
    default:
      return match;
  }
}

function decodeXml(value: unknown): string {
  // 单次扫描解码，避免先解数字实体、再解 &amp; 造成的双重解码；非法码点保持原文不抛错。
  return String(value).replace(XML_ENTITY, (match, hex, dec, named) =>
    decodeXmlEntity(match, hex, dec, named),
  );
}

function failClosedHrefs(): { hrefs: string[]; truncated: boolean } {
  return { hrefs: [], truncated: true };
}

function elementTagName(record: OrderedXmlNode): string | null {
  if (Object.hasOwn(record, '#text')) return null;
  for (const key of Object.keys(record)) {
    if (key !== ':@' && key !== '#text') return key;
  }
  return null;
}

function isHrefTag(tagName: string): boolean {
  const colon = tagName.lastIndexOf(':');
  const local = colon >= 0 ? tagName.slice(colon + 1) : tagName;
  return local.toLowerCase() === 'href';
}

function pushChildren(children: unknown, stack: unknown[]): void {
  if (!Array.isArray(children)) return;
  for (let index = children.length - 1; index >= 0; index -= 1) stack.push(children[index]);
}

/** 标准 XML 文本语义：拼接所有后代文本节点（CDATA 已由库转为文本），不注入嵌套标签原文。 */
function collectText(children: unknown): string {
  const stack: unknown[] = [];
  pushChildren(children, stack);
  let text = '';
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    const record = node as OrderedXmlNode;
    if (typeof record['#text'] === 'string') {
      text += record['#text'];
      continue;
    }
    for (const key of Object.keys(record)) {
      if (key === ':@' || key.startsWith('?')) continue;
      pushChildren(record[key], stack);
    }
  }
  return text;
}

function hasSingleRoot(parsed: unknown[]): boolean {
  let roots = 0;
  for (const node of parsed) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return false;
    const record = node as OrderedXmlNode;
    const tag = elementTagName(record);
    if (tag === null) {
      if (String(record['#text'] ?? '').trim()) return false;
      continue;
    }
    if (tag.startsWith('?')) continue;
    roots += 1;
  }
  return roots === 1;
}

/** 根元素后只允许空白/注释；返回去掉尾随注释/空白后的残留片段供 fail-closed 判断。 */
function trailingTextAfterRoot(text: string): string {
  let end = text.trimEnd();
  while (end.endsWith('-->')) {
    const start = end.lastIndexOf('<!--');
    if (start < 0) break;
    end = end.slice(0, start).trimEnd();
  }
  return end.slice(end.lastIndexOf('>') + 1);
}

/** 迭代遍历 preserveOrder 结果，按文档顺序提取 href；达到 limit 后再遇非空 href 即截断。 */
function collectHrefs(parsed: unknown, limit: number): { hrefs: string[]; truncated: boolean } {
  const hrefs: string[] = [];
  const stack: unknown[] = [];
  pushChildren(parsed, stack);
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || typeof node !== 'object' || Array.isArray(node)) continue;
    const record = node as OrderedXmlNode;
    const tag = elementTagName(record);
    if (tag === null) continue;
    if (isHrefTag(tag)) {
      const href = decodeXml(collectText(record[tag])).trim();
      if (!href) continue;
      if (hrefs.length >= limit) return { hrefs, truncated: true };
      hrefs.push(href);
      continue;
    }
    pushChildren(record[tag], stack);
  }
  return { hrefs, truncated: false };
}

/** 从 PROPFIND 响应提取 href（大小写不敏感，忽略命名空间前缀）；超条目上限时标记 truncated。 */
export function parsePropfindHrefs(
  body: unknown,
  limit = MAX_LIST_ENTRIES,
): { hrefs: string[]; truncated: boolean } {
  const text = String(body || '');
  // 多状态响应不应携带 DTD/实体声明：fail-closed 交给上层按 list_failed 处理，不展开实体。
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(text)) return failClosedHrefs();
  let parsed: unknown;
  try {
    if (XMLValidator.validate(text) !== true) return failClosedHrefs();
    parsed = PROPFIND_XML_PARSER.parse(text);
  } catch {
    return failClosedHrefs();
  }
  if (!Array.isArray(parsed)) return failClosedHrefs();
  if (!hasSingleRoot(parsed)) return failClosedHrefs();
  if (trailingTextAfterRoot(text).trim()) return failClosedHrefs();
  return collectHrefs(parsed, limit);
}

/** 把服务器 href 映射为配置目录下的单层最终包名；跨源/目录外/临时名一律忽略。 */
export function nameFromHref(href: string, dirUrl: URL): string | null {
  let url: URL;
  try {
    url = new URL(href, dirUrl);
  } catch {
    return null;
  }
  if (!sameOrigin(url, dirUrl)) return null;
  if (url.search || url.hash) return null;
  let pathname: string;
  let dirPath: string;
  try {
    pathname = decodeURIComponent(url.pathname);
    dirPath = decodeURIComponent(dirUrl.pathname);
  } catch {
    return null;
  }
  if (!dirPath.endsWith('/')) dirPath = `${dirPath}/`;
  if (!pathname.startsWith(dirPath)) return null;
  const rest = pathname.slice(dirPath.length);
  if (!rest || rest.includes('/')) return null;
  return parseFinalName(rest) ? rest : null;
}
