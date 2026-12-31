/*
 * 混沌自检固定文案表、改进项表、提示表与摘要句式（Phase 4 批 3，01 §4.9-e/f/g）：
 * 单一常量来源；报告里的错误文案 / 改进项文案 / 提示 / 摘要只由本表 + 计数 + 库内目标名拼成，
 * 不回显任何上游错误文案、快照 last_error、成员名、模型名、地址或合成占位值。
 */
import type { ChaosToolName } from './chaos-tool-names.js';
import {
  CHAOS_KIND_LABELS,
  CHAOS_CHANNEL_TYPE_LABELS,
  type ChaosChannelType,
} from './chaos-tool-names.js';

export const CHAOS_ERROR_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  target_not_found: '目标对象不存在',
  target_disabled: '目标已停用，演练未执行',
  target_expired: '目标已到期，演练未执行',
  sandbox_unavailable: '演练沙箱不可用，未执行任何演练',
  timeout: '演练超时',
  mechanism_failed: '兜底机制表现与预期不符',
  internal_error: '演练过程发生内部错误',
});

export const CHAOS_ERROR_MESSAGE_TABLE: readonly string[] = Object.freeze(
  Object.values(CHAOS_ERROR_MESSAGES),
);

export const CHAOS_KIND_MISMATCH_PREFIX = '目标对象类型不符（需要「';
export const CHAOS_KIND_MISMATCH_SUFFIX = '」类聚合）';
export const CHAOS_CHANNEL_KIND_MISMATCH = '渠道类型不受支持（需要 Webhook 或邮件）';

export function chaosKindMismatchMessage(expectedKind: string): string {
  const label = CHAOS_KIND_LABELS[expectedKind] ?? '';
  return `${CHAOS_KIND_MISMATCH_PREFIX}${label}${CHAOS_KIND_MISMATCH_SUFFIX}`;
}

export function chaosErrorText(errorCode: string): string {
  return (
    CHAOS_ERROR_MESSAGES[errorCode] ?? CHAOS_ERROR_MESSAGES.internal_error ?? '演练过程发生内部错误'
  );
}

export const CHAOS_IMPROVEMENT_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  no_snapshot: '该聚合当前没有内容快照，首次生成失败时没有过期快照可回退',
  snapshot_failed_recently: '该聚合最近一次内容生成失败，处于冷却窗口，客户端正在使用过期快照',
  no_members: '该聚合没有成员，也没有配置集合，无法生成内容',
  all_members_disabled: '该聚合全部成员已停用，公开入口返回全部成员停用',
  no_usable_candidate:
    '该聚合没有可用候选（目标未配置、资源停用或端点不兼容），客户端请求会直接失败',
  single_candidate: '该聚合只有 1 个可用候选，没有故障转移余量',
  single_credential: '首选候选只有 1 个启用密钥，密钥失效时无法在同一模型内切换',
  credential_missing: '存在未配置启用密钥的候选，故障时会被跳过',
  channel_disabled: '该渠道已停用，通知不会投递；演练仅在沙箱验证重试机制',
});

export const CHAOS_IMPROVEMENT_TABLE: readonly string[] = Object.freeze(
  Object.values(CHAOS_IMPROVEMENT_MESSAGES),
);

export const CHAOS_NOTES = Object.freeze({
  sandbox: '沙箱演练，故障由桩注入，驱动真实兜底代码，不产生真实出站',
  noProductionChange: '未修改任何生产配置、数据、冷却、额度、日志与审计',
  latency: '耗时为进程内处理耗时',
  mechanism: '验证的是兜底机制，不代表当前上游或渠道可用',
  improvements: '改进项仅供参考，不自动修改配置',
  subSynthetic: '快照与成员为沙箱合成，仅计数与存在性来自目标聚合',
  subEngineStub: '引擎以桩替代，未触达订阅引擎',
  aiPlaceholder: '使用占位凭据，未读取、解密或发送任何真实密钥',
  aiNoUpstream: '未调用真实上游，不写访问日志、额度与真实冷却',
  aiConfiguredOnly: '可用候选按配置判定（以 Anthropic 兼容入站为准），未计入实时冷却',
  notifyCompressed: '重试间隔已压缩为 0（生产为 1 秒 / 4 秒，单次投递超时 10 秒）',
  notifyNoDelivery: '未真实投递，不写投递记录',
});

