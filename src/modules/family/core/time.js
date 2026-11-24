/* family 时间工具（S6-6b-3 自 src/family.js 移出）：ISO 时间与历史窗口起点。 */

export function nowIso() {
  return new Date().toISOString();
}

export function startOfDaysAgo(days) {
  return new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();
}
