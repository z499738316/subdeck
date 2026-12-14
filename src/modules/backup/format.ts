/** 备份模块的时间格式化（服务器本地时区；通知/审计只写日期时间，不写路径）。 */
function pad(value: number): string {
  return String(value).padStart(2, '0');
}

export function formatLocalDateTime(ms: number): string {
  const date = new Date(Number(ms));
  if (!Number.isFinite(date.getTime())) return '';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
