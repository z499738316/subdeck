/*
 * B5b 公开地址拼接与配置解析（纯函数）。
 * 公开地址由路由层通过 B4 seam 解析后传入 publicInfo；本模块不 import 旧 infra。
 */
import { HttpError } from '../../../infra/errors.js';
import type { McpCryptoService } from './crypto.js';
import type { McpKeyValue } from './normalize-validation.js';
import { MCP_TIMEOUT_DEFAULT, MCP_TIMEOUT_MAX, MCP_TIMEOUT_MIN } from './constants.js';

/** 解密后的上游配置（env/header 已过滤为字符串键值对）。 */
export interface McpConfig {
  command: string;
  args: string[];
  url: string;
  env: McpKeyValue[];
  headers: McpKeyValue[];
  allowPrivate: boolean;
  cwd: string;
  timeout: number;
}

/** 网关/外呼使用的上游行视图（只含 transport 与解码后的配置）。 */
export interface McpUpstreamRow {
  transport: unknown;
  config: McpConfig;
}

/** 上游端口返回的检查/工具结果；字段为被动输入，由调用方既有守卫收窄。 */
export interface McpUpstreamResult {
  status?: string;
  truncated?: unknown;
  conflicts?: unknown;
  tools?: unknown;
  error?: unknown;
  errorCode?: string;
  durationMs?: number;
  toolCount?: number;
}

/** 注入的上游端口视图（gateway/upstream JS seam，只声明用到的三个方法）。 */
export interface McpUpstreamPort {
  fetchUpstreamTools(
    row: McpUpstreamRow,
    options?: { budgetMs?: unknown; signal?: AbortSignal | null },
  ): Promise<McpUpstreamResult>;
  checkUpstream(
    row: McpUpstreamRow,
    options?: { signal?: AbortSignal | null },
  ): Promise<McpUpstreamResult>;
  callUpstreamTool(
    row: McpUpstreamRow,
    name: unknown,
    args: unknown,
    options?: { timeoutMs?: unknown; signal?: AbortSignal | null },
  ): Promise<unknown>;
}

export function buildPublicUrl(baseUrl: unknown, pathname: unknown): string {
  const path = String(pathname || '');
  return baseUrl ? `${baseUrl}${path}` : path;
}

export function emptyConfig(): McpConfig {
  return {
    command: '',
    args: [],
    url: '',
    env: [],
    headers: [],
    allowPrivate: false,
    cwd: '',
    timeout: MCP_TIMEOUT_DEFAULT,
  };
}

function parseConfig(raw: string): { [key: string]: unknown } | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as { [key: string]: unknown })
      : null;
  } catch {
    return null;
  }
}

function normalizePairs(value: unknown): McpKeyValue[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item) => item && typeof item.key === 'string' && typeof item.value === 'string',
  );
}

/**
 * 解码 config_cipher。空密文返回空配置；非空但解密/解析失败必须抛 503
 * （fail-closed：不允许用空配置静默外呼或覆盖旧配置）。
 */
export function decodeMcpConfig(crypto: McpCryptoService, cipher: unknown): McpConfig {
  if (!cipher) return emptyConfig();
  const raw = crypto.decryptSecret(cipher);
  const parsed = raw ? parseConfig(raw) : null;
  if (!parsed) throw new HttpError(503, '服务不可用', { code: 'unavailable' });
  const timeout = Number(parsed.timeout);
  return {
    command: typeof parsed.command === 'string' ? parsed.command : '',
    args: Array.isArray(parsed.args) ? parsed.args.filter((item) => typeof item === 'string') : [],
    url: typeof parsed.url === 'string' ? parsed.url : '',
    env: normalizePairs(parsed.env),
    headers: normalizePairs(parsed.headers),
    allowPrivate: parsed.allowPrivate === true,
    cwd: typeof parsed.cwd === 'string' ? parsed.cwd : '',
    timeout:
      Number.isInteger(timeout) && timeout >= MCP_TIMEOUT_MIN && timeout <= MCP_TIMEOUT_MAX
        ? timeout
        : MCP_TIMEOUT_DEFAULT,
  };
}

/** 网关/外呼用的上游行：只暴露 transport + 解码后的配置。 */
export function upstreamRowOf(
  crypto: McpCryptoService,
  // 批次 6c 类型层适配：gateway 端点行是 McpServerRow | McpAggregationRow 联合，
  // 聚合行（无 transport/config_cipher 列）只参与端点/到期判断；SQL 行形状由 SqlRow 索引承接。
  row: { transport: unknown; config_cipher: unknown } | { [key: string]: unknown },
): McpUpstreamRow {
  return { transport: row.transport, config: decodeMcpConfig(crypto, row.config_cipher) };
}
