import fs from 'node:fs';
import { stopEmbeddedSubStore } from './substore-embedded.js';
import { moduleLogger, errText } from './logger.js';
import { logShutdownBanner } from './banners.js';

const LOG_MODULE = 'shutdown';
const SHUTDOWN_DEPENDENCY_NAMES = Object.freeze([
  'db',
  'flushAccessLogs',
  'stopMonitorScheduler',
  'flushVmMetrics',
]);

// 关闭依赖由组装根 server.js 注入；缺失或类型不符时在注册信号前 fail-fast。
function assertShutdownDeps(shutdown) {
  const missing = SHUTDOWN_DEPENDENCY_NAMES.filter((name) => {
    if (name === 'db') return typeof shutdown?.db?.close !== 'function';
    return typeof shutdown?.[name] !== 'function';
  });
  if (missing.length) throw new Error(`关闭依赖未注入：${missing.join(', ')}`);
  return shutdown;
}

// 访问日志是异步批量落库的，关闭数据库前先把队列写掉。
function closeDatabase({ db, flushAccessLogs, log }) {
  try {
    flushAccessLogs();
  } catch (err) {
    log.error('关闭前写入访问日志失败', { error: errText(err) });
  }
  try {
    db.close();
  } catch {
    /* ignore */
  }
}

// VM 指标最多尝试一次收尾 flush；不 await、不延长现有 5 秒关闭预算。
function attemptVmFlush(flushVmMetrics) {
  try {
    void flushVmMetrics();
  } catch {
    /* 收尾失败不改变退出语义 */
  }
}

/*
 * 优雅退出：先停定时任务，再关闭监听与代理 socket，最后刷访问日志、关库。
 * 5 秒兜底定时器防止订阅引擎停止卡住；无论 stopEmbeddedSubStore 成败都 exit(0)。
 * 关闭依赖由组装根 server.js 注入，漏注入注册信号前即报错；返回内部关闭处理函数供测试驱动。
 */
export function setupGracefulShutdown({
  server,
  proxySocketServer,
  proxySocket,
  shutdown,
  logger,
}) {
  const { db, flushAccessLogs, stopMonitorScheduler, flushVmMetrics } =
    assertShutdownDeps(shutdown);
  const log = moduleLogger(LOG_MODULE, logger);
  const handleShutdown = () => {
    logShutdownBanner();
    stopMonitorScheduler();
    attemptVmFlush(flushVmMetrics);
    const closeDb = () => closeDatabase({ db, flushAccessLogs, log });
    const force = setTimeout(() => {
      closeDb();
      process.exit(0);
    }, 5000);
    force.unref();
    try {
      server.close();
    } catch {
      /* ignore */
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
    stopEmbeddedSubStore()
      .catch(() => {})
      .finally(() => {
        clearTimeout(force);
        closeDb();
        process.exit(0);
      });
  };
  process.on('SIGINT', handleShutdown);
  process.on('SIGTERM', handleShutdown);
  return handleShutdown;
}
