/*
 * B5a `/ai` 访问日志：每实例 writer（3.0 db 注入）+ 每请求上下文。
 * 字段口径与旧 AI 网关一致；499 只追加 abort_* 与密钥标识；
 * 不写请求体/工具参数/完整 IP（detail 内）/上游路径/密钥。
 */
import { resolveClientIp } from '../../../infra/client-ip.js';
import {
  createBoundedLogQueue,
  createTransactionBatchWriter,
} from '../../../infra/bounded-log-queue.js';
import { moduleLogger } from '../../../infra/logger.js';
import {
  finalizeAiCostContext,
  finalizeLogContext,
  nonNegInt,
  normalizeTargetId,
  safeDetail,
  truncate,
} from '../../../infra/access-log-detail.js';
import {
  sanitizeAccessPath as sanitizeAccessPathShared,
  sanitizeAccessVariant,
} from '../../../shared/access-path.js';
import { applyAttributionDetail } from '../../ai-gateway/attribution-model.js';
import type { PlatformDatabase, SqlValue } from '../../../types/db.js';

const LOG_MODULE = 'ai-gateway';
const logger = moduleLogger(LOG_MODULE);
const MAX_PATH_LENGTH = 500;
const MAX_USER_AGENT_LENGTH = 300;
const MAX_VARIANT_LENGTH = 80;
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/g; // eslint-disable-line no-control-regex -- 拒绝 UA/上下文中的 C0/DEL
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

/** Node http 响应对象的结构性 seam：只声明 writer/包装用到的成员。 */
export interface NodeResponseLike {
  statusCode: number;
  writableFinished: boolean;
  writableEnded: boolean;
  headersSent: boolean;
  getHeader?: (name: string) => unknown;
  socket?: { bytesWritten?: number } | null;
  once(event: string, listener: () => void): unknown;
  on(event: string, listener: () => void): unknown;
  setHeader(name: string, value: string): unknown;
  writeHead: (...args: unknown[]) => unknown;
  write: (...args: unknown[]) => unknown;
  end: (...args: unknown[]) => unknown;
}

/** Node http 请求对象的结构性 seam（method/url/headers 与 client-ip 读取）。 */
export interface NodeRequestLike {
  method?: string;
  url?: string;
  headers?: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string; [key: symbol]: unknown };
  connection?: { remoteAddress?: string };
}

interface LogContext {
  kind: string;
  targetType: string;
  targetId: number | null;
  targetName: string;
  slug: string;
  variant: string;
  method: string;
  path: string;
  ip: string;
  userAgent: string;
  requestId: string;
  model: string;
  upstreamModel: string;
  inputTokens: number;
  outputTokens: number;
  isStream: boolean;
  firstByteMs: number;
  detail: Record<string, unknown>;
  [key: string]: unknown;
}

/** 访问上下文 patch（兼容旧 setAccessContext(res, patch) 的两参形态）。 */
export interface LogContextPatch {
  detail?: unknown;
  requestId?: string;
  [key: string]: unknown;
}

interface LogState {
  startedAt: bigint;
  firstByteAt: bigint | null;
  bytesStart: number;
  finalized: boolean;
  lifecycle: unknown;
  attribution: unknown;
  context: LogContext;
}

/** 落库行：22 列顺序即 INSERT 契约。 */
export interface AccessLogEntry {
  createdAt: string;
  kind: string;
  targetType: string;
  targetId: number | null;
  targetName: string;
  slug: string;
  variant: string;
  method: string;
  path: string;
  status: number;
  bytes: number;
  durationMs: number;
  ip: string;
  userAgent: string;
  detail: string;
  model: string;
  upstreamModel: string;
  inputTokens: number;
  outputTokens: number;
  isStream: boolean;
  firstByteMs: number;
  requestId: string;
}

export interface AccessLogWriter {
  write(entry: AccessLogEntry): void;
  /** 同步写完队列；可重复调用，队列空时不触发 SQL。 */
  flush(): void;
  /** flush、清定时器并进入直写状态：之后到达的记录立即单行落库。 */
  dispose(): void;
}

export interface RequestLog {
  setContext(patchOrResponse: LogContextPatch, maybePatch?: LogContextPatch): void;
  setLifecycle(tracker: unknown): void;
  setAttribution(tracker: unknown): void;
  setRequestId(id: string): void;
  finalize(): void;
}

function sanitizeAccessPath(url: unknown) {
  return sanitizeAccessPathShared(url, { maxLength: MAX_PATH_LENGTH });
}

function sanitizeUserAgent(value: unknown) {
  if (typeof value !== 'string') return '';
  return value.replace(CONTROL_PATTERN, '').slice(0, MAX_USER_AGENT_LENGTH);
}

function firstByteOf(state: LogState) {
  return state.firstByteAt === null
    ? 0
    : nonNegInt(Number(state.firstByteAt - state.startedAt) / 1e6);
}

