import { resolveClientIp } from '../../../infra/client-ip.js';
import { HttpError } from '../../../infra/errors.js';
import { extractBearerHostToken } from '../../../shared/host-token.js';
import {
  REPORT_BODY_LIMIT,
  REPORT_MIN_INTERVAL_MS,
  parseReportPayload,
} from '../../monitor-hosts/validation.js';
import { HOST_SECRET_MESSAGE } from '../hosts/token.js';

/*
 * 3.0-B4 公开主机上报（POST /api/v1/host/report，外部契约冻结）。
 *
 * 顺序是契约：per-IP 限流（鉴权前）→ Bearer hk_ 鉴权（校验前不读 body）→ 严格
 * application/json → 声明/实际 32KiB → 白名单/边界（400）→ 时间戳乱序（409，先于
 * 429）→ 同 token 15 秒（429 + 整数 Retry-After）→ 同一事务写采样与最后状态摘要
 * → 200（可选 upgrade）。401 对不存在/格式错/轮换/删除保持同一 body/headers。
 */

function isStrictJsonRequest(raw) {
  const value = raw.headers['content-type'];
  if (typeof value !== 'string') return false;
  return value.split(';', 1)[0].trim().toLowerCase() === 'application/json';
}

function declaredLength(raw) {
  const value = Number(raw.headers['content-length']);
  return Number.isFinite(value) ? value : null;
}

class PayloadTooLarge extends Error {}

async function readLimitedJson(raw) {
  const chunks = [];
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

function unauthorized() {
  return { status: 401, message: '主机凭据无效' };
}

function rateLimitBeforeAuth(state, raw) {
  const limited = state.limiter.consume(resolveClientIp(raw), Number(state.clock()));
  if (limited.allowed) return null;
  return {
    status: 429,
    message: '请求过于频繁，请稍后重试',
    retryAfterSec: Math.max(1, Math.ceil(limited.retryAfterSec)),
  };
}

function authenticate(state, raw) {
  const token = extractBearerHostToken(raw);
  if (!token) return unauthorized();
  let row;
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

function reportTooFrequent(state, current, now) {
  if (current.last_seen_ms <= 0) return null;
  const elapsed = now - current.last_seen_ms;
  if (elapsed >= state.reportMinIntervalMs) return null;
  return {
    status: 429,
    message: '上报过于频繁，请按 60 秒周期上报',
    retryAfterSec: Math.max(1, Math.ceil((state.reportMinIntervalMs - elapsed) / 1000)),
  };
}

function upgradeOrNull(state, raw, current, payload) {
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

function persistenceFailure(error) {
  if (error instanceof PayloadTooLarge) return { status: 413, message: '请求体过大' };
  if (error instanceof HttpError) return { status: error.status, message: error.message };
  return { status: 500, message: '服务器内部错误' };
}

async function readAndValidate(state, raw, authRow) {
  if (!isStrictJsonRequest(raw)) {
    return { status: 415, message: '内容类型必须是 application/json' };
  }
  const length = declaredLength(raw);
  if (length !== null && length > REPORT_BODY_LIMIT) {
    return { status: 413, message: '请求体过大' };
  }
  let body;
  try {
    body = await readLimitedJson(raw);
  } catch (error) {
    return persistenceFailure(error);
  }
  const current = state.store.findHostRowById(authRow.id);
  if (!current || current.token_hash !== authRow.token_hash) return unauthorized();
  const now = Number(state.clock());
  let payload;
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

async function processReport(state, raw) {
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
}) {
  if (!limiter) throw new Error('createReportServices 需要 limiter');
  if (!tokens) throw new Error('createReportServices 需要 tokens');
  if (!store) throw new Error('createReportServices 需要 store');
  const state = {
    clock,
    limiter,
    tokens,
    store,
    enqueueMetrics,
    buildUpgrade,
    reportMinIntervalMs,
  };
  return { process: (raw) => processReport(state, raw), limiter };
}
