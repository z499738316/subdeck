/*
 * B5b MCP 工具试调用（注入 repo/cache/crypto/upstream/clock）：
 * 只支持资源 id>0；工具必须已发现且已启用；非只读工具必须 confirm=true；
 * timeoutMs 只接受 JSON 整数，夹到 1000–300000ms；结果默认 20k / fetch 工具 64k；
 * 审计只记参数键名、耗时、状态与错误码，不记参数值/URL/Token。
 * 服务工厂只组装 ctx，解析/调用/审计在模块顶层复用。
 */
import { HttpError } from '../../../infra/errors.js';
import type { ToolCacheService } from './cache.js';
import type { McpToolEntry } from './cache.js';
import { upstreamRowOf } from './config.js';
import type { McpUpstreamPort } from './config.js';
import type { McpCryptoService } from './crypto.js';
import type { McpRepository, McpServerRow, McpToolPrefRow } from './repository.js';
import { sanitizeToolName } from './text.js';

export const TEST_CALL_BODY_LIMIT = 256 * 1024;
export const TEST_CALL_RESULT_LIMIT = 20_000;
export const TEST_CALL_RESULT_LIMIT_FETCH = 64_000;
const FETCH_TOOLS = new Set(['fetch_url', 'fetch_raw']);
const TIMEOUT_DEFAULT = 60_000;
const TIMEOUT_MIN = 1_000;
const TIMEOUT_MAX = 300_000;
const AUDIT_KEY_LIMIT = 12;
const AUDIT_KEY_LENGTH = 64;

const UPSTREAM_ERROR_MAP = new Map([
  ['upstream_timeout', 'timeout'],
  ['upstream_response_too_large', 'response_too_large'],
  ['upstream_output_too_large', 'response_too_large'],
  ['upstream_unavailable', 'network'],
  ['upstream_protocol_error', 'upstream_error'],
  ['upstream_error', 'upstream_error'],
]);

/** 试调用请求体（字段由既有运行期守卫校验）。 */
export interface TestCallBody {
  tool?: unknown;
  arguments?: unknown;
  timeoutMs?: unknown;
  confirm?: unknown;
}

/** 解析阶段记录的状态（拒绝时用于审计）。 */
export interface TestCallState {
  id: number;
  row: McpServerRow | null;
  toolName: string;
  argumentKeys: string[];
}

/** 审计回调入参（route 注入 auditWriter）。 */
export type TestCallAudit = (payload: {
  targetId: number;
  targetName: unknown;
  detail: { [key: string]: unknown };
}) => void;

/** 解析后的调用输入。 */
export interface TestCallInput {
  id: number;
  row: McpServerRow;
  toolName: string;
  args: { [key: string]: unknown };
  timeoutMs: number;
  tool: McpToolEntry;
}

/** 截断结果。 */
export interface TruncatedResult {
  result: unknown;
  resultChars: number;
  truncated: boolean;
  notice?: string;
}

/** 试调用上下文。 */
export interface TestCallContext {
  repo: McpRepository;
  cache: ToolCacheService;
  crypto: McpCryptoService;
  upstream: McpUpstreamPort;
  clock: () => number;
}

function invalidParams(message: string, field: string) {
  return new HttpError(400, message, {
    code: 'invalid_params',
    fieldErrors: [{ path: `body.${field}`, message }],
  });
}

function normalizeArguments(value: unknown): { [key: string]: unknown } {
  if (value === undefined) return {};
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw invalidParams('arguments 必须是 JSON 对象', 'arguments');
  }
  return value as { [key: string]: unknown };
}

function normalizeTimeout(value: unknown) {
  if (value === undefined || value === null) return TIMEOUT_DEFAULT;
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
    throw invalidParams('超时必须是 JSON 整数毫秒', 'timeoutMs');
  }
  return Math.min(TIMEOUT_MAX, Math.max(TIMEOUT_MIN, value));
}

export function testCallResultLimit(tool: { name?: unknown; originalName?: unknown } | null) {
  const names = [tool?.name, tool?.originalName].filter(Boolean).map(String);
  return names.some((name) => FETCH_TOOLS.has(name))
    ? TEST_CALL_RESULT_LIMIT_FETCH
    : TEST_CALL_RESULT_LIMIT;
}

