/*
 * B5b 内置 MCP Profile/工具开关域（注入 db/getSetting）：Profile 定义、幂等播种、
 * 工具开关求值与 tools/list 暴露面。规则与 2.x 逐条一致；不 import 旧 db 或旧门面。
 *
 * 工具注册表由组合根注入（来自 3.0 纯入口 ai-tools/core.js），本模块不跨域 import；
 * 服务工厂只组装 ctx，读写/求值函数在模块顶层复用。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { TOOL_CATEGORIES, TOOL_CATEGORY_LABELS } from '../../../shared/tool-registry.js';
import { BUILTIN_SERVER_ID } from './constants.js';
import type {
  McpProfileRow,
  McpTokenProfileRow,
  McpToolNameRow,
  McpToolPrefRow,
  McpToolUseRow,
} from './repository.js';

/** 注入的工具注册表条目（被动输入，字段由既有求值逻辑读取）。 */
export interface McpToolLike {
  name: string;
  title?: unknown;
  description?: unknown;
  category: string;
  risk: 'read' | 'network' | 'write';
  mcpExposed?: unknown;
  defaultEnabled?: unknown;
  // 批次 6c 类型层适配：网关参数校验只读取 properties/required（对象形状由既有守卫处理）。
  inputSchema?: { properties?: object; required?: unknown };
  scopes?: unknown;
  [key: string]: unknown;
}

/** 内置服务上下文。 */
export interface BuiltinContext {
  db: PlatformDatabase;
  setting: (key: string, fallback?: unknown) => unknown;
  clock: () => number;
  tools: McpToolLike[];
}

