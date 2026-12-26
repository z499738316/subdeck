/*
 * 资源三能力（Phase 1 批次 3）：create / update / delete 共用 normalizeInput 同源校验（T13-01）。
 * 快照为白名单列投影：来源地址与 AI 列不进快照（T14-02）；AI 模型资源不可提案（T12-03）。
 */
import { normalizeInput } from '../../b3b/resources/normalize.js';
import { findResourceRow } from '../../b3b/resources/repository.js';
import { forbidUnknownKeys, validationErrorsOf, notFoundTarget } from './domain-shared.js';
import type { DryRunResult, WriteDomainPort } from './executors.js';

interface ResourceWritePort {
  create(input: Record<string, unknown>): unknown;
  update(id: unknown, input: Record<string, unknown>, revision: unknown): unknown;
  remove(id: unknown, revision: unknown): unknown;
}

/** 资源类别限制（T12-03）：写提案只允许内容类资源，不含 AI 模型。 */
export const RESOURCE_KINDS_ALLOWED = new Set([
  'rules',
  'tvbox_json',
  'legado_book_source',
  'opml',
  'raw',
]);

/** 资源三能力（create / update / delete）：normalizeInput 同源校验；快照白名单不含 AI 列与来源地址。 */

function resourceDryRun(
  db: Parameters<typeof findResourceRow>[0],
  kind: 'create' | 'update' | 'delete',
  normalizeDeps: unknown,
  args: Record<string, unknown>,
): DryRunResult {
  const input = (args.body ?? {}) as Record<string, unknown>;
  forbidUnknownKeys(input);
  if (kind === 'create') return resourceCreateDryRun(input, normalizeDeps);
  const row = findResourceRow(db, args.id);
  if (!row) return notFoundTarget();
  if (row.kind === 'ai_model') {
    return { ok: false, errors: ['提案只支持内容类资源，不含 AI 模型'] };
  }
  if (kind === 'delete') return resourceDeleteDryRun(row);
  return resourceUpdateDryRun(row, input, normalizeDeps);
}

function resourceCreateDryRun(
  input: Record<string, unknown>,
  normalizeDeps: unknown,
): DryRunResult {
  if (!RESOURCE_KINDS_ALLOWED.has(String(input.kind))) {
    return {
      ok: false,
      errors: ['提案只支持内容类资源（规则、TVBox、书源、OPML、raw），不含 AI 模型'],
    };
  }
  const result = normalizeInput(input, null, normalizeDeps as never);
  if (result.errors.length) return { ok: false, errors: validationErrorsOf(result.errors) };
  return {
    ok: true,
    summary: '将创建一个内容类资源（默认不进入任何聚合）',
    diff: { willCreate: result.value },
    targetName: String((result.value as Record<string, unknown>).name ?? ''),
  };
}

function resourceDeleteDryRun(row: NonNullable<ReturnType<typeof findResourceRow>>): DryRunResult {
  return {
    ok: true,
    summary: '删除该资源；引用它的聚合将失去该成员',
    targetRevision: row.revision ?? null,
    diff: { willDelete: { name: row.name, kind: row.kind } },
    targetName: row.name,
  };
}

function resourceUpdateDryRun(
  row: NonNullable<ReturnType<typeof findResourceRow>>,
  input: Record<string, unknown>,
  normalizeDeps: unknown,
): DryRunResult {
  const existing = {
    name: row.name,
    description: row.description,
    enabled: row.enabled === 1,
    interval: row.interval,
    rule_type: row.rule_type,
  };
  const result = normalizeInput(input, existing, normalizeDeps as never);
  if (result.errors.length) return { ok: false, errors: validationErrorsOf(result.errors) };
  const changed = Object.keys(input).filter(
    (key) =>
      (result.value as Record<string, unknown>)[key] !== (existing as Record<string, unknown>)[key],
  );
  return {
    ok: true,
    summary: changed.length ? `修改字段：${changed.slice(0, 8).join('、')}` : '无字段变化',
    targetRevision: row.revision ?? null,
    diff: { before: existing, after: result.value },
    targetName: String((result.value as Record<string, unknown>).name ?? row.name),
  };
}

