/*
 * 触发器运行发起（Phase 2 批 2，B2-4 / AC-03 / AC-09 / T6-04 / T6-05；返工四-1）：
 * - 条件更新仲裁成功后：独立名额池（2）→ 闸门校验（并发/启用/目录键/角色可用、AI 配置、占位符）
 *   → insertTriggerRun（运行表第二写入点，source='trigger'）→ fired 审计
 *   → **多轮执行**（runner-bridge：复用会话链 runRounds/预算/收尾，降权工具清单，提案真实产出）
 *   → 运行终态通知（notifyAfterRun）；上游不可用不重试（failed 收尾）；
 * - 发起者编译期常量 'system'；不读会话 / PAT / 上游 key（T6-04，上游 key 只在 runner 的
 *   callModel 作用域）；降权强制在分发层（T6-01）；本执行器只产运行记录、提案与审计（零业务写入）。
 */
import { insertTriggerRun, transitionRunningRun, type RunRow } from '../runtime/store.js';
import { TRIGGER_WRITE_TOOL_NAMES } from '../tools/trigger-write-schemas.js';
import { TRIGGER_RUN_CONCURRENCY } from './limits.js';
import { renderTemplate, renderDataBlock, validateTemplatePlaceholders } from './render.js';
import { TRIGGER_AUDIT_ACTIONS } from './audit.js';
import { firedAuditDetail } from './trigger-launch-helpers.js';
import { checkTriggerAgentBudget } from './agent-budget-gate.js';
import { DIGEST_PROMPT_TEMPLATES, digestPeriodOf } from './digest.js';
import { isKnownEventKey } from './events.js';
import { getAgent } from '../runtime/conversations.js';
import type { TriggerNotifyInput } from './notify.js';
import type { PlatformDatabase } from '../../../types/db.js';

let liveTriggerRuns = 0;

export interface TriggerLaunchDeps {
  db: PlatformDatabase;
  clock: () => number;
  /** 审计写入器（B-1：生产装配必须注入；未注入时 fired 审计跳过并由任务层告警）。 */
  audit?: { write(entry: Record<string, unknown>): unknown };
  warn: (message: string, fields?: Record<string, unknown>) => void;
  /**
   * 启动收敛状态缝（m2 终审返工）：true = 启动收敛未完成 → 不发起（与会话链 startRun
   * 同一失败关闭语义）；未注入 = 不检查（测试桩 / 组合根已保证收敛先于任务启动）。
   */
  convergenceDirty?: () => boolean;
  /** 全局 AI 配置单一读取点（闸门 fail-closed；明文 key 只在 runner 的 callModel 作用域）。 */
  readAiConfig: () => { baseUrl: string; model: string; apiKey: string };
  agentIdFor: (triggerAgentId: number | null, triggerType: string) => number | null;
  /**
   * 多轮执行缝（组合根经工作台服务端口注入 runTriggerRounds；返工四-1 删除 diagnose 桩）：
   * 复用会话链轮次 / 预算 / 收尾实现；未注入 = 失败收尾（组合根装配缺失属装配错误）。
   */
  runner: (input: {
    runId: number;
    agentId: number;
    model: string;
    renderedPrompt: string;
    release: () => void;
    /** 值班总结预设零工具（批次 3，T-D-04）；agentReason 如实（澄清记录 c）。 */
    zeroTools?: boolean;
    agentReason?: 'specified' | 'auto';
  }) => Promise<{
    status: 'completed' | 'failed' | 'budget_exceeded' | 'aborted';
    summary: string;
    rounds: number;
    toolCalls: number;
  }>;
  /**
   * 运行终态通知缝（AC-10，组合根装配 deliverTriggerNotification）；
   * 未注入 = 不投递（如实登记）。投递在收尾后同步执行，不回滚运行状态。
   */
  notify?: (input: TriggerNotifyInput) => void;
}

