/*
 * buildTvboxConfig 的单次调用状态（S4-7 从 src/tvbox.js 搬移）：原函数内的闭包变量
 * （warnings / sourceErrors / criticalErrors / configs / seenRemoteUrls / budget）
 * 改为每次调用新建的 ctx，在同一次调用的所有分支间共享；本目录没有模块级可变状态。
 */

export function sourceErrorMessage(err) {
  return err instanceof Error ? err.message : String(err);
}

/** deps 由 src/tvbox.js 以冻结对象注入；本目录不反向引用 tvbox.js。 */
export function createBuildContext(normalized, deps) {
  const value = normalized.value;
  const warnings = [...normalized.warnings];
  const sourceErrors = [];
  // 子源部分失败仍可发布最新结果；只有整个配置源没有任何可用线路时才计入关键错误，
  // 用于决定是否回退旧缓存，避免多仓中少量死链导致缓存永远无法刷新。
  const criticalErrors = [];
  const configs = [];
  const seenRemoteUrls = new Set();
  const budget = { remaining: deps.TVBOX_MAX_EXPANDED_SOURCES };
  return { value, warnings, sourceErrors, criticalErrors, configs, seenRemoteUrls, budget, deps };
}

export function pushCriticalError(ctx, error) {
  ctx.sourceErrors.push(error);
  ctx.criticalErrors.push(error);
}

export function addBranchResult(ctx, branch) {
  ctx.configs.push(...branch.configs);
  if (branch.configs.length) {
    ctx.sourceErrors.push(...branch.errors);
    return;
  }
  for (const error of branch.errors) pushCriticalError(ctx, error);
}

export function claimRemoteUrl(ctx, urlValue, label) {
  let key;
  try {
    const parsed = new URL(urlValue);
    parsed.hash = '';
    key = parsed.href;
  } catch {
    return true;
  }
  if (ctx.seenRemoteUrls.has(key)) {
    ctx.warnings.push(`${label}地址重复，已跳过`);
    return false;
  }
  ctx.seenRemoteUrls.add(key);
  return true;
}
