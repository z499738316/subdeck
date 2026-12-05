/*
 * B6a Fastify 默认入口生命周期：
 * 启动顺序 initDb → buildApp → startup 依赖 → 内嵌 Sub-Store → PROXY_SOCKET → listen → 后台任务；
 * 关闭顺序 停任务 → 关 SSE（app.close）→ 关代理 socket → 停内嵌引擎 → flush 日志 → 关库 → exit(0)。
 * 任一步失败不得留下半启动进程；5 秒兜底。
 */
import fs from 'node:fs';
import { startProxySocket } from '../../infra/proxy-socket.js';
import { stopEmbeddedSubStore } from '../../infra/substore-embedded.js';
import { logBanner, logShutdownBanner, writeStartupLine } from '../../infra/banners.js';
import { flushVmMetricsOnShutdown } from '../vm-metrics/service.js';

export async function startFastifyServer({
  app,
  port,
  host,
  proxySocket = '',
  tasks,
  embeddedUrl = '',
  logger,
}) {
  const services = app.services;
  if (!services?.authService) throw new Error('3.0 服务未装配：authService 缺失');
  await services.authService.ensureAdminPassword(writeStartupLine);
  let proxySocketServer = null;
  if (proxySocket) {
    proxySocketServer = startProxySocket(
      proxySocket,
      (request, response) => app.server.emit('request', request, response),
      logger,
    );
  }
  await app.listen({ port, host });
  tasks.startResourceSync();
  tasks.startVersionRetention();
  tasks.startAggregateVersionRetention();
  tasks.startSubscriptionChecks();
  tasks.startBookSourceChecks();
  tasks.startTvboxChecks();
  tasks.startHostRetention();
  tasks.startMonitorScheduler();
  tasks.startMonitorRetention();
  tasks.startMcpBackgroundRefresh();
  tasks.startAggregateExpirySweeper();
  if (tasks.readHolidayRemoteConfig().enabled) tasks.startHolidayRefreshScheduler();
  tasks.startLogRetention();
  const ai = services.settingsService?.readAiConfig?.() || { apiKey: '', model: '' };
  logBanner(port, ai, () => Boolean(embeddedUrl || process.env.SUBSTORE_API_URL));
  return { proxySocketServer, embeddedUrl };
}

function finishShutdown(ctx) {
  const { proxySocketServer, proxySocket, db, notifier, force } = ctx;
  try {
    notifier?.flush?.(500);
  } catch {
    /* 通知收尾失败不改变退出语义 */
  }
  try {
    flushVmMetricsOnShutdown();
  } catch {
    /* VM 收尾失败不改变退出语义 */
  }
  try {
    proxySocketServer?.close();
  } catch {
    /* ignore */
  }
  if (proxySocket && process.platform !== 'win32') {
    try {
      fs.unlinkSync(proxySocket);
    } catch {
      /* ignore */
    }
  }
  try {
    db.close();
  } catch {
    /* ignore */
  }
  clearTimeout(force);
  process.exit(0);
}

function beginShutdown(ctx) {
  logShutdownBanner();
  try {
    ctx.tasks.stopAll();
  } catch {
    /* 停止任务失败不阻塞关闭 */
  }
  const force = setTimeout(() => {
    try {
      ctx.db.close();
    } catch {
      /* ignore */
    }
    process.exit(0);
  }, 5000);
  force.unref();
  const finish = () => finishShutdown({ ...ctx, force });
  ctx.app
    .close()
    .catch(() => {})
    .then(() => stopEmbeddedSubStore().catch(() => {}))
    .finally(finish);
}

export function setupFastifyShutdown({
  app,
  proxySocketServer,
  proxySocket,
  db,
  tasks,
  notifier = null,
  logger,
}) {
  const ctx = { app, proxySocketServer, proxySocket, db, tasks, notifier, logger };
  let shuttingDown = false;
  const handleShutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    beginShutdown(ctx);
  };
  process.on('SIGINT', handleShutdown);
  process.on('SIGTERM', handleShutdown);
  return handleShutdown;
}
