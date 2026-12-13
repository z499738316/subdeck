import { moduleLogger } from '../../infra/logger.js';

/*
 * VictoriaMetrics 集成配置（T2 / 2.10.1）。
 *
 * 关闭优先：VM_ENABLED 先做 ASCII trim，仅 '1'/'0' 有效；'0' 时完全不写不查，
 * 即使 VM_URL 存在。空/纯空白/非法值按默认启用并只记类别日志（不打印原始值）。
 * 地址边界：只允许 http + loopback 主机（127.0.0.1 / localhost / [::1]），
 * 无 userinfo/query/hash、路径只能是根；非 loopback 按禁用处理（fail closed）
 * 且只记一次类别日志（不打印地址）。不支持远程 VM。
 * 延迟：VM_LATENCY_OFFSET 默认 10s，允许整数 s/m/h 且换算后 1–300 秒；
 * 两端只 trim ASCII 空白（非 ASCII 空白按非法处理）；非法值回退 10 秒，
 * 只记「延迟参数非法」类别日志，不打印原始环境值。
 */

export const VM_DEFAULTS = Object.freeze({
  url: 'http://127.0.0.1:8428',
  latencyOffset: '10s',
  latencyOffsetSeconds: 10,
  queueMax: 2000,
  queueMaxLimit: 100000,
  writeTimeoutMs: 2000,
  backoffMs: 5000,
  queryTimeoutMs: 3000,
  responseLimitBytes: 4 * 1024 * 1024,
  cacheTtlMs: 10_000,
  cacheMaxEntries: 64,
});

const LOG_MODULE = 'vm-metrics';
const logger = moduleLogger(LOG_MODULE);

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const LATENCY_UNIT_SECONDS: Readonly<Record<string, number>> = Object.freeze({
  s: 1,
  m: 60,
  h: 3600,
});
const LATENCY_MIN_SECONDS = 1;
const LATENCY_MAX_SECONDS = 300;
// 只去除 ASCII 空白（空格/制表符/换行/回车/垂直制表/换页）；NBSP(U+00A0)、
// 全角空格(U+3000)、BOM(U+FEFF) 等非 ASCII 空白不 trim，按非法处理，与容器入口脚本一致。
const ASCII_WHITESPACE_TRIM = /^[\t\n\v\f\r ]+|[\t\n\v\f\r ]+$/g;

/**
 * 运行期配置形状：enabled 为唯一开关；启用分支由 readVmConfig 填充地址与
 * 队列/超时参数，关闭分支只带 reason 与延迟。读取方在 enabled 判定后用
 * VmConfigEnabled 视图读取必填键（base 同样依赖该运行期前提）。
 */
export type VmConfig = {
  enabled: boolean;
  reason?: string;
  baseUrl?: string;
  loopback?: boolean;
  latencyOffsetSeconds: number;
  queueMax?: number;
  writeTimeoutMs?: number;
  backoffMs?: number;
  queryTimeoutMs?: number;
  responseLimitBytes?: number;
  cacheTtlMs?: number;
  cacheMaxEntries?: number;
};

/** 启用分支视图：readVmConfig 的 enabled:true 返回必然填充这些键。 */
export type VmConfigEnabled = VmConfig & {
  enabled: true;
  baseUrl: string;
  loopback: boolean;
  queueMax: number;
  writeTimeoutMs: number;
  backoffMs: number;
  queryTimeoutMs: number;
  responseLimitBytes: number;
  cacheTtlMs: number;
  cacheMaxEntries: number;
};

export type VmConfigDisabled = VmConfig & { enabled: false; reason: string };

export type VmUrlResult =
  | { ok: true; baseUrl: string; reason?: undefined }
  | { ok: false; reason: 'disabled' | 'invalid_url' | 'non_loopback'; baseUrl?: undefined };

export type LatencyOffsetResult = { seconds: number; valid: boolean };
export type VmEnabledResult = { enabled: boolean; valid: boolean };

function trimAsciiWhitespace(value: unknown): string {
  return String(value).replace(ASCII_WHITESPACE_TRIM, '');
}

export function parseQueueMax(value: unknown): number {
  if (typeof value !== 'string' && typeof value !== 'number') return VM_DEFAULTS.queueMax;
  const text = String(value).trim();
  if (!/^\d+$/.test(text)) return VM_DEFAULTS.queueMax;
  const parsed = Number(text);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return VM_DEFAULTS.queueMax;
  return Math.min(parsed, VM_DEFAULTS.queueMaxLimit);
}

/**
 * 解析 VM_LATENCY_OFFSET（整数 + s/m/h，换算后 1–300 秒）。
 * 返回 { seconds, valid }；空值/未设置按默认 10 秒且 valid=true，
 * 格式或范围非法时 valid=false 并把 seconds 回退为默认值。
 * 只 trim ASCII 空白；含 NBSP/全角空格/BOM 等非 ASCII 空白按非法处理。
 */
