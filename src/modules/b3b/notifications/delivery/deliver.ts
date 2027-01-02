/*
 * 通知单次投递域（S4-15 自 src/notifications.js 原样移出）。
 * 最多 5 次重定向、逐跳 SSRF 校验、Webhook 跨源剥离鉴权/签名头、非 Webhook
 * 跨源直接失败、单次尝试共享 deadline、响应体两道 64KB 上限均逐字保持；
 * 为满足新函数 ≤60 行，把每跳 fetch 抽为 fetchHop、3xx 处理抽为 resolveRedirectHop、
 * 终态响应解释抽为 interpretFinalResponse，控制流与返回值顺序不变。
 * 301/302/303 仅对 Webhook 改为 GET 且丢弃 body（body 头与签名头同跳移除），
 * 307/308 保持当前跳的方法与 body；非 Webhook 保持原有 POST + 原 body 口径。
 */
import { assertSafeUrl } from '../../../tvbox/core/index.js';
import { outboundFetch } from '../../../../infra/outbound-http.js';
import { timing } from './timing.js';
import { ERROR_MESSAGES, classifyFetchError, classifySafeUrlError, errorReason } from './errors.js';
import { buildChannelRequestWithDeps } from './request.js';
import type { ChannelRequest, NotificationChannel, NotificationPayload } from './request.js';
import { sendSmtpMail } from '../../../notifications/delivery/smtp.js';

type FetchImpl = (target: URL, init: RequestInit) => Promise<Response>;
type Lookup = (hostname: string) => Promise<{ address: string; family: number }[]>;
// JS 迁移期（checkJs:false）：assertSafeUrl 的 JS 推断签名只含 allowPrivate；
// lookup 是既有运行期选项，类型断言仅补齐擦除型参数形状，不改变调用值。
interface UrlOpts {
  allowPrivate: boolean;
  lookup?: Lookup;
}

export interface Deps {
  clampText: (value: unknown, max?: number) => string;
  fetchImpl?: FetchImpl;
  lookup?: Lookup;
  now?: () => number;
}

interface Args {
  channel: NotificationChannel;
  payload: NotificationPayload;
  signal?: AbortSignal;
}

export interface DeliveryResult {
  ok: boolean;
  kind: string;
  status: number;
  message: string;
}

type Result = DeliveryResult;

interface Hop {
  headers: Record<string, string>;
  method: string;
  body: string | undefined;
  allowPrivate: boolean;
}

interface CaughtError {
  name?: unknown;
  message?: unknown;
  code?: unknown;
  cause?: CaughtError | null;
}

type FetchOutcome =
  { error: Result; response?: undefined } | { response: Response; error?: undefined };

interface FetchHopArgs {
  target: URL;
  method: string;
  headers: Record<string, string>;
  body?: string;
  deadline: number;
  fetchImpl?: FetchImpl;
  signal?: AbortSignal;
}

interface RedirectArgs {
  channel: NotificationChannel;
  request: ChannelRequest;
  hop: Hop;
  current: URL;
  response: Response;
  attempt: number;
  deps: Deps;
}

type RedirectOutcome =
  { error: Result; next?: undefined; hop?: undefined } | { error?: undefined; next: URL; hop: Hop };

interface LimitedBody {
  tooLarge: boolean;
  text: string;
}

type ReadLimited = LimitedBody | { timeout: true };

interface NextHop {
  method: string;
  body: string | undefined;
  dropBody: boolean;
}

const REDIRECT_LIMIT = 5;
const MAX_RESPONSE_BYTES = 64 * 1024;
const WEBHOOK_GET_STATUSES = Object.freeze([301, 302, 303]);
const REQUEST_BODY_HEADERS = Object.freeze([
  'content-type',
  'content-length',
  'content-encoding',
  'content-language',
  'content-location',
]);

/** 大小写不敏感地删除请求头，返回新对象；被剥离的头随跳传递，后续不恢复。 */
function withoutHeaders(
  headers: Record<string, string>,
  names: readonly string[],
): Record<string, string> {
  const drop = new Set(names.map((name) => String(name).toLowerCase()));
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (!drop.has(key.toLowerCase())) result[key] = value;
  }
  return result;
}

/** Webhook 下一跳：301/302/303 改 GET 并丢 body；307/308 保持当前方法与 body。 */
function nextWebhookHop(status: number, method: string, body: string | undefined): NextHop {
  if (WEBHOOK_GET_STATUSES.includes(Number(status))) {
    return { method: 'GET', body: undefined, dropBody: true };
  }
  return { method, body, dropBody: false };
}

function abortError(): Error {
  const error = new Error('请求超时');
  error.name = 'AbortError';
  return error;
}

