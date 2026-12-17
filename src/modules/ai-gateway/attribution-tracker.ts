/* AI 失败链路归因采集器：每请求状态 + ALS 透传；异常吞掉，不改响应/状态码/SSE/旧日志字段。 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { ATTRIBUTION_MAX_ATTEMPTS } from '../../shared/ai/attribution.js';
import type { AttributionTrace } from '../../shared/ai/attribution.js';
import { candidateRouteOrder } from '../../shared/ai/attribution.js';
import {
  attemptCategoryForStatus,
  classifyAttemptError,
  explicitErrorCategory,
} from './attribution-model.js';
import {
  buildTrace,
  emptyFields,
  fieldsOfEntry,
  fieldsOfSelection,
  keyInfoOf,
  routeIndexOf,
} from './attribution-trace.js';
import type {
  AttemptState,
  AttributionSelection,
  SelectedContext,
  TrackerState,
} from './attribution-trace.js';

export type { AttributionSelection } from './attribution-trace.js';

const trackerStorage = new AsyncLocalStorage<AttributionTracker>();

export interface AttributionTracker {
  start(meta?: Record<string, unknown>): void;
  planCandidates(list: unknown, context?: { clientModel?: unknown }): void;
  addSkipped(entry: unknown, reason: unknown, context?: { clientModel?: unknown }): void;
  skipCandidate(candidateIndex: unknown, reason: unknown): void;
  candidateSelected(selection: AttributionSelection): void;
  attemptStart(keyInfo: unknown): void;
  attemptHeadersReceived(status: unknown): void;
  markAttemptFailed(err: unknown, options?: { aborted?: boolean }): void;
  markStreamError(): void;
  markError(err: unknown): void;
  setExplicitError(category: unknown): void;
  finalize(info: Record<string, unknown>): AttributionTrace | null;
}

function newState(): TrackerState {
  return {
    active: false,
    meta: {},
    routeCandidates: [],
    skipped: [],
    attempts: [],
    attemptsTotal: 0,
    retryCount: 0,
    failoverCount: 0,
    lastAttempt: null,
    current: null,
    lastSelected: null,
    explicitError: null,
    streamError: false,
    finalized: false,
    cached: null,
    maxOrder: 0,
    usedOrders: new Set<number>(),
  };
}

function allocateOrder(state: TrackerState, entry: unknown, explicit?: unknown): number {
  const tagged = candidateRouteOrder(entry);
  const candidate = tagged ?? (typeof explicit === 'number' ? explicit : null);
  if (
    typeof candidate === 'number' &&
    Number.isSafeInteger(candidate) &&
    candidate >= 1 &&
    !state.usedOrders.has(candidate)
  ) {
    state.usedOrders.add(candidate);
    if (candidate > state.maxOrder) state.maxOrder = candidate;
    return candidate;
  }
  let order = state.maxOrder + 1;
  while (state.usedOrders.has(order)) order += 1;
  state.usedOrders.add(order);
  state.maxOrder = order;
  return order;
}

function applyAttemptHeaders(attempt: AttemptState, status: unknown, current: number) {
  const code = Math.min(999, Math.max(0, Math.round(Number(status) || 0)));
  if (code > 0) attempt.upstreamStatus = code;
  attempt.headersReceived = true;
  attempt.durationMs = Math.max(0, Math.round(current - attempt.startedAt));
  if (code >= 200 && code < 300) {
    if (!attempt.streamError) {
      attempt.result = 'success';
      attempt.errorCategory = 'none';
    }
    return;
  }
  attempt.result = 'failed';
  attempt.errorCategory = attemptCategoryForStatus(code, code);
}

function trackerStart(state: TrackerState, meta: Record<string, unknown>) {
  Object.assign(state, newState(), { active: true, meta });
}

function trackerPlan(state: TrackerState, list: unknown, context: { clientModel?: unknown } = {}) {
  const items = Array.isArray(list) ? list : [];
  state.routeCandidates = items.map((entry, index) => ({
    routeIndex: index + 1,
    order: allocateOrder(state, entry),
    fields: fieldsOfEntry(entry, context.clientModel),
    attempted: false,
    attemptIndexes: [],
    skipReason: '',
  }));
}

function trackerSkip(state: TrackerState, candidateIndex: unknown, reason: unknown) {
  const index = routeIndexOf(candidateIndex);
  const item = state.routeCandidates.find((entry) => entry.routeIndex === index);
  if (!item || item.attempted || item.skipReason) return;
  item.skipReason = String(reason || 'other');
}

function trackerSelect(state: TrackerState, selection: AttributionSelection) {
  const index = routeIndexOf(selection?.candidateIndex);
  const routeItem = state.routeCandidates.find((entry) => entry.routeIndex === index);
  const fallback = routeItem ? routeItem.fields : emptyFields();
  const fields = fieldsOfSelection(selection || {}, fallback);
  const context: SelectedContext = {
    routeIndex: index,
    fields,
    endpointType: selection?.endpointType ?? '',
    protocol: selection?.protocol ?? '',
  };
  state.current = context;
  state.lastSelected = context;
  if (routeItem) routeItem.fields = fields;
}

function trackerAttemptStart(state: TrackerState, clock: () => number, keyInfo: unknown) {
  const context = state.current || state.lastSelected;
  const routeIndex = context ? context.routeIndex : 1;
  const fields = context ? context.fields : emptyFields();
  const previous = state.lastAttempt;
  const retry = Boolean(previous && previous.routeIndex === routeIndex);
  const failover = Boolean(previous && routeIndex > previous.routeIndex);
  if (retry) state.retryCount += 1;
  if (failover) state.failoverCount += 1;
  const key = keyInfoOf(keyInfo);
  state.attemptsTotal += 1;
  const attempt: AttemptState = {
    index: state.attemptsTotal,
    routeIndex,
    fields,
    endpointType: context?.endpointType ?? '',
    protocol: context?.protocol ?? '',
    keyOrdinal: key.ordinal,
    keyId: key.id,
    keyName: key.name,
    keyPrefix: key.prefix,
    startedAt: clock(),
    headersReceived: false,
    durationMs: 0,
    upstreamStatus: 0,
    errorCategory: 'none',
    result: 'failed',
    retry,
    failover,
    streamError: false,
    active: true,
  };
  state.lastAttempt = attempt;
  if (state.attempts.length < ATTRIBUTION_MAX_ATTEMPTS) state.attempts.push(attempt);
  const routeItem = state.routeCandidates.find((entry) => entry.routeIndex === routeIndex);
  if (routeItem) {
    routeItem.attempted = true;
    routeItem.attemptIndexes.push(attempt.index);
  }
}

function trackerAttemptFailed(
  state: TrackerState,
  clock: () => number,
  err: unknown,
  options: { aborted?: boolean } = {},
) {
  const attempt = state.lastAttempt;
  if (!attempt || !attempt.active) return;
  const category = classifyAttemptError(err, { aborted: options.aborted === true });
  attempt.errorCategory = category;
  attempt.result = category === 'client_abort' ? 'interrupted' : 'failed';
  if (!attempt.headersReceived) {
    attempt.durationMs = Math.max(0, Math.round(clock() - attempt.startedAt));
  }
  if (attempt.upstreamStatus === 0 && err && typeof err === 'object') {
    const upstream = Math.round(Number((err as { upstreamStatus?: unknown }).upstreamStatus) || 0);
    if (upstream > 0) attempt.upstreamStatus = Math.min(999, upstream);
  }
  attempt.active = false;
}

function trackerStreamError(state: TrackerState) {
  state.streamError = true;
  const attempt = state.lastAttempt;
  if (!attempt) return;
  attempt.streamError = true;
  attempt.result = 'interrupted';
  attempt.errorCategory = 'stream_mid_error';
  attempt.active = false;
}

function trackerFinalize(state: TrackerState, info: Record<string, unknown>, now: number) {
  if (!state.active) return null;
  if (state.finalized) return state.cached;
  const trace = buildTrace(state, info || {}, now);
  state.finalized = true;
  state.cached = trace;
  return trace;
}

type TrackerClock = () => number;

function trackSafely(state: TrackerState, run: () => void) {
  try {
    if (state.active) run();
  } catch {
    /* 采集失败吞掉，不影响请求 */
  }
}

