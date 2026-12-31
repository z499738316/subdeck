/*
 * 提案创建与收敛（Phase 1 批次 3，从 executors.ts 拆出满足行数上限）：
 * createProposalDraft 是写工具唯一入口（T11-01-1）；收敛 / 到期取消为系统迁移（各有固定审计）。
 */
import {
  sanitizeValue,
  hasSensitiveResidue,
  stripControlChars,
} from '../../../shared/version-redaction.js';
import { stableStringify, proposalAuditDetail, PROPOSAL_AUDIT_ACTIONS } from './audit.js';
import { TRIGGER_PENDING_PROPOSAL_QUOTA } from '../triggers/limits.js';
import { isTriggerRunOutputAllowed } from '../tools/output-write-schemas.js';
import { normalizeBudgetWritePayload } from '../tools/budget-write-schemas.js';
import { forcedRiskElevated } from './tool-meta.js';
import {
  FAILURE_PAYLOAD_SANITIZED,
  FAILURE_SNAPSHOT_TOO_LARGE,
  FAILURE_VALIDATION,
  getProposal,
  insertProposal,
  proposalNumber,
  requiresConfirm,
  transitionProposal,
  type ProposalKind,
  type ProposalRow,
} from './state.js';
import { FAILURE_INTERRUPTED } from './state.js';
import type {
  DryRunResult,
  ProposalExecutorDeps,
  ProposalCreator,
  WriteDomainPort,
} from './executors.js';

export const PROPOSAL_SNAPSHOT_MAX_BYTES = 256 * 1024;
export const PROPOSAL_PAYLOAD_MAX_BYTES = 256 * 1024;
export const PROPOSAL_DIFF_MAX_BYTES = 256 * 1024;
export const PROPOSALS_PER_RUN_LIMIT = 10;
export const PROPOSALS_PENDING_GLOBAL_LIMIT = 50;
export const PROPOSAL_EXEC_TIMEOUT_MS = 20_000;

export class ProposalValidationError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'ProposalValidationError';
    this.code = code;
  }
}

/** 剥 C0/DEL/零宽/双向覆盖符：复用 shared 单一来源（批次 4 返工 M-4 抽到 shared）。 */
const sanitizeControlChars = stripControlChars;

/** 脱敏保真（01 §4.4 请求体保真）：脱敏改变内容即失败关闭（T14-01）；按 UTF-8 字节限长。 */
export function sanitizeForStore(value: unknown, maxBytes: number, label: string): string {
  const clean = sanitizeValue(value);
  const text = stableStringify(clean);
  if (hasSensitiveResidue(text)) {
    throw new ProposalValidationError(
      FAILURE_PAYLOAD_SANITIZED,
      `${label} 含疑似凭据，脱敏会改变内容，拒绝生成提案`,
    );
  }
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new ProposalValidationError(
      FAILURE_SNAPSHOT_TOO_LARGE,
      `${label} 超出 ${maxBytes} 字节上限，不截断`,
    );
  }
  return text;
}

export type { ProposalCreator };

function pendingCount(db: ProposalExecutorDeps['db']): number {
  const row = db
    .prepare(
      "SELECT COUNT(*) AS n FROM ai_workbench_proposals WHERE status IN ('pending','awaiting_approval','executing')",
    )
    .get() as { n: number };
  return Number(row.n);
}

function runProposalCount(db: ProposalExecutorDeps['db'], runId: number): number {
  const row = db
    .prepare('SELECT COUNT(*) AS n FROM ai_workbench_proposals WHERE run_id = ?')
    .get(runId) as { n: number };
  return Number(row.n);
}

export function buildTitle(
  kind: ProposalKind,
  targetName: string,
  numberText: string,
  verbOverride?: string,
): string {
  const verb =
    verbOverride ??
    {
      create: '新建',
      update: '修改',
      delete: '删除',
      toggle: '启停',
      merge: '合并',
      batch: '批量',
      config: '配置',
    }[kind];
  const name = sanitizeControlChars(targetName).slice(0, 60) || '对象';
  return `提案 ${numberText} · ${verb} ${name}`;
}

