/**
 * 条件请求工具：只实现 If-None-Match 的弱比较。
 *
 * RFC 9110 §13.1.2：If-None-Match 使用弱比较（weak comparison），两个
 * entity-tag 只要 opaque-tag 相同即匹配，忽略 `W/` 弱标记；`*` 表示当前
 * 存在任一代表性响应。生产 Nginx 开启 gzip 后会把强 ETag 改写为
 * `W/"..."`，因此这里不能沿用精确字符串比较。
 */

const ETAG_WHITESPACE = new Set([' ', '\t']);

function isSeparator(ch) {
  return ch === ',' || ETAG_WHITESPACE.has(ch);
}

/** 请求头可能是 string、数组（重复头）或 undefined；任何转换失败都按空值处理。 */
function headerText(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const parts = [];
    for (const item of value) {
      if (typeof item === 'string') parts.push(item);
      else if (item !== undefined && item !== null) {
        try {
          parts.push(String(item));
        } catch {
          /* 忽略无法字符串化的值 */
        }
      }
    }
    return parts.join(', ');
  }
  if (value === undefined || value === null) return '';
  try {
    return String(value);
  } catch {
    return '';
  }
}

/** 解析单个 entity-tag；非法或空值返回 null。 */
function parseEntityTag(value) {
  if (typeof value !== 'string') return null;
  let text = value.trim();
  if (text.startsWith('W/')) text = text.slice(2);
  if (text.length < 2 || text[0] !== '"' || text[text.length - 1] !== '"') return null;
  const opaque = text.slice(1, -1);
  if (opaque.includes('"')) return null;
  return { opaque };
}

/**
 * 解析 If-None-Match 列表。引号内的逗号不参与切分；非法项跳过。
 * 返回 '*' 或 { opaque }。
 */
function splitHeaderTags(text) {
  const tags = [];
  const len = text.length;
  let i = 0;
  while (i < len) {
    const ch = text[i];
    if (isSeparator(ch)) {
      i += 1;
      continue;
    }
    if (ch === '*') {
      i += 1;
      let j = i;
      while (j < len && ETAG_WHITESPACE.has(text[j])) j += 1;
      if (j >= len || text[j] === ',') {
        tags.push('*');
        i = j;
      } else {
        while (i < len && text[i] !== ',') i += 1; // * 后跟非法字符，整项丢弃
      }
      continue;
    }
    if (ch === 'W' && text[i + 1] === '/') i += 2;
    if (text[i] !== '"') {
      // 非法 token：跳到下一个逗号。
      while (i < len && text[i] !== ',') i += 1;
      continue;
    }
    i += 1; // 跳过开引号
    let opaque = '';
    let closed = false;
    while (i < len) {
      if (text[i] === '"') {
        closed = true;
        i += 1;
        break;
      }
      opaque += text[i];
      i += 1;
    }
    if (!closed) break; // 引号未闭合，后续内容不可信
    let j = i;
    while (j < len && ETAG_WHITESPACE.has(text[j])) j += 1;
    if (j < len && text[j] !== ',') {
      // 闭引号后不是逗号或结尾（如 "abc"x、"abc" "def"），整项非法。
      while (j < len && text[j] !== ',') j += 1;
      i = j;
      continue;
    }
    tags.push({ opaque });
    i = j;
  }
  return tags;
}

/**
 * If-None-Match 是否匹配当前 ETag（弱比较）。
 *
 * @param {string|string[]|undefined|null} headerValue 请求头原值
 * @param {string} currentEtag 响应将要发送的 ETag（强或弱均可）
 * @returns {boolean}
 */
export function ifNoneMatchMatches(headerValue, currentEtag) {
  const current = parseEntityTag(currentEtag);
  if (!current) return false;
  const raw = headerText(headerValue);
  if (!raw.trim()) return false;
  for (const tag of splitHeaderTags(raw)) {
    if (tag === '*') return true;
    if (tag.opaque === current.opaque) return true;
  }
  return false;
}