export interface TriggerLaunchInput {
  triggerId: number;
  triggerName: string;
  triggerType: string;
  promptTemplate: string;
  agentId: number | null;
  deliveryText: string;
  eventKey: string | null;
  eventObjectId: number | null;
  eventObjectTypeName: string;
  /** 事件白名单字段（M-8：目录 renderKeys 字段进渲染；cron 为空对象）。 */
  eventFields?: Record<string, unknown>;
  /** 值班总结预设键（批次 3）：调度器读库行传入（可信字段），供零工具与模板一致性判定。 */
  presetKey?: string | null;
  /**
   * 独立数据块（B-2 终审修复）：值班总结预设的聚合统计数据，单独成信封传递——
   * promptTemplate 保持库内模板原样（供发起闸门逐字比较与 renderTemplate 信封），
   * 聚合块不经整体模板信封包裹（R15(c)）。非预设触发器为空。
   */
  dataBlock?: string;
  /** 角色解析结果是否来自触发器配置的固定角色（澄清记录 c：如实写 agent_reason）。 */
  agentResolvedFromTrigger?: boolean;
}

/** 降权工具集：只读工具 ∪ 非删除类路由写工具（排除删除类与触发器四件，按常量派生）。 */
export function degradedToolNames(
  allRows: Array<{ tool_name: string; risk: string; source: string }>,
): string[] {
  const excluded = new Set<string>(TRIGGER_WRITE_TOOL_NAMES);
  return allRows
    .filter((row) => {
      if (row.risk === 'delete') return false;
      if (row.source !== 'route') return false;
      const lower = row.tool_name.toLowerCase();
      return !(
        lower.startsWith('delete') ||
        lower.includes('_delete') ||
        excluded.has(row.tool_name)
      );
    })
    .map((row) => row.tool_name);
}

/** 触发器运行并发上限（独立名额池，进程内计数；T6-05）。 */
export function hasTriggerSlot(): boolean {
  return liveTriggerRuns < TRIGGER_RUN_CONCURRENCY;
}

function agentUsable(db: PlatformDatabase, agentId: number | null): boolean {
  // 返工四-1：多轮 runner 依赖真实角色行（系统提示词 / 工具策略 / 预算），
  // 角色解析不出（null）即闸门挡下，不产生运行行（与会话链 agent_invalid 同语义）。
  if (agentId === null) return false;
  const row = db.prepare('SELECT enabled FROM ai_workbench_agents WHERE id = ?').get(agentId) as
    { enabled: number } | undefined;
  return row !== undefined && row.enabled === 1;
}

/** 发起闸门（并发 / 启用 / 目录 / 角色行 / AI 配置 / 占位符）——通过返回 null，否则拒绝原因。 */
function launchGates(deps: TriggerLaunchDeps, input: TriggerLaunchInput): string | null {
  if (!hasTriggerSlot()) return 'concurrency';
  const triggerRow = deps.db
    .prepare('SELECT enabled FROM ai_workbench_triggers WHERE id = ?')
    .get(input.triggerId) as { enabled: number } | undefined;
  if (!triggerRow || triggerRow.enabled !== 1) return 'trigger_disabled';
  if (input.eventKey !== null && !isKnownEventKey(input.eventKey)) return 'event_key_unknown';
  // T-D-01(e)（批次 3）：值班总结预设发起时校验库内模板与内置常量逐字相等——
  // 直改库替换模板后到点不运行（防伪造预设内容）。presetKey 为运行时可信字段。
  if (input.presetKey !== null && input.presetKey !== undefined) {
    const period = digestPeriodOf(input.presetKey);
    const expected = period ? DIGEST_PROMPT_TEMPLATES[period] : null;
    if (!period || !expected || input.promptTemplate !== expected)
      return 'digest_template_mismatch';
  }
  if (!agentUsable(deps.db, input.agentId)) return 'agent_invalid';
  if (input.agentId !== null) {
    const budgetGate = checkTriggerAgentBudget(deps, input.agentId, input.triggerId);
    if (budgetGate) return budgetGate;
  }
  if (deps.convergenceDirty?.() === true) return 'convergence_incomplete';
  // X4（模型未配置 → 不触发、零运行行、告警一次）：AI 配置进闸门（返工四-1）。
  let ai: { apiKey: string; model: string };
  try {
    ai = deps.readAiConfig();
  } catch {
    ai = { apiKey: '', model: '' };
  }
  if (!ai.apiKey || !ai.model) return 'ai_not_configured';
  const placeholderError = validateTemplatePlaceholders(input.promptTemplate, input.eventKey ?? '');
  if (placeholderError) {
    deps.warn('触发器模板含未知占位符（不运行）', {
      triggerId: input.triggerId,
      detail: placeholderError,
    });
    return placeholderError;
  }
  return null;
}

