import { HttpError } from '../../errors.js';
import { recordAuditLog } from '../../logs.js';
import {
  createMcpServer,
  deleteMcpServer,
  getMcpResource,
  getResourceToolsConfig,
  listMcpResources,
  saveResourceToolPrefs,
  updateMcpServer,
} from '../../mcp.js';
import { checkMcpServer } from './check.js';
import { assertMcpTokenToolScope } from './token-scope.js';
import {
  builtinMcpServerItem,
  getMcpToolConfigForClient,
  listMcpProfiles,
  setMcpBuiltinEnabled,
  updateMcpToolPrefs,
} from '../../mcp-server.js';
import { createMcpToken, getMcpTokenSummary, listMcpTokens } from '../../mcp-tokens.js';
import {
  broadcastToolsChanged,
  closeMcpStreamsForEndpoint,
  closeMcpStreamsForToken,
} from '../../mcp-gateway.js';
import { builtinCheckPayload, mcpListPayload, parseEndpointId, parseMcpId } from './helpers.js';

/*
 * MCP 资源层 handler（11 条路由，含公开地址与内置服务特例）。
 *
 * 只做参数解析、审计与响应编排；持久化、健康检查、工具缓存与 Token
 * 领域逻辑全部复用根级 src/mcp*.js。内置 id=0 的虚拟服务分支、错误文案、
 * 审计 detail 与迁移前逐字一致。handler 为顶层函数，deps 由工厂绑定。
 */
export function createMcpServerHandlers(deps) {
  const bind = (handler) => (req, res, options) => handler(deps, req, res, options);
  return {
    handleListMcpServers: bind(handleListMcpServers),
    handleGetMcpServer: bind(handleGetMcpServer),
    handleCreateMcpServer: bind(handleCreateMcpServer),
    handleUpdateMcpServer: bind(handleUpdateMcpServer),
    handleDeleteMcpServer: bind(handleDeleteMcpServer),
    handleCheckMcpServer: bind(handleCheckMcpServer),
    handleGetMcpServerTools: bind(handleGetMcpServerTools),
    handleUpdateMcpServerTools: bind(handleUpdateMcpServerTools),
    handleListMcpServerTokens: bind(handleListMcpServerTokens),
    handleCreateMcpServerToken: bind(handleCreateMcpServerToken),
    handleMcpPublicUrl: bind(handleMcpPublicUrl),
  };
}

async function handleListMcpServers({ sendJson, mcpPublicInfo }, req, res) {
  const info = mcpPublicInfo(req);
  const external = listMcpResources(info);
  const builtin = builtinMcpServerItem(info);
  sendJson(
    res,
    200,
    mcpListPayload([builtin, ...external], info, {
      builtin,
      builtinCount: 1,
      serverCount: external.length + 1,
    }),
  );
}

async function handleGetMcpServer({ sendJson, mcpPublicInfo }, req, res, { params }) {
  const rawId = Number(params[0]);
  if (rawId === 0) {
    sendJson(res, 200, { server: builtinMcpServerItem(mcpPublicInfo(req)) });
    return;
  }
  const id = parseMcpId(params[0]);
  const server = getMcpResource(id, mcpPublicInfo(req));
  if (!server) throw new HttpError(404, 'MCP 服务器不存在');
  sendJson(res, 200, { server });
}

async function handleCreateMcpServer({ sendJson, readJson, audit, mcpPublicInfo }, req, res) {
  const body = await readJson(req);
  const server = createMcpServer(body);
  const item = getMcpResource(server.id, mcpPublicInfo(req));
  audit(req, 'mcp.create', {
    targetType: 'mcp',
    targetId: server.id,
    targetName: server.name,
    detail: {
      transport: server.transport,
      host: server.host,
      directEnabled: server.directEnabled,
    },
  });
  sendJson(res, 201, { server: item });
}

