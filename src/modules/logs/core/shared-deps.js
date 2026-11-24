/*
 * 日志查询私有目录桥（S6-6b-1）：只做 import/re-export，不含领域逻辑；
 * 同时是 src/modules/logs/queries/ 的唯一 owner（PRIVATE_DIRS）。
 */
export { ACCESS_KINDS, ACCESS_LOG_RANGES } from '../queries/filters.js';
export { queryAccessLogs } from '../queries/access.js';
export { queryResourceAvailability } from '../queries/availability.js';
export { AUDIT_RANGES, listAuditLogs } from '../queries/audit.js';
