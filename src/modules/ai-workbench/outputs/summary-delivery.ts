/*
 * 报表 / 复盘摘要投递（Phase 3 批次 2，R7 / R11 / AC-05）：
 * - 复用既有定向投递链（组合根注入 deliverTriggerOnce → deliverOnceWithDeps 单次尝试），
 *   重试经 triggers/notify.ts 的 deliverWithRetry（最多 3 次、retryable 判定，attempts 真实计数）；
 * - 正文为 ≤1000 字符摘要：标题行 + 3–6 个关键数字 + 最多 3 条异常项 + 可选深链；每段先
 *   sanitizeNotifySegment 再 escapeLarkMd，预算按转义后长度计算，深链最后追加不参与转义、
 *   不被截断（沿触发器通知预算做法）；复用 notify-body 原语，不修改共享通知层；
 * - 独立队列闸门（不占触发器通知队列；满时每渠道记跳过 queue_full、attempts=0、不排队）；
 * - 投递前复核：渠道投递前重读产出行与总开关（输出停用 / 删除 / 总开关关闭 → output_disabled）；
 * - 每渠道恰一条审计（success → delivered；失败 / 跳过 → deliver_failed），审计失败只告警；
 * - 错误类别白名单收窄（未知一律 delivery_failed），不写触发器投递记录表，不出站客户端。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { normalizePublicBaseUrl } from '../../../infra/public-url.js';
import {
  NOTIFY_BODY_MAX_CHARS,
  escapeLarkMd,
  deliverWithRetry,
  sanitizeNotifySegment,
} from '../triggers/notify.js';
import {
  OUTPUT_AUDIT_ACTIONS,
  outputDeliveredAuditDetail,
  outputDeliverFailedAuditDetail,
} from './audit.js';
import { hasSensitiveStyle } from './safe-text.js';

export const OUTPUT_NOTIFY_EVENT_TYPE = 'ai_output_digest';
export const OUTPUT_NOTIFY_QUEUE_LIMIT = 20;

const ALLOWED_ERROR_KINDS: ReadonlySet<string> = new Set([
  'channel_missing',
  'timeout',
  'dns',
  'tls',
  'connect',
  'redirects',
  'too_large',
  'blocked_private',
  'invalid_url',
  'invalid_response',
  'auth',
  'smtp',
  'secret_unavailable',
  'http_4xx',
  'http_5xx',
  'queue_full',
  'output_disabled',
  'delivery_failed',
]);

export function normalizeDeliveryErrorKind(kind: unknown): string {
  const text = String(kind ?? '');
  return ALLOWED_ERROR_KINDS.has(text) ? text : 'delivery_failed';
}

const SUMMARY_RESIDUE_PLACEHOLDER = '（内容含疑似敏感信息，已省略）';

/** 摘要标题：`{标题} · 日报（昨日）` / `复盘取证草稿 · {标题}`，脱敏后 ≤200 字符。 */
export function outputDeliveryTitle(rawTitle: string): string {
  const clean = sanitizeNotifySegment(rawTitle);
  return (hasSensitiveStyle(clean) ? SUMMARY_RESIDUE_PLACEHOLDER : clean).slice(0, 200);
}

/** 深链段（最后追加、不转义、不截断）：deepLink 关 → 不附；基址未配置 → 文字指引。 */
export function buildOutputDeepLink(
  db: PlatformDatabase,
  outputId: number,
  deepLink: boolean,
): string {
  if (!deepLink) return '';
  const row = db.prepare("SELECT value FROM settings WHERE key = 'public_base_url'").get() as
    { value: unknown } | undefined;
  const normalized = row?.value ? normalizePublicBaseUrl(String(row.value)) : null;
  if (!normalized) return '\n（站点基址未配置，请在站点设置中配置后查看完整报告）';
  const base = normalized.replace(/\/+$/, '');
  return `\n[查看完整报告](${base}/#/ai?output=${outputId})`;
}

function escapedSegment(raw: string): string {
  const clean = sanitizeNotifySegment(raw);
  if (hasSensitiveStyle(clean)) return SUMMARY_RESIDUE_PLACEHOLDER;
  return escapeLarkMd(clean);
}

/** 组装摘要正文：每段独立脱敏 + lark_md 转义；预算按转义后长度，深链完整保留。 */
export function buildOutputSummaryBody(input: {
  db: PlatformDatabase;
  outputId: number;
  heading: string;
  keyLines: readonly string[];
  anomalyLines: readonly string[];
  deepLink: boolean;
}): { plainTitle: string; body: string } {
  const heading = escapedSegment(input.heading);
  const keyLines = input.keyLines.map((line) => `- ${escapedSegment(line)}`);
  const anomalyLines = input.anomalyLines
    .slice(0, 3)
    .map((line) => `- ${escapedSegment(`异常：${line}`)}`);
  const links = buildOutputDeepLink(input.db, input.outputId, input.deepLink);
  const combined = [
    heading,
    ...keyLines.slice(0, 6),
    ...(anomalyLines.length ? ['', ...anomalyLines] : []),
  ].join('\n');
  if (links.length >= NOTIFY_BODY_MAX_CHARS - 200) {
    return { plainTitle: input.heading, body: links.trimStart() };
  }
  const budget = NOTIFY_BODY_MAX_CHARS - links.length;
  return {
    plainTitle: input.heading,
    body: `${combined.slice(0, budget)}${links}`,
  };
}

