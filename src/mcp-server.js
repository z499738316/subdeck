/**
 * 内置 MCP（虚拟服务器 id=0）的工具注册表、Profile 与工具开关。
 *
 * 1.32.0 起每个资源 MCP 都有独立工具开关；内置使用 server_id=0，
 * 并保留 `category:<id>` 伪键。外部 MCP 的发现/开关由 mcp.js 管理。
 */
import fs from 'node:fs';

import { db, getSetting, setSetting } from './db.js';
import { HttpError } from './errors.js';
// AI_TOOL_REGISTRY 改经下方 profiles.js 再导出引入（保持到 ai-tools 闭包的 import 边恰一条）。
import { TOOL_CATEGORIES, TOOL_CATEGORY_LABELS } from './shared/tool-registry.js';

const packageInfo = JSON.parse(
  fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')
);

export const MCP_SERVER_NAME = 'subdeck';
export const MCP_SERVER_VERSION = packageInfo.version || '2.5.11';
export const MCP_PROTOCOL_VERSION = '2025-06-18';
export const MCP_TOOLS_PAGE_SIZE = 100;
export const MCP_TOOL_CALL_TIMEOUT_MS = 60_000;
export const MCP_TOOL_CALL_MAX_TIMEOUT_MS = 300_000;

/* Profile/工具开关/风险标注域（S4-12 移出至 src/modules/mcp-server/profiles/）：
 * import 置于常量区之后，保持上方 release.mjs 版本位点（19 行）行号不变。 */
import {
  AI_TOOL_REGISTRY,
  BUILTIN_SERVER_ID,
  CATEGORY_PREF_PREFIX,
  MCP_PROFILE_DEFS,
  PROFILE_KEYS,
  TOOL_RISK_LEVELS,
  TOOL_RISK_NOTES,
  builtinToolDisabledReason,
  builtinToolStats,
  ensureMcpProfiles,
  getCategoryPrefs,
  getEffectiveTools,
  lastToolUseMap,
  getToolPrefs,
  isToolEnabled,
  listMcpProfiles,
  nowIso,
  profileAllows,
  profileExists,
  profileToolNames,
  toolDefaultEnabled,
  toolDependencyAvailable,
  toolDependencyStatus,
  toolPermission,
} from './modules/mcp-server/profiles/profiles.js';

export {
  BUILTIN_SERVER_ID,
  MCP_PROFILE_DEFS,
  PROFILE_KEYS,
  builtinToolDisabledReason,
  builtinToolStats,
  ensureMcpProfiles,
  getEffectiveTools,
  getToolPrefs,
  listMcpProfiles,
  profileAllows,
  profileExists,
  toolDependencyAvailable,
  toolDependencyStatus,
};

function toolConfigRow(tool, { prefs, categories, lastUsed }) {
  const exposed = tool.mcpExposed && tool.risk !== 'write';
  const dependency = toolDependencyStatus(tool);
  const permission = toolPermission(tool);
  const available = exposed && dependency.available;
  let unavailableReason = '';
  if (!exposed) unavailableReason = 'P0 不通过 MCP 暴露，仅网页 AI 可用';
  else if (!dependency.available) unavailableReason = dependency.reason;
  return {
    name: tool.name,
    title: tool.title,
    label: tool.title,
    description: tool.description,
    category: tool.category,
    permission,
    risk: TOOL_RISK_LEVELS[tool.risk] || 'low',
    riskKind: tool.risk,
    riskNotes: TOOL_RISK_NOTES[TOOL_RISK_LEVELS[tool.risk] || 'low'],
    scopes: tool.scopes,
    mcpExposed: exposed,
    defaultEnabled: exposed && toolDefaultEnabled(tool),
    enabled: exposed && isToolEnabled(tool, prefs, categories),
    available,
    dependencyAvailable: dependency.available,
    unavailableReason,
    lastUsedAt: lastUsed.get(tool.name) || '',
    settingsHash: '',
  };
}

export function getMcpToolConfigForClient(serverId = BUILTIN_SERVER_ID) {
  const prefs = getToolPrefs(serverId);
  const categories = getCategoryPrefs();
  const lastUsed = lastToolUseMap();
  const profiles = listMcpProfiles();
  const tools = AI_TOOL_REGISTRY.map((tool) => toolConfigRow(tool, { prefs, categories, lastUsed }));
  const categoryRows = TOOL_CATEGORIES.map((category) => {
    const list = tools.filter((tool) => tool.category === category);
    const exposed = list.filter((tool) => tool.mcpExposed);
    const enabledCount = exposed.filter((tool) => tool.enabled).length;
    const availableCount = exposed.filter((tool) => tool.available).length;
    const triState =
      !exposed.length || enabledCount === 0
        ? 'off'
        : enabledCount === exposed.length
          ? 'on'
          : 'partial';
    return {
      id: category,
      key: category,
      name: TOOL_CATEGORY_LABELS[category] || category,
      label: TOOL_CATEGORY_LABELS[category] || category,
      description: category === 'admin' ? '管理/提案工具，P0 不通过 MCP 暴露' : '',
      defaultEnabled: category !== 'admin' && list.some((tool) => tool.defaultEnabled),
      toolCount: list.length,
      exposedCount: exposed.length,
      enabledCount,
      availableCount,
      triState,
      state: triState,
      available: category !== 'admin' && availableCount > 0,
      unavailableReason:
        category === 'admin'
          ? '管理工具 P0 不通过 MCP 暴露'
          : availableCount === 0
            ? '该分类下没有依赖可用的工具'
            : '',
    };
  });
  const stats = builtinToolStats();
  return {
    tools,
    categories: categoryRows,
    profiles,
    effectiveCount: getEffectiveTools({ profile: 'full' }).length,
    totalToolCount: stats.total,
    exposedToolCount: stats.exposed,
    readonlyToolCount: stats.readonly,
    availableToolCount: stats.available,
    toolsVersion: Number(getSetting('mcp_tools_version', '1')) || 1,
    version: Number(getSetting('mcp_tools_version', '1')) || 1,
    notice:
      'MCP 只暴露非写工具；propose_* 与管理写工具不会出现在 tools/list。网页 AI 不受此开关影响。',
  };
}

