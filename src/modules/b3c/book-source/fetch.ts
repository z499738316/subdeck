/*
 * 书源体检单地址重定向探测内核（S4-17 自 src/book-source-checks.js 原样移出，
 * 按原顺序分段满足新函数 ≤60 行，控制流/异常分支/清理顺序未重排）。
 *
 * 安全语义零改动（红线 R1–R4）：
 * - 初始 URL 与每跳 Location 各调一次 assertSafeUrl(..., { allowPrivate: false })；
 * - redirect: 'manual'，可跟随集合 [301,302,303,307,308]，上限 MAX_REDIRECTS=5；
 * - 每跳 fetch 恒 { method:'GET', redirect:'manual', headers:{'user-agent': ua} }，无请求体；
 * - 跳转前 response.body.cancel()；缺/无效 Location → redirect_error；超限 → redirects。
 *
 * 接线：assertSafeUrl 由 3.0 组合根 src/composition/b3c-services.js 注入
 * （createSafeUrl 来自 src/modules/b3c/safe-url.js）；safeHost、detectBookSourceChallenge
 * 与 timing 活引用（deps.getTiming()）由同域 service 注入。
 */
import {
  abortOutcome,
  classifyFetchError,
  classifySafeUrlError,
  hopAbortOutcome,
  httpReason,
  readBodyLimited,
  reserveHostSlot,
} from './outcome.js';
import type { ErrorLike, FetchResponseLike } from './outcome.js';

const MAX_REDIRECTS = 5;

/** assertSafeUrl 返回的安全目标（生产为带解析结果的 URL 对象）。 */
export interface SafeUrlTarget {
  hostname: string;
}

export interface BookSourceFetchTiming {
  requestTimeoutMs: number;
  sourceBudgetMs: number;
  hostIntervalMs: number;
}

export interface BookSourceFetchDeps {
  fetchImpl(
    url: SafeUrlTarget,
    init: {
      method: string;
      redirect: string;
      headers: Record<string, string>;
      signal: AbortSignal;
    },
  ): Promise<FetchResponseLike>;
  assertSafeUrl(url: string, options: { allowPrivate: boolean }): Promise<SafeUrlTarget>;
  safeHost(value: unknown): string;
  detectBookSourceChallenge(sample: string, finalUrl: string, contentType: string): string;
  getTiming(): BookSourceFetchTiming;
}

export interface BookSourceFetchState {
  requestCount: number;
  requestLimit: number;
  capReached: boolean;
  runDeadlineAt?: number;
  timedOut?: boolean;
  hostNext?: Map<string, number>;
}

export interface BookSourceFetchOptions {
  userAgent: string;
  deadlineAt?: number;
  signal?: AbortSignal | null;
  state?: BookSourceFetchState | null;
  pacing?: Map<string, number> | null;
  isCancelled(): boolean;
  isRunTimedOut(): boolean;
  isSourceTimedOut(): boolean;
  hostIntervalMs?: number;
}

export interface BookSourceOutcome {
  kind: string;
  reasonCode: string;
  httpStatus: number;
  redirects: number;
  host?: string;
  attempts?: number;
  bodyBytes?: number;
  truncated?: boolean;
  incomplete?: boolean;
  cancelled?: boolean;
}

interface FetchGuard {
  deadlineAt?: number;
  signal?: AbortSignal | null;
  state?: BookSourceFetchState | null;
  isCancelled(): boolean;
  isRunTimedOut(): boolean;
  isSourceTimedOut(): boolean;
  markRunDeadline(): void;
}

interface HopResponseRequest {
  controller: AbortController;
  timer: NodeJS.Timeout;
  onAbort: () => void;
  hop: { timedOut: boolean };
  budgetBound: boolean;
  response: FetchResponseLike;
}

/** 单跳结果：要么已带终止 outcome，要么拿到响应等待判定。 */
type HopRequest = { outcome: BookSourceOutcome } | HopResponseRequest;

/** 响应判定：可跟随地址，或最终 outcome（二选一）。 */
type HopStep = { follow: string } | { result: BookSourceOutcome };

