/*
 * family 探测域入口（S4-19，owner=src/family.js，prep §0.2）。
 *
 * probeFamilyUrl 主体在此，私有 classify/单跳 IO helper 来自同目录
 * classify.js 与 hops.js。deps 键：FAMILY_CHECK_TIMEOUT_MS、
 * FAMILY_CHECK_MAX_BYTES、FAMILY_CHECK_MAX_REDIRECTS、assertFamilyUrl——
 * 均为根单主共享项。本目录不反向 import src/family.js，不引用 normalize/
 * 或 render/。根门面以同名薄包装保持公共签名
 * (url, { allowPrivate = false } = {})。
 */
import { classifyFetchError, classifyStatusCode } from './classify.js';
import { fetchProbeHop, readCappedBody, resolveRedirect } from './hops.js';

/**
 * 只读探测单个 URL。返回 status / httpStatus / elapsedMs / errorCode，
 * 不保存任何响应体、地址或请求头。options 由根门面薄包装归一后传入。
 */
async function probeFamilyUrl(deps, url, { allowPrivate }) {
  const startedAt = Date.now();
  const deadline = startedAt + deps.FAMILY_CHECK_TIMEOUT_MS;
  let current = String(url);

  try {
    await deps.assertFamilyUrl(current, { allowPrivate });
  } catch {
    return {
      status: 'offline',
      httpStatus: 0,
      elapsedMs: 0,
      errorCode: 'target_blocked',
    };
  }

  for (let redirects = 0; ; redirects += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      return {
        status: 'offline',
        httpStatus: 0,
        elapsedMs: Date.now() - startedAt,
        errorCode: 'timeout',
      };
    }
    const hop = await fetchProbeHop(current, remaining);
    if (hop.error) {
      return {
        status: 'offline',
        httpStatus: 0,
        elapsedMs: Date.now() - startedAt,
        errorCode: classifyFetchError(hop.error, hop.aborted),
      };
    }
    const location = hop.response.headers.get('location');
    if (hop.response.status >= 300 && hop.response.status < 400 && location) {
      const redirect = await resolveRedirect(deps, {
        hop,
        location,
        current,
        redirects,
        startedAt,
        allowPrivate,
      });
      if (redirect.status) return redirect;
      current = redirect.next;
      continue;
    }

    return finalProbeResult(deps, hop, startedAt);
  }
}

/* 终段（原顺序）：读完截断响应体 → 清定时器 → 按状态分类返回。 */
async function finalProbeResult(deps, hop, startedAt) {
  await readCappedBody(deps, hop.response);
  clearTimeout(hop.timer);
  return {
    status: classifyStatusCode(hop.response.status),
    httpStatus: hop.response.status,
    elapsedMs: Date.now() - startedAt,
    errorCode: '',
  };
}

export function createFamilyProbe(deps) {
  return {
    probeFamilyUrl: (url, options) => probeFamilyUrl(deps, url, options),
  };
}
