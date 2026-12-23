/*
 * AI 失败链路归因轨迹构建（纯数据转换）：候选排序/索引重映射、尝试输出与最终结果。
 * 不访问请求/响应正文、头或错误报文；文本由共享 normalize 统一清洗限长。
 */
import { matchedMappingOf } from '../../shared/ai/models.js';
import {
  maskUpstreamKeyPrefix,
  normalizeAttempt,
  normalizeCandidate,
  normalizeFinal,
  normalizeTrace,
} from '../../shared/ai/attribution.js';
import type {
  AttributionAttempt,
  AttributionCandidate,
  AttributionFinal,
  AttributionTrace,
} from '../../shared/ai/attribution.js';
import type { AiModelRow } from '../../types/ai.js';
import {
  detailAbortStage,
  detailFlag,
  finalErrorCategory,
  responseTypeFor,
} from './attribution-model.js';

export interface CandidateEntryLike {
  resource?: { id?: unknown; name?: unknown; slug?: unknown } | null;
  row?: { model?: unknown; mappings?: unknown; effectiveType?: unknown } | null;
  target?: {
    resourceId?: unknown;
    model?: unknown;
    type?: unknown;
    mapping?: unknown;
    priority?: unknown;
    weight?: unknown;
  } | null;
  mode?: unknown;
}

export interface AttributionSelection {
  candidateIndex?: unknown;
  model?: unknown;
  upstreamModel?: unknown;
  resource?: { id?: unknown; name?: unknown; slug?: unknown } | null;
  protocol?: unknown;
  endpointType?: unknown;
  targetType?: unknown;
  mode?: unknown;
  priority?: unknown;
  weight?: unknown;
}

export interface CandidateFields {
  resourceId: number | null;
  resourceName: unknown;
  resourceSlug: unknown;
  model: unknown;
  upstreamModel: unknown;
  modelType: unknown;
  targetType: unknown;
  mode: unknown;
  priority: unknown;
  weight: unknown;
}
export interface SelectedContext {
  routeIndex: number;
  fields: CandidateFields;
  endpointType: unknown;
  protocol: unknown;
}
export interface AttemptState {
  index: number;
  routeIndex: number;
  fields: CandidateFields;
  endpointType: unknown;
  protocol: unknown;
  keyOrdinal: number;
  keyId: number | null;
  keyName: unknown;
  keyPrefix: unknown;
  startedAt: number;
  headersReceived: boolean;
  durationMs: number;
  upstreamStatus: number;
  errorCategory: string;
  result: string;
  retry: boolean;
  failover: boolean;
  streamError: boolean;
  active: boolean;
}
export interface TrackerState {
  active: boolean;
  meta: Record<string, unknown>;
  routeCandidates: Array<{
    routeIndex: number;
    order: number;
    fields: CandidateFields;
    attempted: boolean;
    attemptIndexes: number[];
    skipReason: string;
  }>;
  skipped: Array<{ order: number; fields: CandidateFields; skipReason: string }>;
  maxOrder: number;
  usedOrders: Set<number>;
  attempts: AttemptState[];
  attemptsTotal: number;
  retryCount: number;
  failoverCount: number;
  lastAttempt: AttemptState | null;
  current: SelectedContext | null;
  lastSelected: SelectedContext | null;
  explicitError: string | null;
  streamError: boolean;
  finalized: boolean;
  cached: AttributionTrace | null;
}

export function emptyFields(): CandidateFields {
  return {
    resourceId: null,
    resourceName: '',
    resourceSlug: '',
    model: '',
    upstreamModel: '',
    modelType: '',
    targetType: '',
    mode: '',
    priority: null,
    weight: null,
  };
}

function positiveId(value: unknown) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function mappingOf(row: CandidateEntryLike['row'], clientModel: unknown) {
  if (!row) return '';
  try {
    return matchedMappingOf(row as AiModelRow, clientModel);
  } catch {
    return String(row.model ?? '');
  }
}

export function fieldsOfEntry(entry: unknown, clientModel: unknown): CandidateFields {
  const view = (entry && typeof entry === 'object' ? entry : {}) as CandidateEntryLike;
  const target = view.target && typeof view.target === 'object' ? view.target : {};
  const resource = view.resource && typeof view.resource === 'object' ? view.resource : null;
  const row = view.row && typeof view.row === 'object' ? view.row : null;
  // 「实际模型」= 命中目标的对外名（方案 B）；无 mapping 的旧候选回退行命中名。
  const mapping = String(target.mapping ?? '').trim();
  return {
    resourceId: positiveId(resource?.id) ?? positiveId(target.resourceId),
    resourceName: resource?.name ?? '',
    resourceSlug: resource?.slug ?? '',
    model: mapping || (row ? mappingOf(row, clientModel) : String(target.model ?? '')),
    upstreamModel: row?.model ?? target.model ?? '',
    modelType: row?.effectiveType ?? target.type ?? '',
    targetType: target.type ?? '',
    mode: view.mode ?? '',
    priority: target.priority ?? null,
    weight: target.weight ?? null,
  };
}

