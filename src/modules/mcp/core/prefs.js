/**
 * MCP 工具开关偏好读取/写入（S6-3 自 src/mcp.js 原样移出，owner=src/mcp.js）。
 *
 * known 集合来自本资源/本聚合成员缓存；未知工具 400 unknown_tool，空变更 400
 * invalid_params；写入只对已校验 key 做 upsert，新工具默认关闭。
 */
import { db } from '../../../db.js';
import { HttpError } from '../../../errors.js';
import { ensureAggregationServerTools, ensureResourceTools, getToolCache } from './cache.js';
import { getAggregationRow, getMcpResourceRow, listAggregationServerRows } from './rows.js';
import { serializeAggregation, serializeMcpResource } from './serialize.js';
import { nowIso } from './shared.js';

export async function getResourceToolsConfig(id, { refresh = false } = {}) {
  const row = getMcpResourceRow(id);
  if (!row) throw new HttpError(404, 'MCP 服务器不存在', { code: 'not_found' });
  const cache = await ensureResourceTools(id, { force: refresh });
  const prefs = new Map();
  for (const item of db
    .prepare('SELECT tool_name, enabled FROM mcp_tool_prefs WHERE server_id = ?')
    .all(Number(id))) {
    prefs.set(item.tool_name, Boolean(item.enabled));
  }
  const tools = (cache?.tools || []).map((tool) => {
    const hasPref = prefs.has(tool.name);
    return {
      name: tool.name,
      originalName: tool.originalName || tool.name,
      title: tool.title || tool.name,
      description: tool.description || '',
      inputSchema: tool.inputSchema || { type: 'object', properties: {} },
      annotations: tool.annotations || {},
      enabled: hasPref ? prefs.get(tool.name) : false,
      defaultEnabled: false,
      available: Boolean(row.enabled),
      unavailableReason: row.enabled ? '' : '资源已停用',
      firstSeen: true,
    };
  });
  return {
    server: serializeMcpResource(row),
    tools,
    toolCount: tools.length,
    enabledCount: tools.filter((tool) => tool.enabled).length,
    cachedAt: cache?.lastSeenAt || '',
    lastError: cache?.lastError || '',
    notice: '外部 MCP 无法识别读写风险，新发现工具默认关闭；请确认用途后开启。',
  };
}

export function saveResourceToolPrefs(id, input = {}) {
  const row = getMcpResourceRow(id);
  if (!row) throw new HttpError(404, 'MCP 服务器不存在', { code: 'not_found' });
  const cache = getToolCache('resource', Number(id));
  const known = new Map((cache?.tools || []).map((tool) => [tool.name, tool]));
  const changes = collectToolChanges(input, known);
  const timestamp = nowIso();
  const upsert = db.prepare(
    `INSERT INTO mcp_tool_prefs (server_id, tool_name, enabled, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(server_id, tool_name) DO UPDATE SET
       enabled = excluded.enabled, updated_at = excluded.updated_at`,
  );
  for (const [name, enabled] of changes) upsert.run(Number(id), name, enabled ? 1 : 0, timestamp);
  return { changed: changes.size, tools: [...changes.keys()], serverId: Number(id) };
}

function collectToolChanges(input, known) {
  const changes = new Map();
  const add = (name, enabled) => {
    const key = String(name || '');
    if (!known.has(key)) {
      throw new HttpError(400, `未知工具：${key}`, { code: 'unknown_tool', tool: key });
    }
    changes.set(key, Boolean(enabled));
  };
  if (Array.isArray(input.tools)) {
    for (const item of input.tools) add(item?.name ?? item?.toolName, item?.enabled);
  } else if (input.prefs && typeof input.prefs === 'object') {
    for (const [name, enabled] of Object.entries(input.prefs)) add(name, enabled);
  } else if (input.tools && typeof input.tools === 'object') {
    for (const [name, enabled] of Object.entries(input.tools)) add(name, enabled);
  }
  if (!changes.size) throw new HttpError(400, '没有可更新的工具', { code: 'invalid_params' });
  return changes;
}

