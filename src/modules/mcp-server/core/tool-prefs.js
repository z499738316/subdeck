// 内置 MCP 工具开关（S6-6b-1 自 src/mcp-server.js 搬入）。
// updateMcpToolPrefs 按原求值顺序/异常文案/返回键序分段（78 → 两个 helper）。
import { db, getSetting, setSetting } from '../../../db.js';
import { HttpError } from '../../../errors.js';
import { TOOL_CATEGORIES } from '../../../shared/tool-registry.js';
import {
  AI_TOOL_REGISTRY,
  BUILTIN_SERVER_ID,
  CATEGORY_PREF_PREFIX,
  getEffectiveTools,
  nowIso,
  profileToolNames,
} from './shared-deps.js';

function listActiveBuiltinTokenCount(impacted) {
  try {
    const rows = db
      .prepare(
        `SELECT profile FROM mcp_tokens
          WHERE endpoint_type = 'resource' AND endpoint_id = 0
            AND revoked_at IS NULL AND enabled = 1`,
      )
      .all();
    let count = 0;
    for (const row of rows) {
      const allowed = new Set(profileToolNames(row.profile));
      if ([...impacted].some((name) => allowed.has(name))) count += 1;
    }
    return count;
  } catch {
    return 0;
  }
}

function collectToolPrefChanges(input, serverId) {
  const prefs = input.prefs && typeof input.prefs === 'object' ? input.prefs : null;
  const category = typeof input.category === 'string' ? input.category : '';
  const categoryToggle = Boolean(input.enabled);
  const toolDraft = input.tools && typeof input.tools === 'object' ? input.tools : null;
  const categoryDraft =
    input.categories && typeof input.categories === 'object' ? input.categories : null;
  const known = new Map(AI_TOOL_REGISTRY.map((tool) => [tool.name, tool]));
  const changes = [];
  const unknownTool = (name) =>
    new HttpError(400, `未知工具：${name}`, { code: 'unknown_tool', tool: name });

  if (serverId !== BUILTIN_SERVER_ID) throw new HttpError(400, '内置工具开关接口不支持外部资源');
  if (prefs) {
    for (const [name, enabled] of Object.entries(prefs)) {
      const tool = known.get(name);
      if (!tool || !tool.mcpExposed || tool.risk === 'write') throw unknownTool(name);
      changes.push([name, Boolean(enabled)]);
    }
  } else if (category) {
    if (!TOOL_CATEGORIES.includes(category)) {
      throw new HttpError(400, '未知工具分类', { code: 'unknown_category' });
    }
    for (const tool of known.values()) {
      if (tool.category === category) changes.push([tool.name, categoryToggle]);
    }
  } else if (toolDraft || categoryDraft) {
    for (const [key, value] of Object.entries(categoryDraft || {})) {
      if (!TOOL_CATEGORIES.includes(key)) {
        throw new HttpError(400, `未知工具分类：${key}`, { code: 'unknown_category' });
      }
      changes.push([`${CATEGORY_PREF_PREFIX}${key}`, Boolean(value)]);
    }
    for (const [name, value] of Object.entries(toolDraft || {})) {
      const tool = known.get(name);
      if (!tool || !tool.mcpExposed || tool.risk === 'write') throw unknownTool(name);
      changes.push([name, Boolean(value)]);
    }
  } else {
    throw new HttpError(400, '缺少工具开关', { code: 'invalid_params' });
  }
  return changes;
}

function applyToolPrefChanges(changes, serverId) {
  const timestamp = nowIso();
  const upsert = db.prepare(
    `INSERT INTO mcp_tool_prefs (server_id, tool_name, enabled, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(server_id, tool_name) DO UPDATE SET
       enabled = excluded.enabled, updated_at = excluded.updated_at`,
  );
  const upserted = new Set();
  for (const [key, enabled] of changes) {
    upsert.run(serverId, key, enabled ? 1 : 0, timestamp);
    upserted.add(key);
  }
  const changedTools = [...upserted].filter((key) => !key.startsWith(CATEGORY_PREF_PREFIX));
  const changedCategories = [...upserted]
    .filter((key) => key.startsWith(CATEGORY_PREF_PREFIX))
    .map((key) => key.slice(CATEGORY_PREF_PREFIX.length));
  const version = (Number(getSetting('mcp_tools_version', '1')) || 1) + 1;
  setSetting('mcp_tools_version', String(version));

  const impacted = new Set(changedTools);
  for (const key of changedCategories) {
    for (const tool of AI_TOOL_REGISTRY) {
      if (tool.category === key && tool.mcpExposed && tool.risk !== 'write')
        impacted.add(tool.name);
    }
  }
  const affectedTokens = listActiveBuiltinTokenCount(impacted);
  return { upserted, changedTools, changedCategories, affectedTokens, version };
}

export function updateMcpToolPrefs(input = {}, { serverId = BUILTIN_SERVER_ID } = {}) {
  const changes = collectToolPrefChanges(input, serverId);
  if (!changes.length) throw new HttpError(400, '没有可更新的工具', { code: 'invalid_params' });
  const result = applyToolPrefChanges(changes, serverId);
  return {
    changed: result.upserted.size,
    tools: result.changedTools,
    categories: result.changedCategories,
    affectedTokens: result.affectedTokens,
    version: result.version,
    effectiveCount: getEffectiveTools({ profile: 'full' }).length,
    listChangedSent: false,
  };
}

export function resetMcpToolPrefs({ serverId = BUILTIN_SERVER_ID } = {}) {
  db.prepare('DELETE FROM mcp_tool_prefs WHERE server_id = ?').run(serverId);
  const version = (Number(getSetting('mcp_tools_version', '1')) || 1) + 1;
  setSetting('mcp_tools_version', String(version));
  return {
    changed: true,
    version,
    effectiveCount: getEffectiveTools({ profile: 'full' }).length,
    listChangedSent: false,
  };
}

export function getMcpBuiltinEnabled() {
  return String(getSetting('mcp_builtin_enabled', '1')) !== '0';
}

export function setMcpBuiltinEnabled(enabled) {
  setSetting('mcp_builtin_enabled', enabled ? '1' : '0');
  return getMcpBuiltinEnabled();
}

export function getPublicBaseUrlSetting() {
  return String(getSetting('public_base_url', '') || '').trim();
}