export function fieldsOfSelection(selection: AttributionSelection, fallback: CandidateFields) {
  const resource =
    selection.resource && typeof selection.resource === 'object' ? selection.resource : null;
  return {
    ...fallback,
    resourceId: positiveId(resource?.id) ?? fallback.resourceId,
    resourceName: resource?.name ?? fallback.resourceName,
    resourceSlug: resource?.slug ?? fallback.resourceSlug,
    model: selection.model ?? fallback.model,
    upstreamModel: selection.upstreamModel ?? fallback.upstreamModel,
    targetType: selection.targetType ?? fallback.targetType,
    mode: selection.mode ?? fallback.mode,
    priority: selection.priority ?? fallback.priority,
    weight: selection.weight ?? fallback.weight,
  };
}

export function keyInfoOf(keyInfo: unknown) {
  const view = (keyInfo && typeof keyInfo === 'object' ? keyInfo : {}) as Record<string, unknown>;
  const rawId = view.id;
  const none = rawId === 'none' || rawId === null || rawId === undefined || Number(rawId) === 0;
  const id = none ? null : positiveId(rawId);
  if (none || id === null) return { ordinal: 0, id: null, name: '', prefix: '' };
  return {
    ordinal: Math.max(0, Math.round(Number(view.ordinal) || 0)),
    id,
    name: view.name ?? '',
    prefix: maskUpstreamKeyPrefix(view.prefix ?? view.mask ?? ''),
  };
}

export function routeIndexOf(value: unknown) {
  const number = Math.round(Number(value) || 0);
  return number >= 1 ? number : 1;
}

function candidateOut(
  fields: CandidateFields,
  index: number,
  attempted: boolean,
  skipReason: string,
  attemptIndexes: number[],
): AttributionCandidate {
  return normalizeCandidate({
    index,
    ...(fields as unknown as Partial<AttributionCandidate>),
    attempted,
    skipReason,
    attemptIndexes,
  });
}

function attemptOut(attempt: AttemptState, candidateIndex: number): AttributionAttempt {
  const fields = attempt.fields;
  return normalizeAttempt({
    index: attempt.index,
    candidateIndex,
    resourceId: fields.resourceId,
    resourceName: String(fields.resourceName ?? ''),
    resourceSlug: String(fields.resourceSlug ?? ''),
    model: String(fields.model ?? ''),
    upstreamModel: String(fields.upstreamModel ?? ''),
    endpointType: String(attempt.endpointType ?? ''),
    protocol: String(attempt.protocol ?? ''),
    upstreamKeyOrdinal: attempt.keyOrdinal,
    upstreamKeyId: attempt.keyId,
    upstreamKeyName: String(attempt.keyName ?? ''),
    upstreamKeyPrefix: String(attempt.keyPrefix ?? ''),
    upstreamStatus: attempt.upstreamStatus,
    errorCategory: attempt.errorCategory,
    durationMs: attempt.durationMs,
    retry: attempt.retry,
    failover: attempt.failover,
    result: attempt.result,
    streamError: attempt.streamError,
  });
}

function buildCandidateOrder(state: TrackerState) {
  const entries: Array<
    | { kind: 'route'; order: number; seq: number; item: TrackerState['routeCandidates'][number] }
    | { kind: 'skip'; order: number; seq: number; item: TrackerState['skipped'][number] }
  > = [];
  state.routeCandidates.forEach((item, seq) =>
    entries.push({ kind: 'route', order: item.order, seq, item }),
  );
  state.skipped.forEach((item, seq) =>
    entries.push({ kind: 'skip', order: item.order, seq: 10_000 + seq, item }),
  );
  entries.sort((left, right) => left.order - right.order || left.seq - right.seq);
  const candidates: AttributionCandidate[] = [];
  const map = new Map<number, number>();
  let index = 0;
  for (const entry of entries) {
    index += 1;
    if (entry.kind === 'route') {
      const item = entry.item;
      map.set(item.routeIndex, index);
      candidates.push(
        candidateOut(
          item.fields,
          index,
          item.attempted,
          item.skipReason ? item.skipReason : '',
          item.attemptIndexes,
        ),
      );
      continue;
    }
    candidates.push(candidateOut(entry.item.fields, index, false, entry.item.skipReason, []));
  }
  return { candidates, map, total: index };
}

