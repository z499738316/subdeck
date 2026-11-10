import { db } from './db.js';
import { resolveClientIp } from './client-ip.js';
import { readLogRetentionDays } from './settings.js';
import {
  usageModeCost,
  perRequestModeCost,
  perUnitModeCost,
  parseExpression,
  evaluateRequestExpression,
} from './shared/ai/pricing/index.js';
import {
  aiBillingUnitCompatible,
  aiDefaultBillingUnit,
  aiDefaultBillingUnitSize,
} from './shared/ai/protocol/index.js';
import { loadHolidayCalendar, describeHolidayCalendar } from './infra/holidays.js';

/*
 * 访问日志 / 操作日志 / 流量统计。
 *
 * 访问日志只由公开内容路由写入：订阅、规则、TVBox、书源、AI 网关。
 * 工作台 API、静态资源与登录后的管理请求不进入访问日志，避免把管理员操作
 * 混进公开流量。查询串不落库，因此公开链接的 token 不会出现在日志里。
 *
 * 访问日志采用异步批量落库（1.13.1）：recordAccessLog 只做字段归一化并入队，
 * SQLite 写入由 setImmediate 在下一轮事件循环里按批（最多 200 条 / 一个事务）
 * 提交，响应的 finish/close 回调不再直接做磁盘 I/O，公开请求（尤其是 AI 网关
 * 高频流式请求）的主流程不被日志拖慢。队列有上限，溢出时丢弃并计数——日志是
 * 尽力而为的数据，宁可丢日志也不能拖垮请求。读接口（统计、列表、清理）在查询
 * 前会先 flush，保证写入后立即可读；进程退出时由 server.js 调 flushAccessLogs()
 * 兜底。node:sqlite 仍是同步 API，这里的目标是把写入移出请求生命周期并合并
 * 提交，而不是多线程写库。
 *
 * 操作日志（audit）保持同步写入：频率低，且登录、改配置等安全事件更看重立即
 * 持久化，不占用公开请求的热路径。
 */

/*
 * ACCESS_RETENTION_DAYS 现在是「默认」保留天数：实际清理由设置页
 * log_retention_days（7-365，settings.js readLogRetentionDays）驱动，
 * 未设置/非法回落 90。操作日志固定 365 天不可调。
 */
export const ACCESS_RETENTION_DAYS = 90;
export const AUDIT_RETENTION_DAYS = 365;
export const TRAFFIC_RANGES = ['24h', '7d', '30d'];
export const ACCESS_LOG_RANGES = ['24h', '7d', '30d', '90d'];
export const AUDIT_RANGES = ['7d', '30d', '90d', 'all'];
export const ACCESS_KINDS = [
  'subscription',
  'rules',
  'replacerule',
  'tocrule',
  'tvbox',
  'booksource',
  'raw',
  'ai',
  'family',
];

const RANGE_MS = {
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
  '90d': 90 * 24 * 60 * 60 * 1000,
};

function truncate(value, max) {
  const text = String(value == null ? '' : value);
  return text.length > max ? text.slice(0, max) : text;
}

function safeDetail(detail) {
  if (!detail || typeof detail !== 'object') return '{}';
  let json;
  try {
    json = JSON.stringify(detail);
  } catch {
    return '{}';
  }
  if (!json) return '{}';
  if (json.length <= 8000) return json;
  /*
   * 旧逻辑直接 slice JSON 字符串，会写出无法解析的半截 JSON。
   * 这里降级为合法对象；新明细在 audit-detail 中已按语义裁剪到预算内，
   * 走到这里的只会是异常的超大旧式 detail。
   */
  return JSON.stringify({
    v: 1,
    summary: '明细过长，已省略',
    changes: [],
    truncated: true,
    omitted: 1,
  });
}