function createAddSkipped(state: TrackerState) {
  return (
    entry: unknown,
    reason: unknown,
    context: { clientModel?: unknown; order?: unknown } = {},
  ) => {
    trackSafely(state, () => {
      state.skipped.push({
        order: allocateOrder(state, entry, context.order),
        fields: fieldsOfEntry(entry, context.clientModel),
        skipReason: String(reason || 'other'),
      });
    });
  };
}

function createHeadersReceived(state: TrackerState, clock: TrackerClock) {
  return (status: unknown) => {
    trackSafely(state, () => {
      if (state.lastAttempt) applyAttemptHeaders(state.lastAttempt, status, clock());
    });
  };
}

function createMarkError(state: TrackerState) {
  return (err: unknown) => {
    trackSafely(state, () => {
      const category = explicitErrorCategory(err);
      if (category) state.explicitError = category;
    });
  };
}

function createSetExplicit(state: TrackerState) {
  return (category: unknown) => {
    trackSafely(state, () => {
      if (typeof category === 'string' && category) state.explicitError = category;
    });
  };
}

function createFinalize(state: TrackerState, clock: TrackerClock) {
  return (info: Record<string, unknown>) => {
    try {
      return trackerFinalize(state, info, clock());
    } catch {
      return null;
    }
  };
}