/** 创建提案草稿（预演 → 保真脱敏 → 落库 → 审计）；失败一律抛 ProposalValidationError。 */
function assertLimits(deps: ProposalExecutorDeps, input: Parameters<ProposalCreator>[0]): void {
  if (pendingCount(deps.db) >= PROPOSALS_PENDING_GLOBAL_LIMIT) {
    throw new ProposalValidationError(FAILURE_VALIDATION, '未决提案数量已达上限，请先处理现有提案');
  }
  if (
    input.runContext.runId > 0 &&
    runProposalCount(deps.db, input.runContext.runId) >= PROPOSALS_PER_RUN_LIMIT
  ) {
    throw new ProposalValidationError(FAILURE_VALIDATION, '单运行提案数量已达上限');
  }
  // 纵深兜底（T6-05d / T6-01）：按运行行回查来源——触发器来源运行下删除类与触发器管理
  // 工具一律拒绝（即便绕过分发层直调本入口），并叠加按来源的未决提案配额。
  if (input.runContext.runId > 0) {
    const run = deps.db
      .prepare('SELECT source FROM ai_workbench_runs WHERE id = ?')
      .get(input.runContext.runId) as { source: string } | undefined;
    if (run?.source === 'trigger') {
      const lower = input.toolName.toLowerCase();
      // 纵深兜底（Phase 3 批 2，R15）：非路由写工具一律拒绝，唯一例外由共享判定函数
      // isTriggerRunOutputAllowed 放行（create_output + body.type 严格为 postmortem）；
      // 其余三件（update/delete/toggle）与 list_outputs 保持拒绝，不依赖工具名子串。
      const allowedOutputPostmortem = isTriggerRunOutputAllowed({
        toolName: input.toolName,
        path: input.capability.path,
        risk: input.capability.risk,
        args: input.args,
      });
      const nonRouteTool = /^tool:/.test(input.capability.path);
      if (
        input.capability.risk === 'delete' ||
        input.capability.method === 'DELETE' ||
        lower.includes('_delete') ||
        lower.startsWith('delete') ||
        (nonRouteTool && !allowedOutputPostmortem)
      ) {
        throw new ProposalValidationError(
          FAILURE_VALIDATION,
          '触发器来源运行不可生成删除类或非路由写工具提案',
        );
      }
      const quotaRow = deps.db
        .prepare(
          `SELECT COUNT(*) AS n FROM ai_workbench_proposals p
             WHERE p.status IN ('pending','awaiting_approval','executing')
               AND EXISTS (SELECT 1 FROM ai_workbench_runs r WHERE r.id = p.run_id AND r.source = 'trigger')`,
        )
        .get() as { n: number };
      if (Number(quotaRow.n) >= TRIGGER_PENDING_PROPOSAL_QUOTA) {
        throw new ProposalValidationError(FAILURE_VALIDATION, '触发器来源未决提案已达配额');
      }
    }
  }
}

function dryRunOrFail(domain: WriteDomainPort, args: Record<string, unknown>): DryRunResult {
  const dry = domain.dryRun(args);
  if (!dry.ok) {
    throw new ProposalValidationError(
      FAILURE_VALIDATION,
      (dry.errors ?? ['参数校验未通过']).join('；').slice(0, 500),
    );
  }
  return dry;
}

interface DraftRowInput {
  domain: WriteDomainPort;
  input: Parameters<ProposalCreator>[0];
  targetId: string | null;
  dry: DryRunResult;
  payloadText: string;
  diffText: string | null;
  now: number;
}

function buildDraftRow(input: DraftRowInput): Parameters<typeof insertProposal>[1] {
  const { domain, input: source, targetId, dry, payloadText, diffText, now } = input;
  const meta = forcedRiskElevated({
    toolName: source.toolName,
    path: source.capability.path,
    risk: source.capability.risk,
    elevated: source.capability.elevated,
    args: source.args,
  });
  const titleText =
    typeof dry.titleOverride === 'string' && dry.titleOverride !== ''
      ? dry.titleOverride
      : buildTitle(domain.kind, dry.targetName ?? '', 'PB-000000', domain.titleVerb);
  return {
    runId: source.runContext.runId > 0 ? source.runContext.runId : null,
    // 会话归属（复验轮 ①）：运行上下文带 conversationId 即落库；无会话/未知为 null。
    conversationId:
      typeof source.runContext.conversationId === 'number' && source.runContext.conversationId > 0
        ? source.runContext.conversationId
        : null,
    toolName: source.toolName,
    operationId: source.capability.operation_id,
    method: source.capability.method,
    path: source.capability.path,
    capabilityHash: source.capability.schema_hash,
    kind: domain.kind,
    targetType: domain.targetType,
    targetId,
    targetRevision: dry.targetRevision ?? null,
    targetFingerprint: dry.targetFingerprint ?? null,
    title: titleText,
    payload: payloadText,
    diffJson: diffText,
    summary: dry.summary ?? '影响面未知',
    // 服务端按工具名常量强制 risk / elevated（不依赖能力行被直接改库）。
    risk: meta.risk,
    elevated: meta.elevated,
    origin: stableStringify([
      {
        tool: source.toolName,
        seq: source.origin?.seq ?? 0,
        objectTypes: source.origin?.objectTypes ?? [],
      },
    ]),
    createdBy: source.runContext.actor,
    now,
  };
}

