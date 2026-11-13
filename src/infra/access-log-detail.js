/*
 * 访问/操作日志的 detail 序列化与 499 排障上下文。
 *
 * 自 src/logs.js 抽出：logs.js 是 >1000 行存量文件，规模门禁禁止继续增长，
 * 这里集中纯函数，行为与抽取前一致。只处理 JSON 长度、固定阶段枚举与
 * 0–999 整数归一化；不接触请求/响应体、请求头、上游地址或凭据。
 */

export function truncate(value, max) {
  const text = String(value == null ? '' : value);
  return text.length > max ? text.slice(0, max) : text;
}

export function safeDetail(detail) {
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

export function parseDetail(value) {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function nonNegInt(value) {
  return Math.max(0, Math.round(Number(value) || 0));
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

function abortCount(value) {
  return Math.min(999, nonNegInt(value));
}

function abortSnapshot(lifecycle, observed) {
  try {
    const snapshot = lifecycle?.snapshot?.(observed) || {};
    return {
      stage: AI_ABORT_STAGES.has(snapshot.stage) ? snapshot.stage : 'unknown',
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

/**
 * 499 行最终日志上下文：只有 kind=ai 的 499 行追加 abort_* 并合并断开前
 * 观测到的首字节耗时；正常完成、非 AI、历史行原样返回。生命周期快照缺失
 * 或抛异常时按 unknown 兜底，不影响落库。
 */
export function finalizeLogContext(
  context,
  { status = 0, lifecycle = null, clientStarted = false } = {},
) {
  if (status !== 499 || context?.kind !== 'ai') return context;
  const snapshot = abortSnapshot(lifecycle, {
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
