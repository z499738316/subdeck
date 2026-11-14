import { startResourceSync } from '../resource-sync.js';
import { startVersionRetention } from '../versions.js';
import { startAggregateVersionRetention } from '../aggregate-versions.js';
import { startSubscriptionChecks } from '../subscription-checks.js';
import { startBookSourceChecks } from '../book-source-checks.js';
import { startTvboxChecks } from '../tvbox-checks.js';
import { startFamilyChecks } from '../family.js';
import { readHolidayRemoteConfig, startHolidayRefreshScheduler } from '../holiday-fetch.js';
import { startLogRetention } from '../logs.js';

/**
 * 启动后的 10 个后台任务。顺序与基线一致；假日刷新仍受远端配置开关控制，
 * 关闭时不注册定时器，避免无意义的外呼。
 *
 * MCP 巡检已迁到 `src/modules/mcp/patrol.js`；按 P5 结构契约（infra 不得反向
 * 依赖 modules），由入口 server.js 注入 `startMcpBackgroundRefresh`。
 */
export function startBackgroundTasks({ startMcpBackgroundRefresh } = {}) {
  startResourceSync();
  startVersionRetention();
  startAggregateVersionRetention();
  startSubscriptionChecks();
  startBookSourceChecks();
  startTvboxChecks();
  startFamilyChecks();
  if (typeof startMcpBackgroundRefresh === 'function') startMcpBackgroundRefresh();
  if (readHolidayRemoteConfig().enabled) startHolidayRefreshScheduler();
  startLogRetention();
}
