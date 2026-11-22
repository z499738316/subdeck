import { db } from '../../../db.js';
import { errText, moduleLogger } from '../../../infra/logger.js';
import {
  activeNames,
  getAutoInitialTimer,
  getAutoRunning,
  getAutoTimer,
  getLastAutoAttemptAt,
  setAutoInitialTimer,
  setAutoRunning,
  setAutoTimer,
  setLastAutoAttemptAt,
} from './state.js';

function autoDue(deps, settings, now) {
  if (!settings.autoEnabled) return false;
  const stored = String(deps.getSetting(deps.LAST_AUTO_KEY, '') || '');
  const row = db
    .prepare(
      `SELECT checked_at FROM subscription_checks
        WHERE trigger = 'auto' ORDER BY id DESC LIMIT 1`,
    )
    .get();
  const last = Math.max(Date.parse(stored) || 0, Date.parse(row?.checked_at || '') || 0);
  if (!last) return now - getLastAutoAttemptAt() >= deps.AUTO_INITIAL_DELAY_MS;
  return now - last >= settings.intervalHours * 3600_000;
}

function autoCandidates(deps, subscriptions) {
  const latestMap = new Map(deps.latestRowsByName().map((row) => [row.subscription_name, row]));
  return subscriptions
    .filter(
      (subscription) =>
        subscription.source === 'remote' &&
        subscription.enabled &&
        !activeNames.has(subscription.name),
    )
    .sort((a, b) => {
      const aAt = Date.parse(latestMap.get(a.name)?.checked_at || '') || 0;
      const bAt = Date.parse(latestMap.get(b.name)?.checked_at || '') || 0;
      return aAt - bAt;
    });
}

async function runAutoBatch(deps, runBatch, now) {
  if (getAutoRunning()) return;
  setAutoRunning(true);
  setLastAutoAttemptAt(now);
  try {
    const settings = deps.readCheckSettings();
    if (!settings.autoEnabled) return;
    let subscriptions;
    try {
      subscriptions = await deps.listSubscriptionDetails();
    } catch {
      return; // 引擎未就绪：跳过，下轮再试。
    }
    const candidates = autoCandidates(deps, subscriptions);
    if (!candidates.length) return;
    deps.setSetting(deps.LAST_AUTO_KEY, new Date(now).toISOString());
    await runBatch(
      candidates.map((item) => ({ name: item.name })),
      { trigger: 'auto', deadlineAt: Date.now() + deps.RUN_ALL_BUDGET_MS },
    );
  } finally {
    setAutoRunning(false);
  }
}

async function autoTick(deps, runBatch) {
  const now = Date.now();
  const settings = deps.readCheckSettings();
  if (!autoDue(deps, settings, now)) return;
  await runAutoBatch(deps, runBatch, now);
}

// 异常只记日志，不中断定时器
function safeAutoTick(deps, runBatch, logger) {
  return autoTick(deps, runBatch).catch((err) =>
    moduleLogger(deps.LOG_MODULE, logger).warn('自动体检失败', { error: errText(err) }),
  );
}

/** 启动自动体检调度：首轮至少延迟 60s，之后每分钟检查一次是否到期。 */
export function startSubscriptionChecksWithDeps(
  deps,
  runBatch,
  { logger = deps.notifyLogger } = {},
) {
  if (getAutoTimer()) return () => stopSubscriptionChecksWithDeps(deps);
  setLastAutoAttemptAt(0);
  setAutoInitialTimer(
    setTimeout(() => {
      setAutoInitialTimer(null);
      safeAutoTick(deps, runBatch, logger);
    }, deps.AUTO_INITIAL_DELAY_MS),
  );
  const initialTimer = getAutoInitialTimer();
  if (typeof initialTimer.unref === 'function') initialTimer.unref();
  setAutoTimer(setInterval(() => safeAutoTick(deps, runBatch, logger), deps.AUTO_TICK_MS));
  const timer = getAutoTimer();
  if (typeof timer.unref === 'function') timer.unref();
  return () => stopSubscriptionChecksWithDeps(deps);
}

export function stopSubscriptionChecksWithDeps() {
  const initialTimer = getAutoInitialTimer();
  if (initialTimer) {
    clearTimeout(initialTimer);
    setAutoInitialTimer(null);
  }
  const timer = getAutoTimer();
  if (timer) {
    clearInterval(timer);
    setAutoTimer(null);
  }
}

/** 测试辅助：按调度入口同样的方式执行一次自动体检判定（生产代码不调用）。 */
export async function runAutoTickForTestWithDeps(
  deps,
  runBatch,
  { logger = deps.notifyLogger } = {},
) {
  await safeAutoTick(deps, runBatch, logger);
}
