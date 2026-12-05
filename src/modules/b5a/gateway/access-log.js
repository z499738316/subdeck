/*
 * B5a `/cc` 访问日志：每实例 writer（3.0 db 注入）+ 每请求上下文。
 * 字段口径与旧 AI 网关一致；499 只追加 abort_* 与密钥标识；
 * 不写请求体/工具参数/完整 IP（detail 内）/上游路径/密钥。
 */
import { resolveClientIp } from '../../../infra/client-ip.js';
import { moduleLogger } from '../../../infra/logger.js';
import {
  finalizeAiCostContext,
  finalizeLogContext,
  nonNegInt,
  safeDetail,
  truncate,
} from '../../../infra/access-log-detail.js';
import {
  sanitizeAccessPath as sanitizeAccessPathShared,
  sanitizeAccessVariant,
} from '../../../shared/access-path.js';

const LOG_MODULE = 'ai-gateway';
const logger = moduleLogger(LOG_MODULE);
const MAX_PATH_LENGTH = 500;
const MAX_USER_AGENT_LENGTH = 300;
const MAX_VARIANT_LENGTH = 80;
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/g; // eslint-disable-line no-control-regex
const CONTEXT_KEYS = [
  'targetType',
  'targetId',
  'targetName',
  'slug',
  'variant',
  'method',
  'model',
  'upstreamModel',
  'inputTokens',
  'outputTokens',
  'isStream',
  'firstByteMs',
];

function sanitizeAccessPath(url) {
  return sanitizeAccessPathShared(url, { maxLength: MAX_PATH_LENGTH });
}

function sanitizeUserAgent(value) {
  if (typeof value !== 'string') return '';
  return value.replace(CONTROL_PATTERN, '').slice(0, MAX_USER_AGENT_LENGTH);
}

function firstByteOf(state) {
  return state.firstByteAt === null
    ? 0
    : nonNegInt(Number(state.firstByteAt - state.startedAt) / 1e6);
}

function wrapFirstByte(res, state) {
  for (const method of ['writeHead', 'write', 'end']) {
    const original = res[method];
    if (typeof original !== 'function') continue;
    res[method] = function wrapped(...args) {
      if (state.firstByteAt === null) state.firstByteAt = process.hrtime.bigint();
      return original.apply(this, args);
    };
  }
}

export function createCcAccessLogWriter({ db, now = Date.now } = {}) {
  if (!db || typeof db.prepare !== 'function') throw new Error('访问日志 writer 需要数据库连接');
  return {
    write(entry) {
      try {
        db.prepare(
          `INSERT INTO access_logs
             (created_at, kind, target_type, target_id, target_name, slug, variant, method, path,
              status, bytes, duration_ms, ip, user_agent, detail, model, upstream_model,
              input_tokens, output_tokens, is_stream, first_byte_ms, request_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          entry.createdAt,
          entry.kind,
          entry.targetType,
          entry.targetId,
          entry.targetName,
          entry.slug,
          entry.variant,
          entry.method,
          entry.path,
          entry.status,
          entry.bytes,
          entry.durationMs,
          entry.ip,
          entry.userAgent,
          entry.detail,
          entry.model,
          entry.upstreamModel,
          entry.inputTokens,
          entry.outputTokens,
          entry.isStream ? 1 : 0,
          entry.firstByteMs,
          entry.requestId,
        );
      } catch (err) {
        logger.warn('AI 网关访问日志写入失败', { name: err?.name, code: err?.code });
      }
    },
    now,
  };
}

function createLogState(request, res) {
  return {
    startedAt: process.hrtime.bigint(),
    firstByteAt: null,
    bytesStart: res.socket?.bytesWritten || 0,
    finalized: false,
    lifecycle: null,
    context: {
      kind: 'ai',
      targetType: 'aggregate',
      targetId: null,
      targetName: '',
      slug: '',
      variant: 'unknown',
      method: String(request.method || '').toUpperCase(),
      path: sanitizeAccessPath(request.url),
      ip: resolveClientIp(request),
      userAgent: sanitizeUserAgent(request.headers?.['user-agent']),
      requestId: '',
      model: '',
      upstreamModel: '',
      inputTokens: 0,
      outputTokens: 0,
      isStream: false,
      firstByteMs: 0,
      detail: {},
    },
  };
}

function setLogContext(state, patchOrResponse, maybePatch) {
  // 兼容旧 setAccessContext(res, patch) 与直接 patch 两种调用。
  const patch = maybePatch && typeof maybePatch === 'object' ? maybePatch : patchOrResponse;
  if (!patch || typeof patch !== 'object') return;
  const context = state.context;
  for (const key of CONTEXT_KEYS) {
    if (patch[key] !== undefined) context[key] = patch[key];
  }
  if (patch.detail && typeof patch.detail === 'object') {
    context.detail = { ...context.detail, ...patch.detail };
  }
  if (patch.requestId) context.requestId = patch.requestId;
}

function buildLogEntry(state, res, now) {
  const aborted = !res.writableFinished && !res.writableEnded;
  const status = aborted ? 499 : Number(res.statusCode) || 0;
  const context = finalizeAiCostContext(
    finalizeLogContext(state.context, {
      status,
      lifecycle: state.lifecycle,
      clientStarted: state.firstByteAt !== null,
    }),
    { status, method: state.context.method, path: state.context.path },
  );
  const current = typeof now === 'function' ? now() : Date.now();
  const written = res.socket?.bytesWritten ?? state.bytesStart;
  return {
    createdAt: new Date(current).toISOString(),
    kind: truncate(context.kind || 'ai', 24),
    targetType: truncate(context.targetType || 'aggregate', 24),
    targetId: context.targetId ?? null,
    targetName: truncate(context.targetName, 200),
    slug: truncate(context.slug, 120),
    // variant 与旧 writer 同口径截断到 80，并剥掉编码后的 query/视频签名。
    variant: sanitizeAccessVariant(context.variant, { maxLength: MAX_VARIANT_LENGTH }),
    method: truncate(context.method, 12),
    path: truncate(context.path, MAX_PATH_LENGTH),
    status,
    bytes: Math.max(0, written - state.bytesStart),
    durationMs: Math.round(Number(process.hrtime.bigint() - state.startedAt) / 1e6),
    ip: truncate(context.ip, 80),
    userAgent: truncate(context.userAgent, MAX_USER_AGENT_LENGTH),
    detail: safeDetail(context.detail || {}),
    model: truncate(context.model, 120),
    upstreamModel: truncate(context.upstreamModel, 120),
    inputTokens: nonNegInt(context.inputTokens),
    outputTokens: nonNegInt(context.outputTokens),
    isStream: Boolean(context.isStream),
    firstByteMs: Math.max(nonNegInt(context.firstByteMs), firstByteOf(state)),
    requestId: context.requestId || '',
  };
}

export function createRequestLog({ request, res, writer, now = Date.now }) {
  const state = createLogState(request, res);
  wrapFirstByte(res, state);
  function finalize() {
    if (state.finalized) return;
    state.finalized = true;
    writer.write(buildLogEntry(state, res, now));
  }
  res.once('finish', finalize);
  res.once('close', finalize);
  return {
    setContext: (patchOrResponse, maybePatch) => setLogContext(state, patchOrResponse, maybePatch),
    setLifecycle(tracker) {
      state.lifecycle = tracker;
    },
    setRequestId(id) {
      state.context.requestId = id;
    },
    finalize,
  };
}
