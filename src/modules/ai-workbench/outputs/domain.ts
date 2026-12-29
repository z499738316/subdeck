/*
 * 产出写提案域端口（Phase 3 批次 1，四件：create / update / delete / toggle_output）。
 * 三段式（dryRun → checkTarget → execute，与触发器同款 WriteDomainPort）：
 * - dryRun：同一服务层校验函数（validateOutputBody）+ 脱敏保真断言（零副作用，生成时与
 *   批准时结论一致）；动作实现在 domain-actions.ts；
 * - checkTarget：存在性 + 内容指纹比对（确认前变更检测；指纹字段集合 = title / type /
 *   definition / schedule / delivery / enabled，不含 last_generated_at / content / 时间戳）；
 * - execute：同一业务写方法（store.ts），原子单语句；唯一约束冲突映射固定中文失败；
 * - 审计：服务方法不写审计；domainAudit 由执行链在业务成功后补写恰一次；
 * - snapshot：删除类白名单投影（不含 content / last_generated_at），脱敏与残留复扫由执行链统一做。
 * 启用后由执行引擎按总开关调度生成 / 投递 / 提供读数；本域动作只保存与校验定义（仍只生成提案）。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { notFoundTarget } from '../proposals/domain-shared.js';
import type { DryRunResult, ExecOutcome, WriteDomainPort } from '../proposals/executors.js';
import {
  createDryRun,
  executeCreate,
  executeErrorOf,
  executeLifecycle,
  executeUpdate,
  lifecycleDryRun,
  targetRowOf,
  updateDryRun,
} from './domain-actions.js';
import {
  OUTPUT_TARGET_TYPE,
  outputFingerprint,
  parseJsonObject,
  validationDepsOf,
} from './domain-shared.js';
import { getOutputRow, type OutputRow } from './store.js';

type OutputKind = 'create' | 'update' | 'delete' | 'toggle';
type ValidationDeps = ReturnType<typeof validationDepsOf>;

export { OUTPUT_TARGET_TYPE };
export { OUTPUT_FINGERPRINT_FIELDS, outputFingerprint } from './domain-shared.js';

/** 删除类快照白名单投影：编号 / 标题 / 类型 / definition / schedule / delivery / 启用状态 /
 * 创建来源与时间；**不含 content 与 last_generated_at**（派生物、体积不可控——纳入会使删除
 * 因快照超限失败，与「删除类必须留快照」冲突；01 §3.3-f）。 */
function snapshotProjection(row: OutputRow): Record<string, unknown> {
  return {
    id: row.id,
    title: row.title,
    type: row.type,
    definition: parseJsonObject(row.definition),
    schedule: row.schedule,
    delivery: parseJsonObject(row.delivery),
    enabled: row.enabled === 1,
    createdBy: row.created_by,
    createdAt: row.created_at,
  };
}

/** dryRun 分派（create 无目标行；其余先做存在性检查）。 */
function dispatchDryRun(
  db: PlatformDatabase,
  deps: ValidationDeps,
  kind: OutputKind,
  args: Record<string, unknown>,
): DryRunResult {
  if (kind === 'create') return createDryRun(db, deps, args);
  const row = getOutputRow(db, Number(args.id));
  if (!row) return notFoundTarget();
  if (kind === 'update') return updateDryRun(db, deps, row, args);
  return lifecycleDryRun(db, kind, row, args);
}

/** execute 分派（统一异常边界：唯一约束冲突 → 固定中文失败；原始异常落告警日志）。 */
async function dispatchExecute(
  db: PlatformDatabase,
  deps: ValidationDeps,
  kind: OutputKind,
  args: Record<string, unknown>,
  targetId: string | null,
  warn?: (message: string, fields?: Record<string, unknown>) => void,
): Promise<ExecOutcome> {
  try {
    if (kind === 'create') return executeCreate(db, deps, args);
    const row = targetRowOf(db, args, targetId);
    if (!row) return { ok: false, error: '目标对象不存在' };
    if (kind === 'update') return executeUpdate(db, deps, row, args);
    return executeLifecycle(db, kind, row, args);
  } catch (err) {
    return executeErrorOf(err, warn, `output:${kind}`);
  }
}

/** 按动作类型构造域端口（组合根装配；工具名 → domains.ts 映射；warn 可选注入告警）。 */
export function outputDomain(
  db: PlatformDatabase,
  kind: OutputKind,
  warn?: (message: string, fields?: Record<string, unknown>) => void,
): WriteDomainPort {
  const deps = validationDepsOf(db);
  return {
    kind,
    targetType: OUTPUT_TARGET_TYPE,
    dryRun(args: Record<string, unknown>): DryRunResult {
      return dispatchDryRun(db, deps, kind, args);
    },
    checkTarget(
      targetId: string | null,
      _expectedRevision: number | null,
      expectedFingerprint: string | null,
    ) {
      if (kind === 'create') return { ok: true };
      const id = Number(targetId);
      const row = Number.isInteger(id) && id > 0 ? getOutputRow(db, id) : undefined;
      if (!row) return { ok: false, code: 'target_missing' };
      if (expectedFingerprint !== null && outputFingerprint(row) !== expectedFingerprint) {
        return { ok: false, code: 'target_changed' };
      }
      return { ok: true };
    },
    async execute(args: Record<string, unknown>, targetId: string | null): Promise<ExecOutcome> {
      return dispatchExecute(db, deps, kind, args, targetId, warn);
    },
    async snapshot(targetId: string) {
      const id = Number(targetId);
      const row = Number.isInteger(id) && id > 0 ? getOutputRow(db, id) : undefined;
      if (!row) return { projection: {} };
      return { projection: snapshotProjection(row) };
    },
    domainAudit(_toolName: string, outcome: ExecOutcome) {
      if (!outcome.auditAction) return null;
      return {
        action: outcome.auditAction,
        targetType: OUTPUT_TARGET_TYPE,
        targetId: typeof outcome.auditTargetId === 'number' ? outcome.auditTargetId : null,
        targetName: outcome.auditTargetName ?? '产出',
        detail: outcome.auditDetail ?? {},
      };
    },
  };
}
