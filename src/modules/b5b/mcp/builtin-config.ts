/*
 * B5b 内置 MCP 配置视图/写入（注入 db/builtin/clock）：
 * - 内置端点 id=0 虚拟，不落 mcp_servers；启停只改 settings `mcp_builtin_enabled`；
 * - 工具开关三种现有形态（prefs、category+enabled、tools+categories）保持不变；
 * - Profile ToolCount/预览/统计均由同一个 builtin 服务派生。
 * 服务工厂只组装 ctx，读写/派发函数在模块顶层复用。
 */
import { HttpError } from '../../../infra/errors.js';
import { TOOL_CATEGORIES, TOOL_CATEGORY_LABELS } from '../../../shared/tool-registry.js';

/** 分类名 → 显示名（TOOL_CATEGORIES 为 string[]，按字符串索引读取）。 */
const CATEGORY_LABELS: { [key: string]: string } = TOOL_CATEGORY_LABELS;
import { BUILTIN_SERVER_ID, MCP_SERVER_NAME } from './constants.js';
import { CATEGORY_PREF_PREFIX, PROFILE_KEYS } from './profiles.js';
import { builtinHealthView, builtinTokenView, builtinToolView } from './builtin-view.js';
import type { BuiltinService, McpToolLike } from './profiles.js';
import type { McpInputObject } from './normalize-validation.js';
import type { McpBuiltinTokenRow, McpRepository } from './repository.js';
import type { McpPublicInfo } from './serialize.js';

/** 内置配置服务上下文。 */
export interface BuiltinConfigContext {
  repo: McpRepository;
  builtin: BuiltinService;
  clock: () => number;
}

/** 内置工具配置行（派生视图）。 */
export interface BuiltinToolConfigRow {
  name: string;
  title: unknown;
  label: unknown;
  description: unknown;
  category: string;
  permission: string;
  risk: string;
  riskKind: string;
  riskNotes: string;
  scopes: unknown;
  mcpExposed: boolean;
  defaultEnabled: boolean;
  enabled: boolean;
  available: boolean;
  dependencyAvailable: boolean;
  unavailableReason: string;
  lastUsedAt: unknown;
  settingsHash: string;
}

/** 内置 Token 摘要项（只读，无 hash）。 */
export interface BuiltinTokenItem {
  id: number;
  name: string;
  endpointType: string;
  endpointId: number;
  tokenPrefix: string;
  prefix: string;
  profile: string;
  status: string;
}

/** 内置开关变更项（[tool_name 或 category:<name>, enabled]）。 */
export type BuiltinChange = [string, boolean];

function toolConfigRow(
  tool: McpToolLike,
  {
    prefs,
    categories,
    lastUsed,
    builtin,
  }: {
    prefs: Map<string, boolean>;
    categories: Map<string, boolean>;
    lastUsed: Map<string, unknown>;
    builtin: BuiltinService;
  },
): BuiltinToolConfigRow {
  const exposed = Boolean(tool.mcpExposed && tool.risk !== 'write');
  const dependency = builtin.toolDependencyStatus(tool);
  const permission = builtin.toolPermission(tool);
  const available = exposed && dependency.available;
  let unavailableReason = '';
  if (!exposed) unavailableReason = 'P0 不通过 MCP 暴露，仅 AI 工作台可用';
  else if (!dependency.available) unavailableReason = dependency.reason;
  return {
    name: tool.name,
    title: tool.title,
    label: tool.title,
    description: tool.description,
    category: tool.category,
    permission,
    risk: { read: 'low', network: 'medium', write: 'high' }[tool.risk] || 'low',
    riskKind: tool.risk,
    riskNotes:
      tool.risk === 'network'
        ? '会访问外部网络；已做 SSRF 拦截、重定向逐跳校验和结果截断。'
        : tool.risk === 'write'
          ? '会修改数据；P0 不通过 MCP 暴露，AI 工作台侧写能力走提案审批。'
          : '只读取本地数据，不访问外部网络。',
    scopes: tool.scopes,
    mcpExposed: exposed,
    defaultEnabled: exposed && tool.defaultEnabled !== false,
    enabled: exposed && builtin.isToolEnabled(tool, prefs, categories),
    available,
    dependencyAvailable: dependency.available,
    unavailableReason,
    lastUsedAt: lastUsed.get(tool.name) || '',
    settingsHash: '',
  };
}

