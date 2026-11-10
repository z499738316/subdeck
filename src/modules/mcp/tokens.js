import { listMcpProfiles } from '../../mcp-server.js';
import {
  createMcpToken,
  getMcpTokenSummary,
  listMcpTokens,
  revokeMcpToken,
  rotateMcpToken,
} from '../../mcp-tokens.js';
import { closeMcpStreamsForToken } from '../../mcp-gateway.js';

/*
 * MCP Token handler（4 条路由，其中 revoke 同时服务 POST 与 DELETE）。
 *
 * 明文只在创建/轮换响应出现一次；审计只记录 12 位前缀、状态与端点，
 * 不写 token_hash/明文。轮换/吊销后立即关闭该 Token 的 SSE 流。
 */
export function createMcpTokenHandlers(deps) {
  const bind = (handler) => (req, res, options) => handler(deps, req, res, options);
  return {
    handleListMcpTokens: bind(handleListMcpTokens),
    handleCreateMcpToken: bind(handleCreateMcpToken),
    handleRotateMcpToken: bind(handleRotateMcpToken),
    handleRevokeMcpToken: bind(handleRevokeMcpToken),
  };
}

async function handleListMcpTokens({ sendJson }, req, res) {
  const items = listMcpTokens({ endpointType: 'resource', endpointId: 0 });
  sendJson(res, 200, {
    items,
    summary: getMcpTokenSummary(items),
    endpointType: 'resource',
    endpointId: 0,
    profiles: listMcpProfiles(),
  });
}

async function handleCreateMcpToken({ sendJson, readJson, audit }, req, res) {
  const body = await readJson(req);
  const result = createMcpToken(body, { endpointType: 'resource', endpointId: 0 });
  audit(req, 'mcp.token_create', {
    targetType: 'mcp_token',
    targetId: result.item.id,
    targetName: result.item.name,
    detail: {
      endpointType: 'resource',
      endpointId: 0,
      profile: result.item.profile,
      prefix: result.item.tokenPrefix,
      expiresAt: result.item.expiresAt,
      rateLimit: result.item.rateLimit,
    },
  });
  // 明文只在本次响应出现一次，不写入审计/日志。
  sendJson(res, 201, result);
}

async function handleRotateMcpToken({ sendJson, audit }, req, res, { params }) {
  const id = Number(params[0]);
  const result = rotateMcpToken(id);
  closeMcpStreamsForToken(id, 'token_rotated');
  audit(req, 'mcp.token_rotate', {
    targetType: 'mcp_token',
    targetId: result.item.id,
    targetName: result.item.name,
    detail: {
      oldPrefix: result.previousPrefix,
      prefix: result.item.tokenPrefix,
      endpointType: result.item.endpointType,
      endpointId: result.item.endpointId,
    },
  });
  sendJson(res, 200, result);
}

async function handleRevokeMcpToken({ sendJson, audit }, req, res, { params }) {
  const item = revokeMcpToken(Number(params[0]));
  closeMcpStreamsForToken(item.id, 'token_revoked');
  audit(req, 'mcp.token_revoke', {
    targetType: 'mcp_token',
    targetId: item.id,
    targetName: item.name,
    detail: {
      prefix: item.tokenPrefix,
      status: item.status,
      endpointType: item.endpointType,
      endpointId: item.endpointId,
    },
  });
  sendJson(res, 200, { item });
}
