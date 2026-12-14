// 等值检查输出侧的叶子枚举：JSON/OPML/URL/文本 header。
// R9 拆出独立模块，避免已超 1000 行的 sensitive-equality.mjs 继续增长。
import { normalizeKey } from './key-policy.ts';

type LeafCallback = (value: string) => void;

function tryJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export const OPML_ATTR_RE = /\b[^\s=/>]+\s*=\s*("([^"]*)"|'([^']*)')/g;
export const OPML_NODE_TEXT_RE = />([^<]+)</g;
export const HEADER_TEXT_LINE_RE = /^\s*([!#$%&'*+\-.^_`|~0-9A-Za-z]+)\s*:\s*(.*)$/;

// R9：header/headers 的字符串形态 JSON 继续下钻，只输出头值，不输出头名。
export function isHeaderStructureKey(key: string): boolean {
  return /^(?:header|headers)$/.test(normalizeKey(key));
}

function forEachHeaderJsonValue(value: unknown, callback: LeafCallback, depth = 0): void {
  if (depth > 8 || value === null || value === undefined) return;
  if (Array.isArray(value)) {
    for (const item of value) forEachHeaderJsonValue(item, callback, depth + 1);
    return;
  }
  if (typeof value === 'object') {
    for (const item of Object.values(value)) forEachHeaderJsonValue(item, callback, depth + 1);
    return;
  }
  if (typeof value === 'string' || typeof value === 'number') callback(String(value));
}

// 只取叶子值；键名与结构不参与等值比较。
export function forEachJsonLeaf(value: unknown, callback: LeafCallback, depth = 0, key = ''): void {
  if (depth > 8 || value === null || value === undefined) return;
  if (Array.isArray(value)) {
    for (const item of value) forEachJsonLeaf(item, callback, depth + 1, key);
    return;
  }
  if (typeof value === 'object') {
    for (const [childKey, item] of Object.entries(value)) {
      forEachJsonLeaf(item, callback, depth + 1, childKey);
    }
    return;
  }
  if (typeof value === 'string' || typeof value === 'number') {
    if (typeof value === 'string' && isHeaderStructureKey(key)) {
      const trimmed = value.trim();
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        const parsed = tryJson(trimmed);
        if (parsed !== null && typeof parsed === 'object') {
          forEachHeaderJsonValue(parsed, callback);
          return;
        }
      }
    }
    callback(String(value));
  }
}

export function forEachOpmlLeaf(text: string, callback: LeafCallback): void {
  for (const match of text.matchAll(OPML_ATTR_RE)) callback(match[2] ?? match[3] ?? '');
  for (const match of text.matchAll(OPML_NODE_TEXT_RE)) {
    const nodeText = match[1].trim();
    if (nodeText) callback(nodeText);
  }
}

const URL_TEXT_RE = /https?:\/\/[^\s"'<>`]+/gi;

function stripUrlTail(text: string): string {
  return text.replace(/[.,;:!?)\]}>]+$/, '');
}

// URL 只扫 host/path/query 值（值本身仍逐个比较），query 键名/scheme 不参与。
// 只有“整值就是一条 URL”才按组件扫描；多段/混合文本退回整值，保持 fail-closed。
export function forEachUrlLeaf(text: string, callback: LeafCallback): boolean {
  if (!/https?:\/\//i.test(text)) return false;
  const trimmed = text.trim();
  URL_TEXT_RE.lastIndex = 0;
  const matches = [...trimmed.matchAll(URL_TEXT_RE)];
  if (matches.length !== 1 || matches[0].index !== 0) return false;
  if (matches[0][0].length !== trimmed.length) return false;
  const raw = stripUrlTail(trimmed);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    callback(text);
    return true;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    callback(text);
    return true;
  }
  callback(url.hostname);
  for (const segment of url.pathname.split('/')) {
    if (!segment) continue;
    try {
      callback(decodeURIComponent(segment));
    } catch {
      callback(segment);
    }
  }
  for (const [, queryValue] of url.searchParams) {
    if (queryValue) callback(queryValue);
  }
  if (url.username) {
    try {
      callback(decodeURIComponent(url.username));
    } catch {
      callback(url.username);
    }
  }
  if (url.password) {
    try {
      callback(decodeURIComponent(url.password));
    } catch {
      callback(url.password);
    }
  }
  if (url.hash.length > 1) {
    try {
      callback(decodeURIComponent(url.hash.slice(1)));
    } catch {
      callback(url.hash.slice(1));
    }
  }
  return true;
}

// 文本 header 行只扫冒号后的值，不扫头名；任何一行不是合法 RFC 7230 头名形状
// （或像 URL/时间戳）就退回整值，保持 fail-closed。
export function forEachHeaderLeaf(text: string, callback: LeafCallback): boolean {
  if (!text.includes(':')) return false;
  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  if (!lines.length) return false;
  const values: string[] = [];
  for (const line of lines) {
    const match = line.match(HEADER_TEXT_LINE_RE);
    if (!match) return false;
    const name = match[1];
    const headerValue = match[2];
    if (/^[0-9]/.test(name)) return false;
    if (/^https?$/i.test(name) && headerValue.startsWith('//')) return false;
    values.push(headerValue);
  }
  for (const headerValue of values) callback(headerValue);
  return true;
}
