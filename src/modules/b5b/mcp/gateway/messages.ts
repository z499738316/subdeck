/* B5b MCP JSON-RPC 消息分发：方法白名单 initialize/ping/tools/list/tools/call。 */
import { rpcError, rpcResult } from './rpc.js';
import type { RpcHandledResponse, ToolArguments } from './rpc.js';
import type { GatewayRequestContext } from './handler.js';
import type { PaginateResult } from './tools-list.js';
import type { ToolsCallResponse, ToolsCallService } from './tools-call.js';
import type { ToolsListService } from './tools-list.js';

/** JSON-RPC 请求参数（被动输入；字段由既有分发逻辑读取）。 */
export interface RpcCallParams {
  name?: unknown;
  arguments?: ToolArguments;
  cursor?: unknown;
  [key: string]: unknown;
}

/** 解析后的 JSON-RPC 消息（顶层守卫前先按宽松形状接收）。 */
export interface GatewayRpcMessage {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: RpcCallParams | null;
}

export function createMessages({
  list,
  calls,
}: { list?: ToolsListService; calls?: ToolsCallService } = {}) {
  if (!list || !calls) throw new Error('createMessages 需要 list/calls');

  return async function handleRpcMessage(
    raw: unknown,
    ctx: GatewayRequestContext,
  ): Promise<RpcHandledResponse> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { error: rpcError(-32600, 'Invalid Request', 'invalid_request') };
    }
    // 外部 JSON 边界：已确认是对象，按宽松的 JSON-RPC 形状读取（字段仍逐个守卫）。
    const message = raw as GatewayRpcMessage;
    if (message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      return { error: rpcError(-32600, 'Invalid Request', 'invalid_request') };
    }
    if (message.id === undefined) return { notification: true };
    const id = message.id ?? null;
    const method = message.method;
    const params: RpcCallParams =
      message.params && typeof message.params === 'object' ? message.params : {};
    ctx.params = params;

    if (method === 'initialize')
      return { result: rpcResult(id, list.initializeResult(ctx.endpoint)) };
    if (method === 'ping') return { result: rpcResult(id, {}) };
    if (method === 'tools/list') {
      let listed: PaginateResult;
      if (ctx.endpoint.builtin) listed = await list.listBuiltinTools(ctx);
      else if (ctx.endpoint.type === 'aggregation') listed = await list.listAggregationTools(ctx);
      else listed = await list.listResourceTools(ctx);
      if (listed.error) return { error: listed.error };
      return { result: rpcResult(id, listed.result) };
    }
    if (method === 'tools/call') {
      const name = String(params.name || '');
      if (!name) return { error: rpcError(-32602, 'Invalid arguments', 'invalid_arguments') };
      const args = params.arguments === undefined ? {} : params.arguments;
      if (!args || typeof args !== 'object' || Array.isArray(args)) {
        return { error: rpcError(-32602, 'Invalid arguments', 'invalid_arguments') };
      }
      let called: ToolsCallResponse;
      if (ctx.endpoint.builtin) called = await calls.executeBuiltinCall(ctx, name, args);
      else if (ctx.endpoint.type === 'aggregation') {
        called = await calls.executeAggregationCall(ctx, name, args);
      } else called = await calls.executeResourceCall(ctx, name, args);
      if (called.error) return called;
      return { result: rpcResult(id, called.result) };
    }
    return { error: rpcError(-32601, 'Method not found', 'method_not_found') };
  };
}