export function updateMcpToolPrefs(input = {}, { serverId = BUILTIN_SERVER_ID } = {}) {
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
  if (!changes.length) throw new HttpError(400, '没有可更新的工具', { code: 'invalid_params' });

  const timestamp = nowIso();
  const upsert = db.prepare(
    `INSERT INTO mcp_tool_prefs (server_id, tool_name, enabled, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(server_id, tool_name) DO UPDATE SET
       enabled = excluded.enabled, updated_at = excluded.updated_at`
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
      if (tool.category === key && tool.mcpExposed && tool.risk !== 'write') impacted.add(tool.name);
    }
  }
  const affectedTokens = listActiveBuiltinTokenCount(impacted);
  return {
    changed: upserted.size,
    tools: changedTools,
    categories: changedCategories,
    affectedTokens,
    version,
    effectiveCount: getEffectiveTools({ profile: 'full' }).length,
    listChangedSent: false,
  };
}

function listActiveBuiltinTokenCount(impacted) {
  try {
    const rows = db
      .prepare(
        `SELECT profile FROM mcp_tokens
          WHERE endpoint_type = 'resource' AND endpoint_id = 0
            AND revoked_at IS NULL AND enabled = 1`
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

export function builtinMcpServerItem(publicInfo = {}) {
  const baseUrl = publicInfo.baseUrl || '';
  const enabled = getMcpBuiltinEnabled();
  const stats = builtinToolStats();
  const tokens = db
    .prepare("SELECT * FROM mcp_tokens WHERE endpoint_type = 'resource' AND endpoint_id = 0")
    .all();
  const now = Date.now();
  const items = tokens.map((row) => ({
    id: row.id,
    name: row.name,
    endpointType: row.endpoint_type,
    endpointId: row.endpoint_id,
    tokenPrefix: row.token_prefix,
    prefix: row.token_prefix,
    profile: row.profile,
    status:
      row.revoked_at || Number(row.enabled) === 0
        ? 'revoked'
        : row.expires_at && new Date(row.expires_at).getTime() <= now
          ? 'expired'
          : 'active',
  }));
  const summary = { active: 0, expired: 0, revoked: 0 };
  for (const item of items) summary[item.status] += 1;
  const path = '/mcp/s/subdeck';
  return {
    id: 0,
    name: MCP_SERVER_NAME,
    slug: 'subdeck',
    builtin: true,
    locked: true,
    transport: 'http',
    command: '',
    args: [],
    url: baseUrl ? `${baseUrl}${path}` : path,
    directPath: path,
    aliasPath: '/mcp',
    aliasUrl: baseUrl ? `${baseUrl}/mcp` : '/mcp',
    urlConfigured: Boolean(baseUrl),
    urlSource: publicInfo.urlSource || 'relative',
    publicUrlAvailable: Boolean(publicInfo.publicUrlAvailable),
    warning: publicInfo.warning || null,
    headers: [],
    env: [],
    allowPrivate: false,
    enabled,
    directEnabled: true,
    status: enabled ? 'enabled' : 'disabled',
    effectiveToolCount: stats.available,
    availableToolCount: stats.available,
    exposedToolCount: stats.exposed,
    readonlyToolCount: stats.readonly,
    totalToolCount: stats.total,
    tokenCount: items.length,
    activeTokenCount: summary.active || 0,
    expiredTokenCount: summary.expired || 0,
    revokedTokenCount: summary.revoked || 0,
    health: {
      status: enabled ? 'on' : 'unknown',
      lastCheckAt: '',
      lastError: '',
      toolCount: stats.available,
    },
    toolsVersion: Number(getSetting('mcp_tools_version', '1')) || 1,
    lastUsedAt: '',
    createdAt: '',
    updatedAt: '',
    notice: '内置 MCP 固定置顶，只能启停；名称、地址与传输方式不可修改。',
  };
}

/* mcp-tokens 需要本模块的 Profile 定义，为避免循环依赖不由这里 import。 */

export function builtinToolDescriptor(tool) {
  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: { ...tool.inputSchema, additionalProperties: false },
    annotations: {
      readOnlyHint: tool.risk === 'read',
      destructiveHint: false,
      openWorldHint: tool.risk === 'network',
    },
  };
}

export function getBuiltinToolRecord(name) {
  return AI_TOOL_REGISTRY.find((tool) => tool.name === name) || null;
}

/** 单工具的内置状态：不存在返回 null；reason 为空表示可调用。 */
export function getBuiltinToolState(name, { profile = 'readonly', toolScope } = {}) {
  const tool = getBuiltinToolRecord(name);
  if (!tool) return null;
  const prefs = getToolPrefs(BUILTIN_SERVER_ID);
  const categories = getCategoryPrefs();
  return {
    tool,
    reason: builtinToolDisabledReason(tool, prefs, categories, profile, toolScope),
  };
}

ensureMcpProfiles();
