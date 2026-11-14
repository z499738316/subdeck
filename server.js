import http from 'node:http';
import { createApp } from './src/app.js';
import { HOST, PORT, PROXY_SOCKET } from './src/infra/config.js';
import { startApplication } from './src/infra/lifecycle.js';
import { startMcpBackgroundRefresh } from './src/modules/mcp/patrol.js';
import { setupGracefulShutdown } from './src/infra/shutdown.js';

/*
 * 进程入口：只负责创建 HTTP server、启动编排与优雅退出接线。
 * 路由表、handler 与基础设施分别由 src/app.js、src/http/routes/、src/infra/ 承担。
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
    startMcpBackgroundRefresh,
  });
  setupGracefulShutdown(state);
}

main();
