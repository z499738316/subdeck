/*
 * B5b MCP JSON-RPC 纯规则：载荷键序、响应头、分页 cursor、参数校验与结果截断。
 * 与 2.x 逐字一致；1MiB 体限与 stats 常量来自 b5b constants。
 */
import {
  MCP_TOOL_RESULT_DEFAULT_CHARS,
  MCP_TOOL_RESULT_FETCH_CHARS,
  MCP_TOOLS_PAGE_SIZE,
} from '../constants.js';

/** JSON-RPC 错误载荷（键序冻结）。 */
export interface RpcErrorPayload {
  jsonrpc: string;
  error: { code: number; message: string; data: { error_code: string; [key: string]: unknown } };
}

/** JSON-RPC 结果载荷。 */
export interface RpcResultPayload {
  jsonrpc: string;
  id: unknown;
  result: unknown;
}

/** 单次消息处理结果（messages 产出、handler 发送；result 已由 messages 包成 JSON-RPC 结果）。 */
export interface RpcHandledResponse {
  error?: RpcErrorPayload;
  result?: unknown;
  status?: number;
  retryAfter?: number;
  notification?: boolean;
}

/** 工具分页结果：page/nextCursor 或 error 二选一。 */
export type PageToolsResult<T = unknown> =
  | { error: RpcErrorPayload; page?: undefined; nextCursor?: undefined }
  | { error?: undefined; page: T[]; nextCursor: string };

/** 写入原始响应的最小 seam（Fastify 原始 res / node ServerResponse）。 */
export interface RpcResponse {
  writeHead(status: number, headers: { [key: string]: unknown }): unknown;
  end(body?: unknown): unknown;
}

/**
 * 工具参数值：HTTP 请求体属于外部输入，按宽松标量接收；
 * 原有 typeof/Number.isInteger/Array.isArray 守卫逐字保留，min/max 比较按 JS 语义。
 */
export type ToolArgumentValue = string | number;
/** 工具参数键值表（值只参与既有校验，键名用于审计）。 */
export type ToolArguments = { [key: string]: ToolArgumentValue };

/** 工具参数定义（工具注册表/上游描述，字段由既有校验读取）。 */
export interface ToolPropertyDefinition {
  type?: unknown;
  enum?: unknown[];
  minimum?: string | number;
  maximum?: string | number;
}

/** 参数校验所需的工具视图（内置工具描述）。 */
export interface ToolSchemaLike {
  name?: unknown;
  inputSchema?: { properties?: object; required?: unknown } | null;
}

/** 工具结果形状（上游/AI 工具结果，字段按既有判断读取）。 */
export interface ToolResultLike {
  content?: unknown;
  ok?: unknown;
  error?: unknown;
  error_code?: unknown;
  truncated?: unknown;
  data?: unknown;
  notice?: unknown;
  isError?: unknown;
  structuredContent?: unknown;
}

export function rpcError(
  code: number,
  message: string,
  errorCode: string,
  extra: { [key: string]: unknown } = {},
) {
  return {
    jsonrpc: '2.0',
    error: { code, message, data: { error_code: errorCode, ...extra } },
  };
}

export function rpcResult(id: unknown, result: unknown) {
  return { jsonrpc: '2.0', id, result };
}

export function sendRpc(
  res: RpcResponse,
  status: number,
  payload: unknown,
  headers: { [key: string]: unknown } = {},
) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(body);
}

export function sendRpcError(
  res: RpcResponse,
  status: number,
  code: number,
  message: string,
  errorCode: string,
  {
    extra = {},
    headers = {},
  }: { extra?: { [key: string]: unknown }; headers?: { [key: string]: unknown } } = {},
) {
  sendRpc(res, status, rpcError(code, message, errorCode, extra), headers);
}

