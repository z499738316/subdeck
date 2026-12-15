/* TVBox 频道抽检（复制旧实现，注入 fetchImpl/assertSafeUrl）。 */
import { MAX_REDIRECTS, reserveHostSlot } from './fetch.js';
import type { FetchResponseLike } from '../book-source/outcome.js';
import type { TvboxLiveChannel } from './live-parse.js';
import type { SafeUrlTarget } from './fetch.js';
import type { TvboxTiming } from './constants.js';
import type { PlatformDatabase } from '../../../types/db.js';

/** 频道抽检注入上下文（组合根/作业 ctx 提供，逐跳安全校验与计数冻结）。 */
export interface TvboxChannelSampleContext {
  db: PlatformDatabase;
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
  DEFAULT_TVBOX_UA: string;
  timing: TvboxTiming;
  now(): number;
  sampleMax: number;
  samplePerList: number;
}

export interface TvboxChannelSampleState {
  liveResults: Array<{ channels: Array<TvboxLiveChannel & { id?: number }> }>;
  finished?: boolean;
  cancelled: boolean;
  timedOut: boolean;
  hostNext?: Map<string, number>;
  requestCount: number;
  requestLimit: number;
  capReached: boolean;
  startedAt: string;
  controller: AbortController;
}

async function fetchChannelHop(
  ctx: TvboxChannelSampleContext,
  current: SafeUrlTarget,
  deadlineAt: number,
  signal: AbortSignal | null | undefined,
): Promise<string | { redirect: string }> {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    Math.max(1, Math.min(ctx.timing.channelTimeoutMs, deadlineAt - ctx.now())),
  );
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const response = await ctx.fetchImpl(current, {
      method: 'GET',
      redirect: 'manual',
      headers: { 'user-agent': ctx.DEFAULT_TVBOX_UA, range: 'bytes=0-0' },
      signal: controller.signal,
    });
    if (response.body) await response.body.cancel().catch(() => {});
    const status = Number(response.status) || 0;
    if ([301, 302, 303, 307, 308].includes(status)) {
      const location = response.headers.get('location');
      if (!location) return 'unknown';
      try {
        return { redirect: new URL(location, current).href };
      } catch {
        return 'unknown';
      }
    }
    if (status >= 200 && status < 300) return 'pass';
    if (status === 401 || status === 403 || status === 429) return 'unknown';
    if (status === 404 || status === 410 || (status >= 500 && status <= 599)) return 'suspect';
    return 'unknown';
  } catch {
    return 'unknown';
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

async function probeChannel(
  ctx: TvboxChannelSampleContext,
  url: string,
  state: TvboxChannelSampleState,
  signal: AbortSignal | null | undefined,
  deadlineAt: number,
): Promise<string> {
  let current = url;
  let redirects = 0;
  while (redirects <= MAX_REDIRECTS) {
    if (state.finished || signal?.aborted || ctx.now() >= deadlineAt) return 'unknown';
    if (state.requestCount >= state.requestLimit) {
      state.capReached = true;
      return 'unknown';
    }
    let safe;
    try {
      safe = await ctx.assertSafeUrl(current, { allowPrivate: false });
    } catch {
      return 'unknown';
    }
    state.requestCount += 1;
    try {
      await reserveHostSlot(safe.hostname, state, signal, ctx.timing.hostIntervalMs);
    } catch {
      return 'unknown';
    }
    const hop = await fetchChannelHop(ctx, safe, deadlineAt, signal);
    if (hop && typeof hop === 'object' && hop.redirect) {
      current = hop.redirect;
      redirects += 1;
      continue;
    }
    return hop as string;
  }
  return 'unknown';
}

export async function runChannelSampling(
  ctx: TvboxChannelSampleContext,
  state: TvboxChannelSampleState,
): Promise<void> {
  const sampled: Array<{ id: number; url: string; reachable: string }> = [];
  let total = 0;
  for (const list of state.liveResults) {
    if (state.finished || state.cancelled || state.timedOut) break;
    let perList = 0;
    for (const channel of list.channels) {
      if (total >= ctx.sampleMax || perList >= ctx.samplePerList) break;
      if (!channel.id || !/^https?:\/\//i.test(channel._url || '')) continue;
      sampled.push({ id: channel.id, url: channel._url, reachable: 'untested' });
      perList += 1;
      total += 1;
    }
  }
  if (!sampled.length) return;
  const deadlineAt = Date.parse(state.startedAt) + ctx.timing.runBudgetMs;
  const queue = sampled.slice();
  const workers = Math.min(4, queue.length);
  const worker = async () => {
    while (queue.length) {
      if (state.finished || state.cancelled || state.timedOut) return;
      const item = queue.shift();
      if (!item) return;
      item.reachable = await probeChannel(
        ctx,
        item.url,
        state,
        state.controller.signal,
        deadlineAt,
      );
      if (state.finished || state.cancelled || state.timedOut) return;
      try {
        ctx.db
          .prepare('UPDATE tvbox_live_channels SET reachable = ? WHERE id = ?')
          .run(item.reachable, item.id);
      } catch {
        /* 抽检结果仅作参考 */
      }
    }
  };
  await Promise.all(Array.from({ length: workers }, () => worker()));
}
