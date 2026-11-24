// 内置订阅引擎连接与响应封装（S6-6b-1 自 src/substore.js 搬入）。
// apiUrlOverride 可变单例只在本文件出现一次（server.js 经根门面的 setSubStoreApiUrl 写入）。
import { HttpError } from '../../../errors.js';

export const DEFAULT_TIMEOUT = 20 * 1000;
export const DOWNLOAD_TIMEOUT = 90 * 1000;

function trimBase(value) {
  return String(value || '')
    .trim()
    .replace(/\/+$/, '');
}

// 内置引擎启动后由 server.js 写入实际监听地址，优先于环境变量。
let apiUrlOverride = '';

export function setSubStoreApiUrl(url) {
  apiUrlOverride = trimBase(url);
}

export function getSubStoreApiUrl() {
  return apiUrlOverride || trimBase(process.env.SUBSTORE_API_URL);
}

export function isSubStoreConfigured() {
  return Boolean(getSubStoreApiUrl());
}

export async function request(
  path,
  { method = 'GET', body, timeout = DEFAULT_TIMEOUT, headers: extraHeaders } = {},
) {
  const base = getSubStoreApiUrl();
  if (!base) throw new HttpError(503, '订阅引擎尚未启动');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  const headers = { Accept: 'application/json', ...(extraHeaders || {}) };
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  try {
    const response = await fetch(`${base}${path.startsWith('/') ? path : `/${path}`}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await response.text();
    if (!response.ok) {
      let detail = '';
      let upstreamStatus = 0;
      try {
        const parsed = JSON.parse(text);
        detail = parsed?.error?.message || parsed?.message || '';
        const details = Number(parsed?.error?.details);
        if (Number.isInteger(details) && details >= 400 && details < 500) {
          upstreamStatus = details;
        }
      } catch {
        /* 非 JSON 错误体 */
      }
      // 上游的 4xx 是用户可修正的输入错误，保留语义；其余统一视为引擎异常。
      const statusMap = { 400: 400, 404: 404, 409: 409, 413: 413, 422: 400 };
      throw new HttpError(
        statusMap[response.status] || statusMap[upstreamStatus] || 502,
        detail || `订阅引擎返回 ${response.status}`,
      );
    }
    return text;
  } catch (err) {
    if (err instanceof HttpError) throw err;
    if (err.name === 'AbortError') throw new HttpError(504, '订阅引擎请求超时');
    throw new HttpError(502, `无法连接订阅引擎：${err.message}`);
  } finally {
    clearTimeout(timer);
  }
}

export function parseEnvelope(text, label) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpError(502, `${label}返回格式异常`);
  }
  if (!parsed || parsed.status !== 'success') {
    throw new HttpError(502, parsed?.error?.message || `${label}读取失败`);
  }
  return parsed.data;
}

export async function requestJson(path, options = {}, label = '订阅引擎') {
  return parseEnvelope(await request(path, options), label);
}

export function parseList(text, label) {
  const data = parseEnvelope(text, label);
  return Array.isArray(data) ? data : [];
}

export async function subscriptionNames() {
  const data = parseList(await request('/api/subs'), '订阅');
  return new Set(data.map((item) => String(item?.name || '').trim()).filter(Boolean));
}

export async function collectionNames() {
  const data = parseList(await request('/api/collections'), '组合订阅');
  return new Set(data.map((item) => String(item?.name || '').trim()).filter(Boolean));
}
