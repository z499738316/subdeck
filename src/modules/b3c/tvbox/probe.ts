/* B3c TVBox 单目标探测重试（复制纯内核）。 */
import { isRetryable } from './outcome.js';
import { fetchTvboxWithRedirects, sleep } from './fetch.js';
import type { TvboxFetchDeps, TvboxFetchOutcome, TvboxFetchState } from './fetch.js';
import type { TvboxTarget } from './targets.js';

export interface TvboxProbeOptions {
  trigger?: string;
  userAgent?: string;
  deadlineAt?: number;
  signal?: AbortSignal | null;
  state?: TvboxFetchState | null;
  pacing?: Map<string, number> | null;
  isCancelled?: () => unknown;
  isRunTimedOut?: () => unknown;
  isTargetTimedOut?: () => unknown;
}

export interface TvboxProbeDeps extends TvboxFetchDeps {
  DEFAULT_TVBOX_UA: string;
  detectBookSourceChallenge?: unknown;
  clampText?: unknown;
  fetchWithRedirects?: unknown;
}

/**
 * 探测一个 TVBox 目标；网络/5xx 最多重试一次（间隔 2s）。
 * 返回结果不含完整 URL。
 */
export async function probeTvboxTargetWithDeps(
  deps: TvboxProbeDeps,
  target: TvboxTarget,
  options: TvboxProbeOptions = {},
): Promise<TvboxFetchOutcome> {
  const userAgent = options.userAgent || deps.DEFAULT_TVBOX_UA;
  const started = Date.now();
  const deadlineAt = options.deadlineAt || started + deps.getTiming().targetBudgetMs;
  const signal = options.signal || null;
  const state = options.state || null;
  const isCancelled = () => Boolean(options.isCancelled?.());
  const isRunTimedOut = () => Boolean(options.isRunTimedOut?.());
  const isTargetTimedOut = () => Boolean(options.isTargetTimedOut?.());

  let attempts = 0;
  let last: TvboxFetchOutcome | null = null;
  while (attempts < 2) {
    attempts += 1;
    const result = await fetchTvboxWithRedirects(
      target,
      {
        userAgent,
        deadlineAt,
        signal,
        state,
        pacing: options.pacing,
        isCancelled,
        isRunTimedOut,
        isTargetTimedOut,
      },
      deps,
    );
    result.attempts = attempts;
    last = result;
    if (!isRetryable(result)) break;
    if (attempts >= 2) break;
    if (isCancelled() || isRunTimedOut() || isTargetTimedOut()) break;
    const wait = Math.min(deps.getTiming().retryDelayMs, Math.max(0, deadlineAt - Date.now()));
    if (wait <= 0) break;
    try {
      await sleep(wait, signal);
    } catch {
      break;
    }
  }
  // 循环至少执行一次且赋值成功才会走到这里（fetch 抛错则整函数抛出），守卫不可达。
  if (!last) throw new TypeError('probe 结果缺失');
  return last;
}