function finalFromAttempt(attempt: AttemptState, map: Map<number, number>) {
  const fields = attempt.fields;
  return {
    finalCandidateIndex: map.get(attempt.routeIndex) ?? attempt.routeIndex,
    finalAttemptIndex: attempt.index,
    finalResourceId: fields.resourceId,
    finalResourceName: String(fields.resourceName ?? ''),
    finalResourceSlug: String(fields.resourceSlug ?? ''),
    finalModel: String(fields.model ?? ''),
    finalUpstreamModel: String(fields.upstreamModel ?? ''),
    finalEndpointType: String(attempt.endpointType ?? ''),
    finalUpstreamKeyOrdinal: attempt.keyOrdinal,
    finalUpstreamKeyId: attempt.keyId,
    finalUpstreamKeyName: String(attempt.keyName ?? ''),
    finalUpstreamKeyPrefix: String(attempt.keyPrefix ?? ''),
  };
}

function finalFromSelected(selected: SelectedContext, map: Map<number, number>) {
  const fields = selected.fields;
  return {
    finalCandidateIndex: map.get(selected.routeIndex) ?? selected.routeIndex,
    finalAttemptIndex: null,
    finalResourceId: fields.resourceId,
    finalResourceName: String(fields.resourceName ?? ''),
    finalResourceSlug: String(fields.resourceSlug ?? ''),
    finalModel: String(fields.model ?? ''),
    finalUpstreamModel: String(fields.upstreamModel ?? ''),
    finalEndpointType: String(selected.endpointType ?? ''),
    finalUpstreamKeyOrdinal: 0,
    finalUpstreamKeyId: null,
    finalUpstreamKeyName: '',
    finalUpstreamKeyPrefix: '',
  };
}

function buildFinal(
  state: TrackerState,
  info: Record<string, unknown>,
  map: Map<number, number>,
  candidatesTotal: number,
): AttributionFinal {
  const status = Math.max(0, Math.round(Number(info.status) || 0));
  const detail = info.detail;
  const streamError = Boolean(state.streamError || detailFlag(detail, 'stream_error'));
  const base = state.lastAttempt
    ? finalFromAttempt(state.lastAttempt, map)
    : state.lastSelected
      ? finalFromSelected(state.lastSelected, map)
      : {};
  return normalizeFinal({
    ...base,
    clientStatus: status,
    errorCategory: finalErrorCategory({
      status,
      detail,
      explicitError: state.explicitError,
      streamError,
    }),
    candidatesTotal,
    attemptsTotal: state.attemptsTotal,
    retryCount: state.retryCount,
    failoverCount: state.failoverCount,
    truncated: false,
    streamError,
    abortStage: detailAbortStage(detail),
    responseType: responseTypeFor(info.res, { status, isStream: Boolean(info.isStream) }),
  });
}

function markAbortedAttempt(state: TrackerState, now: number) {
  const attempt = state.lastAttempt;
  if (!attempt || !attempt.active) return;
  // 上游已返回失败状态时保留该失败；已收到 2xx 响应头（流式阶段）或仍在连接/等待响应头时
  // 客户端断开统一记为 interrupted/client_abort，未收到响应头时补真实等待耗时。
  if (attempt.headersReceived && attempt.result !== 'success') return;
  if (!attempt.headersReceived) {
    attempt.durationMs = Math.max(0, Math.round(now - attempt.startedAt));
  }
  attempt.result = 'interrupted';
  attempt.errorCategory = 'client_abort';
  attempt.active = false;
}

export function buildTrace(
  state: TrackerState,
  info: Record<string, unknown>,
  now: number = Date.now(),
): AttributionTrace {
  if (Math.round(Number(info.status) || 0) === 499) markAbortedAttempt(state, now);
  const order = buildCandidateOrder(state);
  const attempts = state.attempts.map((item) =>
    attemptOut(item, order.map.get(item.routeIndex) ?? item.routeIndex),
  );
  const final = buildFinal(state, info, order.map, order.total);
  return normalizeTrace({
    candidates: order.candidates,
    attempts,
    candidatesTotal: order.total,
    attemptsTotal: state.attemptsTotal,
    retryCount: state.retryCount,
    failoverCount: state.failoverCount,
    truncated: false,
    final,
  } as Partial<AttributionTrace>);
}
