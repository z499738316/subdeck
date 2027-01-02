/*
 * 写能力执行器（Phase 1 批次 3，T11–T14 红线）：
 * - 执行器只拿得到「预演函数 + 同一业务写方法」的显式端口（T11-01-1：写工具经 dispatcher 的
 *   WriteToolPort 只触达本文件的 createProposal；执行入口只在审批端点）；
 * - 预演零副作用（T13-02）：只调用各域无副作用校验函数与只读查询；不回滚模拟、不对账、不解密、不探测；
 * - 执行链步序固定（T13-03）：能力状态复核 → 预演复核 → 目标版本/指纹比对 → 快照（删除类）
 *   → 同一业务方法 → 域审计补写（via 标记）→ 回写；
 * - payload / diff / snapshot 统一脱敏 + 复扫失败关闭 + 按字节限长（T14-01～03）；
 * - 监控目标预演不做 DNS / 网络探测（助理裁决 4）；到期未决提案系统自动取消（裁决 5）。
 */
import {
  createProposalDraft,
  convergeExecutingProposals,
  PROPOSAL_EXEC_TIMEOUT_MS,
  PROPOSAL_PAYLOAD_MAX_BYTES,
  PROPOSAL_SNAPSHOT_MAX_BYTES,
  PROPOSALS_PENDING_GLOBAL_LIMIT,
  ProposalValidationError,
  sanitizeForStore,
  writeProposalAudit,
} from './proposal-create.js';
export {
  createProposalDraft,
  convergeExecutingProposals,
  PROPOSAL_EXEC_TIMEOUT_MS,
  PROPOSAL_PAYLOAD_MAX_BYTES,
  PROPOSAL_SNAPSHOT_MAX_BYTES,
  PROPOSALS_PENDING_GLOBAL_LIMIT,
  ProposalValidationError,
  sanitizeForStore,
};
import type { ProposalKind } from './state.js';
import {
  FAILURE_CAPABILITY_DISABLED,
  FAILURE_ENGINE_UNAVAILABLE,
  FAILURE_EXEC_TIMEOUT,
  FAILURE_SNAPSHOT_RESIDUE,
  FAILURE_TARGET_CHANGED,
  FAILURE_TARGET_MISSING,
  FAILURE_VALIDATION,
  getProposal,
  isRetryableFailure,
  proposalNumber,
  transitionProposal,
  type ProposalRow,
} from './state.js';
import { PROPOSAL_AUDIT_ACTIONS, type ProposalAuditWriter } from './audit.js';
import { isPlainArgs } from '../tools/validate.js';
import { planPositionOf } from '../plans/plan-model.js';
import { preparePlanStepArgs } from '../plans/plan-step-exec.js';
import {
  clearSnapshot,
  finishFailure,
  type ChainContext,
  type FinishFailureInput,
} from './proposal-fail.js';
export { finishFailure };
export type { ChainContext, FinishFailureInput };
import type { PlatformDatabase } from '../../../types/db.js';

export interface WriteDomainPort {
  kind: ProposalKind;
  targetType: string;
  /** 标题动作词覆盖（Phase 4 批 1：回滚两件为「回滚」；不改 buildTitle 的 kind 映射语义）。 */
  titleVerb?: string;
  /** 无副作用预演：返回影响摘要与目标指纹/版本（不调用引擎 / DNS / 解密）。 */
  dryRun(args: Record<string, unknown>): DryRunResult;
  /** 目标存在性 + 版本/指纹比对（只读）。 */
  checkTarget(
    targetId: string | null,
    expectedRevision: number | null,
    expectedFingerprint: string | null,
  ): { ok: boolean; code?: string };
  /** 同一业务写方法（归一化参数；只传校验后的值）。 */
  execute(
    args: Record<string, unknown>,
    targetId: string | null,
  ): Promise<ExecOutcome> | ExecOutcome;
  /** 删除类快照投影（白名单列，不含凭据；不解密）。 */
  snapshot?(
    targetId: string,
  ): Promise<{ projection: Record<string, unknown> } | { projection: Record<string, unknown> }>;
  /** draft 域声明降级：`titleOverride` 覆盖默认 buildTitle 标题（如采用草稿 / TVBox 批量）。 */
  /** 删除 / 修改类快照策略（声明式）：默认 `delete` 仅 kind=delete 拍快照；`update` 仅 adopt 使用。 */
  snapshotPolicy?: 'delete' | 'update' | 'none';
  /** 域审计补写参数（与手工路径同名同形；via 由执行器统一追加）。 */
  domainAudit(
    action: string,
    result: ExecOutcome,
  ): {
    action: string;
    targetType: string;
    targetId: number | null;
    targetName: string;
    detail: Record<string, unknown>;
  } | null;
  /** 需要确认的人工形参（不得来自模型入参，T13-06；由执行器从提案获批状态派生）。 */
  confirmArgs?: (row: ProposalRow) => Record<string, unknown>;
}

