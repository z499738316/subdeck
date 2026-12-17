/*
 * 归因紧凑存储编解码与字符预算裁剪（纯函数，无 IO）。
 */
import {
  ATTRIBUTION_MAX_ATTEMPTS,
  ATTRIBUTION_MAX_CANDIDATES,
  ATTRIBUTION_VERSION,
  cleanAttributionText,
  normalizeAttempt,
  normalizeCandidate,
  normalizeErrorCategory,
  normalizeFinal,
  normalizeTrace,
} from './attribution.js';
import type {
  AttributionAttempt,
  AttributionCandidate,
  AttributionFinal,
  AttributionTrace,
} from './attribution.js';

function flag(value: unknown): boolean {
  return value === true || value === 1;
}

function finiteInt(value: unknown, fallback = 0): number {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.round(number)) : fallback;
}

function candidateRow(item: AttributionCandidate): unknown[] {
  return [
    item.index,
    item.resourceId,
    item.resourceName,
    item.resourceSlug,
    item.model,
    item.upstreamModel,
    item.modelType,
    item.targetType,
    item.mode,
    item.priority,
    item.weight,
    item.attempted ? 1 : 0,
    item.skipReason,
    item.attemptIndexes,
  ];
}

function attemptRow(item: AttributionAttempt): unknown[] {
  return [
    item.index,
    item.candidateIndex,
    item.resourceId,
    item.resourceName,
    item.resourceSlug,
    item.model,
    item.upstreamModel,
    item.endpointType,
    item.protocol,
    item.upstreamKeyOrdinal,
    item.upstreamKeyId,
    item.upstreamKeyName,
    item.upstreamKeyPrefix,
    item.upstreamStatus,
    item.errorCategory,
    item.durationMs,
    item.retry ? 1 : 0,
    item.failover ? 1 : 0,
    item.result,
    item.streamError ? 1 : 0,
  ];
}

function finalRow(item: AttributionFinal): unknown[] {
  return [
    item.clientStatus,
    item.errorCategory,
    item.finalCandidateIndex,
    item.finalAttemptIndex,
    item.finalResourceId,
    item.finalResourceName,
    item.finalResourceSlug,
    item.finalModel,
    item.finalUpstreamModel,
    item.finalEndpointType,
    item.finalUpstreamKeyOrdinal,
    item.finalUpstreamKeyId,
    item.finalUpstreamKeyName,
    item.finalUpstreamKeyPrefix,
    item.candidatesTotal,
    item.attemptsTotal,
    item.retryCount,
    item.failoverCount,
    item.truncated ? 1 : 0,
    item.streamError ? 1 : 0,
    item.abortStage,
    item.responseType,
  ];
}

function readFinal(row: unknown): AttributionFinal {
  const list = Array.isArray(row) ? row : [];
  return normalizeFinal({
    clientStatus: list[0],
    errorCategory: list[1],
    finalCandidateIndex: list[2],
    finalAttemptIndex: list[3],
    finalResourceId: list[4],
    finalResourceName: list[5],
    finalResourceSlug: list[6],
    finalModel: list[7],
    finalUpstreamModel: list[8],
    finalEndpointType: list[9],
    finalUpstreamKeyOrdinal: list[10],
    finalUpstreamKeyId: list[11],
    finalUpstreamKeyName: list[12],
    finalUpstreamKeyPrefix: list[13],
    candidatesTotal: list[14],
    attemptsTotal: list[15],
    retryCount: list[16],
    failoverCount: list[17],
    truncated: flag(list[18]),
    streamError: flag(list[19]),
    abortStage: list[20],
    responseType: list[21],
  });
}

function readCandidate(row: unknown): AttributionCandidate | null {
  if (!Array.isArray(row) || row.length < 13) return null;
  return normalizeCandidate({
    index: row[0],
    resourceId: row[1],
    resourceName: row[2],
    resourceSlug: row[3],
    model: row[4],
    upstreamModel: row[5],
    modelType: row[6],
    targetType: row[7],
    mode: row[8],
    priority: row[9],
    weight: row[10],
    attempted: flag(row[11]),
    skipReason: row[12],
    attemptIndexes: row[13],
  });
}

function readAttempt(row: unknown): AttributionAttempt | null {
  if (!Array.isArray(row) || row.length < 19) return null;
  return normalizeAttempt({
    index: row[0],
    candidateIndex: row[1],
    resourceId: row[2],
    resourceName: row[3],
    resourceSlug: row[4],
    model: row[5],
    upstreamModel: row[6],
    endpointType: row[7],
    protocol: row[8],
    upstreamKeyOrdinal: row[9],
    upstreamKeyId: row[10],
    upstreamKeyName: row[11],
    upstreamKeyPrefix: row[12],
    upstreamStatus: row[13],
    errorCategory: row[14],
    durationMs: row[15],
    retry: flag(row[16]),
    failover: flag(row[17]),
    result: row[18],
    streamError: flag(row[19]),
  });
}

