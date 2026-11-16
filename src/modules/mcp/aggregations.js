import { HttpError } from '../../errors.js';
import { queryFlag } from '../../shared/query-flag.js';
import {
  createAggregationServer,
  createMcpAggregation,
  deleteAggregationServer,
  deleteMcpAggregation,
  getAggregationToolsConfig,
  getMcpAggregation,
  listMcpAggregations,
  saveAggregationToolPrefs,
  updateAggregationServer,
  updateMcpAggregation,
} from '../../mcp.js';
import { checkAggregationServer, checkAllAggregationServers } from './check.js';
import { assertMcpTokenToolScope } from './token-scope.js';
import { listMcpProfiles } from '../../mcp-server.js';
import { createMcpToken, getMcpTokenSummary, listMcpTokens } from '../../mcp-tokens.js';
import {
  broadcastToolsChanged,
  closeMcpStreamsForEndpoint,
  closeMcpStreamsForToken,
} from '../../mcp-gateway.js';
import { mcpListPayload, parseMcpId } from './helpers.js';

/*
 * MCP 聚合层 handler（14 条路由：聚合 CRUD、成员、工具、Token、检查）。
 *
 * 聚合与成员是独立层：错误文案、slug 审计、成员独立启停与删除级联
 * 全部复用根级 src/mcp.js；handler 只做解析/审计/响应。debs 由工厂绑定。
 */
export function createMcpAggregationHandlers(deps) {
  const bind = (handler) => (req, res, options) => handler(deps, req, res, options);
  return {
    handleListMcpAggregations: bind(handleListMcpAggregations),
    handleCreateMcpAggregation: bind(handleCreateMcpAggregation),
    handleGetMcpAggregation: bind(handleGetMcpAggregation),
    handleUpdateMcpAggregation: bind(handleUpdateMcpAggregation),
    handleDeleteMcpAggregation: bind(handleDeleteMcpAggregation),
    handleCreateAggregationServer: bind(handleCreateAggregationServer),
    handleUpdateAggregationServer: bind(handleUpdateAggregationServer),
    handleDeleteAggregationServer: bind(handleDeleteAggregationServer),
    handleCheckAggregationServer: bind(handleCheckAggregationServer),
    handleCheckMcpAggregation: bind(handleCheckMcpAggregation),
    handleGetMcpAggregationTools: bind(handleGetMcpAggregationTools),
    handleUpdateMcpAggregationTools: bind(handleUpdateMcpAggregationTools),
    handleListMcpAggregationTokens: bind(handleListMcpAggregationTokens),
    handleCreateMcpAggregationToken: bind(handleCreateMcpAggregationToken),
  };
}

async function handleListMcpAggregations({ sendJson, mcpPublicInfo }, req, res) {
  sendJson(
    res,
    200,
    mcpListPayload(listMcpAggregations(mcpPublicInfo(req)), mcpPublicInfo(req), {
      aggregationCount: listMcpAggregations().length,
    }),
  );
}

async function handleCreateMcpAggregation({ sendJson, readJson, audit, mcpPublicInfo }, req, res) {
  const body = await readJson(req);
  const aggregation = createMcpAggregation(body);
  audit(req, 'mcp.aggregation_create', {
    targetType: 'mcp_aggregation',
    targetId: aggregation.id,
    targetName: aggregation.name,
    detail: { slug: aggregation.slug },
  });
  sendJson(res, 201, {
    aggregation: getMcpAggregation(aggregation.id, mcpPublicInfo(req)),
  });
}

async function handleGetMcpAggregation({ sendJson, mcpPublicInfo }, req, res, { params }) {
  const id = parseMcpId(params[0], '聚合');
  const aggregation = getMcpAggregation(id, mcpPublicInfo(req));
  if (!aggregation) throw new HttpError(404, '聚合不存在');
  sendJson(res, 200, { aggregation });
}

async function handleUpdateMcpAggregation(
  { sendJson, readJson, audit, mcpPublicInfo },
  req,
  res,
  { params },
) {
  const id = parseMcpId(params[0], '聚合');
  const body = await readJson(req);
  const before = getMcpAggregation(id);
  if (!before) throw new HttpError(404, '聚合不存在');
  const aggregation = updateMcpAggregation(id, body);
  if (aggregation.enabled) {
    broadcastToolsChanged('aggregation', id);
  } else {
    closeMcpStreamsForEndpoint('aggregation', id, 'endpoint_disabled');
  }
  audit(req, 'mcp.aggregation_update', {
    targetType: 'mcp_aggregation',
    targetId: id,
    targetName: aggregation.name,
    detail: {
      slug: aggregation.slug,
      slugChanged: before.slug !== aggregation.slug,
      enabled: aggregation.enabled,
    },
  });
  sendJson(res, 200, { aggregation: getMcpAggregation(id, mcpPublicInfo(req)) });
}

async function handleDeleteMcpAggregation({ sendJson, audit }, req, res, { params, query }) {
  const id = parseMcpId(params[0], '聚合');
  const existing = getMcpAggregation(id);
  if (!existing) throw new HttpError(404, '聚合不存在');
  const result = deleteMcpAggregation(id, {
    confirm: queryFlag(query, 'confirm') || queryFlag(query, 'confirmDelete'),
  });
  closeMcpStreamsForEndpoint('aggregation', id, 'endpoint_deleted');
  for (const tokenId of result.tokenIds || []) {
    closeMcpStreamsForToken(tokenId, 'token_revoked');
  }
  audit(req, 'mcp.aggregation_delete', {
    targetType: 'mcp_aggregation',
    targetId: id,
    targetName: existing.name,
    detail: {
      members: (result.memberIds || []).length,
      revokedTokens: (result.tokenIds || []).length,
    },
  });
  sendJson(res, 200, { ok: true });
}

