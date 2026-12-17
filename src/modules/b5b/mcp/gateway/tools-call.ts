/*
 * B5b MCP 网关 tools/call：内置/资源/聚合；Profile/开关/Token scope 逐级校验，
 * 限流仅作用于 tools/call（IP→端点→Token→工具），结果 20k/64k 截断，
 * 内置工具使用注入 data/fetch，错误只回脱敏码/消息；调用成功刷新 Token lastUsed。
 * 服务工厂只组装 ctx，各端点调用流程在模块顶层复用。
 */
import { upstreamRowOf } from '../config.js';
import { sanitizeUpstreamMessage } from '../text.js';
import { outboundFetch } from '../../../../infra/outbound-http.js';
import { describeArgsForAudit } from './audit.js';
import { resolveBuiltinTimeout, runBuiltinWithAbort, splitBuiltinArgs } from './builtin-runner.js';
import type { GatewayAuditService } from './audit.js';
import {
  parseToolScope,
  rpcError,
  toolScopeAllows,
  truncateToolResult,
  validateToolArguments,
} from './rpc.js';
import type { RpcErrorPayload, ToolArguments, ToolResultLike } from './rpc.js';
import type { AdminService } from '../admin-service.js';
import type { McpToolEntry } from '../cache.js';
import type { McpToolLike } from '../profiles.js';
import type { GatewayRequestContext } from './handler.js';
import type { McpAggregationRow, McpAggregationServerRow, McpServerRow } from '../repository.js';
import type { GatewayState } from './state.js';

/** AI 工具端口（modules/ai-tools/core.js JS seam；只声明用到的两个入口）。 */
export interface AiToolsPort {
  executeAiTool(name: string, args: unknown, context: unknown): Promise<ToolResultLike>;
  createAiToolContext(options: unknown): unknown;
}

/** tools/call 工厂依赖（组合根注入）。 */
export interface ToolsCallDeps {
  admin: AdminService;
  audit: GatewayAuditService;
  state: GatewayState;
  aiTools: AiToolsPort;
  toolData: unknown;
  fetchImpl: unknown;
  toolAssertSafeUrl: unknown;
  clock: () => number;
}

/** 单次 tools/call 的完整上下文（工厂依赖 + 请求上下文）。 */
export type ToolsCallContext = ToolsCallDeps & GatewayRequestContext;

/** tools/call 返回（result 为裸结果，由 messages 包成 JSON-RPC 结果）。 */
export interface ToolsCallResponse {
  error?: RpcErrorPayload;
  result?: unknown;
  status?: number;
  retryAfter?: number;
}

/** tools/call 服务（messages 注入）。 */
export interface ToolsCallService {
  executeBuiltinCall(
    ctx: GatewayRequestContext,
    name: string,
    args: ToolArguments,
  ): Promise<ToolsCallResponse>;
  executeResourceCall(
    ctx: GatewayRequestContext,
    name: string,
    args: ToolArguments,
  ): Promise<ToolsCallResponse>;
  executeAggregationCall(
    ctx: GatewayRequestContext,
    name: string,
    args: ToolArguments,
  ): Promise<ToolsCallResponse>;
}

/** 上游调用选项（transport 只用于审计）。 */
interface UpstreamCallOptions {
  row: McpServerRow | McpAggregationServerRow | McpAggregationRow;
  member: McpAggregationServerRow | null;
  tool: { name?: unknown; originalName?: unknown };
  finalName: string;
  args: ToolArguments;
  transport: unknown;
}

/** 上游调用守卫选项。 */
interface UpstreamGuardOptions {
  member: McpAggregationServerRow | null;
  tool: { name?: unknown; originalName?: unknown };
  finalName: string;
  args: ToolArguments;
}

/** 上游异常码：非字符串/空码回退 upstream_error（base 对空码同样回退）。 */
function upstreamErrorCodeOf(err: { code?: unknown } | null | undefined): string {
  return typeof err?.code === 'string' && err.code ? err.code : 'upstream_error';
}

