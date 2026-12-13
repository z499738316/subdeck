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
  declare category: string;

  constructor(category = 'unknown') {
    super('vm_unavailable');
    this.name = 'VmUnavailableError';
    this.category = category;
  }
}

/** 单跳响应体读取器视图（真实 Body 与测试注入对象同形）。 */
type BodyReader = {
  read: () => Promise<{ done: boolean; value: Uint8Array }>;
  cancel: () => Promise<unknown>;
};

/** 单跳响应视图：注入 fetch 与统一出站运行期均返回该形状。 */
type FetchResponseView = {
  ok: boolean;
  status: number;
  headers?: { get?: (name: string) => string | null } | null;
  body?: { cancel: () => Promise<unknown>; getReader?: () => BodyReader | null } | null;
  text: () => Promise<string>;
};

type FetchImpl = (input: unknown, init?: Record<string, unknown>) => Promise<unknown>;

/** 查询/写入共同读取的配置子集；启用分支由 readVmConfig 填充。 */
export type VmClientConfig = {
  enabled?: boolean;
  baseUrl?: string;
  queryTimeoutMs?: number;
  responseLimitBytes?: number;
  writeTimeoutMs?: number;
};

export type PostPrometheusResult = { ok: boolean; category?: string };

/** 上游 query_range JSON 视图：base 只按 status/data 读取。 */
type VmPayloadView = {
  status?: unknown;
  data?: { resultType?: unknown; result?: unknown } | null;
};

export type QueryRangeOptions = {
  query?: unknown;
  start?: unknown;
  end?: unknown;
  step?: unknown;
  fetchImpl?: unknown;
  timeoutMs?: number;
};

/** 单条序列：metric 为标签对象（原样透传），points 为过滤后的 [秒, 值] 升序点。 */
export type QueryMetricSeries = {
  metric: Record<string, unknown>;
  points: Array<[number, number]>;
};

function resolveFetch(injected: unknown): FetchImpl {
  if (typeof injected === 'function') return injected as FetchImpl;
  // 边界：统一出站实现运行期同形（base 直接以 outboundFetch 作为默认）。
  return outboundFetch as FetchImpl;
}

async function readLimited(response: FetchResponseView, limitBytes: number): Promise<string> {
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
  const chunks: Uint8Array[] = [];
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

function categoryOfStatus(status: unknown): string {
  return Number.isInteger(status) ? 'status' : 'network';
}

/** 写入一批 Prometheus 文本行；成功返回 {ok:true}，失败返回 {ok:false,category}。 */
export async function postPrometheusImport(
  config: { baseUrl: string; writeTimeoutMs?: number },
  body: string,
  { fetchImpl, timeoutMs }: { fetchImpl?: unknown; timeoutMs?: number } = {},
): Promise<PostPrometheusResult> {
  const url = new URL('/api/v1/import/prometheus', config.baseUrl);
  try {
    // 边界：注入 fetch 与 outboundFetch 的返回形态由传输实现决定（base 直接读取 ok/status）。
    const response = (await resolveFetch(fetchImpl)(trustedTarget(url), {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      body,
      signal: AbortSignal.timeout(timeoutMs ?? config.writeTimeoutMs ?? 2000),
    })) as FetchResponseView;
    if (!response.ok) return { ok: false, category: categoryOfStatus(response.status) };
    return { ok: true };
  } catch (error) {
    // 异常对象边界：只按既有 name 判定超时（catch 变量为 unknown）。
    const view = error as { name?: unknown } | null | undefined;
    const name = typeof view?.name === 'string' ? view.name : '';
    return { ok: false, category: name === 'TimeoutError' ? 'timeout' : 'network' };
  }
}

function parseSeriesValue(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : Number.parseFloat(String(value));
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeOneSeries(series: unknown): QueryMetricSeries | null {
  if (!series || typeof series !== 'object') return null;
  // 边界：series 为上游 query_range JSON 结果项，base 直接按 values/metric 读取。
  const view = series as { values?: unknown; metric?: unknown };
  if (!Array.isArray(view.values)) return null;
  if (!view.metric || typeof view.metric !== 'object') return null;
  const points: Array<[number, number]> = [];
  let lastTs = -Infinity;
  for (const pair of view.values.slice(0, MAX_QUERY_POINTS)) {
    if (!Array.isArray(pair) || pair.length < 2) continue;
    const ts = Number(pair[0]);
    const value = parseSeriesValue(pair[1]);
    if (!Number.isSafeInteger(ts) || ts <= 0 || value === null) continue;
    if (ts <= lastTs) continue;
    lastTs = ts;
    points.push([ts, value]);
  }
  if (points.length === 0) return null;
  // 边界：metric 已在上方判定为非 null 对象，base 原样透传。
  return { metric: view.metric as Record<string, unknown>, points };
}

/**
 * query_range：返回 [{metric, points:[[ts,value]]}]（已过滤有限值/非升序/空序列）。
 * 任意失败（超时/非 2xx/畸形 JSON/超限）统一抛出 VmUnavailableError。
 */
export async function vmQueryRange(
  config: VmClientConfig,
  { query, start, end, step, fetchImpl, timeoutMs }: QueryRangeOptions = {},
): Promise<QueryMetricSeries[]> {
  // 边界：调用方仅在 VM 启用时进入，启用分支必带 baseUrl（base 直接用作 URL 基址）。
  const url = new URL('/api/v1/query_range', config.baseUrl as string);
  url.searchParams.set('query', String(query));
  url.searchParams.set('start', String(start));
  url.searchParams.set('end', String(end));
  url.searchParams.set('step', String(step));
  // VM 默认 rollup 缓存会按缓存网格对齐求值时间戳，长 range 且样本较新时返回空；
  // 逐次带 nocache=1，不全局加 -search.disableCache（避免影响其它查询的缓存性能）。
  url.searchParams.set('nocache', '1');
  let response: FetchResponseView;
  try {
    response = (await resolveFetch(fetchImpl)(trustedTarget(url), {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs ?? config.queryTimeoutMs ?? 3000),
    })) as FetchResponseView;
  } catch (error) {
    const view = error as { name?: unknown } | null | undefined;
    const name = typeof view?.name === 'string' ? view.name : '';
    logger.warn('指标查询失败', { category: name === 'TimeoutError' ? 'timeout' : 'network' });
    throw new VmUnavailableError(name === 'TimeoutError' ? 'timeout' : 'network');
  }
  if (!response.ok) {
    logger.warn('指标查询失败', { category: categoryOfStatus(response.status) });
    throw new VmUnavailableError(categoryOfStatus(response.status));
  }
  let payload: unknown;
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
  const body = payload as VmPayloadView;
  if (body?.status !== 'success' || body?.data?.resultType !== 'matrix') {
    logger.warn('指标查询失败', { category: 'shape' });
    throw new VmUnavailableError('shape');
  }
  const result = Array.isArray(body.data?.result) ? body.data.result : [];
  if (result.length > MAX_QUERY_SERIES) {
    logger.warn('指标查询失败', { category: 'too_many_series' });
    throw new VmUnavailableError('too_many_series');
  }
  const series: QueryMetricSeries[] = [];
  for (const item of result) {
    const normalized = normalizeOneSeries(item);
    if (normalized) series.push(normalized);
  }
  return series;
}

/** 仅日志用：类别名安全，无 URL/上游正文。 */
export function vmErrorCategory(error: unknown): string {
  return error instanceof VmUnavailableError ? error.category : 'unknown';
}

export function logQueryFailure(error: unknown): void {
  logger.warn('指标查询失败', { category: vmErrorCategory(error) });
}