function createStart(state: TrackerState) {
  return (meta: Record<string, unknown> = {}) => {
    try {
      trackerStart(state, meta);
    } catch {
      /* 忽略 */
    }
  };
}

function createClock(now: () => number): TrackerClock {
  return () => {
    const value = Number(now());
    return Number.isFinite(value) ? value : Date.now();
  };
}

function createTrackerMethods(state: TrackerState, clock: TrackerClock) {
  return {
    planCandidates: (list: unknown, context: { clientModel?: unknown } = {}) =>
      trackSafely(state, () => trackerPlan(state, list, context)),
    addSkipped: createAddSkipped(state),
    skipCandidate: (candidateIndex: unknown, reason: unknown) =>
      trackSafely(state, () => trackerSkip(state, candidateIndex, reason)),
    candidateSelected: (selection: AttributionSelection) =>
      trackSafely(state, () => trackerSelect(state, selection || {})),
    attemptStart: (keyInfo: unknown) =>
      trackSafely(state, () => trackerAttemptStart(state, clock, keyInfo)),
    attemptHeadersReceived: createHeadersReceived(state, clock),
    markAttemptFailed: (err: unknown, options: { aborted?: boolean } = {}) =>
      trackSafely(state, () => trackerAttemptFailed(state, clock, err, options)),
    markStreamError: () => trackSafely(state, () => trackerStreamError(state)),
    markError: createMarkError(state),
    setExplicitError: createSetExplicit(state),
    finalize: createFinalize(state, clock),
  };
}

export function createAttributionTracker({
  now = Date.now,
}: { now?: () => number } = {}): AttributionTracker {
  const state = newState();
  const clock = createClock(now);
  return { start: createStart(state), ...createTrackerMethods(state, clock) };
}

export function runWithAttributionTracker<T>(tracker: unknown, run: () => T): T {
  return trackerStorage.run(tracker as AttributionTracker, run);
}

export function activeAttributionTracker(): AttributionTracker | null {
  return trackerStorage.getStore() || null;
}

function callTracker(run: (tracker: AttributionTracker) => void) {
  try {
    const tracker = activeAttributionTracker();
    if (tracker) run(tracker);
  } catch {
    /* 采集失败不影响请求 */
  }
}

export function startAttribution(meta: Record<string, unknown>) {
  callTracker((tracker) => tracker.start(meta));
}

export function planAttributionCandidates(list: unknown, context?: { clientModel?: unknown }) {
  callTracker((tracker) => tracker.planCandidates(list, context));
}

export function recordAttributionSkipped(
  entry: unknown,
  reason: unknown,
  context?: { clientModel?: unknown },
) {
  callTracker((tracker) => tracker.addSkipped(entry, reason, context));
}

export function skipAttributionCandidate(candidateIndex: unknown, reason: unknown) {
  callTracker((tracker) => tracker.skipCandidate(candidateIndex, reason));
}

export function notifyAttributionAttemptStart(keyInfo: unknown) {
  callTracker((tracker) => tracker.attemptStart(keyInfo));
}

export function notifyAttributionHeadersReceived(status: unknown) {
  callTracker((tracker) => tracker.attemptHeadersReceived(status));
}

export function markAttributionAttemptFailed(err: unknown, options?: { aborted?: boolean }) {
  callTracker((tracker) => tracker.markAttemptFailed(err, options));
}

export function notifyStreamErrorAttribution(notifyFailure: unknown): void {
  markAttributionStreamError();
  if (typeof notifyFailure !== 'function') return;
  try {
    (notifyFailure as (payload: Record<string, unknown>) => unknown)({
      streamError: true,
      clientStatus: 200,
      upstreamStatus: 0,
    });
  } catch {
    /* 通知失败不影响请求 */
  }
}

export function markAttributionStreamError() {
  callTracker((tracker) => tracker.markStreamError());
}

export function markAttributionError(err: unknown) {
  callTracker((tracker) => tracker.markError(err));
}
