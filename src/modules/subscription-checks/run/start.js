import { HttpError } from '../../../errors.js';
import { errText, moduleLogger } from '../../../infra/logger.js';
import { createRunState, pruneRuns, publicRunState, runs } from './state.js';

function selectRunAllCandidates(deps, subscriptions, now) {
  const items = [];
  let skippedRecent = 0;
  for (const subscription of subscriptions) {
    if (subscription.source === 'local' || !subscription.enabled) continue;
    const manualAt = deps.latestUserManualCheckAt(subscription.name);
    if (manualAt && now - Date.parse(manualAt) < deps.MANUAL_COOLDOWN_MS) {
      skippedRecent += 1;
      continue;
    }
    items.push({
      name: subscription.name,
      displayName: subscription.displayName || subscription.name,
      status: 'pending',
      errorKind: '',
      errorCode: '',
      reason: '',
    });
  }
  return { items, skippedRecent };
}

/** 手动“全部体检”：立即返回 runId，后台并发 3、总预算 90s。 */
export async function startRunAllWithDeps(
  deps,
  runBatch,
  { now = Date.now(), logger = deps.notifyLogger } = {},
) {
  const limit = deps.runAllLimitState(now);
  if (limit.limited) {
    throw new HttpError(429, '全部体检 5 分钟内只能发起一次', {
      retryAfterSeconds: limit.retryAfterSeconds,
      nextAllowedAt: limit.nextAllowedAt,
    });
  }
  // 先写入 5 分钟限频键再 await，避免并发请求同时通过检查。
  deps.setSetting(deps.LAST_RUN_ALL_KEY, new Date(now).toISOString());
  let subscriptions;
  try {
    subscriptions = await deps.listSubscriptionDetails();
  } catch {
    // 引擎不可用不算一次成功发起，恢复原值允许用户重试。
    deps.setSetting(deps.LAST_RUN_ALL_KEY, limit.lastRunAt || '');
    throw new HttpError(503, '订阅引擎未就绪，无法发起体检');
  }

  const { items, skippedRecent } = selectRunAllCandidates(deps, subscriptions, now);
  pruneRuns(deps, now);
  const state = createRunState(deps, 'all', items.length, { skippedRecent, items });
  runs.set(state.runId, state);
  const deadlineAt = now + deps.RUN_ALL_BUDGET_MS;
  runBatch(
    items.map((item) => ({ name: item.name })),
    { trigger: 'all', deadlineAt, state },
  ).catch((err) => {
    state.finished = true;
    state.finishedAt = deps.nowIso();
    moduleLogger(deps.LOG_MODULE, logger).warn('全部体检失败', {
      runId: state.runId,
      done: state.done,
      total: state.total,
      error: errText(err),
    });
  });
  return publicRunState(state);
}

export function getRunWithDeps(deps, runId) {
  pruneRuns(deps);
  const state = runs.get(String(runId));
  if (!state) throw new HttpError(404, '体检任务不存在或已过期');
  return publicRunState(state);
}
