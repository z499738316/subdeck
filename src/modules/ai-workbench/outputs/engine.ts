/*
 * 产出执行引擎（Phase 3 批次 2，R1–R9 / AC-03 ~ AC-06 / AC-13）：
 * - 只处理 enabled=1 的行；复用总开关 `ai_trigger_scheduler_enabled`（默认关，即紧急停止）；
 *   关闭时不生成且游标推进到当前时刻（错过的点不补跑）；停用/删除在下一评估周期生效；
 * - 报表订阅：单调游标判到点（跨多触发点只生成一次、不补跑、回拨不生成）→ 限额闸门
 *   （独立 30 秒最小间隔 / 独立并发 2 / 单产出日上限 / 全局日上限）→ 生成前重跑行级校验
 *   → 确定性模板渲染 → 上限 128 KiB 与整篇复扫（失败不截断、保留上次正文）→ 条件更新
 *   （WHERE id=? AND enabled=1，仅写 content 与 last_generated_at）→ 审计 → 摘要投递；
 * - 事故复盘：启用 + 关联事件已恢复 +（无草稿或事件更新时间晚于 last_generated_at）→
 *   确定性五段取证草稿写 content（从不触碰 definition.markdown）；
 * - 逐行隔离：一行异常不影响其他行、触发器与既有后台任务；warn 只记标量编号与失败类别。
 */
import { triggerDailyRunLimitOf } from '../triggers/limits.js';
import { notifyAdminOnce } from '../triggers/limit-notice.js';
import { nextCronFireMs } from '../triggers/cron-evaluate.js';
import { validateCronSchedule } from '../triggers/cron-schedule.js';
import { findEventRow } from '../../b4/status-events/store.js';
import {
  OUTPUT_AUDIT_ACTIONS,
  outputGenerateFailedAuditDetail,
  outputGeneratedAuditDetail,
} from './audit.js';
import { buildPostmortemDraft } from './postmortem.js';
import type { PostmortemBuildResult } from './postmortem.js';
import { parseDeliveryIds } from './gate.js';
import {
  OUTPUT_ENGINE_CONCURRENCY,
  OUTPUT_ENGINE_GLOBAL_DAILY_LIMIT,
  OUTPUT_ENGINE_MIN_INTERVAL_MS,
  bumpOutputDailyCount,
  isOutputSchedulerEnabled,
  outputCursorOf,
  outputDailyCountOf,
  outputGlobalDailyCount,
  outputGlobalLastGenerateAt,
  outputInFlightAdd,
  outputInFlightDelete,
  outputInFlightHas,
  outputInFlightSize,
  outputPrecheckClear,
  outputPrecheckMarkFailed,
  outputPrecheckMarkRecorded,
  outputPrecheckReady,
  outputPrecheckRetainRows,
  outputWarnOnce,
  setOutputCursor,
  setOutputGlobalLastGenerateAt,
} from './engine-state.js';
import {
  classificationOf,
  contentProblem,
  deliverPlan,
  failOutput,
  failureKindOfBuild,
  generateReport,
  isOutputSourceEventId,
  listEnabledRows,
  parseJsonObject,
  runtimeRowErrors,
  writeAudit,
  writeGenerated,
  type DeliveryPlan,
  type EngineRow,
  type OutputEngineDeps,
  type OutputEngineResult,
} from './engine-common.js';

export type { OutputEngineDeps, OutputEngineResult } from './engine-common.js';

