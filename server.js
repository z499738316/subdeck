import http from 'node:http';
import { createApp } from './src/app.js';
import { ensureAdminPassword } from './src/auth.js';
import { db } from './src/db.js';
import { flushAccessLogs, startLogRetention } from './src/logs.js';
import { startHostRetention } from './src/modules/monitor-hosts/retention.js';
import {
  startMonitorRetention,
  startMonitorScheduler,
  stopMonitorScheduler,
} from './src/modules/monitor-services/scheduler.js';
import { HOST, PORT, PROXY_SOCKET } from './src/infra/config.js';
import { startApplication } from './src/infra/lifecycle.js';
import { startMcpBackgroundRefresh } from './src/modules/mcp/patrol.js';
import {
  configureAggregateExpiryHooks,
  startAggregateExpirySweeper,
} from './src/modules/aggregates/expiry.js';
import { closeMcpStreamsForEndpoint } from './src/mcp-gateway.js';
import { ensureMcpProfiles } from './src/mcp-server.js';
import { startResourceSync } from './src/resource-sync.js';
import { readAiConfig } from './src/settings.js';
import { isSubStoreConfigured, setSubStoreApiUrl } from './src/substore.js';
import { startVersionRetention } from './src/versions.js';
import { startAggregateVersionRetention } from './src/aggregate-versions.js';
import { startSubscriptionChecks } from './src/subscription-checks.js';
import { startBookSourceChecks } from './src/book-source-checks.js';
import { startTvboxChecks } from './src/tvbox-checks.js';
import { readHolidayRemoteConfig, startHolidayRefreshScheduler } from './src/holiday-fetch.js';
import { setupGracefulShutdown } from './src/infra/shutdown.js';
import { flushVmMetricsOnShutdown } from './src/modules/vm-metrics/service.js';

/*
 * 进程入口：只负责创建 HTTP server、启动编排与优雅退出接线。
 * 路由表、handler 与基础设施分别由 src/app.js、src/http/routes/、src/infra/ 承担。
 * 后台任务与启动/关闭依赖在这里装配后经 startApplication / setupGracefulShutdown 注入
 * （infra 不反向依赖业务模块）。
 */
const app = createApp();
const server = http.createServer(app.handleRequest);

// MCP 聚合同手动停用：到期自动停用成功后关闭在途 SSE（06 裁决 1）。
configureAggregateExpiryHooks({
  onMcpAggregationExpired: (id) =>
    closeMcpStreamsForEndpoint('aggregation', id, 'endpoint_disabled'),
});

async function main() {
  const state = await startApplication({
    server,
    handleRequest: app.handleRequest,
    proxySocket: PROXY_SOCKET,
    port: PORT,
    host: HOST,
    backgroundTasks: {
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
    },
    startup: {
      ensureAdminPassword,
      ensureMcpProfiles,
      readAiConfig,
      isSubStoreConfigured,
      setSubStoreApiUrl,
    },
  });
  setupGracefulShutdown({
    server: state.server,
    proxySocketServer: state.proxySocketServer,
    proxySocket: state.proxySocket,
    shutdown: {
      db,
      flushAccessLogs,
      stopMonitorScheduler,
      flushVmMetrics: flushVmMetricsOnShutdown,
    },
  });
}

main();
