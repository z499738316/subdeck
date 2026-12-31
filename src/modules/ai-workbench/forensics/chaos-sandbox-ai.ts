/*
 * AI 故障转移混沌沙箱（Phase 4 批 3，01 §4.2 R-2-b / R-2-c / §4.9-d / R-01…R-08）：
 * - 合成主备聚合（候选 A：2 个占位凭据；候选 B：1 个占位凭据）；每个场景新建
 *   `createGatewayState` 内存状态与字面量隔离 runtime，不复用/展开任何生产 runtime；
 * - 驱动真实 `buildChatCandidates` 与 `requestWithFailover`；上游 fetch 为按凭据槽位
 *   脚本化的桩（响应 `new Response`，从不发起网络出站）；占位地址为 `.invalid` 保留域；
 * - 缺 `fetchImpl` 或任一 runtime 成员缺失 / 非函数即失败关闭（sandbox_unavailable）；
 * - 不解密、不读真实密钥、不写生产表 / 冷却 / 额度 / 访问日志。
 */
import { HttpError } from '../../../infra/errors.js';
import { AiUpstreamError } from '../../ai-gateway/errors.js';
import {
  buildChatCandidates,
  selectUpstreamEndpoint,
} from '../../ai-gateway/routing/candidates.js';
import { requestWithFailover } from '../../ai-gateway/routing/failover.js';
import { releaseUpstreamDeadline } from '../../ai-gateway/internal/http-primitives.js';
import { activeAbortTracker } from '../../ai-gateway/abort-tracker.js';
import { activeAttributionTracker } from '../../ai-gateway/attribution-tracker.js';
import {
  assertChaosAiRuntimeShape,
  buildIsolatedRuntime,
  lookupSyntheticResource,
  slotOfKey,
  CHAOS_AI_AGGREGATE_ID,
  CHAOS_AI_MAPPING_A,
  CHAOS_AI_MAPPING_B,
  CHAOS_AI_MODEL_A,
  CHAOS_AI_MODEL_B,
  CHAOS_AI_RESOURCE_A_ID,
  CHAOS_AI_RESOURCE_B_ID,
  type FailureLog,
  type StubFlags,
} from './chaos-sandbox-ai-runtime.js';
import type { ChaosAiScene } from './chaos-tool-names.js';
import type {
  ChaosAiCandidateSlot,
  ChaosAiCounts,
  ChaosAiOutcome,
  ChaosAiRequestRecord,
  ChaosAiSandbox,
  ChaosAiSandboxInput,
  ChaosAiScript,
} from './chaos-types.js';

export {
  CHAOS_AI_AGGREGATE_ID,
  CHAOS_AI_BASE_ORIGIN,
  CHAOS_AI_BASE_URL,
  CHAOS_AI_KEY_A1,
  CHAOS_AI_KEY_A2,
  CHAOS_AI_KEY_B1,
  CHAOS_AI_KEY_ID_A1,
  CHAOS_AI_KEY_ID_A2,
  CHAOS_AI_KEY_ID_B1,
  CHAOS_AI_MAPPING_A,
  CHAOS_AI_MAPPING_B,
  CHAOS_AI_RESOURCE_A_ID,
  CHAOS_AI_RESOURCE_B_ID,
  assertChaosAiRuntimeShape,
} from './chaos-sandbox-ai-runtime.js';

const SYNTHETIC_AGGREGATE = {
  id: CHAOS_AI_AGGREGATE_ID,
  name: 'chaos-drill-aggregate',
  kind: 'ai',
  enabled: true,
  config: {
    mode: 'primary_backup',
    targets: [
      {
        resourceId: CHAOS_AI_RESOURCE_A_ID,
        model: CHAOS_AI_MODEL_A,
        mapping: CHAOS_AI_MAPPING_A,
        type: 'chat',
        priority: 10,
        weight: 10,
      },
      {
        resourceId: CHAOS_AI_RESOURCE_B_ID,
        model: CHAOS_AI_MODEL_B,
        mapping: CHAOS_AI_MAPPING_B,
        type: 'chat',
        priority: 10,
        weight: 10,
      },
    ],
  },
};

const REQUEST_BODY = Object.freeze({
  model: CHAOS_AI_MAPPING_A,
  max_tokens: 16,
  messages: [{ role: 'user', content: 'ping' }],
});

const DEFAULT_SCRIPTS: Readonly<Record<ChaosAiScene, ChaosAiScript>> = Object.freeze({
  upstream_failover: { a1: { status: 503 }, a2: { status: 503 }, b1: 'ok' },
  credential_failover: { a1: { status: 401 }, a2: 'ok', b1: 'ok' },
  non_retryable_stop: { a1: { status: 400 }, a2: 'ok', b1: 'ok' },
  all_candidates_failed: { a1: { status: 503 }, a2: { status: 503 }, b1: { status: 503 } },
});

function candidateOfResource(resourceId: unknown): ChaosAiCandidateSlot {
  const id = Number(resourceId);
  if (id === CHAOS_AI_RESOURCE_A_ID) return 'a';
  if (id === CHAOS_AI_RESOURCE_B_ID) return 'b';
  return 'unknown';
}