function skipRowPrecheck(
  deps: OutputEngineDeps,
  row: EngineRow,
  failureKind: 'invalid_definition' | 'schedule_invalid' | 'event_missing',
  now: number,
): void {
  // 行级预检失败（非法 cron / 非法定义 / 关联事件不存在）：不进入生成尝试、不占任何预算；
  // 每段连续失效期内每进程至多 1 条 generate_failed 审计与告警（r5：审计成功才占键，
  // 失败不占并按 1 小时限频重试；键不做容量淘汰）。
  const key = `${row.id}:${failureKind}`;
  if (!outputPrecheckReady(key, now)) return;
  deps.warn(
    failureKind === 'schedule_invalid'
      ? '产出时间表达式非法（不生成；本次启动仅记录一次）'
      : '产出行级预检未通过（已跳过；本次启动仅记录一次）',
    { outputId: row.id, failureKind },
  );
  const written = writeAudit(
    deps,
    OUTPUT_AUDIT_ACTIONS.generateFailed,
    outputGenerateFailedAuditDetail({
      outputId: row.id,
      title: row.title,
      type: row.type,
      failureKind,
    }),
    row.id,
    row.title,
  );
  if (written) outputPrecheckMarkRecorded(key);
  else outputPrecheckMarkFailed(key, now);
}

function canAttempt(
  deps: OutputEngineDeps,
  row: EngineRow,
  now: number,
  result: OutputEngineResult,
): boolean {
  if (deps.convergenceDirty?.()) {
    result.skipped += 1;
    return false;
  }
  const perLimit = triggerDailyRunLimitOf(deps.db);
  if (outputDailyCountOf(row.id, now) >= perLimit) {
    notifyAdminOnce(deps, 'output_per_daily_limit', '产出单日生成数已达上限');
    result.skipped += 1;
    return false;
  }
  if (outputGlobalDailyCount(now) >= OUTPUT_ENGINE_GLOBAL_DAILY_LIMIT) {
    notifyAdminOnce(deps, 'output_global_daily_limit', '产出全局日生成数已达上限');
    result.skipped += 1;
    return false;
  }
  const last = outputGlobalLastGenerateAt();
  if (last > 0 && now - last < OUTPUT_ENGINE_MIN_INTERVAL_MS) {
    result.skipped += 1;
    return false;
  }
  if (outputInFlightHas(row.id) || outputInFlightSize() >= OUTPUT_ENGINE_CONCURRENCY) {
    result.skipped += 1;
    return false;
  }
  return true;
}

function beginAttempt(row: EngineRow, now: number): void {
  outputInFlightAdd(row.id);
  bumpOutputDailyCount(row.id, now);
  setOutputGlobalLastGenerateAt(now);
}

function endAttempt(row: EngineRow): void {
  outputInFlightDelete(row.id);
}

function postmortemDue(row: EngineRow, eventUpdatedMs: number): boolean {
  return (
    Number(row.content_empty) === 1 ||
    row.last_generated_at === null ||
    eventUpdatedMs > row.last_generated_at
  );
}

function postmortemDeliveryPlan(
  row: EngineRow,
  build: PostmortemBuildResult,
  now: number,
): DeliveryPlan {
  const delivery = parseDeliveryIds(row.delivery);
  const diagnosis = build.diagnosis;
  const keyLines = [
    `关联事件：${build.eventId ?? 0}`,
    `根因判定：${diagnosis?.statusLabel ?? '未确定'}${diagnosis?.typeLabel ? `（${diagnosis.typeLabel}）` : ''}`,
    `时间线：${build.timelineCount ?? 0} 条`,
    `处置记录：${build.updatesCount ?? 0} 条`,
  ];
  const anomalyLines =
    diagnosis && diagnosis.status !== 'undetermined' && diagnosis.candidates.length > 0
      ? diagnosis.candidates.slice(0, 2)
      : ['根因待分析'];
  return {
    outputId: row.id,
    rowTitle: row.title,
    type: 'postmortem',
    heading: `复盘取证草稿 · ${row.title}`,
    keyLines,
    anomalyLines,
    channelIds: delivery.channelIds,
    deepLink: delivery.deepLink === true,
    dedupeKeyBase: `output:${row.id}:${now}`,
  };
}

