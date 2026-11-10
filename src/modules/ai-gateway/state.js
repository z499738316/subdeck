import {
  COUNT_TOKENS_NEGATIVE_TTL_MS,
  MAX_ASR_BODY_BYTES,
  MAX_ASR_CONCURRENT,
  MAX_ASR_INFLIGHT_BYTES,
} from './constants.js';

const cooldowns = new Map();
const countTokensUnsupportedUntil = new Map();
let asrInflightRequests = 0;
let asrInflightBytes = 0;

/**
 * ASR 准入：成功返回 release 函数，容量不足返回 null。
 * 未带 Content-Length 的 chunked 上传按最大请求体预留，保证最坏情况也有上界。
 */
export function acquireAsrCapacity(declaredBytes = 0) {
  const declared = Number(declaredBytes);
  const reservation =
    Number.isFinite(declared) && declared > 0
      ? Math.min(Math.ceil(declared), MAX_ASR_BODY_BYTES)
      : MAX_ASR_BODY_BYTES;
  if (
    asrInflightRequests >= MAX_ASR_CONCURRENT ||
    asrInflightBytes + reservation > MAX_ASR_INFLIGHT_BYTES
  ) {
    return null;
  }
  asrInflightRequests += 1;
  asrInflightBytes += reservation;
  let released = false;
  return function releaseAsrCapacity() {
    if (released) return;
    released = true;
    asrInflightRequests = Math.max(0, asrInflightRequests - 1);
    asrInflightBytes = Math.max(0, asrInflightBytes - reservation);
  };
}

/** 只读快照，供测试与排障使用。 */
export function asrCapacityState() {
  return { requests: asrInflightRequests, bytes: asrInflightBytes };
}

/* ------------------------------------------------------------------ */
/* 模型冷却                                                            */
/* ------------------------------------------------------------------ */

export function getCooldownUntil(resourceId) {
  return cooldowns.get(resourceId) || 0;
}

export function setCooldownUntil(resourceId, until) {
  cooldowns.set(resourceId, Number(until) || 0);
}

export function clearCooldownUntil(resourceId) {
  cooldowns.delete(resourceId);
}

/** 按上游状态写入模型冷却：429 30s、5xx/网络 15s、其余 10s。 */
export function markCooldown(resourceId, status) {
  const duration = status === 429 ? 30_000 : status >= 500 || !status ? 15_000 : 10_000;
  cooldowns.set(resourceId, Date.now() + duration);
}

export function clearCooldown(resourceId) {
  cooldowns.delete(resourceId);
}

/* ------------------------------------------------------------------ */
/* count_tokens 负缓存                                                 */
/* ------------------------------------------------------------------ */

export function markCountTokensUnsupported(resourceId) {
  countTokensUnsupportedUntil.set(resourceId, Date.now() + COUNT_TOKENS_NEGATIVE_TTL_MS);
}

export function isCountTokensUnsupported(resourceId, now = Date.now()) {
  const until = countTokensUnsupportedUntil.get(resourceId) || 0;
  if (until > now) return true;
  if (until) countTokensUnsupportedUntil.delete(resourceId);
  return false;
}

/* ------------------------------------------------------------------ */
/* 权重抽样随机源                                                       */
/* ------------------------------------------------------------------ */

// 权重抽样使用的随机源：默认 Math.random，测试可注入确定性序列。
let randomSource = Math.random;

/** 测试用：注入确定性随机源；传非函数时恢复 Math.random。 */
export function setAiGatewayRandomSource(fn) {
  randomSource = typeof fn === 'function' ? fn : Math.random;
}

/** 读取一次随机值并安全夹到 [0, 1)，避免注入源返回越界/非数值破坏抽样。 */
export function nextRandom() {
  let value;
  try {
    value = Number(randomSource());
  } catch {
    return 0;
  }
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value >= 1) return 1 - Number.EPSILON;
  return value;
}

/** 测试用：重置网关全部内存状态（上游 key 与告警由各自模块负责）。 */
export function resetAiGatewayState() {
  cooldowns.clear();
  countTokensUnsupportedUntil.clear();
  randomSource = Math.random;
  asrInflightRequests = 0;
  asrInflightBytes = 0;
}
