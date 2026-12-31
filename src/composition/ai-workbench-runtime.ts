/*
 * AI 工作台运行时装配（Phase 1 批次 2/3，从 runtime-services.ts 拆出满足文件行数上限）：
 * 配置读取点 / 审计写入器 / 只读工具分发器 / 提案域端口（跨模块只经 service 端口）/ 知识文档来源。
 */
import type { PlatformDatabase } from '../types/db.js';
import { moduleLogger } from '../infra/logger.js';
import { createAiWorkbenchService, type AiWorkbenchPort } from '../modules/ai-workbench/service.js';
import { createToolDispatcher } from '../modules/ai-workbench/tools/dispatcher.js';
import { defaultNormalizeDeps } from '../modules/b3b/resources/import-preview.js';
import { loadKnowledgeDocs } from '../modules/ai-workbench/knowledge/builder.js';
import { listMonitorRows } from '../modules/b4/monitors/store.js';
import { listGroups } from '../modules/b4/maintenance/store.js';
import { syncForensicsBuiltinRoles } from '../modules/ai-workbench/forensics/role-sync.js';
import { syncBuiltinRoleBudgets } from '../modules/ai-workbench/roles/role-budget-sync.js';
import type { ClientSimulationPorts } from '../modules/ai-workbench/forensics/client-simulation-types.js';
import type { ChaosDrillPorts } from '../modules/ai-workbench/forensics/chaos-types.js';
import type { NotificationChannelsPort } from '../modules/ai-workbench/forensics/notification-channels.js';
import { createExternalMcpService } from '../modules/ai-workbench/external/service.js';
import { TOOL_NAMES } from '../modules/ai-workbench/tools/schemas.js';
import { WRITE_TOOL_NAMES } from '../modules/ai-workbench/tools/write-schemas.js';
import type { ExternalMcpPort } from '../shared/external-mcp/port.js';
import type { ToolDispatchInput } from '../modules/ai-workbench/tools/types.js';
import type {
  AggregateRestoreOutcome,
  AggregateVersionListing,
  ConfigHistoryPort,
  ResourceRestoreConsistency,
  ResourceRestoreOutcome,
  ResourceVersionListing,
} from '../modules/ai-workbench/forensics/config-types.js';

type ToolDeps = Parameters<typeof createToolDispatcher>[0];
type ToolPort<K extends keyof ToolDeps> = NonNullable<ToolDeps[K]>;

interface ResourceVersionServiceLike {
  listVersions(id: unknown, query: unknown): unknown;
  diffVersions(id: unknown, from: unknown, to: unknown): unknown;
  restoreVersion(
    id: unknown,
    versionId: unknown,
    revision: unknown,
    options?: { onConsistency?: (evidence: ResourceRestoreConsistency) => void },
  ): unknown;
}

interface AggregateVersionServiceLike {
  listAggregateVersions(id: unknown, query: unknown): unknown;
  restoreAggregateVersion(
    id: unknown,
    versionId: unknown,
    expectedRevision: unknown,
  ): Promise<unknown>;
}

/** 配置版本历史端口（Phase 4 批 1）：把 b3b 资源/聚合版本服务接到工作台只读与回滚域。 */
function mapResourceListing(result: {
  currentVersionId?: unknown;
  currentVersionNo?: unknown;
  items?: Array<Record<string, unknown>>;
}): ResourceVersionListing {
  return {
    currentVersionId: typeof result.currentVersionId === 'number' ? result.currentVersionId : null,
    currentVersionNo: typeof result.currentVersionNo === 'number' ? result.currentVersionNo : null,
    items: (result.items ?? []).map((item) => ({
      id: Number(item.id) || 0,
      versionNo: Number(item.versionNo) || 0,
      ...(typeof item.contentHash === 'string' ? { contentHash: item.contentHash } : {}),
      contentBytes: Number(item.contentBytes) || 0,
      ...(typeof item.source === 'string' ? { source: item.source } : {}),
      ...(typeof item.actor === 'string' ? { actor: item.actor } : {}),
      ...(typeof item.createdAt === 'string' ? { createdAt: item.createdAt } : {}),
    })),
  };
}

