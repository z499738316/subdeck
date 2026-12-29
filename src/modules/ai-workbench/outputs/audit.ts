/*
 * 产出域审计常量与 detail 白名单（Phase 3 批次 1 建立；批次 2 启用生成 / 投递五个动作）：
 * - 动作名以本常量为单一事实来源（测试逐字锁定恰十项，防拼写漂移）：既有五动作
 *   created / updated / deleted / enabled / disabled + 引擎新增 generated / generate_failed /
 *   delivered / deliver_failed / bootstrap_disabled（与 `ai.trigger.*` 同构）；
 * - 产出服务方法不写审计；提案执行链在业务成功时补写一次；执行引擎在生成 / 投递 /
 *   存量处置时各按条数规则写恰一条；
 * - detail 只允许显式标量白名单，禁止展开入参、行、diff 或生成正文（不含复盘正文、
 *   指标 / 投递配置内容、content、渠道名称与地址、凭据）；via 与提案编号由执行链统一追加。
 */
export const OUTPUT_AUDIT_ACTIONS = Object.freeze({
  created: 'ai.output.created',
  updated: 'ai.output.updated',
  deleted: 'ai.output.deleted',
  enabled: 'ai.output.enabled',
  disabled: 'ai.output.disabled',
  generated: 'ai.output.generated',
  generateFailed: 'ai.output.generate_failed',
  delivered: 'ai.output.delivered',
  deliverFailed: 'ai.output.deliver_failed',
  bootstrapDisabled: 'ai.output.bootstrap_disabled',
});

/** 生成来源枚举（审计 detail.source 的封闭值）。 */
export const OUTPUT_GENERATE_SOURCES = ['schedule', 'event', 'periodic'] as const;
export type OutputGenerateSource = (typeof OUTPUT_GENERATE_SOURCES)[number];

/** 生成失败类别封闭枚举（detail.failureKind）。 */
export const OUTPUT_FAILURE_KINDS = [
  'content_too_large',
  'content_unsafe',
  'invalid_definition',
  'schedule_invalid',
  'event_missing',
  'event_not_resolved',
  'internal_error',
] as const;
export type OutputFailureKind = (typeof OUTPUT_FAILURE_KINDS)[number];

export interface OutputAuditDetailInput {
  id: number | null;
  title: string;
  type: string;
  /** 目标启用状态（启停类写入；其余操作省略）。 */
  targetEnabled?: boolean;
  /** 改动字段名清单（修改类写入；只记字段名不记值）。 */
  changedFields?: string[];
}

export function outputAuditDetail(input: OutputAuditDetailInput): Record<string, unknown> {
  return {
    outputId: input.id,
    title: input.title,
    type: input.type,
    ...(input.targetEnabled === undefined ? {} : { targetEnabled: input.targetEnabled }),
    ...(input.changedFields === undefined ? {} : { changedFields: [...input.changedFields] }),
  };
}

export interface OutputGeneratedDetailInput {
  outputId: number;
  title: string;
  type: string;
  source: OutputGenerateSource;
  bytes: number;
  windowStart?: number;
  windowEnd?: number;
  eventId?: number;
}

export function outputGeneratedAuditDetail(
  input: OutputGeneratedDetailInput,
): Record<string, unknown> {
  return {
    outputId: input.outputId,
    title: input.title,
    type: input.type,
    source: input.source,
    bytes: input.bytes,
    ...(input.windowStart === undefined ? {} : { windowStart: input.windowStart }),
    ...(input.windowEnd === undefined ? {} : { windowEnd: input.windowEnd }),
    ...(input.eventId === undefined ? {} : { eventId: input.eventId }),
  };
}

export function outputGenerateFailedAuditDetail(input: {
  outputId: number;
  title: string;
  type: string;
  failureKind: OutputFailureKind;
}): Record<string, unknown> {
  return {
    outputId: input.outputId,
    title: input.title,
    type: input.type,
    failureKind: input.failureKind,
  };
}

export function outputDeliveredAuditDetail(input: {
  outputId: number;
  title: string;
  type: string;
  channelId: number;
  attempts: number;
}): Record<string, unknown> {
  return {
    outputId: input.outputId,
    title: input.title,
    type: input.type,
    channelId: input.channelId,
    attempts: input.attempts,
  };
}

export function outputDeliverFailedAuditDetail(input: {
  outputId: number;
  title: string;
  type: string;
  channelId: number;
  attempts: number;
  errorKind: string;
}): Record<string, unknown> {
  return {
    outputId: input.outputId,
    title: input.title,
    type: input.type,
    channelId: input.channelId,
    attempts: input.attempts,
    errorKind: input.errorKind,
  };
}

export function outputBootstrapAuditDetail(input: {
  disabledCount: number;
  reason: string;
}): Record<string, unknown> {
  return { disabledCount: input.disabledCount, reason: input.reason };
}
