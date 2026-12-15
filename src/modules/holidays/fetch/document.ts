/* S4-23 C2：单地址拉取；所有 host/SSRF、deadline 与缓存依赖由根门面冻结注入。 */
import { outboundFetch } from '../../../infra/outbound-http.js';
import { safeHost } from '../../../shared/net-guard.js';
import type { FetchedHolidayDocument, HolidayRecord } from '../parse/index.js';
import type { HolidayCacheRow } from './state.js';

/** 单地址拉取结果；失败只带固定 code 与 host，不含完整 URL/token。 */
export interface HolidayFetchResult {
  ok: boolean;
  code?: string;
  source?: string;
  year?: number;
  requestedYear?: number;
  host?: string;
  records?: HolidayRecord[];
  papers?: string[];
  httpStatus?: number;
  durationMs?: number;
  bytes?: number;
  notModified?: boolean;
  notPublished?: boolean;
  etag?: string;
  lastModified?: string;
  primaryError?: HolidayFetchResult | null;
  backupError?: HolidayFetchResult | null;
}

/** 统一出站传输签名（生产为 outboundFetch；测试可注入）。 */
export type HolidayFetchImpl = (input: URL, init: RequestInit) => Promise<Response>;

/** 拉取域依赖：常量、解析器与统一出站均为注入，禁止在模块内新建连接。 */
export interface HolidayDocumentDeps {
  fetchImpl?: HolidayFetchImpl | null;
  HOLIDAY_UA: string;
  HOLIDAY_MAX_REDIRECTS: number;
  HOLIDAY_FETCH_TIMEOUT_MS: number;
  HOLIDAY_MAX_BYTES: number;
  HOLIDAY_PRIMARY_SOURCE: string;
  HOLIDAY_PRIMARY_HOSTS: string[];
  HOLIDAY_BACKUP_HOST: string;
  truncateText: (value: unknown, max: number) => string;
  assertSafeUrl: (value: unknown, options: { allowPrivate: boolean }) => Promise<URL>;
  validateFetchedDocument: (
    source: string,
    rawText: string,
    requestedYear: number,
  ) => FetchedHolidayDocument;
}

export interface HolidayDocumentOptions {
  deadline: number;
  cacheRow?: HolidayCacheRow | null;
  signal?: AbortSignal;
}

type CheckedSourceUrl = { error: string } | { url: URL; host: string };

type LimitedResponse = { tooLarge: true; buffer: null } | { tooLarge: false; buffer: Buffer };

type FetchOnceOutcome =
  | { response: Response; failure?: undefined }
  | { failure: HolidayFetchResult; response?: undefined };

type RedirectOutcome =
  | { error: HolidayFetchResult; current?: undefined; currentHost?: undefined }
  | { current: URL; currentHost: string; error?: undefined };

function allowedHosts(
  source: string,
  {
    HOLIDAY_PRIMARY_SOURCE,
    HOLIDAY_PRIMARY_HOSTS,
    HOLIDAY_BACKUP_HOST,
  }: {
    HOLIDAY_PRIMARY_SOURCE: string;
    HOLIDAY_PRIMARY_HOSTS: string[];
    HOLIDAY_BACKUP_HOST: string;
  },
): string[] {
  return source === HOLIDAY_PRIMARY_SOURCE ? HOLIDAY_PRIMARY_HOSTS : [HOLIDAY_BACKUP_HOST];
}

// 所有调用点都传齐四参；deps 保持必填，默认解构仍只作用于第三参对象。
function checkSourceUrl(
  value: unknown,
  source: string,
  { redirected = false }: { redirected?: boolean },
  deps: HolidayDocumentDeps,
): CheckedSourceUrl {
  let parsed: URL;
  try {
    parsed = new URL(String(value));
  } catch {
    return { error: redirected ? 'blocked_redirect' : 'blocked_host' };
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    parsed.port ||
    !allowedHosts(source, deps).includes(host)
  ) {
    return { error: redirected ? 'blocked_redirect' : 'blocked_host' };
  }
  return { url: parsed, host };
}

