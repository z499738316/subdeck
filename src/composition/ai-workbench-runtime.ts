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

type ToolDeps = Parameters<typeof createToolDispatcher>[0];
type ToolPort<K extends keyof ToolDeps> = NonNullable<ToolDeps[K]>;

function buildProposalDomainDeps(
  db: PlatformDatabase,
  b3b: { aggregates: unknown; resources: unknown; subscriptions: unknown },
  b4: { monitors: unknown; maintenance: unknown; statusEvents: unknown },
) {
  return {
    db,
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
    },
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
  b3b: { aggregates: unknown },
  b3c: { checkRuns: unknown },
  b4: { hosts: unknown; monitors: unknown },
  serviceOf: () => AiWorkbenchPort,
) {
  return createToolDispatcher({
    db,
    aggregates: b3b.aggregates as ToolPort<'aggregates'>,
    hosts: b4.hosts as ToolPort<'hosts'>,
    monitors: b4.monitors as ToolPort<'monitors'>,
    checkRuns: b3c.checkRuns as ToolPort<'checkRuns'>,
    logs: b3a.logsQueryService as ToolPort<'logs'>,
    traffic: b3a.trafficStatsService as ToolPort<'traffic'>,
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

export function buildAiWorkbenchRuntime(
  db: PlatformDatabase,
  b3a: AiWorkbenchB3aDeps,
  b3b: { aggregates: unknown; resources: unknown; subscriptions: unknown },
  b3c: { checkRuns: unknown },
  b4: { hosts: unknown; monitors: unknown; maintenance: unknown; statusEvents: unknown },
): AiWorkbenchPort {
  const workbenchLog = moduleLogger('ai-workbench');
  const warn = (message: string, fields?: Record<string, unknown>) =>
    workbenchLog.warn(message, fields ?? {});
  // Phase 3 批 2：内置「值班诊断员」「事故复盘员」幂等追加 7 个只读取证工具与约束（零迁移等价方案）。
  try {
    syncForensicsBuiltinRoles(db);
  } catch (error) {
    warn('内置角色取证工具策略同步失败（已隔离）', {
      name: error instanceof Error ? error.name : 'Error',
    });
  }
  const proposalDomains = buildProposalDomainDeps(db, b3b, b4);
  const service = createAiWorkbenchService({
    db,
    audit: b3a.auditWriter,
    readAiConfig: () =>
      b3a.settingsService.readAiConfig() as { baseUrl: string; model: string; apiKey: string },
    callTool: buildToolDispatcher(db, b3a, b3b, b3c, b4, () => service),
    proposalDomains: proposalDomains as never,
    knowledgeRepoRoot: process.cwd(),
    knowledgeDocs: loadKnowledgeDocs(process.cwd()),
    warn,
    sessionCheck: buildSessionCheck(db, b3a, workbenchLog),
  });
  return service;
}
