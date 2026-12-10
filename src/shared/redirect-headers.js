// 手动跟随 HTTP 重定向时的跨源判定、请求头剥离与方法改写（纯函数，无 IO）。
// MCP 上游（src/modules/b5b/mcp/upstream/）与远程文本拉取（src/modules/tvbox/core/fetch.js、
// src/modules/ai-tools/io.js）共用同一口径，避免凭据在跨源跳转时泄露给第三方。

/** 只跟随这 5 个状态码；300/304/305/306 等不跟随。 */
const FOLLOWABLE_REDIRECT_STATUSES = Object.freeze([301, 302, 303, 307, 308]);

/** 跨源后允许保留的头（只取调用方给出的系统默认值，不取用户配置值）。 */
export const CROSS_ORIGIN_SAFE_HEADERS = Object.freeze([
  'accept',
  'content-type',
  'mcp-protocol-version',
  'user-agent',
]);

/** 方法改写为 GET 后必须删除的请求体相关头（fetch 规范 request-body-header）。 */
const REQUEST_BODY_HEADERS = Object.freeze([
  'content-type',
  'content-length',
  'content-encoding',
  'content-language',
  'content-location',
]);

/**
 * 是否跟随该重定向状态码。
 * @param {unknown} status
 * @returns {boolean}
 */
export function isFollowableRedirect(status) {
  return FOLLOWABLE_REDIRECT_STATUSES.includes(Number(status));
}

/**
 * 归一化 origin：ws:/wss: 先映射为 http:/https:；不透明 origin 与无法解析的 URL 返回 null。
 * @param {unknown} url
 * @returns {string | null}
 */
export function redirectOrigin(url) {
  let parsed;
  try {
    parsed = url instanceof URL ? url : new URL(String(url));
  } catch {
    return null;
  }
  let { protocol } = parsed;
  if (protocol === 'ws:') protocol = 'http:';
  else if (protocol === 'wss:') protocol = 'https:';
  if (protocol !== parsed.protocol) {
    try {
      parsed = new URL(`${protocol}//${parsed.host}/`);
    } catch {
      return null;
    }
  }
  const { origin } = parsed;
  return origin && origin !== 'null' ? origin : null;
}

/**
 * 两个 URL 是否同源；任一无法判定（解析失败/不透明 origin）一律视为跨源。
 * @param {unknown} a
 * @param {unknown} b
 * @returns {boolean}
 */
export function isSameOrigin(a, b) {
  const left = redirectOrigin(a);
  const right = redirectOrigin(b);
  return Boolean(left && right && left === right);
}

/**
 * 把普通对象 / Headers / [[k, v]] 数组归一化为新的普通对象（不修改入参）。
 * @param {unknown} headers
 * @returns {Record<string, string>}
 */
export function toHeaderObject(headers) {
  /** @type {Record<string, string>} */
  const result = {};
  if (!headers) return result;
  const entries =
    typeof (/** @type {{ entries?: unknown }} */ (headers).entries) === 'function' &&
    !Array.isArray(headers)
      ? /** @type {{ entries: () => Iterable<[string, string]> }} */ (headers).entries()
      : Array.isArray(headers)
        ? headers
        : Object.entries(/** @type {Record<string, unknown>} */ (headers));
  for (const entry of entries) {
    if (!Array.isArray(entry) || entry.length < 2) continue;
    const [key, value] = entry;
    if (value === undefined || value === null) continue;
    result[String(key)] = String(value);
  }
  return result;
}

/**
 * 去掉指定名称的头（大小写不敏感）。
 * @param {Record<string, string>} headers
 * @param {readonly string[]} names
 * @returns {Record<string, string>}
 */
function withoutKeys(headers, names) {
  const drop = new Set(names);
  /** @type {Record<string, string>} */
  const result = {};
  for (const [key, value] of Object.entries(headers)) {
    if (!drop.has(key.toLowerCase())) result[key] = value;
  }
  return result;
}

/**
 * 跨源时只保留白名单头，且值取自 safeDefaults（系统默认值）；同源时原样复制。
 * 返回新对象，不修改入参。
 * @param {unknown} prevUrl
 * @param {unknown} nextUrl
 * @param {unknown} headers
 * @param {Record<string, string>} [safeDefaults]
 * @returns {Record<string, string>}
 */
export function stripCrossOriginHeaders(prevUrl, nextUrl, headers, safeDefaults = {}) {
  if (isSameOrigin(prevUrl, nextUrl)) return toHeaderObject(headers);
  /** @type {Record<string, string>} */
  const result = {};
  for (const [key, value] of Object.entries(toHeaderObject(safeDefaults))) {
    const name = key.toLowerCase();
    if (CROSS_ORIGIN_SAFE_HEADERS.includes(name)) result[name] = value;
  }
  return result;
}

/**
 * 按 fetch 规范改写重定向后的方法：303 的非 GET/HEAD、301/302 的 POST 改为 GET 并丢弃 body；
 * 307/308 保持方法与 body。
 * @param {unknown} status
 * @param {string} [method]
 * @returns {{ method: string, dropBody: boolean }}
 */
export function rewriteRedirectMethod(status, method = 'GET') {
  const code = Number(status);
  const upper = String(method || 'GET').toUpperCase();
  const toGet =
    (code === 303 && upper !== 'GET' && upper !== 'HEAD') ||
    ((code === 301 || code === 302) && upper === 'POST');
  return { method: toGet ? 'GET' : upper, dropBody: toGet };
}

/**
 * 计算下一跳请求：先按状态码改写方法/body，再按跨源规则剥离请求头。
 * headers 应传“当前跳”实际使用的头（已剥离过的头继续往下传，剥离后不恢复）。
 * @param {{
 *   status: unknown,
 *   fromUrl: unknown,
 *   toUrl: unknown,
 *   method?: string,
 *   headers?: unknown,
 *   body?: unknown,
 *   safeDefaults?: Record<string, string>,
 * }} options
 * @returns {{ method: string, headers: Record<string, string>, body: unknown, crossOrigin: boolean }}
 */
export function buildRedirectRequest({
  status,
  fromUrl,
  toUrl,
  method,
  headers,
  body,
  safeDefaults,
}) {
  const { method: nextMethod, dropBody } = rewriteRedirectMethod(status, method);
  const crossOrigin = !isSameOrigin(fromUrl, toUrl);
  let nextHeaders = crossOrigin
    ? stripCrossOriginHeaders(fromUrl, toUrl, headers, safeDefaults)
    : toHeaderObject(headers);
  const nextBody = dropBody ? undefined : body;
  if (dropBody) nextHeaders = withoutKeys(nextHeaders, REQUEST_BODY_HEADERS);
  // 跨源白名单里的 content-type 只在 body 保留时出现。
  else if (crossOrigin && nextBody === undefined)
    nextHeaders = withoutKeys(nextHeaders, ['content-type']);
  return { method: nextMethod, headers: nextHeaders, body: nextBody, crossOrigin };
}
