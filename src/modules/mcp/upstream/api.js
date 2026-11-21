import { sanitizeMessage, toUpstreamError, UpstreamError } from '../upstream-http.js';

async function fetchUpstreamTools(deps, tools, row, { budgetMs = deps.MCP_INIT_TIMEOUT_MS } = {}) {
  const deadline = Date.now() + budgetMs;
  try {
    return await tools.withStdioSerialization(row, async () => {
      let session = null;
      try {
        session = await tools.openSession(row, {
          timeoutMs: Math.min(budgetMs, deps.MCP_INIT_TIMEOUT_MS),
        });
        const remaining = Math.max(1, deadline - Date.now());
        const result = await tools.collectTools(session, remaining);
        return { ...result, sessionReclaim: 'immediate' };
      } finally {
        await tools.closeSessionAsync(session);
      }
    });
  } catch (err) {
    throw toUpstreamError(err);
  }
}

async function callUpstreamTool(deps, tools, row, toolName, args, { timeoutMs } = {}) {
  const callTimeout = Math.min(
    deps.MCP_CALL_TIMEOUT_MAX_MS,
    Math.max(1000, Number(timeoutMs) || deps.MCP_CALL_TIMEOUT_DEFAULT_MS),
  );
  try {
    return await tools.withStdioSerialization(row, async () => {
      let session = null;
      try {
        session = await tools.openSession(row, { timeoutMs: deps.MCP_INIT_TIMEOUT_MS });
        const response = await session.request(
          'tools/call',
          {
            name: toolName,
            arguments: args && typeof args === 'object' ? args : {},
          },
          { timeoutMs: callTimeout, retry: true },
        );
        if (response?.error) {
          const message = sanitizeMessage(response.error.message || '上游工具调用失败');
          throw new UpstreamError('upstream_error', message);
        }
        return response?.result;
      } finally {
        await tools.closeSessionAsync(session);
      }
    });
  } catch (err) {
    throw toUpstreamError(err);
  }
}

function summarizeToolList(started, deadline, session, result) {
  const summarize = (fields) => ({ durationMs: Date.now() - started, ...fields });
  const conflicts = result.conflicts || [];
  const base = {
    tools: result.tools,
    toolCount: result.tools.length,
    conflicts,
    sessionReclaim: 'immediate',
  };
  if (conflicts.length) {
    return summarize({
      ...base,
      status: 'warn',
      error: 'tool_name_conflict',
      errorCode: 'tool_name_conflict',
    });
  }
  if (result.truncated) {
    return summarize({
      ...base,
      status: 'warn',
      error: 'tool_limit_exceeded',
      errorCode: 'tool_limit_exceeded',
    });
  }
  return summarize({ ...base, status: 'on', error: '', errorCode: '' });
}

async function checkUpstream(deps, tools, row, { budgetMs = deps.MCP_INIT_TIMEOUT_MS } = {}) {
  const started = Date.now();
  const deadline = started + budgetMs;
  const summarize = (fields) => ({ durationMs: Date.now() - started, ...fields });
  try {
    return await tools.withStdioSerialization(row, async () => {
      let session;
      try {
        session = await tools.openSession(row, {
          timeoutMs: Math.min(budgetMs, deps.MCP_INIT_TIMEOUT_MS),
        });
      } catch (err) {
        return summarize({
          status: 'bad',
          tools: null,
          toolCount: 0,
          error: sanitizeMessage(err?.message || '上游检查失败'),
          errorCode: err?.code || 'upstream_unavailable',
          sessionReclaim: 'immediate',
        });
      }
      try {
        const remaining = Math.max(1, deadline - Date.now());
        const result = await tools.collectTools(session, remaining);
        return summarizeToolList(started, deadline, session, result);
      } catch (err) {
        return summarize({
          status: 'warn',
          tools: null,
          toolCount: 0,
          error: sanitizeMessage(err?.message || '上游工具列表获取失败'),
          errorCode: err?.code || 'upstream_unavailable',
          sessionReclaim: 'immediate',
        });
      } finally {
        await tools.closeSessionAsync(session);
      }
    });
  } catch (err) {
    return summarize({
      status: 'bad',
      tools: null,
      toolCount: 0,
      error: sanitizeMessage(err?.message || '上游检查失败'),
      errorCode: err?.code || 'upstream_unavailable',
      sessionReclaim: 'immediate',
    });
  }
}

export function createApi(deps, tools) {
  return {
    fetchUpstreamTools(row, options = {}) {
      return fetchUpstreamTools(deps, tools, row, options);
    },
    callUpstreamTool(row, toolName, args, options = {}) {
      return callUpstreamTool(deps, tools, row, toolName, args, options);
    },
    checkUpstream(row, options = {}) {
      return checkUpstream(deps, tools, row, options);
    },
  };
}