function serializeResult(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    const serialized = JSON.stringify(value);
    return serialized === undefined ? String(value) : serialized;
  } catch {
    return String(value);
  }
}

function truncateResult(value: unknown, limit: number): TruncatedResult {
  const text = serializeResult(value);
  if (text.length <= limit) return { result: value, resultChars: text.length, truncated: false };
  return {
    result: text.slice(0, limit),
    resultChars: text.length,
    truncated: true,
    notice: `结果超过 ${limit} 字符，已截断；完整结果不会保存。`,
  };
}

function upstreamErrorCode(raw: unknown) {
  // 异常对象边界：catch 变量为 unknown，仅按原逻辑读取可选 code。
  const err = raw as { code?: unknown } | null | undefined;
  const code = err?.code;
  return (typeof code === 'string' ? UPSTREAM_ERROR_MAP.get(code) : undefined) || 'unknown';
}

function auditArgumentKeys(args: { [key: string]: unknown } | null) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return [];
  return Object.keys(args)
    .slice(0, AUDIT_KEY_LIMIT)
    .map((key) => String(key).slice(0, AUDIT_KEY_LENGTH));
}

function deniedErrorCode(raw: unknown) {
  // 异常对象边界：catch 变量为 unknown，仅按原逻辑读取可选 extra.code/status。
  const err = raw as { extra?: { code?: unknown }; status?: unknown } | null | undefined;
  const code = err?.extra?.code;
  if (typeof code === 'string' && code) return code;
  if (err?.status === 413) return 'payload_too_large';
  if (err?.status === 400) return 'invalid_json';
  return 'denied';
}

function findEnabledTool(ctx: TestCallContext, serverId: number, toolName: string) {
  const toolCache = ctx.cache.getToolCache('resource', serverId);
  const tool = (toolCache?.tools || []).find((item) => item.name === toolName);
  if (!tool) {
    throw new HttpError(400, `工具不存在：${toolName}`, {
      code: 'tool_not_found',
      details: { tool: sanitizeToolName(toolName) },
    });
  }
  const pref = ctx.repo.db
    .prepare('SELECT enabled FROM mcp_tool_prefs WHERE server_id = ? AND tool_name = ?')
    .get(serverId, tool.name) as McpToolPrefRow | undefined;
  if (!pref || Number(pref.enabled) !== 1) {
    throw new HttpError(400, `工具未启用：${toolName}`, {
      code: 'tool_disabled',
      details: { tool: sanitizeToolName(toolName) },
    });
  }
  return tool;
}

function parseInput(
  ctx: TestCallContext,
  id: unknown,
  body: TestCallBody | null | undefined,
  state: TestCallState,
): TestCallInput {
  const row = ctx.repo.getResourceRow(id);
  if (!row) throw new HttpError(404, 'MCP 服务器不存在', { code: 'not_found' });
  state.id = Number(id);
  state.row = row;
  const toolName = String(body?.tool || '').trim();
  if (!toolName) throw invalidParams('tool 不能为空', 'tool');
  state.toolName = toolName;
  const args = normalizeArguments(body?.arguments);
  state.argumentKeys = auditArgumentKeys(args);
  const timeoutMs = normalizeTimeout(body?.timeoutMs);
  const tool = findEnabledTool(ctx, Number(id), toolName);
  if (tool.annotations?.readOnlyHint !== true && body?.confirm !== true) {
    throw new HttpError(400, '该工具不是只读工具，需要二次确认', {
      code: 'confirmation_required',
      details: { tool: sanitizeToolName(toolName) },
    });
  }
  return { id: Number(id), row, toolName, args, timeoutMs, tool };
}

function auditDeniedCall(
  ctx: TestCallContext,
  state: TestCallState & { row: McpServerRow },
  err: unknown,
  started: number,
  audit: TestCallAudit,
) {
  audit({
    targetId: state.id,
    targetName: state.row.name,
    detail: {
      serverId: state.id,
      tool: sanitizeToolName(state.toolName),
      durationMs: Number(ctx.clock()) - started,
      status: 'denied',
      errorCode: deniedErrorCode(err),
      truncated: false,
      argumentKeys: state.argumentKeys,
    },
  });
}

