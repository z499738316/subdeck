/*
 * 虚拟客户端模拟端口装配与晚绑定（Phase 4 批 2，F-1 / F-2 / R-01 / R-02 / R-14）：
 * - 凭据窄端口只在 b3b 域内解密（accessKeys.latestEnabledSecret），工作台不接触密文；
 * - MCP seam 适配 b5b 域的 createMcpSimulation；不对外暴露令牌行或端点敏感列；
 * - simulateRequest 在组合根路由注册完成后经 Fastify inject 晚绑定（同进程同一公开路由处理链）；
 *   本机回环 HTTP 已按安全 prep 弃用；请求头只由封闭凭据形态枚举 + 固定常量构造，
 *   不接收入站请求对象 / Cookie / CSRF / 任意头。
 */
import type {
  AggregateCredentialPort,
  AggregateCredentialResult,
  ClientSimulationPorts,
  McpSimulationOutcome,
  McpSimulationPort,
  SimulationRequestFn,
  SimulationRequestSpec,
  SimulationResponse,
} from '../modules/ai-workbench/forensics/client-simulation-types.js';
import { MCP_PROBE_BODY } from '../modules/ai-workbench/forensics/client-simulation-types.js';

const VIRTUAL_CLIENT_UA = 'SubDeck-VirtualClient';
const ANTHROPIC_VERSION = '2023-06-01';
const ALLOWED_PATH = /^(?:\/profile\/|\/tvbox\/|\/booksource\/|\/ai\/|\/mcp$|\/mcp\/[sg]\/)/;
const POST_PATH = /^\/mcp(?:\/|$)/;
const SAFE_QUERY_VALUE = /^[A-Za-z0-9._-]+$/;
const ALLOWED_QUERY_NAMES = new Set(['format']);
const CREDENTIAL_MAX = 512;

interface InjectResult {
  statusCode: number;
  headers?: Record<string, string | string[] | undefined>;
  payload?: string;
  rawPayload?: Buffer;
}

interface InjectApp {
  inject(options: {
    method: string;
    url: string;
    headers: Record<string, string>;
    payload?: string;
    signal?: AbortSignal;
  }): Promise<InjectResult>;
}

export function createClientSimulationPorts(): ClientSimulationPorts {
  return { request: null, credential: null, mcp: null };
}

function safeCredentialValue(value: unknown): string | null {
  if (typeof value !== 'string' || value.length < 1 || value.length > CREDENTIAL_MAX) return null;
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 32 || code === 127) return null;
  }
  return value;
}

/** 从 b3b accessKeys 服务构造窄凭据端口（只返回 kind/value，不返回密文或密钥编号）。 */
export function buildAggregateCredentialPort(source: unknown): AggregateCredentialPort {
  const api = source as { latestEnabledSecret?: unknown } | null | undefined;
  if (!api || typeof api.latestEnabledSecret !== 'function') {
    return () => ({ kind: 'unavailable' });
  }
  const fn = api.latestEnabledSecret as (aggregateId: number) => unknown;
  return (aggregateId: number): AggregateCredentialResult => {
    try {
      const result = fn.call(api, aggregateId) as
        { kind?: unknown; value?: unknown } | null | undefined;
      if (result?.kind === 'no_keys') return { kind: 'no_keys' };
      if (result?.kind === 'secret') {
        const value = safeCredentialValue(result.value);
        return value ? { kind: 'secret', value } : { kind: 'unavailable' };
      }
      return { kind: 'unavailable' };
    } catch {
      return { kind: 'unavailable' };
    }
  };
}

function invalidMcpOutcome(): McpSimulationOutcome {
  return {
    status: 'invalid',
    name: '',
    path: '',
    credential: 'unavailable',
    profile: '',
    scopeLimited: false,
  };
}

/** 适配 b5b 域 seam：仅接受端点标识，结果结构不符合预期按 invalid 收口。 */
export function buildMcpSimulationPort(source: unknown): McpSimulationPort {
  if (typeof source !== 'function') return () => invalidMcpOutcome();
  const fn = source as (input: unknown) => unknown;
  return async (input) => {
    try {
      const result = await Promise.resolve(fn(input));
      if (result && typeof result === 'object' && !Array.isArray(result)) {
        return result as McpSimulationOutcome;
      }
      return invalidMcpOutcome();
    } catch {
      return invalidMcpOutcome();
    }
  };
}

