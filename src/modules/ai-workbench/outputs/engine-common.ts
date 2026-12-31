/*
 * 产出执行引擎共享组件（Phase 3 批次 2）：依赖/行类型、审计与失败记录、运行时校验、
 * 条件写入、内容上限与整篇复扫、摘要投递计划、投递前复核。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { OUTPUT_CONTENT_MAX_BYTES, OUTPUT_NUMERIC_ID_MAX } from './constants.js';
import {
  OUTPUT_AUDIT_ACTIONS,
  OUTPUT_FAILURE_KINDS,
  outputGenerateFailedAuditDetail,
  outputGeneratedAuditDetail,
  type OutputFailureKind,
} from './audit.js';
import { outputBusinessOfRow, outputEventExists, parseDeliveryIds } from './gate.js';
import { assertOutputFidelity, validateOutputBody } from './validate.js';
import { wholeContentUnsafe } from './safe-text.js';
import {
  buildOutputSummaryBody,
  deliverOutputSummary,
  outputDeliveryTitle,
} from './summary-delivery.js';
import { isOutputSchedulerEnabled, outputWarnOnce } from './engine-state.js';
import { gatherReportContext, type ReportContext } from './report-data.js';
import { renderReportContent } from './report-render.js';
import { renderReportSummaryLines } from './report-summary.js';
import type { OutputType } from './constants.js';
import type { PostmortemBuildResult } from './postmortem.js';

export interface OutputEngineDeps {
  db: PlatformDatabase;
  clock: () => number;
  warn: (message: string, fields?: Record<string, unknown>) => void;
  audit?: { write(entry: Record<string, unknown>): unknown };
  /** 组合根注入的定向投递 seam（deliverOnceWithDeps）；未注入则渠道记失败 delivery_failed。 */
  deliverToChannel?: (input: {
    channelId: number;
    title: string;
    body: string;
    eventType: string;
    dedupeKey: string;
  }) =>
    | { ok: boolean; retryable: boolean; errorKind: string }
    | Promise<{ ok: boolean; retryable: boolean; errorKind: string }>;
  /** 环境变量关闭（与触发器同一开关）；false 时不生成不投递。 */
  enabledByEnv?: boolean;
  /** 启动未就绪 / 收敛期间（与触发器运行闸门同款）。 */
  convergenceDirty?: () => boolean;
  /** 事件驱动聚焦：只处理关联该事件的复盘行（报表与本参数互斥）。 */
  focusEventId?: number;
  /** 测试注入缝：生成后写库前（模拟生成期间停用/删除/修改），以及内容覆写（演练超限/复扫失败）。 */
  hooks?: {
    afterGenerate?: (row: { id: number; type: string }) => void | Promise<void>;
    overrideContent?: (
      content: string,
      row: { id: number; type: string },
    ) => string | Promise<string>;
  };
  /** 测试注入缝（仅类型层可选，生产装配不注入）：复盘草稿构建器，用于触达同步不可达的 failureKind 分支。 */
  buildPostmortem?: (
    db: PlatformDatabase,
    eventId: number,
    title: string,
    now: number,
  ) => PostmortemBuildResult;
}

export interface EngineRow {
  id: number;
  type: string;
  title: string;
  definition: string;
  schedule: string | null;
  delivery: string;
  last_generated_at: number | null;
  content_empty: number;
}

export interface OutputEngineResult {
  generated: number;
  failed: number;
  skipped: number;
}

export interface DeliveryPlan {
  outputId: number;
  rowTitle: string;
  type: 'report' | 'postmortem';
  heading: string;
  keyLines: string[];
  anomalyLines: string[];
  channelIds: number[];
  deepLink: boolean;
  dedupeKeyBase: string;
}

export function listEnabledRows(db: PlatformDatabase): EngineRow[] {
  return db
    .prepare(
      `SELECT id, type, title, definition, schedule, delivery, last_generated_at,
              CASE WHEN content IS NULL OR length(content) = 0 THEN 1 ELSE 0 END AS content_empty
         FROM ai_workbench_outputs WHERE enabled = 1 ORDER BY id ASC`,
    )
    .all() as unknown as EngineRow[];
}

