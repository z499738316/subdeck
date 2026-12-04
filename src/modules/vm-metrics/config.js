import { moduleLogger } from '../../infra/logger.js';

/*
 * VictoriaMetrics 集成配置（T2）。
 *
 * 关闭优先：VM_ENABLED 严格等于 '0' 时完全不写不查，即使 VM_URL 存在。
 * 地址边界：只允许 http(s)、无 userinfo/query/hash、路径只能是根；非法地址
 * 按禁用处理且只记一次类别日志（不打印地址）。非 loopback 允许但告警一次，
 * 实际部署默认注入 http://127.0.0.1:8428。
 */

export const VM_DEFAULTS = Object.freeze({
  url: 'http://127.0.0.1:8428',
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

export function parseQueueMax(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return VM_DEFAULTS.queueMax;
  const text = String(value).trim();
  if (!/^\d+$/.test(text)) return VM_DEFAULTS.queueMax;
  const parsed = Number(text);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return VM_DEFAULTS.queueMax;
  return Math.min(parsed, VM_DEFAULTS.queueMaxLimit);
}

/**
 * 解析 VM_URL。返回 { ok:true, baseUrl } 或 { ok:false, reason }；
 * 空值为 disabled（不是错误），非法格式为 invalid_url。
 */
export function parseVmUrl(raw) {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return { ok: false, reason: 'disabled' };
  let url;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, reason: 'invalid_url' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, reason: 'invalid_url' };
  }
  if (url.username || url.password) return { ok: false, reason: 'invalid_url' };
  if (url.search || url.hash) return { ok: false, reason: 'invalid_url' };
  if (url.pathname && url.pathname !== '/') return { ok: false, reason: 'invalid_url' };
  return { ok: true, baseUrl: `${url.protocol}//${url.host}` };
}

export function isLoopbackAddress(baseUrl) {
  try {
    const { hostname } = new URL(baseUrl);
    return (
      hostname === '127.0.0.1' ||
      hostname === '[::1]' ||
      hostname === '::1' ||
      hostname === 'localhost'
    );
  } catch {
    return false;
  }
}

/** 纯函数：只读环境变量，便于单测；不产生日志/副作用。 */
export function readVmConfig(env = process.env) {
  const enabledFlag = String(env.VM_ENABLED ?? '1').trim();
  if (enabledFlag === '0') {
    return { enabled: false, reason: 'disabled' };
  }
  const parsed = parseVmUrl(env.VM_URL);
  if (!parsed.ok) {
    return { enabled: false, reason: parsed.reason };
  }
  return {
    enabled: true,
    baseUrl: parsed.baseUrl,
    loopback: isLoopbackAddress(parsed.baseUrl),
    queueMax: parseQueueMax(env.VM_QUEUE_MAX),
    writeTimeoutMs: VM_DEFAULTS.writeTimeoutMs,
    backoffMs: VM_DEFAULTS.backoffMs,
    queryTimeoutMs: VM_DEFAULTS.queryTimeoutMs,
    responseLimitBytes: VM_DEFAULTS.responseLimitBytes,
    cacheTtlMs: VM_DEFAULTS.cacheTtlMs,
    cacheMaxEntries: VM_DEFAULTS.cacheMaxEntries,
  };
}

let cachedConfig = null;

/** 进程内单次解析；非法/非 loopback 只记一次类别，不打印地址。 */
export function getVmConfig() {
  if (cachedConfig) return cachedConfig;
  const config = readVmConfig(process.env);
  if (!config.enabled && config.reason === 'invalid_url') {
    logger.warn('VM_URL 非法，VictoriaMetrics 集成已禁用', { category: 'invalid_url' });
  }
  if (config.enabled && !config.loopback) {
    logger.warn('VM_URL 非 loopback，指标数据将离开本机', { category: 'non_loopback' });
  }
  cachedConfig = config;
  return config;
}

export function resetVmConfigForTest() {
  cachedConfig = null;
}