export interface DryRunResult {
  ok: boolean;
  /** 校验错误（失败信封内容，不回显疑似凭据）。 */
  errors?: string[];
  /** 批准时预检失败使用的固定文案（如回滚「内容一致」；仅代码内固定句式）。 */
  runFailureMessage?: string;
  /** 影响摘要（固定句式；算不出时「影响面未知」）。 */
  summary?: string;
  /** 目标版本（有版本号对象）或内容指纹（无版本号对象）。 */
  targetRevision?: number | null;
  targetFingerprint?: string | null;
  /** 变更对比（已脱敏的结构化 JSON）。 */
  diff?: unknown;
  /** 对象名称（标题固定句式用）。 */
  targetName?: string;
  /** 标题覆盖（采用草稿 / TVBox 批量固定标题；缺省走 buildTitle 的 kind 映射）。 */
  titleOverride?: string;
  /** 服务端给出的提案目标编号（R-05：回滚两件不把 id 放进模型入参）。 */
  targetId?: string | number | null;
  /** 写工具模型结果附加字段（仅新写工具使用：目标 / 计数 / 名称等；经白名单投影）。 */
  toolFields?: Record<string, unknown>;
}

export interface ExecOutcome {
  ok: boolean;
  /** 引擎未同步 / conflict / warnings 如实进入结果（T13-03-2）。 */
  engineSyncPending?: boolean;
  warnings?: string[];
  /** 代码内固定结果说明（回滚要点；不透出原始异常文本，R-14）。 */
  message?: string;
  conflict?: boolean;
  error?: string;
  /** 域审计补写用（返工 M-4）：不入 exec_result（writeExecResult 只序列化白名单字段）。 */
  auditAction?: string;
  auditTargetId?: number | null;
  auditTargetName?: string;
  auditDetail?: Record<string, unknown>;
  /** create 类执行成功后回写提案 target_id（如产出创建得到的新编号；不进入 exec_result）。 */
  resolvedTargetId?: string | number | null;
}

/** 提案创建（写工具唯一入口；approve/reject/cancel 不在本文件——T11-01-1）。 */
export interface ProposalCreator {
  (input: {
    toolName: string;
    capability: {
      risk: string;
      elevated: number;
      schema_hash: string;
      method: string;
      path: string;
      operation_id: string;
    };
    args: Record<string, unknown>;
    /** 运行上下文：runId/actor 溯源；conversationId 落库会话归属（复验轮 ①，可选）。 */
    runContext: { runId: number; actor: string; conversationId?: number };
    /** 运行内工具调用序号与对象类型（溯源 origin，T16-05）。 */
    origin?: { seq: number; objectTypes?: string[] };
    /** 该运行实际可用工具（计划步骤门禁三重复核：禁止仅凭角色名回查）。 */
    allowedTools?: readonly string[];
  }): Promise<unknown>;
}