export function parseJsonObject(text: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function writeAudit(
  deps: OutputEngineDeps,
  action: string,
  detail: Record<string, unknown>,
  outputId: number,
  title: string,
): boolean {
  // deps.audit 未装配：本进程不再补写（视为已处理，不进入逐评估重试循环，R-02(c)）。
  if (!deps.audit) return true;
  try {
    const result = deps.audit.write({
      action,
      targetType: 'ai_workbench_output',
      targetId: outputId,
      targetName: title,
      detail,
      username: 'system',
    });
    // 写入器返回 false 表示数据库写入失败（审计叶子返回成败）；其余（void/true）视为成功。
    return result !== false;
  } catch {
    deps.warn('ai.output 审计写入失败（业务结果保留）', {
      outputId,
      action: action.replace('ai.output.', ''),
    });
    return false;
  }
}

export function failOutput(
  deps: OutputEngineDeps,
  row: EngineRow,
  failureKind: OutputFailureKind,
  now: number,
  errorName?: string,
): void {
  // 真实生成尝试失败：每次恰 1 条 generate_failed 审计 + 告警（01 §4.11 / AC-13-2；
  // 失败尝试本身受单产出日上限与全局日上限约束，每日有界）。行级预检失败不在此路径，
  // 由 engine.ts:skipRowPrecheck 按「每进程启动至多一次」记录。
  void now;
  deps.warn('产出生成失败', {
    outputId: row.id,
    failureKind,
    ...(errorName ? { errorName } : {}),
  });
  writeAudit(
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
}

/** r6：封闭枚举校验后透传 build.failureKind；未知 / 非字符串一律 internal_error。 */
export function failureKindOfBuild(kind: string | undefined): OutputFailureKind {
  return typeof kind === 'string' && (OUTPUT_FAILURE_KINDS as readonly string[]).includes(kind)
    ? (kind as OutputFailureKind)
    : 'internal_error';
}

/** t1：sourceEventId 形状严格校验（安全整数、≥ 1、≤ 12 位，与契约 {id} pattern 对齐）。 */
export function isOutputSourceEventId(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 1 &&
    value <= OUTPUT_NUMERIC_ID_MAX
  );
}

export function runtimeRowErrors(db: PlatformDatabase, row: EngineRow): string[] {
  const business = outputBusinessOfRow({
    id: row.id,
    type: row.type,
    title: row.title,
    definition: row.definition,
    schedule: row.schedule,
    delivery: row.delivery,
    enabled: 1,
    last_generated_at: row.last_generated_at,
    created_by: null,
    created_at: 0,
    updated_at: 0,
  });
  const rawBody = { ...business };
  delete rawBody.type;
  const result = validateOutputBody(
    business,
    { titleTaken: () => false, eventExists: (id) => outputEventExists(db, id) },
    {
      mode: 'update',
      existingType: row.type as OutputType,
      existingId: row.id,
      rawBody,
    },
  );
  const errors = result.ok ? [] : (result.errors ?? ['校验未通过']);
  const fidelity = assertOutputFidelity(business);
  return [...errors, ...fidelity];
}

export function classificationOf(
  errors: readonly string[],
): 'invalid_definition' | 'event_missing' {
  return errors.some((message) => message.includes('关联事件不存在'))
    ? 'event_missing'
    : 'invalid_definition';
}

/** 限额与闸门判定（独立预算；不读写触发器状态）。返回 false = 本次丢弃（不排队、不补跑）。 */
export function writeGenerated(
  db: PlatformDatabase,
  row: EngineRow,
  content: string,
  now: number,
): boolean {
  const info = db
    .prepare(
      'UPDATE ai_workbench_outputs SET content = ?, last_generated_at = ? WHERE id = ? AND enabled = 1',
    )
    .run(content, now, row.id);
  return Number(info.changes) === 1;
}

export function contentProblem(content: string): OutputFailureKind | null {
  if (Buffer.byteLength(content, 'utf8') > OUTPUT_CONTENT_MAX_BYTES) return 'content_too_large';
  if (wholeContentUnsafe(content)) return 'content_unsafe';
  return null;
}

export async function deliverPlan(deps: OutputEngineDeps, plan: DeliveryPlan): Promise<void> {
  if (plan.channelIds.length === 0) return;
  const db = deps.db;
  const deliverToChannel =
    deps.deliverToChannel ??
    (() => ({ ok: false, retryable: false, errorKind: 'delivery_failed' }));
  const body = buildOutputSummaryBody({
    db,
    outputId: plan.outputId,
    heading: plan.heading,
    keyLines: plan.keyLines,
    anomalyLines: plan.anomalyLines,
    deepLink: plan.deepLink,
  });
  await deliverOutputSummary(
    {
      db,
      clock: deps.clock,
      warn: deps.warn,
      audit: deps.audit,
      deliverToChannel,
      canDeliver: (id) => outputDeliverable(db, id),
    },
    {
      outputId: plan.outputId,
      title: plan.rowTitle,
      type: plan.type,
      deliveryTitle: outputDeliveryTitle(plan.heading),
      body: body.body,
      channelIds: plan.channelIds,
      dedupeKeyBase: plan.dedupeKeyBase,
    },
  );
}

/** 投递前复核（R5-4）：行仍存在且启用 + 总开关开启。 */
export function outputDeliverable(db: PlatformDatabase, id: number): boolean {
  const row = db.prepare('SELECT enabled FROM ai_workbench_outputs WHERE id = ?').get(id) as
    { enabled: unknown } | undefined;
  return Boolean(row) && Number(row?.enabled) === 1 && isOutputSchedulerEnabled(db);
}

export async function generateReport(
  deps: OutputEngineDeps,
  row: EngineRow,
  now: number,
): Promise<DeliveryPlan | null> {
  const definition = parseJsonObject(row.definition);
  const kind = definition.reportKind as ReportContext['kind'];
  const period = definition.period as ReportContext['period'];
  const ctx = gatherReportContext(deps.db, kind, period, now);
  let content = renderReportContent({ ...ctx, title: row.title });
  if (deps.hooks?.overrideContent) {
    content = await deps.hooks.overrideContent(content, { id: row.id, type: row.type });
  }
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
      source: 'schedule',
      bytes: Buffer.byteLength(content, 'utf8'),
      windowStart: ctx.window.startMs,
      windowEnd: ctx.window.endMs,
    }),
    row.id,
    row.title,
  );
  const delivery = parseDeliveryIds(row.delivery);
  const summary = renderReportSummaryLines(ctx);
  return {
    outputId: row.id,
    rowTitle: row.title,
    type: 'report',
    heading: `${row.title} · ${ctx.window.label}`,
    keyLines: summary.keyLines.map((line) => line.slice(0, 120)),
    anomalyLines: summary.anomalyLines,
    channelIds: delivery.channelIds,
    deepLink: delivery.deepLink === true,
    dedupeKeyBase: `output:${row.id}:${now}`,
  };
}

export const DAY_MS_ENGINE = 24 * 60 * 60_000;