async function finishPostmortem(
  deps: OutputEngineDeps,
  row: EngineRow,
  build: PostmortemBuildResult,
  now: number,
): Promise<DeliveryPlan | null> {
  if (!build.ok || typeof build.content !== 'string') {
    failOutput(deps, row, failureKindOfBuild(build.failureKind), now);
    return null;
  }
  const content = build.content;
  await deps.hooks?.afterGenerate?.({ id: row.id, type: row.type });
  const problem = contentProblem(content);
  if (problem) {
    failOutput(deps, row, problem, now);
    return null;
  }
  if (!writeGenerated(deps.db, row, content, now)) {
    if (outputWarnOnce(`discard:${row.id}`, now)) {
      deps.warn('产出在生成期间被停用或删除（本次生成物丢弃）', { outputId: row.id });
    }
    return null;
  }
  writeAudit(
    deps,
    OUTPUT_AUDIT_ACTIONS.generated,
    outputGeneratedAuditDetail({
      outputId: row.id,
      title: row.title,
      type: row.type,
      source: 'event',
      bytes: Buffer.byteLength(content, 'utf8'),
      eventId: build.eventId,
    }),
    row.id,
    row.title,
  );
  return postmortemDeliveryPlan(row, build, now);
}

async function handleReport(
  deps: OutputEngineDeps,
  row: EngineRow,
  now: number,
  engineOn: boolean,
  result: OutputEngineResult,
): Promise<void> {
  if (deps.focusEventId !== undefined) return;
  const lastEval = outputCursorOf(row.id);
  if (lastEval > 0 && now < lastEval) return;
  if (!engineOn) {
    setOutputCursor(row.id, Math.max(lastEval, now));
    return;
  }
  const schedule = row.schedule;
  if (typeof schedule !== 'string' || !validateCronSchedule(schedule).ok) {
    skipRowPrecheck(deps, row, 'schedule_invalid', now);
    setOutputCursor(row.id, Math.max(lastEval, now));
    result.skipped += 1;
    return;
  }
  // r5（I5）：cron 合法 = schedule_invalid 明确通过，清该键供下一次失效重新记录。
  outputPrecheckClear(`${row.id}:schedule_invalid`);
  // r2：行级预检在 canAttempt/beginAttempt 之前（且每次评估都执行）；不占最小间隔 / 日上限 / 在途名额。
  const rowErrors = runtimeRowErrors(deps.db, row);
  if (rowErrors.length > 0) {
    skipRowPrecheck(deps, row, classificationOf(rowErrors), now);
    setOutputCursor(row.id, Math.max(lastEval, now));
    result.skipped += 1;
    return;
  }
  // r5（I5）：报表路径定义校验明确通过（runtimeRowErrors 为空）→ 清定义 / 事件键。
  outputPrecheckClear(`${row.id}:invalid_definition`);
  outputPrecheckClear(`${row.id}:event_missing`);
  const fireMs = nextCronFireMs(schedule, lastEval, now);
  setOutputCursor(row.id, Math.max(lastEval, now));
  if (fireMs === null) return;
  if (!canAttempt(deps, row, now, result)) return;
  beginAttempt(row, now);
  let plan: DeliveryPlan | null = null;
  try {
    plan = await generateReport(deps, row, now);
  } catch (error) {
    failOutput(deps, row, 'internal_error', now, error instanceof Error ? error.name : 'Error');
  } finally {
    endAttempt(row);
  }
  if (plan) {
    result.generated += 1;
    await deliverPlan(deps, plan);
  } else {
    result.failed += 1;
  }
}

function attemptPostmortemFailure(
  deps: OutputEngineDeps,
  row: EngineRow,
  kind: 'invalid_definition' | 'event_missing',
  now: number,
  result: OutputEngineResult,
): void {
  // r2：预检跳过语义——不进入 canAttempt/beginAttempt，不占全局最小间隔 / 日预算 / 在途名额。
  skipRowPrecheck(deps, row, kind, now);
  result.skipped += 1;
}

