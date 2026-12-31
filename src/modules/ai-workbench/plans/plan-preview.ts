/*
 * 计划步骤预演与能力门禁（Phase 4 批 6；从 plan-create.ts 拆出守文件/函数行数上限）：
 * - 步骤工具能力三重复核：白名单 / 非删除 / 能力行 enabled ∧ !stale ∧ risk=write / 运行 allowedTools；
 * - 每步经同一 validateWriteArgs + 顶层形状 + 保真检查；非引用步骤执行该域 dryRun 与影响前缀；
 * - 引用步骤跳过 dryRun（执行到本步时在 plan-step-exec 重解析复核），summary 含派生说明。
 */
import { analyzeConfigImpact } from '../forensics/config-impact.js';
import type { ProposalExecutorDeps, WriteDomainPort } from '../proposals/executors.js';
import { forcedRiskElevated } from '../proposals/tool-meta.js';
import {
  PROPOSAL_DIFF_MAX_BYTES,
  ProposalValidationError,
  sanitizeForStore,
} from '../proposals/proposal-create.js';
import {
  FAILURE_PAYLOAD_SANITIZED,
  FAILURE_VALIDATION,
  type ProposalKind,
} from '../proposals/state.js';
import { validateWriteArgs } from '../tools/dispatcher.js';
import { assertPathShape, isPlainArgs } from '../tools/validate.js';
import {
  PLAN_DELETE_TOOL_NAMES,
  PLAN_STEP_TOOLS,
  type PlanStepTool,
} from '../tools/plan-write-schemas.js';
import { PLAN_ARGS_JSON_MAX, PLAN_MESSAGES } from './constants.js';
import {
  argsFidelityViolated,
  assertTopLevelShape,
  cloneWithPath,
  parseJsonObjectText,
  parseRefsForStep,
  type ParsedStep,
} from './plan-input.js';
import type { PlatformDatabase } from '../../../types/db.js';

export interface StepCapabilityRow {
  tool_name: string;
  operation_id: string;
  method: string;
  path: string;
  input_schema: string;
  risk: string;
  elevated: number;
  enabled: number;
  stale: number;
  schema_hash: string;
  source: string;
}

export interface PreparedStep {
  stepNo: number;
  toolName: PlanStepTool;
  capability: StepCapabilityRow;
  domain: WriteDomainPort;
  payloadArgs: Record<string, unknown>;
  kind: ProposalKind;
  targetType: string;
  targetId: string | null;
  targetRevision: number | null;
  targetFingerprint: string | null;
  diffText: string | null;
  summary: string;
  title: string;
  targetName: string;
  risk: string;
  elevated: boolean;
  hasRefs: boolean;
}

const STEP_CAPABILITY_SQL = `SELECT tool_name, operation_id, method, path, input_schema, risk, elevated,
       enabled, stale, schema_hash, source
  FROM ai_workbench_capabilities WHERE tool_name = ?`;

export function readStepCapability(
  db: PlatformDatabase,
  toolName: string,
): StepCapabilityRow | undefined {
  return db.prepare(STEP_CAPABILITY_SQL).get(toolName) as StepCapabilityRow | undefined;
}

function ensureStepTool(
  db: PlatformDatabase,
  toolName: string,
  step: ParsedStep,
  allowedTools: readonly string[],
): StepCapabilityRow {
  if (!PLAN_STEP_TOOLS.includes(toolName as PlanStepTool)) {
    if (PLAN_DELETE_TOOL_NAMES.includes(toolName)) {
      throw new ProposalValidationError(FAILURE_VALIDATION, PLAN_MESSAGES.deleteStep);
    }
    throw new ProposalValidationError(FAILURE_VALIDATION, PLAN_MESSAGES.stepNotAllowed);
  }
  const capability = readStepCapability(db, toolName);
  if (!capability || Number(capability.enabled) !== 1 || Number(capability.stale) !== 0) {
    throw new ProposalValidationError(FAILURE_VALIDATION, PLAN_MESSAGES.stepCapability);
  }
  if (capability.risk === 'delete') {
    throw new ProposalValidationError(FAILURE_VALIDATION, PLAN_MESSAGES.deleteStep);
  }
  if (capability.risk !== 'write') {
    throw new ProposalValidationError(FAILURE_VALIDATION, PLAN_MESSAGES.stepNotWrite);
  }
  if (!Array.isArray(allowedTools) || !allowedTools.includes(toolName)) {
    throw new ProposalValidationError(FAILURE_VALIDATION, PLAN_MESSAGES.stepNotInPolicy);
  }
  if (step.argsJson.length > PLAN_ARGS_JSON_MAX) {
    throw new ProposalValidationError(FAILURE_VALIDATION, PLAN_MESSAGES.argsTooLarge);
  }
  return capability;
}

