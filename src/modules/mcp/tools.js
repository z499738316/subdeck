import { HttpError } from '../../errors.js';
import {
  builtinMcpServerItem,
  getMcpToolConfigForClient,
  listMcpProfiles,
  resetMcpToolPrefs,
  updateMcpToolPrefs,
} from '../../mcp-server.js';
import { listMcpTokens } from '../../mcp-tokens.js';
import { broadcastToolsChanged } from '../../mcp-gateway.js';
import { toolPreviewPayload } from './helpers.js';

/*
 * 内置 MCP 工具 / Profile / 预览 handler（6 条路由）。
 *
 * 工具名单、分类、Profile 与默认开关全部由 src/tool-registry.js 与
 * src/mcp-server.js 派生；模块只做响应拼装和审计，不复制工具定义。
 */
export function createMcpToolHandlers(deps) {
  const bind = (handler) => (req, res, options) => handler(deps, req, res, options);
  return {
    handleGetMcpTools: bind(handleGetMcpTools),
    handleUpdateMcpTools: bind(handleUpdateMcpTools),
    handleResetMcpTools: bind(handleResetMcpTools),
    handleListMcpProfiles: bind(handleListMcpProfiles),
    handleMcpPreview: bind(handleMcpPreview),
    handleMcpTokenTools: bind(handleMcpTokenTools),
  };
}

async function handleGetMcpTools({ sendJson, mcpPublicInfo }, req, res) {
  const config = getMcpToolConfigForClient();
  sendJson(res, 200, {
    ...config,
    ...mcpPublicInfo(req),
    server: builtinMcpServerItem(mcpPublicInfo(req)),
  });
}

async function handleUpdateMcpTools({ sendJson, readJson, audit }, req, res) {
  const body = await readJson(req);
  const result = updateMcpToolPrefs(body);
  result.listChangedSent = broadcastToolsChanged('resource', 0) > 0;
  audit(req, 'mcp.tools_update', {
    targetType: 'mcp',
    targetId: 0,
    targetName: 'subdeck',
    detail: {
      changed: result.changed,
      categories: result.categories,
      tools: result.tools,
      affectedTokens: result.affectedTokens,
      version: result.version,
      listChangedSent: result.listChangedSent,
    },
  });
  sendJson(res, 200, result);
}

async function handleResetMcpTools({ sendJson, audit }, req, res) {
  const result = resetMcpToolPrefs();
  result.listChangedSent = broadcastToolsChanged('resource', 0) > 0;
  audit(req, 'mcp.tools_update', {
    targetType: 'mcp',
    targetId: 0,
    targetName: 'subdeck',
    detail: { reset: true, version: result.version, listChangedSent: result.listChangedSent },
  });
  sendJson(res, 200, { ...result, config: getMcpToolConfigForClient() });
}

async function handleListMcpProfiles({ sendJson }, req, res) {
  sendJson(res, 200, { profiles: listMcpProfiles() });
}

async function handleMcpPreview({ sendJson }, req, res, { query }) {
  const profile = String(query?.get('profile') || 'readonly');
  const profiles = new Set(listMcpProfiles().map((item) => item.key));
  if (!profiles.has(profile)) throw new HttpError(400, '未知 Profile');
  sendJson(res, 200, toolPreviewPayload(profile));
}

async function handleMcpTokenTools({ sendJson }, req, res, { params }) {
  const id = Number(params[0]);
  const token = listMcpTokens().find((item) => item.id === id);
  if (!token) throw new HttpError(404, 'Token 不存在');
  sendJson(res, 200, {
    ...toolPreviewPayload(token.profile),
    token: {
      id: token.id,
      name: token.name,
      tokenPrefix: token.tokenPrefix,
      prefix: token.tokenPrefix,
      endpointType: token.endpointType,
      endpointId: token.endpointId,
    },
  });
}
