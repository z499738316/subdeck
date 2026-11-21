/*
 * family 探测单跳 IO（S4-19 自 src/family.js 的 probeFamilyUrl 循环体按原
 * 顺序分段移出，控制流/异常分支/清理顺序未重排）。
 *
 * 安全语义零改动（R6）：redirect manual、请求头仅 UA、每跳 assertFamilyUrl
 * 重验、跳数/字节上限常量经冻结 deps 注入（根单主，本目录不复制常量、
 * 不反向 import src/family.js）。
 */

/* 单跳请求：成功返回 { response, timer }；失败先清定时器再返回 { error, aborted }。 */
async function fetchProbeHop(current, remaining) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), remaining);
  try {
    const response = await fetch(current, {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
      headers: { 'user-agent': 'Sub-Deck-StatusProbe/1.0' },
    });
    return { response, timer };
  } catch (error) {
    clearTimeout(timer);
    return { error, aborted: controller.signal.aborted };
  }
}

/*
 * 重定向分支（原顺序）：清定时器 → 取消未消费响应体 → 跳数上限 → 解析
 * location → 每跳重验。返回下一跳 { next } 或最终离线结果（带 status 字段）。
 */
async function resolveRedirect(
  deps,
  { hop, location, current, redirects, startedAt, allowPrivate },
) {
  clearTimeout(hop.timer);
  // 未消费的响应体需要主动取消，避免连接挂起。
  try {
    await hop.response.body?.cancel();
  } catch {
    /* 忽略取消失败 */
  }
  if (redirects >= deps.FAMILY_CHECK_MAX_REDIRECTS) {
    return {
      status: 'offline',
      httpStatus: 0,
      elapsedMs: Date.now() - startedAt,
      errorCode: 'redirect_limit',
    };
  }
  let next;
  try {
    next = new URL(location, current).toString();
  } catch {
    return {
      status: 'offline',
      httpStatus: 0,
      elapsedMs: Date.now() - startedAt,
      errorCode: 'redirect_blocked',
    };
  }
  try {
    await deps.assertFamilyUrl(next, { allowPrivate });
  } catch {
    return {
      status: 'offline',
      httpStatus: 0,
      elapsedMs: Date.now() - startedAt,
      errorCode: 'redirect_blocked',
    };
  }
  return { next };
}

async function readCappedBody(deps, response) {
  let bytes = 0;
  try {
    if (!response.body) return 0;
    const reader = response.body.getReader();
    while (bytes < deps.FAMILY_CHECK_MAX_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes = Math.min(bytes + (value?.byteLength || 0), deps.FAMILY_CHECK_MAX_BYTES);
    }
    if (bytes >= deps.FAMILY_CHECK_MAX_BYTES) {
      try {
        await reader.cancel();
      } catch {
        /* 忽略取消失败 */
      }
    }
  } catch {
    /* 响应体读取失败不影响状态判断 */
  }
  return bytes;
}

export { fetchProbeHop, readCappedBody, resolveRedirect };
