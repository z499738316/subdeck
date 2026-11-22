/* S4-22 C2：单目标探测重试组合（自 src/tvbox-checks.js 随迁，语义零改动）。 */
import { isRetryable } from './outcome.js';
import { fetchTvboxWithRedirects, sleep } from './redirects.js';

/**
 * 探测一个 TVBox 目标；网络/5xx 最多重试一次（间隔 2s）。
 * 返回结果不含完整 URL。
 */
export async function probeTvboxTargetWithDeps(deps, target, options = {}) {
  const userAgent = options.userAgent || deps.DEFAULT_TVBOX_UA;
  const started = Date.now();
  const deadlineAt = options.deadlineAt || started + deps.getTiming().targetBudgetMs;
  const signal = options.signal || null;
  const state = options.state || null;
  const isCancelled = () => Boolean(options.isCancelled?.());
  const isRunTimedOut = () => Boolean(options.isRunTimedOut?.());
  const isTargetTimedOut = () => Boolean(options.isTargetTimedOut?.());

  let attempts = 0;
  let last = null;
  while (attempts < 2) {
    attempts += 1;
    last = await fetchTvboxWithRedirects(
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
    last.attempts = attempts;
    if (!isRetryable(last)) break;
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
  return last;
}