async function handlePostmortem(
  deps: OutputEngineDeps,
  row: EngineRow,
  now: number,
  engineOn: boolean,
  result: OutputEngineResult,
): Promise<void> {
  if (!engineOn) return;
  const definition = parseJsonObject(row.definition);
  const eventId = definition.sourceEventId;
  if (!isOutputSourceEventId(eventId)) {
    if (deps.focusEventId === undefined) {
      attemptPostmortemFailure(deps, row, 'invalid_definition', now, result);
    }
    return;
  }
  if (deps.focusEventId !== undefined && eventId !== deps.focusEventId) return;
  const event = findEventRow(deps.db, eventId);
  if (!event) {
    if (deps.focusEventId === undefined) {
      attemptPostmortemFailure(deps, row, 'event_missing', now, result);
    }
    return;
  }
  // r5（I5）：事件存在 = event_missing 明确通过（无论是否恢复 / 到期），清该键。
  outputPrecheckClear(`${row.id}:event_missing`);
  if (event.status !== 'resolved') return;
  const eventUpdated = Math.max(
    Date.parse(event.updatedAt) || 0,
    Date.parse(event.resolvedAt || '') || 0,
  );
  if (!postmortemDue(row, eventUpdated)) return;
  // C1（m1）/ r2：与报表同款行级预检（定义形状 / 保真 / 事件存在）在预算之前，失败跳过不占预算。
  const rowErrors = runtimeRowErrors(deps.db, row);
  if (rowErrors.length > 0) {
    attemptPostmortemFailure(deps, row, classificationOf(rowErrors), now, result);
    return;
  }
  // r5（I5）：形状合法且 runtimeRowErrors 为空 → invalid_definition 明确通过，清该键。
  outputPrecheckClear(`${row.id}:invalid_definition`);
  if (!canAttempt(deps, row, now, result)) return;
  beginAttempt(row, now);
  let plan: DeliveryPlan | null = null;
  try {
    const builder = deps.buildPostmortem ?? buildPostmortemDraft;
    const build = builder(deps.db, eventId, row.title, now);
    plan = await finishPostmortem(deps, row, build, now);
  } catch (error) {
    failOutput(deps, row, 'internal_error', now, error instanceof Error ? error.name : 'Error');
  } finally {
    endAttempt(row);
  }
  if (plan) {
    result.generated += 1;
    await deliverPlan(deps, plan);
  } else {
    result.failed += 1;
  }
}

/** 一次评估：遍历启用产出并逐行隔离（同步段不放在触发器评估内）。 */
export async function evaluateOutputs(deps: OutputEngineDeps): Promise<OutputEngineResult> {
  const result: OutputEngineResult = { generated: 0, failed: 0, skipped: 0 };
  if (deps.enabledByEnv === false) return result;
  const now = deps.clock();
  const engineOn = isOutputSchedulerEnabled(deps.db);
  const rows = listEnabledRows(deps.db);
  // r5（R-01）：按启用行快照清理已停用 / 删除行的预检键（内存上界 = 启用行数 × 3）。
  outputPrecheckRetainRows(new Set(rows.map((row) => row.id)));
  for (const row of rows) {
    try {
      if (row.type === 'widget') continue;
      if (row.type === 'report') await handleReport(deps, row, now, engineOn, result);
      else if (row.type === 'postmortem') await handlePostmortem(deps, row, now, engineOn, result);
    } catch (error) {
      result.failed += 1;
      deps.warn('产出评估行异常（已隔离）', {
        outputId: row.id,
        errorName: error instanceof Error ? error.name : 'Error',
      });
    }
  }
  return result;
}

/** 事件驱动入口：仅处理关联该事件的启用复盘行（与周期兜底共用同一生成器与仲裁）。 */
export function evaluateOutputsForEvent(
  deps: OutputEngineDeps,
  eventId: number,
): Promise<OutputEngineResult> {
  return evaluateOutputs({ ...deps, focusEventId: eventId });
}

export { DAY_MS_ENGINE as DAY_MS } from './engine-common.js';