export function createProposalDraft(
  deps: ProposalExecutorDeps,
  input: Parameters<ProposalCreator>[0],
): unknown {
  const domain = deps.domains[input.toolName];
  if (!domain) throw new ProposalValidationError(FAILURE_VALIDATION, '该能力没有可执行的写域');
  assertLimits(deps, input);
  const dry = dryRunOrFail(domain, input.args);
  const targetId =
    dry.targetId !== undefined && dry.targetId !== null
      ? String(dry.targetId)
      : typeof input.args.id === 'string' || typeof input.args.id === 'number'
        ? String(input.args.id)
        : null;
  const payloadText = sanitizeForStore(
    normalizeBudgetWritePayload(input.toolName, input.args),
    PROPOSAL_PAYLOAD_MAX_BYTES,
    '提案请求体',
  );
  const diffText =
    dry.diff === undefined ? null : sanitizeForStore(dry.diff, PROPOSAL_DIFF_MAX_BYTES, '变更对比');
  const draft = insertProposal(
    deps.db,
    buildDraftRow({ domain, input, targetId, dry, payloadText, diffText, now: deps.now() }),
  );
  const numberText = proposalNumber(draft.id);
  const finalTitle =
    typeof dry.titleOverride === 'string' && dry.titleOverride !== ''
      ? dry.titleOverride
      : buildTitle(domain.kind, dry.targetName ?? '', numberText, domain.titleVerb);
  deps.db
    .prepare('UPDATE ai_workbench_proposals SET title = ? WHERE id = ?')
    .run(finalTitle, draft.id);
  writeProposalAudit(
    deps,
    PROPOSAL_AUDIT_ACTIONS.created,
    draft,
    numberText,
    input.runContext.actor,
  );
  const proposalResult = {
    id: draft.id,
    number: numberText,
    status: draft.status,
    kind: draft.kind,
    risk: draft.risk,
    elevated: draft.elevated === 1,
    title: finalTitle,
    requiresConfirm: requiresConfirm({
      risk: draft.risk,
      elevated: draft.elevated,
      kind: draft.kind,
    }),
  };
  if (dry.toolFields !== undefined) {
    return { ok: true, proposal: proposalResult, ...dry.toolFields };
  }
  return { proposal: proposalResult };
}

export function writeProposalAudit(
  deps: Pick<ProposalExecutorDeps, 'audit' | 'warn'>,
  action: string,
  row: ProposalRow,
  numberText: string,
  actor: string,
  extra: Record<string, unknown> = {},
): boolean {
  if (!deps.audit) return true;
  try {
    deps.audit.write({
      action,
      targetType: 'ai_proposal',
      targetId: row.id,
      targetName: numberText,
      detail: proposalAuditDetail(
        {
          numberText,
          kind: row.kind,
          risk: row.risk,
          elevated: row.elevated === 1,
          targetType: row.target_type,
          toolName: row.tool_name,
          revision: row.proposal_revision,
          status:
            action === PROPOSAL_AUDIT_ACTIONS.created
              ? row.status
              : (action.split('.').pop() ?? row.status),
        },
        extra,
      ),
      username: actor,
    });
    return true;
  } catch {
    deps.warn('ai.proposal 审计写入失败', { proposal: numberText, action });
    return false;
  }
}

/** 启动收敛（T11-07）：executing → failed（执行被中断，不可重试）；目标现状观测写入 exec_result。 */
export function convergeExecutingProposals(deps: ProposalExecutorDeps): number {
  const rows = deps.db
    .prepare("SELECT id FROM ai_workbench_proposals WHERE status = 'executing'")
    .all() as Array<{ id: number }>;
  let count = 0;
  for (const item of rows) {
    const row = getProposal(deps.db, item.id);
    if (!row || row.status !== 'executing') continue;
    const numberText = proposalNumber(row.id);
    const observed = observeTarget(deps, row);
    const applied = transitionProposal(deps.db, row.id, {
      from: ['executing'],
      to: 'failed',
      expectRevision: row.proposal_revision,
      actor: 'system',
      now: deps.now(),
      failureKind: FAILURE_INTERRUPTED,
      retryable: false,
      execResult: sanitizeForStore(
        { ok: false, failureKind: FAILURE_INTERRUPTED, observed },
        PROPOSAL_PAYLOAD_MAX_BYTES,
        '执行结果',
      ),
      decided: true,
    });
    if (!applied.ok) continue;
    const fresh = getProposal(deps.db, item.id);
    if (fresh)
      writeProposalAudit(deps, PROPOSAL_AUDIT_ACTIONS.execFailed, fresh, numberText, 'system', {
        failureKind: FAILURE_INTERRUPTED,
      });
    count += 1;
  }
  return count;
}

/** 目标现状观测（T11-07：只做只读存在性 / 版本查询，不重试）。 */
function observeTarget(deps: ProposalExecutorDeps, row: ProposalRow): Record<string, unknown> {
  if (!row.target_id) return { target: 'none' };
  try {
    const check = deps.domains[row.tool_name]?.checkTarget(
      row.target_id,
      row.target_revision,
      row.target_fingerprint,
    );
    return { present: check ? check.ok : null, reason: check?.code ?? null };
  } catch {
    return { present: null };
  }
}
