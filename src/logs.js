/**
 * 日志门面（S6-6b-1）：写入域/访问追踪/读接口归位 src/modules/logs/core/，查询私有目录
 * owner 改为 core/shared-deps.js。本文件只做 re-export；日志 module 名、队列/flush
 * 单例、保留策略与批事务语义保持 base 行为。
 */
export {
  ACCESS_KINDS,
  ACCESS_LOG_RANGES,
  ACCESS_RETENTION_DAYS,
  AUDIT_RANGES,
  AUDIT_RETENTION_DAYS,
  TRAFFIC_RANGES,
  buildBuckets,
  flushAccessLogs,
  getResourceAvailability,
  getTrafficStats,
  listAccessLogs,
  listAuditLogs,
  pruneLogs,
  recordAccessLog,
  recordAuditLog,
  setAccessContext,
  setAccessLifecycle,
  startLogRetention,
  trackAccess,
} from './modules/logs/core/index.js';
