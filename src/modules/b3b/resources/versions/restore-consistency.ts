/** 资源版本恢复一致性证据（Phase 4 批 1：AI 回滚提案与管理端恢复共用）。 */
export interface ResourceRestoreConsistency {
  contentCacheCleared: number;
  affectedAggregates: number;
  cacheCleanupFailed: boolean;
}
