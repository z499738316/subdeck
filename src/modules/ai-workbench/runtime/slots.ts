/*
 * 并发名额（Phase 1 批次 2，T5-04）：全局与每角色同时运行数上限。
 * - 名额占用为同步段（检查与占用之间无 await）；归还幂等；
 * - 超限直接拒绝、不排队、不创建运行、不写运行审计；
 * - 启动收敛后名额归零；以库中 status='running' 行数做一致性校验，不一致按失败关闭。
 */
export const RUN_SLOT_LIMITS = Object.freeze({ global: 3, perAgent: 2 });

export type SlotRejectReason = 'global' | 'agent';

export interface RunSlots {
  acquire(agentId: number):
    | { ok: true; release: () => void }
    | {
        ok: false;
        reason: SlotRejectReason;
        current: number;
        limit: number;
      };
  /** 当前占用（测试与限流响应用）。 */
  counts(): { global: number; byAgent: ReadonlyMap<number, number> };
  /** 全部释放（启动收敛 / 关闭链）。 */
  reset(): void;
}

export function createRunSlots(
  limits: { global: number; perAgent: number } = RUN_SLOT_LIMITS,
): RunSlots {
  const byAgent = new Map<number, number>();
  let global = 0;

  function release(agentId: number): void {
    const agent = byAgent.get(agentId) ?? 0;
    if (agent <= 1) byAgent.delete(agentId);
    else byAgent.set(agentId, agent - 1);
    global = Math.max(0, global - 1);
  }

  return {
    acquire(agentId) {
      const agent = byAgent.get(agentId) ?? 0;
      if (global >= limits.global) {
        return { ok: false, reason: 'global', current: global, limit: limits.global };
      }
      if (agent >= limits.perAgent) {
        return { ok: false, reason: 'agent', current: agent, limit: limits.perAgent };
      }
      byAgent.set(agentId, agent + 1);
      global += 1;
      let released = false;
      return {
        ok: true,
        release: () => {
          if (released) return;
          released = true;
          release(agentId);
        },
      };
    },
    counts: () => ({ global, byAgent }),
    reset() {
      byAgent.clear();
      global = 0;
    },
  };
}
