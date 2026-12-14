/*
 * 书源体检探测组合（复制纯内核，注入 deps）。
 * 超长函数按原顺序分段，控制流与返回键序未重排）。
 *
 * combineBookSourceProbes/shouldNotifyBookSourceRun 同款纯函数不依赖根门面；
 * probeBookSourceUrl/Entry 需要的 fetchWithRedirects、sleep、isRetryable、
 * analyzeBookSourceTarget、parseBookSourceUserAgent、safeHost、DEFAULT_BOOK_SOURCE_UA
 * 与 timing 活引用由根门面经 deps 注入（fetch 域不与本目录互引）。
 */
import type { BookSourceFetchOptions, BookSourceOutcome } from './fetch.js';
import type { BookSourceItemLike, BookSourceTarget } from './challenge.js';
import type { BookSourceCheckResult } from './rows.js';
import type { BookSourceEntry } from './universe.js';

export interface BookSourceProbeState {
  requestCount: number;
  requestLimit: number;
  hostNext: Map<string, number>;
  capReached: boolean;
}

export interface BookSourceProbeTiming {
  requestTimeoutMs: number;
  sourceBudgetMs: number;
  retryDelayMs: number;
  hostIntervalMs: number;
}

export interface BookSourceProbeDeps {
  fetchWithRedirects(url: string, options: BookSourceFetchOptions): Promise<BookSourceOutcome>;
  isRetryable(result: BookSourceOutcome): boolean;
  sleep(ms: number, signal?: AbortSignal | null): Promise<void>;
  analyzeBookSourceTarget(item: BookSourceItemLike): BookSourceTarget;
  parseBookSourceUserAgent(item: BookSourceItemLike): string;
  safeHost(value: unknown): string;
  DEFAULT_BOOK_SOURCE_UA: string;
  getTiming(): BookSourceProbeTiming;
}

export interface BookSourceProbeOptions {
  userAgent?: string;
  deadlineAt?: number;
  signal?: AbortSignal | null;
  state?: BookSourceProbeState | null;
  pacing?: Map<string, number> | null;
  trigger?: string;
  runId?: string;
  probeState?: BookSourceProbeState;
  isCancelled?(): unknown;
  isRunTimedOut?(): unknown;
  isSourceTimedOut?(): unknown;
}

/** 单地址探测返回（fetch 域 outcome 的宽松读取形状；kind/reasonCode 必有）。 */
export interface BookSourceProbeAttempt {
  kind: string;
  reasonCode: string;
  host?: string;
  httpStatus?: number;
  attempts?: number;
  redirects?: number;
  bodyBytes?: number;
  truncated?: boolean;
}

export interface BookSourceCombinedProbe {
  status: string;
  reasonCode: string;
  stage: string;
  probeLevel: string;
  httpStatusL1: number;
  httpStatusL2: number;
  attemptsL1: number;
  attemptsL2: number;
  redirects: number;
  bodyBytes: number;
  truncated: boolean;
  host: string;
  l2Host: string;
}

function createProbeState({
  requestLimit = 4,
  requestCount = 0,
}: { requestLimit?: number; requestCount?: number } = {}): BookSourceProbeState {
  return {
    requestCount,
    requestLimit,
    hostNext: new Map(),
    capReached: false,
  };
}

function sourceItemResult(
  deps: BookSourceProbeDeps,
  entry: BookSourceEntry,
  probe: BookSourceCombinedProbe,
  elapsedMs: number,
  trigger: string,
  runId = '',
): BookSourceCheckResult {
  return {
    runId,
    hash: entry.hash,
    name: entry.name,
    group: entry.group,
    status: probe.status,
    reasonCode: probe.reasonCode,
    stage: probe.stage,
    probeLevel: probe.probeLevel,
    host: entry.host || probe.host || deps.safeHost(entry.url),
    l2Host: probe.l2Host,
    httpStatusL1: probe.httpStatusL1,
    httpStatusL2: probe.httpStatusL2,
    attemptsL1: probe.attemptsL1,
    attemptsL2: probe.attemptsL2,
    redirects: probe.redirects,
    elapsedMs,
    bodyBytes: probe.bodyBytes,
    truncated: probe.truncated,
    trigger,
  };
}