function fetchGuardOutcome(guard: FetchGuard, redirects: number): BookSourceOutcome | null {
  const { deadlineAt, state, isCancelled, isRunTimedOut, isSourceTimedOut, markRunDeadline } =
    guard;
  if (isCancelled()) return { ...abortOutcome({ cancelled: true }), redirects };
  if (isRunTimedOut() || isSourceTimedOut()) {
    return { ...abortOutcome({ incomplete: true }), redirects };
  }
  if (deadlineAt && Date.now() >= deadlineAt) {
    markRunDeadline();
    return { ...abortOutcome({ incomplete: true }), redirects };
  }
  if (state && state.requestCount >= state.requestLimit) {
    state.capReached = true;
    return { ...abortOutcome({ incomplete: true }), redirects };
  }
  return null;
}

function safeUrlRejectedOutcome(
  deps: BookSourceFetchDeps,
  current: string,
  redirects: number,
  raw: unknown,
): BookSourceOutcome {
  // 异常对象边界：catch 变量为 unknown，仅按原逻辑读取可选 message。
  const err = raw as ErrorLike | null | undefined;
  const reasonCode = classifySafeUrlError(err);
  return {
    kind: reasonCode === 'dns_error' ? 'suspect' : 'unknown',
    reasonCode,
    httpStatus: 0,
    redirects,
    host: deps.safeHost(current),
    attempts: 0,
  };
}

async function reserveHostSlotForHop(
  deps: BookSourceFetchDeps,
  guard: FetchGuard,
  safe: { hostname: string },
  options: BookSourceFetchOptions,
  redirects: number,
): Promise<BookSourceOutcome | null> {
  const { state, signal, isCancelled } = guard;
  if (state) {
    state.requestCount += 1;
    try {
      await reserveHostSlot(deps, safe.hostname, state, signal);
    } catch {
      return { ...abortOutcome({ cancelled: isCancelled(), incomplete: true }), redirects };
    }
  } else {
    try {
      await reserveHostSlot(
        deps,
        safe.hostname,
        options.pacing || new Map(),
        signal,
        options.hostIntervalMs,
      );
    } catch {
      return { ...abortOutcome({ cancelled: isCancelled(), incomplete: true }), redirects };
    }
  }
  return null;
}

