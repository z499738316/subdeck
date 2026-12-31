/*
 * 提案域装配类型（Phase 1 批次 3）：组合根注入的业务服务端口与数据查询 seam。
 * 跨模块只走 service 端口（不直读对方表）；查询 seam 供本地指纹 / 快照投影使用。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import type { ConfigHistoryPort } from '../forensics/config-types.js';

export interface ProposalDomainDeps {
  db: PlatformDatabase;
  resourcesNormalizeDeps: unknown;
  resourcesWrite: {
    create(input: Record<string, unknown>): unknown;
    update(id: unknown, input: Record<string, unknown>, revision: unknown): unknown;
    remove(id: unknown, revision: unknown): unknown;
  };
  aggregates: {
    setEnabled(id: unknown, enabled: unknown, revision: unknown): unknown;
    aiBudgetUpdate(
      id: unknown,
      input: Record<string, unknown>,
      expectedRevision?: unknown,
    ): unknown;
    remove(id: unknown, revision: unknown): unknown;
    findInternalById(
      id: number,
    ): { name?: string; hidden?: unknown; revision?: number } | null | undefined;
    /** Phase 4 批 4：路由调整提案执行复用聚合 update 服务（只提交 mode / targets）。 */
    update?(
      id: unknown,
      input: Record<string, unknown>,
      expectedRevision?: unknown,
    ): Promise<unknown> | unknown;
  };
  /** Phase 4 批 4：访问密钥服务窄端口（只声明 update / setEnabled；不暴露解密 / 轮换 / 删除）。 */
  accessKeys?: {
    update(aggregateId: unknown, keyId: unknown, input: Record<string, unknown>): unknown;
    setEnabled(aggregateId: unknown, keyId: unknown, enabled: unknown): unknown;
  };
  /** Phase 4 批 4：注入时钟（聚合到期判定与角色预算当前周期）。 */
  now?: () => number;
  subscriptions: {
    update(id: string, input: Record<string, unknown>): Promise<unknown>;
    setEnabled(id: string, enabled: boolean): Promise<unknown>;
    remove(id: string): Promise<unknown>;
    findNameById(id: string): string | null;
  };
  monitors: {
    create(input: Record<string, unknown>): Promise<unknown>;
    update(id: unknown, input: Record<string, unknown>): Promise<unknown>;
    setEnabled(id: unknown, enabled: unknown): Promise<unknown>;
  };
  maintenance: { create(input: Record<string, unknown>): unknown };
  statusEvents: { create(input: Record<string, unknown>): unknown };
  monitorIdsNow: () => Set<number>;
  groupsNow: () => Set<string>;
  /** 告警通道（可选）：触发器域执行异常的原始错误落服务日志（复验小观察修复）。 */
  warn?: (message: string, fields?: Record<string, unknown>) => void;
  /** 配置版本历史端口（Phase 4 批 1）：回滚两件复用既有 diff / 恢复服务。 */
  configHistory?: ConfigHistoryPort;
}