export interface OutputDeliveryDeps {
  db: PlatformDatabase;
  clock: () => number;
  warn: (message: string, fields?: Record<string, unknown>) => void;
  audit?: { write(entry: Record<string, unknown>): unknown };
  /** 单渠道单次尝试（组合根注入 deliverOnceWithDeps 定向投递 seam；内部完成渠道解密）。 */
  deliverToChannel: (input: {
    channelId: number;
    title: string;
    body: string;
    eventType: string;
    dedupeKey: string;
  }) =>
    | { ok: boolean; retryable: boolean; errorKind: string }
    | Promise<{ ok: boolean; retryable: boolean; errorKind: string }>;
  /** 投递前复核（默认 true；引擎传入「行仍启用且存在 + 总开关开启」）。 */
  canDeliver?: (outputId: number) => boolean;
}

export interface OutputDeliveryInput {
  outputId: number;
  title: string;
  type: 'report' | 'postmortem';
  /** 已脱敏标题（≤200 字符）。 */
  deliveryTitle: string;
  body: string;
  /** 渠道编号列表（来自生成时固定的 delivery 快照）。 */
  channelIds: readonly number[];
  /** 去重键前缀（产出 + 本次生成时刻）。 */
  dedupeKeyBase: string;
}

export interface OutputDeliveryResult {
  delivered: number;
  failed: number;
  skipped: number;
}

let outputInFlightGroups = 0;

export function hasOutputNotifyQueueSlot(): boolean {
  return outputInFlightGroups < OUTPUT_NOTIFY_QUEUE_LIMIT;
}

/** 测试隔离：清空进程内队列计数（与 resetOutputEngineState 配套）。 */
export function resetOutputDeliveryStateForTest(): void {
  outputInFlightGroups = 0;
}

/** 测试缝：直接设置当前占用的投递组数（模拟队列满；仅测试使用）。 */
export function setOutputInFlightForTest(count: number): void {
  outputInFlightGroups = Math.max(0, Math.floor(count));
}

function writeAudit(
  deps: OutputDeliveryDeps,
  action: string,
  detail: Record<string, unknown>,
  outputId: number,
  title: string,
): void {
  try {
    deps.audit?.write({
      action,
      targetType: 'ai_workbench_output',
      targetId: outputId,
      targetName: title,
      detail,
      username: 'system',
    });
  } catch {
    deps.warn('ai.output 投递审计写入失败（投递结果保留）', {
      outputId,
      action: action.replace('ai.output.', ''),
    });
  }
}

function recordFailed(
  deps: OutputDeliveryDeps,
  input: OutputDeliveryInput,
  channelId: number,
  attempts: number,
  errorKind: string,
): void {
  const kind = normalizeDeliveryErrorKind(errorKind);
  writeAudit(
    deps,
    OUTPUT_AUDIT_ACTIONS.deliverFailed,
    outputDeliverFailedAuditDetail({
      outputId: input.outputId,
      title: input.title,
      type: input.type,
      channelId,
      attempts,
      errorKind: kind,
    }),
    input.outputId,
    input.title,
  );
}

function recordQueueFull(
  deps: OutputDeliveryDeps,
  input: OutputDeliveryInput,
  result: OutputDeliveryResult,
): void {
  for (const channelId of input.channelIds) {
    recordFailed(deps, input, channelId, 0, 'queue_full');
    result.skipped += 1;
  }
  deps.warn('产出摘要投递队列已满（跳过记 queue_full）', {
    outputId: input.outputId,
    channels: input.channelIds.length,
  });
}

async function deliverOneChannel(
  deps: OutputDeliveryDeps,
  input: OutputDeliveryInput,
  channelId: number,
  result: OutputDeliveryResult,
): Promise<void> {
  if (deps.canDeliver && !deps.canDeliver(input.outputId)) {
    recordFailed(deps, input, channelId, 0, 'output_disabled');
    result.failed += 1;
    return;
  }
  const delivered = await deliverWithRetry(
    { db: deps.db, clock: deps.clock, warn: deps.warn, deliverToChannel: deps.deliverToChannel },
    {
      channelId,
      title: input.deliveryTitle,
      body: input.body,
      eventType: OUTPUT_NOTIFY_EVENT_TYPE,
      dedupeKey: `${input.dedupeKeyBase}:${channelId}`,
    },
  );
  if (delivered.ok) {
    writeAudit(
      deps,
      OUTPUT_AUDIT_ACTIONS.delivered,
      outputDeliveredAuditDetail({
        outputId: input.outputId,
        title: input.title,
        type: input.type,
        channelId,
        attempts: delivered.attempts,
      }),
      input.outputId,
      input.title,
    );
    result.delivered += 1;
    return;
  }
  const kind = normalizeDeliveryErrorKind(delivered.errorKind);
  recordFailed(deps, input, channelId, delivered.attempts, kind);
  result.failed += 1;
  deps.warn('产出摘要投递失败（已记录）', {
    outputId: input.outputId,
    channelId,
    errorKind: kind,
    attempts: delivered.attempts,
  });
}

/** 渠道摘要投递：每渠道恰一组；任何渠道失败不回滚正文、不影响其他渠道。 */
export async function deliverOutputSummary(
  deps: OutputDeliveryDeps,
  input: OutputDeliveryInput,
): Promise<OutputDeliveryResult> {
  const result: OutputDeliveryResult = { delivered: 0, failed: 0, skipped: 0 };
  if (input.channelIds.length === 0) return result;
  if (!hasOutputNotifyQueueSlot()) {
    recordQueueFull(deps, input, result);
    return result;
  }
  outputInFlightGroups += 1;
  try {
    for (const channelId of input.channelIds) {
      await deliverOneChannel(deps, input, channelId, result);
    }
  } finally {
    outputInFlightGroups -= 1;
  }
  return result;
}