/** 每次读块共享本次尝试的 deadline 与中止信号，避免响应头到达后正文读取无限挂起。 */
async function readChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  deadline: number,
  signal?: AbortSignal,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  const remaining = deadline - Date.now();
  if (signal?.aborted || remaining <= 0) throw abortError();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    return await new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
      timer = setTimeout(() => reject(abortError()), remaining);
      timer.unref?.();
      if (signal) {
        onAbort = () => reject(abortError());
        signal.addEventListener('abort', onAbort, { once: true });
      }
      reader.read().then(resolve, reject);
    });
  } finally {
    if (timer) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  }
}

function isAbortLike(err: unknown): boolean {
  const name = (err as { name?: unknown } | null | undefined)?.name;
  return name === 'AbortError' || name === 'TimeoutError';
}

async function readResponseLimited(
  response: Response,
  deadline: number,
  signal?: AbortSignal,
): Promise<ReadLimited> {
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > MAX_RESPONSE_BYTES) {
    if (response.body) await response.body.cancel().catch(() => {});
    return { tooLarge: true, text: '' };
  }
  if (!response.body) return { tooLarge: false, text: '' };
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      let step: ReadableStreamReadResult<Uint8Array>;
      try {
        step = await readChunk(reader, deadline, signal);
      } catch (err) {
        await reader.cancel().catch(() => {});
        if (isAbortLike(err)) return { timeout: true };
        throw err;
      }
      if (step.done) break;
      const value = step.value;
      total += value?.byteLength || 0;
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => {});
        return { tooLarge: true, text: '' };
      }
      if (value?.byteLength) chunks.push(Buffer.from(value));
    }
  } finally {
    if (typeof reader.releaseLock === 'function') reader.releaseLock();
  }
  return { tooLarge: false, text: Buffer.concat(chunks).toString('utf8') };
}

function interpretFinalResponse(status: number): Result {
  if (status >= 200 && status < 300) return { ok: true, kind: '', status, message: '' };
  const kind = status >= 500 ? 'http_5xx' : 'http_4xx';
  return {
    ok: false,
    kind,
    status,
    message: errorReason(kind, { status }),
  };
}

async function finalResultOf(
  response: Response,
  deadline: number,
  signal?: AbortSignal,
): Promise<Result> {
  const limited = await readResponseLimited(response, deadline, signal);
  if ('timeout' in limited) {
    return { ok: false, kind: 'timeout', status: 0, message: ERROR_MESSAGES.timeout };
  }
  if (limited.tooLarge) {
    return {
      ok: false,
      kind: 'too_large',
      status: response.status,
      message: ERROR_MESSAGES.too_large,
    };
  }
  return interpretFinalResponse(response.status);
}

/** 单跳 fetch：共享本次尝试的 deadline 与中止信号，超时/网络异常归类后原样返回。 */
async function fetchHop({
  target,
  method,
  headers,
  body,
  deadline,
  fetchImpl = outboundFetch,
  signal,
}: FetchHopArgs): Promise<FetchOutcome> {
  const remaining = deadline - Date.now();
  if (remaining <= 0 || signal?.aborted) {
    return { error: { ok: false, kind: 'timeout', status: 0, message: ERROR_MESSAGES.timeout } };
  }
  try {
    const response = await fetchImpl(target, {
      method,
      redirect: 'manual',
      headers,
      body,
      signal,
    });
    return { response };
  } catch (err) {
    const caught = err as CaughtError | null | undefined;
    const kind = classifyFetchError(caught);
    return { error: { ok: false, kind, status: 0, message: errorReason(kind) } };
  }
}

/** 3xx 跳处理：取消响应体、复检 Location SSRF、跨源剥离/阻断；返回下一跳或错误。 */
async function resolveRedirectHop({
  channel,
  request,
  hop,
  current,
  response,
  attempt,
  deps,
}: RedirectArgs): Promise<RedirectOutcome> {
  if (response.body) await response.body.cancel().catch(() => {});
  const location = response.headers.get('location');
  if (!location || attempt >= REDIRECT_LIMIT) {
    return {
      error: {
        ok: false,
        kind: 'redirects',
        status: response.status,
        message: ERROR_MESSAGES.redirects,
      },
    };
  }
  const nextUrl = new URL(location, current).href;
  // 每一跳按实际目标 URL 重新计算，且权限只收不放：官方域名即使从自建地址跳转过来
  // 也强制禁止内网；官方地址出发的链路后续跳转同样不得放宽到内网（AC-19）。
  const nextAllowPrivate = hop.allowPrivate && resolveAllowPrivate(channel);
  let next: URL;
  try {
    next = await assertSafeUrl(nextUrl, {
      allowPrivate: nextAllowPrivate,
      lookup: deps.lookup,
    } as UrlOpts);
  } catch (err) {
    const kind = classifySafeUrlError(err as CaughtError | null | undefined);
    return { error: { ok: false, kind, status: 0, message: errorReason(kind) } };
  }
  let { headers, method, body } = hop;
  if (next.origin !== current.origin) {
    if (channel.type !== 'webhook') {
      return {
        error: {
          ok: false,
          kind: 'redirects',
          status: response.status,
          message: '跨源重定向已阻止',
        },
      };
    }
    // 鉴权头与签名头可能只对原站有效，跨源重定向一律丢弃（大小写不敏感），避免泄露。
    headers = withoutHeaders(headers, [...request.authHeaders, ...request.signatureHeaders]);
  }
  if (channel.type === 'webhook') {
    const rewrite = nextWebhookHop(response.status, method, body);
    ({ method, body } = rewrite);
    // 301/302/303 丢掉 body 时，body 相关头与签名头从这一跳起不再发送。
    if (rewrite.dropBody) {
      headers = withoutHeaders(headers, [...REQUEST_BODY_HEADERS, ...request.signatureHeaders]);
    }
  }
  return { next, hop: { headers, method, body, allowPrivate: nextAllowPrivate } };
}

