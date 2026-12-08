/* B5b MCP aggregations handler 实现（14 操作，路由定义在 b5b-mcp-aggregations-routes.js）。 */
import { paginationOf, readPagination } from '../../../modules/b3b/pagination.js';
import { denyPatRequest } from './pat-cookie-only.js';
import {
  audit,
  paramsId,
  paramsSid,
  publicInfoFor,
  sendCreated,
  sendData,
  sendList,
  sendNoContent,
} from './b5b-mcp-route-utils.js';

function slice(items, query) {
  const { page, pageSize, offset } = readPagination(query || {});
  return {
    page: items.slice(offset, offset + pageSize),
    pagination: paginationOf({ page, pageSize, total: items.length }),
  };
}

function assertAggregationExists(context, id) {
  return context.b5b.admin.aggregations.assertExists(id);
}

export async function handleList(context, request, reply) {
  const info = publicInfoFor(context, request);
  const admin = context.b5b.admin;
  const rows = admin.repo.listAggregationRows();
  const all = rows.map((row) => admin.aggregations.serialize(row, info));
  const page = slice(all, request.query);
  return sendList(reply, page.page, page.pagination, {
    ...info,
    aggregationCount: rows.length,
  });
}

export async function handleCreate(context, request, reply) {
  const info = publicInfoFor(context, request);
  const aggregation = context.b5b.admin.aggregations.create(request.body || {}, info);
  await audit(context, request, 'mcp.aggregation_create', {
    targetType: 'mcp_aggregation',
    targetId: aggregation.id,
    targetName: aggregation.name,
    detail: { slug: aggregation.slug },
  });
  return sendCreated(reply, request, `/api/v1/mcp/aggregations/${aggregation.id}`, { aggregation });
}

export async function handleGet(context, request, reply) {
  const id = paramsId(request);
  assertAggregationExists(context, id);
  const info = publicInfoFor(context, request);
  const row = context.b5b.admin.repo.getAggregationRow(id);
  return sendData(reply, { aggregation: context.b5b.admin.aggregations.serialize(row, info) });
}

export async function handleUpdate(context, request, reply) {
  const id = paramsId(request);
  const before = assertAggregationExists(context, id);
  const info = publicInfoFor(context, request);
  const admin = context.b5b.admin;
  const aggregation = admin.aggregations.update(id, request.body || {}, info);
  if (aggregation.enabled) context.b5b.gateway.broadcastToolsChanged('aggregation', id);
  else context.b5b.gateway.closeForEndpoint('aggregation', id, 'endpoint_disabled');
  await audit(context, request, 'mcp.aggregation_update', {
    targetType: 'mcp_aggregation',
    targetId: id,
    targetName: aggregation.name,
    detail: {
      slug: aggregation.slug,
      slugChanged: before.slug !== aggregation.slug,
      enabled: aggregation.enabled,
    },
  });
  return sendData(reply, { aggregation });
}

export async function handleDelete(context, request, reply) {
  const id = paramsId(request);
  const existing = assertAggregationExists(context, id);
  const result = context.b5b.admin.aggregations.remove(id, {
    confirm: request.query?.confirm === true,
  });
  context.b5b.gateway.closeForEndpoint('aggregation', id, 'endpoint_deleted');
  for (const tokenId of result.tokenIds || []) {
    context.b5b.gateway.closeForToken(tokenId, 'token_revoked');
  }
  await audit(context, request, 'mcp.aggregation_delete', {
    targetType: 'mcp_aggregation',
    targetId: id,
    targetName: existing.name,
    detail: {
      members: (result.memberIds || []).length,
      revokedTokens: (result.tokenIds || []).length,
    },
  });
  return sendNoContent(reply);
}

export async function handleToolsGet(context, request, reply) {
  // S-09：PAT 403 先于 refresh=true 的 ensureMemberTools 上游请求。
  await denyPatRequest(context, request);
  const id = paramsId(request);
  const info = publicInfoFor(context, request);
  const admin = context.b5b.admin;
  const config = await admin.tools.getAggregationToolsConfig(id, {
    refresh: request.query?.refresh === true,
  });
  const row = admin.repo.getAggregationRow(id);
  config.aggregation = admin.aggregations.serialize(row, info);
  return sendData(reply, config);
}

export async function handleToolsUpdate(context, request, reply) {
  // S-09：PAT 403 先于 getAggregationToolsConfig 刷新与工具开关写入。
  await denyPatRequest(context, request);
  const id = paramsId(request);
  const info = publicInfoFor(context, request);
  const admin = context.b5b.admin;
  // 先做需要解密的序列化校验，再做写入/广播/审计：缺 key/坏密文时数据不变。
  await admin.tools.getAggregationToolsConfig(id);
  const result = admin.tools.saveAggregationToolPrefs(id, request.body || {});
  result.config = await admin.tools.getAggregationToolsConfig(id);
  result.config.aggregation = admin.aggregations.serialize(admin.repo.getAggregationRow(id), info);
  result.listChangedSent = context.b5b.gateway.broadcastToolsChanged('aggregation', id) > 0;
  await audit(context, request, 'mcp.tools_update', {
    targetType: 'mcp_aggregation',
    targetId: id,
    targetName: result.config.aggregation?.name || '',
    detail: { changed: result.changed, listChangedSent: result.listChangedSent },
  });
  return sendData(reply, result);
}

