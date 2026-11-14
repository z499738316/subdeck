import { HttpError } from '../../errors.js';
import { db } from '../../db.js';
import { getMcpResourceRow, getToolCache, upstreamRow } from '../../mcp.js';
import { UpstreamError, callUpstreamTool } from '../../mcp-upstream.js';
import { parseMcpId } from './helpers.js';

/*
 * 工具试调用（2.5.0）：对资源服务器已启用的工具真实执行一次上游调用。
 *
 * 安全边界：
 * - 只有管理员会话能进到这里（路由 authRoute）；
 * - 只支持资源服务器 id>0；工具必须已发现且已保存启用；
 * - 非 readOnlyHint===true 必须 body.confirm === true；
 * - 请求体 ≤256KB，timeoutMs 仅接受 JSON number 整数并夹到 1000–300000ms；
 *   字符串/布尔/对象/数组/小数等 400（undefined/null 走默认 60000）；
 * - 结果默认截断到 20,000 字符；fetch_url / fetch_raw（name 或 originalName）为 64,000 字符；
 * - 审计只记录 serverId/工具名/耗时/状态/参数键名，不记录参数值、URL、Token；
 * - 已通过会话鉴权且已定位到有效资源服务器的请求，参数/确认/工具校验被拒也写
 *   status='denied' 的 mcp.test_call；401、内置 id=0、未知服务器 404 无有效资源
 *   目标，不写审计；
 * - 不更新 Token 使用时间/限流，不持久化结果，不派发通知。
 */

export const TEST_CALL_BODY_LIMIT = 256 * 1024;
export const TEST_CALL_RESULT_LIMIT = 20_000;
export const TEST_CALL_RESULT_LIMIT_FETCH = 64_000;
export const TEST_CALL_FETCH_TOOLS = new Set(['fetch_url', 'fetch_raw']);
export const TEST_CALL_TIMEOUT_DEFAULT = 60_000;
export const TEST_CALL_TIMEOUT_MIN = 1_000;
export const TEST_CALL_TIMEOUT_MAX = 300_000;
export const TEST_CALL_AUDIT_KEY_LIMIT = 12;
export const TEST_CALL_AUDIT_KEY_LENGTH = 64;

/** 默认 20,000；工具名或上游原始名为 fetch_url / fetch_raw 时 64,000。 */
export function testCallResultLimit(tool) {
  const names = [tool?.name, tool?.originalName]
    .filter((value) => value !== undefined && value !== null)
    .map(String);
  return names.some((name) => TEST_CALL_FETCH_TOOLS.has(name))
    ? TEST_CALL_RESULT_LIMIT_FETCH
    : TEST_CALL_RESULT_LIMIT;
}

const UPSTREAM_ERROR_MAP = new Map([
  ['upstream_timeout', 'timeout'],
  ['upstream_response_too_large', 'response_too_large'],
  ['upstream_output_too_large', 'response_too_large'],
  ['upstream_unavailable', 'network'],
  ['upstream_protocol_error', 'upstream_error'],
  ['upstream_error', 'upstream_error'],
]);

export function createMcpTestCallHandlers(deps) {
  const bind = (handler) => (req, res, options) => handler(deps, req, res, options);
  return {
    handleTestCallMcpServer: bind(handleTestCallMcpServer),
  };
}

function invalidParams(message, field) {
  return new HttpError(400, message, { code: 'invalid_params', field });
}

function normalizeArguments(value) {
  if (value === undefined) return {};
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw invalidParams('arguments 必须是 JSON 对象', 'arguments');
  }
  return value;
}

function normalizeTimeout(value) {
  if (value === undefined || value === null) return TEST_CALL_TIMEOUT_DEFAULT;
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
    throw invalidParams('超时必须是 JSON 整数毫秒', 'timeoutMs');
  }
  return Math.min(TEST_CALL_TIMEOUT_MAX, Math.max(TEST_CALL_TIMEOUT_MIN, value));
}

function findEnabledTool(serverId, toolName) {
  const cache = getToolCache('resource', serverId);
  const tool = (cache?.tools || []).find((item) => item.name === toolName);
  if (!tool) {
    throw new HttpError(400, `工具不存在：${toolName}`, {
      code: 'tool_not_found',
      tool: toolName,
    });
  }
  const pref = db
    .prepare('SELECT enabled FROM mcp_tool_prefs WHERE server_id = ? AND tool_name = ?')
    .get(serverId, tool.name);
  if (!pref || Number(pref.enabled) !== 1) {
    throw new HttpError(400, `工具未启用：${toolName}`, {
      code: 'tool_disabled',
      tool: toolName,
    });
  }
  return tool;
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
  if (text.length <= limit) {
    return { result: value, resultChars: text.length, truncated: false };
  }
  return {
    result: text.slice(0, limit),
    resultChars: text.length,
    truncated: true,
    notice: `结果超过 ${limit} 字符，已截断；完整结果不会保存。`,
  };
}