export function pageTools<T>(tools: T[], cursor: unknown): PageToolsResult<T> {
  let offset = 0;
  if (cursor !== undefined && cursor !== null && cursor !== '') {
    offset = Number(Buffer.from(String(cursor), 'base64url').toString('utf8'));
    if (!Number.isInteger(offset) || offset < 0) {
      return { error: rpcError(-32602, 'Invalid cursor', 'invalid_cursor') };
    }
  }
  if (offset > tools.length) {
    return { error: rpcError(-32602, 'Invalid cursor', 'invalid_cursor') };
  }
  const page = tools.slice(offset, offset + MCP_TOOLS_PAGE_SIZE);
  const next =
    offset + MCP_TOOLS_PAGE_SIZE < tools.length
      ? Buffer.from(String(offset + MCP_TOOLS_PAGE_SIZE)).toString('base64url')
      : '';
  return { page, nextCursor: next };
}

export function parseToolScope(row: { tool_scope?: string | null } | null) {
  try {
    const parsed: unknown = JSON.parse(row?.tool_scope || '[]');
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string')
      : [];
  } catch {
    return [];
  }
}

export function toolScopeAllows(scope: string[], name: string) {
  return !scope.length || scope.includes(name);
}

function requiredArgumentsError(args: ToolArguments, required: string[]) {
  for (const key of required) {
    if (args[key] === undefined || args[key] === null || args[key] === '') return `缺少参数 ${key}`;
  }
  return '';
}

function unknownArgumentsError(args: ToolArguments, properties: object) {
  for (const key of Object.keys(args)) {
    if (!(key in properties)) return `未知参数 ${key}`;
  }
  return '';
}

function argumentValueError(
  tool: ToolSchemaLike,
  key: string,
  value: ToolArgumentValue,
  definition: ToolPropertyDefinition,
) {
  if (definition.type === 'string' && typeof value !== 'string') return `参数 ${key} 必须是字符串`;
  if (definition.type === 'integer' && !Number.isInteger(value)) return `参数 ${key} 必须是整数`;
  if (definition.type === 'object' && (typeof value !== 'object' || Array.isArray(value))) {
    return `参数 ${key} 必须是对象`;
  }
  if (definition.type === 'array' && !Array.isArray(value)) return `参数 ${key} 必须是数组`;
  const skipEnum = tool.name === 'validate_resource' && key === 'kind';
  if (definition.enum && !skipEnum && !definition.enum.includes(value)) {
    return `参数 ${key} 不在允许范围`;
  }
  if (definition.type === 'integer') {
    if (definition.minimum !== undefined && value < definition.minimum) {
      return `参数 ${key} 小于最小值`;
    }
    if (definition.maximum !== undefined && value > definition.maximum) {
      return `参数 ${key} 大于最大值`;
    }
  }
  return '';
}

export function validateToolArguments(tool: ToolSchemaLike, args: ToolArguments | null) {
  const schema = tool.inputSchema || {};
  if (!args || typeof args !== 'object' || Array.isArray(args)) return 'arguments 必须是对象';
  const properties: object = schema.properties || {};
  const required = Array.isArray(schema.required) ? schema.required : [];
  const requiredError = requiredArgumentsError(args, required);
  if (requiredError) return requiredError;
  const unknownError = unknownArgumentsError(args, properties);
  if (unknownError) return unknownError;
  for (const [key, definition] of Object.entries(properties)) {
    const value = args[key];
    if (value === undefined || value === null) continue;
    const valueError = argumentValueError(tool, key, value, definition);
    if (valueError) return valueError;
  }
  return '';
}

export function truncateToolResult(
  tool: { name?: unknown },
  result: ToolResultLike,
): ToolResultLike;
export function truncateToolResult(
  tool: { name?: unknown },
  result: ToolResultLike | null,
): ToolResultLike | null;
export function truncateToolResult(tool: { name?: unknown }, result: ToolResultLike | null) {
  const limit =
    tool.name === 'fetch_raw' || tool.name === 'fetch_url'
      ? MCP_TOOL_RESULT_FETCH_CHARS
      : MCP_TOOL_RESULT_DEFAULT_CHARS;
  if (result && typeof result.content === 'string' && result.content.length > limit) {
    return { ...result, content: result.content.slice(0, limit), truncated: true };
  }
  const serialized = JSON.stringify(result);
  if (serialized.length <= limit) return result;
  return {
    ok: result?.ok !== false,
    truncated: true,
    data: serialized.slice(0, limit),
    notice: `结果超过 ${limit} 字符，已截断；请缩小请求范围后重试。`,
  };
}
