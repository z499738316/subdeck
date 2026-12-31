/*
 * 混沌自检端口与报告类型（Phase 4 批 3）：
 * - 报告字段封闭（模板见 chaos-templates.ts），字符串来源 = 封闭枚举 ∪ 固定文案表 ∪ 库内目标名；
 * - 沙箱端口只暴露数值 / 布尔 / 封闭枚举观测，不外泄正文、地址、成员名、模型名与占位值；
 * - 端口对象仅由组合根装配，测试可替换（不来自请求头 / query / body / 环境变量）。
 */
import type {
  ChaosAiScene,
  ChaosNotificationScene,
  ChaosSubscriptionScene,
  ChaosChannelType,
} from './chaos-tool-names.js';

export interface ChaosTarget {
  kind: 'aggregate' | 'channel';
  id: number;
  name: string;
}

export interface ChaosErrorEntry {
  step: string;
  errorCode: string;
  httpStatus: number;
  message: string;
}

export interface ChaosImprovement {
  improvementCode: string;
  message: string;
}

export interface ChaosReportBase {
  ok: boolean;
  summary: string;
  target: ChaosTarget;
  checkedAt: string;
  latencyMs: number;
  errors: ChaosErrorEntry[];
  improvements: ChaosImprovement[];
  notes: string[];
  [key: string]: unknown;
}

export interface ChaosSubScenario {
  scene: ChaosSubscriptionScene;
  passed: boolean;
  cacheState: 'fresh' | 'stale' | 'error';
  engineCalls: number;
  fallbackUsed: boolean;
}

export interface ChaosSubscriptionReport extends ChaosReportBase {
  snapshotPresent: boolean;
  recentFailure: boolean;
  memberCount: number;
  enabledMemberCount: number;
  scenarios: ChaosSubScenario[];
}

export interface ChaosAiScenario {
  scene: ChaosAiScene;
  passed: boolean;
  attempts: number;
  failoverCount: number;
  slotFailures: number;
  cooldowns: number;
}

export interface ChaosAiReport extends ChaosReportBase {
  placeholderMode: boolean;
  candidateCount: number;
  usableCandidateCount: number;
  backupCandidate: boolean;
  backupSlot: boolean;
  scenarios: ChaosAiScenario[];
}

export interface ChaosNotificationScenario {
  scene: ChaosNotificationScene;
  passed: boolean;
  attempts: number;
  result: 'sent' | 'failed' | 'skipped';
}

export interface ChaosNotificationReport extends ChaosReportBase {
  channelType: ChaosChannelType;
  enabled: boolean;
  scenarios: ChaosNotificationScenario[];
}

/* ---------------------------- 订阅沙箱端口 ---------------------------- */

export type ChaosSubEngineOutcome = 'refreshed' | 'timeout504' | 'error502' | 'hang' | 'throw';

export interface ChaosSubscriptionScript {
  shared: readonly ChaosSubEngineOutcome[];
  noSnapshot: readonly ChaosSubEngineOutcome[];
  allDisabled: readonly ChaosSubEngineOutcome[];
}

export type ChaosSubscriptionMode = 'shared' | 'no_snapshot' | 'all_disabled';

export interface ChaosSubscriptionSandboxInput {
  baseNowMs: number;
  mode: ChaosSubscriptionMode;
  script?: Partial<ChaosSubscriptionScript>;
}

export interface ChaosSubRow {
  signature: string;
  content: string;
  cachedAt: string;
  lastFailedAt: string | null;
  lastError: string | null;
}

export type ChaosSubBuildOutcome =
  | { kind: 'ok'; cache: 'fresh' | 'stale' | 'error'; body: 'snapshot' | 'refreshed' | 'other' }
  | { kind: 'error'; domain: 'http'; status: number; code: string }
  | { kind: 'error'; domain: 'unknown'; name: string };

export interface ChaosSubscriptionInstance {
  build(nowMs: number): Promise<ChaosSubBuildOutcome>;
  engineCalls(): number;
  engineQueries(): readonly { ignoreFailedRemoteSub: boolean }[];
  row(): ChaosSubRow | null;
  preloadedRow(): ChaosSubRow | null;
  close(): void;
}

export type ChaosSubscriptionSandboxFactory = (
  input: ChaosSubscriptionSandboxInput,
) => ChaosSubscriptionInstance | null;

/* ------------------------------ AI 沙箱端口 ------------------------------ */

export type ChaosAiStep = 'ok' | 'hang' | 'throw' | { status: number };

export interface ChaosAiScript {
  a1: ChaosAiStep;
  a2: ChaosAiStep;
  b1: ChaosAiStep;
}

export interface ChaosAiSandboxInput {
  scene: ChaosAiScene;
  baseNowMs: number;
  script?: Partial<ChaosAiScript>;
}

export interface ChaosAiRequestRecord {
  originOk: boolean;
  credentialSlot: 'a1' | 'a2' | 'b1' | 'unknown';
}

export type ChaosAiCandidateSlot = 'a' | 'b' | 'unknown';

export interface ChaosAiCounts {
  attempts: number;
  failoverCount: number;
  credentialFailures: number;
  cooldowns: number;
}

export type ChaosAiOutcome =
  | { kind: 'unavailable' }
  | ({
      kind: 'success';
      candidate: ChaosAiCandidateSlot;
      credentialSlot: 'a1' | 'a2' | 'b1' | 'unknown';
    } & ChaosAiCounts)
  | ({ kind: 'domain-error'; status: number; retryable: boolean } & ChaosAiCounts)
  | ({ kind: 'unknown-error' } & ChaosAiCounts);

export interface ChaosAiSandbox {
  run(signal?: AbortSignal): Promise<ChaosAiOutcome>;
  requests(): readonly ChaosAiRequestRecord[];
  close(): void;
}

export type ChaosAiSandboxFactory = (input: ChaosAiSandboxInput) => ChaosAiSandbox | null;

/* ----------------------------- 通知沙箱端口 ----------------------------- */

export type ChaosNotifyStep = 'ok' | 'timeout' | 'tls' | 'http4xx' | 'auth' | 'hang';

export interface ChaosNotificationSandboxInput {
  scene: ChaosNotificationScene;
  channelType: ChaosChannelType;
  script?: readonly ChaosNotifyStep[];
  baseNowMs: number;
}

export type ChaosNotificationOutcome =
  | { kind: 'unavailable' }
  | {
      kind: 'finished';
      attempts: number;
      result: 'sent' | 'failed' | 'skipped';
      records: number;
      calls: number;
      warnCalls: number;
    }
  | { kind: 'unknown-error'; records: number; calls: number };

export interface ChaosNotificationSandbox {
  run(signal?: AbortSignal): Promise<ChaosNotificationOutcome>;
}

export type ChaosNotificationSandboxFactory = (
  input: ChaosNotificationSandboxInput,
) => ChaosNotificationSandbox | null;

/* ------------------------------ 组合根端口 ------------------------------ */

export interface ChaosDrillPorts {
  /** 仅测试进程可覆盖的内部预算（毫秒）；生产缺省 10000。 */
  budgetMs?: number | null;
  subscriptionSandbox: ChaosSubscriptionSandboxFactory | null;
  aiSandbox: ChaosAiSandboxFactory | null;
  notificationSandbox: ChaosNotificationSandboxFactory | null;
}
