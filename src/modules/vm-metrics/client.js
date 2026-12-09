import { moduleLogger } from '../../infra/logger.js';
import { outboundFetch, trustedTarget } from '../../infra/outbound-http.js';

/*
 * VictoriaMetrics 内部客户端：只允许两个固定路径
 *   POST /api/v1/import/prometheus
 *   GET  /api/v1/query_range
 * 不跟随重定向（redirect:'error'）、带超时、限制响应体；错误只携带类别，
 * 不把上游状态码/body/URL/堆栈交给调用方或日志。
 */
const logger = moduleLogger('vm-metrics');
const MAX_QUERY_SERIES = 500;
const MAX_QUERY_POINTS = 2000;

export class VmUnavailableError extends Error {
  constructor(category = 'unknown') {
    super('vm_unavailable');
    this.name = 'VmUnavailableError';
    this.category = category;
  }
}

function resolveFetch(injected) {
  if (typeof injected === 'function') return injected;
  return outboundFetch;
}

async function readLimited(response, limitBytes) {
  const declared = Number(response.headers?.get?.('content-length') || 0);
  if (Number.isFinite(declared) && declared > limitBytes) {
    await response.body?.cancel().catch(() => {});
    throw new VmUnavailableError('too_large');
  }
  const reader = response.body?.getReader?.();
  if (!reader) {
    const text = await response.text();
    if (Buffer.byteLength(text) > limitBytes) throw new VmUnavailableError('too_large');
    return text;
  }
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limitBytes) {
      try {
        await reader.cancel();
      } catch {
        /* ignore */
      }
      throw new VmUnavailableError('too_large');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function categoryOfStatus(status) {
  return Number.isInteger(status) ? 'status' : 'network';
}

/** 写入一批 Prometheus 文本行；成功返回 {ok:true}，失败返回 {ok:false,category}。 */
export async function postPrometheusImport(config, body, { fetchImpl, timeoutMs } = {}) {
  const url = new URL('/api/v1/import/prometheus', config.baseUrl);
  try {
    const response = await resolveFetch(fetchImpl)(trustedTarget(url), {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      body,
      signal: AbortSignal.timeout(timeoutMs ?? config.writeTimeoutMs ?? 2000),
    });
    if (!response.ok) return { ok: false, category: categoryOfStatus(response.status) };
    return { ok: true };
  } catch (error) {
    const name = typeof error?.name === 'string' ? error.name : '';
    return { ok: false, category: name === 'TimeoutError' ? 'timeout' : 'network' };
  }
}

function parseSeriesValue(value) {
  const parsed = typeof value === 'number' ? value : Number.parseFloat(String(value));
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeOneSeries(series) {
  if (!series || typeof series !== 'object' || !Array.isArray(series.values)) return null;
  if (!series.metric || typeof series.metric !== 'object') return null;
  const points = [];
  let lastTs = -Infinity;
  for (const pair of series.values.slice(0, MAX_QUERY_POINTS)) {
    if (!Array.isArray(pair) || pair.length < 2) continue;
    const ts = Number(pair[0]);
    const value = parseSeriesValue(pair[1]);
    if (!Number.isSafeInteger(ts) || ts <= 0 || value === null) continue;
    if (ts <= lastTs) continue;
    lastTs = ts;
    points.push([ts, value]);
  }
  if (points.length === 0) return null;
  return { metric: series.metric, points };
}

/**
 * query_range：返回 [{metric, points:[[ts,value]]}]（已过滤有限值/非升序/空序列）。
 * 任意失败（超时/非 2xx/畸形 JSON/超限）统一抛出 VmUnavailableError。
 */
export async function vmQueryRange(config, { query, start, end, step, fetchImpl, timeoutMs } = {}) {
  const url = new URL('/api/v1/query_range', config.baseUrl);
  url.searchParams.set('query', String(query));
  url.searchParams.set('start', String(start));
  url.searchParams.set('end', String(end));
  url.searchParams.set('step', String(step));
  // VM 默认启用 rollup 结果缓存：命中缓存时按缓存网格对齐求值时间戳，
  // 长 range（24h/7d/30d）且样本较新时会落在最后一个求值点之后而返回空。
  // 查询侧逐次带 nocache=1 保证长 range 立即可查；不全局加 -search.disableCache，
  // 避免影响 VM 其它查询的缓存性能。
  url.searchParams.set('nocache', '1');
  let response;
  try {
    response = await resolveFetch(fetchImpl)(trustedTarget(url), {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs ?? config.queryTimeoutMs ?? 3000),
    });
  } catch (error) {
    const name = typeof error?.name === 'string' ? error.name : '';
    logger.warn('指标查询失败', { category: name === 'TimeoutError' ? 'timeout' : 'network' });
    throw new VmUnavailableError(name === 'TimeoutError' ? 'timeout' : 'network');
  }
  if (!response.ok) {
    logger.warn('指标查询失败', { category: categoryOfStatus(response.status) });
    throw new VmUnavailableError(categoryOfStatus(response.status));
  }
  let payload;
  try {
    const text = await readLimited(response, config.responseLimitBytes ?? 4 * 1024 * 1024);
    payload = JSON.parse(text);
  } catch (error) {
    if (error instanceof VmUnavailableError) {
      logger.warn('指标查询失败', { category: error.category });
      throw error;
    }
    logger.warn('指标查询失败', { category: 'parse' });
    throw new VmUnavailableError('parse');
  }
  if (payload?.status !== 'success' || payload?.data?.resultType !== 'matrix') {
    logger.warn('指标查询失败', { category: 'shape' });
    throw new VmUnavailableError('shape');
  }
  const result = Array.isArray(payload.data.result) ? payload.data.result : [];
  if (result.length > MAX_QUERY_SERIES) {
    logger.warn('指标查询失败', { category: 'too_many_series' });
    throw new VmUnavailableError('too_many_series');
  }
  const series = [];
  for (const item of result) {
    const normalized = normalizeOneSeries(item);
    if (normalized) series.push(normalized);
  }
  return series;
}

/** 仅日志用：类别名安全，无 URL/上游正文。 */
export function vmErrorCategory(error) {
  return error instanceof VmUnavailableError ? error.category : 'unknown';
}

export function logQueryFailure(error) {
  logger.warn('指标查询失败', { category: vmErrorCategory(error) });
}