/** 内置调用守卫结果：失败必带 error，成功必带 tool。 */
type BuiltinCallGuard = (ToolsCallResponse & { error: RpcErrorPayload }) | { tool: McpToolLike };

function guardBuiltinCall(
  ctx: ToolsCallContext,
  name: string,
  args: ToolArguments,
): BuiltinCallGuard {
  const toolState = ctx.admin.builtin.getBuiltinToolState(name, {
    profile: ctx.token.profile,
    toolScope: parseToolScope(ctx.token),
  });
  if (!toolState) {
    return { error: rpcError(-32602, 'Tool not found', 'tool_not_found') };
  }
  const { tool, reason } = toolState;
  if (reason) {
    ctx.audit.denied(ctx, {
      tool: name,
      upstreamTool: name,
      reason,
      ...describeArgsForAudit(args),
    });
    return { error: rpcError(-32602, 'Tool disabled', 'tool_disabled', { reason }) };
  }
  const { validationArgs } = splitBuiltinArgs(tool, args);
  const validation = validateToolArguments(tool, validationArgs);
  if (validation) {
    ctx.audit.denied(ctx, {
      tool: name,
      upstreamTool: name,
      reason: 'invalid_arguments',
      ...describeArgsForAudit(args),
    });
    return {
      error: rpcError(-32602, 'Invalid arguments', 'invalid_arguments', { error: validation }),
    };
  }
  const rate = ctx.state.consumeRateLimit({
    ip: ctx.ip,
    endpoint: ctx.endpoint,
    token: ctx.token,
    toolName: name,
    network: tool.risk === 'network',
    now: Number(ctx.clock()),
  });
  if (!rate.ok) {
    ctx.audit.rateLimited(ctx, {
      tool: name,
      upstreamTool: name,
      scope: rate.scope,
      retryAfter: rate.retryAfter,
    });
    return {
      error: rpcError(-32000, 'Rate limited', 'rate_limited', { retry_after: rate.retryAfter }),
      status: 429,
      retryAfter: rate.retryAfter,
    };
  }
  return { tool };
}

async function runBuiltinExecution(
  ctx: ToolsCallContext,
  name: string,
  tool: McpToolLike,
  args: ToolArguments,
): Promise<ToolResultLike> {
  const { callArgs } = splitBuiltinArgs(tool, args);
  try {
    return await runBuiltinWithAbort({
      timeoutMs: resolveBuiltinTimeout(args),
      signal: ctx.signal,
      run: (signal) =>
        ctx.aiTools.executeAiTool(
          name,
          callArgs,
          ctx.aiTools.createAiToolContext({
            data: ctx.toolData,
            io: {
              fetch: ctx.fetchImpl,
              ...(ctx.toolAssertSafeUrl ? { assertSafeUrl: ctx.toolAssertSafeUrl } : {}),
              signal,
            },
          }),
        ),
    });
  } catch (raw) {
    // 异常对象边界：catch 变量为 unknown，仅按原逻辑读取可选 message。
    const err = raw as { message?: unknown } | null | undefined;
    return {
      ok: false,
      error_code: 'upstream_error',
      error: sanitizeUpstreamMessage(err?.message || '工具执行失败'),
    };
  }
}

function cancelledCall(): ToolsCallResponse {
  return { error: rpcError(-32000, 'Request cancelled', 'cancelled') };
}