export const PROFILE_DEFS = [
  {
    key: 'readonly',
    name: '只读',
    description: '只能读取本地数据，不发起外部网络请求。',
    readonly: true,
  },
  {
    key: 'builder',
    name: '构建',
    description: '读取数据，并允许抓取网页、探测与实测。',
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

export const PROFILE_KEYS = new Set(PROFILE_DEFS.map((item) => item.key));
export const CATEGORY_PREF_PREFIX = 'category:';
export const TOOL_RISK_LEVELS = { read: 'low', network: 'medium', write: 'high' };
export const TOOL_RISK_NOTES = {
  low: '只读取本地数据，不访问外部网络。',
  medium: '会访问外部网络；已做 SSRF 拦截、重定向逐跳校验和结果截断。',
  high: '会修改数据；P0 不通过 MCP 暴露，AI 工作台侧写能力走提案审批。',
};

export function profileAllows(profileKey: unknown, tool: McpToolLike) {
  if (!tool.mcpExposed || tool.risk === 'write') return false;
  if (!PROFILE_KEYS.has(String(profileKey || ''))) return false;
  if (profileKey === 'readonly') return tool.risk === 'read';
  return true;
}

export function toolDefaultEnabled(tool: McpToolLike) {
  return tool.defaultEnabled !== false;
}

export function toolPermission(tool: McpToolLike) {
  if (tool.name.startsWith('propose_')) return 'propose';
  if (tool.category === 'admin') return 'admin';
  return 'read';
}

export function isToolEnabled(
  tool: McpToolLike,
  prefs: Map<string, boolean>,
  categories: Map<string, boolean>,
): boolean {
  if (!tool.mcpExposed || tool.risk === 'write') return false;
  // 预置表值均为 boolean；`=== true` 仅收窄 Map.get 的 undefined，不改变真值判定外的结果。
  const categoryOn = categories.has(tool.category)
    ? categories.get(tool.category) === true
    : tool.category !== 'admin';
  const selfOn = prefs.has(tool.name) ? prefs.get(tool.name) === true : toolDefaultEnabled(tool);
  return categoryOn && selfOn;
}

function profileToolNames(ctx: BuiltinContext, profileKey: unknown) {
  return (
    ctx.db
      .prepare('SELECT tool_name FROM mcp_profile_tools WHERE profile_key = ? AND enabled = 1')
      .all(String(profileKey)) as McpToolNameRow[]
  ).map((row) => row.tool_name);
}

function cleanupRemovedBuiltinTools(ctx: BuiltinContext) {
  if (!ctx.tools.length) return;
  const known = new Set(ctx.tools.map((tool) => String(tool.name)));
  const profileRows = ctx.db
    .prepare('SELECT profile_key, tool_name FROM mcp_profile_tools')
    .all() as Array<{ profile_key: string; tool_name: string }>;
  const removeProfileTool = ctx.db.prepare(
    'DELETE FROM mcp_profile_tools WHERE profile_key = ? AND tool_name = ?',
  );
  for (const row of profileRows) {
    if (PROFILE_KEYS.has(String(row.profile_key)) && !known.has(String(row.tool_name))) {
      removeProfileTool.run(row.profile_key, row.tool_name);
    }
  }
  const prefRows = ctx.db
    .prepare('SELECT tool_name FROM mcp_tool_prefs WHERE server_id = ?')
    .all(BUILTIN_SERVER_ID) as Array<{ tool_name: string }>;
  const removePref = ctx.db.prepare(
    'DELETE FROM mcp_tool_prefs WHERE server_id = ? AND tool_name = ?',
  );
  for (const row of prefRows) {
    const name = String(row.tool_name);
    if (name.startsWith(CATEGORY_PREF_PREFIX)) continue;
    if (!known.has(name)) removePref.run(BUILTIN_SERVER_ID, name);
  }
}

function ensureProfiles(ctx: BuiltinContext) {
  const timestamp = new Date(Number(ctx.clock())).toISOString();
  const upsertProfile = ctx.db.prepare(
    `INSERT INTO mcp_profiles (key, name, description, readonly, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       name = excluded.name,
       description = excluded.description,
       readonly = excluded.readonly,
       updated_at = excluded.updated_at
     WHERE mcp_profiles.name <> excluded.name
        OR mcp_profiles.description <> excluded.description
        OR mcp_profiles.readonly <> excluded.readonly`,
  );
  const insertTool = ctx.db.prepare(
    'INSERT OR IGNORE INTO mcp_profile_tools (profile_key, tool_name, enabled) VALUES (?, ?, 1)',
  );
  cleanupRemovedBuiltinTools(ctx);
  for (const definition of PROFILE_DEFS) {
    upsertProfile.run(
      definition.key,
      definition.name,
      definition.description,
      definition.readonly ? 1 : 0,
      timestamp,
      timestamp,
    );
    for (const tool of ctx.tools) {
      if (profileAllows(definition.key, tool)) insertTool.run(definition.key, tool.name);
    }
  }
}

function listProfiles(ctx: BuiltinContext) {
  return (
    ctx.db.prepare('SELECT * FROM mcp_profiles ORDER BY id ASC').all() as McpProfileRow[]
  ).map((row) => ({
    key: row.key,
    name: row.name,
    description: row.description,
    readonly: Boolean(row.readonly),
    toolCount: profileToolNames(ctx, row.key).length,
    scopes: ['read'],
    available: true,
  }));
}

function getToolPrefs(ctx: BuiltinContext, serverId: unknown = BUILTIN_SERVER_ID) {
  const map = new Map<string, boolean>();
  for (const row of ctx.db
    .prepare('SELECT tool_name, enabled FROM mcp_tool_prefs WHERE server_id = ?')
    .all(Number(serverId)) as McpToolPrefRow[]) {
    map.set(row.tool_name, Boolean(row.enabled));
  }
  return map;
}

function getCategoryPrefs(ctx: BuiltinContext) {
  const map = new Map<string, boolean>();
  for (const row of ctx.db
    .prepare(
      "SELECT tool_name, enabled FROM mcp_tool_prefs WHERE server_id = ? AND tool_name LIKE 'category:%'",
    )
    .all(BUILTIN_SERVER_ID) as McpToolPrefRow[]) {
    map.set(row.tool_name.slice(CATEGORY_PREF_PREFIX.length), Boolean(row.enabled));
  }
  return map;
}

function toolDependencyStatus(_tool: McpToolLike) {
  void _tool;
  return { available: true, reason: '' };
}

function builtinToolDisabledReason(
  tool: McpToolLike,
  prefs: Map<string, boolean>,
  categories: Map<string, boolean>,
  profile: unknown,
  toolScope: unknown,
) {
  if (!profileAllows(profile, tool)) return 'profile';
  if (Array.isArray(toolScope) && toolScope.length && !toolScope.includes(tool.name)) {
    return 'token_scope';
  }
  if (!isToolEnabled(tool, prefs, categories)) return 'endpoint_switch';
  if (!toolDependencyStatus(tool).available) return 'dependency';
  return '';
}

function getEffectiveTools(
  ctx: BuiltinContext,
  { profile = 'readonly', toolScope }: { profile?: unknown; toolScope?: unknown } = {},
) {
  const prefs = getToolPrefs(ctx, BUILTIN_SERVER_ID);
  const categories = getCategoryPrefs(ctx);
  const allowed = new Set(profileToolNames(ctx, profile));
  const scope = Array.isArray(toolScope) && toolScope.length ? new Set(toolScope) : null;
  return ctx.tools.filter(
    (tool) =>
      tool.mcpExposed &&
      tool.risk !== 'write' &&
      allowed.has(tool.name) &&
      isToolEnabled(tool, prefs, categories) &&
      toolDependencyStatus(tool).available &&
      (!scope || scope.has(tool.name)),
  );
}

function builtinToolStats(ctx: BuiltinContext) {
  const total = ctx.tools.length;
  const exposed = ctx.tools.filter((tool) => tool.mcpExposed && tool.risk !== 'write').length;
  const readonly = ctx.tools.filter((tool) => tool.mcpExposed && tool.risk === 'read').length;
  return {
    total,
    exposed,
    readonly,
    available: getEffectiveTools(ctx, { profile: 'full' }).length,
  };
}

function builtinToolDescriptor(tool: McpToolLike) {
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

function getBuiltinToolState(
  ctx: BuiltinContext,
  name: unknown,
  { profile = 'readonly', toolScope }: { profile?: unknown; toolScope?: unknown } = {},
) {
  const tool = ctx.tools.find((item) => item.name === name) || null;
  if (!tool) return null;
  const prefs = getToolPrefs(ctx, BUILTIN_SERVER_ID);
  const categories = getCategoryPrefs(ctx);
  return {
    tool,
    reason: builtinToolDisabledReason(tool, prefs, categories, profile, toolScope),
  };
}

function lastToolUseMap(ctx: BuiltinContext) {
  const map = new Map<string, unknown>();
  try {
    const rows = ctx.db
      .prepare(
        `SELECT json_extract(detail, '$.tool') AS tool, MAX(created_at) AS usedAt
           FROM audit_logs
          WHERE action = 'mcp.call'
          GROUP BY tool`,
      )
      .all() as McpToolUseRow[];
    for (const row of rows) if (row.tool) map.set(row.tool, row.usedAt);
  } catch {
    /* 旧库或 JSON 函数不可用时不影响工具配置 */
  }
  return map;
}

function activeBuiltinTokenCount(ctx: BuiltinContext, impacted: Set<string>) {
  try {
    const rows = ctx.db
      .prepare(
        `SELECT profile FROM mcp_tokens
          WHERE endpoint_type = 'resource' AND endpoint_id = 0
            AND revoked_at IS NULL AND enabled = 1`,
      )
      .all() as McpTokenProfileRow[];
    let count = 0;
    for (const row of rows) {
      const allowed = new Set(profileToolNames(ctx, row.profile));
      if ([...impacted].some((name) => allowed.has(name))) count += 1;
    }
    return count;
  } catch {
    return 0;
  }
}

export function createBuiltinService({
  db,
  getSetting = () => null,
  clock = Date.now,
  toolRegistry = [],
}: {
  db?: PlatformDatabase;
  getSetting?: (key: string, fallback?: unknown) => unknown;
  clock?: () => number;
  toolRegistry?: unknown;
} = {}) {
  if (!db) throw new Error('createBuiltinService 需要 db');
  const tools: McpToolLike[] = Array.isArray(toolRegistry) ? toolRegistry : [];
  const setting = (key: string, fallback: unknown = null) =>
    typeof getSetting === 'function' ? getSetting(key, fallback) : fallback;
  const ctx: BuiltinContext = { db, setting, clock, tools };
  return {
    AI_TOOL_REGISTRY: tools,
    TOOL_CATEGORIES,
    TOOL_CATEGORY_LABELS,
    setting,
    profileToolNames: (profileKey: unknown) => profileToolNames(ctx, profileKey),
    ensureProfiles: () => ensureProfiles(ctx),
    listProfiles: () => listProfiles(ctx),
    getToolPrefs: (serverId?: unknown) => getToolPrefs(ctx, serverId),
    getCategoryPrefs: () => getCategoryPrefs(ctx),
    toolDependencyStatus: (tool: McpToolLike) => toolDependencyStatus(tool),
    builtinToolDisabledReason: (
      tool: McpToolLike,
      prefs: Map<string, boolean>,
      categories: Map<string, boolean>,
      profile: unknown,
      toolScope: unknown,
    ) => builtinToolDisabledReason(tool, prefs, categories, profile, toolScope),
    getEffectiveTools: (options?: { profile?: unknown; toolScope?: unknown }) =>
      getEffectiveTools(ctx, options),
    builtinToolStats: () => builtinToolStats(ctx),
    builtinToolDescriptor,
    getBuiltinToolState: (name: unknown, options?: { profile?: unknown; toolScope?: unknown }) =>
      getBuiltinToolState(ctx, name, options),
    lastToolUseMap: () => lastToolUseMap(ctx),
    activeBuiltinTokenCount: (impacted: Set<string>) => activeBuiltinTokenCount(ctx, impacted),
    isToolEnabled,
    profileAllows,
    toolPermission,
  };
}

/** 内置服务类型（由工厂推断；跨文件 `import type` 使用）。 */
export type BuiltinService = ReturnType<typeof createBuiltinService>;
