import {
  COUNT_TOKENS_NEGATIVE_TTL_MS,
  MAX_ASR_BODY_BYTES,
  MAX_ASR_CONCURRENT,
  MAX_ASR_INFLIGHT_BYTES,
} from './constants.js';

/*
 * 每实例网关内存状态（B5a）：冷却、ASR 并发/在途字节、count_tokens 负缓存、
 * 权重抽样随机源。3.0 装配为每个 app 创建一个实例；旧 HTTP 门面继续使用
 * 本模块底部的默认实例，保持旧导出签名与测试语义不变。
 */

function createCapacityState() {
  let requests = 0;
  let bytes = 0;
  function acquire(declaredBytes = 0) {
    const declared = Number(declaredBytes);
    const reservation =
      Number.isFinite(declared) && declared > 0
        ? Math.min(Math.ceil(declared), MAX_ASR_BODY_BYTES)
        : MAX_ASR_BODY_BYTES;
    if (requests >= MAX_ASR_CONCURRENT || bytes + reservation > MAX_ASR_INFLIGHT_BYTES) {
      return null;
    }
    requests += 1;
    bytes += reservation;
    let released = false;
    return function release() {
      if (released) return;
      released = true;
      requests = Math.max(0, requests - 1);
      bytes = Math.max(0, bytes - reservation);
    };
  }
  return {
    acquire,
    state: () => ({ requests, bytes }),
    reset() {
      requests = 0;
      bytes = 0;
    },
  };
}

function createCooldownState(now) {
  const cooldowns = new Map();
  return {
    get: (id) => cooldowns.get(id) || 0,
    set: (id, until) => cooldowns.set(id, Number(until) || 0),
    clear: (id) => cooldowns.delete(id),
    mark(id, status) {
      const duration = status === 429 ? 30_000 : status >= 500 || !status ? 15_000 : 10_000;
      cooldowns.set(id, now() + duration);
    },
    reset: () => cooldowns.clear(),
  };
}

function createCountTokensState(now) {
  const untils = new Map();
  return {
    mark(id) {
      untils.set(id, now() + COUNT_TOKENS_NEGATIVE_TTL_MS);
    },
    isUnsupported(id, current = now()) {
      const until = untils.get(id) || 0;
      if (until > current) return true;
      if (until) untils.delete(id);
      return false;
    },
    reset: () => untils.clear(),
  };
}

function createRandomState() {
  let randomSource = Math.random;
  return {
    set(fn) {
      randomSource = typeof fn === 'function' ? fn : Math.random;
    },
    next() {
      let value;
      try {
        value = Number(randomSource());
      } catch {
        return 0;
      }
      if (!Number.isFinite(value) || value <= 0) return 0;
      if (value >= 1) return 1 - Number.EPSILON;
      return value;
    },
    reset() {
      randomSource = Math.random;
    },
  };
}

function createStateCore({ now = Date.now } = {}) {
  const capacity = createCapacityState();
  const cooldowns = createCooldownState(now);
  const countTokens = createCountTokensState(now);
  const random = createRandomState();
  return {
    now,
    acquireAsrCapacity: capacity.acquire,
    asrCapacityState: capacity.state,
    getCooldownUntil: cooldowns.get,
    setCooldownUntil: cooldowns.set,
    clearCooldownUntil: cooldowns.clear,
    markCooldown: cooldowns.mark,
    clearCooldown: cooldowns.clear,
    markCountTokensUnsupported: countTokens.mark,
    isCountTokensUnsupported: countTokens.isUnsupported,
    setRandomSource: random.set,
    nextRandom: random.next,
    reset() {
      capacity.reset();
      cooldowns.reset();
      countTokens.reset();
      random.reset();
    },
  };
}

/** 3.0 装配用：每个 app 一份，互不影响。 */
export function createGatewayState(options = {}) {
  return createStateCore(options);
}

/* ------------------------------------------------------------------ */
/* 旧 HTTP 门面默认实例（保持旧导出签名）                               */
/* ------------------------------------------------------------------ */

export const legacyGatewayState = createStateCore();
const legacyState = legacyGatewayState;

export const acquireAsrCapacity = (declaredBytes = 0) =>
  legacyState.acquireAsrCapacity(declaredBytes);
export const asrCapacityState = () => legacyState.asrCapacityState();
export const getCooldownUntil = (resourceId) => legacyState.getCooldownUntil(resourceId);
export const setCooldownUntil = (resourceId, until) =>
  legacyState.setCooldownUntil(resourceId, until);
export const clearCooldownUntil = (resourceId) => legacyState.clearCooldownUntil(resourceId);
export const markCooldown = (resourceId, status) => legacyState.markCooldown(resourceId, status);
export const clearCooldown = (resourceId) => legacyState.clearCooldown(resourceId);
export const markCountTokensUnsupported = (resourceId) =>
  legacyState.markCountTokensUnsupported(resourceId);
export const isCountTokensUnsupported = (resourceId, now = Date.now()) =>
  legacyState.isCountTokensUnsupported(resourceId, now);
export const setAiGatewayRandomSource = (fn) => legacyState.setRandomSource(fn);
export const nextRandom = () => legacyState.nextRandom();
export const resetAiGatewayState = () => legacyState.reset();
