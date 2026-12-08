/* B5b MCP servers/export/public-url handler 实现（13 操作，路由定义在 b5b-mcp-servers-routes.js）。 */
import { HttpError } from '../../../infra/errors.js';
import { paginationOf, readPagination } from '../../../modules/b3b/pagination.js';
import {
  adminUsername,
  audit,
  filterAuditDetail,
  publicInfoFor,
  sendCreated,
  sendData,
  sendList,
  sendNoContent,
  writeAudit,
} from './b5b-mcp-route-utils.js';
import { denyPatQueryFlag, denyPatRequest } from './pat-cookie-only.js';

function slice(items, query) {
  const { page, pageSize, offset } = readPagination(query || {});
  return {
    page: items.slice(offset, offset + pageSize),
    pagination: paginationOf({ page, pageSize, total: items.length }),
  };
}

function builtinLocked() {
  return new HttpError(400, '内置 MCP 只允许修改 enabled', { code: 'builtin_locked' });
}

export async function assertBuiltinBody(request) {
  if (String(request.params.id) !== '0') return;
  const body = request.body;
  const keys = body && typeof body === 'object' ? Object.keys(body) : [];
  if (!keys.length || keys.some((key) => key !== 'enabled')) throw builtinLocked();
  if (typeof body.enabled !== 'boolean') {
    throw new HttpError(422, '请求参数校验未通过', {
      code: 'validation_failed',
      fieldErrors: [{ path: 'body.enabled', message: '必须是布尔值' }],
    });
  }
}

export async function handleListServers(context, request, reply) {
  const info = publicInfoFor(context, request);
  const resources = context.b5b.admin.repo
    .listResourceRows()
    .map((row) => context.b5b.admin.resources.serialize(row, info));
  const builtin = context.b5b.admin.builtinConfig.builtinMcpServerItem(info);
  // 01 §3：data 只含外部项，内置项放 meta.builtin（不再双份）。
  const page = slice(resources, request.query);
  return sendList(reply, page.page, page.pagination, {
    ...info,
    builtin,
    builtinCount: 1,
    serverCount: resources.length,
  });
}

export async function handleCreateServer(context, request, reply) {
  const info = publicInfoFor(context, request);
  const server = context.b5b.admin.resources.create(request.body || {}, info);
  await audit(context, request, 'mcp.create', {
    targetType: 'mcp',
    targetId: server.id,
    targetName: server.name,
    detail: {
      transport: server.transport,
      directEnabled: server.directEnabled,
      envCount: server.envCount,
      headerCount: server.headerCount,
    },
  });
  return sendCreated(reply, request, `/api/v1/mcp/servers/${server.id}`, { server });
}

export async function handleGetServer(context, request, reply) {
  const info = publicInfoFor(context, request);
  const id = Number(request.params.id);
  if (id === 0) {
    return sendData(reply, { server: context.b5b.admin.builtinConfig.builtinMcpServerItem(info) });
  }
  const row = context.b5b.admin.repo.getResourceRow(id);
  if (!row) throw new HttpError(404, 'MCP 服务器不存在', { code: 'not_found' });
  return sendData(reply, { server: context.b5b.admin.resources.serialize(row, info) });
}

export async function handleUpdateServer(context, request, reply) {
  const info = publicInfoFor(context, request);
  const id = Number(request.params.id);
  if (id === 0) {
    const enabled = context.b5b.admin.builtinConfig.setMcpBuiltinEnabled(request.body.enabled);
    if (enabled) context.b5b.gateway.broadcastToolsChanged('resource', 0);
    else context.b5b.gateway.closeForEndpoint('resource', 0, 'server_disabled');
    await audit(context, request, 'mcp.builtin_toggle', {
      targetType: 'mcp',
      targetId: 0,
      targetName: 'subdeck',
      detail: { enabled },
    });
    return sendData(reply, {
      server: context.b5b.admin.builtinConfig.builtinMcpServerItem(info),
    });
  }
  const server = context.b5b.admin.resources.update(id, request.body || {}, info);
  if (server.enabled && server.directEnabled) {
    context.b5b.gateway.broadcastToolsChanged('resource', id);
  } else {
    context.b5b.gateway.closeForEndpoint('resource', id, 'endpoint_disabled');
  }
  await audit(context, request, 'mcp.update', {
    targetType: 'mcp',
    targetId: server.id,
    targetName: server.name,
    detail: {
      transport: server.transport,
      enabled: server.enabled,
      directEnabled: server.directEnabled,
      envCount: server.envCount,
      headerCount: server.headerCount,
    },
  });
  return sendData(reply, { server });
}