function mapAggregateListing(result: {
  meta?: { currentVersionId?: unknown; currentVersionNo?: unknown };
  items?: Array<Record<string, unknown>>;
}): AggregateVersionListing {
  return {
    currentVersionId:
      typeof result.meta?.currentVersionId === 'number' ? result.meta.currentVersionId : null,
    currentVersionNo:
      typeof result.meta?.currentVersionNo === 'number' ? result.meta.currentVersionNo : null,
    items: (result.items ?? []).map((item) => ({
      id: Number(item.id) || 0,
      versionNo: Number(item.versionNo) || 0,
      ...(typeof item.contentHash === 'string' ? { contentHash: item.contentHash } : {}),
    })),
  };
}

function listResourceSafe(
  resources: ResourceVersionServiceLike,
  id: number,
): ResourceVersionListing | null {
  try {
    return mapResourceListing(
      resources.listVersions(id, { page: 1, pageSize: 1 }) as {
        currentVersionId?: unknown;
        currentVersionNo?: unknown;
        items?: Array<Record<string, unknown>>;
      },
    );
  } catch {
    return null;
  }
}

function listAggregateSafe(
  aggregates: AggregateVersionServiceLike,
  id: number,
): AggregateVersionListing | null {
  try {
    return mapAggregateListing(
      aggregates.listAggregateVersions(id, { page: 1, pageSize: 1 }) as {
        meta?: { currentVersionId?: unknown; currentVersionNo?: unknown };
        items?: Array<Record<string, unknown>>;
      },
    );
  } catch {
    return null;
  }
}

function buildConfigHistoryPort(b3b: {
  aggregates: unknown;
  resources: unknown;
}): ConfigHistoryPort {
  const resources = b3b.resources as ResourceVersionServiceLike;
  const aggregates = b3b.aggregates as AggregateVersionServiceLike;
  return {
    listResourceVersions: (id: number) => listResourceSafe(resources, id),
    diffResourceVersions(id, fromVersionId, toVersionId) {
      return resources.diffVersions(id, fromVersionId, toVersionId);
    },
    restoreResourceVersion(id, versionId, revision, options) {
      return resources.restoreVersion(id, versionId, revision, options) as ResourceRestoreOutcome;
    },
    listAggregateVersions: (id: number) => listAggregateSafe(aggregates, id),
    restoreAggregateVersion(id, versionId, expectedRevision) {
      return aggregates.restoreAggregateVersion(
        id,
        versionId,
        expectedRevision,
      ) as Promise<AggregateRestoreOutcome>;
    },
  };
}

function buildProposalDomainDeps(
  db: PlatformDatabase,
  b3b: { aggregates: unknown; resources: unknown; subscriptions: unknown },
  b4: { monitors: unknown; maintenance: unknown; statusEvents: unknown },
) {
  return {
    db,
    configHistory: buildConfigHistoryPort(b3b),
    resourcesNormalizeDeps: defaultNormalizeDeps(db),
    resourcesWrite: b3b.resources as {
      create(input: Record<string, unknown>): unknown;
      update(id: unknown, input: Record<string, unknown>, revision: unknown): unknown;
      remove(id: unknown, revision: unknown): unknown;
    },
    aggregates: b3b.aggregates as {
      setEnabled(id: unknown, enabled: unknown, revision: unknown): unknown;
      aiBudgetUpdate(id: unknown, input: Record<string, unknown>): unknown;
      remove(id: unknown, revision: unknown): unknown;
      findInternalById(
        id: number,
      ): { name?: string; hidden?: unknown; revision?: number } | null | undefined;
      update?(
        id: unknown,
        input: Record<string, unknown>,
        expectedRevision?: unknown,
      ): Promise<unknown> | unknown;
    },
    accessKeys: (() => {
      const source = b3b.aggregates as {
        accessKeys?: {
          update(aggregateId: unknown, keyId: unknown, input: Record<string, unknown>): unknown;
          setEnabled(aggregateId: unknown, keyId: unknown, enabled: unknown): unknown;
        };
      };
      const keys = source.accessKeys;
      if (!keys) return undefined;
      return {
        update: (aggregateId: unknown, keyId: unknown, input: Record<string, unknown>) =>
          keys.update(aggregateId, keyId, input),
        setEnabled: (aggregateId: unknown, keyId: unknown, enabled: unknown) =>
          keys.setEnabled(aggregateId, keyId, enabled),
      };
    })(),
    subscriptions: b3b.subscriptions as {
      update(id: string, input: Record<string, unknown>): Promise<unknown>;
      setEnabled(id: string, enabled: boolean): Promise<unknown>;
      remove(id: string): Promise<unknown>;
      findNameById(id: string): string | null;
    },
    monitors: b4.monitors as {
      create(input: Record<string, unknown>): Promise<unknown>;
      update(id: unknown, input: Record<string, unknown>): Promise<unknown>;
      setEnabled(id: unknown, enabled: unknown): Promise<unknown>;
    },
    maintenance: b4.maintenance as { create(input: Record<string, unknown>): unknown },
    statusEvents: b4.statusEvents as { create(input: Record<string, unknown>): unknown },
    monitorIdsNow: () => new Set(listMonitorRows(db).map((row) => Number(row.id))),
    groupsNow: () => new Set(listGroups(db)),
  };
}

