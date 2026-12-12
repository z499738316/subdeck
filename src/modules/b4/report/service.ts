import { resolveClientIp } from '../../../infra/client-ip.js';
import { HttpError } from '../../../infra/errors.js';
import { extractBearerHostToken } from '../../../shared/host-token.js';
import {
  REPORT_BODY_LIMIT,
  REPORT_MIN_INTERVAL_MS,
  parseReportPayload,
} from '../../monitor-hosts/validation.js';
import type { HostReportPayload, HostRow } from '../hosts/store.js';
import { HOST_SECRET_MESSAGE } from '../hosts/token.js';

/*
 * 3.0-B4 公开主机上报（POST /api/v1/host/report，外部契约冻结）。
 *
 * 顺序是契约：per-IP 限流（鉴权前）→ Bearer hk_ 鉴权（校验前不读 body）→ 严格
 * application/json → 声明/实际 32KiB → 白名单/边界（400）→ 时间戳乱序（409，先于
 * 429）→ 同 token 15 秒（429 + 整数 Retry-After）→ 同一事务写采样与最后状态摘要
 * → 200（可选 upgrade）。401 对不存在/格式错/轮换/删除保持同一 body/headers。
 */

/** 公开上报的原始请求：headers + 异步 body 流（路由 raw hijack 传入）。 */
export interface ReportRawRequest {
  headers: Record<string, string | string[] | undefined>;
  [Symbol.asyncIterator](): AsyncIterableIterator<Buffer>;
}

export interface ReportResult {
  status?: number;
  message?: string;
  retryAfterSec?: number;
  upgrade?: unknown;
}

interface RateLimitDecision {
  allowed: boolean;
  retryAfterSec: number;
}

export interface ReportLimiter {
  consume(ip: unknown, now: number): RateLimitDecision;
}

interface HostTokenLookup {
  findByToken(token: string): HostRow | null;
}

interface ReportHostStore {
  findHostRowById(id: number): HostRow | null;
  recordHostReport(input: {
    hostRow: HostRow;
    payload: HostReportPayload;
    receivedMs: number;
  }): void;
}

export type BuildUpgradeFn = (args: {
  request: unknown;
  hostRow: HostRow;
  reportedAgentVersion: unknown;
  arch: unknown;
}) => unknown;

export type EnqueueMetricsFn = (
  host: { id: number; name: string; group_name: string },
  payload: HostReportPayload,
) => void;

interface ReportServiceState {
  clock: () => unknown;
  limiter: ReportLimiter;
  tokens: HostTokenLookup;
  store: ReportHostStore;
  enqueueMetrics: EnqueueMetricsFn | null;
  buildUpgrade: BuildUpgradeFn | null;
  reportMinIntervalMs: number;
}

interface ReportAuthResult {
  hostRow?: HostRow;
  status?: number;
  message?: string;
}

interface ReportServiceDeps {
  clock?: () => unknown;
  limiter: ReportLimiter;
  tokens: HostTokenLookup;
  store: ReportHostStore;
  enqueueMetrics?: EnqueueMetricsFn | null;
  buildUpgrade?: BuildUpgradeFn | null;
  reportMinIntervalMs?: number;
}

function isStrictJsonRequest(raw: ReportRawRequest): boolean {
  const value = raw.headers['content-type'];
  if (typeof value !== 'string') return false;
  return value.split(';', 1)[0].trim().toLowerCase() === 'application/json';
}

function declaredLength(raw: ReportRawRequest): number | null {
  const value = Number(raw.headers['content-length']);
  return Number.isFinite(value) ? value : null;
}

class PayloadTooLarge extends Error {}

async function readLimitedJson(raw: ReportRawRequest): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of raw) {
    size += chunk.length;
    if (size > REPORT_BODY_LIMIT) throw new PayloadTooLarge();
    chunks.push(chunk);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, '请求体不是合法 JSON');
  }
}

function unauthorized(): ReportResult {
  return { status: 401, message: '主机凭据无效' };
}

function rateLimitBeforeAuth(
  state: ReportServiceState,
  raw: ReportRawRequest,
): ReportResult | null {
  const limited = state.limiter.consume(resolveClientIp(raw), Number(state.clock()));
  if (limited.allowed) return null;
  return {
    status: 429,
    message: '请求过于频繁，请稍后重试',
    retryAfterSec: Math.max(1, Math.ceil(limited.retryAfterSec)),
  };
}