export const CHAOS_NOTE_TABLE: readonly string[] = Object.freeze(Object.values(CHAOS_NOTES));

const COMMON_NOTES: readonly string[] = Object.freeze([
  CHAOS_NOTES.sandbox,
  CHAOS_NOTES.noProductionChange,
  CHAOS_NOTES.latency,
  CHAOS_NOTES.mechanism,
  CHAOS_NOTES.improvements,
]);

/** 各工具固定提示子集（顺序固定，可复现）。 */
export function chaosNotesFor(toolName: ChaosToolName): string[] {
  if (toolName === 'drill_subscription_fallback') {
    return [...COMMON_NOTES, CHAOS_NOTES.subSynthetic, CHAOS_NOTES.subEngineStub];
  }
  if (toolName === 'drill_ai_failover') {
    return [
      ...COMMON_NOTES,
      CHAOS_NOTES.aiPlaceholder,
      CHAOS_NOTES.aiNoUpstream,
      CHAOS_NOTES.aiConfiguredOnly,
    ];
  }
  return [...COMMON_NOTES, CHAOS_NOTES.notifyCompressed, CHAOS_NOTES.notifyNoDelivery];
}

const SUMMARY_PREFIXES: Readonly<Record<ChaosToolName, string>> = Object.freeze({
  drill_subscription_fallback: '订阅快照回退演练：聚合「{name}」',
  drill_ai_failover: 'AI 故障转移演练：聚合「{name}」',
  drill_notification_retry: '通知重试演练：通知渠道「{name}」',
});

function clipSummary(text: string): string {
  return text.length > 200 ? text.slice(0, 200) : text;
}

export interface ChaosSummaryInput {
  toolName: ChaosToolName;
  targetName: string;
  ok: boolean;
  scenarioTotal: number;
  scenarioPassed: number;
  improvementCount: number;
  latencyMs: number;
  errorMessage: string | null;
  facts: string;
}

/** 固定摘要句式（≤200 字；通过含计数与耗时，未通过含首个固定文案或场景通过比）。 */
export function chaosSummary(input: ChaosSummaryInput): string {
  const prefix = SUMMARY_PREFIXES[input.toolName].replace('{name}', input.targetName);
  if (input.ok) {
    return clipSummary(
      `${prefix}通过，${input.scenarioTotal} 个场景全部通过，${input.facts}，改进项 ${input.improvementCount} 条，耗时 ${input.latencyMs} 毫秒`,
    );
  }
  if (input.scenarioTotal === 0) {
    return clipSummary(
      `${prefix}未通过：${input.errorMessage ?? chaosErrorText('internal_error')}`,
    );
  }
  return clipSummary(`${prefix}未通过：${input.scenarioPassed}/${input.scenarioTotal} 个场景通过`);
}

export function subscriptionSummaryDetail(
  snapshotPresent: boolean,
  memberCount: number,
  enabledMemberCount: number,
): string {
  return `快照${snapshotPresent ? '存在' : '不存在'}，成员 ${memberCount} 个（启用 ${enabledMemberCount} 个）`;
}

export function aiSummaryDetail(usable: number, total: number): string {
  return `可用候选 ${usable}/${total} 个`;
}

export function notificationSummaryDetail(channelType: ChaosChannelType, enabled: boolean): string {
  return `渠道类型 ${CHANNEL_TYPE_LABEL[channelType]}${enabled ? '' : '，已停用'}`;
}

const CHANNEL_TYPE_LABEL: Readonly<Record<ChaosChannelType, string>> = CHAOS_CHANNEL_TYPE_LABELS;
