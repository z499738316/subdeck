/* 操作日志 CSV 序列化：RFC 4180、UTF-8 BOM、公式注入防护；纯函数可单测。 */
import { CSV_BOM, csvCell, csvLine } from '../../shared/csv.js';

const HEADERS = [
  '时间',
  '操作',
  '对象类型',
  '对象ID',
  '对象名称',
  '操作人',
  'IP',
  '浏览器',
  '详情',
];

export function auditRowsToCsv(rows) {
  const lines = [csvLine(HEADERS)];
  for (const row of rows || []) {
    lines.push(
      csvLine([
        row.createdAt,
        row.action,
        row.targetType,
        row.targetId,
        row.targetName,
        row.username,
        row.ip,
        row.userAgent,
        row.detail,
      ]),
    );
  }
  return `${CSV_BOM}${lines.join('\r\n')}\r\n`;
}

export { csvCell };

export function auditExportFilename(now = new Date()) {
  const stamp = now.toISOString().slice(0, 10).replaceAll('-', '');
  return `subdeck-audit-${stamp}.csv`;
}
