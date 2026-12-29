/*
 * 只读执行器（数据面，Phase 1 批次 2，T7-02 / T7-06）：
 * - 资源：走仓储只读函数（listResourceRows / findResourceRow / 视图），不构造资源服务；
 * - 聚合：走组合根注入的 b3b.aggregates 只读端口（list/get）；
 * - 订阅：纯读本地登记表（subscription_states / subscription_access_tokens /
 *   subscription_checks），绝不调用 overview 汇总入口与引擎（F22 / 取舍 4）；
 * - 主机 / 监控：走组合根注入的 b4 端口；监控列表为异步（ICMP 能力探测），
 *   await 后复查中止信号。
 * 所有执行器不出站、不写库、不触发任何同步 / 对账 / 落盘刷新。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { enabledKeyCount } from '../../b3b/resources/ai.js';
import { validateResourcesForTool } from '../../b3b/resources/validation.js';
import { rulesAuditForTool } from '../../b3b/resources/rules-audit.js';
import {
  countResourceRows,
  findResourceRow,
  listAllResourceRowsForFilter,
  listFiltersOf,
  listResourceRows,
  type ResourceListFiltersInput,
  type ResourceRow,
} from '../../b3b/resources/repository.js';
import { aiView, displayKindOf, resourceView, rowMatchesAiType } from '../../b3b/resources/view.js';
import { readPagination, paginationOf } from '../../b3b/pagination.js';
import { redactProtectedLinks } from './projection.js';
import { createSubscriptionExecutors } from './executors-subs.js';
import {
  numberOf,
  asArray,
  asRecord,
  isNotFound,
  NOT_FOUND_RESULT,
  throwIfAborted,
} from './support.js';
import { describeCronSchedule } from '../../ai-workbench/triggers/cron-describe.js';
import { eventDefOf } from '../../ai-workbench/triggers/events.js';
import type { AggregatesToolPort, HostsToolPort, MonitorsToolPort } from './ports.js';
import type { ToolName } from './schemas.js';
import type { ToolRunContext } from './types.js';

export type ToolExecutorResult = unknown;
export type ToolExecutor = (
  args: Record<string, unknown>,
  signal: AbortSignal,
  context: ToolRunContext,
) => ToolExecutorResult | Promise<ToolExecutorResult>;

export type ExecutorMap = Partial<Record<ToolName, ToolExecutor>>;

const AI_RESOURCE_KIND = 'ai_model';

function resourceListRow(db: PlatformDatabase, row: ResourceRow): Record<string, unknown> {
  const view = resourceView(row, { includeContent: false });
  const ai =
    row.kind === AI_RESOURCE_KIND ? aiView(row, { hasKey: enabledKeyCount(db, row.id) > 0 }) : null;
  return {
    id: view?.id,
    name: view?.name,
    kind: displayKindOf(String(row.kind || '')),
    ruleType: view?.ruleType,
    enabled: view?.enabled,
    description: view?.description,
    modelType: String(ai?.modelType ?? ''),
    models: asArray(ai?.models).map((entry) => String(asRecord(entry).model ?? '')),
    hasKey: Boolean(ai?.hasKey),
    revision: view?.revision,
    createdAt: view?.createdAt,
    updatedAt: view?.updatedAt,
  };
}

function createListResources(db: PlatformDatabase): ToolExecutor {
  return (args) => {
    const filters: ResourceListFiltersInput = {
      kind: args.kind,
      model: args.model,
      enabled: args.enabled,
      q: args.q,
    };
    const flat = listFiltersOf(filters);
    const { page, pageSize, offset } = readPagination(args);
    // 批次 6（T26-02 终审）：带关键词时先排除 AI 模型行再做匹配与计数——
    // 仓储 q 匹配对 AI 行含 ai_base_url/ai_model/ai_models 隐藏列，命中数会随
    // 上游地址变化构成推断通道；无关键词路径不变（AI 行照常以受限字段出现在列表）。
    const qExclude = flat.q ? { excludeKinds: [AI_RESOURCE_KIND] } : {};
    let rows: ResourceRow[];
    let total: number;
    if (flat.model) {
      const all = listAllResourceRowsForFilter(db, {
        kind: flat.kind,
        ruleType: flat.ruleType,
        enabled: flat.enabled,
        q: flat.q,
        ...qExclude,
      }).filter((row) => rowMatchesAiType(row, flat.model));
      total = all.length;
      rows = all.slice(offset, offset + pageSize);
    } else {
      rows = listResourceRows(db, {
        kind: flat.kind,
        ruleType: flat.ruleType,
        enabled: flat.enabled,
        q: flat.q,
        ...qExclude,
        limit: pageSize,
        offset,
      });
      total = countResourceRows(db, {
        kind: flat.kind,
        ruleType: flat.ruleType,
        enabled: flat.enabled,
        q: flat.q,
        ...qExclude,
      });
    }
    return {
      items: rows.map((row) => resourceListRow(db, row)),
      pagination: paginationOf({ page, pageSize, total }),
    };
  };
}

function createGetResource(db: PlatformDatabase): ToolExecutor {
  return (args) => {
    const row = findResourceRow(db, args.id);
    if (!row) return NOT_FOUND_RESULT;
    return resourceDetail(db, row);
  };
}

function resourceDetail(db: PlatformDatabase, row: ResourceRow): Record<string, unknown> {
  const isAi = row.kind === AI_RESOURCE_KIND;
  const hasKey = enabledKeyCount(db, row.id) > 0;
  const view = resourceView(row, { includeContent: !isAi, hasKey });
  const ai = isAi ? aiView(row, { hasKey }) : null;
  return {
    found: true,
    id: view?.id,
    name: view?.name,
    kind: view?.kind,
    ruleType: view?.ruleType,
    enabled: view?.enabled,
    description: view?.description,
    revision: view?.revision,
    createdAt: view?.createdAt,
    updatedAt: view?.updatedAt,
    content: isAi ? '' : redactProtectedLinks(view?.content ?? ''),
    ai: ai
      ? {
          type: String(ai.modelType ?? ''),
          models: asArray(ai.models).map((entry) => String(asRecord(entry).model ?? '')),
          hasKey,
        }
      : null,
  };
}

function createListAggregates(port: AggregatesToolPort): ToolExecutor {
  return (args) => {
    const result = asRecord(
      port.list({
        kind: args.kind,
        enabled: args.enabled,
        q: args.q,
        page: args.page,
        pageSize: args.pageSize,
      }),
    );
    return { items: asArray(result.items), pagination: asRecord(result.pagination) };
  };
}

function collectConfigIds(config: Record<string, unknown>): number[] {
  const ids: number[] = [];
  const push = (value: unknown): void => {
    const id = Number(value);
    if (Number.isSafeInteger(id) && id > 0) ids.push(id);
  };
  for (const key of ['resourceIds', 'customResourceIds']) {
    if (Array.isArray(config[key])) config[key].forEach(push);
  }
  for (const key of ['rules', 'sources']) {
    if (!Array.isArray(config[key])) continue;
    for (const entry of config[key]) push(asRecord(entry).resourceId);
  }
  return [...new Set(ids)];
}

function resolveResourceNames(db: PlatformDatabase, ids: readonly number[]): string[] {
  if (!ids.length) return [];
  const placeholders = ids.map(() => '?').join(', ');
  const rows = db
    .prepare(`SELECT name FROM resources WHERE id IN (${placeholders})`)
    .all(...ids) as Array<Record<string, unknown>>;
  return rows.map((row) => String(row.name ?? ''));
}

function aggregateMembers(
  db: PlatformDatabase,
  aggregate: Record<string, unknown>,
): Record<string, unknown> {
  const config = asRecord(aggregate.config);
  const names = Array.isArray(aggregate.subscriptions)
    ? aggregate.subscriptions
    : asArray(config.subscriptions);
  return {
    subscriptions: names.map((name) => String(name ?? '')),
    resources: resolveResourceNames(db, collectConfigIds(config)),
  };
}

function createGetAggregate(db: PlatformDatabase, port: AggregatesToolPort): ToolExecutor {
  return (args) => {
    let result: unknown;
    try {
      result = port.get(args.id);
    } catch (error) {
      if (isNotFound(error)) return NOT_FOUND_RESULT;
      throw error;
    }
    const record = asRecord(result);
    const aggregate = asRecord(record.aggregate);
    return {
      found: true,
      id: aggregate.id,
      name: aggregate.name,
      kind: aggregate.kind,
      enabled: aggregate.enabled,
      expiresAt: aggregate.expiresAt,
      revision: aggregate.revision,
      createdAt: aggregate.createdAt,
      updatedAt: aggregate.updatedAt,
      members: aggregateMembers(db, aggregate),
    };
  };
}

function hostItem(raw: unknown): Record<string, unknown> {
  const record = asRecord(raw);
  const last = asRecord(record.last);
  return {
    id: record.id,
    name: record.name,
    group: record.group,
    tags: Array.isArray(record.tags) ? record.tags : [],
    status: record.status,
    version: record.agentVersion,
    lastSeenAt: record.lastSeenAt,
    metrics: {
      cpuPct: last.cpuPct,
      cpuCores: last.cpuCores,
      memTotalBytes: last.memTotalBytes,
      memUsedBytes: last.memUsedBytes,
      diskTotalBytes: last.diskTotalBytes,
      diskUsedBytes: last.diskUsedBytes,
      load1: last.load1,
      uptimeSeconds: last.uptimeSeconds,
    },
  };
}

function createListHosts(port: HostsToolPort): ToolExecutor {
  return (args) => {
    const { page, pageSize, offset } = readPagination(args);
    const result = asRecord(
      port.list({
        q: args.q,
        group: args.group,
        status: args.status,
        expiry: args.expiry,
        // 批次 6（T26-02 终审）：能力侧关键词不匹配最近采样 IP（地址不在出参）。
        qExcludeAddress: true,
        page,
        pageSize,
        offset,
      }),
    );
    return { items: asArray(result.items).map(hostItem), total: numberOf(result.total) };
  };
}

function monitorLastCheck(record: Record<string, unknown>): unknown {
  if (!record.lastCheckedAt) return null;
  const failed = String(record.lastErrorType ?? '') !== '';
  return {
    status: failed ? 'error' : 'ok',
    at: String(record.lastCheckedAt),
    latencyMs: numberOf(record.lastResponseMs),
  };
}

function monitorItem(raw: unknown): Record<string, unknown> {
  const record = asRecord(raw);
  return {
    id: record.id,
    name: record.name,
    group: record.group,
    type: record.type,
    enabled: record.enabled,
    status: record.status,
    availability24h: record.availability24h,
    availability30d: record.availability30d,
    lastCheck: monitorLastCheck(record),
  };
}

function createListMonitors(port: MonitorsToolPort): ToolExecutor {
  return async (args, signal) => {
    const { page, pageSize, offset } = readPagination(args);
    const result = asRecord(await Promise.resolve(port.list({ page, pageSize, offset })));
    throwIfAborted(signal);
    return { items: asArray(result.items).map(monitorItem), total: numberOf(result.total) };
  };
}

/** 校验执行器（批次 5 validate_resource）：管线同源；无 q；出参去 slug、AI 模型行不出现。 */
function createValidateResource(db: PlatformDatabase): ToolExecutor {
  return (args, signal) => {
    const { page, pageSize } = readPagination(args);
    const result = validateResourcesForTool(
      { db } as Parameters<typeof validateResourcesForTool>[0],
      { page, pageSize },
    );
    throwIfAborted(signal);
    return {
      items: (result.items as Array<Record<string, unknown>>).map((item) => {
        const rest = { ...item };
        delete rest.slug;
        return rest;
      }),
      pagination: result.pagination,
      summary: result.summary,
    };
  };
}