function parseDetail(value) {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function targetId(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function nonNegInt(value) {
  return Math.max(0, Math.round(Number(value) || 0));
}

/* -------------------------- 访问日志异步写入队列 -------------------------- */

const ACCESS_QUEUE_LIMIT = 10000;
const ACCESS_FLUSH_BATCH = 200;

const accessQueue = [];
let accessFlushScheduled = false;
let accessInsertStmt = null;
let accessDropped = 0;

function accessInsertStatement() {
  if (!accessInsertStmt) {
    accessInsertStmt = db.prepare(
      `INSERT INTO access_logs
        (created_at, kind, target_type, target_id, target_name, slug, variant,
         method, path, status, bytes, duration_ms, ip, user_agent,
         model, upstream_model, input_tokens, output_tokens, is_stream, first_byte_ms,
         detail)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
  }
  return accessInsertStmt;
}

function scheduleAccessFlush() {
  if (accessFlushScheduled) return;
  accessFlushScheduled = true;
  // setImmediate：本轮 I/O 处理完之后再写库，不占用当前请求的回调栈。
  setImmediate(() => {
    accessFlushScheduled = false;
    flushAccessLogs({ limit: ACCESS_FLUSH_BATCH });
  });
}

/**
 * 立即把队列里的访问日志写入数据库，返回实际写入条数。
 * - 默认（limit=Infinity）清空队列，供读接口与进程退出前使用；
 * - 异步 flush 传 limit，避免一次在事件循环里停留过久，剩余的下一次继续。
 * 整批放在一个事务里提交；写失败时回滚并丢弃该批（不重排队，避免坏数据
 * 造成无限重试），只打印错误——日志失败不能影响业务。
 */
export function flushAccessLogs({ limit = Infinity } = {}) {
  if (!accessQueue.length) return 0;
  const count = Math.max(1, Math.min(accessQueue.length, limit));
  const batch = accessQueue.splice(0, count);
  let written = 0;
  try {
    db.exec('BEGIN');
    for (const row of batch) {
      accessInsertStatement().run(...row);
      written += 1;
    }
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 事务可能已被 SQLite 自动回滚 */
    }
    console.error(`[logs] 写入访问日志失败，已丢弃 ${batch.length} 条:`, err.message);
    written = 0;
  }
  if (accessQueue.length) scheduleAccessFlush();
  return written;
}

export function recordAccessLog({
  createdAt = new Date().toISOString(),
  kind,
  targetType,
  targetId: id,
  targetName = '',
  slug = '',
  variant = '',
  method = '',
  path = '',
  status = 0,
  bytes = 0,
  durationMs = 0,
  ip = '',
  userAgent = '',
  model = '',
  upstreamModel = '',
  inputTokens = 0,
  outputTokens = 0,
  isStream = false,
  firstByteMs = 0,
  detail = {},
} = {}) {
  if (!kind || !targetType) return;
  if (accessQueue.length >= ACCESS_QUEUE_LIMIT) {
    accessDropped += 1;
    // 只在第一次和每 1000 条时提示，避免刷屏。
    if (accessDropped === 1 || accessDropped % 1000 === 0) {
      console.error(
        `[logs] 访问日志队列已满（上限 ${ACCESS_QUEUE_LIMIT}），累计丢弃 ${accessDropped} 条`
      );
    }
    return;
  }
  // 入队前完成归一化与截断，队列里只留最终要写库的原始值。
  accessQueue.push([
    createdAt,
    truncate(kind, 24),
    truncate(targetType, 24),
    targetId(id),
    truncate(targetName, 200),
    truncate(slug, 120),
    truncate(variant, 80),
    truncate(method, 12),
    truncate(path, 500),
    nonNegInt(status),
    nonNegInt(bytes),
    nonNegInt(durationMs),
    truncate(ip, 80),
    truncate(userAgent, 300),
    truncate(model, 120),
    truncate(upstreamModel, 120),
    nonNegInt(inputTokens),
    nonNegInt(outputTokens),
    isStream ? 1 : 0,
    nonNegInt(firstByteMs),
    safeDetail(detail),
  ]);
  scheduleAccessFlush();
}

export function recordAuditLog({
  createdAt = new Date().toISOString(),
  action,
  targetType = '',
  targetId: id,
  targetName = '',
  detail = {},
  username = '',
  ip = '',
  userAgent = '',
} = {}) {
  if (!action) return;
  try {
    db.prepare(
      `INSERT INTO audit_logs
        (created_at, action, target_type, target_id, target_name, detail,
         username, ip, user_agent)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      createdAt,
      truncate(action, 60),
      truncate(targetType, 24),
      targetId(id),
      truncate(targetName, 200),
      safeDetail(detail),
      truncate(username, 64),
      truncate(ip, 80),
      truncate(userAgent, 300)
    );
  } catch (err) {
    console.error('[logs] 写入操作日志失败:', err.message);
  }
}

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
  pathname = pathname.replace(/[\u0000-\u001f\u007f]/g, '');
  return pathname.replace(
    /\/v1\/videos\/sdv1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}(?=\/content(?:\/|$)|$)/g,
    '/v1/videos/[signed]'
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
    recordAccessLog({
      ...context,
      createdAt,
      method: req.method || '',
      path: sanitizeAccessPath(req.url),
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

function normalizeRange(value, allowed, fallback) {
  const range = String(value || '');
  return allowed.includes(range) ? range : fallback;
}

function sinceFor(range, now) {
  const ms = RANGE_MS[range];
  return ms ? new Date(now - ms).toISOString() : null;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/*
 * 图表分桶使用客户端上报的时区偏移（分钟，东八区 = 480），不再依赖容器
 * TZ / Node 进程本地时间：生产容器 TZ=UTC 时，旧实现按 UTC 分桶，而日志
 * 列表由前端按浏览器本地时间显示，两者相差 8 小时；7d/30d 的「天」边界
 * 也会把北京时间 0-8 点的请求归进前一天。
 * 校验：只接受 [-1439, 1439] 的整数；缺省、'abc'、越界等一律回落 0（UTC，
 * 向后兼容不带 tz 参数的老客户端）。
 */
function normalizeTzMinutes(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < -1439 || n > 1439) return 0;
  return n;
}

/** 把真实时间点平移 tz 分钟后用 UTC getter 读出的「UTC+tz 墙钟」日期键。 */
function tzDateKey(wall) {
  return `${wall.getUTCFullYear()}-${pad2(wall.getUTCMonth() + 1)}-${pad2(wall.getUTCDate())}`;
}

function tzHourKey(wall) {
  return `${tzDateKey(wall)}T${pad2(wall.getUTCHours())}`;
}

/**
 * 统计窗口起点（返回真实 UTC 时刻）。先把 now 平移进「UTC+tz」墙钟空间做
 * 小时/天截断，再平移回来，保证窗口边界对齐用户本地的整点/午夜。
 */
function windowStart(range, now, tzMinutes = 0) {
  const tz = normalizeTzMinutes(tzMinutes);
  const wall = new Date(now + tz * 60000);
  if (range === '24h') {
    wall.setUTCHours(wall.getUTCHours() - 23, 0, 0, 0);
  } else {
    wall.setUTCHours(0, 0, 0, 0);
    wall.setUTCDate(wall.getUTCDate() - ((range === '7d' ? 7 : 30) - 1));
  }
  return new Date(wall.getTime() - tz * 60000);
}

/**
 * 生成完整的桶列表，保证图表在无请求的时间段也有基线。
 * key/label 都是「UTC+tz」墙钟时间，与 bucketExpression 的显式偏移修饰符
 * 必须在同一偏移下对齐——这是引用桶 Map 匹配的键，错位一格图表就全空。
 * 偏移是客户端上报的当前固定值，对实行夏令时的时区，历史日期的墙钟可能
 * 偏差 1 小时（中国不实行夏令时，主用户群不受影响）。
 */
export function buildBuckets(range, now = Date.now(), tzMinutes = 0) {
  const tz = normalizeTzMinutes(tzMinutes);
  const start = windowStart(range, now, tz);
  const wallStart = start.getTime() + tz * 60000;
  const buckets = [];
  if (range === '24h') {
    for (let i = 0; i < 24; i += 1) {
      const d = new Date(wallStart + i * 60 * 60 * 1000);
      buckets.push({
        key: tzHourKey(d),
        label: `${pad2(d.getUTCHours())}:00`,
      });
    }
    return buckets;
  }

  const days = range === '7d' ? 7 : 30;
  for (let i = 0; i < days; i += 1) {
    const d = new Date(wallStart + i * 24 * 60 * 60 * 1000);
    buckets.push({
      key: tzDateKey(d),
      label: `${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`,
    });
  }
  return buckets;
}

/**
 * SQLite 分桶表达式：用显式 '±HH:MM' 偏移修饰符替换 'localtime'，
 * 与容器 TZ / tzdata 彻底解耦。修饰符只由 clamp 过的整数拼出（数字、
 * 符号、冒号），不存在注入面。
 */
function bucketExpression(range, tzMinutes = 0) {
  const tz = normalizeTzMinutes(tzMinutes);
  const sign = tz < 0 ? '-' : '+';
  const abs = Math.abs(tz);
  const modifier = `${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
  return range === '24h'
    ? `strftime('%Y-%m-%dT%H', created_at, '${modifier}')`
    : `strftime('%Y-%m-%d', created_at, '${modifier}')`;
}

/*
 * AI 模型可用性口径（资源卡片的「可用性」面板）：
 * - 成功：2xx 且无流式中途 error 帧；
 * - 失败（计入分母）：>=500 / 429 / 上游 400·422（detail.error 存在；
 *   本地校验 400 不带该键）/ 流式中途 error 帧（detail.stream_error=true，
 *   与状态码无关——流式响应头 200 之后再出错同样计失败）；
 * - 其余（本地 4xx、401/403/404、499 断开、status=0）反映客户端行为，
 *   不计入分母。
 * detail 为 TEXT NOT NULL DEFAULT '{}'，json_valid 守卫历史脏值。
 */
const AI_OK_EXPR = `(status >= 200 AND status < 300 AND COALESCE(CASE WHEN json_valid(detail) THEN json_extract(detail, '$.stream_error') END, 0) = 0)`;
const AI_FAIL_EXPR = `(status >= 500 OR status = 429
      OR (status IN (400, 422) AND json_valid(detail) AND json_extract(detail, '$.error') IS NOT NULL)
      OR (json_valid(detail) AND COALESCE(json_extract(detail, '$.stream_error'), 0) = 1))`;

/*
 * 非对话推理入口（1.33.0 P1）。只用于日志口径：POST + 2xx 的视频只算创建，
 * 查询/下载是 GET，自然被排除。
 */
const AI_NONCHAT_INFERENCE_PATHS = `(
     path LIKE '%/v1/embeddings'
  OR path LIKE '%/v1/rerank'
  OR path LIKE '%/v1/audio/speech'
  OR path LIKE '%/v1/audio/transcriptions'
  OR path LIKE '%/v1/images/generations'
  OR path LIKE '%/v1/videos'
  OR path LIKE '%/v1/moderations'
)`;

/*
 * 按请求计费的「计费请求数」口径（1.27.0，1.33.0 扩展非对话）：
 * 只计成功完成的推理 POST 请求。
 * - 必须是 POST，2xx，路径为对话或非对话推理端点之一；
 * - 排除 count_tokens（免费计数接口）；
 * - 排除 detail.stream_error=1 的流式中途错误（状态码仍是 2xx）；
 * - 4xx/5xx、499、status=0、GET 信息/模型接口、OPTIONS/HEAD 自然被排除；
 * - access_logs 不新增列，aiTotals 与 aiChannels 复用这一条表达式，避免口径漂移。
 * detail 为 TEXT NOT NULL DEFAULT '{}'，json_valid 守卫历史脏值。
 */
const AI_BILLABLE_REQUEST_CONDITION = `(
  method = 'POST'
  AND status >= 200 AND status < 300
  AND (
       path LIKE '%/v1/messages'
    OR path LIKE '%/v1/chat/completions'
    OR path LIKE '%/v1/responses'
    OR path LIKE '%/v1/responses/compact'
    OR ${AI_NONCHAT_INFERENCE_PATHS}
  )
  AND path NOT LIKE '%/count\\_tokens' ESCAPE '\\'
  AND COALESCE(CASE WHEN json_valid(detail)
                    THEN json_extract(detail, '$.stream_error') END, 0) = 0
)`;

/* 单位用量只统计非对话推理 POST；与计费请求同一 2xx/stream_error 口径。 */
const AI_UNIT_ROW_CONDITION = `(
  method = 'POST'
  AND status >= 200 AND status < 300
  AND ${AI_NONCHAT_INFERENCE_PATHS}
  AND COALESCE(CASE WHEN json_valid(detail)
                    THEN json_extract(detail, '$.stream_error') END, 0) = 0
)`;

const AI_BILLABLE_REQUESTS_EXPR = `COALESCE(SUM(CASE
  WHEN ${AI_BILLABLE_REQUEST_CONDITION} THEN 1 ELSE 0 END), 0)`;

const AI_ROW_UNIT_EXPR = (key) => `CASE
  WHEN json_valid(detail)
    THEN COALESCE(CAST(json_extract(detail, '$.units.${key}') AS REAL), 0)
  ELSE 0
END`;
const AI_UNIT_SUM_EXPR = (key) => `COALESCE(SUM(CASE
  WHEN ${AI_UNIT_ROW_CONDITION} THEN ${AI_ROW_UNIT_EXPR(key)} ELSE 0 END), 0)`;
const AI_UNIT_REQUESTS_EXPR = `COALESCE(SUM(CASE
  WHEN ${AI_UNIT_ROW_CONDITION} THEN 1 ELSE 0 END), 0)`;
const AI_UNIT_ESTIMATED_EXPR = `COALESCE(SUM(CASE
  WHEN ${AI_UNIT_ROW_CONDITION} AND json_valid(detail)
   AND COALESCE(json_extract(detail, '$.usage_estimated'), 0) = 1
  THEN 1 ELSE 0 END), 0)`;
const AI_UNIT_COST_UNKNOWN_EXPR = `COALESCE(SUM(CASE
  WHEN ${AI_UNIT_ROW_CONDITION} AND json_valid(detail)
   AND COALESCE(json_extract(detail, '$.cost_unknown'), 0) = 1
  THEN 1 ELSE 0 END), 0)`;

/* count_tokens 是免费计数接口，token 口径与 1.13 保持一致，不并入消耗。 */
const AI_TOKEN_ROW_CONDITION = `path NOT LIKE '%/count\\_tokens' ESCAPE '\\'`;

/* 协议判定：detail.protocol 优先，其次按路径推断，最后按 Anthropic 不扣减。 */
const AI_ROW_PROTOCOL_EXPR = `CASE
  WHEN json_valid(detail)
   AND LOWER(COALESCE(json_extract(detail, '$.protocol'), '')) IN ('openai', 'anthropic')
    THEN LOWER(json_extract(detail, '$.protocol'))
  WHEN path LIKE '%/v1/chat/completions' OR path LIKE '%/v1/responses%'
    THEN 'openai'
  ELSE 'anthropic'
END`;
const AI_ROW_CACHE_READ_EXPR = `CASE
  WHEN json_valid(detail)
    THEN COALESCE(CAST(json_extract(detail, '$.cache.read_tokens') AS INTEGER), 0)
  ELSE 0
END`;
const AI_ROW_CACHE_WRITE_EXPR = `CASE
  WHEN json_valid(detail)
    THEN COALESCE(CAST(json_extract(detail, '$.cache.creation_tokens') AS INTEGER), 0)
  ELSE 0
END`;
/*
 * OpenAI / Responses 的 input_tokens 包含缓存命中；计费输入要扣除缓存读取，
 * 避免缓存部分既算输入又算缓存读。Anthropic 的 input_tokens 本身不含缓存，
 * 保持原值。缓存读取 > 输入时按 0 处理，不做二次推断。
 */
const AI_ROW_BILLABLE_INPUT_EXPR = `CASE
  WHEN ${AI_ROW_PROTOCOL_EXPR} = 'openai'
    THEN MAX(0, input_tokens - (${AI_ROW_CACHE_READ_EXPR}))
  ELSE input_tokens
END`;

function envPositiveInt(name, fallback, max = 10_000_000) {
  const value = Number(process.env[name]);
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(Math.floor(value), max);
}

function parseDetailJson(detail) {
  if (!detail) return {};
  try {
    const parsed = JSON.parse(detail);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function detailCacheTokens(detail) {
  const cache = detail?.cache && typeof detail.cache === 'object' ? detail.cache : {};
  return {
    read: Math.max(0, Number(cache.read_tokens) || 0),
    write: Math.max(0, Number(cache.creation_tokens) || 0),
  };
}

function envPositiveIntAny(names, fallback, max = 10_000_000) {
  for (const name of names) {
    const value = Number(process.env[name]);
    if (Number.isFinite(value) && value > 0) return Math.min(Math.floor(value), max);
  }
  return fallback;
}

const EXPRESSION_MAX_ROWS_ENV = [
  'AI_EXPRESSION_MAX_REQUESTS',
  'AI_STATS_EXPRESSION_MAX_ROWS',
  'AI_BILLING_EXPRESSION_MAX_REQUESTS',
];
const EXPRESSION_TIME_BUDGET_ENV = [
  'AI_EXPRESSION_TIME_BUDGET_MS',
  'AI_STATS_EXPRESSION_TIME_BUDGET_MS',
  'AI_BILLING_EXPRESSION_TIME_BUDGET_MS',
];

function emptyCostFields(status, estimatedCost) {
  return {
    costStatus: status,
    estimatedCost,
    costEvaluatedRequests: 0,
    expressionErrorRequests: 0,
    costPartial: status === 'partial' || status === 'error',
  };
}

/*
 * 表达式渠道逐请求求值。只处理 1.27 定义的计费请求，按 created_at 倒序取
 * 最近 N 条；行数或时间预算到限后保留已求值部分，标 partial，不阻断统计。
 * 失败请求不计费（不回退按量），全部失败时 estimatedCost=null。
 */
function expressionChannelCost({ pricing, group, since, calendar, deadline, maxRows }) {
  const total = Math.max(0, Number(group.billableRequests) || 0);
  if (!total) {
    return {
      ...emptyCostFields('configured', 0),
      costTotalRequests: 0,
      statusReason: '',
    };
  }
  let ast;
  try {
    if (!String(pricing.expression || '').trim()) throw new Error('表达式为空');
    ast = parseExpression(pricing.expression);
  } catch {
    return {
      ...emptyCostFields('error', null),
      costEvaluatedRequests: 0,
      costTotalRequests: total,
      expressionErrorRequests: total,
      statusReason: '表达式为空/无效，请检查',
    };
  }

  const rows = db
    .prepare(
      `SELECT created_at, input_tokens, output_tokens, path, detail
         FROM access_logs
        WHERE created_at >= ? AND kind = 'ai' AND model = ?
          AND ${AI_BILLABLE_REQUEST_CONDITION}
          AND (
                (json_valid(detail)
                 AND CAST(json_extract(detail, '$.resource_id') AS INTEGER) = ?)
             OR (json_valid(detail)
                 AND json_extract(detail, '$.resource_slug') = ?)
          )
        ORDER BY created_at DESC, id DESC
        LIMIT ?`
    )
    .all(since, group.model || '', Number(group.resourceId), pricing.slug || '', maxRows);

  let sum = 0;
  let success = 0;
  let errors = 0;
  let unknown = 0;
  let processed = 0;
  let budgetHit = false;
  const missingYears = new Set();
  for (const row of rows) {
    if (Date.now() > deadline) {
      budgetHit = true;
      break;
    }
    processed += 1;
    const detail = parseDetailJson(row.detail);
    const cache = detailCacheTokens(detail);
    if (detail.cost_unknown === true) {
      // 完全无法取得用量：不能按 0 参与表达式，只标记未知。
      unknown += 1;
      continue;
    }
    const result = evaluateRequestExpression(
      ast,
      {
        input: Number(row.input_tokens) || 0,
        output: Number(row.output_tokens) || 0,
        cacheRead: cache.read,
        cacheWrite: cache.write,
        protocol: typeof detail.protocol === 'string' ? detail.protocol : '',
        path: row.path || '',
        units: detail.units && typeof detail.units === 'object' ? detail.units : {},
        billingUnit: pricing.unit || '',
      },
      row.created_at,
      calendar
    );
    if (result.ok) {
      success += 1;
      sum += result.cost;
      if (result.missingYear) missingYears.add(result.missingYear);
    } else {
      errors += 1;
      if (result.missingYear) missingYears.add(result.missingYear);
    }
  }
  const truncated = processed < total || rows.length < total || budgetHit;
  let costStatus = 'configured';
  let estimatedCost = sum;
  if (success === 0 && (errors > 0 || unknown > 0)) {
    costStatus = 'error';
    estimatedCost = null;
  } else if (errors > 0 || unknown > 0 || truncated) {
    costStatus = 'partial';
  }
  return {
    costStatus,
    estimatedCost,
    costEvaluatedRequests: processed,
    costTotalRequests: total,
    expressionErrorRequests: errors,
    costUnknownRequests: unknown,
    costPartial: costStatus === 'partial' || costStatus === 'error',
    missingYears: [...missingYears],
    statusReason:
      costStatus === 'error'
        ? unknown > 0
          ? '存在费用未知的请求，未计入总计'
          : '全部请求求值失败，未计入总计'
        : costStatus === 'partial'
          ? unknown > 0
            ? '部分请求费用未知或估算，实际费用可能更高'
            : '部分估算，实际费用可能更高'
          : '',
  };
}

function channelCostFields({ pricing, group, since, calendar, deadline, maxRows }) {
  const pricingConfigured = Boolean(pricing?.configured);
  if (!pricingConfigured) {
    return {
      ...emptyCostFields('unconfigured', null),
      costTotalRequests: Math.max(0, Number(group.billableRequests) || 0),
    };
  }
  if (pricing.mode === 'per_request') {
    return {
      costStatus: 'configured',
      estimatedCost: perRequestModeCost(pricing, group.billableRequests),
      costEvaluatedRequests: Math.max(0, Number(group.billableRequests) || 0),
      costTotalRequests: Math.max(0, Number(group.billableRequests) || 0),
      expressionErrorRequests: 0,
      costPartial: false,
    };
  }
  if (pricing.mode === 'per_unit') {
    const total = Math.max(0, Number(group.unitRequests) || 0);
    const unit = aiBillingUnitCompatible(pricing.modelType, pricing.unit)
      ? pricing.unit
      : aiDefaultBillingUnit(pricing.modelType);
    const unknown = Math.max(0, Number(group.costUnknownRequests) || 0);
    let quantity = 0;
    if (unit === 'requests') quantity = total;
    else if (unit === 'tokens') quantity = Math.max(0, Number(group.unitTokens) || 0);
    else quantity = Math.max(0, Number(group.units?.[unit]) || 0);
    if (unit !== 'requests' && !(quantity > 0) && (total > 0 || unknown > 0)) {
      return {
        costStatus: 'error',
        estimatedCost: null,
        costEvaluatedRequests: 0,
        costTotalRequests: total,
        expressionErrorRequests: 0,
        costUnknownRequests: unknown,
        costPartial: true,
        statusReason: '用量未知，费用未计入总计',
      };
    }
    const cost = perUnitModeCost(pricing, quantity);
    if (cost == null) {
      return {
        costStatus: 'error',
        estimatedCost: null,
        costEvaluatedRequests: 0,
        costTotalRequests: total,
        expressionErrorRequests: 0,
        costUnknownRequests: Math.max(unknown, total),
        costPartial: true,
        statusReason: '计费用量或价格不可信，费用未计入总计',
      };
    }
    return {
      costStatus: unknown > 0 ? 'partial' : 'configured',
      estimatedCost: cost,
      costEvaluatedRequests: Math.max(0, total - unknown),
      costTotalRequests: total,
      expressionErrorRequests: 0,
      costUnknownRequests: unknown,
      costPartial: unknown > 0,
      statusReason: unknown > 0 ? '部分请求费用未知，实际费用可能更高' : '',
    };
  }
  if (pricing.mode === 'expression') {
    return expressionChannelCost({
      pricing,
      group,
      since,
      calendar,
      deadline,
      maxRows,
    });
  }
  return {
    costStatus: 'configured',
    estimatedCost: usageModeCost(pricing, {
      billableInputTokens: group.billableInputTokens,
      outputTokens: group.outputTokens,
      cacheReadTokens: group.cacheReadTokens,
      cacheWriteTokens: group.cacheWriteTokens,
      billableRequests: group.billableRequests,
    }),
    costEvaluatedRequests: Math.max(0, Number(group.billableRequests) || 0),
    costTotalRequests: Math.max(0, Number(group.billableRequests) || 0),
    expressionErrorRequests: 0,
    costPartial: false,
  };
}

export function getTrafficStats({ range: rawRange = '24h', now = Date.now(), tzMinutes = 0 } = {}) {
  // 查询前先落库，保证刚完成的请求在统计里立即可见。
  flushAccessLogs();
  const range = normalizeRange(rawRange, TRAFFIC_RANGES, '24h');
  const tz = normalizeTzMinutes(tzMinutes);
  const buckets = buildBuckets(range, now, tz);
  // 总量与图表使用同一个窗口，避免边界上的请求只计入总量却不显示在图表里。
  const since = windowStart(range, now, tz).toISOString();

  const totals = db
    .prepare(
      `SELECT
         COUNT(*) AS requests,
         COALESCE(SUM(bytes), 0) AS bytes,
         COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors,
         COUNT(DISTINCT target_type || ':' || COALESCE(target_id, -1)) AS targets,
         COALESCE(SUM(CASE WHEN kind = 'ai' THEN 1 ELSE 0 END), 0) AS ai_requests
       FROM access_logs
       WHERE created_at >= ?`
    )
    .get(since);

  const bucketExpr = bucketExpression(range, tz);
  const seriesRows = db
    .prepare(
      `SELECT ${bucketExpr} AS bucket,
              COUNT(*) AS requests,
              COALESCE(SUM(bytes), 0) AS bytes,
              COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors
         FROM access_logs
        WHERE created_at >= ?
        GROUP BY bucket
        ORDER BY bucket`
    )
    .all(since);
  const byBucket = new Map(seriesRows.map((row) => [row.bucket, row]));
  const series = buckets.map((bucket) => {
    const row = byBucket.get(bucket.key);
    return {
      bucket: bucket.key,
      label: bucket.label,
      requests: Number(row?.requests) || 0,
      bytes: Number(row?.bytes) || 0,
      errors: Number(row?.errors) || 0,
    };
  });

  const kinds = db
    .prepare(
      `SELECT kind,
              COUNT(*) AS requests,
              COALESCE(SUM(bytes), 0) AS bytes,
              COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors
         FROM access_logs
        WHERE created_at >= ?
        GROUP BY kind
        ORDER BY requests DESC, kind`
    )
    .all(since)
    .map((row) => ({
      kind: row.kind,
      requests: Number(row.requests) || 0,
      bytes: Number(row.bytes) || 0,
      errors: Number(row.errors) || 0,
    }));

  const targets = db
    .prepare(
      `SELECT kind, target_type, target_id, target_name, slug,
              COUNT(*) AS requests,
              COALESCE(SUM(bytes), 0) AS bytes,
              COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors,
              MAX(created_at) AS last_at
         FROM access_logs
        WHERE created_at >= ?
        GROUP BY kind, target_type, target_id, target_name, slug
        ORDER BY requests DESC, bytes DESC
        LIMIT 12`
    )
    .all(since)
    .map((row) => ({
      kind: row.kind,
      targetType: row.target_type,
      targetId: row.target_id == null ? null : Number(row.target_id),
      targetName: row.target_name,
      slug: row.slug,
      requests: Number(row.requests) || 0,
      bytes: Number(row.bytes) || 0,
      errors: Number(row.errors) || 0,
      lastAt: row.last_at,
    }));

  const variants = db
    .prepare(
      `SELECT kind, variant,
              COUNT(*) AS requests,
              COALESCE(SUM(bytes), 0) AS bytes
         FROM access_logs
        WHERE created_at >= ?
        GROUP BY kind, variant
        ORDER BY requests DESC, bytes DESC
        LIMIT 12`
    )
    .all(since)
    .map((row) => ({
      kind: row.kind,
      variant: row.variant,
      requests: Number(row.requests) || 0,
      bytes: Number(row.bytes) || 0,
    }));

  /*
   * AI 消耗聚合（1.13.0）：与图表同一时间窗口、同一时区口径（since 已由
   * windowStart(range, now, tz) 算出）。count_tokens 计入 requests，并单独
   * 给 countRequests 计数（用 path 尾段识别，detail JSON 不参与 SQL）。
   * token SUM 排除 count_tokens 行：它是免费计数接口且被 Claude Code 高频
   * 调用，其 input_tokens 是"被计数的输入"而非实际消耗，并入会虚增总量。
   * first_byte_ms=0 表示未采集到（老数据或上游无响应），不计入平均值。
   */
  const aiTotals = db
    .prepare(
      `SELECT
         COUNT(*) AS requests,
         COALESCE(SUM(CASE WHEN ${AI_TOKEN_ROW_CONDITION} THEN input_tokens ELSE 0 END), 0) AS input_tokens,
         COALESCE(SUM(CASE WHEN ${AI_TOKEN_ROW_CONDITION} THEN output_tokens ELSE 0 END), 0) AS output_tokens,
         COALESCE(SUM(CASE WHEN ${AI_TOKEN_ROW_CONDITION} THEN ${AI_ROW_BILLABLE_INPUT_EXPR} ELSE 0 END), 0) AS billable_input_tokens,
         COALESCE(SUM(CASE WHEN ${AI_TOKEN_ROW_CONDITION} THEN ${AI_ROW_CACHE_READ_EXPR} ELSE 0 END), 0) AS cache_read_tokens,
         COALESCE(SUM(CASE WHEN ${AI_TOKEN_ROW_CONDITION} THEN ${AI_ROW_CACHE_WRITE_EXPR} ELSE 0 END), 0) AS cache_write_tokens,
         COALESCE(SUM(CASE WHEN is_stream = 1 THEN 1 ELSE 0 END), 0) AS stream_requests,
         COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors,
         COALESCE(AVG(CASE WHEN first_byte_ms > 0 THEN first_byte_ms END), 0) AS avg_first_byte_ms,
         COALESCE(SUM(CASE WHEN path LIKE '%/count\\_tokens' ESCAPE '\\' THEN 1 ELSE 0 END), 0) AS count_requests,
         ${AI_UNIT_SUM_EXPR('characters')} AS unit_characters,
         ${AI_UNIT_SUM_EXPR('audio_seconds')} AS unit_audio_seconds,
         ${AI_UNIT_SUM_EXPR('images')} AS unit_images,
         ${AI_UNIT_SUM_EXPR('video_seconds')} AS unit_video_seconds,
         ${AI_UNIT_SUM_EXPR('tokens')} AS unit_tokens,
         ${AI_UNIT_REQUESTS_EXPR} AS unit_requests,
         ${AI_UNIT_ESTIMATED_EXPR} AS unit_estimated_requests,
         ${AI_UNIT_COST_UNKNOWN_EXPR} AS unit_cost_unknown_requests,
         ${AI_BILLABLE_REQUESTS_EXPR} AS billable_requests
       FROM access_logs
       WHERE created_at >= ? AND kind = 'ai'`
    )
    .get(since);
  const aiModels = db
    .prepare(
      `SELECT model,
              COUNT(*) AS requests,
              COALESCE(SUM(CASE WHEN path NOT LIKE '%/count\\_tokens' ESCAPE '\\' THEN input_tokens ELSE 0 END), 0) AS input_tokens,
              COALESCE(SUM(CASE WHEN path NOT LIKE '%/count\\_tokens' ESCAPE '\\' THEN output_tokens ELSE 0 END), 0) AS output_tokens,
              COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors,
              COALESCE(AVG(CASE WHEN first_byte_ms > 0 THEN first_byte_ms END), 0) AS avg_first_byte_ms,
              COALESCE(SUM(CASE WHEN is_stream = 1 THEN 1 ELSE 0 END), 0) AS stream_requests
         FROM access_logs
        WHERE created_at >= ? AND kind = 'ai'
        GROUP BY model
        ORDER BY requests DESC, model
        LIMIT 12`
    )
    .all(since)
    .map((row) => ({
      model: row.model || '',
      requests: Number(row.requests) || 0,
      inputTokens: Number(row.input_tokens) || 0,
      outputTokens: Number(row.output_tokens) || 0,
      errors: Number(row.errors) || 0,
      avgFirstByteMs: Math.round(Number(row.avg_first_byte_ms) || 0),
      streamRequests: Number(row.stream_requests) || 0,
    }));

  /*
   * AI 消耗按「渠道 + 模型」分组（1.26.0）。
   *
   * 渠道身份优先级与可用性面板一致：resource_id > resource_slug > 历史名称
   * （upstream_resource，缺失时用 modelName）；三者都没有的行单独归为
   * 「未记录渠道」，不按模型名猜测归属。分组键保留 ID/slug 前缀，避免两个
   * 同名资源或改名前后的记录被合并；展示名再按当前 resource 表解析。
   */
  const aiChannels = db
    .prepare(
      `WITH ai AS (
         SELECT model,
                CASE
                  WHEN json_valid(detail) AND json_extract(detail, '$.resource_id') IS NOT NULL
                    THEN 'id:' || CAST(json_extract(detail, '$.resource_id') AS TEXT)
                  WHEN json_valid(detail) AND COALESCE(json_extract(detail, '$.resource_slug'), '') <> ''
                    THEN 'slug:' || json_extract(detail, '$.resource_slug')
                  WHEN json_valid(detail)
                       AND (COALESCE(json_extract(detail, '$.upstream_resource'), '') <> ''
                            OR COALESCE(json_extract(detail, '$.modelName'), '') <> '')
                    THEN 'hist:' || COALESCE(
                      NULLIF(json_extract(detail, '$.upstream_resource'), ''),
                      json_extract(detail, '$.modelName')
                    )
                  ELSE ''
                END AS channel_key,
                COALESCE(json_extract(detail, '$.upstream_resource'), '') AS hist_name,
                COALESCE(json_extract(detail, '$.modelName'), '') AS hist_model_name,
                method, path, input_tokens, output_tokens, status, first_byte_ms, is_stream, detail
           FROM access_logs
          WHERE created_at >= ? AND kind = 'ai'
       )
       SELECT channel_key, model,
              MAX(hist_name) AS hist_name,
              MAX(hist_model_name) AS hist_model_name,
              COUNT(*) AS requests,
              COALESCE(SUM(CASE WHEN ${AI_TOKEN_ROW_CONDITION} THEN input_tokens ELSE 0 END), 0) AS input_tokens,
              COALESCE(SUM(CASE WHEN ${AI_TOKEN_ROW_CONDITION} THEN output_tokens ELSE 0 END), 0) AS output_tokens,
              COALESCE(SUM(CASE WHEN ${AI_TOKEN_ROW_CONDITION} THEN ${AI_ROW_BILLABLE_INPUT_EXPR} ELSE 0 END), 0) AS billable_input_tokens,
              COALESCE(SUM(CASE WHEN ${AI_TOKEN_ROW_CONDITION} THEN ${AI_ROW_CACHE_WRITE_EXPR} ELSE 0 END), 0) AS cache_write_tokens,
              COALESCE(SUM(CASE WHEN ${AI_TOKEN_ROW_CONDITION} THEN ${AI_ROW_CACHE_READ_EXPR} ELSE 0 END), 0) AS cache_read_tokens,
              COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors,
              COALESCE(AVG(CASE WHEN first_byte_ms > 0 THEN first_byte_ms END), 0) AS avg_first_byte_ms,
              COALESCE(SUM(CASE WHEN first_byte_ms > 0 THEN 1 ELSE 0 END), 0) AS latency_samples,
              COALESCE(SUM(CASE WHEN is_stream = 1 THEN 1 ELSE 0 END), 0) AS stream_requests,
              ${AI_UNIT_SUM_EXPR('characters')} AS unit_characters,
              ${AI_UNIT_SUM_EXPR('audio_seconds')} AS unit_audio_seconds,
              ${AI_UNIT_SUM_EXPR('images')} AS unit_images,
              ${AI_UNIT_SUM_EXPR('video_seconds')} AS unit_video_seconds,
              ${AI_UNIT_SUM_EXPR('tokens')} AS unit_tokens,
              ${AI_UNIT_REQUESTS_EXPR} AS unit_requests,
              ${AI_UNIT_ESTIMATED_EXPR} AS unit_estimated_requests,
              ${AI_UNIT_COST_UNKNOWN_EXPR} AS unit_cost_unknown_requests,
              ${AI_BILLABLE_REQUESTS_EXPR} AS billable_requests
         FROM ai
        GROUP BY channel_key, model`
    )
    .all(since);
  const aiResources = db
    .prepare(
      `SELECT id, slug, name,
              ai_model_type,
              ai_price_input, ai_price_output, ai_price_cache_write, ai_price_cache_read,
              ai_price_request, ai_multiplier, ai_pricing_configured,
              ai_billing_mode, ai_billing_expression,
              ai_billing_unit, ai_billing_unit_size, ai_billing_unit_price
         FROM resources WHERE kind = 'ai_model'`
    )
    .all();
  const resourceById = new Map(
    aiResources.map((row) => [Number(row.id), String(row.name || '').trim()])
  );
  const resourceBySlug = new Map(
    aiResources.map((row) => [
      String(row.slug || ''),
      { id: Number(row.id), name: String(row.name || '').trim() },
    ])
  );
  /* 费用按当前资源价格回算；找不到当前资源的分组无法定价。 */
  const pricingById = new Map(
    aiResources.map((row) => [
      Number(row.id),
      {
        slug: String(row.slug || ''),
        configured: Boolean(row.ai_pricing_configured),
        mode:
          row.ai_billing_mode === 'per_request' ||
          row.ai_billing_mode === 'per_unit' ||
          row.ai_billing_mode === 'expression'
            ? row.ai_billing_mode
            : 'usage',
        expression: typeof row.ai_billing_expression === 'string'
          ? row.ai_billing_expression
          : '',
        input: Number(row.ai_price_input) || 0,
        output: Number(row.ai_price_output) || 0,
        cacheWrite: Number(row.ai_price_cache_write) || 0,
        cacheRead: Number(row.ai_price_cache_read) || 0,
        request: Number(row.ai_price_request) || 0,
        multiplier: Number(row.ai_multiplier) || 0,
        modelType: String(row.ai_model_type || 'chat'),
        unit: String(row.ai_billing_unit || ''),
        unitSize:
          Number.isSafeInteger(Number(row.ai_billing_unit_size)) &&
          Number(row.ai_billing_unit_size) > 0
            ? Number(row.ai_billing_unit_size)
            : aiDefaultBillingUnitSize(
                String(row.ai_model_type || 'chat'),
                String(row.ai_billing_unit || '')
              ),
        unitPrice: Number(row.ai_billing_unit_price) || 0,
      },
    ])
  );
  /*
   * 把原始归属键归一到「当前资源 ID」：
   * - resource_id / resource_slug 指向同一资源时合并为 id:<id>，避免同一渠道
   *   因不同版本写入 ID 或 slug 而被拆成两行；
   * - 资源已删除时回退历史名称，仍无法归属才归入「未记录渠道」。
   */
  const resolveChannel = (key, histName, histModelName) => {
    if (key.startsWith('id:')) {
      const id = Number(key.slice(3));
      const current = resourceById.get(id);
      if (current) return { key: `id:${id}`, name: current, resourceId: id };
    } else if (key.startsWith('slug:')) {
      const current = resourceBySlug.get(key.slice(5));
      if (current) {
        return { key: `id:${current.id}`, name: current.name, resourceId: current.id };
      }
    }
    const historical = histName || histModelName;
    if (historical) return { key: `hist:${historical}`, name: historical, resourceId: null };
    return { key: '', name: '未记录渠道', resourceId: null };
  };
  const channelGroups = new Map();
  for (const row of aiChannels) {
    const resolved = resolveChannel(
      row.channel_key || '',
      String(row.hist_name || '').trim(),
      String(row.hist_model_name || '').trim()
    );
    const groupKey = `${resolved.key}|${row.model || ''}`;
    let group = channelGroups.get(groupKey);
    if (!group) {
      group = {
        channelKey: resolved.key,
        channel: resolved.name,
        resourceId: resolved.resourceId,
        model: row.model || '',
        requests: 0,
        inputTokens: 0,
        billableInputTokens: 0,
        outputTokens: 0,
        cacheWriteTokens: 0,
        cacheReadTokens: 0,
        errors: 0,
        streamRequests: 0,
        billableRequests: 0,
        latencySamples: 0,
        latencyTotal: 0,
        units: { characters: 0, audio_seconds: 0, images: 0, video_seconds: 0 },
        unitTokens: 0,
        unitRequests: 0,
        estimatedRequests: 0,
        costUnknownRequests: 0,
      };
      channelGroups.set(groupKey, group);
    }
    group.requests += Number(row.requests) || 0;
    group.inputTokens += Number(row.input_tokens) || 0;
    group.billableInputTokens += Number(row.billable_input_tokens) || 0;
    group.outputTokens += Number(row.output_tokens) || 0;
    group.cacheWriteTokens += Number(row.cache_write_tokens) || 0;
    group.cacheReadTokens += Number(row.cache_read_tokens) || 0;
    group.errors += Number(row.errors) || 0;
    group.streamRequests += Number(row.stream_requests) || 0;
    group.billableRequests += Number(row.billable_requests) || 0;
    group.units.characters += Number(row.unit_characters) || 0;
    group.units.audio_seconds += Number(row.unit_audio_seconds) || 0;
    group.units.images += Number(row.unit_images) || 0;
    group.units.video_seconds += Number(row.unit_video_seconds) || 0;
    group.unitTokens += Number(row.unit_tokens) || 0;
    group.unitRequests += Number(row.unit_requests) || 0;
    group.estimatedRequests += Number(row.unit_estimated_requests) || 0;
    group.costUnknownRequests += Number(row.unit_cost_unknown_requests) || 0;
    const samples = Number(row.latency_samples) || 0;
    group.latencySamples += samples;
    group.latencyTotal += (Number(row.avg_first_byte_ms) || 0) * samples;
  }
  /*
   * 三种模式互斥，统一在这里产出渠道级 cost* 字段：
   * - usage：计费输入修正 OpenAI 缓存重复计费，token 费 + 请求附加费再乘倍率；
   * - per_request：计费请求数 × 每次价，不乘倍率；
   * - expression：逐条计费请求求值后求和，不叠加其他费用或倍率。
   */
  const expressionMaxRows = envPositiveIntAny(EXPRESSION_MAX_ROWS_ENV, 50_000);
  const expressionBudgetMs = envPositiveIntAny(EXPRESSION_TIME_BUDGET_ENV, 1_500, 600_000);
  const expressionDeadline = Date.now() + expressionBudgetMs;
  let expressionCalendar = null;
  const allAiChannelRows = [...channelGroups.values()]
    .map((group) => {
      const pricing = group.resourceId == null ? null : pricingById.get(group.resourceId);
      if (pricing?.configured && pricing.mode === 'expression' && !expressionCalendar) {
        expressionCalendar = loadHolidayCalendar();
      }
      const cost = channelCostFields({
        pricing,
        group,
        since,
        calendar: expressionCalendar,
        deadline: expressionDeadline,
        maxRows: expressionMaxRows,
      });
      return {
        channelKey: group.channelKey,
        channel: group.channel,
        model: group.model,
        modelType: pricing?.modelType || '',
        requests: group.requests,
        billableRequests: group.billableRequests,
        units: {
          characters: group.units.characters,
          audioSeconds: group.units.audio_seconds,
          images: group.units.images,
          videoSeconds: group.units.video_seconds,
          requests: group.unitRequests,
          estimatedRequests: group.estimatedRequests,
          costUnknownRequests: group.costUnknownRequests,
        },
        estimatedRequests: group.estimatedRequests,
        costUnknownRequests: group.costUnknownRequests,
        inputTokens: group.inputTokens,
        billableInputTokens: group.billableInputTokens,
        outputTokens: group.outputTokens,
        cacheReadTokens: group.cacheReadTokens,
        cacheWriteTokens: group.cacheWriteTokens,
        errors: group.errors,
        avgFirstByteMs: group.latencySamples
          ? Math.round(group.latencyTotal / group.latencySamples)
          : 0,
        streamRequests: group.streamRequests,
        pricingConfigured: Boolean(pricing?.configured),
        billingConfigured: Boolean(pricing?.configured),
        billingMode: pricing ? pricing.mode : '',
        ...cost,
        costMessage: cost.statusReason || '',
      };
    })
    .sort(
      (a, b) =>
        b.requests - a.requests ||
        a.channel.localeCompare(b.channel, 'zh-CN') ||
        a.model.localeCompare(b.model, 'zh-CN')
    );
  /*
   * AI 消耗明细只返回可归属分组；未归属请求不进入 channels，避免
   * 「未记录渠道」噪音。访问日志筛选需要独立的未过滤来源，见 accessChannels。
   */
  const aiChannelRows = allAiChannelRows.filter((row) => row.channelKey !== '');
  const unattributedRequests = allAiChannelRows
    .filter((row) => row.channelKey === '')
    .reduce((sum, row) => sum + row.requests, 0);
  const pricedRows = aiChannelRows.filter((row) => row.pricingConfigured);
  const numericCostRows = pricedRows.filter(
    (row) => row.estimatedCost !== null && Number.isFinite(Number(row.estimatedCost))
  );
  const aiEstimatedCost = numericCostRows.length
    ? numericCostRows.reduce((sum, row) => sum + Number(row.estimatedCost), 0)
    : null;
  const aiCostPartial = pricedRows.some((row) => row.costPartial);
  const aiHasCostError = pricedRows.some((row) => row.costStatus === 'error');
  let aiCostStatus = 'unconfigured';
  if (pricedRows.length) {
    if (!numericCostRows.length && aiHasCostError) aiCostStatus = 'error';
    else if (aiCostPartial) aiCostStatus = 'partial';
    else aiCostStatus = 'configured';
  }
  const holidayDataMissingYears = [
    ...new Set(
      pricedRows
        .filter((row) => row.billingMode === 'expression')
        .flatMap((row) => row.missingYears || [])
    ),
  ].sort((a, b) => a - b);
  const holidayCalendar = describeHolidayCalendar();
  const currentHolidayYear = new Date(Date.now() + 8 * 3600_000).getUTCFullYear();
  const holidayData = (holidayCalendar.remote?.years || [])
    .filter((row) => row.year >= currentHolidayYear && row.year <= currentHolidayYear + 2)
    .map((row) => ({
      year: row.year,
      source: row.source,
      sourceLabel: row.sourceLabel,
      status: row.status,
    }));
  const aiAccessChannelRows = allAiChannelRows.map((row) => ({
    channelKey: row.channelKey,
    channel: row.channel,
    model: row.model,
    requests: row.requests,
  }));
  const aiSeriesRows = db
    .prepare(
      `SELECT ${bucketExpr} AS bucket,
              COALESCE(SUM(CASE WHEN ${AI_TOKEN_ROW_CONDITION} THEN input_tokens ELSE 0 END), 0) AS input_tokens,
              COALESCE(SUM(CASE WHEN ${AI_TOKEN_ROW_CONDITION} THEN ${AI_ROW_BILLABLE_INPUT_EXPR} ELSE 0 END), 0) AS billable_input_tokens,
              COALESCE(SUM(CASE WHEN ${AI_TOKEN_ROW_CONDITION} THEN output_tokens ELSE 0 END), 0) AS output_tokens,
              COALESCE(SUM(CASE WHEN ${AI_TOKEN_ROW_CONDITION} THEN ${AI_ROW_CACHE_READ_EXPR} ELSE 0 END), 0) AS cache_read_tokens,
              COALESCE(SUM(CASE WHEN ${AI_TOKEN_ROW_CONDITION} THEN ${AI_ROW_CACHE_WRITE_EXPR} ELSE 0 END), 0) AS cache_write_tokens
         FROM access_logs
        WHERE created_at >= ? AND kind = 'ai'
        GROUP BY bucket`
    )
    .all(since);
  const aiByBucket = new Map(aiSeriesRows.map((row) => [row.bucket, row]));
  /*
   * AI Token 消耗趋势（1.13.1，1.30.0 第 16 组调整）：与上方图表同一窗口、
   * 同一时区分桶，口径与 aiTotals 一致——排除 count_tokens 行。柱高改为
   * 「输入（非缓存）+ 输出 + 缓存读取 + 缓存写入」四项之和，并保留原始输入
   * rawInput 供明细辅助展示。缓存读取 / 写入单列，不重复计入输入。
   */
  const aiSeries = buckets.map((bucket) => {
    const row = aiByBucket.get(bucket.key);
    const input = nonNegInt(row?.billable_input_tokens);
    const rawInput = nonNegInt(row?.input_tokens);
    const output = nonNegInt(row?.output_tokens);
    const cacheRead = nonNegInt(row?.cache_read_tokens);
    const cacheWrite = nonNegInt(row?.cache_write_tokens);
    return {
      bucket: bucket.key,
      label: bucket.label,
      input,
      rawInput,
      output,
      cacheRead,
      cacheWrite,
      total: input + output + cacheRead + cacheWrite,
    };
  });
  const aiRequests = Number(aiTotals?.requests) || 0;
  const aiStreamRequests = Number(aiTotals?.stream_requests) || 0;
  /*
   * ai.tokens（1.30.0 第 16 组）：input 仍是原始输入，语义不变；
   * billableInput 是非缓存输入；total 是四项之和，供统计页五张卡片与趋势
   * 头部汇总使用，前端不得用 input 重算，避免 OpenAI 缓存命中重复计数。
   */
  const aiBillableInput = nonNegInt(aiTotals?.billable_input_tokens);
  const aiOutput = nonNegInt(aiTotals?.output_tokens);
  const aiCacheRead = nonNegInt(aiTotals?.cache_read_tokens);
  const aiCacheWrite = nonNegInt(aiTotals?.cache_write_tokens);
  const ai = {
    requests: aiRequests,
    /* 计费请求数：成功完成的推理 POST，口径见 AI_BILLABLE_REQUESTS_EXPR。 */
    billableRequests: Number(aiTotals?.billable_requests) || 0,
    countRequests: Number(aiTotals?.count_requests) || 0,
    errors: Number(aiTotals?.errors) || 0,
    tokens: {
      input: nonNegInt(aiTotals?.input_tokens),
      billableInput: aiBillableInput,
      output: aiOutput,
      cacheRead: aiCacheRead,
      cacheWrite: aiCacheWrite,
      total: aiBillableInput + aiOutput + aiCacheRead + aiCacheWrite,
    },
    streamRequests: aiStreamRequests,
    streamRatio: aiRequests ? aiStreamRequests / aiRequests : 0,
    /* 非对话单位用量（1.33.0 P2）：字符 / 音频秒 / 图片 / 视频秒与估算/未知计数。 */
    units: {
      characters: nonNegInt(aiTotals?.unit_characters),
      audioSeconds: Math.max(0, Number(aiTotals?.unit_audio_seconds) || 0),
      images: nonNegInt(aiTotals?.unit_images),
      videoSeconds: Math.max(0, Number(aiTotals?.unit_video_seconds) || 0),
      requests: nonNegInt(aiTotals?.unit_requests),
      estimatedRequests: nonNegInt(aiTotals?.unit_estimated_requests),
      costUnknownRequests: nonNegInt(aiTotals?.unit_cost_unknown_requests),
    },
    avgFirstByteMs: Math.round(Number(aiTotals?.avg_first_byte_ms) || 0),
    models: aiModels,
    channels: aiChannelRows,
    /* 访问日志筛选用的未过滤渠道来源（1.26.0），仍包含「未记录渠道」。 */
    accessChannels: aiAccessChannelRows,
    unattributedRequests,
    costStatus: aiCostStatus,
    estimatedCost: aiEstimatedCost,
    costPartial: aiCostPartial,
    holidayDataMissingYears,
    holidayData,
    series: aiSeries,
  };

  return {
    range,
    since,
    totals: {
      requests: Number(totals?.requests) || 0,
      bytes: Number(totals?.bytes) || 0,
      errors: Number(totals?.errors) || 0,
      targets: Number(totals?.targets) || 0,
      aiRequests: Number(totals?.ai_requests) || 0,
    },
    series,
    kinds,
    targets,
    variants,
    ai,
  };
}

function availabilityOf(ok, fail) {
  const attempted = ok + fail;
  return {
    ok,
    fail,
    attempted,
    availability: attempted ? ok / attempted : null,
  };
}

function availabilityTotalsRow(row) {
  const ok = Number(row?.ok) || 0;
  const fail = Number(row?.fail) || 0;
  return {
    requests: Number(row?.requests) || 0,
    ...availabilityOf(ok, fail),
    avgFirstByteMs: Math.round(Number(row?.avg_first_byte_ms) || 0),
    avgDurationMs: Math.round(Number(row?.avg_duration_ms) || 0),
    latencySamples: Number(row?.latency_samples) || 0,
    lastSeenAt: row?.last_seen_at || null,
  };
}

/**
 * 单个 AI 模型资源的可用性（1.13.2）：资源卡片「可用性」按钮使用。
 *
 * 归属规则（按优先级）：
 * 1. detail.resource_id —— 1.13.2 起新写入的稳定资源 ID；
 * 2. detail.resource_slug —— 同版本的稳定 slug；
 * 3. detail.upstream_resource + model —— 1.13.0/1.13.1 的历史行（当时只记了
 *    资源名称和映射后模型名）。名称可能被改过，因此只作为兼容回退，并且要求
 *    模型名同时匹配，避免不同资源使用同名模型时把数据混在一起。
 *
 * current 固定取最近 1 小时（与所选历史窗口无关），用于卡片上的「当前可用性
 * 和延迟」；buckets/totals 跟随 range（24h/7d/30d），供历史趋势图使用。
 */
export function getResourceAvailability({
  resource,
  range: rawRange = '24h',
  now = Date.now(),
  tzMinutes = 0,
} = {}) {
  flushAccessLogs();
  const range = normalizeRange(rawRange, TRAFFIC_RANGES, '24h');
  const tz = normalizeTzMinutes(tzMinutes);
  const buckets = buildBuckets(range, now, tz);
  const since = windowStart(range, now, tz).toISOString();
  const currentSince = new Date(now - 60 * 60 * 1000).toISOString();

  const clauses = [];
  const params = [];
  const id = Number(resource?.id);
  if (Number.isInteger(id) && id > 0) {
    clauses.push(`(json_valid(detail) AND json_extract(detail, '$.resource_id') = ?)`);
    params.push(id);
  }
  const slug = String(resource?.slug || '').trim();
  if (slug) {
    // slug 只兜底没有 resource_id 的行：同一条日志一旦带 ID，就以 ID 为准，
    // 避免资源改名/改 slug 或旧数据复用 slug 时串到另一个资源。
    clauses.push(
      `(json_valid(detail) AND json_extract(detail, '$.resource_id') IS NULL AND json_extract(detail, '$.resource_slug') = ?)`
    );
    params.push(slug);
  }
  const name = String(resource?.name || '').trim();
  const model = String(resource?.ai?.model || '').trim();
  if (name && model) {
    clauses.push(
      `(json_valid(detail) AND json_extract(detail, '$.resource_id') IS NULL
        AND COALESCE(json_extract(detail, '$.resource_slug'), '') = ''
        AND json_extract(detail, '$.upstream_resource') = ? AND model = ?)`
    );
    params.push(name, model);
  }
  const attribution = clauses.length ? `(${clauses.join(' OR ')})` : '0';

  const totalsSql = `
      SELECT COUNT(*) AS requests,
             COALESCE(SUM(CASE WHEN ${AI_OK_EXPR} THEN 1 ELSE 0 END), 0) AS ok,
             COALESCE(SUM(CASE WHEN ${AI_FAIL_EXPR} THEN 1 ELSE 0 END), 0) AS fail,
             COALESCE(AVG(CASE WHEN first_byte_ms > 0 THEN first_byte_ms END), 0) AS avg_first_byte_ms,
             COALESCE(AVG(CASE WHEN duration_ms > 0 THEN duration_ms END), 0) AS avg_duration_ms,
             COALESCE(SUM(CASE WHEN first_byte_ms > 0 THEN 1 ELSE 0 END), 0) AS latency_samples,
             MAX(created_at) AS last_seen_at
        FROM access_logs
       WHERE kind = 'ai' AND created_at >= ? AND ${attribution}`;
  const totals = availabilityTotalsRow(
    db.prepare(totalsSql).get(since, ...params)
  );
  const current = availabilityTotalsRow(
    db.prepare(totalsSql).get(currentSince, ...params)
  );

  // 逐桶可用率与延迟。attempted=0 的桶 availability 为 null，前端折线在此处断开。
  const bucketExpr = bucketExpression(range, tz);
  const rows = db
    .prepare(
      `SELECT ${bucketExpr} AS bucket,
              COUNT(*) AS requests,
              COALESCE(SUM(CASE WHEN ${AI_OK_EXPR} THEN 1 ELSE 0 END), 0) AS ok,
              COALESCE(SUM(CASE WHEN ${AI_FAIL_EXPR} THEN 1 ELSE 0 END), 0) AS fail,
              COALESCE(AVG(CASE WHEN first_byte_ms > 0 THEN first_byte_ms END), 0) AS avg_first_byte_ms,
              COALESCE(SUM(CASE WHEN first_byte_ms > 0 THEN 1 ELSE 0 END), 0) AS latency_samples
         FROM access_logs
        WHERE kind = 'ai' AND created_at >= ? AND ${attribution}
        GROUP BY bucket`
    )
    .all(since, ...params);
  const byBucket = new Map(rows.map((row) => [row.bucket, row]));
  const series = buckets.map((bucket) => {
    const row = byBucket.get(bucket.key);
    const ok = Number(row?.ok) || 0;
    const fail = Number(row?.fail) || 0;
    return {
      bucket: bucket.key,
      label: bucket.label,
      requests: Number(row?.requests) || 0,
      ...availabilityOf(ok, fail),
      avgFirstByteMs: Math.round(Number(row?.avg_first_byte_ms) || 0),
      latencySamples: Number(row?.latency_samples) || 0,
    };
  });

  return {
    resourceId: Number.isInteger(id) && id > 0 ? id : null,
    resourceName: name,
    model,
    range,
    since,
    labels: buckets.map((bucket) => bucket.label),
    buckets: series,
    current,
    totals,
  };
}

function likePattern(q) {
  return `%${String(q).replace(/[\\%_]/g, '\\$&')}%`;
}

function accessFilters({
  range,
  kind,
  status,
  q,
  model,
  stream,
  resourceId,
  resourceSlug,
  channel,
  now,
}) {
  const clauses = [];
  const params = [];
  const normalizedRange = normalizeRange(range, ACCESS_LOG_RANGES, '7d');
  const since = sinceFor(normalizedRange, now);
  if (since) {
    clauses.push('created_at >= ?');
    params.push(since);
  }
  const normalizedKind = ACCESS_KINDS.includes(kind) ? kind : '';
  if (normalizedKind) {
    clauses.push('kind = ?');
    params.push(normalizedKind);
  }
  // 模型过滤：精确匹配，只对 kind=ai 的日志有实际意义（其余类型 model=''）。
  const normalizedModel = String(model || '').trim().slice(0, 120);
  if (normalizedModel) {
    clauses.push('model = ?');
    params.push(normalizedModel);
  }
  // 「只看流式」开关：仅接受真值形态，其余（''、'0'、非法值）不加条件。
  if (stream === true || stream === 1 || stream === '1') {
    clauses.push('is_stream = 1');
  }
  /*
   * 渠道过滤（1.26.0）：与 AI 消耗分组的归属优先级一致。
   * resource_id / resource_slug / 历史名称三者只取一个生效；历史名称只在
   * 没有稳定 ID/slug 的行上匹配，避免把已绑定资源的记录重复算到历史渠道。
   */
  const wantedId = Number(resourceId);
  const slug = String(resourceSlug || '').trim().slice(0, 200);
  const channelName = String(channel || '').trim().slice(0, 200);
  if (Number.isInteger(wantedId) && wantedId > 0) {
    const resource = db
      .prepare(`SELECT slug FROM resources WHERE id = ? AND kind = 'ai_model'`)
      .get(wantedId);
    if (resource?.slug) {
      // 同一渠道的历史行可能只写了 slug：按 ID 筛选时一并命中。
      clauses.push(
        `(json_valid(detail) AND (
           json_extract(detail, '$.resource_id') = ?
           OR (json_extract(detail, '$.resource_id') IS NULL
               AND json_extract(detail, '$.resource_slug') = ?)
         ))`
      );
      params.push(wantedId, String(resource.slug));
    } else {
      clauses.push(`(json_valid(detail) AND json_extract(detail, '$.resource_id') = ?)`);
      params.push(wantedId);
    }
  } else if (slug) {
    clauses.push(
      `(json_valid(detail) AND json_extract(detail, '$.resource_id') IS NULL
        AND json_extract(detail, '$.resource_slug') = ?)`
    );
    params.push(slug);
  } else if (channelName === '__none__') {
    // 与消耗统计同一归属口径：只有无法解析到当前资源、且没有历史名称的行
    // 才算「未记录渠道」；已删除资源但保留历史名称的行仍归历史渠道。
    clauses.push(
      `NOT (json_valid(detail) AND (
         EXISTS (
           SELECT 1 FROM resources r
            WHERE r.kind = 'ai_model'
              AND r.id = json_extract(detail, '$.resource_id')
         )
         OR (json_extract(detail, '$.resource_id') IS NULL AND EXISTS (
           SELECT 1 FROM resources r
            WHERE r.kind = 'ai_model'
              AND r.slug = json_extract(detail, '$.resource_slug')
         ))
         OR COALESCE(json_extract(detail, '$.upstream_resource'), '') <> ''
         OR COALESCE(json_extract(detail, '$.modelName'), '') <> ''
       ))`
    );
  } else if (channelName) {
    clauses.push(
      `(json_valid(detail)
        AND NOT EXISTS (
          SELECT 1 FROM resources r
           WHERE r.kind = 'ai_model'
             AND r.id = json_extract(detail, '$.resource_id')
        )
        AND NOT (
          json_extract(detail, '$.resource_id') IS NULL AND EXISTS (
            SELECT 1 FROM resources r
             WHERE r.kind = 'ai_model'
               AND r.slug = json_extract(detail, '$.resource_slug')
          )
        )
        AND (json_extract(detail, '$.upstream_resource') = ?
             OR (COALESCE(json_extract(detail, '$.upstream_resource'), '') = ''
                 AND json_extract(detail, '$.modelName') = ?)))`
    );
    params.push(channelName, channelName);
  }
  if (status === 'error') clauses.push('status >= 400');
  else if (status === 'success') clauses.push('status < 400');
  const keyword = String(q || '').trim().slice(0, 100);
  if (keyword) {
    // detail 也参与搜索：AI 网关的请求 ID / 上游请求 ID 只存在 detail JSON 里，
    // 客户端报错后可以直接把 request-id 粘进搜索框反查对应日志行。
    clauses.push(
      `(target_name LIKE ? ESCAPE '\\' OR slug LIKE ? ESCAPE '\\'
        OR path LIKE ? ESCAPE '\\' OR variant LIKE ? ESCAPE '\\'
        OR detail LIKE ? ESCAPE '\\')`
    );
    const pattern = likePattern(keyword);
    params.push(pattern, pattern, pattern, pattern, pattern);
  }
  return {
    where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '',
    params,
    range: normalizedRange,
  };
}

export function listAccessLogs({
  page = 1,
  pageSize = 50,
  range = '7d',
  kind = '',
  status = 'all',
  q = '',
  model = '',
  stream = '',
  resourceId = '',
  resourceSlug = '',
  channel = '',
  now = Date.now(),
} = {}) {
  // 分页查询前先落库：刚结束的请求要能出现在第一页。
  flushAccessLogs();
  const filters = accessFilters({
    range,
    kind,
    status,
    q,
    model,
    stream,
    resourceId,
    resourceSlug,
    channel,
    now,
  });
  const size = Math.min(100, Math.max(10, Number(pageSize) || 50));
  const total = Number(
    db.prepare(`SELECT COUNT(*) AS n FROM access_logs ${filters.where}`).get(...filters.params).n
  ) || 0;
  const totalPages = Math.ceil(total / size);
  const current = Math.min(Math.max(1, Number(page) || 1), Math.max(1, totalPages));
  const offset = (current - 1) * size;
  const aiResources = db
    .prepare(`SELECT id, slug, name FROM resources WHERE kind = 'ai_model'`)
    .all();
  const resourceById = new Map(
    aiResources.map((row) => [Number(row.id), String(row.name || '').trim()])
  );
  const resourceBySlug = new Map(
    aiResources.map((row) => [String(row.slug || ''), String(row.name || '').trim()])
  );
  // 与 AI 消耗统计同一归属口径，供详情抽屉展示渠道名（不写进 model 列）。
  const channelNameOf = (detail) => {
    if (!detail || typeof detail !== 'object') return '未记录渠道';
    const id = Number(detail.resource_id);
    if (Number.isInteger(id) && id > 0 && resourceById.has(id)) {
      return resourceById.get(id);
    }
    if (detail.resource_id == null) {
      const slug = String(detail.resource_slug || '');
      if (slug && resourceBySlug.has(slug)) return resourceBySlug.get(slug);
    }
    const historical =
      String(detail.upstream_resource || '').trim() ||
      String(detail.modelName || '').trim();
    return historical || '未记录渠道';
  };
  const items = db
    .prepare(
      `SELECT id, created_at, kind, target_type, target_id, target_name, slug,
              variant, method, path, status, bytes, duration_ms, ip, user_agent,
              model, upstream_model, input_tokens, output_tokens, is_stream, first_byte_ms,
              detail
         FROM access_logs ${filters.where}
        ORDER BY created_at DESC, id DESC
        LIMIT ? OFFSET ?`
    )
    .all(...filters.params, size, offset)
    .map((row) => {
      const detail = parseDetail(row.detail);
      return {
        id: Number(row.id),
        createdAt: row.created_at,
        kind: row.kind,
        targetType: row.target_type,
        targetId: row.target_id == null ? null : Number(row.target_id),
        targetName: row.target_name,
        slug: row.slug,
        variant: row.variant,
        method: row.method,
        path: row.path,
        status: Number(row.status) || 0,
        bytes: Number(row.bytes) || 0,
        durationMs: Number(row.duration_ms) || 0,
        ip: row.ip,
        userAgent: row.user_agent,
        // 1.13.0 AI 消耗指标列；历史行是默认值（model=''、tokens=0）。
        model: row.model || '',
        upstreamModel: row.upstream_model || '',
        inputTokens: Number(row.input_tokens) || 0,
        outputTokens: Number(row.output_tokens) || 0,
        isStream: Number(row.is_stream) === 1,
        firstByteMs: Number(row.first_byte_ms) || 0,
        channelName: row.kind === 'ai' ? channelNameOf(detail) : '',
        detail,
      };
    });

  return {
    items,
    total,
    page: current,
    pageSize: size,
    totalPages,
    range: filters.range,
    // 生效的访问日志保留天数（设置页可调 7-365），前端脚注文案用。
    retentionDays: readLogRetentionDays(),
  };
}

function auditFilters({ range, q, now }) {
  const clauses = [];
  const params = [];
  const normalized = normalizeRange(range, AUDIT_RANGES, '30d');
  const since = sinceFor(normalized, now);
  if (since) {
    clauses.push('created_at >= ?');
    params.push(since);
  }
  const keyword = String(q || '').trim().slice(0, 100);
  if (keyword) {
    clauses.push(
      `(action LIKE ? ESCAPE '\\' OR target_name LIKE ? ESCAPE '\\'
        OR username LIKE ? ESCAPE '\\' OR detail LIKE ? ESCAPE '\\')`
    );
    const pattern = likePattern(keyword);
    params.push(pattern, pattern, pattern, pattern);
  }
  return {
    where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '',
    params,
    range: normalized,
  };
}

export function listAuditLogs({
  page = 1,
  pageSize = 50,
  range = '30d',
  q = '',
  now = Date.now(),
} = {}) {
  const filters = auditFilters({ range, q, now });
  const size = Math.min(100, Math.max(10, Number(pageSize) || 50));
  const total = Number(
    db.prepare(`SELECT COUNT(*) AS n FROM audit_logs ${filters.where}`).get(...filters.params).n
  ) || 0;
  const totalPages = Math.ceil(total / size);
  const current = Math.min(Math.max(1, Number(page) || 1), Math.max(1, totalPages));
  const offset = (current - 1) * size;
  const items = db
    .prepare(
      `SELECT id, created_at, action, target_type, target_id, target_name,
              detail, username, ip, user_agent
         FROM audit_logs ${filters.where}
        ORDER BY created_at DESC, id DESC
        LIMIT ? OFFSET ?`
    )
    .all(...filters.params, size, offset)
    .map((row) => ({
      id: Number(row.id),
      createdAt: row.created_at,
      action: row.action,
      targetType: row.target_type,
      targetId: row.target_id == null ? null : Number(row.target_id),
      targetName: row.target_name,
      detail: parseDetail(row.detail),
      username: row.username,
      ip: row.ip,
      userAgent: row.user_agent,
    }));

  return {
    items,
    total,
    page: current,
    pageSize: size,
    totalPages,
    range: filters.range,
  };
}

export function pruneLogs(now = Date.now()) {
  // 先写掉队列里的记录再按保留期清理，避免旧时间戳的记录在清理后才落库。
  flushAccessLogs();
  // 访问日志保留期可在设置页调整（7-365 天，默认 90）；操作日志固定 365 天。
  const accessDays = readLogRetentionDays();
  const accessCutoff = new Date(now - accessDays * 24 * 60 * 60 * 1000).toISOString();
  const auditCutoff = new Date(now - AUDIT_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const access = db.prepare('DELETE FROM access_logs WHERE created_at < ?').run(accessCutoff).changes;
  const audit = db.prepare('DELETE FROM audit_logs WHERE created_at < ?').run(auditCutoff).changes;
  return { access: Number(access) || 0, audit: Number(audit) || 0 };
}

export function startLogRetention() {
  const removed = pruneLogs();
  if (removed.access || removed.audit) {
    console.log(
      `[logs] 已清理过期日志：访问 ${removed.access} 条，操作 ${removed.audit} 条`
    );
  }
  const timer = setInterval(() => {
    try {
      pruneLogs();
    } catch (err) {
      console.error('[logs] 清理日志失败:', err.message);
    }
  }, 6 * 60 * 60 * 1000);
  timer.unref?.();
  return timer;
}