async function handleCreateAggregationServer({ sendJson, readJson, audit }, req, res, { params }) {
  const aggregationId = parseMcpId(params[0], '聚合');
  const body = await readJson(req);
  const member = createAggregationServer(aggregationId, body);
  broadcastToolsChanged('aggregation', aggregationId);
  audit(req, 'mcp.member_create', {
    targetType: 'mcp_aggregation_member',
    targetId: member.id,
    targetName: member.name,
    detail: {
      aggregationId,
      slug: member.slug,
      transport: member.transport,
      host: member.host,
    },
  });
  sendJson(res, 201, { server: member });
}

async function handleUpdateAggregationServer({ sendJson, readJson, audit }, req, res, { params }) {
  const aggregationId = parseMcpId(params[0], '聚合');
  const serverId = parseMcpId(params[1], '聚合内 MCP');
  const body = await readJson(req);
  const member = updateAggregationServer(aggregationId, serverId, body);
  broadcastToolsChanged('aggregation', aggregationId);
  audit(req, 'mcp.member_update', {
    targetType: 'mcp_aggregation_member',
    targetId: serverId,
    targetName: member.name,
    detail: {
      aggregationId,
      slug: member.slug,
      transport: member.transport,
      enabled: member.enabled,
      envCount: member.envCount,
      headerCount: member.headerCount,
    },
  });
  sendJson(res, 200, { server: member });
}

async function handleDeleteAggregationServer({ sendJson, audit }, req, res, { params }) {
  const aggregationId = parseMcpId(params[0], '聚合');
  const serverId = parseMcpId(params[1], '聚合内 MCP');
  const result = deleteAggregationServer(aggregationId, serverId);
  broadcastToolsChanged('aggregation', aggregationId);
  audit(req, 'mcp.member_delete', {
    targetType: 'mcp_aggregation_member',
    targetId: serverId,
    targetName: result.server.name,
    detail: { aggregationId, slug: result.server.slug },
  });
  sendJson(res, 200, { ok: true });
}

async function handleCheckAggregationServer({ sendJson, audit }, req, res, { params }) {
  const aggregationId = parseMcpId(params[0], '聚合');
  const serverId = parseMcpId(params[1], '聚合内 MCP');
  const result = await checkAggregationServer(aggregationId, serverId);
  broadcastToolsChanged('aggregation', aggregationId);
  audit(req, 'mcp.member_check', {
    targetType: 'mcp_aggregation_member',
    targetId: serverId,
    targetName: result.member?.name || '',
    detail: {
      aggregationId,
      status: result.result.status,
      toolCount: result.result.toolCount,
      errorCode: result.result.errorCode,
    },
  });
  sendJson(res, 200, result);
}

async function handleCheckMcpAggregation({ sendJson, audit, mcpPublicInfo }, req, res, { params }) {
  const aggregationId = parseMcpId(params[0], '聚合');
  const result = await checkAllAggregationServers(aggregationId);
  broadcastToolsChanged('aggregation', aggregationId);
  audit(req, 'mcp.aggregation_check', {
    targetType: 'mcp_aggregation',
    targetId: aggregationId,
    targetName: result.aggregation?.name || '',
    detail: { checked: result.results.length },
  });
  sendJson(res, 200, {
    ...result,
    aggregation: getMcpAggregation(aggregationId, mcpPublicInfo(req)),
  });
}

async function handleGetMcpAggregationTools(
  { sendJson, mcpPublicInfo },
  req,
  res,
  { params, query },
) {
  const id = parseMcpId(params[0], '聚合');
  const config = await getAggregationToolsConfig(id, { refresh: queryFlag(query, 'refresh') });
  config.aggregation = getMcpAggregation(id, mcpPublicInfo(req));
  sendJson(res, 200, config);
}

async function handleUpdateMcpAggregationTools(
  { sendJson, readJson, audit, mcpPublicInfo },
  req,
  res,
  { params },
) {
  const id = parseMcpId(params[0], '聚合');
  const body = await readJson(req);
  const result = saveAggregationToolPrefs(id, body);
  result.listChangedSent = broadcastToolsChanged('aggregation', id) > 0;
  result.config = await getAggregationToolsConfig(id);
  result.config.aggregation = getMcpAggregation(id, mcpPublicInfo(req));
  audit(req, 'mcp.tools_update', {
    targetType: 'mcp_aggregation',
    targetId: id,
    targetName: result.config.aggregation?.name || '',
    detail: { changed: result.changed, listChangedSent: result.listChangedSent },
  });
  sendJson(res, 200, result);
}

async function handleListMcpAggregationTokens({ sendJson }, req, res, { params }) {
  const id = parseMcpId(params[0], '聚合');
  const items = listMcpTokens({ endpointType: 'aggregation', endpointId: id });
  sendJson(res, 200, {
    items,
    summary: getMcpTokenSummary(items),
    endpointType: 'aggregation',
    endpointId: id,
    profiles: listMcpProfiles(),
  });
}

async function handleCreateMcpAggregationToken(
  { sendJson, readJson, audit },
  req,
  res,
  { params },
) {
  const id = parseMcpId(params[0], '聚合');
  if (!getMcpAggregation(id)) throw new HttpError(404, '聚合不存在');
  const body = await readJson(req);
  const result = createMcpToken(body, {
    endpointType: 'aggregation',
    endpointId: id,
    validateToolScope: (toolScope) =>
      assertMcpTokenToolScope({ endpointType: 'aggregation', endpointId: id, toolScope }),
  });
  audit(req, 'mcp.token_create', {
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
  sendJson(res, 201, result);
}
