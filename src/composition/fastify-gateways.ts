/**
 * AI/MCP 网关路由注册（批次 4 返工规模拆分从 fastify-app.ts 抽出，行为不变）：
 * MCP 协议处理器与 b5a/b5b 网关分发路由；错误经 logInternalError 上报。
 */
import { logInternalError } from '../http/fastify/errors.js';
import { registerB5aAiRoutes } from '../modules/b5a/gateway/plugin.js';
import {
  createMcpProtocolHandler,
  registerB5bMcpGateway,
} from '../modules/b5b/mcp/gateway/plugin.js';
import type { RuntimeServices } from './runtime-services.js';

type GatewayApp = Parameters<typeof registerB5aAiRoutes>[0] &
  Parameters<typeof registerB5bMcpGateway>[0];

export function createInternalErrorReporter(sink: unknown) {
  return (error: unknown, request: { id?: unknown }) =>
    logInternalError(sink, error as Parameters<typeof logInternalError>[1], request);
}

export function createMcpHandlerFor(services: RuntimeServices | null, sink: unknown) {
  if (!services?.b5b) return null;
  return createMcpProtocolHandler(services.b5b.gateway, createInternalErrorReporter(sink));
}

export function registerApiGateways(
  app: GatewayApp,
  services: RuntimeServices | null,
  mcpProtocolHandler: ReturnType<typeof createMcpProtocolHandler> | null,
  internalErrorSink: unknown,
) {
  const reportInternalError = createInternalErrorReporter(internalErrorSink);
  if (services?.b5a) {
    // 边界：网关分发器入参是本地 raw seam，插件 seam 以 unknown 声明，运行期同一函数。
    registerB5aAiRoutes(app, {
      dispatcher: services.b5a.dispatcher as NonNullable<
        Parameters<typeof registerB5aAiRoutes>[1]
      >['dispatcher'],
      reportInternalError,
    });
  }
  if (services?.b5b) {
    registerB5bMcpGateway(app, {
      gateway: services.b5b.gateway,
      // 未装配协议处理器时传 undefined（插件按 falsy 走 createMcpProtocolHandler 兜底）。
      handleProtocolRequest: mcpProtocolHandler ?? undefined,
    });
  }
}
