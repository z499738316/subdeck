/* B3c TVBox 重定向安全链（复制旧内核 + 注入 fetchImpl/assertSafeUrl）。
 * 初始 + 逐跳 assertSafeUrl（含每跳双重校验）、GET/manual/仅 UA、5 跳上限、
 * hopFlags 可变盒等价原 hopTimedOut 闭包；安全语义零改动。 */
import {
  classifyFetchError,
  classifySafeUrlError,
  httpReason,
  readBodyLimitedText,
} from './outcome.js';
import { safeHost } from '../../../shared/net-guard.js';
import { judgeTvboxBody } from './judge.js';
import type { ErrorLike, FetchResponseLike } from '../book-source/outcome.js';
import type { TvboxTiming } from './constants.js';
import type { TvboxLiveChannel, TvboxParsedLive } from './live-parse.js';
import type { TvboxTarget } from './targets.js';

export const MAX_REDIRECTS = 5;

export { safeHost };

/** assertSafeUrl 返回的安全目标（生产为携带本次解析结果的 URL 对象，原样传给 fetchImpl）。 */
export type SafeUrlTarget = URL;

/** 体检请求预算/计数状态（run state 同形，逐跳读写）。 */
export interface TvboxFetchState {
  requestCount: number;
  requestLimit: number;
  capReached: boolean;
  runDeadlineAt?: number;
  timedOut?: boolean;
  hostNext?: Map<string, number>;
}

export interface TvboxFetchOptions {
  userAgent: string;
  deadlineAt?: number;
  signal?: AbortSignal | null;
  state?: TvboxFetchState | null;
  pacing?: Map<string, number> | null;
  isCancelled?: () => unknown;
  isRunTimedOut?: () => unknown;
  isTargetTimedOut?: () => unknown;
}

export interface TvboxFetchDeps {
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
  getTiming(): TvboxTiming;
  parseTvboxLiveList(text: unknown): TvboxParsedLive;
}

/** 探测结果（键序由各分支字面量固定；错误只含固定 code/host）。 */
export interface TvboxFetchOutcome {
  status?: string;
  reasonCode?: string;
  httpStatus?: number;
  redirects?: number;
  host?: string;
  bodyBytes?: number;
  truncated?: boolean;
  attempts?: number;
  parseStatus?: string;
  channels?: TvboxLiveChannel[];
  groupCount?: number;
  badLines?: number;
  channelCount?: number;
  incomplete?: boolean;
  cancelled?: boolean;
  target?: SafeUrlTarget;
}

interface HopOutcomeContext {
  hopFlags: { timedOut: boolean };
  isCancelled: () => unknown;
  isRunTimedOut: () => unknown;
  isTargetTimedOut: () => unknown;
}

interface HopResponseResult {
  response: FetchResponseLike;
  timer: NodeJS.Timeout;
  onAbort: () => void;
  controller: AbortController;
  hopFlags: { timedOut: boolean };
}

/** 单跳结果：终止 outcome，或拿到响应与清理句柄等待判定。 */
type HopRequestResult = TvboxFetchOutcome | HopResponseResult;

interface HopContext {
  target: TvboxTarget;
  options: TvboxFetchOptions;
  deps: TvboxFetchDeps;
  markRunDeadline: () => void;
  state: TvboxFetchState | null | undefined;
  isCancelled: () => unknown;
  isRunTimedOut: () => unknown;
  isTargetTimedOut: () => unknown;
  controller?: AbortController;
}

/** 响应正文读取用 controller：performHopRequest 成功后已在同一跳内赋值（? 仅类型收窄）。 */
/** 跳前置检查：返回终止 outcome，或通过校验的安全目标（二选一）。 */
type HopPrecondition = { outcome: TvboxFetchOutcome } | { target: SafeUrlTarget };

/** 重定向解析：跟随（带新地址）或终止 outcome（二选一）。 */
type RedirectResolution = TvboxFetchOutcome | { follow: true; current: string };

export function sleep(ms: number, signal?: AbortSignal | null): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      cleanup();
      const err = new Error('aborted');
      err.name = 'AbortError';
      reject(err);
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    if (signal?.aborted) return onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function reserveHostSlot(
  host: string,
  state: { hostNext?: Map<string, number> },
  signal: AbortSignal | null | undefined,
  intervalMs: number,
): Promise<void> {
  const key = String(host || '').toLowerCase();
  if (!key) return;
  const now = Date.now();
  const next = Math.max(now, state.hostNext?.get(key) || 0);
  if (state.hostNext) state.hostNext.set(key, next + intervalMs);
  const wait = next - now;
  if (wait > 0) await sleep(wait, signal);
}

