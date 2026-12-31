/*
 * 配置时光机历史服务端口（Phase 4 批 1）：
 * 资源版本列表 / diff / 恢复经 b3b 资源服务（解密只发生在 b3b 版本域内），
 * 聚合版本列表 / 恢复经 b3b 聚合服务；工作台模块不读取密文、不调用解密函数。
 */

export interface ResourceVersionMetaLite {
  id: number;
  versionNo: number;
  contentHash?: string;
  contentBytes?: number;
  source?: string;
  actor?: string;
  createdAt?: string;
}

export interface ResourceVersionListing {
  currentVersionId: number | null;
  currentVersionNo: number | null;
  items: ResourceVersionMetaLite[];
}

export interface ResourceRestoreConsistency {
  contentCacheCleared: number;
  affectedAggregates: number;
  cacheCleanupFailed: boolean;
}

export interface ResourceRestoreOutcome {
  resourceId: number;
  revision: number;
  version: { versionNo: number; restoredFromVersionNo: number | null };
  warnings?: string[];
}

export type RestoreStepStatus = 'ok' | 'skipped' | 'failed';

export interface AggregateRestoreConsistency {
  contentCacheCleared: number;
  tvboxCacheCleared: number;
  profileRelink: RestoreStepStatus;
  subscriptionReconcile: RestoreStepStatus;
  substoreSync: RestoreStepStatus;
  warnings: string[];
}

export interface AggregateRestoreOutcome {
  conflict?: boolean;
  aggregate?: { id: number; name?: string; kind?: string; revision?: number };
  version?: { versionNo?: number };
  restoredFromVersionNo?: number | null;
  revision?: number;
  consistency?: AggregateRestoreConsistency;
}

export interface AggregateVersionListing {
  currentVersionId: number | null;
  currentVersionNo: number | null;
  items: Array<{ id: number; versionNo: number; contentHash?: string }>;
}

export interface ConfigHistoryPort {
  listResourceVersions(id: number): ResourceVersionListing | null;
  diffResourceVersions(id: number, fromVersionId: number, toVersionId: number): unknown;
  restoreResourceVersion(
    id: number,
    versionId: number,
    revision: number,
    options?: { onConsistency?: (evidence: ResourceRestoreConsistency) => void },
  ): ResourceRestoreOutcome;
  listAggregateVersions?(id: number): AggregateVersionListing | null;
  restoreAggregateVersion?(
    id: number,
    versionId: number,
    expectedRevision: number,
  ): Promise<AggregateRestoreOutcome>;
}