function authenticate(state: ReportServiceState, raw: ReportRawRequest): ReportAuthResult {
  const token = extractBearerHostToken(raw);
  if (!token) return unauthorized();
  let row: HostRow | null;
  try {
    row = state.tokens.findByToken(token);
  } catch (error) {
    if (error instanceof HttpError && error.status === 503) {
      return { status: 503, message: HOST_SECRET_MESSAGE };
    }
    throw error;
  }
  return row ? { hostRow: row } : unauthorized();
}

function reportTooFrequent(
  state: ReportServiceState,
  current: HostRow,
  now: number,
): ReportResult | null {
  if (current.last_seen_ms <= 0) return null;
  const elapsed = now - current.last_seen_ms;
  if (elapsed >= state.reportMinIntervalMs) return null;
  return {
    status: 429,
    message: '上报过于频繁，请按 60 秒周期上报',
    retryAfterSec: Math.max(1, Math.ceil((state.reportMinIntervalMs - elapsed) / 1000)),
  };
}

function upgradeOrNull(
  state: ReportServiceState,
  raw: ReportRawRequest,
  current: HostRow,
  payload: HostReportPayload,
): unknown {
  if (typeof state.buildUpgrade !== 'function') return null;
  try {
    return state.buildUpgrade({
      request: raw,
      hostRow: current,
      reportedAgentVersion: payload.agentVersion,
      arch: payload.snapshot.arch,
    });
  } catch {
    return null;
  }
}

function persistenceFailure(error: unknown): ReportResult {
  if (error instanceof PayloadTooLarge) return { status: 413, message: '请求体过大' };
  if (error instanceof HttpError) return { status: error.status, message: error.message };
  return { status: 500, message: '服务器内部错误' };
}

async function readAndValidate(
  state: ReportServiceState,
  raw: ReportRawRequest,
  authRow: HostRow,
): Promise<ReportResult> {
  if (!isStrictJsonRequest(raw)) {
    return { status: 415, message: '内容类型必须是 application/json' };
  }
  const length = declaredLength(raw);
  if (length !== null && length > REPORT_BODY_LIMIT) {
    return { status: 413, message: '请求体过大' };
  }
  let body: unknown;
  try {
    body = await readLimitedJson(raw);
  } catch (error) {
    return persistenceFailure(error);
  }
  const current = state.store.findHostRowById(authRow.id);
  if (!current || current.token_hash !== authRow.token_hash) return unauthorized();
  const now = Number(state.clock());
  let payload: HostReportPayload;
  try {
    payload = parseReportPayload(body, Math.floor(now / 1000));
  } catch (error) {
    return persistenceFailure(error);
  }
  if (payload.ts <= current.last_ts) {
    return { status: 409, message: '采样时间戳重复或乱序' };
  }
  const tooFrequent = reportTooFrequent(state, current, now);
  if (tooFrequent) return tooFrequent;
  try {
    state.store.recordHostReport({ hostRow: current, payload, receivedMs: now });
  } catch {
    return { status: 500, message: '服务器内部错误' };
  }
  if (typeof state.enqueueMetrics === 'function') {
    try {
      state.enqueueMetrics(
        { id: current.id, name: current.name, group_name: current.group_name },
        payload,
      );
    } catch {
      /* 指标入队失败不影响上报 */
    }
  }
  const upgrade = upgradeOrNull(state, raw, current, payload);
  return upgrade ? { status: 200, upgrade } : { status: 200 };
}

async function processReport(
  state: ReportServiceState,
  raw: ReportRawRequest,
): Promise<ReportResult> {
  const limited = rateLimitBeforeAuth(state, raw);
  if (limited) return limited;
  const auth = authenticate(state, raw);
  if (!auth.hostRow) return auth;
  return readAndValidate(state, raw, auth.hostRow);
}

export function createReportServices({
  clock = Date.now,
  limiter,
  tokens,
  store,
  enqueueMetrics = null,
  buildUpgrade = null,
  reportMinIntervalMs = REPORT_MIN_INTERVAL_MS,
}: ReportServiceDeps) {
  if (!limiter) throw new Error('createReportServices 需要 limiter');
  if (!tokens) throw new Error('createReportServices 需要 tokens');
  if (!store) throw new Error('createReportServices 需要 store');
  const state: ReportServiceState = {
    clock,
    limiter,
    tokens,
    store,
    enqueueMetrics,
    buildUpgrade,
    reportMinIntervalMs,
  };
  return { process: (raw: ReportRawRequest) => processReport(state, raw), limiter };
}
