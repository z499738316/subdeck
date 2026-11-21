let gatewayDeps;

export function createToolsCall(internal, external) {
  gatewayDeps = { ...internal, ...external };
  return { executeBuiltinCall, executeResourceCall, executeAggregationCall, decodeTimeout };
}

function deps() {
  const { mcpServer, mcp, tokens, audit, rate, rpc, list } = gatewayDeps;
  return {
    ...mcpServer,
    ...mcp,
    ...tokens,
    ...audit,
    ...rate,
    ...rpc,
    ...list,
    db: gatewayDeps.db,
    callUpstreamTool: gatewayDeps.callUpstreamTool,
    UpstreamError: gatewayDeps.UpstreamError,
    createAiToolContext: gatewayDeps.createAiToolContext,
    executeAiTool: gatewayDeps.executeAiTool,
  };
}

function guardBuiltinCall(ctx, name, args) {
  const {
    getBuiltinToolState,
    parseToolScope,
    rpcError,
    auditDenied,
    describeArgsForAudit,
    validateToolArguments,
    consumeRateLimit,
    auditRateLimited,
  } = deps();
  const state = getBuiltinToolState(name, {
    profile: ctx.token.profile,
    toolScope: parseToolScope(ctx.token),
  });
  if (!state) return { error: rpcError(-32602, 'Tool not found', 'tool_not_found') };
  const { tool, reason } = state;
  if (reason) {
    auditDenied(ctx, { tool: name, upstreamTool: name, reason, ...describeArgsForAudit(args) });
    return { error: rpcError(-32602, 'Tool disabled', 'tool_disabled', { reason }) };
  }
  const validation = validateToolArguments(tool, args);
  if (validation) {
    auditDenied(ctx, {
      tool: name,
      upstreamTool: name,
      reason: 'invalid_arguments',
      ...describeArgsForAudit(args),
    });
    return {
      error: rpcError(-32602, 'Invalid arguments', 'invalid_arguments', { error: validation }),
    };
  }
  const rate = consumeRateLimit({
    ip: ctx.ip,
    endpoint: ctx.endpoint,
    token: ctx.token,
    toolName: name,
    network: tool.risk === 'network',
  });
  if (!rate.ok) {
    auditRateLimited(ctx, {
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
  const {
    executeAiTool,
    createAiToolContext,
    truncateToolResult,
    touchMcpToken,
    auditCall,
    describeArgsForAudit,
  } = deps();
  const guarded = guardBuiltinCall(ctx, name, args);
  if (guarded.error) return guarded;
  const { tool } = guarded;
  const started = Date.now();
  let result;
  try {
    result = await withTimeout(
      executeAiTool(name, args, createAiToolContext()),
      resolveCallTimeout(args),
    );
  } catch (err) {
    result = { ok: false, error_code: 'upstream_error', error: err?.message || '工具执行失败' };
  }
  const truncated = truncateToolResult(tool, result);
  touchMcpToken(ctx.token.id);
  auditCall(ctx, {
    mcp: 'subdeck',
    memberSlug: '',
    tool: name,
    upstreamTool: name,
    transport: 'builtin',
    status: truncated.ok === false ? 'error' : 'ok',
    errorCode: truncated.error_code || '',
    durationMs: Date.now() - started,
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

function resolveCallTimeout(args) {
  const { MCP_TOOL_CALL_TIMEOUT_MS, MCP_TOOL_CALL_MAX_TIMEOUT_MS } = deps();
  const requested = Number(args?.timeout_ms);
  if (!Number.isFinite(requested) || requested <= 0) return MCP_TOOL_CALL_TIMEOUT_MS;
  return Math.min(MCP_TOOL_CALL_MAX_TIMEOUT_MS, Math.max(1000, Math.round(requested)));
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

function guardUpstreamCall(ctx, { member, tool, finalName, args }) {
  const {
    parseToolScope,
    toolScopeAllows,
    auditDenied,
    describeArgsForAudit,
    rpcError,
    consumeRateLimit,
    auditRateLimited,
  } = deps();
  const scope = parseToolScope(ctx.token);
  if (!toolScopeAllows(scope, finalName)) {
    auditDenied(ctx, {
      tool: finalName,
      upstreamTool: tool.originalName,
      memberSlug: member?.slug || ctx.endpoint.slug,
      reason: 'token_scope',
      ...describeArgsForAudit(args),
    });
    return {
      error: rpcError(-32602, 'Tool disabled', 'tool_disabled', { reason: 'token_scope' }),
    };
  }
  const rate = consumeRateLimit({
    ip: ctx.ip,
    endpoint: ctx.endpoint,
    token: ctx.token,
    toolName: finalName,
    network: false,
  });
  if (!rate.ok) {
    auditRateLimited(ctx, {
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
  const {
    callUpstreamTool,
    touchMcpToken,
    auditCall,
    describeArgsForAudit,
    UpstreamError,
    rpcError,
    redactAuditText,
  } = deps();
  const denied = guardUpstreamCall(ctx, { member, tool, finalName, args });
  if (denied) return denied;
  const started = Date.now();
  try {
    const result = await callUpstreamTool(row, tool.originalName, args, {
      timeoutMs: upstreamTimeoutSeconds(row, ctx.timeoutSeconds) * 1000,
    });
    const structured =
      result && typeof result === 'object'
        ? result
        : { content: [{ type: 'text', text: JSON.stringify(result ?? null) }] };
    touchMcpToken(ctx.token.id);
    auditCall(ctx, {
      mcp: member?.name || ctx.endpoint.name,
      memberSlug: member?.slug || '',
      tool: finalName,
      upstreamTool: tool.originalName,
      transport,
      status: structured?.isError ? 'error' : 'ok',
      errorCode: structured?.isError ? 'tool_error' : '',
      durationMs: Date.now() - started,
      ...describeArgsForAudit(args),
    });
    return { result: structured };
  } catch (err) {
    const code = err instanceof UpstreamError ? err.code : 'upstream_error';
    auditCall(ctx, {
      mcp: member?.name || ctx.endpoint.name,
      memberSlug: member?.slug || '',
      tool: finalName,
      upstreamTool: tool.originalName,
      transport,
      status: 'error',
      errorCode: code,
      durationMs: Date.now() - started,
      ...describeArgsForAudit(args),
    });
    return {
      error: rpcError(-32603, 'Upstream error', code, {
        error: redactAuditText(err?.message || ''),
      }),
    };
  }
}

async function executeResourceCall(ctx, name, args) {
  const {
    getToolCache,
    isToolCacheStale,
    ensureResourceTools,
    auditDenied,
    describeArgsForAudit,
    rpcError,
    resourceToolPrefs,
    upstreamRow,
  } = deps();
  let cache = getToolCache('resource', ctx.endpoint.id);
  let tool = (cache?.tools || []).find((item) => item.name === name);
  if (!tool && isToolCacheStale(cache)) {
    cache = await ensureResourceTools(ctx.endpoint.id, { force: true }).catch(() => cache);
    tool = (cache?.tools || []).find((item) => item.name === name);
  }
  if (!tool) {
    auditDenied(ctx, {
      tool: name,
      upstreamTool: name,
      reason: 'unknown_tool',
      ...describeArgsForAudit(args),
    });
    return { error: rpcError(-32602, 'Tool not found', 'tool_not_found') };
  }
  const prefs = resourceToolPrefs(ctx.endpoint.id);
  if (!(prefs.get(tool.name) === true)) {
    auditDenied(ctx, {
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
    row: upstreamRow(ctx.endpoint.row),
    member: null,
    tool,
    finalName: tool.name,
    args,
    transport: ctx.endpoint.row.transport,
  });
}

async function executeAggregationCall(ctx, name, args) {
  const {
    getAggregationServerBySlug,
    getToolCache,
    isToolCacheStale,
    ensureAggregationServerTools,
    auditDenied,
    describeArgsForAudit,
    rpcError,
  } = deps();
  const index = name.indexOf('__');
  if (index <= 0) {
    auditDenied(ctx, { tool: name, reason: 'unknown_tool', ...describeArgsForAudit(args) });
    return { error: rpcError(-32602, 'Tool not found', 'tool_not_found') };
  }
  const memberSlug = name.slice(0, index);
  const toolName = name.slice(index + 2);
  const member = getAggregationServerBySlug(ctx.endpoint.id, memberSlug);
  if (!member || !member.enabled) {
    auditDenied(ctx, {
      tool: name,
      memberSlug,
      reason: 'member_disabled',
      ...describeArgsForAudit(args),
    });
    return { error: rpcError(-32602, 'Tool not found', 'tool_not_found') };
  }
  let cache = getToolCache('aggregation_server', member.id);
  let tool = (cache?.tools || []).find((item) => item.name === toolName);
  if (!tool && isToolCacheStale(cache)) {
    cache = await ensureAggregationServerTools(ctx.endpoint.id, member.id, { force: true }).catch(
      () => cache,
    );
    tool = (cache?.tools || []).find((item) => item.name === toolName);
  }
  if (!tool) {
    auditDenied(ctx, {
      tool: name,
      memberSlug,
      reason: 'unknown_tool',
      ...describeArgsForAudit(args),
    });
    return { error: rpcError(-32602, 'Tool not found', 'tool_not_found') };
  }
  return callUpstreamAggregationTool(ctx, name, args, member, tool);
}

async function callUpstreamAggregationTool(ctx, name, args, member, tool) {
  const { db, auditDenied, describeArgsForAudit, rpcError, upstreamRow } = deps();
  const pref = db
    .prepare(
      'SELECT enabled FROM mcp_aggregation_tools WHERE aggregation_id = ? AND server_id = ? AND tool_name = ?',
    )
    .get(ctx.endpoint.id, member.id, tool.name);
  if (!pref || Number(pref.enabled) !== 1) {
    auditDenied(ctx, {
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
    row: upstreamRow(member),
    member,
    tool,
    finalName: name,
    args,
    transport: member.transport,
  });
}

function decodeTimeout(row) {
  return upstreamTimeoutSeconds(row, 60);
}

function upstreamTimeoutSeconds(row, fallback = 60) {
  const { decodeMcpConfig } = deps();
  const config =
    row?.config && typeof row.config === 'object'
      ? row.config
      : decodeMcpConfig(row?.config_cipher);
  const value = Number(config?.timeout);
  return Math.min(300, Math.max(1, Number.isFinite(value) && value > 0 ? value : fallback));
}
