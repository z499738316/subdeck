// 公开请求访问日志上下文（S6-6b-1 自 src/logs.js 搬入）。
import { resolveClientIp } from '../../../infra/client-ip.js';
import {
  finalizeAiCostContext,
  finalizeLogContext,
  omitCostDetailKeys,
} from '../../../infra/access-log-detail.js';
import { logsLogger } from './logger.js';
import { recordAccessLog } from './writer.js';

function accessIp(req) {
  return resolveClientIp(req);
}

/**
 * 访问日志路径脱敏：去掉 query、解码百分号编码、去掉尾斜杠，并把视频签名 ID
 * 替换为占位符。签名 ID 的 payload 可被 base64url 解码出 resourceId/upstreamId，
 * 不应当出现在应用日志里；解码后再匹配可覆盖 `%2E` 编码绕过。
 */
function sanitizeAccessPath(url) {
  let pathname = String(url || '').split('?')[0];
  try {
    pathname = decodeURIComponent(pathname);
  } catch {
    /* 非法编码保持原样；路由本身也会拒绝 */
  }
  pathname = pathname.replace(/\/+$/, '') || '/';
  // 解码可能引入控制字符（%0A/%0D/%00），先剥离再脱敏，避免日志伪造。
  pathname = pathname.replace(/[\u0000-\u001f\u007f]/g, ''); // eslint-disable-line no-control-regex -- 有意剥离 C0 控制字符和 DEL，防日志伪造
  return pathname.replace(
    /\/v1\/videos\/sdv1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}(?=\/content(?:\/|$)|$)/g,
    '/v1/videos/[signed]',
  );
}

/** 在公开内容路由入口调用，给本次响应挂上访问日志上下文。 */
export function trackAccess(req, res) {
  if (res._accessTrack) return res._accessTrack;
  const startedAt = process.hrtime.bigint();
  const createdAt = new Date().toISOString();
  const socket = res.socket;
  const socketStart = socket?.bytesWritten || 0;
  const state = { context: null, finalized: false };
  res._accessTrack = state;

  const finalize = (aborted) => {
    if (state.finalized) return;
    state.finalized = true;
    const context = state.context;
    if (!context || !context.kind) return;
    const status = aborted && !res.writableFinished ? 499 : Number(res.statusCode) || 0;
    const written = socket?.bytesWritten ?? socketStart;
    const bytes = Math.max(0, written - socketStart);
    const durationMs = Math.max(0, Number(process.hrtime.bigint() - startedAt) / 1e6);
    // 仅 AI 网关合成的 499 行补阶段上下文；其余行保持原字段不变。
    const logPath = sanitizeAccessPath(req.url);
    let rowContext = finalizeLogContext(context, {
      status,
      lifecycle: state.lifecycle,
      clientStarted: res.headersSent === true || bytes > 0,
    });
    try {
      rowContext = finalizeAiCostContext(rowContext, {
        status,
        method: req.method || '',
        path: logPath,
      });
    } catch (err) {
      // 兜底：只剥五个费用键，继续落库；不记 message/detail/请求内容。
      rowContext = { ...rowContext, detail: omitCostDetailKeys(rowContext?.detail) };
      logsLogger.warn('AI 费用键收尾过滤失败', {
        requestId:
          typeof rowContext?.detail?.request_id === 'string' ? rowContext.detail.request_id : '',
        errorName: err?.name,
        errorCode: err?.code,
      });
    }
    recordAccessLog({
      ...rowContext,
      createdAt,
      method: req.method || '',
      path: logPath,
      status,
      bytes,
      durationMs,
      ip: accessIp(req),
      userAgent: req.headers['user-agent'] || '',
    });
  };

  res.once('finish', () => finalize(false));
  res.once('close', () => finalize(!res.writableFinished));
  return state;
}

/**
 * 给已解析出目标的公开请求补充日志信息；可多次调用，detail 会合并。
 */
export function setAccessContext(res, context = {}) {
  const state = res._accessTrack;
  if (!state) return;
  const current = state.context || {};
  state.context = {
    ...current,
    ...context,
    detail: { ...(current.detail || {}), ...(context.detail || {}) },
  };
}

/**
 * AI 网关注册请求生命周期快照（仅用于 499 排障上下文）；未 trackAccess 时忽略。
 */
export function setAccessLifecycle(res, lifecycle) {
  const state = res._accessTrack;
  if (!state) return;
  state.lifecycle = lifecycle;
}