async function handleUpdateMcpServer(ctx, req, res, { params }) {
  const rawId = Number(params[0]);
  if (rawId === 0) {
    await updateBuiltinServer(ctx, req, res);
    return;
  }
  const { sendJson, readJson, audit, mcpPublicInfo } = ctx;
  const id = parseMcpId(params[0]);
  const body = await readJson(req);
  const server = updateMcpServer(id, body);
  if (server.enabled && server.directEnabled) {
    broadcastToolsChanged('resource', id);
  } else {
    closeMcpStreamsForEndpoint('resource', id, 'endpoint_disabled');
  }
  audit(req, 'mcp.update', {
    targetType: 'mcp',
    targetId: server.id,
    targetName: server.name,
    detail: {
      transport: server.transport,
      host: server.host,
      enabled: server.enabled,
      directEnabled: server.directEnabled,
      envCount: server.envCount,
      headerCount: server.headerCount,
    },
  });
  sendJson(res, 200, { server: getMcpResource(id, mcpPublicInfo(req)) });
}

/** 内置 id=0 只接受 {enabled}，审计走 recordAuditLog（不含 ip/ua，与基线一致）。 */
async function updateBuiltinServer({ sendJson, readJson, mcpPublicInfo }, req, res) {
  const body = await readJson(req);
  const keys = Object.keys(body || {});
  if (!keys.length || keys.some((key) => key !== 'enabled')) {
    throw new HttpError(400, '内置 MCP 只允许修改 enabled', { code: 'builtin_locked' });
  }
  const enabled = Boolean(body.enabled);
  setMcpBuiltinEnabled(enabled);
  if (enabled) {
    broadcastToolsChanged('resource', 0);
  } else {
    closeMcpStreamsForEndpoint('resource', 0, 'server_disabled');
  }
  recordAuditLog({
    action: 'mcp.builtin_toggle',
    targetType: 'mcp',
    targetId: 0,
    targetName: 'subdeck',
    detail: { enabled },
  });
  sendJson(res, 200, { server: builtinMcpServerItem(mcpPublicInfo(req)) });
}

async function handleDeleteMcpServer({ sendJson, audit }, req, res, { params }) {
  const rawId = Number(params[0]);
  if (rawId === 0) throw new HttpError(400, '内置 MCP 不能删除', { code: 'builtin_locked' });
  const id = parseMcpId(params[0]);
  const existing = getMcpResource(id);
  if (!existing) throw new HttpError(404, 'MCP 服务器不存在');
  const result = deleteMcpServer(id);
  closeMcpStreamsForEndpoint('resource', id, 'endpoint_deleted');
  for (const tokenId of result.tokenIds || []) {
    closeMcpStreamsForToken(tokenId, 'token_revoked');
  }
  audit(req, 'mcp.delete', {
    targetType: 'mcp',
    targetId: id,
    targetName: existing.name,
    detail: { transport: existing.transport, revokedTokens: (result.tokenIds || []).length },
  });
  sendJson(res, 200, { ok: true });
}

async function handleCheckMcpServer(ctx, req, res, { params }) {
  const rawId = Number(params[0]);
  if (rawId === 0) {
    checkBuiltinServer(ctx, req, res);
    return;
  }
  const { sendJson, audit, mcpPublicInfo } = ctx;
  const id = parseMcpId(params[0]);
  const result = await checkMcpServer(id);
  result.server = getMcpResource(id, mcpPublicInfo(req));
  broadcastToolsChanged('resource', id);
  audit(req, 'mcp.check', {
    targetType: 'mcp',
    targetId: id,
    targetName: result.server?.name || '',
    detail: {
      status: result.result.status,
      toolCount: result.result.toolCount,
      errorCode: result.result.errorCode,
    },
  });
  sendJson(res, 200, result);
}

