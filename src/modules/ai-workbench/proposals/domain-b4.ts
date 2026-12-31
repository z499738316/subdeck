/*
 * B4 三域写能力（Phase 1 批次 3）：监控（create / update / toggle）、维护窗口（create）、状态页事件（create）。
 * 预演只做语法校验（助理裁决 4：不做 DNS / 探测 / 解密）；监控目标首批不含 target 与 type（T13-06）；
 * 状态页事件为公开面，标题与说明执行前做残留扫描（T12-05-2）。
 */
import {
  validateMonitorOptions,
  validateGroup,
  validateName,
  validateType,
  type ValidationResult,
} from '../../monitor-services/validation.js';
import { validateAssertions } from '../../monitor-services/assertions.js';
import { validateWindowInput } from '../../monitor-services/maintenance.js';
import { validateEventInput } from '../../monitor-services/status-events.js';
import { getMonitorRow } from '../../b4/monitors/store.js';
import { monitorFingerprint } from './audit.js';
import { notFoundTarget, validationErrorsOf } from './domain-shared.js';
import type { ProposalDomainDeps } from './domain-types.js';
import type { DryRunResult, ExecOutcome, WriteDomainPort } from './executors.js';

/** 监控三能力。 */
/** 维护窗口（create）：抑制告警最长 30 天，二次确认由 elevated 承担（助理裁决 3）。 */
export function maintenanceDomain(deps: ProposalDomainDeps): WriteDomainPort {
  return {
    kind: 'create',
    targetType: 'maintenance_window',
    dryRun(args): DryRunResult {
      const input = (args.body ?? {}) as Record<string, unknown>;
      const result = validateWindowInput(input, {
        nowMs: Date.now(),
        monitorIds: deps.monitorIdsNow(),
        groups: deps.groupsNow(),
        partial: false,
      }) as unknown as { value?: Record<string, unknown>; errors?: string[] };
      if (result.errors?.length) return { ok: false, errors: validationErrorsOf(result.errors) };
      return {
        ok: true,
        summary: '创建维护窗口（窗口内抑制相关告警，最长 30 天）',
        diff: { willCreate: result.value ?? {} },
        targetName: String((result.value as Record<string, unknown> | undefined)?.title ?? ''),
      };
    },
    checkTarget() {
      return { ok: true };
    },
    async execute(args) {
      await Promise.resolve(deps.maintenance.create((args.body ?? {}) as Record<string, unknown>));
      return { ok: true };
    },
    domainAudit() {
      return {
        action: 'maintenance.create',
        targetType: 'maintenance_window',
        targetId: null,
        targetName: '维护窗口',
        detail: {},
      };
    },
  };
}

async function executeStatusEvent(
  deps: ProposalDomainDeps,
  args: Record<string, unknown>,
): Promise<ExecOutcome> {
  const created = (await Promise.resolve(
    deps.statusEvents.create((args.body ?? {}) as Record<string, unknown>),
  )) as { view?: { id?: unknown; title?: unknown } } | undefined;
  const createdId = Number(created?.view?.id);
  const title = String(created?.view?.title ?? '').slice(0, 80);
  return {
    ok: true,
    // Phase 4 批 6：执行成功回写提案 target_id（供计划跨步引用 create_output.sourceEventId）。
    ...(Number.isInteger(createdId) && createdId > 0 ? { resolvedTargetId: createdId } : {}),
    auditAction: 'status_event.create',
    auditTargetId: Number.isInteger(createdId) && createdId > 0 ? createdId : null,
    auditTargetName: title || '状态页事件',
    auditDetail: {},
  };
}

function statusEventAuditOf(_toolName: string, outcome: ExecOutcome) {
  if (!outcome.auditAction) {
    return {
      action: 'status_event.create',
      targetType: 'status_event',
      targetId: null,
      targetName: '状态页事件',
      detail: {},
    };
  }
  return {
    action: outcome.auditAction,
    targetType: 'status_event',
    targetId: typeof outcome.auditTargetId === 'number' ? outcome.auditTargetId : null,
    targetName: outcome.auditTargetName ?? '状态页事件',
    detail: outcome.auditDetail ?? {},
  };
}

