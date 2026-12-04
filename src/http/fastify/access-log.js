/*
 * 访问日志（B1-AC-05）：
 * - 只有路由 config.accessLog === true（严格布尔）才记录；未匹配 404 不记；
 * - onRequest 建上下文；onResponse + raw finish/close + onRequestAbort 多路 finalize，幂等只记一次；
 * - reply.hijack() 后仍记录；!writableFinished 且断开记 499，否则实际状态；
 * - bytes 用 socket.bytesWritten 差值；firstByteMs 由包装 raw.writeHead/write/end 记录；
 * - 路径去 query/解码一次/去尾斜杠/剥 C0/DEL/视频签名占位；sink 抛错不影响响应。
 */
import { resolveClientIp } from '../../infra/client-ip.js';
import { moduleLogger } from '../../infra/logger.js';

const LOG_MODULE = 'access-log';
const MAX_PATH_LENGTH = 500;
const MAX_USER_AGENT_LENGTH = 300;
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/g; // eslint-disable-line no-control-regex -- 有意剥离 C0/DEL，防日志伪造
const SIGNED_VIDEO_PATTERN =
  /\/v1\/videos\/sdv1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}(?=\/content(?:\/|$)|$)/g;

/** 路径脱敏：去 query、解码一次、去尾斜杠、剥控制字符、视频签名替换 [signed]。 */
export function sanitizeAccessPath(url) {
  let pathname = String(url ?? '').split('?')[0] || '/';
  try {
    pathname = decodeURIComponent(pathname);
  } catch {
    // 非法编码保留原样；路由层会拒绝该请求。
  }
  pathname = pathname.replace(CONTROL_PATTERN, '');
  pathname = pathname.replace(/\/+$/, '') || '/';
  pathname = pathname.replace(SIGNED_VIDEO_PATTERN, '/v1/videos/[signed]');
  return pathname.slice(0, MAX_PATH_LENGTH);
}

export function sanitizeUserAgent(value) {
  if (typeof value !== 'string') return '';
  return value.replace(CONTROL_PATTERN, '').slice(0, MAX_USER_AGENT_LENGTH);
}

function defaultSink(record) {
  moduleLogger(LOG_MODULE).info('access', record);
}

function defaultErrorSink(record) {
  moduleLogger(LOG_MODULE).error('访问日志写入失败', record);
}

function recordSafely(sink, record, errorSink, requestId) {
  try {
    sink(record);
  } catch {
    try {
      errorSink({ name: 'AccessLogSinkError', requestId });
    } catch {
      // 日志错误本身不再递归记录。
    }
  }
}

function wrapFirstByte(raw, state) {
  for (const method of ['writeHead', 'write', 'end']) {
    const original = raw[method];
    if (typeof original !== 'function') continue;
    raw[method] = function wrapped(...args) {
      if (!state.firstByteAt) state.firstByteAt = process.hrtime.bigint();
      return original.apply(this, args);
    };
  }
}

function buildRecord(state, reply) {
  const raw = reply.raw;
  const aborted = !raw.writableFinished;
  const status = aborted ? 499 : Number(raw.statusCode) || Number(reply.statusCode) || 0;
  const socket = state.socket;
  const written = socket?.bytesWritten ?? state.bytesStart;
  const bytes = Math.max(0, written - state.bytesStart);
  const durationMs = Number(process.hrtime.bigint() - state.startedAt) / 1e6;
  const firstByteMs =
    state.firstByteAt === null ? null : Number(state.firstByteAt - state.startedAt) / 1e6;
  return {
    createdAt: state.createdAt,
    method: state.method,
    path: state.path,
    status,
    bytes,
    durationMs,
    ip: state.ip,
    userAgent: state.userAgent,
    requestId: state.requestId,
    firstByteMs,
  };
}

function attachAccessLog(request, reply, { sink, errorSink, finalizers }) {
  const raw = reply.raw;
  const state = {
    startedAt: process.hrtime.bigint(),
    createdAt: new Date().toISOString(),
    socket: raw.socket,
    bytesStart: raw.socket?.bytesWritten || 0,
    firstByteAt: null,
    method: String(request.method || ''),
    path: sanitizeAccessPath(request.raw?.url),
    ip: resolveClientIp(request.raw),
    userAgent: sanitizeUserAgent(request.raw?.headers?.['user-agent']),
    requestId: String(request.id || ''),
  };
  let finalized = false;
  const finalize = () => {
    if (finalized) return;
    finalized = true;
    recordSafely(sink, buildRecord(state, reply), errorSink, state.requestId);
  };
  wrapFirstByte(raw, state);
  raw.once('finish', finalize);
  raw.once('close', finalize);
  finalizers.set(request, finalize);
}

export function registerAccessLog(app, { sink, errorSink } = {}) {
  const logSink = typeof sink === 'function' ? sink : defaultSink;
  const failSink = typeof errorSink === 'function' ? errorSink : defaultErrorSink;
  const finalizers = new WeakMap();
  app.addHook('onRequest', async (request, reply) => {
    if (request.routeOptions?.config?.accessLog !== true) return;
    attachAccessLog(request, reply, { sink: logSink, errorSink: failSink, finalizers });
  });
  app.addHook('onResponse', async (request) => {
    finalizers.get(request)?.();
  });
  app.addHook('onRequestAbort', async (request) => {
    finalizers.get(request)?.();
  });
}