function impactCountsOfNode(
  db: PlatformDatabase,
  objectType: 'resource' | 'aggregate',
  id: number,
  now: number,
): string {
  const raw = analyzeConfigImpact(db, { objectType, id }, now);
  const pick = (key: string): number => {
    const value = Number(raw[key]);
    return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
  };
  return `影响：引用聚合 ${pick('aggregates')}、公开链接 ${pick('publicLinks')}、缓存 ${pick('cacheEntries')}`;
}

function parseScopeIds(text: unknown): number[] {
  if (typeof text !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed)
      ? parsed.map((item) => Number(item)).filter((item) => Number.isInteger(item))
      : [];
  } catch {
    return [];
  }
}

function countScoped(
  db: PlatformDatabase,
  table: 'monitor_maintenance_windows' | 'status_page_events',
  monitorId: number,
  groupName: string,
): number {
  const rows = db
    .prepare(`SELECT scope_type, scope_monitor_ids, scope_group FROM ${table}`)
    .all() as Array<{ scope_type: unknown; scope_monitor_ids: unknown; scope_group: unknown }>;
  let count = 0;
  for (const row of rows) {
    const scopeType = String(row.scope_type ?? 'all');
    if (scopeType === 'all') count += 1;
    else if (scopeType === 'monitors' && parseScopeIds(row.scope_monitor_ids).includes(monitorId)) {
      count += 1;
    } else if (
      scopeType === 'group' &&
      groupName !== '' &&
      String(row.scope_group ?? '') === groupName
    ) {
      count += 1;
    }
  }
  return count;
}

function monitorImpactCounts(db: PlatformDatabase, monitorId: number): string {
  const row = db.prepare('SELECT group_name FROM service_monitors WHERE id = ?').get(monitorId) as
    { group_name?: unknown } | undefined;
  const groupName = String(row?.group_name ?? '');
  const windows = countScoped(db, 'monitor_maintenance_windows', monitorId, groupName);
  const events = countScoped(db, 'status_page_events', monitorId, groupName);
  return `影响：关联维护窗口 ${windows}、状态页事件 ${events}`;
}

function impactPrefixForStep(
  db: PlatformDatabase,
  toolName: string,
  domain: WriteDomainPort,
  args: Record<string, unknown>,
  now: number,
): string | null {
  if (domain.kind === 'create') return PLAN_MESSAGES.createImpact;
  const id = Number(args.id);
  if (!Number.isInteger(id) || id <= 0) return null;
  if (toolName === 'update_resource' || toolName === 'merge_tvbox_sites') {
    return impactCountsOfNode(db, 'resource', id, now);
  }
  if (toolName === 'toggle_aggregate') return impactCountsOfNode(db, 'aggregate', id, now);
  if (toolName === 'update_monitor' || toolName === 'toggle_monitor') {
    return monitorImpactCounts(db, id);
  }
  return '影响：关联引用 0';
}

function inputIdOf(...sources: unknown[]): string | null {
  for (const source of sources) {
    if (isPlainArgs(source) && (typeof source.id === 'string' || typeof source.id === 'number')) {
      return String(source.id);
    }
  }
  return null;
}

function buildDeferredStep(args: {
  db: PlatformDatabase;
  stepNo: number;
  toolName: string;
  capability: StepCapabilityRow;
  domain: WriteDomainPort;
  payloadArgs: Record<string, unknown>;
  meta: { risk: string; elevated: boolean };
  now: number;
  refStep: number;
}): PreparedStep {
  const { db, stepNo, toolName, capability, domain, payloadArgs, meta, now, refStep } = args;
  const impact = impactPrefixForStep(db, toolName, domain, payloadArgs, now);
  const deferred = PLAN_MESSAGES.refDeferred.replace('{k}', String(refStep));
  return {
    stepNo,
    toolName: toolName as PlanStepTool,
    capability,
    domain,
    payloadArgs,
    kind: domain.kind,
    targetType: domain.targetType,
    targetId: inputIdOf(payloadArgs),
    targetRevision: null,
    targetFingerprint: null,
    diffText: null,
    summary: impact === null ? deferred : `${impact}；${deferred}`,
    title: '',
    targetName: '',
    risk: meta.risk,
    elevated: meta.elevated,
    hasRefs: true,
  };
}

function dryRunStepOrThrow(
  domain: WriteDomainPort,
  validated: Record<string, unknown>,
): ReturnType<WriteDomainPort['dryRun']> {
  const dry = domain.dryRun(validated);
  if (!dry.ok) {
    throw new ProposalValidationError(
      FAILURE_VALIDATION,
      (dry.errors ?? ['参数校验未通过']).join('；').slice(0, 500),
    );
  }
  return dry;
}

