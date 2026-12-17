/*
 * AI 密钥配额（RPM/TPM/并发）与密钥准入顺序（聚合预算 → 密钥预算 → 配额）。
 * - 以不可变密钥 id 为键；轮换/停用保留，删除/关闭配额丢弃，重启清零；
 * - 预算/配额读取异常显式 fail-open，只记录 aggregateId/keyId/name/code；
 * - 准入是单一同步操作（并发→RPM→TPM 检查并预留），被拒不消耗任何额度；
 * - 不写数据库、不缓存密钥明文、不记录密钥名称。
 */
import { HttpError } from '../../../infra/errors.js';
import { cleanAttributionText } from '../../../shared/ai/attribution.js';
import { AI_CORS_HEADERS } from '../../ai-gateway/constants.js';
import { createBudgetGuard } from '../../ai-gateway/usage/budget-factory.js';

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

/** 密钥配额拒绝错误（沿用原有 429 文案/头/错误码）。 */
export function quotaError(code: string, retryAfter: unknown) {
  const seconds = Math.min(60, Math.max(1, Number(retryAfter) || 1));
  const message =
    code === QUOTA_ERROR_CODES.rpm
      ? `访问密钥请求频率超限，请 ${seconds} 秒后重试`
      : code === QUOTA_ERROR_CODES.tpm
        ? `访问密钥 Token 速率超限，请 ${seconds} 秒后重试`
        : '访问密钥并发超限，请 1 秒后重试';
  return new HttpError(429, message, {
    code,
    headers: { ...AI_CORS_HEADERS, 'Retry-After': String(seconds) },
    error: { code, retryAfter: seconds },
  });
}

interface AdmissionRuntime {
  now(): number;
  checkBudgetScope(args: Record<string, unknown>): unknown;
  budgetHttpError(block: unknown): HttpError;
  readAccessKeyBudget?(keyId: unknown): unknown;
}

interface AdmissionAggregate {
  id?: unknown;
  name?: unknown;
  config?: { budget?: unknown } | null;
}

interface AdmissionKey {
  id: number;
  name?: unknown;
  quota: QuotaLimits | null;
}

interface AdmissionContext {
  aggregate?: AdmissionAggregate | null;
  accessKey: AdmissionKey | null;
  quotaTokenRoute: boolean;
  quotaState: ReturnType<typeof createGatewayQuota>;
  runtime: AdmissionRuntime;
  res: { once(event: string, listener: () => void): unknown };
}

/** 密钥级预算检查：每次直读 DB 的 budget_json，读取/判定异常 fail-open。 */
function checkKeyBudget(
  gw: AdmissionContext,
  guard: ReturnType<typeof createBudgetGuard>,
  aggregateId: unknown,
  aggregateName: string,
  key: AdmissionKey,
) {
  const keyName = `${aggregateName} · ${cleanAttributionText(key.name, 40)}`;
  return guard({ aggregateId, keyId: key.id, name: keyName }, () => {
    if (typeof gw.runtime.readAccessKeyBudget !== 'function') return null;
    const budget = gw.runtime.readAccessKeyBudget(key.id);
    if (!budget) return null;
    return gw.runtime.checkBudgetScope({
      scopeType: 'key',
      scopeId: key.id,
      name: keyName,
      budget,
      tokenBudget: true,
      current: gw.runtime.now(),
    });
  });
}

function checkAggregateBudget(
  gw: AdmissionContext,
  guard: ReturnType<typeof createBudgetGuard>,
  aggregateId: unknown,
  aggregateName: string,
) {
  return guard({ aggregateId, name: aggregateName }, () =>
    gw.runtime.checkBudgetScope({
      scopeType: 'aggregate',
      scopeId: aggregateId,
      name: aggregateName,
      budget: gw.aggregate?.config?.budget,
      tokenBudget: true,
      current: gw.runtime.now(),
    }),
  );
}

function enforceKeyQuota(gw: AdmissionContext, key: AdmissionKey) {
  if (!key.quota || !key.quota.enabled) {
    gw.quotaState.forget(key.id);
    return null;
  }
  const decision = gw.quotaState.checkAndAcquire({
    keyId: key.id,
    quota: key.quota,
    checkTpm: Boolean(gw.quotaTokenRoute),
  });
  if (!decision.ok) return quotaError(decision.code || '', decision.retryAfter);
  const slot = decision.slot;
  if (slot) {
    const release = () => {
      gw.quotaState.release(slot);
    };
    gw.res.once('finish', release);
    gw.res.once('close', release);
  }
  return null;
}

/**
 * 准入顺序：聚合预算 → 密钥级预算（quota 未启用也执行）→ 密钥 RPM/TPM/并发配额。
 * 返回错误则请求被拒绝且未触达上游；预算读取异常由 guard fail-open 放行。
 */
export function createAccessAdmission({
  guard = createBudgetGuard(),
}: { guard?: ReturnType<typeof createBudgetGuard> } = {}) {
  return function enforceAccessQuota(gw: AdmissionContext): HttpError | null {
    const aggregateId = gw.aggregate?.id || 0;
    const aggregateName = String(gw.aggregate?.name || '');
    const aggregateBlock = checkAggregateBudget(gw, guard, aggregateId, aggregateName);
    if (aggregateBlock) return gw.runtime.budgetHttpError(aggregateBlock);
    const key = gw.accessKey;
    if (!key) return null;
    const keyBlock = checkKeyBudget(gw, guard, aggregateId, aggregateName, key);
    if (keyBlock) return gw.runtime.budgetHttpError(keyBlock);
    return enforceKeyQuota(gw, key);
  };
}
