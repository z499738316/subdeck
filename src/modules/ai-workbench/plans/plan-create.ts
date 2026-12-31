/*
 * 跨对象多步计划创建（Phase 4 批 6，R-01…R-13）：
 * - 一次 `propose_plan` 调用在单个 BEGIN IMMEDIATE 事务内「预检限额 → 逐步骤门禁与校验 →
 *   逐步落库」；任一步失败整单回滚，提案表 / 审计表 / 运行事件零变化；`ai.proposal.created`
 *   审计只在 COMMIT 后写；
 * - 步骤门禁三重与校验见 plan-preview.ts / plan-input.ts；步骤提案 origin 为
 *   `[{ tool:'propose_plan', seq, objectTypes: [] }]`（seq = 真实调用序号）；
 * - 一次运行至多一个计划；不落任何 tool_name='propose_plan' 的提案行；
 * - 跨步引用白名单恰 1 条边，记号封闭（`$step`），解析只在执行链内。
 */
import { stableStringify } from '../proposals/audit.js';
import { parseInputSchema } from '../tools/validate.js';
import { isPlainArgs } from '../tools/validate.js';
import {
  getProposal,
  insertProposal,
  proposalNumber,
  requiresConfirm,
} from '../proposals/state.js';
import { PROPOSAL_AUDIT_ACTIONS } from '../proposals/audit.js';
import {
  PROPOSAL_PAYLOAD_MAX_BYTES,
  PROPOSALS_PENDING_GLOBAL_LIMIT,
  PROPOSALS_PER_RUN_LIMIT,
  ProposalValidationError,
  buildTitle,
  sanitizeForStore,
  writeProposalAudit,
} from '../proposals/proposal-create.js';
import type { ProposalExecutorDeps, ProposalCreator } from '../proposals/executors.js';
import { FAILURE_VALIDATION } from '../proposals/state.js';
import { PLAN_MESSAGES } from './constants.js';
import { isPlanMarkedRow, loadPlanRunRow } from './plan-model.js';
import { parseStepsInput, type ParsedStep } from './plan-input.js';
import { prepareStep, targetNameForTitle, type PreparedStep } from './plan-preview.js';
import type { PlatformDatabase } from '../../../types/db.js';

interface PlanRequest {
  run: NonNullable<ReturnType<typeof loadPlanRunRow>>;
  seq: number;
  steps: ParsedStep[];
}

function parsePlanRequest(
  deps: ProposalExecutorDeps,
  input: Parameters<ProposalCreator>[0],
): PlanRequest {
  if (input.toolName !== 'propose_plan') {
    throw new ProposalValidationError(FAILURE_VALIDATION, '该能力没有可执行的写域');
  }
  const run = loadPlanRunRow(deps.db, input.runContext.runId);
  if (!run || run.source !== 'conversation' || run.conversation_id === null) {
    throw new ProposalValidationError(FAILURE_VALIDATION, PLAN_MESSAGES.onlyConversation);
  }
  const seq = input.origin?.seq;
  if (typeof seq !== 'number' || !Number.isInteger(seq) || seq <= 0) {
    throw new ProposalValidationError(FAILURE_VALIDATION, PLAN_MESSAGES.onlyConversation);
  }
  const body = isPlainArgs(input.args.body) ? input.args.body : null;
  if (!body) throw new ProposalValidationError(FAILURE_VALIDATION, PLAN_MESSAGES.invalidArgs);
  return { run, seq, steps: parseStepsInput(body).steps };
}

function checkPlanLimits(db: PlatformDatabase, runId: number, stepCount: number): void {
  const runRows = db
    .prepare('SELECT origin FROM ai_workbench_proposals WHERE run_id = ?')
    .all(runId) as Array<{ origin: string }>;
  if (runRows.some((row) => isPlanMarkedRow({ origin: row.origin }))) {
    throw new ProposalValidationError(FAILURE_VALIDATION, PLAN_MESSAGES.alreadyExists);
  }
  const runCount = Number(
    (
      db
        .prepare('SELECT COUNT(*) AS n FROM ai_workbench_proposals WHERE run_id = ?')
        .get(runId) as {
        n: number;
      }
    ).n,
  );
  if (runCount + stepCount > PROPOSALS_PER_RUN_LIMIT) {
    throw new ProposalValidationError(FAILURE_VALIDATION, PLAN_MESSAGES.runLimit);
  }
  const pending = Number(
    (
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM ai_workbench_proposals WHERE status IN ('pending','awaiting_approval','executing')",
        )
        .get() as { n: number }
    ).n,
  );
  if (pending + stepCount > PROPOSALS_PENDING_GLOBAL_LIMIT) {
    throw new ProposalValidationError(FAILURE_VALIDATION, PLAN_MESSAGES.pendingLimit);
  }
}

