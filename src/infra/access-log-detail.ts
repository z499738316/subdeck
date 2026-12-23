/*
 * 访问/操作日志的 detail 序列化与 499 排障上下文。
 *
 * 自 src/logs.js 抽出：logs.js 是 >1000 行存量文件，规模门禁禁止继续增长，
 * 这里集中纯函数，行为与抽取前一致。只处理 JSON 长度、固定阶段枚举与
 * 0–999 整数归一化，并统一剔除裸 PAT 令牌；不接触请求/响应体、请求头或上游地址。
 */
import { isBillableAiRequest } from '../shared/ai/billable-request.js';
import { redactPatTokens } from '../shared/pat-redact.js';

/** 访问日志上下文 seam：业务字段由调用方提供，这里只读写已知键。 */
export interface AccessLogContext {
  kind?: unknown;
  isStream?: unknown;
  firstByteMs?: unknown;
  detail?: Record<string, unknown> | null;
  [key: string]: unknown;
}

export function truncate(value: unknown, max: number): string {
  const text = redactPatTokens(String(value == null ? '' : value));
  return text.length > max ? text.slice(0, max) : text;
}

export function safeDetail(detail: unknown): string {
  if (!detail || typeof detail !== 'object') return '{}';
  let json;
  try {
    json = redactPatTokens(JSON.stringify(detail));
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

export function parseDetail(value: unknown): Record<string, unknown> {
  if (!value) return {};
  try {
    // 边界：detail 列在库内是 JSON 文本；调用方以 unknown 传入（SQL 行字段）。
    const parsed = JSON.parse(value as string);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function nonNegInt(value: unknown): number {
  return Math.max(0, Math.round(Number(value) || 0));
}

/**
 * access_logs.target_id 归一：仅真实正整数（含整数字符串）写数值，其余一律 NULL。
 * 读方（归因、日志接口、用量分组）以 NULL 表示「未归属」，0 会被当成真实聚合 id，
 * 所以不能直接用 Number(x) 判整数——Number(null)、Number('')、Number(false) 都是 0。
 */
export function normalizeTargetId(value: unknown): number | null {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
    return null;
  }
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

/**
 * 访问日志里的上游密钥名称清洗：删除 Unicode 控制字符（类别 Cc）→ 去首尾
 * 空白 → 按码点截到 60；结果为空返回空串（调用方不写该键）。
 */
export function cleanUpstreamKeyName(value: unknown): string {
  const text = String(value ?? '')
    .replace(/\p{Cc}/gu, '')
    .trim();
  if (!text) return '';
  const points = Array.from(text);
  return points.length > 60 ? points.slice(0, 60).join('') : text;
}

/*
 * 499 排障上下文只接受固定阶段枚举与 3 位以内的非负整数；AI 网关传入的
 * snapshot 在这里再校验一次，避免访问日志契约随上游实现漂移。
 */
const AI_ABORT_STAGES = new Set([
  'pre_upstream',
  'awaiting_upstream_headers',
  'upstream_responded',
  'streaming',
  'writing_response',
  'unknown',
]);

/** 生命周期快照 seam：字段由上游提供，本文件只按固定白名单读取。 */
interface AbortLifecycle {
  snapshot?: (observed: { clientStarted: boolean; isStream: boolean }) => {
    stage?: string;
    upstreamStatus?: unknown;
    candidateIndex?: unknown;
    attempts?: unknown;
    firstByteMs?: unknown;
  } | null;
}

interface AbortSnapshot {
  stage: string;
  upstreamStatus: number;
  candidateIndex: number;
  attempts: number;
  firstByteMs: number;
}

function abortCount(value: unknown): number {
  return Math.min(999, nonNegInt(value));
}

function abortSnapshot(
  lifecycle: AbortLifecycle | null | undefined,
  observed: { clientStarted: boolean; isStream: boolean },
): AbortSnapshot {
  try {
    const snapshot = lifecycle?.snapshot?.(observed) || {};
    const stage = snapshot.stage;
    return {
      // 非法/缺失 stage（含 undefined）与 base 的 Set.has 结果一致，回落 unknown。
      stage: stage !== undefined && AI_ABORT_STAGES.has(stage) ? stage : 'unknown',
      upstreamStatus: abortCount(snapshot.upstreamStatus),
      candidateIndex: abortCount(snapshot.candidateIndex),
      attempts: abortCount(snapshot.attempts),
      // first_byte_ms 是既有列（真实毫秒，非负整数），不套 abort_* 的 999 上限。
      firstByteMs: nonNegInt(snapshot.firstByteMs),
    };
  } catch {
    return { stage: 'unknown', upstreamStatus: 0, candidateIndex: 0, attempts: 0, firstByteMs: 0 };
  }
}

interface FinalizeLogOptions {
  status?: number;
  lifecycle?: unknown;
  clientStarted?: boolean;
}

/**
 * AI 行最终日志上下文：
 * - 499：追加 abort_* 并合并断开前观测到的首字节耗时，四个 abort_* 的键名和值不变；
 * - 非 499：至少发出过 1 次上游请求时追加 candidate_index / upstream_attempts；
 * - 未触达上游、非 AI、历史行原样返回。生命周期快照缺失或抛异常时按
 *   unknown/零值兜底，不影响落库。
 */
export function finalizeLogContext<T extends AccessLogContext>(
  context: T,
  { status = 0, lifecycle = null, clientStarted = false }: FinalizeLogOptions = {},
): T {
  if (context?.kind !== 'ai') return context;
  // 边界：lifecycle 由 AI 网关以 unknown 注入，按本地快照 seam 读取（可选链兜底）。
  if (status === 499) {
    const snapshot = abortSnapshot(lifecycle as AbortLifecycle | null, {
      clientStarted,
      isStream: Boolean(context.isStream),
    });
    return {
      ...context,
      firstByteMs: Math.max(nonNegInt(context.firstByteMs), snapshot.firstByteMs),
      detail: {
        ...(context.detail || {}),
        abort_stage: snapshot.stage,
        abort_upstream_status: snapshot.upstreamStatus,
        abort_candidate_index: snapshot.candidateIndex,
        abort_upstream_attempts: snapshot.attempts,
      },
    };
  }
  const snapshot = abortSnapshot(lifecycle as AbortLifecycle | null, {
    clientStarted: false,
    isStream: Boolean(context.isStream),
  });
  if (snapshot.attempts < 1) return context;
  return {
    ...context,
    detail: {
      ...(context.detail || {}),
      candidate_index: snapshot.candidateIndex,
      upstream_attempts: snapshot.attempts,
    },
  };
}

/*
 * AI-3 费用定格：五个费用键只允许出现在最终计费的 AI 行上。
 * 落库收尾时按与 AI_BILLABLE_REQUEST_CONDITION 对齐的 JS 谓词再过滤一次，
 * 覆盖 onUsage 早于响应写出的入口（count_tokens、4xx/5xx、499、stream_error、GET/OPTIONS/HEAD）。
 */
const COST_DETAIL_KEYS = ['cost', 'cost_mode', 'cost_tier', 'cost_unknown', 'cost_unbilled'];

/** 返回剥掉五个费用键的新对象；没有这些键时原样返回。 */
export function omitCostDetailKeys(
  detail: Record<string, unknown> | null,
): Record<string, unknown> | null {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return detail;
  if (!COST_DETAIL_KEYS.some((key) => key in detail)) return detail;
  const copy = { ...detail };
  for (const key of COST_DETAIL_KEYS) delete copy[key];
  return copy;
}

interface FinalizeCostOptions {
  status?: number;
  method?: string;
  path?: string;
}

/**
 * 访问日志落库收尾：非计费 AI 行剥掉费用键（01 §5.1「何时不写」）。
 * 只剥费用键，不动其他 detail；谓词抛错时按「非计费」降级，保证整行仍落库。
 */
export function finalizeAiCostContext<T extends AccessLogContext>(
  context: T,
  { status = 0, method = '', path = '' }: FinalizeCostOptions = {},
): T {
  if (context?.kind !== 'ai') return context;
  const detail = context.detail;
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return context;
  let billable = false;
  try {
    billable = isBillableAiRequest({ method, status, path, detail });
  } catch {
    /* 谓词异常按非计费降级：只剥费用键，不丢整行 */
  }
  if (billable) return context;
  const cleaned = omitCostDetailKeys(detail);
  return cleaned === detail ? context : { ...context, detail: cleaned };
}