export async function handleDeleteServer(context, request, reply) {
  const id = Number(request.params.id);
  if (id === 0) throw builtinLocked();
  const existing = context.b5b.admin.repo.getResourceRow(id);
  if (!existing) throw new HttpError(404, 'MCP 服务器不存在', { code: 'not_found' });
  const result = context.b5b.admin.resources.remove(id);
  context.b5b.gateway.closeForEndpoint('resource', id, 'endpoint_deleted');
  for (const tokenId of result.tokenIds || []) {
    context.b5b.gateway.closeForToken(tokenId, 'token_revoked');
  }
  await audit(context, request, 'mcp.delete', {
    targetType: 'mcp',
    targetId: id,
    targetName: existing.name,
    detail: { transport: existing.transport, revokedTokens: (result.tokenIds || []).length },
  });
  return sendNoContent(reply);
}

export async function handleCheckServer(context, request, reply) {
  const id = Number(request.params.id);
  if (id === 0) {
    const result = context.b5b.admin.builtinConfig.builtinCheckPayload(
      publicInfoFor(context, request),
    );
    await audit(context, request, 'mcp.check', {
      targetType: 'mcp',
      targetId: 0,
      targetName: 'subdeck',
      detail: { status: result.result.status, toolCount: result.result.toolCount },
    });
    return sendData(reply, result);
  }
  const result = await context.b5b.admin.checks.checkResource(id);
  result.server = context.b5b.admin.resources.serialize(
    context.b5b.admin.repo.getResourceRow(id),
    publicInfoFor(context, request),
  );
  context.b5b.gateway.broadcastToolsChanged('resource', id);
  await audit(context, request, 'mcp.check', {
    targetType: 'mcp',
    targetId: id,
    targetName: result.server?.name || '',
    detail: {
      status: result.result.status,
      toolCount: result.result.toolCount,
      errorCode: result.result.errorCode,
    },
  });
  return sendData(reply, result);
}

export async function handleTestCall(context, request, reply) {
  const id = Number(request.params.id);
  if (id === 0) {
    throw new HttpError(400, '内置端点不支持试调用', { code: 'builtin_not_supported' });
  }
  const username = await adminUsername(context);
  const result = await context.b5b.admin.testCall.run(id, request.body || {}, (payload) => {
    writeAudit(
      context,
      request,
      'mcp.test_call',
      {
        targetType: 'mcp',
        ...payload,
        detail: filterAuditDetail('mcp.test_call', payload?.detail),
      },
      username,
    );
  });
  return sendData(reply, result);
}

export async function handleGetServerTools(context, request, reply) {
  // S-09：PAT 403 先于任何 ensureResourceTools/上游请求；Cookie 会话不变。
  await denyPatRequest(context, request);
  const id = Number(request.params.id);
  const admin = context.b5b.admin;
  if (id === 0) {
    const info = publicInfoFor(context, request);
    const config = admin.builtinConfig.getMcpToolConfigForClient();
    return sendData(reply, {
      ...config,
      ...info,
      server: admin.builtinConfig.builtinMcpServerItem(info),
      toolCount: config.totalToolCount,
      enabledCount: config.tools.filter((tool) => tool.enabled).length,
      cachedAt: '',
      lastError: '',
    });
  }
  const info = publicInfoFor(context, request);
  const config = await admin.tools.getResourceToolsConfig(id);
  config.server = admin.resources.serialize(admin.repo.getResourceRow(id), info);
  return sendData(reply, config);
}