/** 状态页事件（create）：创建后对外公开（elevated）。 */
export function statusEventDomain(deps: ProposalDomainDeps): WriteDomainPort {
  return {
    kind: 'create',
    targetType: 'status_event',
    dryRun(args): DryRunResult {
      const input = (args.body ?? {}) as Record<string, unknown>;
      const result = validateEventInput(input, {
        monitorIds: deps.monitorIdsNow(),
        groups: deps.groupsNow(),
        partial: false,
      }) as unknown as { value?: Record<string, unknown>; errors?: string[] };
      if (result.errors?.length) return { ok: false, errors: validationErrorsOf(result.errors) };
      // 公开面字段残留扫描（T12-05-2）。
      const title = String((result.value as Record<string, unknown> | undefined)?.title ?? '');
      const content = String((result.value as Record<string, unknown> | undefined)?.content ?? '');
      const leaked = [title, content].find((text) =>
        /https?:\/\/|\b\d{1,3}(\.\d{1,3}){3}\b|sk-|pat_|Bearer /.test(text),
      );
      if (leaked) {
        return { ok: false, errors: ['状态页事件为公开面，标题与说明不得包含地址或凭据样式内容'] };
      }
      return {
        ok: true,
        summary: '创建状态页事件（创建后对外公开）',
        diff: { willCreate: result.value ?? {} },
        targetName: title,
      };
    },
    checkTarget() {
      return { ok: true };
    },
    execute: (args) => executeStatusEvent(deps, args),
    domainAudit: statusEventAuditOf,
  };
}
function monitorToggleDryRun(
  row: NonNullable<ReturnType<typeof getMonitorRow>>,
  enabled: boolean,
): DryRunResult {
  return {
    ok: true,
    summary: enabled ? '启用该监控项（恢复周期探测）' : '停用该监控项（暂停探测，形成监控盲区）',
    targetFingerprint: monitorFingerprint(row as unknown as Record<string, unknown>),
    diff: { before: { enabled: Number(row.enabled) === 1 }, after: { enabled } },
    targetName: String(row.name ?? ''),
  };
}

function monitorValidate(
  input: Record<string, unknown>,
  kind: 'create' | 'update' | 'toggle',
): {
  errors: string[];
  name: ReturnType<typeof validateName>;
  group: ReturnType<typeof validateGroup>;
  type: ReturnType<typeof validateType>;
  options: ReturnType<typeof validateMonitorOptions>;
} {
  const name = validateName(input.name);
  const group = validateGroup(input.group);
  // P1-4（修复轮）：update 语义不提供 type（monitorUpdateDryRun 禁改 type，禁改在应用层保持）
  // ——仅 create 硬校验 type；update 以既有行 type 为准（dryRun/execute 不改写该字段）。
  const type: ValidationResult<string> =
    kind === 'create' ? validateType(input.type) : { value: '' };
  const options = validateMonitorOptions(input);
  const errors: string[] = [];
  if (name.error) errors.push(String(name.error));
  if (group.error) errors.push(String(group.error));
  if (type.error) errors.push(String(type.error));
  if (options.errors.length) errors.push(...validationErrorsOf(options.errors));
  return { errors, name, type, options, group };
}

function monitorUpdateDryRun(
  deps: ProposalDomainDeps,
  args: Record<string, unknown>,
  row: NonNullable<ReturnType<typeof getMonitorRow>>,
  validated: ReturnType<typeof monitorValidate>,
): DryRunResult {
  const input = (args.body ?? {}) as Record<string, unknown>;
  if (input.target !== undefined || input.type !== undefined) {
    return { ok: false, errors: ['首批提案不支持修改监控目标与类型'] };
  }
  const assertions = validateAssertions(input.assertions, {
    type: validated.type.value,
    method: validated.options.value.method,
    timeoutSeconds: validated.options.value.timeoutSeconds,
  });
  if (assertions.errors.length) {
    return {
      ok: false,
      errors: validationErrorsOf(assertions.errors.map((item) => item.message ?? String(item))),
    };
  }
  void deps;
  return {
    ok: true,
    summary: '更新监控项配置',
    targetFingerprint: monitorFingerprint(row as unknown as Record<string, unknown>),
    diff: { fields: Object.keys(input) },
    targetName: String(row.name ?? ''),
  };
}

