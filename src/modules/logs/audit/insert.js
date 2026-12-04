/*
 * 操作日志写入叶子实现（3.0-B3a）：审计行的归一化、截断与失败吞掉规则唯一。
 * 旧写入路径不写 request_id（2.10.2 表无该列）；3.0 路径显式写 request_id。
 * 本文件不 import 旧 db，由调用方注入连接。
 */
import { errText, moduleLogger } from '../../../infra/logger.js';
import { safeDetail, truncate } from '../../../infra/access-log-detail.js';

const LOG_MODULE = 'logs';
const logsLogger = moduleLogger(LOG_MODULE);

function targetId(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export function insertAuditLog(
  db,
  {
    createdAt = new Date().toISOString(),
    action,
    targetType = '',
    targetId: id,
    targetName = '',
    detail = {},
    username = '',
    ip = '',
    userAgent = '',
  } = {},
  { requestId = null, logger = logsLogger } = {},
) {
  if (!action) return;
  const values = [
    createdAt,
    truncate(action, 60),
    truncate(targetType, 24),
    targetId(id),
    truncate(targetName, 200),
    safeDetail(detail),
    truncate(username, 64),
    truncate(ip, 80),
    truncate(userAgent, 300),
  ];
  if (requestId !== null && requestId !== undefined) values.push(truncate(requestId, 128));
  try {
    db.prepare(
      requestId === null || requestId === undefined
        ? `INSERT INTO audit_logs
            (created_at, action, target_type, target_id, target_name, detail,
             username, ip, user_agent)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        : `INSERT INTO audit_logs
            (created_at, action, target_type, target_id, target_name, detail,
             username, ip, user_agent, request_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(...values);
  } catch (err) {
    moduleLogger(LOG_MODULE, logger).error('写入操作日志失败', {
      action: truncate(action, 60),
      error: errText(err),
    });
  }
}
