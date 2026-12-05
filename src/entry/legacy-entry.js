/*
 * B6a 旧 HTTP 入口（仅 SUB_DECK_LEGACY_HTTP === '1' 时由 server.js 动态加载）。
 * 内容与 2.x/3.0-B5b 的 server.js 旧编排一致；B7 删除。
 * 注意：旧入口只配套 2.10.2 数据/备份，不支持 3.0 库混跑（server.js 已 fail-fast）。
 */
import http from 'node:http';
import { createApp } from '../composition/app.js';
import { ensureAdminPassword } from '../auth.js';
import { db } from '../db.js';
import { flushAccessLogs, startLogRetention } from '../logs.js';
import { startHostRetention } from '../modules/monitor-hosts/retention.js';
import {
  startMonitorRetention,
  startMonitorScheduler,
  stopMonitorScheduler,
} from '../modules/monitor-services/scheduler.js';
import { HOST, PORT, PROXY_SOCKET } from '../infra/config.js';
import { startApplication } from '../infra/lifecycle.js';
import { startMcpBackgroundRefresh } from '../modules/mcp/patrol.js';
import {
  configureAggregateExpiryHooks,
  startAggregateExpirySweeper,
} from '../modules/aggregates/expiry.js';
import { closeMcpStreamsForEndpoint } from '../mcp-gateway.js';
import { ensureMcpProfiles } from '../mcp-server.js';
import { startResourceSync } from '../resource-sync.js';
import { readAiConfig } from '../settings.js';
import { isSubStoreConfigured, setSubStoreApiUrl } from '../substore.js';
import { startVersionRetention } from '../versions.js';
import { startAggregateVersionRetention } from '../aggregate-versions.js';
import { startSubscriptionChecks } from '../subscription-checks.js';
import { startBookSourceChecks } from '../book-source-checks.js';
import { startTvboxChecks } from '../tvbox-checks.js';
import { readHolidayRemoteConfig, startHolidayRefreshScheduler } from '../holiday-fetch.js';
import { setupGracefulShutdown } from '../infra/shutdown.js';
import { flushVmMetricsOnShutdown } from '../modules/vm-metrics/service.js';

const app = createApp();
const server = http.createServer(app.handleRequest);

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