/**
 * 探测一条已构造的地址。失败按 §4.3 判定并最多重试 1 次。
 * 返回值不包含完整 URL。
 */
async function probeBookSourceUrlWithDeps(
  deps: BookSourceProbeDeps,
  url: string,
  options: BookSourceProbeOptions = {},
): Promise<BookSourceOutcome> {
  const userAgent = options.userAgent || deps.DEFAULT_BOOK_SOURCE_UA;
  const started = Date.now();
  const deadlineAt = options.deadlineAt || started + deps.getTiming().sourceBudgetMs;
  const signal = options.signal || null;
  const state = options.state || null;
  const pacing = options.pacing || new Map();
  const isCancelled = () => Boolean(options.isCancelled?.());
  const isRunTimedOut = () => Boolean(options.isRunTimedOut?.());
  const isSourceTimedOut = () => Boolean(options.isSourceTimedOut?.());

  let attempts = 0;
  let last: BookSourceOutcome | null = null;
  while (attempts < 2) {
    attempts += 1;
    last = await deps.fetchWithRedirects(url, {
      userAgent,
      deadlineAt,
      signal,
      state,
      pacing,
      isCancelled,
      isRunTimedOut,
      isSourceTimedOut,
    });
    last.attempts = attempts;
    if (!deps.isRetryable(last)) break;
    if (attempts >= 2) break;
    if (isCancelled() || isRunTimedOut() || isSourceTimedOut()) break;
    const wait = Math.min(deps.getTiming().retryDelayMs, Math.max(0, deadlineAt - Date.now()));
    if (wait <= 0) break;
    try {
      await deps.sleep(wait, signal);
    } catch {
      break;
    }
  }
  // 循环至少执行一次且赋值成功才会走到这里（fetch 抛错则整函数抛出），守卫不可达。
  if (!last) throw new TypeError('probe 结果缺失');
  return last;
}

/**
 * L1 × L2 组合判定（§4.3.4）。传入 probeBookSourceUrl 的结果。
 */
export function combineBookSourceProbes({
  l1,
  l2,
  l2Applicable = false,
  l2Unbuildable = false,
}: {
  l1: BookSourceProbeAttempt | null;
  l2?: BookSourceProbeAttempt | null;
  l2Applicable?: boolean;
  l2Unbuildable?: boolean;
}): BookSourceCombinedProbe {
  const base: BookSourceCombinedProbe = {
    status: 'unknown',
    reasonCode: 'no_probe_target',
    stage: 'l1',
    probeLevel: 'site',
    httpStatusL1: 0,
    httpStatusL2: 0,
    attemptsL1: 0,
    attemptsL2: 0,
    redirects: 0,
    bodyBytes: 0,
    truncated: false,
    host: '',
    l2Host: '',
  };
  if (!l1) return base;

  const l1Host = l1.host || '';
  const level = l2Applicable || l2Unbuildable ? 'site_search' : 'site';
  const merged: BookSourceCombinedProbe = {
    ...base,
    host: l1Host,
    probeLevel: level,
    httpStatusL1: Number(l1.httpStatus) || 0,
    attemptsL1: Number(l1.attempts) || 0,
    redirects: Number(l1.redirects) || 0,
    bodyBytes: Number(l1.bodyBytes) || 0,
    truncated: Boolean(l1.truncated),
    status: l1.kind,
    reasonCode: l1.reasonCode || '',
    stage: 'l1',
  };
  if (l1.kind === 'pass') {
    return combinePassOutcome(merged, l1, l2, l2Applicable, l2Unbuildable);
  }
  if (l1.kind === 'suspect') {
    return combineSuspectOutcome(merged, l1, l2, l2Applicable, l2Unbuildable);
  }

  return { ...merged, status: 'unknown', reasonCode: l1.reasonCode || 'incomplete', stage: 'l1' };
}

