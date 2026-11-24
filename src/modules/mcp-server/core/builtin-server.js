// 内置 MCP 虚拟服务器条目与工具状态（S6-6b-1 自 src/mcp-server.js 搬入）。
// builtinMcpServerItem 按原求值顺序/返回键序分段（71 → 令牌视图 helper + 组装）。
import { db, getSetting } from '../../../db.js';
import { MCP_SERVER_NAME } from './constants.js';
import {
  AI_TOOL_REGISTRY,
  BUILTIN_SERVER_ID,
  builtinToolDisabledReason,
  builtinToolStats,
  getCategoryPrefs,
  getToolPrefs,
} from './shared-deps.js';
import { getMcpBuiltinEnabled } from './tool-prefs.js';

function builtinTokenItems(tokens, now) {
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
  return { items, summary };
}

export function builtinMcpServerItem(publicInfo = {}) {
  const baseUrl = publicInfo.baseUrl || '';
  const enabled = getMcpBuiltinEnabled();
  const stats = builtinToolStats();
  const tokens = db
    .prepare("SELECT * FROM mcp_tokens WHERE endpoint_type = 'resource' AND endpoint_id = 0")
    .all();
  const { items, summary } = builtinTokenItems(tokens, Date.now());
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