export async function handleUpdateServerTools(context, request, reply) {
  // S-09：PAT 403 先于 getResourceToolsConfig 刷新与工具开关写入。
  await denyPatRequest(context, request);
  const id = Number(request.params.id);
  const admin = context.b5b.admin;
  const info = publicInfoFor(context, request);
  if (id === 0) {
    const result = admin.builtinConfig.updateMcpToolPrefs(request.body || {});
    result.listChangedSent = context.b5b.gateway.broadcastToolsChanged('resource', 0) > 0;
    result.config = admin.builtinConfig.getMcpToolConfigForClient();
    await audit(context, request, 'mcp.tools_update', {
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
    return sendData(reply, result);
  }
  await admin.tools.getResourceToolsConfig(id);
  const result = admin.tools.saveResourceToolPrefs(id, request.body || {});
  result.config = await admin.tools.getResourceToolsConfig(id);
  result.config.server = admin.resources.serialize(admin.repo.getResourceRow(id), info);
  result.listChangedSent = context.b5b.gateway.broadcastToolsChanged('resource', id) > 0;
  await audit(context, request, 'mcp.tools_update', {
    targetType: 'mcp',
    targetId: id,
    targetName: result.config.server?.name || '',
    detail: {
      changed: result.changed,
      tools: result.tools,
      listChangedSent: result.listChangedSent,
    },
  });
  return sendData(reply, result);
}

export async function handleListServerTokens(context, request, reply) {
  const id = Number(request.params.id);
  const admin = context.b5b.admin;
  if (id !== 0) admin.resources.assertExists(id);
  const items = admin.tokens.list({ endpointType: 'resource', endpointId: id });
  const page = slice(items, request.query);
  return sendList(reply, page.page, page.pagination, {
    summary: admin.tokens.summaryFor({ endpointType: 'resource', endpointId: id }),
    endpointType: 'resource',
    endpointId: id,
    profiles: admin.builtin.listProfiles(),
  });
}

export async function handleCreateServerToken(context, request, reply) {
  const id = Number(request.params.id);
  const admin = context.b5b.admin;
  if (id !== 0) admin.resources.assertExists(id);
  const result = admin.tokens.create(request.body || {}, {
    endpointType: 'resource',
    endpointId: id,
    validateToolScope: (toolScope) =>
      admin.tokenScope.assert({ endpointType: 'resource', endpointId: id, toolScope }),
  });
  await audit(context, request, 'mcp.token_create', {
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
  return sendCreated(reply, request, `/api/v1/mcp/tokens/${result.item.id}`, result);
}

export async function handleExport(context, request, reply) {
  // MCP 上游 env/header 是已存凭据：PAT 不允许 plaintext=true 明文导出；非明文占位导出保留。
  await denyPatQueryFlag(context, request, 'plaintext');
  const query = request.query || {};
  const info = publicInfoFor(context, request);
  const result = context.b5b.admin.exporter.exportMcpConfig({
    target: query.target || '',
    id: query.id,
    format: query.format || 'claude',
    plaintext: query.plaintext === true,
    confirm: query.confirm === true,
    publicInfo: info,
  });
  reply.header('Cache-Control', 'no-store').type('application/json; charset=utf-8');
  if (result.plaintext) {
    reply.header('Pragma', 'no-cache');
    reply.header('Expires', '0');
  }
  await audit(context, request, 'mcp.export', {
    targetType: 'mcp',
    targetId: result.id,
    targetName: result.target,
    detail: {
      target: query.target || '',
      id: query.id ?? '',
      format: result.format,
      plaintext: result.plaintext,
      servers: result.serverCount,
      baseUrlSource: result.urlSource,
    },
  });
  return reply.code(200).send({ data: result });
}

export function handlePublicUrl(context, request, reply) {
  return sendData(reply, publicInfoFor(context, request));
}