async function executeBuiltinCall(
  ctx: ToolsCallContext,
  name: string,
  args: ToolArguments,
): Promise<ToolsCallResponse> {
  if (ctx.signal?.aborted) return cancelledCall();
  const guarded = guardBuiltinCall(ctx, name, args);
  if ('error' in guarded) return guarded;
  const { tool } = guarded;
  const started = Number(ctx.clock());
  const result = await runBuiltinExecution(ctx, name, tool, args);
  if (ctx.signal?.aborted) return cancelledCall();
  const truncated = truncateToolResult(tool, result);
  ctx.admin.tokens.touch(ctx.token.id);
  ctx.audit.call(ctx, {
    mcp: 'subdeck',
    memberSlug: '',
    tool: name,
    upstreamTool: name,
    transport: 'builtin',
    status: truncated.ok === false ? 'error' : 'ok',
    errorCode: truncated.error_code || '',
    durationMs: Number(ctx.clock()) - started,
    truncated: Boolean(truncated.truncated),
    ...describeArgsForAudit(args),
  });
  return {
    result: {
      content: [{ type: 'text', text: JSON.stringify(truncated) }],
      structuredContent: truncated,
      isError: truncated.ok === false,
    },
  };
}

function guardUpstreamCall(
  ctx: ToolsCallContext,
  { member, tool, finalName, args }: UpstreamGuardOptions,
): ToolsCallResponse | null {
  const scope = parseToolScope(ctx.token);
  if (!toolScopeAllows(scope, finalName)) {
    ctx.audit.denied(ctx, {
      tool: finalName,
      upstreamTool: tool.originalName,
      memberSlug: member?.slug || ctx.endpoint.slug,
      reason: 'token_scope',
      ...describeArgsForAudit(args),
    });
    return { error: rpcError(-32602, 'Tool disabled', 'tool_disabled', { reason: 'token_scope' }) };
  }
  const rate = ctx.state.consumeRateLimit({
    ip: ctx.ip,
    endpoint: ctx.endpoint,
    token: ctx.token,
    toolName: finalName,
    network: false,
    now: Number(ctx.clock()),
  });
  if (!rate.ok) {
    ctx.audit.rateLimited(ctx, {
      tool: finalName,
      upstreamTool: tool.originalName,
      memberSlug: member?.slug || '',
      scope: rate.scope,
      retryAfter: rate.retryAfter,
    });
    return {
      error: rpcError(-32000, 'Rate limited', 'rate_limited', { retry_after: rate.retryAfter }),
      status: 429,
      retryAfter: rate.retryAfter,
    };
  }
  return null;
}

// 参数类型化后保持单行签名以维持函数 ≤60 行；格式指令不改变运行期与类型语义。
// prettier-ignore
async function callUpstreamAndAudit(ctx: ToolsCallContext, { row, member, tool, finalName, args, transport }: UpstreamCallOptions): Promise<ToolsCallResponse> {
  if (ctx.signal?.aborted) return cancelledCall();
  const denied = guardUpstreamCall(ctx, { member, tool, finalName, args });
  if (denied) return denied;
  const started = Number(ctx.clock());
  try {
    const result = await ctx.admin.upstream.callUpstreamTool(
      upstreamRowOf(ctx.admin.crypto, row),
      tool.originalName || tool.name,
      args,
      { timeoutMs: Number(ctx.timeoutSeconds || 60) * 1000, signal: ctx.signal || null },
    );
    if (ctx.signal?.aborted) return cancelledCall();
    const structured: object = result && typeof result === 'object' ? result : { content: [{ type: 'text', text: JSON.stringify(result ?? null) }] };
    const limited = truncateToolResult(tool, structured);
    // 截断后若不是标准 MCP 结果（无 content 字段），包回结果形状，避免协议字段变化。
    const payload =
      limited && limited.truncated && limited.content === undefined
        ? {
            content: [{ type: 'text', text: JSON.stringify(limited) }],
            structuredContent: limited,
            isError: limited.ok === false,
          }
        : limited;
    ctx.admin.tokens.touch(ctx.token.id);
    ctx.audit.call(ctx, {
      mcp: member?.name || ctx.endpoint.name,
      memberSlug: member?.slug || '',
      tool: finalName,
      upstreamTool: tool.originalName,
      transport,
      status: payload?.isError ? 'error' : 'ok',
      errorCode: payload?.isError ? 'tool_error' : '',
      durationMs: Number(ctx.clock()) - started,
      truncated: Boolean(limited?.truncated),
      ...describeArgsForAudit(args),
    });
    return { result: payload };
  } catch (raw) {
    if (ctx.signal?.aborted) return cancelledCall();
    // 异常对象边界：catch 变量为 unknown，仅按原逻辑读取可选 code/message。
    const err = raw as { code?: unknown; message?: unknown } | null | undefined;
    ctx.audit.call(ctx, {
      mcp: member?.name || ctx.endpoint.name,
      memberSlug: member?.slug || '',
      tool: finalName,
      upstreamTool: tool.originalName,
      transport,
      status: 'error',
      errorCode: err?.code || 'upstream_error',
      durationMs: Number(ctx.clock()) - started,
      ...describeArgsForAudit(args),
    });
    return {
      error: rpcError(-32603, 'Upstream error', upstreamErrorCodeOf(err), {
        error: sanitizeUpstreamMessage(err?.message || ''),
      }),
    };
  }
}

