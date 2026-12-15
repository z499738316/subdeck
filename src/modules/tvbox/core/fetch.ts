import { HttpError } from '../../../infra/errors.js';
import { outboundFetch, resolveSafeTarget } from '../../../infra/outbound-http.js';
import { isFollowableRedirect, stripCrossOriginHeaders } from '../../../shared/redirect-headers.js';
import { MAX_REDIRECTS, TVBOX_FETCH_TIMEOUT_MS, TVBOX_MAX_BYTES } from './constants.js';

/*
 * 远程源加载（S6-6b-2 自 src/tvbox.js 原样移出）。TVBox 聚合和资源导入共用：
 * 限制大小、超时、重定向次数，每跳重新做 SSRF 校验；跨源重定向丢弃自定义请求头
 * 且不恢复。安全语义（判定顺序、fake-IP 例外、异常文案）与 base 逐字一致。
 */

export type FetchRemoteTextOptions = {
  headers?: Record<string, string>;
  userAgent?: string;
  maxBytes?: number;
  timeoutMs?: number;
  fetchImpl?: unknown;
  lookup?: unknown;
  signal?: AbortSignal;
};

export type FetchedText = {
  text: string;
  bytes: number;
  finalUrl: string;
  contentType: string;
};

type BodyReader = {
  read: () => Promise<{ done: boolean; value: Uint8Array }>;
  cancel: () => Promise<unknown>;
  releaseLock?: () => void;
};

type FetchBody = {
  getReader: () => BodyReader;
  cancel: () => Promise<unknown>;
};

/** 单跳响应视图：注入 fetch 与统一出站运行期均返回该形状。 */
type FetchResponse = {
  status: number;
  ok: boolean;
  headers: { get: (name: string) => string | null };
  body: FetchBody | null;
  arrayBuffer: () => Promise<ArrayBuffer>;
};

type FetchInit = {
  method?: string;
  redirect?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
};

type FetchImpl = (input: unknown, init?: FetchInit) => Promise<unknown>;

/** resolveSafeTarget 的本地选项视图：lookup 为注入 seam，只在函数时透传。 */
type SafeTargetOptions = {
  allowPrivate: boolean;
  lookup?: (host: string) => Promise<unknown>;
};

/** 单跳结果：重定向时只带 redirect，成功时带完整正文。 */
type HopResult = {
  redirect?: string;
  text?: string;
  bytes?: number;
  finalUrl?: string;
  contentType?: string;
};

/**
 * 拉取远程文本。TVBox 聚合和资源导入共用：限制大小、超时、重定向次数，
 * 每跳重新做 SSRF 校验；跨源重定向丢弃自定义请求头且不恢复（shared/redirect-headers 同一口径）。
 */
export async function fetchRemoteText(
  url: unknown,
  {
    headers = {},
    userAgent = 'Sub-Deck TVBoxAggregate',
    maxBytes = TVBOX_MAX_BYTES,
    timeoutMs = TVBOX_FETCH_TIMEOUT_MS,
    fetchImpl = outboundFetch,
    lookup,
    signal,
  }: FetchRemoteTextOptions = {},
): Promise<FetchedText> {
  const limit = Number.isFinite(maxBytes) && maxBytes > 0 ? Math.round(maxBytes) : TVBOX_MAX_BYTES;
  const timeout =
    Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.round(timeoutMs) : TVBOX_FETCH_TIMEOUT_MS;
  const deadline = Date.now() + timeout;
  if (signal?.aborted) throw new HttpError(502, '源请求已取消');
  let current = await assertSafeUrl(url, { lookup });
  let requestHeaders = { ...headers };

  for (let attempt = 0; attempt <= MAX_REDIRECTS; attempt += 1) {
    if (signal?.aborted) throw new HttpError(502, '源请求已取消');
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new HttpError(502, '源请求超时');
    const hop = await fetchHop(
      current,
      userAgent,
      requestHeaders,
      remaining,
      limit,
      fetchImpl,
      signal,
    );
    if (signal?.aborted) throw new HttpError(502, '源请求已取消');
    // 边界：无 redirect 时 fetchHop 返回完整正文对象，base 直接返回同一对象。
    if (!hop.redirect) return hop as FetchedText;
    if (attempt >= MAX_REDIRECTS) throw new HttpError(502, '源重定向次数过多');
    const next = await assertSafeUrl(new URL(hop.redirect, current).href, { lookup });
    requestHeaders = stripCrossOriginHeaders(current, next, requestHeaders);
    current = next;
  }

  throw new HttpError(502, '源重定向次数过多');
}

