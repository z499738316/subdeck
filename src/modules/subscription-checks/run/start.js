import { HttpError } from '../../../errors.js';
import { errText, moduleLogger } from '../../../infra/logger.js';
import { createRunState, pruneRuns, publicRunState, runs } from './state.js';

function selectRunAllCandidates(subscriptions) {
  const items = [];
  for (const subscription of subscriptions) {
    if (subscription.source === 'local' || !subscription.enabled) continue;
    items.push({
      name: subscription.name,
      displayName: subscription.displayName || subscription.name,
      status: 'pending',
      errorKind: '',
      errorCode: '',
      reason: '',
    });
  }
  return { items, skippedRecent: 0 };
}

/**
 * 手动“全部体检”：立即返回 runId，后台并发 3、总预算 90s。
 * 手动不限频（2026-11-28 用户反馈）：连续发起都接受；同一订阅正在体检时由单条
 * activeNames 409 保护，本批次会把该项记为 skipped。
 */
export async function startRunAllWithDeps(
  deps,
  runBatch,
  { now = Date.now(), logger = deps.notifyLogger } = {},
) {
  let subscriptions;
  try {
    subscriptions = await deps.listSubscriptionDetails();
  } catch {
    throw new HttpError(503, '订阅引擎未就绪，无法发起体检');
  }

  const { items, skippedRecent } = selectRunAllCandidates(subscriptions);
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
