/*
 * AI 故障转移混沌沙箱的合成拓扑与隔离 runtime（Phase 4 批 3，R-01…R-08）：
 * - 合成主备聚合（候选 A：2 个占位凭据；候选 B：1 个占位凭据）；占位地址为 `.invalid`；
 * - 隔离 runtime 全部成员在字面量中新建（内存冷却状态 / 占位凭据 / 脚本化 fetch 桩），
 *   不从参数、闭包、模块级变量、组合根或服务集合取得任何生产 runtime；
 * - fetch 桩只记录布尔与凭据槽位，不保存 URL / 请求头原文；缺 `fetchImpl` 即失败关闭。
 */
import { HttpError } from '../../../infra/errors.js';
import { createGatewayState } from '../../ai-gateway/state.js';
import { CHAOS_MAX_UPSTREAM_ATTEMPTS } from './chaos-common.js';
import type {
  ChaosAiRequestRecord,
  ChaosAiSandboxInput,
  ChaosAiScript,
  ChaosAiStep,
} from './chaos-types.js';

export const CHAOS_AI_BASE_URL = 'https://chaos-drill.invalid/v1';
export const CHAOS_AI_BASE_ORIGIN = 'https://chaos-drill.invalid';
export const CHAOS_AI_KEY_A1 = 'chaos-drill-placeholder-credential-a1';
export const CHAOS_AI_KEY_A2 = 'chaos-drill-placeholder-credential-a2';
export const CHAOS_AI_KEY_B1 = 'chaos-drill-placeholder-credential-b1';
export const CHAOS_AI_AGGREGATE_ID = -9201;
export const CHAOS_AI_RESOURCE_A_ID = -9211;
export const CHAOS_AI_RESOURCE_B_ID = -9212;
export const CHAOS_AI_KEY_ID_A1 = -9311;
export const CHAOS_AI_KEY_ID_A2 = -9312;
export const CHAOS_AI_KEY_ID_B1 = -9313;
export const CHAOS_AI_MAPPING_A = 'chaos-drill-mapping-a';
export const CHAOS_AI_MAPPING_B = 'chaos-drill-mapping-b';
export const CHAOS_AI_MODEL_A = 'chaos-drill-model-a';
export const CHAOS_AI_MODEL_B = 'chaos-drill-model-b';
const CHAT_TIMEOUT_MS = 500;
const ENDPOINT = {
  name: 'Anthropic',
  type: 'anthropic',
  path: '/v1/messages',
  method: 'POST',
};

export interface KeyEntry {
  id: number;
  name: string;
  key: string;
}

export interface SyntheticResource {
  id: number;
  name: string;
  kind: 'ai_model';
  enabled: true;
  ai: {
    protocol: 'anthropic';
    baseUrl: string;
    model: string;
    auth: 'auto';
    hasKey: true;
    models: unknown[];
  };
}

function syntheticResource(id: number, model: string, mapping: string): SyntheticResource {
  return {
    id,
    name: 'chaos-drill-resource',
    kind: 'ai_model',
    enabled: true,
    ai: {
      protocol: 'anthropic',
      baseUrl: CHAOS_AI_BASE_URL,
      model,
      auth: 'auto',
      hasKey: true,
      models: [{ model, mappings: [mapping], enabled: true, type: 'chat', endpoints: [ENDPOINT] }],
    },
  };
}

const RESOURCES = new Map<number, SyntheticResource>([
  [
    CHAOS_AI_RESOURCE_A_ID,
    syntheticResource(CHAOS_AI_RESOURCE_A_ID, CHAOS_AI_MODEL_A, CHAOS_AI_MAPPING_A),
  ],
  [
    CHAOS_AI_RESOURCE_B_ID,
    syntheticResource(CHAOS_AI_RESOURCE_B_ID, CHAOS_AI_MODEL_B, CHAOS_AI_MAPPING_B),
  ],
]);

export function lookupSyntheticResource(id: unknown): SyntheticResource | null {
  return RESOURCES.get(Number(id)) ?? null;
}

export function keysForResource(resource: unknown): KeyEntry[] {
  const id = Number((resource as { id?: unknown } | null | undefined)?.id);
  if (id === CHAOS_AI_RESOURCE_A_ID) {
    return [
      { id: CHAOS_AI_KEY_ID_A1, name: 'chaos-drill-cred-a1', key: CHAOS_AI_KEY_A1 },
      { id: CHAOS_AI_KEY_ID_A2, name: 'chaos-drill-cred-a2', key: CHAOS_AI_KEY_A2 },
    ];
  }
  if (id === CHAOS_AI_RESOURCE_B_ID) {
    return [{ id: CHAOS_AI_KEY_ID_B1, name: 'chaos-drill-cred-b1', key: CHAOS_AI_KEY_B1 }];
  }
  return [];
}