/* 单跳读取：返回重定向目标或完整正文；timer 覆盖到正文读取结束。 */
async function fetchHop(
  target: URL,
  userAgent: string,
  requestHeaders: Record<string, string>,
  remaining: number,
  limit: number,
  fetchImpl: unknown,
  signal?: AbortSignal,
): Promise<HopResult> {
  const { response, cleanup } = await requestOnce(
    target,
    userAgent,
    requestHeaders,
    remaining,
    fetchImpl,
    signal,
  );
  try {
    if (isFollowableRedirect(response.status)) {
      if (response.body) await response.body.cancel().catch(() => {});
      const location = response.headers.get('location');
      if (!location) throw new HttpError(502, '源返回了无效重定向');
      return { redirect: location };
    }
    if (!response.ok) {
      if (response.body) await response.body.cancel().catch(() => {});
      throw new HttpError(502, `源返回 HTTP ${response.status}`);
    }
    const buffer = await readResponseLimited(response, limit);
    return {
      text: buffer.toString('utf8'),
      bytes: buffer.length,
      finalUrl: target.href,
      contentType: response.headers.get('content-type') || '',
    };
  } catch (err) {
    // 异常对象边界：只按既有 name 判定 abort（catch 变量为 unknown）。
    const view = err as { name?: unknown } | null | undefined;
    if (view && view.name === 'AbortError') throw new HttpError(502, '源请求超时');
    throw err;
  } finally {
    cleanup();
  }
}

/* 单跳请求：deadline 内中断；timer 由调用方在正文读取/取消后清理。 */
async function requestOnce(
  target: URL,
  userAgent: string,
  requestHeaders: Record<string, string>,
  remaining: number,
  fetchImpl: unknown = outboundFetch,
  signal?: AbortSignal,
): Promise<{ response: FetchResponse; cleanup: () => void }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), remaining);
  const onAbort = () => controller.abort();
  const cleanupAbort = () => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  };
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    // 边界：注入 fetch / 统一出站运行期返回同形响应；base 直接调用传入值。
    const response = (await (fetchImpl as FetchImpl)(target, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'user-agent': userAgent,
        accept: 'application/json,text/plain,*/*',
        ...requestHeaders,
      },
      signal: controller.signal,
    })) as FetchResponse;
    return { response, cleanup: cleanupAbort };
  } catch (err) {
    cleanupAbort();
    const view = err as { name?: unknown; message?: unknown } | null | undefined;
    if (view && view.name === 'AbortError') throw new HttpError(502, '源请求超时');
    throw new HttpError(502, `源请求失败：${view && view.message ? view.message : '网络错误'}`);
  }
}

function formatByteLimit(limit: number): string {
  if (limit >= 1024 * 1024) {
    const mb = limit / 1024 / 1024;
    return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(limit / 1024))} KB`;
}

async function readResponseLimited(
  response: FetchResponse,
  limit = TVBOX_MAX_BYTES,
): Promise<Buffer> {
  const maxBytes = Number.isFinite(limit) && limit > 0 ? limit : TVBOX_MAX_BYTES;
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > maxBytes) {
    if (response.body) await response.body.cancel().catch(() => {});
    throw new HttpError(502, `源内容超过 ${formatByteLimit(maxBytes)}`);
  }
  if (!response.body) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) {
      throw new HttpError(502, `源内容超过 ${formatByteLimit(maxBytes)}`);
    }
    return buffer;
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
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new HttpError(502, `源内容超过 ${formatByteLimit(maxBytes)}`);
      }
      chunks.push(chunk);
    }
  } finally {
    if (typeof reader.releaseLock === 'function') reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

/**
 * 校验出站 URL 并返回携带本次解析结果的 URL（受信目标标记）。
 * 解析/私网/fake-IP 语义与错误文案的唯一实现在 src/infra/outbound-http.js；
 * 本函数保留 tvbox 的公开签名供既有调用方与测试使用。
 */
export async function assertSafeUrl(
  value: unknown,
  { allowPrivate = false, lookup }: { allowPrivate?: boolean; lookup?: unknown } = {},
): Promise<URL> {
  const options: SafeTargetOptions = { allowPrivate };
  // 边界：lookup 注入 seam 为 unknown（调用方可能传测试桩），仅在函数时透传。
  if (typeof lookup === 'function') options.lookup = lookup as (host: string) => Promise<unknown>;
  return resolveSafeTarget(value, options);
}