function upstreamErrorCode(err) {
  const raw = err instanceof UpstreamError ? err.code : 'upstream_unavailable';
  return UPSTREAM_ERROR_MAP.get(raw) || 'unknown';
}

/** 只提取参数键名（最多 12 个、每个 ≤64 字符）；非普通对象返回空数组。 */
function auditArgumentKeys(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return [];
  return Object.keys(args)
    .slice(0, TEST_CALL_AUDIT_KEY_LIMIT)
    .map((key) => String(key).slice(0, TEST_CALL_AUDIT_KEY_LENGTH));
}

function auditDetail({
  serverId,
  toolName,
  durationMs,
  status,
  argumentKeys = [],
  errorCode = '',
  truncated = false,
}) {
  return {
    serverId,
    tool: toolName,
    durationMs,
    status,
    errorCode,
    truncated,
    argumentKeys,
  };
}

/** denied 审计错误码：业务错误码优先，其次 413/400 兜底，最后 denied。 */
function deniedErrorCode(err) {
  if (err?.extra?.code) return err.extra.code;
  if (err?.status === 413) return 'payload_too_large';
  if (err?.status === 400) return 'invalid_json';
  return 'denied';
}

/**
 * 解析试调用入参。已定位资源服务器后，把可审计字段写入 state：
 * 解析到哪里就记到哪里（tool 名、合法参数键名），值一律不进入 state。
 */
async function parseTestCallInput({ readJson }, req, params, state) {
  const rawId = Number(params[0]);
  if (rawId === 0) {
    throw new HttpError(400, '内置端点不支持试调用', { code: 'builtin_not_supported' });
  }
  const id = parseMcpId(params[0]);
  const row = getMcpResourceRow(id);
  if (!row) throw new HttpError(404, 'MCP 服务器不存在', { code: 'not_found' });
  state.id = id;
  state.row = row;
  const body = await readJson(req, TEST_CALL_BODY_LIMIT);
  const toolName = String(body?.tool || '').trim();
  if (!toolName) throw invalidParams('tool 不能为空', 'tool');
  state.toolName = toolName;
  const args = normalizeArguments(body?.arguments);
  state.argumentKeys = auditArgumentKeys(args);
  const timeoutMs = normalizeTimeout(body?.timeoutMs);
  const tool = findEnabledTool(id, toolName);
  const readOnly = tool.annotations?.readOnlyHint === true;
  if (!readOnly && body?.confirm !== true) {
    throw new HttpError(400, '该工具不是只读工具，需要二次确认', {
      code: 'confirmation_required',
      tool: toolName,
    });
  }
  return { id, row, toolName, args, timeoutMs, tool };
}

/** 校验被拒审计：仅当已定位有效资源服务器时写 denied，其余边界不写。 */
function auditDenied(audit, req, state, started, err) {
  if (!state.row) return;
  audit(req, 'mcp.test_call', {
    targetType: 'mcp',
    targetId: state.id,
    targetName: state.row.name,
    detail: auditDetail({
      serverId: state.id,
      toolName: state.toolName,
      durationMs: Date.now() - started,
      status: 'denied',
      argumentKeys: state.argumentKeys,
      errorCode: deniedErrorCode(err),
    }),
  });
}

async function handleTestCallMcpServer({ sendJson, readJson, audit }, req, res, { params }) {
  const started = Date.now();
  const state = { id: 0, row: null, toolName: '', argumentKeys: [] };
  let input;
  try {
    input = await parseTestCallInput({ readJson }, req, params, state);
  } catch (err) {
    auditDenied(audit, req, state, started, err);
    throw err;
  }
  const { id, row, toolName, args, timeoutMs, tool } = input;
  try {
    const result = await callUpstreamTool(upstreamRow(row), tool.originalName || tool.name, args, {
      timeoutMs,
    });
    const durationMs = Date.now() - started;
    const truncated = truncateResult(result, testCallResultLimit(tool));
    audit(req, 'mcp.test_call', {
      targetType: 'mcp',
      targetId: id,
      targetName: row.name,
      detail: auditDetail({
        serverId: id,
        toolName,
        durationMs,
        status: 'ok',
        argumentKeys: state.argumentKeys,
        truncated: truncated.truncated,
      }),
    });
    sendJson(res, 200, {
      ok: true,
      tool: { name: tool.name, originalName: tool.originalName || tool.name },
      durationMs,
      ...truncated,
    });
  } catch (err) {
    const durationMs = Date.now() - started;
    const errorCode = upstreamErrorCode(err);
    audit(req, 'mcp.test_call', {
      targetType: 'mcp',
      targetId: id,
      targetName: row.name,
      detail: auditDetail({
        serverId: id,
        toolName,
        durationMs,
        status: errorCode === 'timeout' ? 'timeout' : 'error',
        argumentKeys: state.argumentKeys,
        errorCode,
      }),
    });
    sendJson(res, 200, { ok: false, errorCode, durationMs });
  }
}
