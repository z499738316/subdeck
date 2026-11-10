/** 公开/MCP 查询参数布尔值：仅 1 / true / yes（不区分大小写）视为真。 */
export function queryFlag(query, name) {
  const value = String(query.get(name) || '').toLowerCase();
  return value === '1' || value === 'true' || value === 'yes';
}