/** 规则审计执行器（批次 6 analyze_mihomo_rules）：管线同源（rulesAuditForTool）；入参只收资源编号。 */
function createRulesAudit(db: PlatformDatabase): ToolExecutor {
  return (args, signal) => {
    const result = rulesAuditForTool(db, args.id);
    throwIfAborted(signal);
    return result;
  };
}

/** 数据面执行器集合（list_resources / get_resource / validate_resource / 规则审计 / 聚合 / 订阅 / 主机 / 监控）。 */
export function createDataExecutors(
  db: PlatformDatabase,
  ports: { aggregates?: AggregatesToolPort; hosts?: HostsToolPort; monitors?: MonitorsToolPort },
): ExecutorMap {
  const executors: ExecutorMap = {
    list_resources: createListResources(db),
    get_resource: createGetResource(db),
    validate_resource: createValidateResource(db),
    analyze_mihomo_rules: createRulesAudit(db),
    list_triggers: createListTriggers(db),
    list_outputs: createListOutputs(db),
    ...createSubscriptionExecutors(db),
  };
  if (ports.aggregates) {
    executors.list_aggregates = createListAggregates(ports.aggregates);
    executors.get_aggregate = createGetAggregate(db, ports.aggregates);
  }
  if (ports.hosts) executors.list_hosts = createListHosts(ports.hosts);
  if (ports.monitors) executors.list_monitors = createListMonitors(ports.monitors);
  return executors;
}