/** 单跳请求：把注入的 fetch/lookup 与共享 deadline 传给 fetchHop。 */
function requestHop(
  deps: Deps,
  current: URL,
  hop: Hop,
  deadline: number,
  signal?: AbortSignal,
): Promise<FetchOutcome> {
  return fetchHop({
    target: current,
    ...hop,
    deadline,
    fetchImpl: deps.fetchImpl,
    signal,
  });
}

function initialHop(request: ChannelRequest, allowPrivate: boolean): Hop {
  return { headers: { ...request.headers }, method: 'POST', body: request.body, allowPrivate };
}

/** Webhook 默认放行内网/本机；邮件（SMTP）不经过 HTTP 投递链。 */
function resolveAllowPrivate(channel: NotificationChannel): boolean {
  return channel.type === 'webhook';
}

interface AttemptGuard {
  signal: AbortSignal;
  dispose(): void;
}

/** 单次尝试级超时与外部取消：生命周期覆盖全部重定向跳与最终响应正文读取。 */
function startAttemptGuard(deadline: number, signal?: AbortSignal): AttemptGuard {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), Math.max(0, deadline - Date.now()));
  timer.unref?.();
  return {
    signal: controller.signal,
    dispose() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    },
  };
}

interface AttemptArgs {
  deps: Deps;
  channel: NotificationChannel;
  request: ChannelRequest;
  current: URL;
  hop: Hop;
  deadline: number;
  signal: AbortSignal;
}

async function runHttpAttempt({
  deps,
  channel,
  request,
  current,
  hop,
  deadline,
  signal,
}: AttemptArgs): Promise<Result> {
  for (let attempt = 0; attempt <= REDIRECT_LIMIT; attempt += 1) {
    const fetched = await requestHop(deps, current, hop, deadline, signal);
    if (fetched.error) return fetched.error;
    const response = fetched.response;
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const redirect = await resolveRedirectHop({
        channel,
        request,
        hop,
        current,
        response,
        attempt,
        deps,
      });
      if (redirect.error) return redirect.error;
      current = redirect.next;
      hop = redirect.hop;
      continue;
    }
    return finalResultOf(response, deadline, signal);
  }
  return { ok: false, kind: 'redirects', status: 0, message: ERROR_MESSAGES.redirects };
}

/**
 * 发送一次通知（S4-15 起实现移入本域）；公共入口由根门面保持。
 * 最多 5 次重定向，逐跳做 SSRF 校验；Webhook 跨源重定向丢弃自定义鉴权头；
 * 单次尝试 10s 超时；响应体最多读 64KB。
 */
export async function deliverOnceWithDeps(
  deps: Deps,
  { channel, payload, signal }: Args,
): Promise<Result> {
  if (channel.type === 'email') {
    return sendSmtpMail({
      config: channel.config || {},
      title: payload.title,
      message: payload.message,
      deadline: Date.now() + timing.timeoutMs,
      signal,
    });
  }
  const request = buildChannelRequestWithDeps(deps, channel, payload);
  if (!request.url) {
    return { ok: false, kind: 'invalid_url', status: 0, message: ERROR_MESSAGES.invalid_url };
  }
  const allowPrivate = resolveAllowPrivate(channel);
  const deadline = Date.now() + timing.timeoutMs;
  let current: URL;
  try {
    current = await assertSafeUrl(request.url, { allowPrivate, lookup: deps.lookup } as UrlOpts);
  } catch (err) {
    const kind = classifySafeUrlError(err as CaughtError | null | undefined);
    return { ok: false, kind, status: 0, message: errorReason(kind) };
  }

  const hop = initialHop(request, allowPrivate);
  const guard = startAttemptGuard(deadline, signal);
  try {
    return await runHttpAttempt({
      deps,
      channel,
      request,
      current,
      hop,
      deadline,
      signal: guard.signal,
    });
  } finally {
    guard.dispose();
  }
}
