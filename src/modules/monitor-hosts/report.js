import { resolveClientIp } from '../../infra/client-ip.js';
import { enqueueHostReportMetrics } from '../vm-metrics/service.js';
import { consumeReportRate } from './rate-limit.js';
import { recordHostReport, findHostRowById } from './store.js';
import { extractBearerHostToken, findHostByToken } from './token.js';
import { buildUpgradeCommand } from './upgrade-command.js';
import { REPORT_BODY_LIMIT, REPORT_MIN_INTERVAL_MS, parseReportPayload } from './validation.js';

/*
 * 公开上报端点的业务处理（不直接依赖 http 层，结果由 handler 写出）。
 *
 * 顺序是契约：per-IP 限流（鉴权前）→ Bearer hk_ 鉴权（校验前不读 body）→ 严格
 * application/json → 32 KiB → 白名单/边界（400，HttpError 上抛）→ 时间戳乱序
 * （409，先于 429）→ 同 token 15 秒内（429 + Retry-After）→ 同一事务写采样与
 * 最后状态摘要。401 对不存在/格式错/轮换/删除保持同一 body/headers。
 */

function isStrictJsonRequest(req) {
  const raw = req.headers['content-type'];
  if (typeof raw !== 'string') return false;
  const mediaType = raw.split(';', 1)[0].trim().toLowerCase();
  return mediaType === 'application/json';
}

/** 1. per-IP 限流在鉴权之前生效，未鉴权请求也计入。 */
function rateLimitBeforeAuth(req) {
  const limited = consumeReportRate(resolveClientIp(req));
  if (limited.allowed) return null;
  return {
    status: 429,
    message: '请求过于频繁，请稍后重试',
    retryAfterSec: limited.retryAfterSec,
  };
}

/** 2. 只接受 Authorization: Bearer hk_...；其他凭据一律 401。 */
function authenticateReport(req) {
  const token = extractBearerHostToken(req);
  if (!token) return { status: 401 };
  let hostRow;
  try {
    hostRow = findHostByToken(token);
  } catch (error) {
    if (error?.code === 'SECRET_KEY_MISSING') {
      return { status: 503, message: error.message };
    }
    throw error;
  }
  return hostRow ? { hostRow } : { status: 401 };
}

/**
 * 3. 严格 JSON + 请求体上限；token 校验前不读 body。读取期间可能发生轮换/删除：
 * 在同步段重读一次，避免用陈旧行判定时序。
 */
async function readReportBody(req, readJson, hostRow) {
  if (!isStrictJsonRequest(req)) {
    return { status: 415, message: '内容类型必须是 application/json' };
  }
  const declaredLength = Number(req.headers['content-length']);
  if (Number.isFinite(declaredLength) && declaredLength > REPORT_BODY_LIMIT) {
    return { status: 413, message: '请求体过大' };
  }
  const body = await readJson(req, REPORT_BODY_LIMIT);
  const current = findHostRowById(hostRow.id);
  if (!current || current.token_hash !== hostRow.token_hash) return { status: 401 };
  return { current, body };
}

/** 5. 同一 token 两次被接受的间隔 < 15 秒（按服务端接收时间）。 */
function reportTooFrequent(current, nowMs) {
  if (current.last_seen_ms <= 0) return null;
  const elapsed = nowMs - current.last_seen_ms;
  if (elapsed >= REPORT_MIN_INTERVAL_MS) return null;
  return {
    status: 429,
    message: '上报过于频繁，请按 60 秒周期上报',
    retryAfterSec: (REPORT_MIN_INTERVAL_MS - elapsed) / 1000,
  };
}

/** 升级指令只追加在 200 成功路径；生成失败不影响上报（fail closed 省略）。 */
function upgradeOrNull(req, current, payload) {
  try {
    return buildUpgradeCommand({
      req,
      hostRow: current,
      agentVersion: payload.agentVersion,
      arch: payload.snapshot.arch,
    });
  } catch {
    return null;
  }
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {(req: object, limit: number) => Promise<unknown>} readJson 注入的 JSON 读取器
 * @returns {Promise<{status:number,message?:string,retryAfterSec?:number}>}
 */
export async function processHostReport(req, readJson) {
  const limited = rateLimitBeforeAuth(req);
  if (limited) return limited;

  const auth = authenticateReport(req);
  if (!auth.hostRow) return auth;

  const read = await readReportBody(req, readJson, auth.hostRow);
  if (read.status) return read;
  const { current, body } = read;

  const nowMs = Date.now();
  const payload = parseReportPayload(body, Math.floor(nowMs / 1000));
  // 4. 重放/乱序优先于频率限制。
  if (payload.ts <= current.last_ts) {
    return { status: 409, message: '采样时间戳重复或乱序' };
  }
  const tooFrequent = reportTooFrequent(current, nowMs);
  if (tooFrequent) return tooFrequent;

  recordHostReport({ hostRow: current, payload, receivedMs: nowMs });
  // SQLite 事务已提交：异步追加 VM 指标；入队同步且吞错，不影响上报响应。
  // 只传写入所需的标签字段，不把含 token_* 的完整主机行交给 vm-metrics。
  enqueueHostReportMetrics(
    { id: current.id, name: current.name, group_name: current.group_name },
    payload,
  );
  const upgrade = upgradeOrNull(req, current, payload);
  return upgrade ? { status: 200, upgrade } : { status: 200 };
}