function classifySafeUrlFailure(err: unknown): string {
  const detail = err as { message?: unknown } | null | undefined;
  const message = String(detail?.message || '');
  if (message.includes('内网') || message.includes('本地网络')) return 'blocked_private';
  if (message.includes('无法解析')) return 'dns';
  return 'invalid_url';
}

async function readResponseLimited(
  response: Response,
  HOLIDAY_MAX_BYTES: number,
): Promise<LimitedResponse> {
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > HOLIDAY_MAX_BYTES) {
    if (response.body) await response.body.cancel().catch(() => {});
    return { tooLarge: true, buffer: null };
  }
  if (!response.body) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > HOLIDAY_MAX_BYTES) return { tooLarge: true, buffer: null };
    return { tooLarge: false, buffer };
  }
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      total += chunk.length;
      if (total > HOLIDAY_MAX_BYTES) {
        await reader.cancel().catch(() => {});
        return { tooLarge: true, buffer: null };
      }
      chunks.push(chunk);
    }
  } finally {
    if (typeof reader.releaseLock === 'function') reader.releaseLock();
  }
  return { tooLarge: false, buffer: Buffer.concat(chunks) };
}

function failure(
  code: string,
  {
    httpStatus = 0,
    host = '',
    durationMs = 0,
    bytes = 0,
    notPublished = false,
  }: {
    httpStatus?: number;
    host?: string;
    durationMs?: number;
    bytes?: number;
    notPublished?: boolean;
  } = {},
): HolidayFetchResult {
  return { ok: false, code, httpStatus, host, durationMs, bytes, notPublished };
}

async function responseFailure(
  response: Response,
  currentHost: string,
  started: number,
  code: string,
  options: { httpStatus?: number; bytes?: number; notPublished?: boolean } = {},
): Promise<HolidayFetchResult> {
  if (response.body) await response.body.cancel().catch(() => {});
  return failure(code, {
    httpStatus: response.status,
    host: currentHost,
    durationMs: Date.now() - started,
    ...options,
  });
}

function documentFailure(
  response: Response,
  currentHost: string,
  started: number,
  code: string,
  options: { bytes?: number; notPublished?: boolean } = {},
): HolidayFetchResult {
  return failure(code, {
    httpStatus: response.status,
    host: currentHost,
    durationMs: Date.now() - started,
    ...options,
  });
}

function notModifiedResult(
  response: Response,
  currentHost: string,
  {
    source,
    year,
    started,
    cacheRow,
    deps,
  }: {
    source: string;
    year: number;
    started: number;
    cacheRow: HolidayCacheRow;
    deps: HolidayDocumentDeps;
  },
): HolidayFetchResult {
  return {
    ok: true,
    notModified: true,
    code: '',
    source,
    year,
    host: currentHost,
    records: [],
    papers: [],
    httpStatus: 304,
    durationMs: Date.now() - started,
    bytes: 0,
    etag: deps.truncateText(response.headers.get('etag') || cacheRow.etag, 200),
    lastModified: deps.truncateText(
      response.headers.get('last-modified') || cacheRow.last_modified,
      100,
    ),
  };
}

async function fetchOnce(
  current: URL,
  currentHost: string,
  controller: AbortController,
  {
    source,
    cacheRow,
    started,
    deps,
  }: {
    source: string;
    cacheRow: HolidayCacheRow | null;
    started: number;
    deps: HolidayDocumentDeps;
  },
): Promise<FetchOnceOutcome> {
  const conditionalHeaders: Record<string, string> = {};
  if (cacheRow && cacheRow.source === source) {
    if (cacheRow.etag) conditionalHeaders['if-none-match'] = cacheRow.etag;
    if (cacheRow.last_modified) {
      conditionalHeaders['if-modified-since'] = cacheRow.last_modified;
    }
  }
  try {
    const fetchImpl: HolidayFetchImpl =
      typeof deps.fetchImpl === 'function' ? deps.fetchImpl : outboundFetch;
    const response = await fetchImpl(current, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'user-agent': deps.HOLIDAY_UA,
        accept: 'application/json',
        ...conditionalHeaders,
      },
      signal: controller.signal,
    });
    return { response };
  } catch (err) {
    const detail = err as { name?: unknown } | null | undefined;
    const code = detail?.name === 'AbortError' ? 'timeout' : 'connect';
    return { failure: failure(code, { host: currentHost, durationMs: Date.now() - started }) };
  }
}

