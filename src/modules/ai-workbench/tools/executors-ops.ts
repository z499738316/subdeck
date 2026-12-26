/*
 * 只读执行器（运行面 / 日志面，Phase 1 批次 2，T7-02 / T7-06）：
 * - 访问汇总：summarizeAccessLogs（冻结契约，单一实现）；
 * - 归因 / 审计：组合根注入的 b3a.logsQueryService 只读端口；
 * - 用量：createAiUsageService({ db })（工厂只依赖 db，只读 ai_usage_counters）；
 * - 流量：组合根注入的 b3a.trafficStatsService（节假日日历由组合根绑定）；
 * - 体检作业：组合根注入的 b3c.checkRuns 只读端口；
 * - 状态页事件 / 维护窗口：工厂只依赖 db，在分发器构造时以 db 直读实例化。
 * 所有执行器不出站、不写库、不触发落盘刷新或对账。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { createMaintenanceServices } from '../../b4/maintenance/service.js';
import { createStatusEventServices } from '../../b4/status-events/service.js';
import { validateWindowInput } from '../../monitor-services/maintenance.js';
import { createAiUsageService } from '../../b3c/ai/usage.js';
import { readPagination } from '../../b3b/pagination.js';
import { summarizeAccessLogs } from './access-summary.js';
import { asArray, asRecord, isNotFound } from './support.js';
import type { CheckRunsToolPort, LogsToolPort, TrafficToolPort } from './ports.js';
import type { ToolExecutor, ExecutorMap } from './executors-data.js';

type AnyFunction = (...args: never[]) => unknown;

function createAccessSummary(db: PlatformDatabase, clock: () => number): ToolExecutor {
  return (args) => summarizeAccessLogs(db, { range: args.range }, clock());
}

function createAttribution(logs: LogsToolPort): ToolExecutor {
  return (args) => {
    let result: unknown;
    try {
      result = logs.getAccessLogAttribution(args.id);
    } catch (error) {
      if (isNotFound(error)) return { available: false, reason: 'not_found' };
      throw error;
    }
    return result;
  };
}

function createAuditQuery(logs: LogsToolPort): ToolExecutor {
  return (args) => {
    const result = asRecord(
      logs.listAuditLogs({
        range: args.range,
        q: args.q,
        // 批次 6（T26-02 终审）：能力侧关键词只匹配出参字段（username/detail 不在出参）。
        qScope: 'output',
        page: args.page,
        pageSize: args.pageSize,
      }),
    );
    return { items: asArray(result.data), pagination: asRecord(result.pagination) };
  };
}

function createUsageReport(db: PlatformDatabase): ToolExecutor {
  const report = createAiUsageService({ db });
  return (args) =>
    report({ scope: args.scope, period: args.period, page: args.page, pageSize: args.pageSize });
}

function createTrafficStats(traffic: TrafficToolPort): ToolExecutor {
  return (args) => traffic.computeTrafficStats({ range: args.range, tzMinutes: args.tzMinutes });
}

function createCheckRuns(checkRuns: CheckRunsToolPort): ToolExecutor {
  return (args) => {
    const result = asRecord(
      checkRuns.list({
        type: args.type,
        status: args.status,
        page: args.page,
        pageSize: args.pageSize,
      }),
    );
    return { items: asArray(result.data), pagination: asRecord(result.pagination) };
  };
}

function createStatusEvents(state: InternalReaders['statusEvents']): ToolExecutor {
  return (args) => {
    const { pageSize, offset } = readPagination(args);
    return state.list({ pageSize, offset });
  };
}

function createMaintenanceWindows(state: InternalReaders['maintenance']): ToolExecutor {
  return () => state.list();
}

interface InternalReaders {
  statusEvents: { list: (query: { pageSize: number; offset: number }) => unknown };
  maintenance: { list: () => unknown };
}

/** 以 db 直读工厂构造内部只读读取器（工厂不依赖设置 / 解密 / 出站）。 */
export function createInternalReaders(db: PlatformDatabase, clock: () => number): InternalReaders {
  const statusEvents = createStatusEventServices({ db, clock });
  const maintenance = createMaintenanceServices({
    db,
    clock,
    // 边界：既有纯规则校验器为 JS 实现，按维护域期望的校验器形状传入（与 b4-services 相同）。
    validator: validateWindowInput as AnyFunction as Parameters<
      typeof createMaintenanceServices
    >[0]['validator'],
  });
  return { statusEvents, maintenance };
}

/** 运行 / 日志面执行器集合（8 个工具；未接线端口对应工具按 not_dispatchable 关闭）。 */
export function createOpsExecutors(
  db: PlatformDatabase,
  clock: () => number,
  ports: { logs?: LogsToolPort; traffic?: TrafficToolPort; checkRuns?: CheckRunsToolPort },
): ExecutorMap {
  const readers = createInternalReaders(db, clock);
  const executors: ExecutorMap = {
    get_access_summary: createAccessSummary(db, clock),
    get_ai_usage: createUsageReport(db),
    list_status_events: createStatusEvents(readers.statusEvents),
    list_maintenance_windows: createMaintenanceWindows(readers.maintenance),
  };
  if (ports.logs) {
    executors.get_access_attribution = createAttribution(ports.logs);
    executors.query_audit_logs = createAuditQuery(ports.logs);
  }
  if (ports.traffic) executors.get_traffic_stats = createTrafficStats(ports.traffic);
  if (ports.checkRuns) executors.list_check_runs = createCheckRuns(ports.checkRuns);
  return executors;
}