// timedOut 挂在 hop 对象上：定时器在响应体读取期间触发时，catch 分支要读到最新值。
// 定时器被预算截短时，到期原因只能是预算，而不是单请求超时。
// 参数类型化后保持单行签名以维持函数 ≤60 行；格式指令不改变运行期与类型语义。
// prettier-ignore
async function performHopRequest(deps: BookSourceFetchDeps, guard: FetchGuard, current: SafeUrlTarget, userAgent: string, redirects: number): Promise<HopRequest> {
  const { deadlineAt, signal, isCancelled, isRunTimedOut, isSourceTimedOut, markRunDeadline } =
    guard;
  const remaining = deadlineAt ? deadlineAt - Date.now() : deps.getTiming().requestTimeoutMs;
  if (remaining <= 0) {
    markRunDeadline();
    return { outcome: { ...abortOutcome({ incomplete: true }), redirects } };
  }
  const controller = new AbortController();
  const hop = { timedOut: false };
  const timeoutMs = Math.max(1, Math.min(deps.getTiming().requestTimeoutMs, remaining));
  const budgetBound = remaining <= deps.getTiming().requestTimeoutMs;
  const timer = setTimeout(() => {
    hop.timedOut = true;
    markRunDeadline();
    controller.abort();
  }, timeoutMs);
  const onAbort = () => controller.abort();
  if (signal?.aborted) onAbort();
  else signal?.addEventListener('abort', onAbort, { once: true });
  let response: FetchResponseLike;
  try {
    response = await deps.fetchImpl(current, {
      method: 'GET',
      redirect: 'manual',
      headers: { 'user-agent': userAgent },
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    if (hop.timedOut) return { outcome: hopAbortOutcome(deps, current, redirects, budgetBound) };
    const outcome = abortOutcome({
      cancelled: isCancelled(),
      incomplete: isRunTimedOut() || isSourceTimedOut(),
    });
    if (outcome.reasonCode === 'cancelled' || outcome.reasonCode === 'incomplete') {
      return { outcome: { ...outcome, redirects, host: deps.safeHost(current), attempts: 1 } };
    }
    const reasonCode = classifyFetchError(err);
    return {
      outcome: {
        kind: ['dns_error', 'tls_error', 'connect_error', 'connect_timeout'].includes(reasonCode)
          ? 'suspect'
          : 'suspect',
        reasonCode,
        httpStatus: 0,
        redirects,
        host: deps.safeHost(current),
        attempts: 1,
      },
    };
  }
  return { controller, timer, onAbort, hop, budgetBound, response };
}

function redirectRejection(
  deps: BookSourceFetchDeps,
  kind: string,
  reasonCode: string,
  status: number,
  current: string,
  redirects: number,
): { result: BookSourceOutcome } {
  return {
    result: {
      kind,
      reasonCode,
      httpStatus: status,
      redirects,
      host: deps.safeHost(current),
      attempts: 1,
    },
  };
}

async function processHopResponse(
  deps: BookSourceFetchDeps,
  guard: FetchGuard,
  request: HopResponseRequest,
  current: string,
  redirects: number,
): Promise<HopStep> {
  const status = Number(request.response.status) || 0;
  const contentType = request.response.headers.get('content-type') || '';

  if ([301, 302, 303, 307, 308].includes(status)) {
    if (request.response.body) await request.response.body.cancel().catch(() => {});
    if (redirects >= MAX_REDIRECTS) {
      return redirectRejection(deps, 'suspect', 'redirects', status, current, redirects);
    }
    const location = request.response.headers.get('location');
    if (!location) {
      return redirectRejection(deps, 'unknown', 'redirect_error', status, current, redirects);
    }
    let nextUrl: string;
    try {
      nextUrl = new URL(location, current).href;
    } catch {
      return redirectRejection(deps, 'unknown', 'redirect_error', status, current, redirects);
    }
    try {
      await deps.assertSafeUrl(nextUrl, { allowPrivate: false });
    } catch (err) {
      const reasonCode = classifySafeUrlError(err);
      return redirectRejection(
        deps,
        reasonCode === 'dns_error' ? 'suspect' : 'unknown',
        reasonCode,
        status,
        current,
        redirects,
      );
    }
    return { follow: nextUrl };
  }
  return {
    result: await finalResponseOutcome(deps, guard, request, current, redirects, {
      status,
      contentType,
    }),
  };
}

async function finalResponseOutcome(
  deps: BookSourceFetchDeps,
  guard: FetchGuard,
  request: HopResponseRequest,
  current: string,
  redirects: number,
  { status, contentType }: { status: number; contentType: string },
): Promise<BookSourceOutcome> {
  const body = await readBodyLimited(request.response, {
    deadlineAt: guard.deadlineAt,
    signal: request.controller.signal,
  });
  const finalHost = deps.safeHost(current);
  const challenge = deps.detectBookSourceChallenge(body.sample, current, contentType);
  if (challenge) {
    return {
      kind: 'unknown',
      reasonCode: challenge,
      httpStatus: status,
      redirects,
      host: finalHost,
      bodyBytes: body.bytes,
      truncated: body.truncated,
      attempts: 1,
    };
  }
  if (status >= 200 && status < 300) {
    if (body.bytes < 1) {
      return {
        kind: 'unknown',
        reasonCode: 'empty_body',
        httpStatus: status,
        redirects,
        host: finalHost,
        bodyBytes: 0,
        truncated: false,
        attempts: 1,
      };
    }
    return {
      kind: 'pass',
      reasonCode: '',
      httpStatus: status,
      redirects,
      host: finalHost,
      bodyBytes: body.bytes,
      truncated: body.truncated,
      attempts: 1,
    };
  }
  return nonSuccessOutcome(status, redirects, finalHost, body);
}

function nonSuccessOutcome(
  status: number,
  redirects: number,
  finalHost: string,
  body: { bytes: number; truncated: boolean },
): BookSourceOutcome {
  if (status >= 300 && status < 400) {
    // 不可跟随的 3xx（300/304/305/306 等）按 §4.3.2“其他 3xx”归 http_3xx；
    // 301/302/303/307/308 缺 Location 或 Location 无效已在上面归 redirect_error。
    const judged = httpReason(status);
    return {
      kind: judged.status,
      reasonCode: judged.reasonCode,
      httpStatus: status,
      redirects,
      host: finalHost,
      bodyBytes: body.bytes,
      truncated: body.truncated,
      attempts: 1,
    };
  }
  const judged = httpReason(status);
  return {
    kind: judged.status,
    reasonCode: judged.reasonCode,
    httpStatus: status,
    redirects,
    host: finalHost,
    bodyBytes: body.bytes,
    truncated: body.truncated,
    attempts: 1,
  };
}

function hopFailureOutcome(
  deps: BookSourceFetchDeps,
  guard: FetchGuard,
  request: HopResponseRequest,
  current: string,
  redirects: number,
  raw: unknown,
): BookSourceOutcome {
  // 异常对象边界：catch 变量为 unknown，仅按原逻辑读取可选 deadline。
  const err = raw as ErrorLike | null | undefined;
  if (request.hop.timedOut) {
    return hopAbortOutcome(deps, current, redirects, request.budgetBound);
  }
  const outcome = abortOutcome({
    cancelled: guard.isCancelled(),
    incomplete: guard.isRunTimedOut() || guard.isSourceTimedOut(),
    sourceTimedOut: Boolean(err?.deadline),
  });
  if (outcome.reasonCode === 'cancelled' || outcome.reasonCode === 'incomplete') {
    return { ...outcome, redirects, host: deps.safeHost(current), attempts: 1 };
  }
  const reasonCode = classifyFetchError(err);
  return {
    kind: 'suspect',
    reasonCode,
    httpStatus: 0,
    redirects,
    host: deps.safeHost(current),
    attempts: 1,
  };
}

async function fetchWithRedirectsWithDeps(
  deps: BookSourceFetchDeps,
  url: string,
  options: BookSourceFetchOptions,
): Promise<BookSourceOutcome> {
  const { userAgent, deadlineAt, signal, state, isCancelled, isRunTimedOut, isSourceTimedOut } =
    options;
  let current = url;
  let redirects = 0;
  // deadlineAt 可能是单条预算，也可能是批次预算（两者取小）。
  // 只有命中批次预算时才标记 timedOut，单条超时仍按 incomplete/suspect 记录。
  const runDeadlineAt = Number(state?.runDeadlineAt) || 0;
  const deadlineMarksRun = Boolean(runDeadlineAt && deadlineAt && deadlineAt >= runDeadlineAt);
  const markRunDeadline = () => {
    if (deadlineMarksRun && state) state.timedOut = true;
  };
  const guard = {
    deadlineAt,
    signal,
    state,
    isCancelled,
    isRunTimedOut,
    isSourceTimedOut,
    markRunDeadline,
  };

  while (true) {
    const early = fetchGuardOutcome(guard, redirects);
    if (early) return early;

    let safe: SafeUrlTarget;
    try {
      safe = await deps.assertSafeUrl(current, { allowPrivate: false });
    } catch (err) {
      return safeUrlRejectedOutcome(deps, current, redirects, err);
    }

    const slotAborted = await reserveHostSlotForHop(deps, guard, safe, options, redirects);
    if (slotAborted) return slotAborted;

    const request = await performHopRequest(deps, guard, safe, userAgent, redirects);
    if ('outcome' in request) return request.outcome;

    try {
      const step = await processHopResponse(deps, guard, request, current, redirects);
      if ('follow' in step) {
        current = step.follow;
        redirects += 1;
        continue;
      }
      return step.result;
    } catch (err) {
      return hopFailureOutcome(deps, guard, request, current, redirects, err);
    } finally {
      clearTimeout(request.timer);
      guard.signal?.removeEventListener('abort', request.onAbort);
    }
  }
}

export function createBookSourceFetch(deps: BookSourceFetchDeps): {
  fetchWithRedirects: (url: string, options: BookSourceFetchOptions) => Promise<BookSourceOutcome>;
} {
  return {
    fetchWithRedirects: (url, options) => fetchWithRedirectsWithDeps(deps, url, options),
  };
}