async function findResourceTool(ctx: ToolsCallContext, name: string): Promise<McpToolEntry | null> {
  let cache = ctx.admin.cache.getToolCache('resource', ctx.endpoint.id);
  let tool = (cache?.tools || []).find((item) => item.name === name);
  if (!tool && ctx.admin.cache.isToolCacheStale(cache)) {
    cache = await ctx.admin.cache
      .ensureResourceTools(ctx.endpoint.id, { force: true, signal: ctx.signal || null })
      .catch(() => cache);
    tool = (cache?.tools || []).find((item) => item.name === name);
  }
  return tool || null;
}

async function executeResourceCall(
  ctx: ToolsCallContext,
  name: string,
  args: ToolArguments,
): Promise<ToolsCallResponse> {
  if (ctx.signal?.aborted) return cancelledCall();
  const tool = await findResourceTool(ctx, name);
  if (ctx.signal?.aborted) return cancelledCall();
  if (!tool) {
    ctx.audit.denied(ctx, {
      tool: name,
      upstreamTool: name,
      reason: 'unknown_tool',
      ...describeArgsForAudit(args),
    });
    return { error: rpcError(-32602, 'Tool not found', 'tool_not_found') };
  }
  const prefs: Map<string, boolean> = new Map(
    ctx.admin.repo
      .listResourceToolPrefs(ctx.endpoint.id)
      .map((row): [string, boolean] => [row.tool_name, Boolean(row.enabled)]),
  );
  if (!(prefs.get(tool.name) === true)) {
    ctx.audit.denied(ctx, {
      tool: name,
      upstreamTool: tool.originalName,
      reason: 'endpoint_switch',
      ...describeArgsForAudit(args),
    });
    return {
      error: rpcError(-32602, 'Tool disabled', 'tool_disabled', { reason: 'endpoint_switch' }),
    };
  }
  // executeResourceCall 只由非内置 resource 端点分派；row 由解析器保证存在。
  const row = ctx.endpoint.type === 'resource' ? ctx.endpoint.row : null;
  if (!row) return { error: rpcError(-32602, 'Tool not found', 'tool_not_found') };
  return callUpstreamAndAudit(ctx, {
    row,
    member: null,
    tool,
    finalName: tool.name,
    args,
    transport: row.transport,
  });
}

async function findAggregationTool(
  ctx: ToolsCallContext,
  member: McpAggregationServerRow,
  toolName: string,
): Promise<McpToolEntry | null> {
  let cache = ctx.admin.cache.getToolCache('aggregation_server', member.id);
  let tool = (cache?.tools || []).find((item) => item.name === toolName);
  if (!tool && ctx.admin.cache.isToolCacheStale(cache)) {
    cache = await ctx.admin.cache
      .ensureMemberTools(ctx.endpoint.id, member.id, { force: true, signal: ctx.signal || null })
      .catch(() => cache);
    tool = (cache?.tools || []).find((item) => item.name === toolName);
  }
  return tool || null;
}

