/** 预算预测展示格式化（纯函数，便于单测）。 */
function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** 达限额时间 `MM/DD HH:mm`（本地时间）；空值返回空串。 */
export function formatLimitAt(value: string): string {
  if (!value) return '';
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return '';
  const date = new Date(time);
  return `${pad2(date.getMonth() + 1)}/${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}