function auditSuccessfulCall(
  input: TestCallInput,
  toolName: string,
  truncated: TruncatedResult,
  durationMs: number,
  state: TestCallState,
  audit: TestCallAudit,
) {
  audit({
    targetId: input.id,
    targetName: input.row.name,
    detail: {
      serverId: input.id,
      tool: sanitizeToolName(toolName),
      durationMs,
      status: 'ok',
      errorCode: '',
      truncated: truncated.truncated,
      argumentKeys: state.argumentKeys,
    },
  });
}

function auditFailedCall(
  input: TestCallInput,
  toolName: string,
  errorCode: string,
  durationMs: number,
  state: TestCallState,
  audit: TestCallAudit,
) {
  audit({
    targetId: input.id,
    targetName: input.row.name,
    detail: {
      serverId: input.id,
      tool: sanitizeToolName(toolName),
      durationMs,
      status: errorCode === 'timeout' ? 'timeout' : 'error',
      errorCode,
      truncated: false,
      argumentKeys: state.argumentKeys,
    },
  });
}

async function callTool(
  ctx: TestCallContext,
  input: TestCallInput,
  signal: AbortSignal | null = null,
) {
  return ctx.upstream.callUpstreamTool(
    upstreamRowOf(ctx.crypto, input.row),
    input.tool.originalName || input.tool.name,
    input.args,
    { timeoutMs: input.timeoutMs, signal },
  );
}

/**
 * 解析并执行一次试调用；拒绝路径在解析阶段已记录审计时补发 denied。
 * 参数只记录键名与长度上限，返回值按工具类型截断。
 */
async function runTestCall(
  ctx: TestCallContext,
  id: unknown,
  body: TestCallBody | null | undefined,
  audit: TestCallAudit = () => {},
  options: { signal?: AbortSignal | null } = {},
) {
  const started = Number(ctx.clock());
  const signal = options.signal || null;
  const state: TestCallState = { id: 0, row: null, toolName: '', argumentKeys: [] };
  if (signal?.aborted) {
    return { ok: false, errorCode: 'cancelled', durationMs: 0 };
  }
  let input: TestCallInput;
  try {
    input = parseInput(ctx, id, body, state);
  } catch (err) {
    if (state.row && !signal?.aborted) {
      auditDeniedCall(ctx, { ...state, row: state.row }, err, started, audit);
    }
    throw err;
  }
  const { toolName, tool } = input;
  try {
    const result = await callTool(ctx, input, signal);
    const durationMs = Number(ctx.clock()) - started;
    if (signal?.aborted) return { ok: false, errorCode: 'cancelled', durationMs };
    const truncated = truncateResult(result, testCallResultLimit(tool));
    auditSuccessfulCall(input, toolName, truncated, durationMs, state, audit);
    return {
      ok: true,
      tool: { name: tool.name, originalName: tool.originalName || tool.name },
      durationMs,
      ...truncated,
    };
  } catch (err) {
    const durationMs = Number(ctx.clock()) - started;
    if (signal?.aborted) return { ok: false, errorCode: 'cancelled', durationMs };
    const errorCode = upstreamErrorCode(err);
    auditFailedCall(input, toolName, errorCode, durationMs, state, audit);
    return { ok: false, errorCode, durationMs };
  }
}

export function createTestCallService({
  repo,
  cache,
  crypto,
  upstream,
  clock = Date.now,
}: {
  repo?: McpRepository;
  cache?: ToolCacheService;
  crypto?: McpCryptoService;
  upstream?: McpUpstreamPort;
  clock?: () => number;
} = {}) {
  if (!repo || !upstream || !cache || !crypto)
    throw new Error('createTestCallService 需要 repo 与 upstream');
  const ctx: TestCallContext = { repo, cache, crypto, upstream, clock };
  return {
    run: (
      id: unknown,
      body?: TestCallBody | null,
      audit?: TestCallAudit,
      options?: { signal?: AbortSignal | null },
    ) => runTestCall(ctx, id, body, audit, options),
  };
}

/** 试调用服务类型（由工厂推断；跨文件 `import type` 使用）。 */
export type TestCallService = ReturnType<typeof createTestCallService>;