/** 事件显示名（目录单一事实来源；未知键回退 null）。 */
function eventDisplayNameOf(key: string): string | null {
  return eventDefOf(key)?.displayName ?? null;
}

/**
 * list_triggers 执行器（批次 3，N2 / T-L-02）：进程内只读投影——编号 / 名称 / 类型 /
 * 时间表达式或事件键 / 启停 / 最近触发 / 可读描述；不含 promptTemplate / filter /
 * delivery / dedupe / agentName（01 §4 裁决 3）。readable 缺失时回退原表达式 / 事件键。
 */
function createListTriggers(db: PlatformDatabase): ToolExecutor {
  return (_args, signal) => {
    const rows = db
      .prepare(
        'SELECT id, name, type, schedule, event_key, enabled, last_fired_at FROM ai_workbench_triggers ORDER BY id DESC LIMIT 200',
      )
      .all() as Array<{
      id: number;
      name: string;
      type: string;
      schedule: string | null;
      event_key: string | null;
      enabled: number;
      last_fired_at: number | null;
    }>;
    throwIfAborted(signal);
    const items = rows.map((row) => ({
      id: Number(row.id),
      name: String(row.name ?? ''),
      type: String(row.type ?? ''),
      schedule: row.schedule ?? '',
      eventKey: row.event_key ?? '',
      enabled: Number(row.enabled) === 1,
      lastFiredAt: row.last_fired_at ?? 0,
      readable:
        row.type === 'cron' && row.schedule
          ? (describeCronSchedule(row.schedule) ?? row.schedule)
          : (eventDisplayNameOf(row.event_key ?? '') ?? row.event_key ?? ''),
    }));
    return { items, truncated: rows.length >= 200 };
  };
}

