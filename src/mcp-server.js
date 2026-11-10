/**
 * 内置 MCP（虚拟服务器 id=0）的工具注册表、Profile 与工具开关。
 *
 * 1.32.0 起每个资源 MCP 都有独立工具开关；内置使用 server_id=0，
 * 并保留 `category:<id>` 伪键。外部 MCP 的发现/开关由 mcp.js 管理。
 */
import fs from 'node:fs';

import { db, getSetting, setSetting } from './db.js';
import { HttpError } from './errors.js';
import { AI_TOOL_REGISTRY } from './modules/ai-tools/service.js';
import { TOOL_CATEGORIES, TOOL_CATEGORY_LABELS } from './shared/tool-registry.js';

const packageInfo = JSON.parse(
  fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')
);

export const MCP_SERVER_NAME = 'subdeck';
export const MCP_SERVER_VERSION = packageInfo.version || '1.34.1';
export const MCP_PROTOCOL_VERSION = '2025-06-18';
export const MCP_TOOLS_PAGE_SIZE = 100;
export const MCP_TOOL_CALL_TIMEOUT_MS = 60_000;
export const MCP_TOOL_CALL_MAX_TIMEOUT_MS = 300_000;

export const BUILTIN_SERVER_ID = 0;

export const MCP_PROFILE_DEFS = [
  {
    key: 'readonly',
    name: '只读',
    description: '只能读取本地数据，不发起外部网络请求。',
    readonly: true,
  },
  {
    key: 'builder',
    name: '构建',
    description: '读取数据，并允许抓取网页、搜索、探测与实测。',
    readonly: true,
  },
  {
    key: 'full',
    name: '完整',
    description: '全部非写工具（P0 与构建档相同，写操作仍走网页确认）。',
    readonly: true,
  },
  {
    key: 'admin',
    name: '管理',
    description: 'P0 与完整档相同；不会获得 propose_* 或任何写工具。',
    readonly: true,
  },
];

const PROFILE_KEYS = new Set(MCP_PROFILE_DEFS.map((item) => item.key));
const CATEGORY_PREF_PREFIX = 'category:';

function nowIso() {
  return new Date().toISOString();
}

function profileAllows(profileKey, tool) {
  if (!tool.mcpExposed || tool.risk === 'write') return false;
  const definition = MCP_PROFILE_DEFS.find((item) => item.key === profileKey);
  if (!definition) return false;
  if (profileKey === 'readonly') return tool.risk === 'read';
  return true;
}

/* ------------------------------ Profile ------------------------------ */

