/*
 * 书源体检自动调度域（S6-1 自 src/book-source-checks.js 原样移出）。
 *
 * autoTimer/autoInitialTimer/autoTickRunning 全模块唯一一份（只在本目录持有）；
 * activeRuns 由根门面注入 run 域的同一 Map 活引用，stop 时必须遍历它置 cancelled
 * 并 abort。timing 经 getTiming() 在使用点读取（start 调用时的 initial delay、
 * 定时回调触发时的 interval），禁止 import 期快照。工厂构造不注册定时器、不访问 DB。
 */
import { db } from '../../../db.js';
import { HttpError } from '../../../errors.js';
import { errText, moduleLogger } from '../../../infra/logger.js';
import { readBookSourceCheckSettings } from '../../../settings.js';

let autoTimer = null;
let autoInitialTimer = null;
let autoTickRunning = false;

function latestAutoRun() {
  return db
    .prepare(
      "SELECT * FROM book_source_check_runs WHERE trigger = 'auto' ORDER BY started_at DESC LIMIT 1",
    )
    .get();
}

async function runAutoTickWithDeps(deps, now = Date.now(), logger = deps.checkLogger) {
  if (autoTickRunning) return { skipped: 'busy' };
  autoTickRunning = true;
  try {
    const settings = readBookSourceCheckSettings();
    if (!settings.bookSourceCheckAutoEnabled) return { skipped: 'disabled' };
    const active = deps.getActiveRunState();
    if (active && !active.finished) return { skipped: 'active' };
    const last = latestAutoRun();
    if (last) {
      const started = Date.parse(last.started_at) || 0;
      if (now - started < settings.bookSourceCheckIntervalHours * 3600 * 1000) {
        return { skipped: 'interval' };
      }
    }
    const run = await deps.startBookSourceCheckRun({
      scope: { mode: 'all' },
      trigger: 'auto',
      now,
      logger,
    });
    return { started: true, run };
  } catch (err) {
    if (err instanceof HttpError && err.status === 400) return { skipped: 'empty' };
    moduleLogger(deps.LOG_MODULE, logger).warn('书源自动体检跳过', {
      error: errText(err, { stripControl: true }),
    });
    return { skipped: 'error' };
  } finally {
    autoTickRunning = false;
  }
}

function runBookSourceAutoTickForTestWithDeps(deps, options) {
  const { now = Date.now(), logger } = options;
  return runAutoTickWithDeps(deps, now, logger);
}

function startBookSourceChecksWithDeps(deps) {
  deps.markInterruptedBookSourceRuns();
  deps.purgeBookSourceCheckData();
  if (autoInitialTimer || autoTimer) return;
  autoInitialTimer = setTimeout(() => {
    autoInitialTimer = null;
    runAutoTickWithDeps(deps).catch(() => {});
    autoTimer = setInterval(() => {
      runAutoTickWithDeps(deps).catch(() => {});
    }, deps.getTiming().autoTickMs);
    autoTimer.unref?.();
  }, deps.getTiming().autoInitialDelayMs);
  autoInitialTimer.unref?.();
}

function stopBookSourceChecksWithDeps(deps) {
  if (autoInitialTimer) clearTimeout(autoInitialTimer);
  if (autoTimer) clearInterval(autoTimer);
  autoInitialTimer = null;
  autoTimer = null;
  for (const state of deps.activeRuns.values()) {
    state.cancelled = true;
    state.controller.abort();
  }
}

export function createBookSourceAutoDomain(deps) {
  const runBookSourceAutoTickForTest = (options = {}) =>
    runBookSourceAutoTickForTestWithDeps(deps, options);
  const startBookSourceChecks = () => startBookSourceChecksWithDeps(deps);
  const stopBookSourceChecks = () => stopBookSourceChecksWithDeps(deps);
  return { runBookSourceAutoTickForTest, startBookSourceChecks, stopBookSourceChecks };
}