/**
 * list_outputs 执行器（Phase 3 批次 1，与 list_triggers 同型）：进程内只读投影——编号 /
 * 标题 / 类型 / 时间表达式 / 启停 / 最近生成时间 / 可读计划说明；不含 definition /
 * delivery / content（01 §4.10）。上限 200 条，超过或触顶带截断标记。
 */
function createListOutputs(db: PlatformDatabase): ToolExecutor {
  return (_args, signal) => {
    const rows = db
      .prepare(
        'SELECT id, title, type, schedule, enabled, last_generated_at FROM ai_workbench_outputs ORDER BY id DESC LIMIT 200',
      )
      .all() as Array<{
      id: number;
      title: string;
      type: string;
      schedule: string | null;
      enabled: number;
      last_generated_at: number | null;
    }>;
    throwIfAborted(signal);
    const items = rows.map((row) => ({
      id: Number(row.id),
      title: String(row.title ?? ''),
      type: String(row.type ?? ''),
      schedule: row.schedule ?? '',
      enabled: Number(row.enabled) === 1,
      lastGeneratedAt: row.last_generated_at ?? 0,
      readable:
        row.type === 'report' && row.schedule
          ? (describeCronSchedule(row.schedule) ?? row.schedule)
          : '',
    }));
    return { items, truncated: rows.length >= 200 };
  };
}
