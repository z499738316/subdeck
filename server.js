import http from 'node:http';
import { createApp } from './src/app.js';
import { HOST, PORT, PROXY_SOCKET } from './src/infra/config.js';
import { startApplication } from './src/infra/lifecycle.js';
import { startMcpBackgroundRefresh } from './src/modules/mcp/patrol.js';
import { startResourceSync } from './src/resource-sync.js';
import { startVersionRetention } from './src/versions.js';
import { startAggregateVersionRetention } from './src/aggregate-versions.js';
import { startSubscriptionChecks } from './src/subscription-checks.js';
import { startBookSourceChecks } from './src/book-source-checks.js';
import { startTvboxChecks } from './src/tvbox-checks.js';
import { startFamilyChecks } from './src/family.js';
import { readHolidayRemoteConfig, startHolidayRefreshScheduler } from './src/holiday-fetch.js';
import { startLogRetention } from './src/logs.js';
import { setupGracefulShutdown } from './src/infra/shutdown.js';

/*
 * 进程入口：只负责创建 HTTP server、启动编排与优雅退出接线。
 * 路由表、handler 与基础设施分别由 src/app.js、src/http/routes/、src/infra/ 承担。
 * 后台任务函数在这里装配后经 startApplication 透传给 infra/background-tasks（infra 不反向依赖业务模块）。
 */
const app = createApp();
const server = http.createServer(app.handleRequest);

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
      startFamilyChecks,
      startMcpBackgroundRefresh,
      readHolidayRemoteConfig,
      startHolidayRefreshScheduler,
      startLogRetention,
    },
  });
  setupGracefulShutdown(state);
}

main();