function combinePassOutcome(
  merged: BookSourceCombinedProbe,
  l1: BookSourceProbeAttempt,
  l2: BookSourceProbeAttempt | null | undefined,
  l2Applicable: boolean,
  l2Unbuildable: boolean,
): BookSourceCombinedProbe {
  if (l2Unbuildable) {
    return { ...merged, status: 'unknown', reasonCode: 'l2_unbuildable', stage: 'l2' };
  }
  if (!l2Applicable) {
    return { ...merged, status: 'pass', reasonCode: '', stage: 'l1', probeLevel: 'site' };
  }
  if (!l2) {
    return { ...merged, status: 'unknown', reasonCode: 'incomplete', stage: 'l2' };
  }
  return {
    ...merged,
    status: l2.kind,
    reasonCode: l2.reasonCode || '',
    stage: 'l2',
    httpStatusL2: Number(l2.httpStatus) || 0,
    attemptsL2: Number(l2.attempts) || 0,
    redirects: Number(l2.redirects) || 0,
    bodyBytes: Number(l2.bodyBytes) || 0,
    truncated: Boolean(l2.truncated),
    l2Host: l2.host || '',
  };
}

function combineSuspectOutcome(
  merged: BookSourceCombinedProbe,
  l1: BookSourceProbeAttempt,
  l2: BookSourceProbeAttempt | null | undefined,
  l2Applicable: boolean,
  l2Unbuildable: boolean,
): BookSourceCombinedProbe {
  const hardHttp = ['http_404', 'http_410', 'http_5xx'].includes(l1.reasonCode);
  if (hardHttp && l2Unbuildable) {
    return {
      ...merged,
      status: 'unknown',
      reasonCode: 'l2_unbuildable',
      stage: 'l2',
      probeLevel: 'site_search',
    };
  }
  if (hardHttp && l2Applicable && l2) {
    if (l2.kind === 'pass') {
      return {
        ...merged,
        status: 'unknown',
        reasonCode: 'l1_failed_l2_ok',
        stage: 'l2',
        probeLevel: 'site_search',
        httpStatusL2: Number(l2.httpStatus) || 0,
        attemptsL2: Number(l2.attempts) || 0,
        l2Host: l2.host || '',
      };
    }
    if (l2.kind === 'suspect') {
      return {
        ...merged,
        status: 'suspect',
        reasonCode: l1.reasonCode,
        stage: 'l1',
        probeLevel: 'site_search',
        httpStatusL2: Number(l2.httpStatus) || 0,
        attemptsL2: Number(l2.attempts) || 0,
        l2Host: l2.host || '',
      };
    }
    return {
      ...merged,
      status: 'unknown',
      reasonCode: l2.reasonCode || 'unknown',
      stage: 'l2',
      probeLevel: 'site_search',
      httpStatusL2: Number(l2.httpStatus) || 0,
      attemptsL2: Number(l2.attempts) || 0,
      bodyBytes: Number(l2.bodyBytes) || 0,
      truncated: Boolean(l2.truncated),
      l2Host: l2.host || '',
    };
  }
  return { ...merged, status: 'suspect', reasonCode: l1.reasonCode, stage: 'l1' };
}

function unprobeableOutcome(
  deps: BookSourceProbeDeps,
  entry: BookSourceEntry,
  target: BookSourceTarget,
  trigger: string,
  runId: string,
  started: number,
): BookSourceCheckResult {
  const combined = combineBookSourceProbes({
    l1: {
      kind: 'unknown',
      reasonCode: target.reasonCode,
      host: deps.safeHost(entry.url),
      attempts: 0,
    },
    l2Applicable: false,
    l2Unbuildable: false,
  });
  return {
    ...sourceItemResult(deps, entry, combined, Date.now() - started, trigger, runId),
    host: deps.safeHost(entry.url),
  };
}