async function executeAggregationCall(
  ctx: ToolsCallContext,
  name: string,
  args: ToolArguments,
): Promise<ToolsCallResponse> {
  if (ctx.signal?.aborted) return cancelledCall();
  const index = name.indexOf('__');
  if (index <= 0) {
    ctx.audit.denied(ctx, { tool: name, reason: 'unknown_tool', ...describeArgsForAudit(args) });
    return { error: rpcError(-32602, 'Tool not found', 'tool_not_found') };
  }
  const memberSlug = name.slice(0, index);
  const toolName = name.slice(index + 2);
  const member = ctx.admin.repo.getMemberBySlug(ctx.endpoint.id, memberSlug);
  if (!member || Number(member.enabled) !== 1) {
    ctx.audit.denied(ctx, {
      tool: name,
      memberSlug,
      reason: 'member_disabled',
      ...describeArgsForAudit(args),
    });
    return { error: rpcError(-32602, 'Tool not found', 'tool_not_found') };
  }
  const tool = await findAggregationTool(ctx, member, toolName);
  if (ctx.signal?.aborted) return cancelledCall();
  if (!tool) {
    ctx.audit.denied(ctx, {
      tool: name,
      memberSlug,
      reason: 'unknown_tool',
      ...describeArgsForAudit(args),
    });
    return { error: rpcError(-32602, 'Tool not found', 'tool_not_found') };
  }
  const pref = ctx.admin.repo.db
    .prepare(
      'SELECT enabled FROM mcp_aggregation_tools WHERE aggregation_id = ? AND server_id = ? AND tool_name = ?',
    )
    .get(ctx.endpoint.id, member.id, tool.name);
  if (!pref || Number(pref.enabled) !== 1) {
    ctx.audit.denied(ctx, {
      tool: name,
      upstreamTool: tool.originalName,
      memberSlug: member.slug,
      reason: 'endpoint_switch',
      ...describeArgsForAudit(args),
    });
    return {
      error: rpcError(-32602, 'Tool disabled', 'tool_disabled', { reason: 'endpoint_switch' }),
    };
  }
  return callUpstreamAndAudit(ctx, {
    row: member,
    member,
    tool,
    finalName: name,
    args,
    transport: member.transport,
  });
}

export function createToolsCall({
  admin,
  audit,
  state,
  aiTools,
  toolData = null,
  fetchImpl = outboundFetch,
  toolAssertSafeUrl = null,
  clock = Date.now,
}: {
  admin?: AdminService;
  audit?: GatewayAuditService;
  state?: GatewayState;
  aiTools?: AiToolsPort;
  toolData?: unknown;
  fetchImpl?: unknown;
  toolAssertSafeUrl?: unknown;
  clock?: () => number;
} = {}) {
  if (!admin || !state || !audit || !aiTools) throw new Error('createToolsCall 需要 admin/state');
  const ctx: ToolsCallDeps = {
    admin,
    audit,
    state,
    aiTools,
    toolData,
    fetchImpl,
    toolAssertSafeUrl,
    clock,
  };
  return {
    executeBuiltinCall: (requestCtx: GatewayRequestContext, name: string, args: ToolArguments) =>
      executeBuiltinCall({ ...ctx, ...requestCtx }, name, args),
    executeResourceCall: (requestCtx: GatewayRequestContext, name: string, args: ToolArguments) =>
      executeResourceCall({ ...ctx, ...requestCtx }, name, args),
    executeAggregationCall: (
      requestCtx: GatewayRequestContext,
      name: string,
      args: ToolArguments,
    ) => executeAggregationCall({ ...ctx, ...requestCtx }, name, args),
  };
}
