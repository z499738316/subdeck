// 日志域公共导出（S6-6b-1）：只做 re-export，由根门面 src/logs.js 转出。
export { ACCESS_KINDS, ACCESS_LOG_RANGES, AUDIT_RANGES, listAuditLogs } from './shared-deps.js';
export { TRAFFIC_RANGES, buildBuckets } from '../traffic-stats/window.js';
export {
  ACCESS_RETENTION_DAYS,
  AUDIT_RETENTION_DAYS,
  flushAccessLogs,
  recordAccessLog,
  recordAuditLog,
} from './writer.js';
export { setAccessContext, setAccessLifecycle, trackAccess } from './access-tracker.js';
export {
  getResourceAvailability,
  getTrafficStats,
  listAccessLogs,
  pruneLogs,
  startLogRetention,
} from './readers.js';
