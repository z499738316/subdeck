/*
 * 触发器域审计常量与 detail 白名单（Phase 2 批次 1，Phase 0 数据模型草案 §1）：
 * - 动作名以本常量为单一事实来源（测试逐字锁定，防拼写漂移）；批 2 启用 `ai.trigger.fired`
 *   （调度 / 事件触发成功路径写它，其余路径零命中——批 1 静态断言按 T-R 组翻转）；
 * - 触发器服务方法不写审计；只由提案执行链在业务成功时补写一次（恰一条，T6-01-2）；
 * - detail 只允许显式标量白名单：触发器编号、名称、类型、改动字段名清单、目标启用
 *   状态——由域代码逐字段构造，禁止展开入参、行、diff（不含提示词模板正文、
 *   三个 JSON 字段内容、快照内容、凭据）；via 与提案编号由执行链统一追加。
 */

export const TRIGGER_AUDIT_ACTIONS = Object.freeze({
  created: 'ai.trigger.created',
  updated: 'ai.trigger.updated',
  deleted: 'ai.trigger.deleted',
  enabled: 'ai.trigger.enabled',
  disabled: 'ai.trigger.disabled',
  fired: 'ai.trigger.fired',
  /** 触达上限 / 配额 / 队列满的提醒管理员（AC-06-5；受冷却恰一次，AC-06-5 判据）。 */
  limitNotice: 'ai.trigger.limit_notice',
});

export interface TriggerAuditDetailInput {
  id: number | null;
  name: string;
  type: string;
  /** 目标启用状态（启停类写入；其余操作省略）。 */
  targetEnabled?: boolean;
  /** 改动字段名清单（修改类写入；只记字段名不记值）。 */
  changedFields?: string[];
}

export function triggerAuditDetail(input: TriggerAuditDetailInput): Record<string, unknown> {
  return {
    triggerId: input.id,
    name: input.name,
    type: input.type,
    ...(input.targetEnabled === undefined ? {} : { targetEnabled: input.targetEnabled }),
    ...(input.changedFields === undefined ? {} : { changedFields: [...input.changedFields] }),
  };
}
