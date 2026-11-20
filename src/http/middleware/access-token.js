import { safeEqual } from '../../infra/crypto.js';
import { sendJson, sendText } from '../response.js';

const URL_BASE = 'http://localhost';
const MODES = new Set(['content', 'gateway', 'bearer']);
const FAILURES = new Set(['notFound', 'unauthorized']);

function requestUrl(req) {
  const raw = typeof req?.url === 'string' && req.url ? req.url : '/';
  try {
    return new URL(raw, URL_BASE);
  } catch {
    // 非法 URL 不应导致鉴权异常绕过；按根路径处理，后续无候选即失败关闭。
    return new URL('/', URL_BASE);
  }
}

function firstHeaderValue(value) {
  if (Array.isArray(value)) return value.length > 0 ? String(value[0] ?? '') : '';
  if (value === null || value === undefined) return '';
  return String(value);
}

function readHeader(headers, name) {
  if (!headers || typeof headers !== 'object') return '';
  const lowerName = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lowerName) return firstHeaderValue(headers[key]);
  }
  return '';
}

function normalizeCandidate(value) {
  return firstHeaderValue(value).trim();
}

function readBearerToken(headers) {
  const authorization = readHeader(headers, 'authorization').trim();
  if (!authorization) return '';
  const match = /^Bearer\s+(.+)$/i.exec(authorization);
  return match ? match[1].trim() : '';
}

/**
 * 按模式收集请求携带的访问令牌候选。
 * content 只返回优先级最高的一个非空候选；gateway/bearer 返回候选列表供逐一比较。
 */
export function collectAccessTokens(req, { mode = 'content' } = {}) {
  if (!MODES.has(mode)) {
    throw new TypeError(`不支持的访问令牌模式：${String(mode)}`);
  }
  const headers = req?.headers;
  if (mode === 'content') {
    const query = requestUrl(req).searchParams;
    const ordered = [
      query.get('token'),
      readHeader(headers, 'x-access-token'),
      readHeader(headers, 'x-token'),
    ];
    for (const value of ordered) {
      const provided = normalizeCandidate(value);
      // 顺序靠前者非空即生效，后续来源不再参与，避免组合头绕过约定的优先级。
      if (provided) return [provided];
    }
    return [];
  }
  if (mode === 'bearer') {
    const provided = readBearerToken(headers);
    return provided ? [provided] : [];
  }
  const query = requestUrl(req).searchParams;
  const candidates = [];
  const add = (value) => {
    const provided = normalizeCandidate(value);
    if (provided && !candidates.includes(provided)) candidates.push(provided);
  };
  add(readBearerToken(headers));
  add(readHeader(headers, 'x-api-key'));
  add(readHeader(headers, 'x-access-token'));
  add(query.get('token'));
  return candidates;
}

function resolveExpected(expectedSource, req) {
  if (typeof expectedSource === 'function') {
    const value = expectedSource(req);
    return typeof value === 'string' ? value : '';
  }
  return typeof expectedSource === 'string' ? expectedSource : '';
}

function logRejection(logger, req, details) {
  if (!logger || typeof logger.warn !== 'function') return;
  // 只写路径与模式；query 和任何候选值都可能含令牌，禁止进入日志。
  logger.warn('访问令牌校验失败', {
    mode: details.mode,
    failure: details.failure,
    method: typeof req?.method === 'string' ? req.method : '',
    path: requestUrl(req).pathname,
  });
}

/**
 * 统一访问令牌中间件：校验通过后 await next()；失败时按 failure 返回 404 或 401。
 * expected 为空串/null/undefined（含函数返回空）时一律失败，绝不匿名放行。
 * 若失败时响应已开始写出（res.headersSent），不再写状态码与响应体，直接返回。
 */
export function requireAccessToken(options = {}) {
  const {
    expected: expectedOption,
    mode = 'content',
    failure = 'notFound',
    logger = null,
  } = options;
  if (!MODES.has(mode)) {
    throw new TypeError(`不支持的访问令牌模式：${String(mode)}`);
  }
  if (!FAILURES.has(failure)) {
    throw new TypeError(`不支持的失败语义：${String(failure)}`);
  }
  const isValidExpectedType =
    expectedOption === null ||
    expectedOption === undefined ||
    typeof expectedOption === 'string' ||
    typeof expectedOption === 'function';
  if (!isValidExpectedType) {
    throw new TypeError('expected 必须是字符串或返回字符串的函数');
  }

  return async function accessTokenMiddleware(req, res, next) {
    if (typeof next !== 'function') {
      throw new TypeError('next 必须是函数');
    }
    const expectedToken = resolveExpected(expectedOption, req);
    const candidates = collectAccessTokens(req, { mode });
    // 空期望值在比较前就必须拒绝：共享 safeEqual 会把两个空值视为相等。
    const isAllowed =
      expectedToken.length > 0 &&
      candidates.some((candidate) => safeEqual(expectedToken, candidate));
    if (!isAllowed) {
      logRejection(logger, req, { mode, failure });
      // 响应头已发出（headersSent）时只能保留上面的拒绝日志：此时再 writeHead/end 会抛
      // ERR_HTTP_HEADERS_SENT。直接返回，不调用 next、不写响应、不抛异常。
      if (res.headersSent) return;
      if (failure === 'unauthorized') {
        sendJson(res, 401, { error: { message: '未授权' } }, { 'WWW-Authenticate': 'Bearer' });
      } else {
        sendText(res, 404, 'Not Found');
      }
      return;
    }
    await next();
  };
}