function checkBuiltinServer({ sendJson, audit, mcpPublicInfo }, req, res) {
  const result = builtinCheckPayload(mcpPublicInfo(req));
  audit(req, 'mcp.check', {
    targetType: 'mcp',
    targetId: 0,
    targetName: 'subdeck',
    detail: { status: result.result.status, toolCount: result.result.toolCount },
  });
  sendJson(res, 200, result);
}

async function handleGetMcpServerTools({ sendJson, mcpPublicInfo }, req, res, { params }) {
  const rawId = Number(params[0]);
  if (rawId === 0) {
    sendBuiltinTools(sendJson, res, mcpPublicInfo(req));
    return;
  }
  const id = parseMcpId(params[0]);
  const config = await getResourceToolsConfig(id);
  config.server = getMcpResource(id, mcpPublicInfo(req));
  sendJson(res, 200, config);
}

function sendBuiltinTools(sendJson, res, info) {
  const config = getMcpToolConfigForClient();
  const server = builtinMcpServerItem(info);
  sendJson(res, 200, {
    ...config,
    server,
    toolCount: config.totalToolCount,
    enabledCount: config.tools.filter((tool) => tool.enabled).length,
    cachedAt: '',
    lastError: '',
  });
}

async function handleUpdateMcpServerTools(ctx, req, res, { params }) {
  const rawId = Number(params[0]);
  const body = await ctx.readJson(req);
  const result =
    rawId === 0
      ? updateBuiltinTools(ctx, req, body)
      : await updateResourceTools(ctx, req, params, body);
  ctx.sendJson(res, 200, result);
}

function updateBuiltinTools({ audit }, req, body) {
  const result = updateMcpToolPrefs(body);
  result.listChangedSent = broadcastToolsChanged('resource', 0) > 0;
  result.config = getMcpToolConfigForClient();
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
  return result;
}

async function updateResourceTools(ctx, req, params, body) {
  const { audit, mcpPublicInfo } = ctx;
  const id = parseMcpId(params[0]);
  await getResourceToolsConfig(id);
  const result = saveResourceToolPrefs(id, body);
  result.listChangedSent = broadcastToolsChanged('resource', id) > 0;
  result.config = await getResourceToolsConfig(id);
  result.config.server = getMcpResource(id, mcpPublicInfo(req));
  audit(req, 'mcp.tools_update', {
    targetType: 'mcp',
    targetId: id,
    targetName: result.config.server?.name || '',
    detail: {
      changed: result.changed,
      tools: result.tools,
      listChangedSent: result.listChangedSent,
    },
  });
  return result;
}

async function handleListMcpServerTokens({ sendJson }, req, res, { params }) {
  const id = parseEndpointId(params[0]);
  const items = listMcpTokens({ endpointType: 'resource', endpointId: id });
  sendJson(res, 200, {
    items,
    summary: getMcpTokenSummary(items),
    endpointType: 'resource',
    endpointId: id,
    profiles: listMcpProfiles(),
  });
}

async function handleCreateMcpServerToken({ sendJson, readJson, audit }, req, res, { params }) {
  const id = parseEndpointId(params[0]);
  if (id !== 0 && !getMcpResource(id)) throw new HttpError(404, 'MCP 服务器不存在');
  const body = await readJson(req);
  const result = createMcpToken(body, {
    endpointType: 'resource',
    endpointId: id,
    validateToolScope: (toolScope) =>
      assertMcpTokenToolScope({ endpointType: 'resource', endpointId: id, toolScope }),
  });
  audit(req, 'mcp.token_create', {
    targetType: 'mcp_token',
    targetId: result.item.id,
    targetName: result.item.name,
    detail: {
      endpointType: 'resource',
      endpointId: id,
      profile: result.item.profile,
      prefix: result.item.tokenPrefix,
      expiresAt: result.item.expiresAt,
      rateLimit: result.item.rateLimit,
    },
  });
  sendJson(res, 201, result);
}

async function handleMcpPublicUrl({ sendJson, mcpPublicInfo }, req, res) {
  sendJson(res, 200, mcpPublicInfo(req));
}