// FR1：循环顶前置检查（取消/超时/deadline/限额/SSRF/节流），返回 outcome 或 null。
async function checkHopPreconditions(
  current: string,
  redirects: number,
  hop: HopContext,
  deps: TvboxFetchDeps,
): Promise<HopPrecondition> {
  const { options, markRunDeadline, state, isCancelled, isRunTimedOut, isTargetTimedOut } = hop;
  const { deadlineAt } = options;
  if (isCancelled())
    return { outcome: { status: 'unknown', reasonCode: 'cancelled', httpStatus: 0, redirects } };
  if (isRunTimedOut() || isTargetTimedOut()) {
    return { outcome: { status: 'unknown', reasonCode: 'incomplete', httpStatus: 0, redirects } };
  }
  if (deadlineAt && Date.now() >= deadlineAt) {
    markRunDeadline();
    return { outcome: { status: 'unknown', reasonCode: 'incomplete', httpStatus: 0, redirects } };
  }
  if (state && state.requestCount >= state.requestLimit) {
    state.capReached = true;
    return { outcome: { status: 'unknown', reasonCode: 'incomplete', httpStatus: 0, redirects } };
  }
  let safe;
  try {
    safe = await deps.assertSafeUrl(current, { allowPrivate: false });
  } catch (err) {
    const reasonCode = classifySafeUrlError(err);
    return {
      outcome: {
        status: reasonCode === 'dns_error' ? 'suspect' : 'unknown',
        reasonCode,
        httpStatus: 0,
        redirects,
        host: safeHost(current),
      },
    };
  }
  if (state) state.requestCount += 1;
  try {
    await reserveHostSlot(
      safe.hostname,
      state || { hostNext: options.pacing || new Map() },
      options.signal,
      deps.getTiming().hostIntervalMs,
    );
  } catch {
    return { outcome: { status: 'unknown', reasonCode: 'incomplete', httpStatus: 0, redirects } };
  }
  return { target: safe };
}

// FR2：发起单跳请求（timer/hopFlags 可变盒/onAbort），失败段内清理后返回 outcome。
// 参数类型化后保持单行签名以维持函数 ≤60 行；格式指令不改变运行期与类型语义。
// prettier-ignore
async function performHopRequest(current: SafeUrlTarget, redirects: number, hop: HopContext, deps: TvboxFetchDeps): Promise<HopRequestResult> {
  const { options, markRunDeadline, isCancelled, isRunTimedOut, isTargetTimedOut } = hop;
  const { userAgent, deadlineAt, signal } = options;
  const remaining = deadlineAt ? deadlineAt - Date.now() : deps.getTiming().requestTimeoutMs;
  if (remaining <= 0) {
    markRunDeadline();
    return { status: 'unknown', reasonCode: 'incomplete', httpStatus: 0, redirects };
  }
  const controller = new AbortController();
  const hopFlags = { timedOut: false };
  // 与原闭包一致：timer 置位 → markRunDeadline → abort（读取在 FR5/FR2 catch）。
  const timer = setTimeout(
    () => {
      hopFlags.timedOut = true;
      markRunDeadline();
      controller.abort();
    },
    Math.max(1, Math.min(deps.getTiming().requestTimeoutMs, remaining)),
  );
  const onAbort = () => controller.abort();
  if (signal?.aborted) onAbort();
  else signal?.addEventListener('abort', onAbort, { once: true });
  let response;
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
    // base 原 fetch catch 分支：先 hopTimedOut → cancelled → run/target 超时 → classifyFetchError。
    if (hopFlags.timedOut) {
      return {
        status: 'suspect',
        reasonCode: 'connect_timeout',
        httpStatus: 0,
        redirects,
        host: safeHost(current),
      };
    }
    if (isCancelled()) {
      return { status: 'unknown', reasonCode: 'cancelled', httpStatus: 0, redirects };
    }
    if (isRunTimedOut() || isTargetTimedOut()) {
      return { status: 'unknown', reasonCode: 'incomplete', httpStatus: 0, redirects };
    }
    return {
      status: 'suspect',
      reasonCode: classifyFetchError(err),
      httpStatus: 0,
      redirects,
      host: safeHost(current),
    };
  }
  return { response, timer, onAbort, controller, hopFlags };
}

// FR3：3xx 重定向目标解析（先取消 body，location 后二次 assertSafeUrl）。
async function resolveRedirectTarget(
  current: string,
  redirects: number,
  response: FetchResponseLike,
  status: number,
  deps: TvboxFetchDeps,
): Promise<RedirectResolution> {
  if (response.body) await response.body.cancel().catch(() => {});
  if (redirects >= MAX_REDIRECTS) {
    return {
      status: 'suspect',
      reasonCode: 'redirects',
      httpStatus: status,
      redirects,
      host: safeHost(current),
    };
  }
  const location = response.headers.get('location');
  if (!location) {
    return {
      status: 'unknown',
      reasonCode: 'redirect_error',
      httpStatus: status,
      redirects,
      host: safeHost(current),
    };
  }
  let nextUrl;
  try {
    nextUrl = new URL(location, current).href;
  } catch {
    return {
      status: 'unknown',
      reasonCode: 'redirect_error',
      httpStatus: status,
      redirects,
      host: safeHost(current),
    };
  }
  try {
    await deps.assertSafeUrl(nextUrl, { allowPrivate: false });
  } catch (err) {
    return {
      status: 'unknown',
      reasonCode: classifySafeUrlError(err),
      httpStatus: status,
      redirects,
      host: safeHost(current),
    };
  }
  return { follow: true, current: nextUrl };
}