export async function getAggregationToolsConfig(id, { refresh = false } = {}) {
  const aggregation = getAggregationRow(id);
  if (!aggregation) throw new HttpError(404, '聚合不存在', { code: 'not_found' });
  const members = listAggregationServerRows(id);
  const prefRows = db
    .prepare(
      'SELECT server_id, tool_name, enabled FROM mcp_aggregation_tools WHERE aggregation_id = ?',
    )
    .all(Number(id));
  const prefMap = new Map(
    prefRows.map((row) => [`${row.server_id}:${row.tool_name}`, Boolean(row.enabled)]),
  );
  const out = [];
  for (const member of members) {
    const cache = refresh
      ? await ensureAggregationServerTools(id, member.id, { force: true })
      : getToolCache('aggregation_server', member.id);
    if (refresh && !cache) continue;
    for (const tool of cache?.tools || []) {
      const finalName = `${member.slug}__${tool.name}`;
      const key = `${member.id}:${tool.name}`;
      out.push({
        serverId: Number(member.id),
        serverName: member.name,
        serverSlug: member.slug,
        memberEnabled: Boolean(member.enabled),
        name: finalName,
        finalName,
        originalName: tool.originalName || tool.name,
        toolName: tool.name,
        title: tool.title || tool.name,
        description: tool.description || '',
        inputSchema: tool.inputSchema || { type: 'object', properties: {} },
        annotations: tool.annotations || {},
        enabled: prefMap.has(key) ? prefMap.get(key) : false,
        defaultEnabled: false,
        available: Boolean(member.enabled),
        unavailableReason: member.enabled ? '' : '成员已停用',
      });
    }
  }
  out.sort((left, right) => left.name.localeCompare(right.name));
  return {
    aggregation: serializeAggregation(aggregation),
    tools: out,
    toolCount: out.length,
    enabledCount: out.filter((tool) => tool.enabled).length,
    notice: '成员工具默认关闭；最终工具名固定为 <成员slug>__<工具名>。',
  };
}

export function saveAggregationToolPrefs(id, input = {}) {
  const aggregation = getAggregationRow(id);
  if (!aggregation) throw new HttpError(404, '聚合不存在', { code: 'not_found' });
  const members = new Map(listAggregationServerRows(id).map((row) => [Number(row.id), row]));
  const known = new Map();
  for (const member of members.values()) {
    const cache = getToolCache('aggregation_server', member.id);
    for (const tool of cache?.tools || []) {
      known.set(`${member.id}:${tool.name}`, tool);
      known.set(`${member.slug}__${tool.name}`, tool);
    }
  }
  const changes = collectAggregationToolChanges(members, known, input);
  const timestamp = nowIso();
  const upsert = db.prepare(
    `INSERT INTO mcp_aggregation_tools (aggregation_id, server_id, tool_name, enabled)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(aggregation_id, server_id, tool_name) DO UPDATE SET enabled = excluded.enabled`,
  );
  for (const [key, enabled] of changes) {
    const [serverId, toolName] = key.split(/:(.*)/s);
    upsert.run(Number(id), Number(serverId), toolName, enabled ? 1 : 0);
  }
  return { changed: changes.size, aggregationId: Number(id), updatedAt: timestamp };
}

function collectAggregationToolChanges(members, known, input) {
  const changes = new Map();
  const add = (serverId, toolName, enabled) => {
    const key = `${Number(serverId)}:${String(toolName || '')}`;
    if (!known.has(key)) {
      throw new HttpError(400, `未知工具：${toolName}`, {
        code: 'unknown_tool',
        serverId,
        tool: toolName,
      });
    }
    changes.set(key, Boolean(enabled));
  };
  if (Array.isArray(input.tools)) {
    for (const item of input.tools) {
      if (item?.serverId === undefined) {
        const finalName = String(item?.name || item?.finalName || '');
        const index = finalName.indexOf('__');
        if (index <= 0) {
          throw new HttpError(400, '未知工具', { code: 'unknown_tool', tool: finalName });
        }
        const member = [...members.values()].find((row) => row.slug === finalName.slice(0, index));
        if (!member) {
          throw new HttpError(400, '未知工具', { code: 'unknown_tool', tool: finalName });
        }
        add(member.id, finalName.slice(index + 2), item.enabled);
      } else {
        add(item.serverId, item.toolName ?? item.name, item.enabled);
      }
    }
  } else if (input.tools && typeof input.tools === 'object') {
    for (const [key, enabled] of Object.entries(input.tools)) {
      if (key.includes(':')) {
        const [serverId, toolName] = key.split(/:(.*)/s);
        add(serverId, toolName, enabled);
      } else {
        const index = key.indexOf('__');
        const member = [...members.values()].find((row) => row.slug === key.slice(0, index));
        if (index <= 0 || !member) {
          throw new HttpError(400, `未知工具：${key}`, { code: 'unknown_tool', tool: key });
        }
        add(member.id, key.slice(index + 2), enabled);
      }
    }
  }
  if (!changes.size) throw new HttpError(400, '没有可更新的工具', { code: 'invalid_params' });
  return changes;
}
