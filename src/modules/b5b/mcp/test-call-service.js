/*
 * B5b MCP 工具试调用（注入 repo/cache/crypto/upstream/clock）：
 * 只支持资源 id>0；工具必须已发现且已启用；非只读工具必须 confirm=true；
 * timeoutMs 只接受 JSON 整数，夹到 1000–300000ms；结果默认 20k / fetch 工具 64k；
 * 审计只记参数键名、耗时、状态与错误码，不记参数值/URL/Token。
 * 服务工厂只组装 ctx，解析/调用/审计在模块顶层复用。
 */
import { HttpError } from '../../../infra/errors.js';
import { upstreamRowOf } from './config.js';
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

function invalidParams(message, field) {
  return new HttpError(400, message, {
    code: 'invalid_params',
    fieldErrors: [{ path: `body.${field}`, message }],
  });
}

function normalizeArguments(value) {
  if (value === undefined) return {};
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw invalidParams('arguments 必须是 JSON 对象', 'arguments');
  }
  return value;
}

function normalizeTimeout(value) {
  if (value === undefined || value === null) return TIMEOUT_DEFAULT;
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
    throw invalidParams('超时必须是 JSON 整数毫秒', 'timeoutMs');
  }
  return Math.min(TIMEOUT_MAX, Math.max(TIMEOUT_MIN, value));
}

export function testCallResultLimit(tool) {
  const names = [tool?.name, tool?.originalName].filter(Boolean).map(String);
  return names.some((name) => FETCH_TOOLS.has(name))
    ? TEST_CALL_RESULT_LIMIT_FETCH
    : TEST_CALL_RESULT_LIMIT;
}

function serializeResult(value) {
  if (typeof value === 'string') return value;
  try {
    const serialized = JSON.stringify(value);
    return serialized === undefined ? String(value) : serialized;
  } catch {
    return String(value);
  }
}

function truncateResult(value, limit) {
  const text = serializeResult(value);
  if (text.length <= limit) return { result: value, resultChars: text.length, truncated: false };
  return {
    result: text.slice(0, limit),
    resultChars: text.length,
    truncated: true,
    notice: `结果超过 ${limit} 字符，已截断；完整结果不会保存。`,
  };
}

function upstreamErrorCode(err) {
  return UPSTREAM_ERROR_MAP.get(err?.code) || 'unknown';
}

function auditArgumentKeys(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return [];
  return Object.keys(args)
    .slice(0, AUDIT_KEY_LIMIT)
    .map((key) => String(key).slice(0, AUDIT_KEY_LENGTH));
}

function deniedErrorCode(err) {
  if (err?.extra?.code) return err.extra.code;
  if (err?.status === 413) return 'payload_too_large';
  if (err?.status === 400) return 'invalid_json';
  return 'denied';
}

function findEnabledTool(ctx, serverId, toolName) {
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
    .get(serverId, tool.name);
  if (!pref || Number(pref.enabled) !== 1) {
    throw new HttpError(400, `工具未启用：${toolName}`, {
      code: 'tool_disabled',
      details: { tool: sanitizeToolName(toolName) },
    });
  }
  return tool;
}

function parseInput(ctx, id, body, state) {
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

function auditDeniedCall(ctx, state, err, started, audit) {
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

function auditSuccessfulCall(input, toolName, truncated, durationMs, state, audit) {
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

function auditFailedCall(input, toolName, errorCode, durationMs, state, audit) {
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

async function callTool(ctx, input) {
  return ctx.upstream.callUpstreamTool(
    upstreamRowOf(ctx.crypto, input.row),
    input.tool.originalName || input.tool.name,
    input.args,
    { timeoutMs: input.timeoutMs },
  );
}

/**
 * @param {number} id 资源 id（>0）
 * @param {object} body 已由 Fastify 解析的 body
 * @param {(payload:object)=>void} audit 审计回调（route 注入 auditWriter）
 */
async function runTestCall(ctx, id, body, audit = () => {}) {
  const started = Number(ctx.clock());
  const state = { id: 0, row: null, toolName: '', argumentKeys: [] };
  let input;
  try {
    input = parseInput(ctx, id, body, state);
  } catch (err) {
    if (state.row) auditDeniedCall(ctx, state, err, started, audit);
    throw err;
  }
  const { toolName, tool } = input;
  try {
    const result = await callTool(ctx, input);
    const durationMs = Number(ctx.clock()) - started;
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
    const errorCode = upstreamErrorCode(err);
    auditFailedCall(input, toolName, errorCode, durationMs, state, audit);
    return { ok: false, errorCode, durationMs };
  }
}

export function createTestCallService({ repo, cache, crypto, upstream, clock = Date.now } = {}) {
  if (!repo || !upstream) throw new Error('createTestCallService 需要 repo 与 upstream');
  const ctx = { repo, cache, crypto, upstream, clock };
  return { run: (id, body, audit) => runTestCall(ctx, id, body, audit) };
}
