import { sanitizeMessage, toUpstreamError, UpstreamError } from './upstream-http.js';
import type { UpstreamDeps } from './upstream-http.js';
import type { CollectedTools, SessionLike, ToolsService } from './tools.js';
import type { McpUpstreamRow } from '../config.js';

async function fetchUpstreamTools(
  deps: UpstreamDeps,
  tools: ToolsService,
  row: McpUpstreamRow,
  { budgetMs = deps.MCP_INIT_TIMEOUT_MS }: { budgetMs?: number } = {},
) {
  const deadline = deps.now() + budgetMs;
  try {
    return await tools.withStdioSerialization(row, async () => {
      let session: SessionLike | null = null;
      try {
        session = await tools.openSession(row, {
          timeoutMs: Math.min(budgetMs, deps.MCP_INIT_TIMEOUT_MS),
        });
        const remaining = Math.max(1, deadline - deps.now());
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

async function callUpstreamTool(
  deps: UpstreamDeps,
  tools: ToolsService,
  row: McpUpstreamRow,
  toolName: unknown,
  args: unknown,
  { timeoutMs }: { timeoutMs?: unknown } = {},
) {
  const callTimeout = Math.min(
    deps.MCP_CALL_TIMEOUT_MAX_MS,
    Math.max(1000, Number(timeoutMs) || deps.MCP_CALL_TIMEOUT_DEFAULT_MS),
  );
  try {
    return await tools.withStdioSerialization(row, async () => {
      let session: SessionLike | null = null;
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

function summarizeToolList(deps: UpstreamDeps, started: number, result: CollectedTools) {
  const summarize = (fields: { [key: string]: unknown }) => ({
    durationMs: deps.now() - started,
    ...fields,
  });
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

async function checkUpstream(
  deps: UpstreamDeps,
  tools: ToolsService,
  row: McpUpstreamRow,
  { budgetMs = deps.MCP_INIT_TIMEOUT_MS }: { budgetMs?: number } = {},
) {
  const started = deps.now();
  const deadline = started + budgetMs;
  const summarize = (fields: { [key: string]: unknown }) => ({
    durationMs: deps.now() - started,
    ...fields,
  });
  try {
    return await tools.withStdioSerialization(row, async () => {
      let session: SessionLike;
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
        const remaining = Math.max(1, deadline - deps.now());
        const result = await tools.collectTools(session, remaining);
        return summarizeToolList(deps, started, result);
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

export function createApi(deps: UpstreamDeps, tools: ToolsService) {
  return {
    fetchUpstreamTools(row: McpUpstreamRow, options: { budgetMs?: number } = {}) {
      return fetchUpstreamTools(deps, tools, row, options);
    },
    callUpstreamTool(
      row: McpUpstreamRow,
      toolName: unknown,
      args: unknown,
      options: { timeoutMs?: unknown } = {},
    ) {
      return callUpstreamTool(deps, tools, row, toolName, args, options);
    },
    checkUpstream(row: McpUpstreamRow, options: { budgetMs?: number } = {}) {
      return checkUpstream(deps, tools, row, options);
    },
  };
}