function validatePath(path: unknown): string | null {
  if (typeof path !== 'string' || !ALLOWED_PATH.test(path)) return null;
  if (path.includes('?') || path.includes('#') || path.includes('..')) return null;
  if (path.includes('%')) return null;
  for (const ch of path) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 32 || code === 127) return null;
  }
  return path;
}

/** POST 仅允许 MCP 端点路径且 body 必须逐字等于固定探针常量（早于 inject 拒绝）。 */
function validatePostRequest(spec: SimulationRequestSpec): void {
  if (!POST_PATH.test(spec.path)) throw new Error('模拟路径不受支持');
  if (spec.body !== MCP_PROBE_BODY) throw new Error('模拟请求体不受支持');
}

function validateGetRequest(spec: SimulationRequestSpec): void {
  if (spec.body !== undefined) throw new Error('模拟请求体不受支持');
}

function buildUrl(spec: SimulationRequestSpec, path: string): string | null {
  const parts: string[] = [];
  for (const query of spec.query ?? []) {
    if (!ALLOWED_QUERY_NAMES.has(query.name)) return null;
    if (!SAFE_QUERY_VALUE.test(String(query.value))) return null;
    parts.push(`${query.name}=${encodeURIComponent(query.value)}`);
  }
  if (spec.auth.kind === 'queryToken') {
    const secret = safeCredentialValue(spec.auth.value);
    if (!secret) return null;
    parts.push(`token=${encodeURIComponent(secret)}`);
  }
  return parts.length ? `${path}?${parts.join('&')}` : path;
}

function buildHeaders(spec: SimulationRequestSpec): Record<string, string> | null {
  const headers: Record<string, string> = {
    'user-agent': VIRTUAL_CLIENT_UA,
    accept: '*/*',
  };
  if (spec.auth.kind === 'bearer') {
    const secret = safeCredentialValue(spec.auth.value);
    if (!secret) return null;
    headers.authorization = `Bearer ${secret}`;
  } else if (spec.auth.kind === 'anthropic') {
    const secret = safeCredentialValue(spec.auth.value);
    if (!secret) return null;
    headers['x-api-key'] = secret;
    headers['anthropic-version'] = ANTHROPIC_VERSION;
  } else if (spec.auth.kind !== 'none' && spec.auth.kind !== 'queryToken') {
    return null;
  }
  if (spec.body !== undefined) headers['content-type'] = 'application/json';
  return headers;
}

function bodyOf(result: InjectResult): string {
  if (typeof result.payload === 'string') return result.payload;
  if (Buffer.isBuffer(result.rawPayload)) return result.rawPayload.toString('utf8');
  return '';
}

/** 由 Fastify inject 构造晚绑定请求端口（非网络出站；不含反代/TLS 层）。 */
export function buildInjectSimulationRequest(app: unknown): SimulationRequestFn {
  const injectApp = app as InjectApp;
  return async (spec: SimulationRequestSpec): Promise<SimulationResponse> => {
    if (spec.method !== 'GET' && spec.method !== 'POST') {
      throw new Error('模拟方法不受支持');
    }
    if (spec.method === 'POST') validatePostRequest(spec);
    else validateGetRequest(spec);
    const path = validatePath(spec.path);
    if (!path) throw new Error('模拟路径不受支持');
    const url = buildUrl(spec, path);
    if (!url) throw new Error('模拟查询不受支持');
    const headers = buildHeaders(spec);
    if (!headers) throw new Error('模拟凭据形态不受支持');
    const result = await injectApp.inject({
      method: spec.method,
      url,
      headers,
      ...(spec.body === undefined ? {} : { payload: spec.body }),
      ...(spec.signal ? { signal: spec.signal } : {}),
    });
    return {
      status: Number(result.statusCode),
      headers: result.headers ?? {},
      body: bodyOf(result),
    };
  };
}

/** 组合根晚绑定（只赋值一次；路由模块不得 import 本函数）。 */
export function bindClientSimulation(
  app: unknown,
  services: { clientSimulation?: ClientSimulationPorts } | null | undefined,
): void {
  const ports = services?.clientSimulation;
  if (!ports || ports.request !== null) return;
  ports.request = buildInjectSimulationRequest(app);
}