/** 运行模型：角色覆盖优先，否则全局配置模型（与会话链 persistStart 同口径）。 */
function resolveRunModel(deps: TriggerLaunchDeps, agentId: number): string {
  let ai: { model: string };
  try {
    ai = deps.readAiConfig();
  } catch {
    ai = { model: '' };
  }
  const agent =
    agentId !== null && agentId > 0
      ? (getAgent(deps.db, agentId) as { model_override: string | null } | undefined)
      : undefined;
  return agent?.model_override || ai.model || '';
}

/** 运行行创建 + fired 审计恰一条（运行行写入成功后才写审计，T6-06；detail 标量白名单）。 */
function createRunWithFiredAudit(
  deps: TriggerLaunchDeps,
  input: TriggerLaunchInput,
  rendered: string,
  now: number,
): RunRow | null {
  const run = insertTriggerRun(deps.db, {
    triggerId: input.triggerId,
    triggerType: input.triggerType,
    input: rendered,
    title: `触发器「${input.triggerName}」自动值班`,
    model: resolveRunModel(deps, input.agentId ?? 0),
    agentId: input.agentId,
    agentReason: input.agentResolvedFromTrigger === true ? 'specified' : 'auto',
    now,
  });
  if (!run) return null;
  deps.audit?.write({
    action: TRIGGER_AUDIT_ACTIONS.fired,
    targetType: 'ai_workbench_trigger',
    targetId: input.triggerId,
    targetName: input.triggerName,
    detail: firedAuditDetail({
      triggerId: input.triggerId,
      triggerName: input.triggerName,
      triggerType: input.triggerType,
      reason: input.triggerType === 'cron' ? 'cron' : 'event',
      eventKey: input.eventKey,
      eventObjectTypeId: input.eventObjectId,
      eventObjectTypeName: input.eventObjectTypeName,
      runId: run.id,
    }),
    username: 'system',
  });
  return run;
}

/** 名额池句柄：占位后返回释放回调（幂等；释放移交 LiveRun 由 finalize 收尾调用）。 */
function occupySlot(): () => void {
  liveTriggerRuns += 1;
  let released = false;
  return (): void => {
    if (released) return;
    released = true;
    liveTriggerRuns -= 1;
  };
}

/** runner 缺失 / 链路异常的失败收尾（不重试；终态 + 通知 + 释放）。 */
function failRunAndNotify(
  deps: TriggerLaunchDeps,
  input: TriggerLaunchInput,
  run: RunRow,
  release: () => void,
  warnMessage: string,
  warnFields: Record<string, unknown>,
): RunRow {
  deps.warn(warnMessage, warnFields);
  finishRun(deps.db, run.id, 'failed', deps.clock());
  notifyAfterRun(deps, input, run.id, 'failed', '');
  release();
  return run;
}

/** runner 执行段（多轮执行；异常归入失败收尾；正常路径终态已由 runner 内 finalize 落库）。 */
async function executeWithRunner(
  deps: TriggerLaunchDeps,
  input: TriggerLaunchInput,
  run: RunRow,
  rendered: string,
  release: () => void,
): Promise<RunRow> {
  if (!deps.runner) {
    return failRunAndNotify(deps, input, run, release, '触发器运行链路未装配（失败收尾）', {
      runId: run.id,
    });
  }
  let result: { status: 'completed' | 'failed' | 'budget_exceeded' | 'aborted'; summary: string };
  try {
    result = await deps.runner({
      runId: run.id,
      agentId: input.agentId ?? 0,
      model: run.model,
      renderedPrompt: rendered,
      release,
      zeroTools: digestPeriodOf(input.presetKey ?? null) !== null,
      agentReason: input.agentResolvedFromTrigger === true ? 'specified' : 'auto',
    });
  } catch (err: unknown) {
    // 告警不含正文：只记错误名，不带模型/上游响应内容。
    return failRunAndNotify(deps, input, run, release, '触发器运行链路异常（失败收尾，不重试）', {
      runId: run.id,
      name: (err as Error)?.name ?? 'Error',
    });
  }
  notifyAfterRun(deps, input, run.id, result.status, result.summary);
  release();
  return run;
}