export type CredentialSlot = 'a1' | 'a2' | 'b1' | 'unknown';

export function slotOfKey(key: unknown): CredentialSlot {
  if (key === CHAOS_AI_KEY_A1) return 'a1';
  if (key === CHAOS_AI_KEY_A2) return 'a2';
  if (key === CHAOS_AI_KEY_B1) return 'b1';
  return 'unknown';
}

function slotOfAuthHeader(headers: Record<string, string> | undefined): CredentialSlot {
  const auth = String(headers?.['x-api-key'] ?? headers?.authorization ?? '');
  return slotOfKey(auth);
}

function responseForStep(step: ChaosAiStep): Promise<Response> | null {
  if (step === 'hang') return new Promise<Response>(() => undefined);
  if (step === 'throw') return null;
  if (step === 'ok') {
    return Promise.resolve(
      new Response('{"id":"chaos-drill","type":"message","role":"assistant","content":[]}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
  }
  return Promise.resolve(
    new Response('{"error":{"message":"chaos-drill stub failure"}}', {
      status: step.status,
      headers: { 'content-type': 'application/json' },
    }),
  );
}

export interface StubFlags {
  originMismatch: boolean;
  credentialMismatch: boolean;
  guardExceeded: boolean;
  attempts: number;
}

function createFetchStub(
  script: ChaosAiScript,
  records: ChaosAiRequestRecord[],
  flags: StubFlags,
): (input: unknown, init?: { headers?: Record<string, string> }) => Promise<Response> {
  return async (input, init) => {
    flags.attempts += 1;
    let originOk: boolean;
    try {
      originOk = new URL(String(input)).origin === CHAOS_AI_BASE_ORIGIN;
    } catch {
      originOk = false;
    }
    const credentialSlot = slotOfAuthHeader(init?.headers);
    records.push({ originOk, credentialSlot });
    if (!originOk) flags.originMismatch = true;
    if (credentialSlot === 'unknown') flags.credentialMismatch = true;
    if (flags.attempts > CHAOS_MAX_UPSTREAM_ATTEMPTS) {
      flags.guardExceeded = true;
      throw new Error('chaos-drill step limit exceeded');
    }
    const step = script[credentialSlot === 'unknown' ? 'a1' : credentialSlot];
    if (step === 'throw') throw new Error('chaos-drill stub failure');
    const response = responseForStep(step);
    if (!response) throw new Error('chaos-drill stub failure');
    return await response;
  };
}

export interface FailureLog {
  credentialFailures: number;
  credentialSuccesses: number;
}

export function buildIsolatedRuntime(
  input: ChaosAiSandboxInput,
  script: ChaosAiScript,
  records: ChaosAiRequestRecord[],
  flags: StubFlags,
  failures: FailureLog,
) {
  const state = createGatewayState({ now: () => input.baseNowMs });
  const fetchImpl = createFetchStub(script, records, flags);
  const runtime = {
    selectUpstreamKeys: (resource: unknown) => keysForResource(resource),
    state,
    now: () => input.baseNowMs,
    fetchImpl,
    lookupResource: lookupSyntheticResource,
    readThinking: () => null,
    checkBudgetScope: () => null,
    budgetHttpError: () => new HttpError(400, 'chaos-drill budget guard'),
    markUpstreamKeyFailure: () => {
      failures.credentialFailures += 1;
    },
    markUpstreamKeySuccess: () => {
      failures.credentialSuccesses += 1;
    },
    timeouts: { chat: CHAT_TIMEOUT_MS },
  };
  return { runtime, state };
}

export type IsolatedRuntime = ReturnType<typeof buildIsolatedRuntime>['runtime'];

/** 隔离 runtime 入口形状校验（R-02）：任一成员缺失或非函数即失败关闭。 */
export function assertChaosAiRuntimeShape(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const rt = value as Record<string, unknown>;
  const state = rt.state as Record<string, unknown> | null | undefined;
  const timeouts = rt.timeouts as Record<string, unknown> | null | undefined;
  const fn = (item: unknown): boolean => typeof item === 'function';
  if (!state || typeof state !== 'object') return false;
  if (!timeouts || typeof timeouts !== 'object') return false;
  const chatTimeout = Number(timeouts.chat);
  return (
    fn(rt.selectUpstreamKeys) &&
    fn(state.getCooldownUntil) &&
    fn(state.nextRandom) &&
    fn(state.clearCooldown) &&
    fn(state.markCooldown) &&
    fn(rt.now) &&
    fn(rt.fetchImpl) &&
    fn(rt.lookupResource) &&
    fn(rt.readThinking) &&
    fn(rt.checkBudgetScope) &&
    fn(rt.budgetHttpError) &&
    fn(rt.markUpstreamKeyFailure) &&
    fn(rt.markUpstreamKeySuccess) &&
    Number.isFinite(chatTimeout) &&
    chatTimeout > 0
  );
}