function resourceCheckTarget(
  db: Parameters<typeof findResourceRow>[0],
  targetId: string | null,
  expectedRevision: number | null,
): { ok: boolean; code?: string } {
  const row = targetId ? findResourceRow(db, targetId) : null;
  if (!row || row.kind === 'ai_model') return { ok: false, code: 'target_missing' };
  if (
    row.revision !== null &&
    expectedRevision !== null &&
    Number(row.revision) !== Number(expectedRevision)
  ) {
    return { ok: false, code: 'target_changed' };
  }
  return { ok: true };
}

export function resourceDomain(
  db: Parameters<typeof findResourceRow>[0],
  kind: 'create' | 'update' | 'delete',
  normalizeDeps: unknown,
  write: ResourceWritePort,
): WriteDomainPort {
  return {
    kind,
    targetType: 'resource',
    dryRun: (args: Record<string, unknown>) => resourceDryRun(db, kind, normalizeDeps, args),
    // 复验轮 ③（E1b）：create 无目标对象，目标复核恒通过（与维护窗/状态页事件同口径）；
    // update/delete 维持存在性与版本复核。
    checkTarget: (targetId, expectedRevision) =>
      kind === 'create' ? { ok: true } : resourceCheckTarget(db, targetId, expectedRevision),
    execute: (args, targetId) => executeResource(write, kind, args, targetId),
    async snapshot(targetId) {
      const row = targetId ? findResourceRow(db, targetId) : null;
      if (!row) return { projection: {} };
      // 白名单：内容类对象的配置字段；来源地址与 AI 列不进快照（T14-02）。
      return {
        projection: {
          id: row.id,
          slug: row.slug,
          name: row.name,
          kind: row.kind,
          description: row.description,
          enabled: row.enabled,
          interval: row.interval,
          rule_type: row.rule_type,
          revision: row.revision,
        },
      };
    },
    domainAudit(_toolName, outcome) {
      const result = outcome as ResourceExecOutcome;
      const targetId = result.resourceId ?? null;
      // targetName 如实：业务结果未带回时从库中行取真实名称（M-4：不落空/兜底名）
      const rowName = targetId === null ? null : (findResourceRow(db, targetId)?.name ?? null);
      return {
        action: { create: 'resource.create', update: 'resource.update', delete: 'resource.delete' }[
          kind
        ],
        targetType: 'resource',
        targetId: typeof targetId === 'number' ? targetId : null,
        targetName: result.resourceName ?? rowName ?? '资源',
        detail: { kind, revision: result.revision ?? null },
      };
    },
  };
}

interface ResourceExecOutcome {
  ok: boolean;
  conflict?: boolean;
  resourceId?: number;
  resourceName?: string;
  revision?: number | null;
  error?: string;
}

/** 同一业务写方法（B-2 接入）：create 固定 origin='manual'（版本来源不得由模型决定，T12-04）。 */
async function executeResource(
  write: ResourceWritePort,
  kind: 'create' | 'update' | 'delete',
  args: Record<string, unknown>,
  targetId: string | null,
): Promise<ResourceExecOutcome> {
  try {
    const body = (args.body ?? {}) as Record<string, unknown>;
    if (kind === 'create') {
      const result = write.create({ ...body, origin: 'manual' }) as {
        resource?: { id?: number; name?: string };
      };
      return {
        ok: true,
        resourceId: result.resource?.id,
        resourceName: result.resource?.name,
      };
    }
    const id = targetId ?? args.id;
    const revision = args.expectedRevision;
    if (kind === 'update') {
      const result = write.update(id, body, revision) as {
        conflict?: boolean;
        resource?: { id?: number; name?: string; revision?: number | null };
      };
      if (result?.conflict) return { ok: false, conflict: true };
      return {
        ok: true,
        resourceId:
          result.resource?.id ??
          (Number.isFinite(Number(id)) && id !== null && id !== '' ? Number(id) : undefined),
        resourceName: result.resource?.name,
        revision: result.resource?.revision ?? null,
      };
    }
    const result = write.remove(id, revision) as { conflict?: boolean };
    if (result?.conflict) return { ok: false, conflict: true };
    // target_id 列为 TEXT（字符串）——数值化兜底，保证域审计 targetId 非空（M-4）
    const numericId = Number(id);
    return {
      ok: true,
      resourceId: Number.isFinite(numericId) && id !== null && id !== '' ? numericId : undefined,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message.slice(0, 200) : '执行出错' };
  }
}
