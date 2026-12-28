/*
 * 触发器写提案域端口（Phase 2 批次 1，四件：create / update / delete / toggle_trigger）。
 * 三段式（dryRun → checkTarget → execute，Phase 1 批 3 同款 WriteDomainPort）：
 * - dryRun：同一服务层校验函数（validateTriggerBody）+ 脱敏保真断言（T3-03）；
 *   零副作用（只读查询），生成时与批准时结论一致（AC-06-9）；动作实现在 domain-actions.ts；
 * - checkTarget：存在性 + 内容指纹比对（确认前变更检测；指纹字段集合只含管理员可配置
 *   字段，不含 last_fired_at 与创建 / 更新时间——AC-14 / 01 §4.1）；
 * - execute：同一业务写方法（store.ts），原子单语句；唯一约束冲突映射为固定中文失败
 *   （T3-01）；失败不留半行；
 * - 审计：服务方法不写审计；domainAudit 由执行链在业务成功后补写恰一次（T6-01）；
 * - snapshot：删除类白名单投影（不含 webhook_token），脱敏与残留复扫由执行链统一做。
 * 只读链路不做任何调度 / 事件匹配（M12：本批可建但不可执行）。
 */
import { agentNameById, getTriggerRow, type TriggerRow } from './store.js';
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
import { digestDryRun, executeDigest } from './domain-actions-digest.js';
import {
  TRIGGER_TARGET_TYPE,
  triggerFingerprint,
  validationDepsOf,
  type TriggerExecOutcome,
} from './domain-shared-internal.js';
import type { PlatformDatabase } from '../../../types/db.js';

type TriggerKind = 'create' | 'update' | 'delete' | 'toggle' | 'create-digest';

/** 删除类快照白名单投影：不含 webhook_token（令牌列恒空、永不入载体，T4-01）与 last_fired_at。 */
function snapshotProjection(db: PlatformDatabase, row: TriggerRow): Record<string, unknown> {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    schedule: row.schedule,
    eventKey: row.event_key,
    filter: row.filter,
    agentName: agentNameById(db, row.agent_id),
    promptTemplate: row.prompt_template,
    delivery: row.delivery,
    dedupe: row.dedupe,
    enabled: row.enabled,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** 触发器提案行 / 审计的目标类型。 */
export { TRIGGER_TARGET_TYPE };
export { triggerFingerprint, TRIGGER_FINGERPRINT_FIELDS } from './domain-shared-internal.js';

/** dryRun 分派（create 无目标行；其余先做存在性检查）。 */
function dispatchDryRun(
  db: PlatformDatabase,
  writeDeps: ReturnType<typeof validationDepsOf>,
  kind: TriggerKind,
  args: Record<string, unknown>,
): DryRunResult {
  const row =
    kind === 'create' || kind === 'create-digest' ? null : getTriggerRow(db, Number(args.id));
  if (kind !== 'create' && kind !== 'create-digest' && !row) return notFoundTarget();
  if (kind === 'create') return createDryRun(db, writeDeps, args);
  if (kind === 'create-digest') return digestDryRun(db, args);
  const current = row!;
  if (kind === 'update') return updateDryRun(db, writeDeps, current, args);
  return lifecycleDryRun(db, writeDeps, kind, current, args);
}

/** execute 分派（统一异常边界：唯一约束冲突 → 固定中文失败，失败不留半行；原始异常落告警日志）。 */
async function dispatchExecute(
  db: PlatformDatabase,
  writeDeps: ReturnType<typeof validationDepsOf>,
  kind: TriggerKind,
  args: Record<string, unknown>,
  targetId: string | null,
  warn?: (message: string, fields?: Record<string, unknown>) => void,
  numberText?: string,
): Promise<ExecOutcome> {
  try {
    if (kind === 'create') return await executeCreate(db, writeDeps, args);
    if (kind === 'create-digest') return await executeDigest(db, args);
    const row = targetRowOf(db, args, targetId);
    if (!row) return { ok: false, error: '目标对象不存在' };
    if (kind === 'update') return await executeUpdate(db, writeDeps, row, args);
    return await executeLifecycle(db, kind, row, args);
  } catch (err) {
    return executeErrorOf(err, warn, numberText);
  }
}

/** 按动作类型构造域端口（组合根装配；工具名 → domains.ts 映射；warn 可选注入告警）。 */
export function triggerDomain(
  db: PlatformDatabase,
  kind: TriggerKind,
  warn?: (message: string, fields?: Record<string, unknown>) => void,
): WriteDomainPort {
  const writeDeps = validationDepsOf(db);
  return {
    // 提案 kind 只取既有枚举（create-digest 是创建类；写库 kind 不扩枚举）。
    kind: kind === 'create-digest' ? 'create' : kind,
    targetType: TRIGGER_TARGET_TYPE,
    dryRun(args: Record<string, unknown>): DryRunResult {
      return dispatchDryRun(db, writeDeps, kind, args);
    },
    checkTarget(
      targetId: string | null,
      _expectedRevision: number | null,
      expectedFingerprint: string | null,
    ) {
      if (kind === 'create') return { ok: true };
      const row = targetId ? getTriggerRow(db, Number(targetId)) : null;
      if (!row) return { ok: false, code: 'target_missing' };
      if (expectedFingerprint !== null && triggerFingerprint(row) !== expectedFingerprint) {
        return { ok: false, code: 'target_changed' };
      }
      return { ok: true };
    },
    async execute(args: Record<string, unknown>, targetId: string | null): Promise<ExecOutcome> {
      return dispatchExecute(db, writeDeps, kind, args, targetId, warn, `trigger:${kind}`);
    },
    async snapshot(targetId: string) {
      const row = getTriggerRow(db, Number(targetId));
      if (!row) return { projection: {} };
      return { projection: snapshotProjection(db, row) };
    },
    domainAudit(_toolName: string, outcome: ExecOutcome) {
      const result = outcome as TriggerExecOutcome;
      if (!result.auditAction) return null;
      return {
        action: result.auditAction,
        targetType: TRIGGER_TARGET_TYPE,
        targetId: typeof result.auditTargetId === 'number' ? result.auditTargetId : null,
        targetName: result.auditTargetName ?? '触发器',
        detail: result.auditDetail ?? {},
      };
    },
  };
}