export interface ProposalExecutorDeps {
  db: PlatformDatabase;
  audit?: ProposalAuditWriter;
  warn: (message: string, fields?: Record<string, unknown>) => void;
  now: () => number;
  domains: Record<string, WriteDomainPort>;
  /** 能力行状态复核（T11-05）：执行前重读。 */
  reloadCapability: (
    toolName: string,
  ) => { enabled: number; stale: number; schema_hash: string; input_schema: string } | undefined;
  /** 单次写域执行超时（毫秒）；测试可注入缩短值，默认 PROPOSAL_EXEC_TIMEOUT_MS。 */
  executeTimeoutMs?: number;
}

function domainOf(deps: ProposalExecutorDeps, toolName: string): WriteDomainPort {
  const domain = deps.domains[toolName];
  if (!domain) throw new ProposalValidationError(FAILURE_VALIDATION, '该能力没有可执行的写域');
  return domain;
}

/** ① 能力状态复核（T11-05）：停用 / 逾期 / 声明变更 → 失败关闭；返回声明以断言 payload 形状（B-1）。 */
function checkCapability(
  ctx: ChainContext,
): { failure: FinishFailureInput } | { ok: true; inputSchema: string } {
  const capability = ctx.deps.reloadCapability(ctx.row.tool_name);
  if (
    !capability ||
    Number(capability.enabled) !== 1 ||
    Number(capability.stale) !== 0 ||
    capability.schema_hash !== ctx.row.capability_hash
  ) {
    return {
      failure: {
        failureKind: FAILURE_CAPABILITY_DISABLED,
        retryable: false,
        message: '能力已停用或声明已变更',
      },
    };
  }
  return { ok: true, inputSchema: capability.input_schema };
}

/** 落库 payload 键集合必须等于能力 input_schema.properties 键集合（执行参数 = 落库 payload，B-1-2）。 */
function assertPayloadShape(args: Record<string, unknown>, inputSchemaJson: string): void {
  let schema: Record<string, unknown>;
  try {
    schema = JSON.parse(inputSchemaJson || '{}') as Record<string, unknown>;
  } catch {
    return;
  }
  const properties = isPlainArgs(schema.properties) ? Object.keys(schema.properties) : null;
  if (properties === null) return;
  if (Object.keys(args).sort().join(',') !== [...properties].sort().join(',')) {
    throw new ProposalValidationError(FAILURE_VALIDATION, '提案参数与能力声明不一致');
  }
}

