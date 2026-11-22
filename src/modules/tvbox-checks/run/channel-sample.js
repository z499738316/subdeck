/* S4-22 C2：频道抽检（PC0 主干 + PC1 单跳请求 + 抽检编排，语义零改动）。 */
import { db } from '../../../db.js';
import { assertSafeUrl } from '../../../tvbox.js';

// PC1：单跳频道请求（range 头、收到响应即取消 body；timer=min(channelTimeout, deadline-now)）。
async function fetchChannelHop(current, deadlineAt, signal, deps) {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    Math.max(1, Math.min(deps.getTiming().channelTimeoutMs, deadlineAt - Date.now())),
  );
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const response = await fetch(current, {
      method: 'GET',
      redirect: 'manual',
      headers: { 'user-agent': deps.DEFAULT_TVBOX_UA, range: 'bytes=0-0' },
      signal: controller.signal,
    });
    // 只取响应头/首段，不下载完整视频。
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

export async function probeChannelWithDeps(deps, url, state, signal, deadlineAt) {
  let current = url;
  let redirects = 0;
  while (redirects <= deps.MAX_REDIRECTS) {
    if (signal?.aborted || Date.now() >= deadlineAt) return 'unknown';
    if (state.requestCount >= state.requestLimit) {
      state.capReached = true;
      return 'unknown';
    }
    let safe;
    try {
      safe = await assertSafeUrl(current, { allowPrivate: false });
    } catch {
      return 'unknown';
    }
    state.requestCount += 1;
    try {
      await deps.reserveHostSlot(safe.hostname, state, signal, deps.getTiming().hostIntervalMs);
    } catch {
      return 'unknown';
    }
    const hop = await fetchChannelHop(current, deadlineAt, signal, deps);
    if (hop && typeof hop === 'object' && hop.redirect) {
      current = hop.redirect;
      redirects += 1;
      continue;
    }
    return hop;
  }
  return 'unknown';
}

export async function runChannelSampling(state, deps) {
  const sampled = [];
  let total = 0;
  for (const list of state.liveResults) {
    if (state.cancelled || state.timedOut) break;
    let perList = 0;
    for (const channel of list.channels) {
      if (total >= deps.TVBOX_SAMPLE_MAX || perList >= deps.TVBOX_SAMPLE_PER_LIST) break;
      if (!channel.id || !/^https?:\/\//i.test(channel._url || '')) continue;
      sampled.push({ id: channel.id, url: channel._url, reachable: 'untested' });
      perList += 1;
      total += 1;
    }
  }
  if (!sampled.length) return;
  const deadlineAt = Date.parse(state.startedAt) + deps.getTiming().runBudgetMs;
  const queue = sampled.slice();
  const workers = Math.min(4, queue.length);
  const worker = async () => {
    while (queue.length) {
      if (state.cancelled || state.timedOut) return;
      const item = queue.shift();
      if (!item) return;
      item.reachable = await probeChannelWithDeps(
        deps,
        item.url,
        state,
        state.controller.signal,
        deadlineAt,
      );
      try {
        db.prepare('UPDATE tvbox_live_channels SET reachable = ? WHERE id = ?').run(
          item.reachable,
          item.id,
        );
      } catch {
        /* 结果仅作参考，写缓存失败不影响批次 */
      }
    }
  };
  await Promise.all(Array.from({ length: workers }, () => worker()));
}