// FR4：非 3xx 响应正文读取与结果构造（键序冻结）。
async function judgeHopResponse(
  current: string,
  redirects: number,
  hop: HopContext,
  response: FetchResponseLike,
  status: number,
  contentType: string,
): Promise<TvboxFetchOutcome> {
  const body = await readBodyLimitedText(response, {
    deadlineAt: hop.options.deadlineAt,
    signal: hop.controller?.signal,
  });
  if (status >= 200 && status < 300) {
    const judged = judgeTvboxBody(
      hop.target,
      { text: body.text, contentType, finalUrl: current },
      hop.deps,
    );
    return {
      ...judged,
      httpStatus: status,
      redirects,
      host: safeHost(current),
      bodyBytes: body.bytes,
      truncated: body.truncated,
    };
  }
  const judged = httpReason(status);
  return {
    status: judged.status,
    reasonCode: judged.reasonCode,
    httpStatus: status,
    redirects,
    host: safeHost(current),
    bodyBytes: body.bytes,
    truncated: body.truncated,
  };
}

// FR5：第二 try 的 catch 异常分类（hopFlags.timedOut 先于 cancelled，host=safeHost(current)）。
function classifyHopFailure(
  raw: unknown,
  current: string,
  redirects: number,
  hop: HopOutcomeContext,
): TvboxFetchOutcome {
  // 异常对象边界：catch 变量为 unknown，仅按原逻辑读取可选 code/cause。
  const err = raw as ErrorLike | null | undefined;
  const { hopFlags, isCancelled, isRunTimedOut, isTargetTimedOut } = hop;
  if (hopFlags.timedOut) {
    return {
      status: 'suspect',
      reasonCode: 'connect_timeout',
      httpStatus: 0,
      redirects,
      host: safeHost(current),
    };
  }
  if (isCancelled()) {
    return { status: 'unknown', reasonCode: 'cancelled', httpStatus: 0, redirects };
  }
  if (isRunTimedOut() || isTargetTimedOut()) {
    return { status: 'unknown', reasonCode: 'incomplete', httpStatus: 0, redirects };
  }
  return {
    status: 'suspect',
    reasonCode: classifyFetchError(err),
    httpStatus: 0,
    redirects,
    host: safeHost(current),
  };
}

// 参数类型化后保持单行签名以维持函数 ≤60 行；格式指令不改变运行期与类型语义。
// prettier-ignore
export async function fetchTvboxWithRedirects(target: TvboxTarget, options: TvboxFetchOptions, deps: TvboxFetchDeps): Promise<TvboxFetchOutcome> {
  const { state } = options;
  let current = target.url;
  let redirects = 0;
  const runDeadlineAt = Number(state?.runDeadlineAt) || 0;
  const deadlineMarksRun = Boolean(
    runDeadlineAt && options.deadlineAt && options.deadlineAt >= runDeadlineAt,
  );
  const markRunDeadline = () => {
    if (deadlineMarksRun && state) state.timedOut = true;
  };
  const isCancelled = () => Boolean(options.isCancelled?.());
  const isRunTimedOut = () => Boolean(options.isRunTimedOut?.());
  const isTargetTimedOut = () => Boolean(options.isTargetTimedOut?.());
  const hop: HopContext = {
    target,
    options,
    deps,
    markRunDeadline,
    state,
    isCancelled,
    isRunTimedOut,
    isTargetTimedOut,
  };

  while (true) {
    const precondition = await checkHopPreconditions(current, redirects, hop, deps);
    if ('outcome' in precondition) return precondition.outcome;
    const requested = await performHopRequest(precondition.target, redirects, hop, deps);
    if (!('response' in requested)) return requested;
    const { response, timer, onAbort, controller, hopFlags } = requested;
    hop.controller = controller;
    try {
      const status = Number(response.status) || 0;
      const contentType = response.headers.get('content-type') || '';
      if ([301, 302, 303, 307, 308].includes(status)) {
        const resolved = await resolveRedirectTarget(
          current,
          redirects,
          response,
          status,
          hop.deps,
        );
        if ('follow' in resolved) {
          current = resolved.current;
          redirects += 1;
          continue;
        }
        return resolved;
      }
      return await judgeHopResponse(current, redirects, hop, response, status, contentType);
    } catch (err) {
      return classifyHopFailure(err, current, redirects, { hopFlags, ...hop });
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    }
  }
}
