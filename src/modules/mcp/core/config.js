/**
 * MCP 资源/聚合层公共常量与配置解析（S6-3 自 src/mcp.js 原样移出，owner=src/mcp.js）。
 *
 * - 16 个公共常量为输入校验上限与缓存预算，根门面按名 re-export。
 * - decodeMcpConfig 解密/JSON 失败均回退空配置且不抛错；空配置每次调用新建。
 * - upstreamRow 只用于服务端外呼（网关/健康检查），不经序列化返回前端。
 */
import { decryptSecret } from '../../../infra/crypto.js';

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

export function decodeMcpConfig(cipher) {
  const empty = {
    command: '',
    args: [],
    url: '',
    env: [],
    headers: [],
    allowPrivate: false,
    cwd: '',
    timeout: MCP_TIMEOUT_DEFAULT,
  };
  if (!cipher) return empty;
  let parsed;
  try {
    const raw = decryptSecret(cipher);
    parsed = raw ? JSON.parse(raw) : null;
  } catch {
    parsed = null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty;
  return {
    command: typeof parsed.command === 'string' ? parsed.command : '',
    args: Array.isArray(parsed.args) ? parsed.args.filter((item) => typeof item === 'string') : [],
    url: typeof parsed.url === 'string' ? parsed.url : '',
    env: Array.isArray(parsed.env)
      ? parsed.env.filter(
          (item) => item && typeof item.key === 'string' && typeof item.value === 'string',
        )
      : [],
    headers: Array.isArray(parsed.headers)
      ? parsed.headers.filter(
          (item) => item && typeof item.key === 'string' && typeof item.value === 'string',
        )
      : [],
    allowPrivate: Boolean(parsed.allowPrivate),
    cwd: typeof parsed.cwd === 'string' ? parsed.cwd : '',
    timeout: Number.isFinite(Number(parsed.timeout)) ? Number(parsed.timeout) : MCP_TIMEOUT_DEFAULT,
  };
}

export function upstreamRow(row) {
  return { transport: row.transport, config: decodeMcpConfig(row.config_cipher) };
}
