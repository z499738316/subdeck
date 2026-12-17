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
import type { AdminService } from '../admin-service.js';
import type { AuditWriter } from './audit.js';
import type { AiToolsPort } from './tools-call.js';

/** createMcpGateway 入参（组合根以 JS 注入；toolData/fetchImpl 为透传端口）。 */
export interface McpGatewayOptions {
  admin?: AdminService;
  aiTools?: AiToolsPort;
  toolData?: unknown;
  fetchImpl?: unknown;
  toolAssertSafeUrl?: unknown;
  auditWriter?: AuditWriter | null;
  clock?: () => number;
  heartbeatMs?: unknown;
  streamLimits?: unknown;
}

export function createMcpGateway({
  admin,
  aiTools,
  toolData = null,
  fetchImpl = outboundFetch,
  toolAssertSafeUrl = null,
  auditWriter = null,
  clock = Date.now,
  heartbeatMs = undefined,
  streamLimits = null,
}: McpGatewayOptions = {}) {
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
    ...(streamLimits === null || streamLimits === undefined ? {} : { streamLimits }),
  });

  return {
    handler,
    state,
    audit,
    toolsList,
    closeForToken: (tokenId: number, reason?: string) => state.closeForToken(tokenId, reason),
    closeForEndpoint: (endpointType: string, endpointId: number, reason?: string) =>
      state.closeForEndpoint(endpointType, endpointId, reason),
    broadcastToolsChanged: (endpointType: string, endpointId: number) =>
      state.broadcastToolsChanged(endpointType, endpointId),
    broadcastAllToolsChanged: () => state.broadcastAllToolsChanged(),
    streamCount: () => state.streamCount(),
  };
}

/** 网关实例类型（路由层/组合根以 JS 消费）。 */
export type McpGateway = ReturnType<typeof createMcpGateway>;
