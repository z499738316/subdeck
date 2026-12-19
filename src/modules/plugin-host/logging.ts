/* L2 插件日志：stdout/stderr 与 log.write 捕获、脱敏、截断、速率/轮转与查询下载。 */
export {
  LOG_LEVELS,
  cleanLogText,
  redactSecrets,
  redactLogPatterns,
  sanitizeLogLine,
  parseLogLines,
} from './log-format.js';
export type { LogLevel, LogSource, LogEntryView, LogQuery, LogManager } from './log-format.js';
export {
  logFilePath,
  rotatedPath,
  safeLogBytes,
  cleanupOldLogs,
  LOG_PATH_HELPERS,
  listLogFiles,
  trimLogDirectory,
  rotateIfNeeded,
  queryLogs,
  readLogDownload,
} from './log-store.js';
export { createLogManager } from './log-manager.js';
