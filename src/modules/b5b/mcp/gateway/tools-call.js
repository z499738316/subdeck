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
import {
  parseToolScope,
  rpcError,
  toolScopeAllows,
  truncateToolResult,
  validateToolArguments,
} from './rpc.js';

function resolveCallTimeout(admin, args) {
  const requested = Number(args?.timeout_ms);
  if (!Number.isFinite(requested) || requested <= 0) return 60_000;
  return Math.min(300_000, Math.max(1_000, Math.round(requested)));
}

function withTimeout(promise, timeoutMs) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(
      () =>
        resolve({
          ok: false,
          error_code: 'timeout',
          error: `工具执行超过 ${Math.round(timeoutMs / 1000)}s，已中止本次调用`,
        }),
      timeoutMs,
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function guardBuiltinCall(ctx, name, args) {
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
  const validation = validateToolArguments(tool, args);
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

async function executeBuiltinCall(ctx, name, args) {
  const guarded = guardBuiltinCall(ctx, name, args);
  if (guarded.error) return guarded;
  const { tool } = guarded;
  const started = Number(ctx.clock());
  let result;
  try {
    result = await withTimeout(
      ctx.aiTools.executeAiTool(
        name,
        args,
        ctx.aiTools.createAiToolContext({
          data: ctx.toolData,
          io: {
            fetch: ctx.fetchImpl,
            ...(ctx.toolAssertSafeUrl ? { assertSafeUrl: ctx.toolAssertSafeUrl } : {}),
            ...(ctx.signal ? { signal: ctx.signal } : {}),
          },
        }),
      ),
      resolveCallTimeout(ctx.admin, args),
    );
  } catch (err) {
    result = {
      ok: false,
      error_code: 'upstream_error',
      error: sanitizeUpstreamMessage(err?.message || '工具执行失败'),
    };
  }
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

function guardUpstreamCall(ctx, { member, tool, finalName, args }) {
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

async function callUpstreamAndAudit(ctx, { row, member, tool, finalName, args, transport }) {
  const denied = guardUpstreamCall(ctx, { member, tool, finalName, args });
  if (denied) return denied;
  const started = Number(ctx.clock());
  try {
    const result = await ctx.admin.upstream.callUpstreamTool(
      upstreamRowOf(ctx.admin.crypto, row),
      tool.originalName || tool.name,
      args,
      { timeoutMs: Number(ctx.timeoutSeconds || 60) * 1000 },
    );
    const structured =
      result && typeof result === 'object'
        ? result
        : { content: [{ type: 'text', text: JSON.stringify(result ?? null) }] };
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
  } catch (err) {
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
      error: rpcError(-32603, 'Upstream error', err?.code || 'upstream_error', {
        error: sanitizeUpstreamMessage(err?.message || ''),
      }),
    };
  }
}

async function findResourceTool(ctx, name) {
  let cache = ctx.admin.cache.getToolCache('resource', ctx.endpoint.id);
  let tool = (cache?.tools || []).find((item) => item.name === name);
  if (!tool && ctx.admin.cache.isToolCacheStale(cache)) {
    cache = await ctx.admin.cache
      .ensureResourceTools(ctx.endpoint.id, { force: true })
      .catch(() => cache);
    tool = (cache?.tools || []).find((item) => item.name === name);
  }
  return tool || null;
}

async function executeResourceCall(ctx, name, args) {
  const tool = await findResourceTool(ctx, name);
  if (!tool) {
    ctx.audit.denied(ctx, {
      tool: name,
      upstreamTool: name,
      reason: 'unknown_tool',
      ...describeArgsForAudit(args),
    });
    return { error: rpcError(-32602, 'Tool not found', 'tool_not_found') };
  }
  const prefs = new Map(
    ctx.admin.repo
      .listResourceToolPrefs(ctx.endpoint.id)
      .map((row) => [row.tool_name, Boolean(row.enabled)]),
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
  return callUpstreamAndAudit(ctx, {
    row: ctx.endpoint.row,
    member: null,
    tool,
    finalName: tool.name,
    args,
    transport: ctx.endpoint.row.transport,
  });
}

async function findAggregationTool(ctx, member, toolName) {
  let cache = ctx.admin.cache.getToolCache('aggregation_server', member.id);
  let tool = (cache?.tools || []).find((item) => item.name === toolName);
  if (!tool && ctx.admin.cache.isToolCacheStale(cache)) {
    cache = await ctx.admin.cache
      .ensureMemberTools(ctx.endpoint.id, member.id, { force: true })
      .catch(() => cache);
    tool = (cache?.tools || []).find((item) => item.name === toolName);
  }
  return tool || null;
}

async function executeAggregationCall(ctx, name, args) {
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
} = {}) {
  if (!admin || !state) throw new Error('createToolsCall 需要 admin/state');
  const ctx = { admin, audit, state, aiTools, toolData, fetchImpl, toolAssertSafeUrl, clock };
  return {
    executeBuiltinCall: (requestCtx, name, args) =>
      executeBuiltinCall({ ...ctx, ...requestCtx }, name, args),
    executeResourceCall: (requestCtx, name, args) =>
      executeResourceCall({ ...ctx, ...requestCtx }, name, args),
    executeAggregationCall: (requestCtx, name, args) =>
      executeAggregationCall({ ...ctx, ...requestCtx }, name, args),
  };
}