function collectCounts(
  records: readonly ChaosAiRequestRecord[],
  failures: FailureLog,
  state: ReturnType<typeof buildIsolatedRuntime>['state'],
): ChaosAiCounts {
  const candidates = new Set<string>();
  for (const record of records) {
    if (record.credentialSlot === 'a1' || record.credentialSlot === 'a2') candidates.add('a');
    if (record.credentialSlot === 'b1') candidates.add('b');
  }
  let cooldowns = 0;
  for (const id of [CHAOS_AI_RESOURCE_A_ID, CHAOS_AI_RESOURCE_B_ID]) {
    if (state.getCooldownUntil(id) > state.now()) cooldowns += 1;
  }
  return {
    attempts: records.length,
    failoverCount: Math.max(0, candidates.size - 1),
    credentialFailures: failures.credentialFailures,
    cooldowns,
  };
}

function classifyError(error: unknown, counts: ChaosAiCounts): ChaosAiOutcome {
  if (error instanceof AiUpstreamError) {
    return {
      kind: 'domain-error',
      status: Number(error.status) || 0,
      retryable: error.retryable !== false,
      ...counts,
    };
  }
  if (error instanceof HttpError) {
    return { kind: 'domain-error', status: Number(error.status) || 0, retryable: false, ...counts };
  }
  return { kind: 'unknown-error', ...counts };
}

function preflightCandidates(
  state: ReturnType<typeof buildIsolatedRuntime>['state'],
  baseNowMs: number,
): boolean {
  const candidates = buildChatCandidates(SYNTHETIC_AGGREGATE, {
    inbound: 'anthropic',
    now: baseNowMs,
    lookupResource: lookupSyntheticResource,
    state,
  });
  if (candidates.length !== 2) return false;
  const first = candidates[0];
  if (!first) return false;
  return Boolean(selectUpstreamEndpoint(first.resource.ai ?? null, 'anthropic', first.row));
}

function releaseResult(response: Response): void {
  releaseUpstreamDeadline(response);
  const body = response.body;
  if (body && typeof body.cancel === 'function') {
    void body.cancel().catch(() => undefined);
  }
}

function createFlags(): StubFlags {
  return { originMismatch: false, credentialMismatch: false, guardExceeded: false, attempts: 0 };
}

async function requestFailover(
  input: ChaosAiSandboxInput,
  script: ChaosAiScript,
  records: ChaosAiRequestRecord[],
  flags: StubFlags,
  failures: FailureLog,
  signal?: AbortSignal,
): Promise<ChaosAiOutcome> {
  const { runtime, state } = buildIsolatedRuntime(input, script, records, flags, failures);
  if (!assertChaosAiRuntimeShape(runtime)) return { kind: 'unavailable' };
  try {
    if (!preflightCandidates(state, input.baseNowMs)) {
      return { kind: 'unavailable' };
    }
  } catch {
    return { kind: 'unavailable' };
  }
  const abortSignal = signal ?? new AbortController().signal;
  try {
    const result = await requestWithFailover(SYNTHETIC_AGGREGATE, {
      body: REQUEST_BODY,
      stream: false,
      inbound: 'anthropic',
      signal: abortSignal,
      runtime: runtime as never,
    });
    const counts = collectCounts(records, failures, state);
    releaseResult(result.response);
    if (flags.originMismatch || flags.credentialMismatch || flags.guardExceeded) {
      return { kind: 'unavailable' };
    }
    return {
      kind: 'success',
      candidate: candidateOfResource((result.resource as unknown as { id?: unknown }).id),
      credentialSlot: slotOfKey(result.apiKey),
      ...counts,
    };
  } catch (error) {
    const counts = collectCounts(records, failures, state);
    if (flags.originMismatch || flags.credentialMismatch) return { kind: 'unavailable' };
    if (flags.guardExceeded) return { kind: 'unknown-error', ...counts };
    return classifyError(error, counts);
  }
}

async function executeRun(
  input: ChaosAiSandboxInput,
  script: ChaosAiScript,
  records: ChaosAiRequestRecord[],
  signal?: AbortSignal,
): Promise<ChaosAiOutcome> {
  if (activeAbortTracker() !== null || activeAttributionTracker() !== null) {
    return { kind: 'unavailable' };
  }
  const flags = createFlags();
  const failures: FailureLog = { credentialFailures: 0, credentialSuccesses: 0 };
  return await requestFailover(input, script, records, flags, failures, signal);
}

export function createChaosAiSandbox(input: ChaosAiSandboxInput): ChaosAiSandbox {
  const base = DEFAULT_SCRIPTS[input.scene];
  const script: ChaosAiScript = {
    a1: input.script?.a1 ?? base.a1,
    a2: input.script?.a2 ?? base.a2,
    b1: input.script?.b1 ?? base.b1,
  };
  const requests: ChaosAiRequestRecord[] = [];
  return {
    async run(signal?: AbortSignal): Promise<ChaosAiOutcome> {
      requests.length = 0;
      return await executeRun(input, script, requests, signal);
    },
    requests: () => requests,
    close: () => {
      requests.length = 0;
    },
  };
}

export function isChaosAiSandbox(value: unknown): value is ChaosAiSandbox {
  if (!value || typeof value !== 'object') return false;
  const view = value as Partial<ChaosAiSandbox>;
  return (
    typeof view.run === 'function' &&
    typeof view.requests === 'function' &&
    typeof view.close === 'function'
  );
}
