/* TVBox 频道抽检（复制旧实现，注入 fetchImpl/assertSafeUrl）。 */
import { MAX_REDIRECTS, reserveHostSlot } from './fetch.js';

async function fetchChannelHop(ctx, current, deadlineAt, signal) {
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

async function probeChannel(ctx, url, state, signal, deadlineAt) {
  let current = url;
  let redirects = 0;
  while (redirects <= MAX_REDIRECTS) {
    if (signal?.aborted || ctx.now() >= deadlineAt) return 'unknown';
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
    const hop = await fetchChannelHop(ctx, current, deadlineAt, signal);
    if (hop && typeof hop === 'object' && hop.redirect) {
      current = hop.redirect;
      redirects += 1;
      continue;
    }
    return hop;
  }
  return 'unknown';
}

export async function runChannelSampling(ctx, state) {
  const sampled = [];
  let total = 0;
  for (const list of state.liveResults) {
    if (state.cancelled || state.timedOut) break;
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
      if (state.cancelled || state.timedOut) return;
      const item = queue.shift();
      if (!item) return;
      item.reachable = await probeChannel(
        ctx,
        item.url,
        state,
        state.controller.signal,
        deadlineAt,
      );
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