function parsePayload(row: ProposalRow): Record<string, unknown> {
  try {
    return JSON.parse(row.payload) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function snapshotPolicyOf(domain: WriteDomainPort): 'delete' | 'update' | 'none' {
  if (domain.snapshotPolicy) return domain.snapshotPolicy;
  return domain.kind === 'delete' ? 'delete' : 'none';
}

/** ③ 快照（删除类 / 采用草稿修改类）：白名单投影 → 脱敏 → 复扫 → 字节限长；失败即中止。 */
async function takeSnapshot(
  ctx: ChainContext,
  domain: WriteDomainPort,
  args: Record<string, unknown>,
): Promise<FinishFailureInput | null> {
  const policy = snapshotPolicyOf(domain);
  if (policy === 'none' || !domain.snapshot || !ctx.row.target_id) return null;
  try {
    const snap = await domain.snapshot(ctx.row.target_id);
    const text = sanitizeForStore(snap.projection, PROPOSAL_SNAPSHOT_MAX_BYTES, '删除前快照');
    ctx.deps.db
      .prepare(
        'UPDATE ai_workbench_proposals SET snapshot_json = ?, snapshot_size = ?, snapshot_taken_at = ? WHERE id = ?',
      )
      .run(text, Buffer.byteLength(text, 'utf8'), ctx.deps.now(), ctx.row.id);
    return null;
  } catch (err) {
    const code = err instanceof ProposalValidationError ? err.code : FAILURE_SNAPSHOT_RESIDUE;
    return {
      failureKind: code,
      retryable: false,
      message: err instanceof Error ? err.message : '快照失败',
    };
  }
  void args;
}

const EXEC_TIMEOUT_MESSAGE = '执行超时，结果未确认；请先核对对象现状';

/** ④ 同一业务方法 + 单次超时（T13-01 / T13-08）；超时后底层写可能迟到完成，禁止重试。 */
async function runDomainExecute(
  ctx: ChainContext,
  domain: WriteDomainPort,
  args: Record<string, unknown>,
): Promise<ExecOutcome | FinishFailureInput> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const confirm = domain.confirmArgs?.(ctx.row) ?? {};
    const execution = Promise.resolve(domain.execute({ ...args, ...confirm }, ctx.row.target_id));
    const timeoutMs = ctx.deps.executeTimeoutMs ?? PROPOSAL_EXEC_TIMEOUT_MS;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new ProposalValidationError(FAILURE_EXEC_TIMEOUT, EXEC_TIMEOUT_MESSAGE)),
        timeoutMs,
      );
      timer.unref?.();
    });
    return await Promise.race([execution, timeout]);
  } catch (err) {
    if (err instanceof ProposalValidationError && err.code === FAILURE_EXEC_TIMEOUT) {
      // 底层写无法取消，迟到结果可能与终态不一致：标记不可重试，由用户核对对象现状后再发起。
      ctx.deps.warn('提案执行超时，结果未确认', { proposal: ctx.numberText });
      return {
        failureKind: FAILURE_EXEC_TIMEOUT,
        retryable: false,
        message: EXEC_TIMEOUT_MESSAGE,
      };
    }
    const retryable = err instanceof ProposalValidationError && isRetryableFailure(err.code);
    return {
      failureKind: err instanceof ProposalValidationError ? err.code : FAILURE_VALIDATION,
      retryable,
      // 仅受控校验异常带固定文案；未知异常一律固定「执行出错」，不透出原样异常文本（批次 9 F5 P2-2）。
      message: err instanceof ProposalValidationError ? err.message.slice(0, 200) : '执行出错',
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** ⑤ 域审计补写（T13-07）：同名同形 + via 标记；失败不回滚业务；返回是否成功写入（R-20）。 */
function writeDomainAudit(
  ctx: ChainContext,
  domain: WriteDomainPort,
  outcome: ExecOutcome,
): boolean {
  const auditInfo = domain.domainAudit(ctx.row.tool_name, outcome);
  if (!auditInfo || !ctx.deps.audit) return true;
  try {
    const written = ctx.deps.audit.write({
      action: auditInfo.action,
      targetType: auditInfo.targetType,
      targetId: auditInfo.targetId,
      targetName: auditInfo.targetName,
      detail: { ...auditInfo.detail, via: 'ai_proposal', proposal: ctx.numberText },
      username: ctx.actor,
      requestId: `proposal-${ctx.row.id}`,
    });
    if (written === false) {
      ctx.deps.warn('提案执行域审计写入失败', {
        proposal: ctx.numberText,
        action: auditInfo.action,
      });
      return false;
    }
    return true;
  } catch {
    ctx.deps.warn('提案执行域审计写入失败', { proposal: ctx.numberText, action: auditInfo.action });
    return false;
  }
}

/** 失败归因（返工 B-2/M-4）：业务 conflict → target_changed；引擎未同步 → engine_unavailable；其余校验失败。 */
function outcomeAttribution(outcome: ExecOutcome): {
  errorCode: string | undefined;
  failureKind: string | null;
} {
  if (outcome.ok) return { errorCode: undefined, failureKind: null };
  if (outcome.conflict === true)
    return { errorCode: 'target_revision_conflict', failureKind: FAILURE_TARGET_CHANGED };
  if (outcome.engineSyncPending === true)
    return { errorCode: FAILURE_ENGINE_UNAVAILABLE, failureKind: FAILURE_ENGINE_UNAVAILABLE };
  return { errorCode: undefined, failureKind: FAILURE_VALIDATION };
}

/** create 类执行成功后回写提案 target_id（仅当原 target_id 为空；不进入 exec_result）。 */
function persistResolvedTarget(ctx: ChainContext, outcome: ExecOutcome): void {
  if (!outcome.ok || ctx.row.target_id !== null) return;
  const resolved = outcome.resolvedTargetId;
  if (resolved === undefined || resolved === null) return;
  try {
    ctx.deps.db
      .prepare('UPDATE ai_workbench_proposals SET target_id = ? WHERE id = ?')
      .run(String(resolved), ctx.row.id);
  } catch {
    ctx.deps.warn('提案目标编号回写失败', { proposal: ctx.numberText });
  }
}

/** ⑥ 回写执行结果（已脱敏）。 */
function writeExecResult(
  ctx: ChainContext,
  outcome: ExecOutcome,
  failureKind: string | null,
  snapshotPolicy: 'delete' | 'update' | 'none' = 'none',
): boolean {
  if (!outcome.ok && snapshotPolicy !== 'none') clearSnapshot(ctx.deps, ctx.row.id);
  const execResult = sanitizeForStore(
    {
      ok: outcome.ok,
      engineSyncPending: outcome.engineSyncPending === true,
      warnings: outcome.warnings ?? [],
      durationMs: ctx.deps.now() - ctx.startedAt,
      ...(typeof outcome.message === 'string' && outcome.message
        ? { message: outcome.message }
        : {}),
      ...(failureKind ? { failureKind } : {}),
    },
    PROPOSAL_PAYLOAD_MAX_BYTES,
    '执行结果',
  );
  const applied = transitionProposal(ctx.deps.db, ctx.row.id, {
    from: ['executing'],
    to: outcome.ok ? 'completed' : 'failed',
    expectRevision: ctx.revision,
    actor: ctx.actor,
    now: ctx.deps.now(),
    execResult,
    failureKind,
    retryable: !outcome.ok && !outcome.conflict && Boolean(outcome.engineSyncPending),
    decided: true,
  });
  if (!applied.ok) {
    ctx.deps.warn('提案执行结果回写失败', { proposal: ctx.numberText, code: applied.code });
    return false;
  }
  return true;
}

/** 预演失败文案：目标缺失保留固定文案「目标对象不存在」（产出域 AC-08-5 口径）；
 * 其余预检统一固定类别，不把任意校验细节/入参回显进 exec_result。 */
function dryRunFailureMessage(dry: { errors?: string[]; runFailureMessage?: string }): string {
  if (typeof dry.runFailureMessage === 'string' && dry.runFailureMessage !== '') {
    return dry.runFailureMessage;
  }
  return (dry.errors ?? []).includes('目标对象不存在') ? '目标对象不存在' : '批准时预检未通过';
}

function impactCountsKey(diff: unknown): string | null {
  if (diff === null || typeof diff !== 'object' || Array.isArray(diff)) return null;
  const counts = (diff as Record<string, unknown>).impactCounts;
  if (counts === null || typeof counts !== 'object' || Array.isArray(counts)) return null;
  const entries = Object.entries(counts as Record<string, unknown>).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  return JSON.stringify(entries);
}

function impactDriftWarning(row: ProposalRow, dry: DryRunResult): string | null {
  if (!dry.ok || dry.diff === undefined) return null;
  let stored: unknown;
  try {
    stored = row.diff_json ? JSON.parse(String(row.diff_json)) : null;
  } catch {
    return null;
  }
  const before = impactCountsKey(stored);
  const after = impactCountsKey(dry.diff);
  if (before === null || after === null || before === after) return null;
  return '影响面与提案生成时不一致';
}

function applyOutcomeAudit(
  ctx: ChainContext,
  domain: WriteDomainPort,
  outcome: ExecOutcome,
  dry: DryRunResult,
): void {
  if (!outcome.ok) return;
  const drift = impactDriftWarning(ctx.row, dry);
  if (drift !== null) outcome.warnings = [...(outcome.warnings ?? []), drift];
  const auditWritten = writeDomainAudit(ctx, domain, outcome);
  if (!auditWritten) outcome.warnings = [...(outcome.warnings ?? []), '域审计写入失败'];
}

function validationFailure(): FinishFailureInput {
  return { failureKind: FAILURE_VALIDATION, retryable: false, message: '批准时预检未通过' };
}

function prepareExecutionArgs(
  db: ProposalExecutorDeps['db'],
  row: ProposalRow,
  inputSchema: string,
  args: Record<string, unknown>,
): { ok: true; execArgs: Record<string, unknown> } | { ok: false; failure: FinishFailureInput } {
  if (planPositionOf(db, row) === null) {
    assertPayloadShape(args, inputSchema);
    return { ok: true, execArgs: args };
  }
  // 计划步骤执行前重解析 → 同一 validateWriteArgs → 保真复检（域 dryRun 在下方复核）。
  const prepared = preparePlanStepArgs(db, row, inputSchema, args);
  if (!prepared.ok) return prepared;
  try {
    assertPayloadShape(prepared.args, inputSchema);
  } catch {
    return { ok: false, failure: validationFailure() };
  }
  return { ok: true, execArgs: prepared.args };
}

function targetCheckFailure(check: { ok: boolean; code?: string }): FinishFailureInput | null {
  if (check.ok) return null;
  return {
    failureKind: check.code === 'target_missing' ? FAILURE_TARGET_MISSING : FAILURE_TARGET_CHANGED,
    retryable: false,
    message: check.code === 'target_missing' ? '目标对象不存在' : '目标在确认前被改过',
  };
}

/** 执行链（审批端点专用；claim 已由调用方完成——本函数只处理 executing 态）。 */
export async function executeApprovedProposal(
  deps: ProposalExecutorDeps,
  proposalId: number,
  actor: string,
  revision: number,
): Promise<{ status: string; errorCode?: string }> {
  const row = getProposal(deps.db, proposalId);
  if (!row || row.status !== 'executing') return { status: 'failed', errorCode: 'conflict' };
  const ctx: ChainContext = {
    deps,
    row,
    numberText: proposalNumber(row.id),
    actor,
    revision,
    startedAt: deps.now(),
  };
  const domain = domainOf(deps, row.tool_name);
  const capability = checkCapability(ctx);
  if ('failure' in capability) return finishFailure(ctx, capability.failure);
  const args = parsePayload(row);
  const prepared = prepareExecutionArgs(deps.db, row, capability.inputSchema, args);
  if (!prepared.ok) return finishFailure(ctx, prepared.failure);
  const execArgs = prepared.execArgs;
  const dry = domain.dryRun(execArgs);
  if (!dry.ok) {
    return finishFailure(ctx, {
      failureKind: FAILURE_VALIDATION,
      retryable: false,
      message: dryRunFailureMessage(dry),
    });
  }
  const check = domain.checkTarget(row.target_id, row.target_revision, row.target_fingerprint);
  const checkFailure = targetCheckFailure(check);
  if (checkFailure) return finishFailure(ctx, checkFailure);
  const snapshotFailure = await takeSnapshot(ctx, domain, execArgs);
  if (snapshotFailure) return finishFailure(ctx, snapshotFailure);
  const outcome = await runDomainExecute(ctx, domain, execArgs);
  if ('failureKind' in outcome) return finishFailure(ctx, outcome);
  const attribution = outcomeAttribution(outcome);
  persistResolvedTarget(ctx, outcome);
  // 域审计 = 业务生效后的补写记录（AC-11 序列：失败路径只有 ai.proposal.exec_failed，不写域审计）
  applyOutcomeAudit(ctx, domain, outcome, dry);
  writeExecResult(ctx, outcome, attribution.failureKind, snapshotPolicyOf(domain));
  const fresh = getProposal(deps.db, row.id);
  if (fresh) {
    writeProposalAudit(
      deps,
      outcome.ok ? PROPOSAL_AUDIT_ACTIONS.executed : PROPOSAL_AUDIT_ACTIONS.execFailed,
      fresh,
      ctx.numberText,
      actor,
      outcome.ok ? {} : { failureKind: attribution.failureKind },
    );
  }
  return { status: outcome.ok ? 'completed' : 'failed', errorCode: attribution.errorCode };
}
