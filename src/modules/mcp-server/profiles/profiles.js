/*
 * 内置 MCP 的 Profile/工具开关/依赖与风险标注域（S4-12 自 src/mcp-server.js 原样
 * 移出，单文件承接整域）。MCP_PROFILE_DEFS 是 Token 创建与 profile 校验的唯一
 * 事实来源（经门面再导出）；isToolEnabled / getEffectiveTools /
 * builtinToolDisabledReason 决定 tools/list 暴露面与 tools/call 放行，守卫条件与
 * 判定顺序不得改动；CATEGORY_PREF_PREFIX 与留守写侧（updateMcpToolPrefs）共用
 * 本文件的同一实例，禁止两侧重复定义。
 *
 * AI_TOOL_REGISTRY 经本文件再导出、由门面 import（门面不直连 ai-tools service）：
 * 使 mcp-server 区域到 ai-tools 闭包的 import 边保持恰一条。test/ai-gateway-
 * p5-structure.test.js 对全仓 import 图做逐起点简单路径枚举，若门面与私有目录
 * 各持一条 service 边，路径数约翻倍（base 2.04e9 → 3.89e9，该测试 190s → 380s+），
 * 实测数据见任务 03-dev.md。
 */
import { db, getSetting } from '../../../db.js';
import { AI_TOOL_REGISTRY } from '../../ai-tools/service.js';

export { AI_TOOL_REGISTRY };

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

export const PROFILE_KEYS = new Set(MCP_PROFILE_DEFS.map((item) => item.key));
export const CATEGORY_PREF_PREFIX = 'category:';

export function nowIso() {
  return new Date().toISOString();
}

export function profileAllows(profileKey, tool) {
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
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const insertTool = db.prepare(
    `INSERT OR IGNORE INTO mcp_profile_tools (profile_key, tool_name, enabled) VALUES (?, ?, 1)`,
  );
  for (const definition of MCP_PROFILE_DEFS) {
    insertProfile.run(
      definition.key,
      definition.name,
      definition.description,
      definition.readonly ? 1 : 0,
      timestamp,
      timestamp,
    );
    for (const tool of AI_TOOL_REGISTRY) {
      if (profileAllows(definition.key, tool)) insertTool.run(definition.key, tool.name);
    }
  }
}

export function profileToolNames(profileKey) {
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

export function toolDefaultEnabled(tool) {
  return tool.defaultEnabled !== false;
}

export function getCategoryPrefs() {
  const map = new Map();
  for (const row of db
    .prepare(
      "SELECT tool_name, enabled FROM mcp_tool_prefs WHERE server_id = ? AND tool_name LIKE 'category:%'",
    )
    .all(BUILTIN_SERVER_ID)) {
    map.set(row.tool_name.slice(CATEGORY_PREF_PREFIX.length), Boolean(row.enabled));
  }
  return map;
}

function categoryEnabled(category, categories) {
  if (categories.has(category)) return categories.get(category);
  return category !== 'admin';
}

export function isToolEnabled(tool, prefs, categories) {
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
      (!scope || scope.has(tool.name)),
  );
}

/** 26 总工具 / 可暴露 22 / readonly 12 / 当前可用 21（依赖可用时由代码派生）。 */
export function builtinToolStats() {
  const total = AI_TOOL_REGISTRY.length;
  const exposed = AI_TOOL_REGISTRY.filter(
    (tool) => tool.mcpExposed && tool.risk !== 'write',
  ).length;
  const readonly = AI_TOOL_REGISTRY.filter(
    (tool) => tool.mcpExposed && tool.risk === 'read',
  ).length;
  const available = getEffectiveTools({ profile: 'full' }).length;
  return { total, exposed, readonly, available };
}

export function lastToolUseMap() {
  const map = new Map();
  try {
    const rows = db
      .prepare(
        `SELECT json_extract(detail, '$.tool') AS tool, MAX(created_at) AS usedAt
           FROM audit_logs
          WHERE action = 'mcp.call'
          GROUP BY tool`,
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

export function toolPermission(tool) {
  if (tool.name.startsWith('propose_')) return 'propose';
  if (tool.category === 'admin') return 'admin';
  return 'read';
}

export const TOOL_RISK_LEVELS = { read: 'low', network: 'medium', write: 'high' };
export const TOOL_RISK_NOTES = {
  low: '只读取本地数据，不访问外部网络。',
  medium: '会访问外部网络；已做 SSRF 拦截、重定向逐跳校验和结果截断。',
  high: '会修改数据；P0 不通过 MCP 暴露，只能在网页 AI 中生成提案。',
};
