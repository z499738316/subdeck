/*
 * AI 密钥配额（RPM/TPM/并发）：进程内固定 60 秒窗口与并发计数。
 *
 * - 以不可变密钥 id 为键；轮换/停用保留，删除/关闭配额丢弃，重启清零；
 * - 关闭配额由管理端 PATCH 立即 forget，不等下一次请求；关闭期间不检查、不计数；
 * - 准入是单一同步操作（并发→RPM→TPM 检查并预留），被拒不消耗任何额度；
 * - 槽位 release 幂等，由调用方挂 finish/close 等所有结束路径；被丢弃的旧状态
 *   在途结束时只减自身，不影响重新开启后的新状态；
 * - 不写数据库、不缓存密钥明文、不记录密钥名称。
 */
const WINDOW_MS = 60_000;
const MAX_STATES = 10_000;

/** 单个密钥的固定窗口状态（仅内存）。 */
interface QuotaState {
  windowStart: number;
  requests: number;
  tokens: number;
  inflight: number;
}

/** 密钥配额配置：字段来自管理端写入，非法值由既有守卫（finiteLimit）处理。 */
export interface QuotaLimits {
  enabled?: unknown;
  concurrency?: unknown;
  rpm?: unknown;
  tpm?: unknown;
}

/** 并发槽位：持有旧状态引用，释放只减旧状态。 */
export interface QuotaSlot {
  keyId: number;
  state: QuotaState;
  released: boolean;
}

interface AcquireOptions {
  keyId: unknown;
  quota: QuotaLimits | null;
  checkTpm: boolean;
  current: number;
}

interface AcquireInput {
  keyId: unknown;
  quota: QuotaLimits | null;
  checkTpm?: boolean;
}

/** 准入结果：放行带可空槽位；拒绝分支运行期必然带错误码与 Retry-After 秒数。 */
interface AcquireResult {
  ok: boolean;
  slot?: QuotaSlot | null;
  code?: string;
  retryAfter?: number;
}

// 三个公开错误码的唯一常量来源：执行层、契约与测试都从这里取，避免漂移。
export const QUOTA_ERROR_CODES = Object.freeze({
  rpm: 'ai_rpm_exceeded',
  tpm: 'ai_tpm_exceeded',
  concurrency: 'ai_concurrency_exceeded',
});
export const QUOTA_ERROR_CODE_LIST = Object.freeze(Object.values(QUOTA_ERROR_CODES));

function remainingSeconds(windowStart: number, now: number) {
  const left = Math.ceil((windowStart + WINDOW_MS - now) / 1000);
  return Math.min(60, Math.max(1, left));
}

function finiteLimit(value: unknown) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function prune(states: Map<number, QuotaState>) {
  if (states.size <= MAX_STATES) return;
  for (const key of states.keys()) {
    if (states.size <= Math.floor(MAX_STATES * 0.9)) break;
    states.delete(key);
  }
}

function resetWindow(state: QuotaState, current: number) {
  if (current - state.windowStart >= WINDOW_MS) {
    state.windowStart = current;
    state.requests = 0;
    state.tokens = 0;
  }
}

function validId(keyId: unknown) {
  const id = Number(keyId);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function acquire(
  states: Map<number, QuotaState>,
  { keyId, quota, checkTpm, current }: AcquireOptions,
): AcquireResult {
  const id = Number(keyId);
  if (!quota || !quota.enabled || !validId(id)) {
    if (validId(id)) states.delete(id);
    return { ok: true, slot: null };
  }
  let state = states.get(id);
  if (!state) {
    state = { windowStart: current, requests: 0, tokens: 0, inflight: 0 };
    states.set(id, state);
    prune(states);
  }
  resetWindow(state, current);
  const concurrency = finiteLimit(quota.concurrency);
  const rpm = finiteLimit(quota.rpm);
  const tpm = finiteLimit(quota.tpm);
  const retryAfter = remainingSeconds(state.windowStart, current);
  if (concurrency !== null && state.inflight >= concurrency) {
    return { ok: false, code: QUOTA_ERROR_CODES.concurrency, retryAfter: 1 };
  }
  if (rpm !== null && state.requests >= rpm) {
    return { ok: false, code: QUOTA_ERROR_CODES.rpm, retryAfter };
  }
  if (checkTpm !== false && tpm !== null && state.tokens >= tpm) {
    return { ok: false, code: QUOTA_ERROR_CODES.tpm, retryAfter };
  }
  state.requests += 1;
  let slot = null;
  if (concurrency !== null) {
    state.inflight += 1;
    // 槽位持有状态引用：配额关闭/删除后旧状态被丢弃，在途请求结束时只减旧状态，
    // 不会误减重新开启后新建状态里的并发计数。
    slot = { keyId: id, state, released: false };
  }
  return { ok: true, slot };
}

function releaseState(slot: QuotaSlot | null) {
  if (!slot || slot.released) return;
  slot.released = true;
  const state = slot.state;
  if (state) state.inflight = Math.max(0, state.inflight - 1);
}

function recordTokens(
  states: Map<number, QuotaState>,
  keyId: unknown,
  tokens: unknown,
  current: number,
) {
  const id = validId(keyId);
  const amount = Number(tokens);
  if (!id || !Number.isFinite(amount) || amount <= 0) return;
  const state = states.get(id);
  if (!state) return;
  resetWindow(state, current);
  state.tokens += Math.round(amount);
}

export function createGatewayQuota({ now = Date.now }: { now?: () => number } = {}) {
  const states = new Map<number, QuotaState>();
  const clock = () => Number(now());
  return {
    checkAndAcquire: ({ keyId, quota, checkTpm = true }: AcquireInput) =>
      acquire(states, { keyId, quota, checkTpm, current: clock() }),
    release: (slot: QuotaSlot | null) => releaseState(slot),
    recordUsage: (keyId: unknown, tokens: unknown) => recordTokens(states, keyId, tokens, clock()),
    forget: (keyId: unknown) => {
      const id = validId(keyId);
      if (id) states.delete(id);
    },
    snapshot: (keyId: unknown) => {
      const state = states.get(Number(keyId));
      return state ? { ...state } : null;
    },
  };
}
