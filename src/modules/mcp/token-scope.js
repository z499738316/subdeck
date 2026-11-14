import { db } from '../../db.js';
import { HttpError } from '../../errors.js';
import { getToolCache, listAggregationServerRows } from '../../mcp.js';

/*
 * 创建 Token 时校验工具范围（外部资源 / 聚合）。
 *
 * - 空数组表示“全部已启用工具”，不校验；
 * - 内置 id=0 保持原行为（toolScope 只由调用侧过滤，不做存在性校验）；
 * - 非空范围必须逐个匹配已发现且已启用的工具，未知/未启用返回 400，
 *   字段固定为 toolScope，便于前端映射到表单。
 */

function unknownTool(name) {
  return new HttpError(400, `未知工具：${name}`, {
    code: 'unknown_tool',
    field: 'toolScope',
    tool: name,
  });
}

function disabledTool(name) {
  return new HttpError(400, `工具未启用：${name}`, {
    code: 'tool_disabled',
    field: 'toolScope',
    tool: name,
  });
}

function validateResourceScope(names, numericId) {
  const cache = getToolCache('resource', numericId);
  const known = new Set((cache?.tools || []).map((tool) => tool.name));
  const prefs = new Map(
    db
      .prepare('SELECT tool_name, enabled FROM mcp_tool_prefs WHERE server_id = ?')
      .all(numericId)
      .map((row) => [row.tool_name, Boolean(row.enabled)]),
  );
  for (const name of names) {
    if (!known.has(name)) throw unknownTool(name);
    if (prefs.get(name) !== true) throw disabledTool(name);
  }
  return names;
}

function validateAggregationScope(names, numericId) {
  const members = new Map(listAggregationServerRows(numericId).map((row) => [row.slug, row]));
  const prefs = new Map(
    db
      .prepare(
        'SELECT server_id, tool_name, enabled FROM mcp_aggregation_tools WHERE aggregation_id = ?',
      )
      .all(numericId)
      .map((row) => [`${row.server_id}:${row.tool_name}`, Boolean(row.enabled)]),
  );
  for (const name of names) {
    const index = String(name).indexOf('__');
    const member = index > 0 ? members.get(name.slice(0, index)) : null;
    const toolName = index > 0 ? name.slice(index + 2) : '';
    const cache = member ? getToolCache('aggregation_server', member.id) : null;
    const known = (cache?.tools || []).some((tool) => tool.name === toolName);
    if (!member || !known) throw unknownTool(name);
    if (prefs.get(`${member.id}:${toolName}`) !== true) throw disabledTool(name);
  }
  return names;
}

export function assertMcpTokenToolScope({ endpointType, endpointId, toolScope } = {}) {
  const names = Array.isArray(toolScope) ? toolScope : [];
  if (!names.length) return names;
  const numericId = Number(endpointId);
  if (endpointType === 'resource') {
    if (numericId === 0) return names;
    return validateResourceScope(names, numericId);
  }
  if (endpointType === 'aggregation') return validateAggregationScope(names, numericId);
  return names;
}
