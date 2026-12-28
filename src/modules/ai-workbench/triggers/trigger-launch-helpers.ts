/*
 * 触发器发起共用辅助（终审返工拆分自 launch.ts 守 400 行上限；导入方向单向：
 * scheduler / cron-evaluate → 本文件 → 无环）。
 */

/** fired 审计（AC-03 / T6-06）：标量白名单 detail；由发起方在运行行写入成功后调用。 */
export function firedAuditDetail(input: {
  triggerId: number;
  triggerName: string;
  triggerType: string;
  reason: 'cron' | 'event';
  eventKey: string | null;
  eventObjectTypeId: number | null;
  eventObjectTypeName?: string;
  runId: number;
}): Record<string, unknown> {
  // m5 终审返工：01 §5.6 白名单记「事件对象类型与编号」——对象显示名（外部可控）不进审计。
  return {
    triggerId: input.triggerId,
    name: input.triggerName,
    type: input.triggerType,
    reason: input.reason,
    eventKey: input.eventKey,
    objectTypeId: input.eventObjectTypeId,
    runId: input.runId,
  };
}

/** 发起缝输入（与 SchedulerDeps.launch 的参数形状一致；launch 不反向依赖 scheduler）。 */
interface LaunchSeamDeps {
  launch: (input: {
    triggerId: number;
    triggerName: string;
    triggerType: string;
    prompt: string;
    /** B-2：预设聚合数据块（非预设为空串），随 launch 透传给发起层独立信封渲染。 */
    dataBlock?: string;
    agentId: number | null;
    deliveryText: string;
    eventKey: string | null;
    eventObjectId: number | null;
    eventObjectTypeName: string;
    eventFields?: Record<string, unknown>;
  }) => unknown | Promise<unknown>;
  warn: (message: string, fields?: Record<string, unknown>) => void;
}

/** 发起触发器运行（m1 终审返工：同步前缀异常不外抛——void + catch 告警；结果透传供 M-4 回滚判定）。 */
export function launchSafe(
  deps: LaunchSeamDeps,
  input: Parameters<LaunchSeamDeps['launch']>[0],
  triggerId: number,
): Promise<unknown | null> | null {
  try {
    const result = deps.launch(input);
    if (
      result &&
      typeof result === 'object' &&
      'catch' in result &&
      typeof result.catch === 'function'
    ) {
      return (result as Promise<unknown>).catch((err: unknown) => {
        deps.warn('触发器发起链路异常（已隔离）', {
          triggerId,
          name: err instanceof Error ? err.name : 'Error',
        });
        return null;
      });
    }
    return Promise.resolve(null);
  } catch (err: unknown) {
    deps.warn('触发器发起链路异常（已隔离）', {
      triggerId,
      name: err instanceof Error ? err.name : 'Error',
    });
    return Promise.resolve(null);
  }
}