async function followRedirect(
  response: Response,
  redirect: number,
  current: URL,
  currentHost: string,
  { source, started, deps }: { source: string; started: number; deps: HolidayDocumentDeps },
): Promise<RedirectOutcome> {
  if (response.body) await response.body.cancel().catch(() => {});
  if (redirect >= deps.HOLIDAY_MAX_REDIRECTS) {
    return {
      error: failure('redirects', {
        httpStatus: response.status,
        host: currentHost,
        durationMs: Date.now() - started,
      }),
    };
  }
  const location = response.headers.get('location');
  if (!location) {
    return { error: await responseFailure(response, currentHost, started, 'blocked_redirect') };
  }
  let nextUrl: string;
  try {
    nextUrl = new URL(location, current).href;
  } catch {
    return { error: await responseFailure(response, currentHost, started, 'blocked_redirect') };
  }
  const checked = checkSourceUrl(nextUrl, source, { redirected: true }, deps);
  if ('error' in checked) {
    return { error: await responseFailure(response, currentHost, started, checked.error) };
  }
  try {
    const target = await deps.assertSafeUrl(checked.url.href, { allowPrivate: false });
    return { current: target, currentHost: checked.host };
  } catch (err) {
    return {
      error: failure(classifySafeUrlFailure(err), {
        httpStatus: response.status,
        host: checked.host,
        durationMs: Date.now() - started,
      }),
    };
  }
}

function successResult(
  response: Response,
  document: FetchedHolidayDocument,
  currentHost: string,
  rawBytes: number,
  {
    source,
    year,
    started,
    deps,
  }: { source: string; year: number; started: number; deps: HolidayDocumentDeps },
): HolidayFetchResult {
  return {
    ok: true,
    code: '',
    source,
    year,
    host: currentHost,
    records: document.records,
    papers: document.papers,
    httpStatus: response.status,
    durationMs: Date.now() - started,
    bytes: rawBytes,
    etag: deps.truncateText(response.headers.get('etag'), 200),
    lastModified: deps.truncateText(response.headers.get('last-modified'), 100),
  };
}

async function handleNotModified(
  response: Response,
  currentHost: string,
  context: {
    source: string;
    year: number;
    started: number;
    cacheRow: HolidayCacheRow | null;
    deps: HolidayDocumentDeps;
  },
): Promise<HolidayFetchResult> {
  if (response.body) await response.body.cancel().catch(() => {});
  if (!context.cacheRow || context.cacheRow.source !== context.source) {
    return responseFailure(response, currentHost, context.started, 'http_error', {
      httpStatus: 304,
    });
  }
  return notModifiedResult(response, currentHost, { ...context, cacheRow: context.cacheRow });
}

async function parseResponse(
  response: Response,
  source: string,
  year: number,
  currentHost: string,
  started: number,
  deps: HolidayDocumentDeps,
): Promise<HolidayFetchResult> {
  const limited = await readResponseLimited(response, deps.HOLIDAY_MAX_BYTES);
  if (limited.tooLarge) {
    return documentFailure(response, currentHost, started, 'payload_too_large');
  }
  const rawBytes = limited.buffer.length;
  const rawText = limited.buffer.toString('utf8');
  if (!rawText.trim()) {
    return documentFailure(response, currentHost, started, 'not_published', {
      bytes: rawBytes,
      notPublished: true,
    });
  }
  let document;
  try {
    document = deps.validateFetchedDocument(source, rawText, year);
  } catch (err) {
    const detail = err as { code?: unknown } | null | undefined;
    return documentFailure(
      response,
      currentHost,
      started,
      detail?.code === 'invalid_schema' ? 'invalid_schema' : 'invalid_json',
      { bytes: rawBytes },
    );
  }
  if (document.notPublished) {
    return documentFailure(response, currentHost, started, 'not_published', {
      bytes: rawBytes,
      notPublished: true,
    });
  }
  return successResult(response, document, currentHost, rawBytes, { source, year, started, deps });
}

