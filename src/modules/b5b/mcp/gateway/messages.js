/* B5b MCP JSON-RPC 消息分发：方法白名单 initialize/ping/tools/list/tools/call。 */
import { rpcError, rpcResult } from './rpc.js';

export function createMessages({ list, calls } = {}) {
  if (!list || !calls) throw new Error('createMessages 需要 list/calls');

  return async function handleRpcMessage(message, ctx) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      return { error: rpcError(-32600, 'Invalid Request', 'invalid_request') };
    }
    if (message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      return { error: rpcError(-32600, 'Invalid Request', 'invalid_request') };
    }
    if (message.id === undefined) return { notification: true };
    const id = message.id ?? null;
    const method = message.method;
    const params = message.params && typeof message.params === 'object' ? message.params : {};
    ctx.params = params;

    if (method === 'initialize')
      return { result: rpcResult(id, list.initializeResult(ctx.endpoint)) };
    if (method === 'ping') return { result: rpcResult(id, {}) };
    if (method === 'tools/list') {
      let listed;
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
      let called;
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
