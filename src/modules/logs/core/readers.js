// 日志读接口与保留策略（S6-6b-1 自 src/logs.js 搬入）。
// 查询实现在 modules/logs/queries/（经 core/shared-deps.js 桥接）；读前先 flush，
// 保持「查询前先落库、写入后立即可读」的既有行为。
import { db } from '../../../db.js';
import { readLogRetentionDays } from '../../../settings.js';
import { errText, moduleLogger } from '../../../infra/logger.js';
import { computeTrafficStats } from '../traffic-stats/index.js';
import { LOG_MODULE, logsLogger } from './logger.js';
import { queryAccessLogs, queryResourceAvailability } from './shared-deps.js';
import { AUDIT_RETENTION_DAYS, flushAccessLogs } from './writer.js';

/* 流量统计实现见 modules/logs/traffic-stats/；这里只负责先落库再计算，保持原导出签名。 */
export function getTrafficStats({ range: rawRange = '24h', now = Date.now(), tzMinutes = 0 } = {}) {
  // 查询前先落库，保证刚完成的请求在统计里立即可见。
  flushAccessLogs();
  return computeTrafficStats({ range: rawRange, now, tzMinutes });
}

export function getResourceAvailability(options = {}) {
  flushAccessLogs();
  return queryResourceAvailability(options);
}

export function listAccessLogs(options = {}) {
  // 分页查询前先落库：刚结束的请求要能出现在第一页。
  flushAccessLogs();
  return queryAccessLogs(options);
}

export function pruneLogs(now = Date.now()) {
  // 先写掉队列里的记录再按保留期清理，避免旧时间戳的记录在清理后才落库。
  flushAccessLogs();
  // 访问日志保留期可在设置页调整（7-365 天，默认 90）；操作日志固定 365 天。
  const accessDays = readLogRetentionDays();
  const accessCutoff = new Date(now - accessDays * 24 * 60 * 60 * 1000).toISOString();
  const auditCutoff = new Date(now - AUDIT_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const access = db
    .prepare('DELETE FROM access_logs WHERE created_at < ?')
    .run(accessCutoff).changes;
  const audit = db.prepare('DELETE FROM audit_logs WHERE created_at < ?').run(auditCutoff).changes;
  return { access: Number(access) || 0, audit: Number(audit) || 0 };
}

export function startLogRetention({ logger = logsLogger } = {}) {
  const removed = pruneLogs();
  if (removed.access || removed.audit) {
    moduleLogger(LOG_MODULE, logger).info('已清理过期日志', {
      access: removed.access,
      audit: removed.audit,
    });
  }
  const timer = setInterval(
    () => {
      try {
        pruneLogs();
      } catch (err) {
        moduleLogger(LOG_MODULE, logger).error('清理日志失败', { error: errText(err) });
      }
    },
    6 * 60 * 60 * 1000,
  );
  timer.unref?.();
  return timer;
}