export async function handleListTokens(context, request, reply) {
  const id = paramsId(request);
  const admin = context.b5b.admin;
  assertAggregationExists(context, id);
  const items = admin.tokens.list({ endpointType: 'aggregation', endpointId: id });
  const page = slice(items, request.query);
  return sendList(reply, page.page, page.pagination, {
    summary: admin.tokens.summaryFor({ endpointType: 'aggregation', endpointId: id }),
    endpointType: 'aggregation',
    endpointId: id,
    profiles: admin.builtin.listProfiles(),
  });
}

export async function handleCreateToken(context, request, reply) {
  const id = paramsId(request);
  const admin = context.b5b.admin;
  assertAggregationExists(context, id);
  const result = admin.tokens.create(request.body || {}, {
    endpointType: 'aggregation',
    endpointId: id,
    validateToolScope: (toolScope) =>
      admin.tokenScope.assert({ endpointType: 'aggregation', endpointId: id, toolScope }),
  });
  await audit(context, request, 'mcp.token_create', {
    targetType: 'mcp_token',
    targetId: result.item.id,
    targetName: result.item.name,
    detail: {
      endpointType: 'aggregation',
      endpointId: id,
      profile: result.item.profile,
      prefix: result.item.tokenPrefix,
      expiresAt: result.item.expiresAt,
      rateLimit: result.item.rateLimit,
    },
  });
  return sendCreated(reply, request, `/api/v1/mcp/tokens/${result.item.id}`, result);
}

export async function handleCheckAggregation(context, request, reply) {
  const id = paramsId(request);
  const info = publicInfoFor(context, request);
  const admin = context.b5b.admin;
  const result = await admin.checks.checkAggregation(id);
  context.b5b.gateway.broadcastToolsChanged('aggregation', id);
  await audit(context, request, 'mcp.aggregation_check', {
    targetType: 'mcp_aggregation',
    targetId: id,
    targetName: result.aggregation?.name || '',
    detail: { checked: result.results.length },
  });
  result.aggregation = admin.aggregations.serialize(admin.repo.getAggregationRow(id), info);
  return sendData(reply, result);
}

export async function handleCreateMember(context, request, reply) {
  const id = paramsId(request);
  assertAggregationExists(context, id);
  const member = context.b5b.admin.aggregations.createMember(id, request.body || {});
  context.b5b.gateway.broadcastToolsChanged('aggregation', id);
  await audit(context, request, 'mcp.member_create', {
    targetType: 'mcp_aggregation_member',
    targetId: member.id,
    targetName: member.name,
    detail: {
      aggregationId: id,
      slug: member.slug,
      transport: member.transport,
      envCount: member.envCount,
      headerCount: member.headerCount,
    },
  });
  return sendCreated(reply, request, `/api/v1/mcp/aggregations/${id}/servers/${member.id}`, {
    server: member,
  });
}

export async function handleUpdateMember(context, request, reply) {
  const id = paramsId(request);
  const sid = paramsSid(request);
  const member = context.b5b.admin.aggregations.updateMember(id, sid, request.body || {});
  context.b5b.gateway.broadcastToolsChanged('aggregation', id);
  await audit(context, request, 'mcp.member_update', {
    targetType: 'mcp_aggregation_member',
    targetId: sid,
    targetName: member.name,
    detail: {
      aggregationId: id,
      slug: member.slug,
      transport: member.transport,
      enabled: member.enabled,
      envCount: member.envCount,
      headerCount: member.headerCount,
    },
  });
  return sendData(reply, { server: member });
}

export async function handleDeleteMember(context, request, reply) {
  const id = paramsId(request);
  const sid = paramsSid(request);
  const result = context.b5b.admin.aggregations.removeMember(id, sid);
  context.b5b.gateway.broadcastToolsChanged('aggregation', id);
  await audit(context, request, 'mcp.member_delete', {
    targetType: 'mcp_aggregation_member',
    targetId: sid,
    targetName: result.server.name,
    detail: { aggregationId: id, slug: result.server.slug },
  });
  return sendNoContent(reply);
}

export async function handleCheckMember(context, request, reply) {
  const id = paramsId(request);
  const sid = paramsSid(request);
  const result = await context.b5b.admin.checks.checkMember(id, sid);
  context.b5b.gateway.broadcastToolsChanged('aggregation', id);
  await audit(context, request, 'mcp.member_check', {
    targetType: 'mcp_aggregation_member',
    targetId: sid,
    targetName: result.member?.name || '',
    detail: {
      aggregationId: id,
      status: result.result.status,
      toolCount: result.result.toolCount,
      errorCode: result.result.errorCode,
    },
  });
  return sendData(reply, result);
}
