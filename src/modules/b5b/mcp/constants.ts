/*
 * B5b MCP 域常量（3.0 注入式重写）：与 2.x 行为一致的输入上限、缓存预算与工具分页。
 * 纯常量；应用版本只从 3.0 单一来源 `src/infra/config.js` 的 VERSION 读取，
 * 不新增 package.json 版本位点，也不直接 import 既有私有 core 目录。
 */
import { VERSION } from '../../../infra/config.js';

export const MCP_SERVER_NAME = 'subdeck';
export const MCP_SERVER_VERSION = VERSION;
export const MCP_PROTOCOL_VERSION = '2025-06-18';
export const MCP_TOOLS_PAGE_SIZE = 100;
export const MCP_TOOL_CALL_TIMEOUT_MS = 60_000;
export const MCP_TOOL_CALL_MAX_TIMEOUT_MS = 300_000;

export const BUILTIN_SERVER_ID = 0;
export const MCP_TRANSPORTS = ['stdio', 'http', 'sse', 'ws'];
export const MCP_EXPORT_FORMATS = ['claude', 'ccswitch'];
export const MCP_NAME_MAX = 60;
export const MCP_COMMAND_MAX = 512;
export const MCP_ARGS_MAX = 50;
export const MCP_ARGS_TOTAL_MAX = 8 * 1024;
export const MCP_ARG_MAX = 2048;
export const MCP_URL_MAX = 2048;
export const MCP_ENV_MAX = 30;
export const MCP_HEADER_MAX = 20;
export const MCP_VALUE_MAX = 4096;
export const MCP_TIMEOUT_DEFAULT = 60;
export const MCP_TIMEOUT_MIN = 1;
export const MCP_TIMEOUT_MAX = 300;
export const MCP_CACHE_TTL_MS = 5 * 60 * 1000;
export const MCP_CACHE_BUDGET_MS = 10_000;

export const MCP_TOKEN_PREFIX_LENGTH = 12;
export const MCP_TOKEN_RATE_DEFAULT = 60;
export const MCP_TOKEN_RATE_MIN = 1;
export const MCP_TOKEN_RATE_MAX = 600;
export const MCP_TOKEN_NAME_MAX = 64;
export const MCP_TOKEN_SCOPE_MAX = 200;
export const MCP_ENDPOINT_TYPES = ['resource', 'aggregation'];

export const MCP_BODY_LIMIT = 1024 * 1024;
export const MCP_TOOL_RESULT_DEFAULT_CHARS = 20_000;
export const MCP_TOOL_RESULT_FETCH_CHARS = 64_000;
export const MCP_AGGREGATION_TOOLS_CONCURRENCY = 4;
export const MCP_SSE_HEARTBEAT_MS = 25_000;
export const MCP_SSE_STREAM_LIMIT_PER_TOKEN = 5;
export const MCP_SSE_STREAM_LIMIT_PER_ENDPOINT = 50;
export const MCP_SSE_STREAM_LIMIT_PER_INSTANCE = 200;
export const MCP_SSE_CONNECT_IP_PER_MINUTE = 60;
export const MCP_SSE_CONNECT_TOKEN_PER_MINUTE = 30;
export const MCP_SSE_STREAM_RETRY_AFTER_SECONDS = 1;

export const MCP_IP_RATE_PER_MINUTE = 120;
export const MCP_ENDPOINT_RATE_PER_MINUTE = 300;
export const MCP_TOOL_RATE_PER_MINUTE = 60;
export const MCP_NETWORK_TOOL_RATE_PER_MINUTE = 30;