/**
 * 探测一条书源（L1 + 可选 L2）。不做限频/批次管理，供单条复检与批次共用。
 */
async function probeBookSourceEntryWithDeps(
  deps: BookSourceProbeDeps,
  entry: BookSourceEntry,
  options: BookSourceProbeOptions = {},
): Promise<BookSourceCheckResult> {
  const started = Date.now();
  const trigger = options.trigger || 'single';
  const runId = options.runId || '';
  const signal = options.signal || null;
  const deadlineAt = options.deadlineAt || started + deps.getTiming().sourceBudgetMs;
  const isCancelled = () => Boolean(options.isCancelled?.());
  const isRunTimedOut = () => Boolean(options.isRunTimedOut?.());
  const sourceTimedOut = false;
  const probeState = options.probeState || createProbeState();
  const target = deps.analyzeBookSourceTarget(entry.item);
  if (!target.l1.ok) {
    return unprobeableOutcome(deps, entry, target, trigger, runId, started);
  }
  const userAgent = deps.parseBookSourceUserAgent(entry.item);
  const isSourceTimedOut = () => sourceTimedOut;
  const l1 = await probeBookSourceUrlWithDeps(deps, target.l1.url, {
    userAgent,
    deadlineAt,
    signal,
    state: probeState,
    isCancelled,
    isRunTimedOut,
    isSourceTimedOut,
  });
  if (l1?.reasonCode === 'cancelled' || l1?.reasonCode === 'incomplete') {
    const combined = combineBookSourceProbes({ l1, l2Applicable: false });
    return sourceItemResult(deps, entry, combined, Date.now() - started, trigger, runId);
  }
  const l2Configured = target.l2.applicable || target.l2.unbuildable;
  const shouldRunL2 =
    l2Configured &&
    (l1.kind === 'pass' ||
      (l1.kind === 'suspect' && ['http_404', 'http_410', 'http_5xx'].includes(l1.reasonCode)));
  let l2: BookSourceOutcome | null = null;
  if (shouldRunL2 && !target.l2.unbuildable) {
    l2 = await probeBookSourceUrlWithDeps(deps, target.l2.url, {
      userAgent,
      deadlineAt,
      signal,
      state: probeState,
      isCancelled,
      isRunTimedOut,
      isSourceTimedOut,
    });
  }
  const combined = combineBookSourceProbes({
    l1,
    l2,
    l2Applicable: target.l2.applicable,
    l2Unbuildable: target.l2.unbuildable,
  });
  return sourceItemResult(deps, entry, combined, Date.now() - started, trigger, runId);
}

function finalizeSourceTimeoutWithDeps(
  deps: BookSourceProbeDeps,
  entry: BookSourceEntry,
  stage: string | undefined,
  elapsedMs: number,
  trigger: string,
  { runId, cancelled }: { runId: string; cancelled: boolean },
): BookSourceCheckResult {
  return {
    runId,
    hash: entry.hash,
    name: entry.name,
    group: entry.group,
    status: 'unknown',
    reasonCode: cancelled ? 'cancelled' : 'incomplete',
    stage: stage || 'l1',
    probeLevel: 'site',
    host: deps.safeHost(entry.url),
    l2Host: '',
    httpStatusL1: 0,
    httpStatusL2: 0,
    attemptsL1: 0,
    attemptsL2: 0,
    redirects: 0,
    elapsedMs,
    bodyBytes: 0,
    truncated: false,
    trigger,
  };
}

export {
  createProbeState,
  probeBookSourceUrlWithDeps,
  probeBookSourceEntryWithDeps,
  finalizeSourceTimeoutWithDeps,
};
