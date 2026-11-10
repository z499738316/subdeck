import fs from 'node:fs';
import { db } from '../db.js';
import { flushAccessLogs } from '../logs.js';
import { stopFamilyChecks } from '../family.js';
import { stopEmbeddedSubStore } from '../substore-embedded.js';

/*
 * 优雅退出：先停定时任务，再关闭监听与代理 socket，最后刷访问日志、关库。
 * 5 秒兜底定时器防止订阅引擎停止卡住；无论 stopEmbeddedSubStore 成败都 exit(0)。
 */
export function setupGracefulShutdown({ server, proxySocketServer, proxySocket }) {
  const shutdown = () => {
    console.log('\n[server] 正在关闭…');
    stopFamilyChecks();
    // 访问日志是异步批量落库的，关闭数据库前先把队列写掉。
    const closeDb = () => {
      try {
        flushAccessLogs();
      } catch (err) {
        console.error('[server] 关闭前写入访问日志失败:', err.message);
      }
      try {
        db.close();
      } catch {
        /* ignore */
      }
    };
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
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