function buildDryStep(args: {
  db: PlatformDatabase;
  stepNo: number;
  toolName: string;
  capability: StepCapabilityRow;
  domain: WriteDomainPort;
  payloadArgs: Record<string, unknown>;
  validated: Record<string, unknown>;
  meta: { risk: string; elevated: boolean };
  now: number;
}): PreparedStep {
  const { db, stepNo, toolName, capability, domain, payloadArgs, validated, meta, now } = args;
  const dry = dryRunStepOrThrow(domain, validated);
  const diffText =
    dry.diff === undefined ? null : sanitizeForStore(dry.diff, PROPOSAL_DIFF_MAX_BYTES, '变更对比');
  const impact = impactPrefixForStep(db, toolName, domain, validated, now);
  const baseSummary = dry.summary ?? '影响面未知';
  return {
    stepNo,
    toolName: toolName as PlanStepTool,
    capability,
    domain,
    payloadArgs,
    kind: domain.kind,
    targetType: domain.targetType,
    targetId:
      dry.targetId !== undefined && dry.targetId !== null
        ? String(dry.targetId)
        : inputIdOf(validated),
    targetRevision: dry.targetRevision ?? null,
    targetFingerprint: dry.targetFingerprint ?? null,
    diffText,
    summary: impact === null ? baseSummary : `${impact}；${baseSummary}`,
    title:
      typeof dry.titleOverride === 'string' && dry.titleOverride !== '' ? dry.titleOverride : '',
    targetName: dry.targetName ?? '',
    risk: meta.risk,
    elevated: meta.elevated,
    hasRefs: false,
  };
}

function validateStepArgs(
  step: ParsedStep,
  stepNo: number,
  allSteps: ParsedStep[],
  capability: StepCapabilityRow,
): {
  parsedArgs: Record<string, unknown>;
  validated: Record<string, unknown>;
  refs: ReturnType<typeof parseRefsForStep>;
} {
  const parsedArgs = parseJsonObjectText(step.argsJson, PLAN_MESSAGES.invalidArgs);
  const refs = parseRefsForStep(step, stepNo, allSteps, parsedArgs);
  let validationArgs: Record<string, unknown> = parsedArgs;
  if (refs.hasRefs) {
    for (const entry of refs.entries) validationArgs = cloneWithPath(validationArgs, entry.path, 1);
  }
  const validated = validateWriteArgs(
    capability.input_schema,
    validationArgs,
    capability.path,
    step.toolName,
  );
  assertPathShape(capability.path, validated);
  assertTopLevelShape(refs.hasRefs ? validationArgs : parsedArgs, capability.input_schema);
  if (argsFidelityViolated(parsedArgs)) {
    throw new ProposalValidationError(FAILURE_PAYLOAD_SANITIZED, PLAN_MESSAGES.argsFidelity);
  }
  return { parsedArgs, validated, refs };
}

export function prepareStep(
  deps: ProposalExecutorDeps,
  step: ParsedStep,
  stepNo: number,
  allSteps: ParsedStep[],
  allowedTools: readonly string[],
  now: number,
): PreparedStep {
  const toolName = step.toolName;
  const capability = ensureStepTool(deps.db, toolName, step, allowedTools);
  const checked = validateStepArgs(step, stepNo, allSteps, capability);
  const domain = deps.domains[toolName];
  if (!domain) throw new ProposalValidationError(FAILURE_VALIDATION, '该能力没有可执行的写域');
  const meta = forcedRiskElevated({
    toolName,
    path: capability.path,
    risk: capability.risk,
    elevated: Number(capability.elevated) === 1 ? 1 : 0,
    args: checked.parsedArgs,
  });
  const payloadArgs = checked.refs.hasRefs ? checked.parsedArgs : checked.validated;
  if (checked.refs.hasRefs) {
    return buildDeferredStep({
      db: deps.db,
      stepNo,
      toolName,
      capability,
      domain,
      payloadArgs,
      meta,
      now,
      refStep: checked.refs.entries[0].step,
    });
  }
  return buildDryStep({
    db: deps.db,
    stepNo,
    toolName,
    capability,
    domain,
    payloadArgs,
    validated: checked.validated,
    meta,
    now,
  });
}

export function targetNameForTitle(step: PreparedStep): string {
  if (step.title !== '') return '';
  if (step.targetName !== '') return step.targetName;
  if (step.toolName === 'create_output') {
    const body = step.payloadArgs.body;
    const title =
      isPlainArgs(body) && typeof body.title === 'string' ? body.title.slice(0, 60) : '';
    return `产出「${title}」`;
  }
  return '';
}