/** 规范化并限制数量；超限截断并保留真实总数与 truncated 标记。 */
export function encodeAttribution(trace: AttributionTrace): Record<string, unknown> {
  const value = normalizeTrace(trace);
  return {
    v: ATTRIBUTION_VERSION,
    t: value.truncated ? 1 : 0,
    rt: value.retryCount,
    fo: value.failoverCount,
    ec: value.errorCategory,
    ct: value.candidatesTotal,
    at: value.attemptsTotal,
    c: value.candidates.map(candidateRow),
    a: value.attempts.map(attemptRow),
    f: finalRow(value.final),
  };
}

/** 解码紧凑存储；结构非法/版本不符返回 null（按历史无轨迹处理）。 */
export function decodeAttribution(raw: unknown): AttributionTrace | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (record.v !== ATTRIBUTION_VERSION) return null;
  const candidates = Array.isArray(record.c)
    ? record.c.map(readCandidate).filter((item): item is AttributionCandidate => item !== null)
    : [];
  const attempts = Array.isArray(record.a)
    ? record.a.map(readAttempt).filter((item): item is AttributionAttempt => item !== null)
    : [];
  if (!Array.isArray(record.f) || (!candidates.length && !Array.isArray(record.f))) return null;
  const final = readFinal(record.f);
  const trace: AttributionTrace = {
    version: ATTRIBUTION_VERSION,
    truncated: flag(record.t),
    retryCount: finiteInt(record.rt, final.retryCount),
    failoverCount: finiteInt(record.fo, final.failoverCount),
    errorCategory: normalizeErrorCategory(record.ec ?? final.errorCategory),
    candidatesTotal: finiteInt(record.ct, final.candidatesTotal),
    attemptsTotal: finiteInt(record.at, final.attemptsTotal),
    candidates,
    attempts,
    final,
  };
  return normalizeTrace(trace);
}

/** 列表响应不展开完整轨迹：返回去掉 attribution 的 detail 浅拷贝。 */
export function withoutAttributionDetail(detail: unknown): Record<string, unknown> {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return {};
  const copy = { ...(detail as Record<string, unknown>) };
  delete copy.attribution;
  return copy;
}

/**
 * 按字符预算裁剪归因：先保留 final/总数，再从尾部裁减候选与尝试；
 * 返回编码后的对象与裁剪后的 trace（无法落入预算时返回 null）。
 */
export function fitAttributionToBudget(
  trace: AttributionTrace,
  maxChars: number,
): { stored: Record<string, unknown>; trace: AttributionTrace } | null {
  if (!Number.isFinite(maxChars) || maxChars < 120) return null;
  let candidates = [...trace.candidates];
  let attempts = [...trace.attempts];
  let truncated = trace.truncated;
  for (
    let round = 0;
    round < ATTRIBUTION_MAX_CANDIDATES + ATTRIBUTION_MAX_ATTEMPTS + 2;
    round += 1
  ) {
    const next = normalizeTrace({
      ...trace,
      candidates,
      attempts,
      truncated:
        truncated ||
        candidates.length < trace.candidatesTotal ||
        attempts.length < trace.attemptsTotal,
    });
    const stored = encodeAttribution(next);
    if (JSON.stringify(stored).length <= maxChars) return { stored, trace: next };
    if (attempts.length) {
      attempts = attempts.slice(0, attempts.length - 1);
      truncated = true;
      continue;
    }
    if (candidates.length) {
      candidates = candidates.slice(0, candidates.length - 1);
      truncated = true;
      continue;
    }
    const minimal = normalizeTrace({
      ...trace,
      candidates: [],
      attempts: [],
      truncated: true,
      final: {
        ...trace.final,
        finalResourceName: cleanAttributionText(trace.final.finalResourceName, 24),
        finalResourceSlug: cleanAttributionText(trace.final.finalResourceSlug, 24),
        finalModel: cleanAttributionText(trace.final.finalModel, 40),
        finalUpstreamModel: cleanAttributionText(trace.final.finalUpstreamModel, 40),
        finalUpstreamKeyName: cleanAttributionText(trace.final.finalUpstreamKeyName, 24),
        finalUpstreamKeyPrefix: cleanAttributionText(trace.final.finalUpstreamKeyPrefix, 16),
      },
    });
    const minimalStored = encodeAttribution(minimal);
    return JSON.stringify(minimalStored).length <= maxChars
      ? { stored: minimalStored, trace: minimal }
      : null;
  }
  return null;
}