/** 组合根注入的 b3a 依赖面：审计写入器 / 设置 / 日志 / 流量 / auth 只读复核（批次 4 T19-01）。 */
interface AiWorkbenchB3aDeps {
  auditWriter: Parameters<typeof createAiWorkbenchService>[0]['audit'];
  settingsService: { readAiConfig: () => unknown };
  logsQueryService: unknown;
  trafficStatsService: unknown;
  /** 批次 4 T19-01：auth 服务公开面的只读复核（core 私有目录不跨层 import）。 */
  authService?: {
    sessionTokenHashActive: (
      db: unknown,
      tokenHash: string,
      now: number,
      onStorageError?: (err: unknown) => void,
    ) => boolean;
  };
}

/** 只读工具分发器：聚合/主机/监控/体检/日志/流量 + 写端点与知识检索回填 service 引用（惰性）。 */
function buildToolDispatcher(
  db: PlatformDatabase,
  b3a: AiWorkbenchB3aDeps,
  b3b: { aggregates: unknown; resources?: unknown },
  b3c: { checkRuns: unknown },
  b4: { hosts: unknown; monitors: unknown },
  serviceOf: () => AiWorkbenchPort,
  clientSimulation?: ClientSimulationPorts,
  chaosDrill?: ChaosDrillPorts,
  notificationChannels?: NotificationChannelsPort,
  externalMcp?: { dispatch(input: ToolDispatchInput): Promise<unknown> },
) {
  return createToolDispatcher({
    db,
    configHistory: buildConfigHistoryPort({
      aggregates: b3b.aggregates,
      resources: b3b.resources ?? {},
    }),
    aggregates: b3b.aggregates as ToolPort<'aggregates'>,
    hosts: b4.hosts as ToolPort<'hosts'>,
    monitors: b4.monitors as ToolPort<'monitors'>,
    checkRuns: b3c.checkRuns as ToolPort<'checkRuns'>,
    logs: b3a.logsQueryService as ToolPort<'logs'>,
    traffic: b3a.trafficStatsService as ToolPort<'traffic'>,
    clientSimulation,
    chaosDrill,
    notificationChannels,
    externalMcp,
    writeTools: { createProposal: (input) => serviceOf().createWriteProposal(input) },
    knowledgeSearch: (query) => serviceOf().searchKnowledge(query),
  });
}

/**
 * SSE 心跳会话复核（批次 4 T19-01/T19-02 接线）：绑定 auth 层只读查询（不续期、不写库），
 * 存储故障失败关闭并告警（不记哈希与会话标识）；哈希由路由层传入 openEventStream。
 */