function prepareAllSteps(
  deps: ProposalExecutorDeps,
  steps: ParsedStep[],
  allowedTools: readonly string[],
  now: number,
): PreparedStep[] {
  const prepared: PreparedStep[] = [];
  for (let index = 0; index < steps.length; index += 1) {
    prepared.push(prepareStep(deps, steps[index], index + 1, steps, allowedTools, now));
  }
  return prepared;
}

function insertPlanStep(
  deps: ProposalExecutorDeps,
  step: PreparedStep,
  request: PlanRequest,
  originText: string,
  actor: string,
  now: number,
): number {
  const payloadText = sanitizeForStore(step.payloadArgs, PROPOSAL_PAYLOAD_MAX_BYTES, '提案请求体');
  const draft = insertProposal(deps.db, {
    runId: request.run.id,
    conversationId: request.run.conversation_id as number,
    toolName: step.toolName,
    operationId: step.capability.operation_id,
    method: step.capability.method,
    path: step.capability.path,
    capabilityHash: step.capability.schema_hash,
    kind: step.kind,
    targetType: step.targetType,
    targetId: step.targetId,
    targetRevision: step.targetRevision,
    targetFingerprint: step.targetFingerprint,
    title: buildTitle(step.kind, targetNameForTitle(step), 'PB-000000', step.domain.titleVerb),
    payload: payloadText,
    diffJson: step.diffText,
    summary: step.summary,
    risk: step.risk,
    elevated: step.elevated,
    origin: originText,
    createdBy: actor,
    now,
  });
  const numberText = proposalNumber(draft.id);
  const title =
    step.title !== ''
      ? step.title
      : buildTitle(step.kind, targetNameForTitle(step), numberText, step.domain.titleVerb);
  deps.db.prepare('UPDATE ai_workbench_proposals SET title = ? WHERE id = ?').run(title, draft.id);
  return draft.id;
}

function rollbackQuietly(db: PlatformDatabase): void {
  try {
    db.exec('ROLLBACK');
  } catch {
    /* 事务可能已随错误回滚 */
  }
}

function persistPlan(
  deps: ProposalExecutorDeps,
  input: Parameters<ProposalCreator>[0],
  request: PlanRequest,
  now: number,
): number[] {
  const insertedIds: number[] = [];
  deps.db.exec('BEGIN IMMEDIATE');
  try {
    checkPlanLimits(deps.db, request.run.id, request.steps.length);
    const prepared = prepareAllSteps(deps, request.steps, input.allowedTools ?? [], now);
    const originText = stableStringify([
      { tool: 'propose_plan', seq: request.seq, objectTypes: [] },
    ]);
    for (const step of prepared) {
      insertedIds.push(
        insertPlanStep(deps, step, request, originText, input.runContext.actor, now),
      );
    }
    deps.db.exec('COMMIT');
  } catch (err) {
    rollbackQuietly(deps.db);
    throw err;
  }
  return insertedIds;
}

function writeCreatedAudits(
  deps: ProposalExecutorDeps,
  insertedIds: number[],
  actor: string,
): Array<Record<string, unknown>> {
  const rows = insertedIds.map((id) => getProposal(deps.db, id)).filter((row) => row !== undefined);
  for (const row of rows) {
    const numberText = proposalNumber(row.id);
    writeProposalAudit(deps, PROPOSAL_AUDIT_ACTIONS.created, row, numberText, actor);
  }
  return rows.map((row, index) => ({
    stepNo: index + 1,
    toolName: row.tool_name,
    proposal: {
      id: row.id,
      number: proposalNumber(row.id),
      status: row.status,
      kind: row.kind,
      risk: row.risk,
      elevated: row.elevated === 1,
      title: row.title,
      requiresConfirm: requiresConfirm(row),
    },
  }));
}

export function createPlanDraft(
  deps: ProposalExecutorDeps,
  input: Parameters<ProposalCreator>[0],
): unknown {
  const request = parsePlanRequest(deps, input);
  const now = deps.now();
  const insertedIds = persistPlan(deps, input, request, now);
  const stepResults = writeCreatedAudits(deps, insertedIds, input.runContext.actor);
  return {
    ok: true,
    plan: { runId: request.run.id, stepCount: stepResults.length, status: 'pending' },
    steps: stepResults,
  };
}

export { parseInputSchema };
