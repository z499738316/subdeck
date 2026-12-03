/**
 * 启动后的后台任务。infra 不反向依赖业务模块（coding-standards 2.2）：
 * 任务函数全部由组装根 server.js 经 startApplication 注入，这里只按基线顺序调用。
 * 假日刷新仍受远端配置开关控制，关闭时不注册定时器，避免无意义的外呼。
 */
export const BACKGROUND_TASK_NAMES = Object.freeze([
  'startResourceSync',
  'startVersionRetention',
  'startAggregateVersionRetention',
  'startSubscriptionChecks',
  'startBookSourceChecks',
  'startTvboxChecks',
  'startHostRetention',
  'startMonitorScheduler',
  'startMonitorRetention',
  'startMcpBackgroundRefresh',
  'startAggregateExpirySweeper',
  'readHolidayRemoteConfig',
  'startHolidayRefreshScheduler',
  'startLogRetention',
]);

// 漏注入任一任务函数即抛错，不静默跳过；startApplication 在启动编排前先校验。
export function assertBackgroundTasks(tasks) {
  const missing = BACKGROUND_TASK_NAMES.filter((name) => typeof tasks?.[name] !== 'function');
  if (missing.length) throw new Error(`后台任务未注入：${missing.join(', ')}`);
  return tasks;
}

export function startBackgroundTasks(tasks) {
  const {
    startResourceSync,
    startVersionRetention,
    startAggregateVersionRetention,
    startSubscriptionChecks,
    startBookSourceChecks,
    startTvboxChecks,
    startHostRetention,
    startMonitorScheduler,
    startMonitorRetention,
    startMcpBackgroundRefresh,
    startAggregateExpirySweeper,
    readHolidayRemoteConfig,
    startHolidayRefreshScheduler,
    startLogRetention,
  } = assertBackgroundTasks(tasks);
  startResourceSync();
  startVersionRetention();
  startAggregateVersionRetention();
  startSubscriptionChecks();
  startBookSourceChecks();
  startTvboxChecks();
  startHostRetention();
  startMonitorScheduler();
  startMonitorRetention();
  startMcpBackgroundRefresh();
  startAggregateExpirySweeper();
  if (readHolidayRemoteConfig().enabled) startHolidayRefreshScheduler();
  startLogRetention();
}
