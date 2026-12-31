/*
 * AI 聚合路由提案共享读取与差异计算（Phase 4 批 4）：
 * - 复用 normalizeAi 本地校验（不持久化、不出站、丢弃自动生成访问令牌、warnings 只映射固定类别句）；
 * - 资源查找只读视图（hasKey 口径 = 启用密钥计数，不解密）并用于可用目标计数；
 * - 路由指纹为 mode + 规范化 targets 的稳定摘要。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import {
  normalizeTarget,
  resolveAggregateTargets,
  targetKeyOf,
} from '../../../shared/ai/aggregate-targets.js';
import { isPlainObject } from '../../../shared/object.js';
import { normalizeAi } from '../../b3b/aggregates/normalize/ai.js';
import { aiView } from '../../b3b/resources/view.js';
import type { ResourceRow } from '../../b3b/resources/repository.js';
import { hasEnabledKey } from '../../b3b/resources/ai.js';
import { aiModelRows } from '../../../shared/ai/models.js';
import { aggregateRowOf } from './domain-rows.js';
import { contentFingerprint } from './audit.js';
import {
  BUDGET_RECOVERY_CLAUSE,
  BUDGET_ROUTING_FIXED_NOTES,
  BUDGET_WRITE_REJECT,
  cleanFieldText,
} from './domain-budget-common.js';

export interface RouteTarget {
  resourceId: number;
  model: string;
  type: string;
  mapping: string;
  priority: number;
  weight: number;
}

interface ResourceLookup {
  id: number;
  kind: string;
  name: string;
  enabled: boolean;
  ai: {
    protocol: string;
    model: string;
    models: unknown[];
    modelType: string;
    auth: string;
    hasKey: boolean;
  } | null;
}

export type LookupFn = (id: number) => ResourceLookup | null;

/** 路由提案只读资源投影：仅取目标解析所需列，不读 slug / name / 地址 / 密钥等列。 */
export const ROUTING_RESOURCE_SQL = `SELECT id, kind, enabled, ai_protocol, ai_endpoints,
  ai_model, ai_models, ai_model_type, ai_auth
  FROM resources WHERE id = ?`;

export function lookupResource(db: PlatformDatabase): LookupFn {
  return (id: number) => {
    const row = db.prepare(ROUTING_RESOURCE_SQL).get(Number(id)) as
      Partial<ResourceRow> | undefined;
    if (!row) return null;
    const view = aiView(row as ResourceRow, { hasKey: hasEnabledKey(db, id) });
    return {
      id: Number(row.id),
      kind: String(row.kind ?? ''),
      name: '',
      enabled: Boolean(row.enabled),
      ai: view
        ? {
            protocol: view.protocol,
            model: view.model,
            models: view.models,
            modelType: view.modelType,
            auth: view.auth,
            hasKey: view.hasKey,
          }
        : null,
    };
  };
}

interface LoadedAggregate {
  id: number;
  name: string;
  revision: number;
  config: Record<string, unknown>;
  expiresAt: unknown;
}