function buildSessionCheck(
  db: PlatformDatabase,
  b3a: AiWorkbenchB3aDeps,
  workbenchLog: ReturnType<typeof moduleLogger>,
) {
  return {
    isSessionActive: (tokenHash: string) =>
      (b3a.authService?.sessionTokenHashActive ?? (() => false))(
        db,
        tokenHash,
        Date.now(),
        (err) => {
          const name = (err as { name?: unknown } | null)?.name;
          workbenchLog.warn('事件流会话复核存储异常，按失效关流', {
            name: typeof name === 'string' && name ? name : 'Error',
          });
        },
      ),
  };
}

function buildExternalService(
  db: PlatformDatabase,
  b3a: AiWorkbenchB3aDeps,
  externalMcpPort: ExternalMcpPort | undefined,
  warn: (message: string, fields?: Record<string, unknown>) => void,
) {
  if (!externalMcpPort) return undefined;
  return createExternalMcpService({
    db,
    port: externalMcpPort,
    reservedNames: new Set<string>([...TOOL_NAMES, ...WRITE_TOOL_NAMES]),
    audit: b3a.auditWriter as never,
    warn,
  });
}

/** 启动期内置角色同步（工具策略 + 默认预算，各自 try/catch 隔离；失败只 warn 固定字段）。 */
export function syncBuiltinRolesAtStartup(
  db: PlatformDatabase,
  now: () => number,
  warn: (message: string, fields?: Record<string, unknown>) => void,
): void {
  // Phase 3 批 2：内置「值班诊断员」「事故复盘员」幂等追加 7 个只读取证工具与约束（零迁移等价方案）。
  try {
    syncForensicsBuiltinRoles(db, now);
  } catch (error) {
    warn('内置角色取证工具策略同步失败（已隔离）', {
      name: error instanceof Error ? error.name : 'Error',
    });
  }
  // 2026-12-31 方案 B：六内置角色旧默认预算幂等同步（仅精确等于旧默认；不覆盖自定义）。
  try {
    syncBuiltinRoleBudgets(db, now);
  } catch (error) {
    warn('内置角色默认预算同步失败（已隔离）', {
      name: error instanceof Error ? error.name : 'Error',
    });
  }
}

export function buildAiWorkbenchRuntime(
  db: PlatformDatabase,
  b3a: AiWorkbenchB3aDeps,
  b3b: { aggregates: unknown; resources: unknown; subscriptions: unknown },
  b3c: { checkRuns: unknown },
  b4: { hosts: unknown; monitors: unknown; maintenance: unknown; statusEvents: unknown },
  clientSimulation?: ClientSimulationPorts,
  chaosDrill?: ChaosDrillPorts,
  notificationChannels?: NotificationChannelsPort,
  externalMcpPort?: ExternalMcpPort,
  now?: () => number,
): AiWorkbenchPort {
  const workbenchLog = moduleLogger('ai-workbench');
  const clock = now ?? Date.now;
  const warn = (message: string, fields?: Record<string, unknown>) =>
    workbenchLog.warn(message, fields ?? {});
  syncBuiltinRolesAtStartup(db, clock, warn);
  const proposalDomains = buildProposalDomainDeps(db, b3b, b4);
  const configHistory = buildConfigHistoryPort(b3b);
  const externalMcp = buildExternalService(db, b3a, externalMcpPort, warn);
  const service = createAiWorkbenchService({
    db,
    audit: b3a.auditWriter,
    readAiConfig: () =>
      b3a.settingsService.readAiConfig() as { baseUrl: string; model: string; apiKey: string },
    callTool: buildToolDispatcher(
      db,
      b3a,
      b3b,
      b3c,
      b4,
      () => service,
      clientSimulation,
      chaosDrill,
      notificationChannels,
      externalMcp ? { dispatch: (input) => externalMcp.dispatch(input) } : undefined,
    ),
    clientSimulation,
    chaosDrill,
    notificationChannels,
    externalMcp,
    proposalDomains: proposalDomains as never,
    configHistory,
    knowledgeRepoRoot: process.cwd(),
    knowledgeDocs: loadKnowledgeDocs(process.cwd()),
    warn,
    now: clock,
    sessionCheck: buildSessionCheck(db, b3a, workbenchLog),
  });
  return service;
}