export async function launchTriggerRun(
  deps: TriggerLaunchDeps,
  input: TriggerLaunchInput,
): Promise<RunRow | null> {
  const now = deps.clock();
  // 预设键取库行（可信字段；调度器构造的 input 不携带，防外部伪造——T-D-01）。
  const row = deps.db
    .prepare('SELECT preset_key, agent_id FROM ai_workbench_triggers WHERE id = ?')
    .get(input.triggerId) as { preset_key: string | null; agent_id: number | null } | undefined;
  // 角色解析：指定角色用指定角色；事件触发器未指定 → 值班诊断员（回落通用助手）。
  // agentResolvedFromTrigger：最终角色 = 触发器配置的固定角色 → specified；回落 → auto（澄清记录 c）。
  const agentResolved = deps.agentIdFor(input.agentId, input.triggerType);
  const resolved: TriggerLaunchInput = {
    ...input,
    presetKey: row?.preset_key ?? null,
    agentId: agentResolved,
    agentResolvedFromTrigger: input.agentId !== null && agentResolved === input.agentId,
  };
  const gate = launchGates(deps, resolved);
  if (gate) {
    deps.warn('触发器运行发起被闸门挡下', { triggerId: input.triggerId, reason: gate });
    return null;
  }
  const release = occupySlot();
  try {
    let rendered = renderTemplate(
      resolved.promptTemplate,
      resolved.eventKey ?? '',
      { objectName: resolved.eventObjectTypeName, ...(resolved.eventFields ?? {}) },
      resolved.triggerName,
      new Date(now).toISOString(),
    );
    // B-2 终审修复：预设聚合块独立成信封（不经整体模板信封）——模板信封收尾后
    // 追加统计数据信封，两者互不嵌套（R15(c) 结构化落地）。
    if (typeof resolved.dataBlock === 'string' && resolved.dataBlock.length > 0) {
      rendered = `${rendered}\n\n${renderDataBlock(resolved.dataBlock)}`;
    }
    const run = createRunWithFiredAudit(deps, resolved, rendered, now);
    if (!run) {
      release();
      return null;
    }
    return await executeWithRunner(deps, resolved, run, rendered, release);
  } finally {
    release();
  }
}

/**
/** 本运行产出的未决提案数（m13：通知口径按运行，非全局）。 */
function pendingProposalsOfRun(db: PlatformDatabase, runId: number): number {
  const row = db
    .prepare(
      "SELECT COUNT(*) AS n FROM ai_workbench_proposals WHERE run_id = ? AND status IN ('pending','awaiting_approval','executing')",
    )
    .get(runId) as { n: number };
  return Number(row.n);
}

/** 运行终态通知（AC-10）：触发器行已被删除 → 不投递（尊重删除意图，01 §9.5）；
 * delivery / deepLink 用发起时快照值（01 §5.1 在途运行用启动时的值）。
 */
function notifyAfterRun(
  deps: TriggerLaunchDeps,
  input: TriggerLaunchInput,
  runId: number,
  status: 'completed' | 'failed' | 'budget_exceeded' | 'aborted',
  summary: string,
): void {
  if (!deps.notify) return;
  const triggerRow = deps.db
    .prepare('SELECT id, name FROM ai_workbench_triggers WHERE id = ?')
    .get(input.triggerId);
  if (!triggerRow) return; // 触发器被删除：在途运行跑完但不投递
  const deepLink = parseDeepLinkFlag(input.deliveryText);
  deps.notify({
    runId,
    triggerId: input.triggerId,
    triggerName: input.triggerName,
    status,
    summary,
    // m13 终审返工：「待审批 N 项」按本运行的未决提案计数（非全局数）。
    pendingProposalCount: pendingProposalsOfRun(deps.db, runId),
    deliveryText: input.deliveryText,
    deepLink,
    // 值班总结互斥（批次 3，T-D-06(f)）：库行 preset_key（可信字段）→ 专用四段通知。
    presetPeriod: digestPeriodOf(input.presetKey ?? null),
  });
}

/** delivery JSON 的 deepLink 标志解析（非法 JSON / 非布尔一律 false）。 */
function parseDeepLinkFlag(deliveryText: string): boolean {
  try {
    return (JSON.parse(deliveryText || '{}') as { deepLink?: unknown }).deepLink === true;
  } catch {
    return false;
  }
}

function finishRun(
  db: PlatformDatabase,
  runId: number,
  status: 'completed' | 'failed',
  now: number,
): void {
  // m3 终审返工：条件迁移（running → failed），不无条件改写终态运行行。
  transitionRunningRun(db, runId, status, { finishedAt: now }, now);
}

/** 发起触发器运行（m1 终审返工：同步前缀异常不外抛——void + catch 告警，逐触发器隔离）。 */
