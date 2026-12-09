/*
 * B5b MCP 网关装配：每实例状态 + 端点解析 + 审计 + tools-list/call + 协议处理器。
 * 对外暴露 close/broadcast 供管理面撤销/轮换/停用/删除时联动。
 */
import { createGatewayAudit } from './audit.js';
import { createGatewayHandler } from './handler.js';
import { createMessages } from './messages.js';
import { createEndpointResolver } from './paths.js';
import { createGatewayState } from './state.js';
import { createToolsCall } from './tools-call.js';
import { outboundFetch } from '../../../../infra/outbound-http.js';
import { createToolsList } from './tools-list.js';

export function createMcpGateway({
  admin,
  aiTools,
  toolData = null,
  fetchImpl = outboundFetch,
  toolAssertSafeUrl = null,
  auditWriter = null,
  clock = Date.now,
  heartbeatMs = undefined,
} = {}) {
  if (!admin) throw new Error('createMcpGateway 需要 admin');
  const state = createGatewayState();
  const audit = createGatewayAudit({ auditWriter });
  const resolveEndpoint = createEndpointResolver({
    repo: admin.repo,
    getBuiltinEnabled: () => admin.builtinConfig.getMcpBuiltinEnabled(),
    clock,
  });
  const toolsList = createToolsList({ admin });
  const toolsCall = createToolsCall({
    admin,
    audit,
    state,
    aiTools,
    toolData,
    fetchImpl,
    toolAssertSafeUrl,
    clock,
  });
  const messages = createMessages({ list: toolsList, calls: toolsCall });
  const handler = createGatewayHandler({
    admin,
    state,
    audit,
    toolsList,
    messages,
    resolveEndpoint,
    clock,
    ...(heartbeatMs === undefined ? {} : { heartbeatMs }),
  });

  return {
    handler,
    state,
    audit,
    toolsList,
    closeForToken: (tokenId, reason) => state.closeForToken(tokenId, reason),
    closeForEndpoint: (endpointType, endpointId, reason) =>
      state.closeForEndpoint(endpointType, endpointId, reason),
    broadcastToolsChanged: (endpointType, endpointId) =>
      state.broadcastToolsChanged(endpointType, endpointId),
    broadcastAllToolsChanged: () => state.broadcastAllToolsChanged(),
    streamCount: () => state.streamCount(),
  };
}