function wrapFirstByte(res: NodeResponseLike, state: LogState) {
  for (const method of ['writeHead', 'write', 'end'] as const) {
    const original = res[method];
    if (typeof original !== 'function') continue;
    res[method] = function wrapped(...args: unknown[]) {
      if (state.firstByteAt === null) state.firstByteAt = process.hrtime.bigint();
      return original.apply(this, args);
    };
  }
}

const AI_ACCESS_LOG_INSERT_SQL = `INSERT INTO access_logs
  (created_at, kind, target_type, target_id, target_name, slug, variant, method, path,
   status, bytes, duration_ms, ip, user_agent, detail, model, upstream_model,
   input_tokens, output_tokens, is_stream, first_byte_ms, request_id)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

/** 22 列匿名参数（顺序即 INSERT 契约；SQLOutputValue 与 run 的匿名参数同域）。 */
type CcInsertParams = SqlValue[];

/** 落库参数顺序即 22 列 INSERT 契约（entry 已由 buildLogEntry 清洗截断）。 */
function entryParams(entry: AccessLogEntry): CcInsertParams {
  return [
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
  ];
}

export function createCcAccessLogWriter({
  db,
  now = Date.now,
}: { db?: PlatformDatabase; now?: () => number } = {}) {
  if (!db || typeof db.prepare !== 'function') throw new Error('访问日志 writer 需要数据库连接');
  // 每批一次事务；写失败（含 BEGIN/COMMIT）整批丢弃、不重试、回滚不留半批，并丢弃缓存的 statement。
  const writeBatch = createTransactionBatchWriter<AccessLogEntry>({
    db,
    sql: AI_ACCESS_LOG_INSERT_SQL,
    paramsOf: entryParams,
    onFailure: (fields) => logger.warn('AI 网关访问日志写入失败', fields),
  });
  const queue = createBoundedLogQueue<AccessLogEntry>({
    writeBatch,
    onDrop: (dropped) => logger.warn('AI 网关访问日志队列已满，丢弃记录', { dropped }),
    onDiscard: (dropped) => logger.warn('AI 网关访问日志写失败后丢弃剩余批次记录', { dropped }),
  });
  return {
    // 入队路径不得向外抛错（finalize 在响应事件回调里直调 write，抛错即进程崩溃）。
    write(entry: AccessLogEntry) {
      try {
        queue.enqueue(entry);
      } catch {
        /* 入队失败按丢弃处理，不影响响应 */
      }
    },
    flush: () => queue.flush(),
    dispose: () => queue.dispose(),
    now,
  };
}

function createLogState(request: NodeRequestLike, res: NodeResponseLike): LogState {
  return {
    startedAt: process.hrtime.bigint(),
    firstByteAt: null,
    bytesStart: res.socket?.bytesWritten || 0,
    finalized: false,
    lifecycle: null,
    attribution: null,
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

function setLogContext(
  state: LogState,
  patchOrResponse: LogContextPatch,
  maybePatch?: LogContextPatch,
) {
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

function buildLogEntry(state: LogState, res: NodeResponseLike, now: () => number) {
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
  const detail = applyAttributionDetail(context.detail || {}, state.attribution, {
    status,
    detail: context.detail || {},
    res,
    isStream: Boolean(context.isStream),
  });
  const current = typeof now === 'function' ? now() : Date.now();
  const written = res.socket?.bytesWritten ?? state.bytesStart;
  return {
    createdAt: new Date(current).toISOString(),
    kind: truncate(context.kind || 'ai', 24),
    targetType: truncate(context.targetType || 'aggregate', 24),
    // 仅真实正整数写数值；null/空串/布尔/非整数一律 NULL（读方以 NULL 表示未归属）。
    // 聚合未解析的 404 族请求上下文初值即 targetId: null，必须落 NULL 而不是 0。
    targetId: normalizeTargetId(context.targetId),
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
    detail: safeDetail(detail),
    model: truncate(context.model, 120),
    upstreamModel: truncate(context.upstreamModel, 120),
    inputTokens: nonNegInt(context.inputTokens),
    outputTokens: nonNegInt(context.outputTokens),
    isStream: Boolean(context.isStream),
    firstByteMs: Math.max(nonNegInt(context.firstByteMs), firstByteOf(state)),
    requestId: context.requestId || '',
  };
}

export function createRequestLog({
  request,
  res,
  writer,
  now = Date.now,
}: {
  request: NodeRequestLike;
  res: NodeResponseLike;
  writer: AccessLogWriter;
  now?: () => number;
}): RequestLog {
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
    setContext: (patchOrResponse: LogContextPatch, maybePatch?: LogContextPatch) =>
      setLogContext(state, patchOrResponse, maybePatch),
    setLifecycle(tracker: unknown) {
      state.lifecycle = tracker;
    },
    setAttribution(tracker: unknown) {
      state.attribution = tracker;
    },
    setRequestId(id: string) {
      state.context.requestId = id;
    },
    finalize,
  };
}