export function parseLatencyOffset(raw: unknown): LatencyOffsetResult {
  const text = typeof raw === 'string' || typeof raw === 'number' ? trimAsciiWhitespace(raw) : '';
  if (!text) return { seconds: VM_DEFAULTS.latencyOffsetSeconds, valid: true };
  const match = /^([0-9]+)([smh])$/.exec(text);
  if (!match) return { seconds: VM_DEFAULTS.latencyOffsetSeconds, valid: false };
  const seconds = Number(match[1]) * LATENCY_UNIT_SECONDS[match[2]];
  if (
    !Number.isSafeInteger(seconds) ||
    seconds < LATENCY_MIN_SECONDS ||
    seconds > LATENCY_MAX_SECONDS
  ) {
    return { seconds: VM_DEFAULTS.latencyOffsetSeconds, valid: false };
  }
  return { seconds, valid: true };
}

/**
 * 解析 VM_ENABLED：先 ASCII trim，仅 '1'/'0' 有效；未设置默认启用。
 * 返回 { enabled, valid }；空/纯空白/非法值（含非 ASCII 空白）按默认启用
 * 且 valid=false（调用方只记类别日志，不打印原值）。
 */
export function parseVmEnabled(raw: unknown): VmEnabledResult {
  if (raw === undefined || raw === null) return { enabled: true, valid: true };
  const text = trimAsciiWhitespace(raw);
  if (text === '0') return { enabled: false, valid: true };
  if (text === '1') return { enabled: true, valid: true };
  return { enabled: true, valid: false };
}

/**
 * 解析 VM_URL。返回 { ok:true, baseUrl } 或 { ok:false, reason }；
 * 空值为 disabled（不是错误），格式非法为 invalid_url，非 loopback 为 non_loopback。
 */
export function parseVmUrl(raw: unknown): VmUrlResult {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return { ok: false, reason: 'disabled' };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, reason: 'invalid_url' };
  }
  if (url.username || url.password) return { ok: false, reason: 'invalid_url' };
  if (url.search || url.hash) return { ok: false, reason: 'invalid_url' };
  if (url.pathname && url.pathname !== '/') return { ok: false, reason: 'invalid_url' };
  if (!LOOPBACK_HOSTNAMES.has(url.hostname)) return { ok: false, reason: 'non_loopback' };
  if (url.protocol !== 'http:') return { ok: false, reason: 'invalid_url' };
  return { ok: true, baseUrl: `${url.protocol}//${url.host}` };
}

export function isLoopbackAddress(baseUrl: unknown): boolean {
  try {
    const { hostname } = new URL(String(baseUrl));
    return LOOPBACK_HOSTNAMES.has(hostname);
  } catch {
    return false;
  }
}

/** 纯函数：只读环境变量，便于单测；不产生日志/副作用。 */
export function readVmConfig(env: Record<string, string | undefined> = process.env): VmConfig {
  const latency = parseLatencyOffset(env.VM_LATENCY_OFFSET);
  if (!parseVmEnabled(env.VM_ENABLED).enabled) {
    return {
      enabled: false,
      reason: 'disabled',
      latencyOffsetSeconds: latency.seconds,
    };
  }
  const parsed = parseVmUrl(env.VM_URL);
  if (!parsed.ok) {
    return {
      enabled: false,
      reason: parsed.reason,
      latencyOffsetSeconds: latency.seconds,
    };
  }
  return {
    enabled: true,
    baseUrl: parsed.baseUrl,
    loopback: isLoopbackAddress(parsed.baseUrl),
    latencyOffsetSeconds: latency.seconds,
    queueMax: parseQueueMax(env.VM_QUEUE_MAX),
    writeTimeoutMs: VM_DEFAULTS.writeTimeoutMs,
    backoffMs: VM_DEFAULTS.backoffMs,
    queryTimeoutMs: VM_DEFAULTS.queryTimeoutMs,
    responseLimitBytes: VM_DEFAULTS.responseLimitBytes,
    cacheTtlMs: VM_DEFAULTS.cacheTtlMs,
    cacheMaxEntries: VM_DEFAULTS.cacheMaxEntries,
  };
}

let cachedConfig: VmConfig | null = null;

/** 进程内单次解析；非法/非 loopback/延迟参数非法只记类别，不打印原始值。 */
export function getVmConfig(): VmConfig {
  if (cachedConfig) return cachedConfig;
  if (!parseLatencyOffset(process.env.VM_LATENCY_OFFSET).valid) {
    logger.warn('VM_LATENCY_OFFSET 延迟参数非法，已回退 10 秒', {
      category: 'invalid_latency_offset',
    });
  }
  if (!parseVmEnabled(process.env.VM_ENABLED).valid) {
    logger.warn('VM_ENABLED 值非法，按默认启用 VictoriaMetrics', {
      category: 'invalid_vm_enabled',
    });
  }
  const config = readVmConfig(process.env);
  if (!config.enabled && config.reason === 'invalid_url') {
    logger.warn('VM_URL 非法，VictoriaMetrics 集成已禁用', { category: 'invalid_url' });
  }
  if (!config.enabled && config.reason === 'non_loopback') {
    logger.warn('VM_URL 非 loopback，VictoriaMetrics 集成已禁用', { category: 'non_loopback' });
  }
  cachedConfig = config;
  return config;
}

export function resetVmConfigForTest(): void {
  cachedConfig = null;
}