async function executeMonitor(
  deps: ProposalDomainDeps,
  kind: 'create' | 'update' | 'toggle',
  args: Record<string, unknown>,
  targetId: string | null,
): Promise<ExecOutcome> {
  try {
    if (kind === 'toggle') {
      await deps.monitors.setEnabled(targetId, args.enabled === true);
      return {
        ok: true,
        // 路由 handleEnabled 无论启停均写 'monitor.enabled'（detail.enabled 区分）——逐字对齐（M-4）
        auditAction: 'monitor.enabled',
        auditTargetName: '监控项',
        auditDetail: { enabled: args.enabled === true },
      };
    }
    if (kind === 'update') {
      await deps.monitors.update(targetId, (args.body ?? {}) as Record<string, unknown>);
      return {
        ok: true,
        auditAction: 'monitor.update',
        auditTargetName: '监控项',
        auditDetail: {},
      };
    }
    const created = (await deps.monitors.create((args.body ?? {}) as Record<string, unknown>)) as {
      monitor?: { id?: number; name?: string };
    };
    return {
      ok: true,
      auditAction: 'monitor.create',
      auditTargetId: created.monitor?.id ?? null,
      auditTargetName: created.monitor?.name ?? '监控项',
      auditDetail: {},
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message.slice(0, 200) : '执行出错' };
  }
}

function monitorDryRun(
  deps: ProposalDomainDeps,
  kind: 'create' | 'update' | 'toggle',
  args: Record<string, unknown>,
): DryRunResult {
  const rowOf = (id: string) => getMonitorRow(deps.db, Number(id));
  if (kind === 'toggle') {
    const row = rowOf(String(args.id ?? ''));
    if (!row) return notFoundTarget();
    return monitorToggleDryRun(row, args.enabled === true);
  }
  const validated = monitorValidate((args.body ?? {}) as Record<string, unknown>, kind);
  if (validated.errors.length) return { ok: false, errors: validated.errors };
  if (kind === 'update') {
    const row = rowOf(String(args.id ?? ''));
    if (!row) return notFoundTarget();
    return monitorUpdateDryRun(deps, args, row, validated);
  }
  return {
    ok: true,
    summary: '创建监控项（创建即开始周期探测；目标地址完整校验在执行时进行）',
    diff: {
      willCreate: {
        name: validated.name.value,
        group: validated.group.value,
        type: validated.type.value,
      },
    },
    targetName: String(validated.name.value ?? ''),
  };
}

function monitorCheckTarget(
  deps: ProposalDomainDeps,
  kind: 'create' | 'update' | 'toggle',
  targetId: string | null,
  expectedFingerprint: string | null,
): { ok: boolean; code?: string } {
  // P1-3（修复轮）：create 无既有目标对象，豁免存在性校验（与 statusEvent/maintenance 同口径，
  // 复验轮 ③ 裁决）；update/toggle 维持存在性与指纹复核。
  if (kind === 'create') return { ok: true };
  const row = targetId ? getMonitorRow(deps.db, Number(targetId)) : null;
  if (!row) return { ok: false, code: 'target_missing' };
  if (
    expectedFingerprint &&
    monitorFingerprint(row as unknown as Record<string, unknown>) !== expectedFingerprint
  ) {
    return { ok: false, code: 'target_changed' };
  }
  return { ok: true };
}

async function monitorSnapshot(deps: ProposalDomainDeps, targetId: string) {
  const row = getMonitorRow(deps.db, Number(targetId));
  if (!row) return { projection: {} };
  // 只含视图可见字段：目标不留密文列（T14-02）。
  return {
    projection: {
      id: row.id,
      name: row.name,
      group: row.group_name,
      type: row.type,
      enabled: row.enabled,
      method: row.method,
      expected_status: row.expected_status,
      interval_seconds: row.interval_seconds,
      timeout_seconds: row.timeout_seconds,
      assertions_json: row.assertions_json ?? null,
    },
  };
}

export function monitorDomain(
  deps: ProposalDomainDeps,
  kind: 'create' | 'update' | 'toggle',
): WriteDomainPort {
  return {
    kind,
    targetType: 'monitor',
    dryRun: (args) => monitorDryRun(deps, kind, args),
    checkTarget: (targetId, _expectedRevision, expectedFingerprint) =>
      monitorCheckTarget(deps, kind, targetId, expectedFingerprint),
    execute: (args, targetId) => executeMonitor(deps, kind, args, targetId),
    snapshot: (targetId: string) => monitorSnapshot(deps, targetId),
    domainAudit(_toolName, outcome) {
      if (!outcome.auditAction) return null;
      return {
        action: outcome.auditAction,
        targetType: 'monitor',
        targetId: outcome.auditTargetId ?? null,
        targetName: outcome.auditTargetName ?? '监控项',
        detail: outcome.auditDetail ?? {},
      };
    },
  };
}