export function ensureMcpProfiles() {
  const timestamp = nowIso();
  const insertProfile = db.prepare(
    `INSERT OR IGNORE INTO mcp_profiles (key, name, description, readonly, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  );
  const insertTool = db.prepare(
    `INSERT OR IGNORE INTO mcp_profile_tools (profile_key, tool_name, enabled) VALUES (?, ?, 1)`
  );
  for (const definition of MCP_PROFILE_DEFS) {
    insertProfile.run(
      definition.key,
      definition.name,
      definition.description,
      definition.readonly ? 1 : 0,
      timestamp,
      timestamp
    );
    for (const tool of AI_TOOL_REGISTRY) {
      if (profileAllows(definition.key, tool)) insertTool.run(definition.key, tool.name);
    }
  }
}

function profileToolNames(profileKey) {
  return db
    .prepare('SELECT tool_name FROM mcp_profile_tools WHERE profile_key = ? AND enabled = 1')
    .all(profileKey)
    .map((row) => row.tool_name);
}

export function profileExists(profileKey) {
  return PROFILE_KEYS.has(String(profileKey || ''));
}

export function listMcpProfiles() {
  return db
    .prepare('SELECT * FROM mcp_profiles ORDER BY id ASC')
    .all()
    .map((row) => ({
      key: row.key,
      name: row.name,
      description: row.description,
      readonly: Boolean(row.readonly),
      toolCount: profileToolNames(row.key).length,
      scopes: ['read'],
      available: true,
    }));
}

/* ------------------------------- 工具开关 ------------------------------- */

export function getToolPrefs(serverId = BUILTIN_SERVER_ID) {
  const map = new Map();
  for (const row of db
    .prepare('SELECT tool_name, enabled FROM mcp_tool_prefs WHERE server_id = ?')
    .all(serverId)) {
    map.set(row.tool_name, Boolean(row.enabled));
  }
  return map;
}

function toolDefaultEnabled(tool) {
  return tool.defaultEnabled !== false;
}

function getCategoryPrefs() {
  const map = new Map();
  for (const row of db
    .prepare("SELECT tool_name, enabled FROM mcp_tool_prefs WHERE server_id = ? AND tool_name LIKE 'category:%'")
    .all(BUILTIN_SERVER_ID)) {
    map.set(row.tool_name.slice(CATEGORY_PREF_PREFIX.length), Boolean(row.enabled));
  }
  return map;
}

function categoryEnabled(category, categories) {
  if (categories.has(category)) return categories.get(category);
  return category !== 'admin';
}

function isToolEnabled(tool, prefs, categories) {
  if (!tool.mcpExposed || tool.risk === 'write') return false;
  const categoryOn = categoryEnabled(tool.category, categories);
  const selfOn = prefs.has(tool.name) ? prefs.get(tool.name) : toolDefaultEnabled(tool);
  return categoryOn && selfOn;
}

/** web_search 需要已配置 Provider；依赖不可用时不出现在 tools/list。 */
export function toolDependencyStatus(tool) {
  if (tool.name !== 'web_search') return { available: true, reason: '' };
  const provider = String(getSetting('web_search_provider', '') || '').trim();
  if (!provider) {
    return { available: false, reason: '未配置搜索 Provider（P0 仅接口，真实搜索为 P1）' };
  }
  if (provider === 'searxng') {
    return String(getSetting('web_search_endpoint', '') || '').trim()
      ? { available: true, reason: '' }
      : { available: false, reason: '搜索 Provider 未配置端点地址' };
  }
  return { available: false, reason: `搜索 Provider ${provider} 不可用` };
}

export function toolDependencyAvailable(tool) {
  return toolDependencyStatus(tool).available;
}

/** 工具消失/依赖不可用时的原因分类，审计用。 */
export function builtinToolDisabledReason(tool, prefs, categories, profile, toolScope) {
  if (!profileAllows(profile, tool)) return 'profile';
  if (Array.isArray(toolScope) && toolScope.length && !toolScope.includes(tool.name)) {
    return 'token_scope';
  }
  if (!isToolEnabled(tool, prefs, categories)) return 'endpoint_switch';
  if (!toolDependencyAvailable(tool)) return 'dependency';
  return '';
}

export function getEffectiveTools({ profile = 'readonly', toolScope } = {}) {
  const prefs = getToolPrefs(BUILTIN_SERVER_ID);
  const categories = getCategoryPrefs();
  const allowed = new Set(profileToolNames(profile));
  const scope = Array.isArray(toolScope) && toolScope.length ? new Set(toolScope) : null;
  return AI_TOOL_REGISTRY.filter(
    (tool) =>
      tool.mcpExposed &&
      tool.risk !== 'write' &&
      allowed.has(tool.name) &&
      isToolEnabled(tool, prefs, categories) &&
      toolDependencyAvailable(tool) &&
      (!scope || scope.has(tool.name))
  );
}

/** 26 总工具 / 可暴露 22 / readonly 12 / 当前可用 21（依赖可用时由代码派生）。 */
export function builtinToolStats() {
  const total = AI_TOOL_REGISTRY.length;
  const exposed = AI_TOOL_REGISTRY.filter(
    (tool) => tool.mcpExposed && tool.risk !== 'write'
  ).length;
  const readonly = AI_TOOL_REGISTRY.filter(
    (tool) => tool.mcpExposed && tool.risk === 'read'
  ).length;
  const available = getEffectiveTools({ profile: 'full' }).length;
  return { total, exposed, readonly, available };
}

function lastToolUseMap() {
  const map = new Map();
  try {
    const rows = db
      .prepare(
        `SELECT json_extract(detail, '$.tool') AS tool, MAX(created_at) AS usedAt
           FROM audit_logs
          WHERE action = 'mcp.call'
          GROUP BY tool`
      )
      .all();
    for (const row of rows) {
      if (row.tool) map.set(row.tool, row.usedAt);
    }
  } catch {
    /* 旧库或 JSON 函数不可用时不影响工具配置 */
  }
  return map;
}

function toolPermission(tool) {
  if (tool.name.startsWith('propose_')) return 'propose';
  if (tool.category === 'admin') return 'admin';
  return 'read';
}

const TOOL_RISK_LEVELS = { read: 'low', network: 'medium', write: 'high' };
const TOOL_RISK_NOTES = {
  low: '只读取本地数据，不访问外部网络。',
  medium: '会访问外部网络；已做 SSRF 拦截、重定向逐跳校验和结果截断。',
  high: '会修改数据；P0 不通过 MCP 暴露，只能在网页 AI 中生成提案。',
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

/* ------------------------------- 内置开关 ------------------------------- */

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

/*
 * 延迟读取 Token 辅助函数，避免 mcp-server 与 mcp-tokens 形成循环依赖
 * （mcp-tokens 需要本模块的 Profile 定义）。
 */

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

export { profileAllows, PROFILE_KEYS };

ensureMcpProfiles();