function failureFor(code: string, host: string, started: number): HolidayFetchResult {
  return failure(code, { host, durationMs: Date.now() - started });
}

function bindAbort(controller: AbortController, signal?: AbortSignal): () => void {
  if (!signal) return () => {};
  if (signal.aborted) {
    controller.abort();
    return () => {};
  }
  const onAbort = () => controller.abort();
  signal.addEventListener('abort', onAbort, { once: true });
  return () => signal.removeEventListener('abort', onAbort);
}

async function fetchFromTarget(
  target: URL,
  source: string,
  year: number,
  { deadline, cacheRow = null, signal }: HolidayDocumentOptions,
  deps: HolidayDocumentDeps,
  started: number,
): Promise<HolidayFetchResult> {
  let current = target;
  let currentHost = current.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const context = { source, year, started, cacheRow, deps };
  for (let redirect = 0; redirect <= deps.HOLIDAY_MAX_REDIRECTS; redirect += 1) {
    if (signal?.aborted) return failureFor('aborted', currentHost, started);
    const remaining = deadline - Date.now();
    if (remaining <= 0) return failureFor('timeout', currentHost, started);
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      Math.min(deps.HOLIDAY_FETCH_TIMEOUT_MS, remaining),
    );
    const unbindAbort = bindAbort(controller, signal);
    try {
      const request = await fetchOnce(current, currentHost, controller, context);
      if (request.failure) return request.failure;
      const { response } = request;
      if (response.status === 304) {
        return await handleNotModified(response, currentHost, context);
      }
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const followed = await followRedirect(response, redirect, current, currentHost, context);
        if (followed.error) return followed.error;
        current = followed.current;
        currentHost = followed.currentHost;
        continue;
      }
      if (response.status === 404) {
        return responseFailure(response, currentHost, started, 'not_published', {
          httpStatus: 404,
          notPublished: true,
        });
      }
      if (response.status < 200 || response.status >= 300) {
        return responseFailure(response, currentHost, started, 'http_error');
      }
      // timer 仍覆盖正文读取：上游返回响应头后停住/慢速滴流也会被 abort。
      return await parseResponse(response, source, year, currentHost, started, deps);
    } catch (err) {
      const detail = err as { name?: unknown } | null | undefined;
      if (detail?.name === 'AbortError') return failureFor('timeout', currentHost, started);
      throw err;
    } finally {
      clearTimeout(timer);
      unbindAbort();
    }
  }
  return failureFor('redirects', currentHost, started);
}

export async function fetchHolidayDocument(
  source: string,
  url: unknown,
  year: number,
  options: HolidayDocumentOptions,
  deps: HolidayDocumentDeps,
): Promise<HolidayFetchResult> {
  const started = Date.now();
  let target: URL;
  try {
    // 先做 SSRF 校验（私网/协议/userinfo 的既有 code 保持不变），再校验固定 host
    // 白名单；生产调用方只构造白名单 URL，这里 fail-closed 防止未来调用方绕过。
    target = await deps.assertSafeUrl(url, { allowPrivate: false });
  } catch (err) {
    const code = classifySafeUrlFailure(err);
    return failure(code, { host: safeHost(url), durationMs: Date.now() - started });
  }
  const checked = checkSourceUrl(url, source, {}, deps);
  if ('error' in checked) {
    return failure(checked.error, { host: safeHost(url), durationMs: Date.now() - started });
  }
  return fetchFromTarget(target, source, year, options, deps, started);
}
