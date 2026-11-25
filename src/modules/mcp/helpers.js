import { HttpError } from '../../errors.js';
import { builtinMcpServerItem, getEffectiveTools } from '../../mcp-server.js';

/*
 * MCP 管理端 handler 专属 helper（P4 从 server.js 迁入）。
 *
 * 只做参数解析与响应形状拼装，不直接访问数据库/网络；公共地址由
 * server.js 的 mcpPublicInfo(req) 注入，避免模块反向依赖入口。
 */
/** MCP 管理端 handler 绑定：注入 deps 并保留 (req, res, options) 形参（S6-Opt-5 D12）。 */
export function bindHandler(deps) {
  return (handler) => (req, res, options) => handler(deps, req, res, options);
}

export function parseMcpId(raw, label = 'MCP 服务器') {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, `${label} ID 无效`);
  return id;
}

export function parseEndpointId(raw, label = '端点') {
  const id = Number(raw);
  if (!Number.isInteger(id) || id < 0) throw new HttpError(400, `${label} ID 无效`);
  return id;
}

export function mcpListPayload(items, publicInfo, extra = {}) {
  return {
    items,
    ...publicInfo,
    ...extra,
  };
}

export function builtinCheckPayload(publicInfo) {
  const server = builtinMcpServerItem(publicInfo);
  return {
    server,
    result: {
      status: server.enabled ? 'on' : 'off',
      httpStatus: 200,
      toolCount: server.availableToolCount,
      error: '',
      errorCode: '',
      durationMs: 0,
      checkedAt: new Date().toISOString(),
    },
  };
}

export function auditExportTarget(query) {
  if (!query) return {};
  return {
    target: query.get('target') || '',
    id: query.get('id') || '',
  };
}

export function toolPreviewPayload(profile) {
  const tools = getEffectiveTools({ profile });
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
