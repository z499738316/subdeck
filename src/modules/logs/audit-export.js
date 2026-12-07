/* 操作日志 CSV 序列化：RFC 4180、UTF-8 BOM、公式注入防护；纯函数可单测。 */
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
const CELL_MAX = 8000;

function cell(value) {
  let text =
    value === null || value === undefined
      ? ''
      : typeof value === 'object'
        ? JSON.stringify(value)
        : String(value);
  text = text.replace(/\r?\n/g, ' ').slice(0, CELL_MAX);
  // 电子表格公式注入：以 = + - @ 或制表符/回车开头时前置单引号。
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function auditRowsToCsv(rows) {
  const lines = [HEADERS.map(cell).join(',')];
  for (const row of rows || []) {
    lines.push(
      [
        row.createdAt,
        row.action,
        row.targetType,
        row.targetId,
        row.targetName,
        row.username,
        row.ip,
        row.userAgent,
        row.detail,
      ]
        .map(cell)
        .join(','),
    );
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export function auditExportFilename(now = new Date()) {
  const stamp = now.toISOString().slice(0, 10).replaceAll('-', '');
  return `subdeck-audit-${stamp}.csv`;
}