function parseConfig(row: Record<string, unknown>): Record<string, unknown> {
  const raw = row.config;
  if (isPlainObject(raw)) return raw;
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function loadRoutingAggregate(
  db: PlatformDatabase,
  aggregateId: unknown,
): LoadedAggregate | string {
  const id = Number(aggregateId);
  if (!Number.isSafeInteger(id) || id < 1) return BUDGET_WRITE_REJECT.aggregateMissing;
  const row = aggregateRowOf(db, String(id));
  if (!row || Number(row.hidden) === 1) return BUDGET_WRITE_REJECT.aggregateMissing;
  if (String(row.kind) !== 'ai') return BUDGET_WRITE_REJECT.kindMismatch;
  const expiryRow = db.prepare('SELECT expires_at FROM aggregates WHERE id = ?').get(id) as
    { expires_at?: unknown } | undefined;
  return {
    id,
    name: String(row.name ?? ''),
    revision: Number(row.revision) || 0,
    config: parseConfig(row),
    expiresAt: expiryRow?.expires_at ?? null,
  };
}

export function routingState(
  config: Record<string, unknown>,
  lookup: LookupFn,
): { mode: string; targets: RouteTarget[] } {
  const resolved = resolveAggregateTargets(config, (id) => {
    const resource = lookup(Number(id));
    return resource ? { id: resource.id, kind: resource.kind, ai: resource.ai ?? undefined } : null;
  });
  const targets = resolved.targets.map((target) => ({
    resourceId: Number(target.resourceId),
    model: String(target.model ?? ''),
    type: String(target.type ?? ''),
    mapping: String(target.mapping ?? ''),
    priority: Number(target.priority),
    weight: Number(target.weight),
  }));
  return { mode: resolved.mode, targets };
}

export function routingFingerprint(state: { mode: string; targets: RouteTarget[] }): string {
  return contentFingerprint({ mode: state.mode, targets: state.targets });
}

interface NormalizedRouting {
  mode: string;
  targets: RouteTarget[];
  warnings: string[];
  errors: string[];
}

export function normalizeRouting(
  existingConfig: Record<string, unknown>,
  body: Record<string, unknown>,
  lookup: LookupFn,
): NormalizedRouting {
  const ctx = {
    errors: [] as string[],
    warnings: [] as string[],
    fieldErrors: [] as Array<{ field: string; message: string }>,
    deps: { findResourceById: lookup, generateAccessToken: () => '' },
    collection: '',
    ruleIds: [],
    rulePolicies: {},
    options: {},
    config: existingConfig,
    accessToken: '',
  };
  normalizeAi(
    { config: { mode: body.mode, targets: body.targets } },
    { kind: 'ai', config: existingConfig },
    ctx as unknown as Parameters<typeof normalizeAi>[2],
  );
  // 自动生成的访问令牌立即丢弃，不进入任何输出。
  ctx.accessToken = '';
  const config = isPlainObject(ctx.config) ? ctx.config : {};
  const rawTargets = Array.isArray(config.targets) ? config.targets : [];
  const targets: RouteTarget[] = [];
  for (const raw of rawTargets) {
    if (!isPlainObject(raw)) continue;
    const { target } = normalizeTarget(raw);
    targets.push({
      resourceId: Number(target.resourceId),
      model: String(target.model ?? ''),
      type: String(target.type ?? ''),
      mapping: String(target.mapping ?? ''),
      priority: Number(target.priority),
      weight: Number(target.weight),
    });
  }
  return {
    mode: String(config.mode ?? 'primary_backup'),
    targets,
    warnings: ctx.warnings,
    errors: ctx.errors,
  };
}

function usableCount(targets: RouteTarget[], lookup: LookupFn): number {
  let count = 0;
  for (const target of targets) {
    const resource = lookup(target.resourceId);
    if (!resource || resource.kind !== 'ai_model' || !resource.enabled || !resource.ai) continue;
    const rows = aiModelRows(resource.ai as unknown as Parameters<typeof aiModelRows>[0]);
    const matched = rows.find(
      (row) =>
        row.model === target.model &&
        row.effectiveType === target.type &&
        row.mappings.includes(target.mapping),
    );
    if (!matched || matched.enabled === false) continue;
    if (resource.ai.auth !== 'none' && !resource.ai.hasKey) continue;
    count += 1;
  }
  return count;
}

export function targetView(target: RouteTarget): Record<string, unknown> {
  return {
    resourceId: target.resourceId,
    model: cleanFieldText(target.model, 200),
    targetType: cleanFieldText(target.type, 40),
    mapping: cleanFieldText(target.mapping, 200),
    priority: target.priority,
    weight: target.weight,
  };
}

function compareKey(a: RouteTarget, b: RouteTarget): number {
  return targetKeyOf(a) < targetKeyOf(b) ? -1 : targetKeyOf(a) > targetKeyOf(b) ? 1 : 0;
}

export interface RouteDiff {
  diff: Record<string, unknown>;
  addedTotal: number;
  removedTotal: number;
  changedTotal: number;
  removedMappings: string[];
}

export function buildRouteDiff(
  before: { mode: string; targets: RouteTarget[] },
  after: { mode: string; targets: RouteTarget[] },
): RouteDiff {
  const beforeMap = new Map(before.targets.map((target) => [targetKeyOf(target), target]));
  const afterMap = new Map(after.targets.map((target) => [targetKeyOf(target), target]));
  const added = after.targets
    .filter((target) => !beforeMap.has(targetKeyOf(target)))
    .sort(compareKey);
  const removed = before.targets
    .filter((target) => !afterMap.has(targetKeyOf(target)))
    .sort(compareKey);
  const changed: Array<Record<string, unknown>> = [];
  for (const [key, afterTarget] of afterMap) {
    const beforeTarget = beforeMap.get(key);
    if (!beforeTarget) continue;
    if (
      beforeTarget.priority === afterTarget.priority &&
      beforeTarget.weight === afterTarget.weight
    ) {
      continue;
    }
    changed.push({
      resourceId: afterTarget.resourceId,
      model: cleanFieldText(afterTarget.model, 200),
      mapping: cleanFieldText(afterTarget.mapping, 200),
      beforeTargetType: cleanFieldText(beforeTarget.type, 40),
      beforePriority: beforeTarget.priority,
      beforeWeight: beforeTarget.weight,
      afterTargetType: cleanFieldText(afterTarget.type, 40),
      afterPriority: afterTarget.priority,
      afterWeight: afterTarget.weight,
    });
  }
  changed.sort((a, b) => {
    const left = `${String(a.resourceId)}:${String(a.model)}:${String(a.mapping)}`;
    const right = `${String(b.resourceId)}:${String(b.model)}:${String(b.mapping)}`;
    return left < right ? -1 : left > right ? 1 : 0;
  });
  const diff = {
    before: { mode: before.mode, targetCount: before.targets.length },
    after: { mode: after.mode, targetCount: after.targets.length },
    added: added.slice(0, 20).map(targetView),
    removed: removed.slice(0, 20).map(targetView),
    changed: changed.slice(0, 20),
  };
  const removedMappings = [...new Set(removed.map((target) => target.mapping))];
  return {
    diff,
    addedTotal: added.length,
    removedTotal: removed.length,
    changedTotal: changed.length,
    removedMappings,
  };
}

export function warningNotesOf(warnings: string[]): string[] {
  const notes: string[] = [];
  if (
    warnings.some(
      (item) =>
        item.includes('尚未') || item.includes('还没有配置 API Key') || item.includes('停用'),
    )
  ) {
    notes.push(BUDGET_ROUTING_FIXED_NOTES.partiallyUnavailable);
  }
  if (warnings.some((item) => item.includes('全部目标当前不可用'))) {
    notes.push(BUDGET_ROUTING_FIXED_NOTES.allUnavailable);
  }
  return notes;
}

export function routingSummary(
  before: { mode: string; targets: RouteTarget[] },
  after: { mode: string; targets: RouteTarget[] },
  parts: RouteDiff,
  notes: string[],
  lookup: LookupFn,
): string {
  const sentences: string[] = [];
  const removedNames = [...new Set(parts.removedMappings.map((name) => cleanFieldText(name, 80)))];
  if (parts.removedTotal > 0) {
    sentences.push(`移除对外名 ${removedNames.length} 个，客户端以这些名称发起的请求将失败`);
  }
  sentences.push(
    `调整路由：模式 ${before.mode}→${after.mode}，目标 ${before.targets.length}→${after.targets.length}，新增 ${parts.addedTotal} / 移除 ${parts.removedTotal} / 变更 ${parts.changedTotal}`,
  );
  if (parts.addedTotal === 0 && parts.changedTotal === 0 && parts.removedTotal > 0) {
    sentences.push('本提案只做移除');
  }
  sentences.push('不触达上游');
  sentences.push(
    `可用目标 ${usableCount(before.targets, lookup)}→${usableCount(after.targets, lookup)}`,
  );
  sentences.push(...notes);
  sentences.push(BUDGET_ROUTING_FIXED_NOTES.workspaceChannelRisk);
  sentences.push(BUDGET_ROUTING_FIXED_NOTES.completeReplace);
  sentences.push(BUDGET_RECOVERY_CLAUSE);
  return sentences.join('；');
}