function categoryRows(tools: BuiltinToolConfigRow[]) {
  return TOOL_CATEGORIES.map((category: string) => {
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
      name: CATEGORY_LABELS[category] || category,
      label: CATEGORY_LABELS[category] || category,
      description: category === 'admin' ? '管理/提案工具，P0 不通过 MCP 暴露' : '',
      defaultEnabled: category !== 'admin' && list.some((tool) => tool.defaultEnabled !== false),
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
}

// 内置 Token 摘要只读；调用方保证不会序列化 token_hash。
function builtinTokenItems(rows: McpBuiltinTokenRow[], now: number) {
  const items: BuiltinTokenItem[] = rows.map((row) => ({
    id: Number(row.id),
    name: row.name,
    endpointType: row.endpoint_type,
    endpointId: Number(row.endpoint_id),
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
  const summary: { [key: string]: number } = { active: 0, expired: 0, revoked: 0 };
  for (const item of items) summary[item.status] += 1;
  return { items, summary };
}

function getMcpBuiltinEnabled(ctx: BuiltinConfigContext) {
  return String(ctx.builtin.setting('mcp_builtin_enabled', '1')) !== '0';
}

function setMcpBuiltinEnabled(ctx: BuiltinConfigContext, enabled: unknown) {
  ctx.repo.upsertSetting('mcp_builtin_enabled', enabled ? '1' : '0');
  return getMcpBuiltinEnabled(ctx);
}

function getPublicBaseUrlSetting(ctx: BuiltinConfigContext) {
  return String(ctx.builtin.setting('public_base_url', '') || '').trim();
}

function toolsVersion(ctx: BuiltinConfigContext) {
  return Number(ctx.builtin.setting('mcp_tools_version', '1')) || 1;
}

function getMcpToolConfigForClient(ctx: BuiltinConfigContext) {
  const { builtin } = ctx;
  const prefs = builtin.getToolPrefs(BUILTIN_SERVER_ID);
  const categories = builtin.getCategoryPrefs();
  const lastUsed = builtin.lastToolUseMap();
  const tools = builtin.AI_TOOL_REGISTRY.map((tool) =>
    toolConfigRow(tool, { prefs, categories, lastUsed, builtin }),
  );
  const stats = builtin.builtinToolStats();
  return {
    tools,
    categories: categoryRows(tools),
    profiles: builtin.listProfiles(),
    effectiveCount: builtin.getEffectiveTools({ profile: 'full' }).length,
    totalToolCount: stats.total,
    exposedToolCount: stats.exposed,
    readonlyToolCount: stats.readonly,
    availableToolCount: stats.available,
    toolsVersion: toolsVersion(ctx),
    version: toolsVersion(ctx),
    notice:
      'MCP 只暴露非写工具；propose_* 与管理写工具不会出现在 tools/list。AI 工作台不受此开关影响。',
  };
}

function builtinMcpServerItem(
  ctx: BuiltinConfigContext,
  publicInfo: McpPublicInfo = {},
): { [key: string]: unknown } {
  const { repo, builtin } = ctx;
  const baseUrl = publicInfo.baseUrl || '';
  const enabled = getMcpBuiltinEnabled(ctx);
  const stats = builtin.builtinToolStats();
  const rows = repo.db
    .prepare("SELECT * FROM mcp_tokens WHERE endpoint_type = 'resource' AND endpoint_id = 0")
    .all() as McpBuiltinTokenRow[];
  const { items, summary } = builtinTokenItems(rows, Number(ctx.clock()));
  const path = '/mcp/s/subdeck';
  // toolCount 由 builtinToolView 覆盖（索引类型展开，键序与单字面量一致）。
  return {
    id: BUILTIN_SERVER_ID,
    name: MCP_SERVER_NAME,
    slug: 'subdeck',
    builtin: true,
    locked: true,
    transport: 'http',
    command: '',
    args: [],
    // 内置项也走 MCP_SERVER_VIEW 序列化：补充非敏感空 host/path，避免 fast-json-stringify 500。
    host: '',
    path,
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
    envCount: 0,
    headerCount: 0,
    enabled,
    directEnabled: true,
    hasConfig: true,
    timeout: 30,
    lastCheckStatus: enabled ? 'on' : 'unknown',
    lastCheckAt: '',
    lastError: '',
    lastErrorCode: '',
    toolCount: stats.available,
    toolCacheAt: '',
    status: enabled ? 'enabled' : 'disabled',
    ...builtinToolView(stats),
    ...builtinTokenView(items, summary),
    health: builtinHealthView(enabled, stats),
    toolsVersion: toolsVersion(ctx),
    lastUsedAt: '',
    createdAt: '',
    updatedAt: '',
    notice: '内置 MCP 固定置顶，只能启停；名称、地址与传输方式不可修改。',
  };
}

function collectBuiltinChanges(
  ctx: BuiltinConfigContext,
  input: McpInputObject | null,
): BuiltinChange[] {
  const { builtin } = ctx;
  const source: McpInputObject = input && typeof input === 'object' ? input : {};
  const prefs = source.prefs && typeof source.prefs === 'object' ? source.prefs : null;
  const category = typeof source.category === 'string' ? source.category : '';
  const toolDraft = source.tools && typeof source.tools === 'object' ? source.tools : null;
  const categoryDraft =
    source.categories && typeof source.categories === 'object' ? source.categories : null;
  const known = new Map<string, McpToolLike>(
    builtin.AI_TOOL_REGISTRY.map((tool): [string, McpToolLike] => [tool.name, tool]),
  );
  const changes: BuiltinChange[] = [];
  const unknown = (name: unknown) =>
    new HttpError(400, `未知工具：${name}`, {
      code: 'unknown_tool',
      details: { tool: String(name) },
    });
  if (prefs) {
    for (const [name, enabled] of Object.entries(prefs)) {
      const tool = known.get(name);
      if (!tool || !tool.mcpExposed || tool.risk === 'write') throw unknown(name);
      changes.push([name, enabled === true]);
    }
  } else if (category) {
    if (!TOOL_CATEGORIES.includes(category)) {
      throw new HttpError(400, '未知工具分类', { code: 'unknown_category' });
    }
    for (const tool of known.values()) {
      if (tool.category === category) changes.push([tool.name, source.enabled === true]);
    }
  } else if (toolDraft || categoryDraft) {
    for (const [key, value] of Object.entries(categoryDraft || {})) {
      if (!TOOL_CATEGORIES.includes(key)) {
        throw new HttpError(400, `未知工具分类：${key}`, { code: 'unknown_category' });
      }
      changes.push([`${CATEGORY_PREF_PREFIX}${key}`, value === true]);
    }
    for (const [name, value] of Object.entries(toolDraft || {})) {
      const tool = known.get(name);
      if (!tool || !tool.mcpExposed || tool.risk === 'write') throw unknown(name);
      changes.push([name, value === true]);
    }
  } else {
    throw new HttpError(400, '缺少工具开关', { code: 'invalid_params' });
  }
  return changes;
}

function applyBuiltinChanges(ctx: BuiltinConfigContext, changes: BuiltinChange[]) {
  const { repo, builtin } = ctx;
  const timestamp = new Date(Number(ctx.clock())).toISOString();
  const upsert = repo.db.prepare(
    `INSERT INTO mcp_tool_prefs (server_id, tool_name, enabled, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(server_id, tool_name) DO UPDATE SET
       enabled = excluded.enabled, updated_at = excluded.updated_at`,
  );
  const upserted = new Set<string>();
  for (const [key, enabled] of changes) {
    upsert.run(BUILTIN_SERVER_ID, key, enabled ? 1 : 0, timestamp);
    upserted.add(key);
  }
  const changedTools = [...upserted].filter((key) => !key.startsWith(CATEGORY_PREF_PREFIX));
  const changedCategories = [...upserted]
    .filter((key) => key.startsWith(CATEGORY_PREF_PREFIX))
    .map((key) => key.slice(CATEGORY_PREF_PREFIX.length));
  const version = (Number(builtin.setting('mcp_tools_version', '1')) || 1) + 1;
  repo.upsertSetting('mcp_tools_version', String(version));
  const impacted = new Set(changedTools);
  for (const key of changedCategories) {
    for (const tool of builtin.AI_TOOL_REGISTRY) {
      if (tool.category === key && tool.mcpExposed && tool.risk !== 'write') {
        impacted.add(tool.name);
      }
    }
  }
  return {
    upserted,
    changedTools,
    changedCategories,
    affectedTokens: builtin.activeBuiltinTokenCount(impacted),
    version,
  };
}

function updateMcpToolPrefs(ctx: BuiltinConfigContext, input: McpInputObject = {}) {
  const changes = collectBuiltinChanges(ctx, input);
  if (!changes.length) {
    throw new HttpError(400, '没有可更新的工具', { code: 'invalid_params' });
  }
  const result = applyBuiltinChanges(ctx, changes);
  return {
    changed: result.upserted.size,
    tools: result.changedTools,
    categories: result.changedCategories,
    affectedTokens: result.affectedTokens,
    version: result.version,
    effectiveCount: ctx.builtin.getEffectiveTools({ profile: 'full' }).length,
    listChangedSent: false,
  };
}

function resetMcpToolPrefs(ctx: BuiltinConfigContext) {
  ctx.repo.deleteResourceToolPrefs(BUILTIN_SERVER_ID);
  const version = (Number(ctx.builtin.setting('mcp_tools_version', '1')) || 1) + 1;
  ctx.repo.upsertSetting('mcp_tools_version', String(version));
  return {
    changed: true,
    version,
    effectiveCount: ctx.builtin.getEffectiveTools({ profile: 'full' }).length,
    listChangedSent: false,
  };
}

function toolPreviewPayload(
  ctx: BuiltinConfigContext,
  profile: unknown = 'readonly',
  toolScope: unknown = undefined,
) {
  if (!PROFILE_KEYS.has(String(profile || ''))) {
    throw new HttpError(400, '未知 Profile', {
      code: 'invalid_profile',
      fieldErrors: [{ path: 'query.profile', message: '未知 Profile' }],
    });
  }
  const tools = ctx.builtin.getEffectiveTools({ profile, toolScope });
  return {
    profile,
    scope: 'read',
    count: tools.length,
    toolCount: tools.length,
    tools: tools.map((tool) => ({
      name: tool.name,
      title: tool.title,
      label: tool.title,
      category: tool.category,
      permission: 'read',
      risk: tool.risk,
    })),
    notice:
      '实际可见工具 = 全局分类开 AND 全局工具开 AND Profile 允许 AND Scope 允许 AND 依赖可用。',
  };
}

function builtinCheckPayload(
  ctx: BuiltinConfigContext,
  publicInfo?: McpPublicInfo,
): { [key: string]: unknown } {
  const server = builtinMcpServerItem(ctx, publicInfo);
  return {
    server,
    result: {
      status: server.enabled ? 'on' : 'off',
      httpStatus: 200,
      toolCount: server.availableToolCount,
      error: '',
      errorCode: '',
      durationMs: 0,
      checkedAt: new Date(Number(ctx.clock())).toISOString(),
      diff: null,
    },
  };
}

export function createBuiltinConfigService({
  repo,
  builtin,
  clock = Date.now,
}: {
  repo?: McpRepository;
  builtin?: BuiltinService;
  clock?: () => number;
} = {}) {
  if (!repo || !builtin) throw new Error('createBuiltinConfigService 需要 repo 与 builtin');
  const ctx: BuiltinConfigContext = { repo, builtin, clock };
  return {
    getMcpBuiltinEnabled: () => getMcpBuiltinEnabled(ctx),
    setMcpBuiltinEnabled: (enabled: unknown) => setMcpBuiltinEnabled(ctx, enabled),
    getPublicBaseUrlSetting: () => getPublicBaseUrlSetting(ctx),
    getMcpToolConfigForClient: () => getMcpToolConfigForClient(ctx),
    builtinMcpServerItem: (publicInfo?: McpPublicInfo) => builtinMcpServerItem(ctx, publicInfo),
    updateMcpToolPrefs: (input?: McpInputObject) => updateMcpToolPrefs(ctx, input),
    resetMcpToolPrefs: () => resetMcpToolPrefs(ctx),
    toolPreviewPayload: (profile?: unknown, toolScope?: unknown) =>
      toolPreviewPayload(ctx, profile, toolScope),
    builtinCheckPayload: (publicInfo?: McpPublicInfo) => builtinCheckPayload(ctx, publicInfo),
  };
}

/** 内置配置服务类型（由工厂推断；跨文件 `import type` 使用）。 */
export type BuiltinConfigService = ReturnType<typeof createBuiltinConfigService>;
