/*
 * 会话 / 消息 / 运行行保留清理（Phase 1 批次 4，T21-01..T21-05）。
 * 批次 3 已落地提案与运行事件清理（proposal-admin，不改）；本文件只补三类行：
 * - 起算时间（取舍 6）：运行取 COALESCE(finished_at, created_at)——runs 表无 updated_at 列，
 *   终态运行均带 finished_at，回落仅覆盖异常行；会话取 last_message_at（建会话时初始化、
 *   每次写消息刷新，即「最近活动时间」；updated_at 只由软删写入，不反映活动）；
 *   软删会话（deleted_at 非空）立即纳入，不等保留期。
 * - 只删到期且终态：运行 status ∈ 终态四值（completed/failed/aborted/budget_exceeded）；
 *   未决/执行中提案与运行中的运行零变化；审计日志、用量计数、知识块不在范围。
 * - 并发安全（T21-03）：选择与删除同一同步段（SQLite 同步驱动，全链路无 await），
 *   删除语句自身重申同一谓词（id IN (SELECT … WHERE 同谓词 … LIMIT ?)），单语句原子；
 *   顺序为提案 → 事件 → 运行 → 消息 → 会话；运行删除带 NOT EXISTS 提案子查询
 *   （提案 run 外键 RESTRICT：提案未随批次 3 清完的运行留待下一轮，不报约束错）；
 *   删会话前先显式按谓词删消息（消息会话外键 CASCADE，显式删除为断言语义）。
 * - 保留期钳制（T21-01）：沿用 settings 解析（7–365 整数、默认 90），非法值回落默认，
 *   绝不解释为 0；批量上限由调用方传入并钳制。
 * 不打印任何正文与 id 清单；条数汇总由调用方写审计。
 */
import type { PlatformDatabase, SqlValue } from '../../../types/db.js';
import { TERMINAL_STATUSES } from './constants.js';
import {
  AI_WORKBENCH_RETENTION_DAYS_DEFAULT,
  AI_WORKBENCH_RETENTION_DAYS_MAX,
  AI_WORKBENCH_RETENTION_DAYS_MIN,
} from '../../settings/core/constants.js';
import { parseRetentionValue } from '../../settings/core/parse.js';

const DAY_MS = 86_400_000;
/** 单类单轮删除上限的硬顶：调用方传更大值也按此截断（T21-03 批量上限）。 */
export const RETENTION_BATCH_LIMIT_MAX = 2000;
const RETENTION_BATCH_LIMIT_FLOOR = 1;

/** 统一入口各类条数汇总（审计 detail 只记本结构的数值键，不记内容）。 */
export interface WorkbenchRetentionCounts {
  /** 到期未决提案自动取消数（批次 3 autoCancelExpired）。 */
  cancelled: number;
  /** 到期终态提案删除数（批次 3 cleanExpiredProposals）。 */
  proposals: number;
  /** 到期运行事件删除数（批次 3 cleanExpiredRunEvents）。 */
  events: number;
  /** 到期终态运行行删除数（本文件）。 */
  runs: number;
  /** 到期/软删会话的消息删除数（本文件）。 */
  messages: number;
  /** 到期与软删会话行删除数（本文件）。 */
  conversations: number;
}

/** 批次 3 提案清理端口（ProposalApprovalActions 的清理三函数视图；调用方注入，不改 proposal-admin）。 */
export interface RetentionAdminPort {
  autoCancelExpired(maxAgeMs: number): number;
  cleanExpiredProposals(maxAgeMs: number, batchLimit: number): { proposals: number };
  cleanExpiredRunEvents(maxAgeMs: number, batchLimit: number): { events: number };
}

export interface CleanRetentionInput {
  /** 保留天数（settings 键读出的值；入口再次钳制，非法回落默认 90）。 */
  retentionDays: number;
  /** 单类单轮删除上限（调用方传入）。 */
  batchLimit: number;
  /** 清理轮的当前时间（毫秒）。 */
  now: number;
  /** 批次 3 提案/事件清理端口；未注入时前三类计 0（仅行清理，仍安全）。 */
  admin?: RetentionAdminPort;
}

/** 保留期入口钳制（T21-01）：与 settings 读取同一解析与边界常量，非法值回落默认。 */
export function clampRetentionDays(raw: unknown): number {
  return (
    parseRetentionValue(raw, AI_WORKBENCH_RETENTION_DAYS_MIN, AI_WORKBENCH_RETENTION_DAYS_MAX) ??
    AI_WORKBENCH_RETENTION_DAYS_DEFAULT
  );
}

/** 批量上限钳制：非正整数回落 1，超出硬顶截断。 */
export function clampRetentionBatchLimit(raw: unknown): number {
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < RETENTION_BATCH_LIMIT_FLOOR)
    return RETENTION_BATCH_LIMIT_FLOOR;
  return Math.min(value, RETENTION_BATCH_LIMIT_MAX);
}

const TERMINAL_PLACEHOLDERS = TERMINAL_STATUSES.map(() => '?').join(',');

/**
 * 运行删除谓词（纯函数，供单测）：到期（起算 finished_at，缺则 created_at）且终态，
 * 且无提案仍引用（run 外键 RESTRICT 前置检查，T21-03）。占位符顺序：终态 4 值 → cutoff。
 */
export function expiredRunPredicate(cutoff: number): { whereSql: string; params: SqlValue[] } {
  return {
    whereSql: `status IN (${TERMINAL_PLACEHOLDERS})
       AND COALESCE(finished_at, created_at) < ?
       AND NOT EXISTS (
         SELECT 1 FROM ai_workbench_proposals p WHERE p.run_id = ai_workbench_runs.id
       )`,
    params: [...TERMINAL_STATUSES, cutoff],
  };
}

/** 会话删除谓词（纯函数）：软删立即纳入；其余按最近活动（last_message_at）到期。 */
export function expiredConversationPredicate(cutoff: number): {
  whereSql: string;
  params: SqlValue[];
} {
  return { whereSql: 'deleted_at IS NOT NULL OR last_message_at < ?', params: [cutoff] };
}

/** 消息删除谓词（纯函数）：所属会话已到期或软删（会话粒度整条清理，不按消息时间截断历史）。 */
export function expiredMessagePredicate(cutoff: number): { whereSql: string; params: SqlValue[] } {
  return {
    whereSql: `conversation_id IN (
         SELECT id FROM ai_workbench_conversations WHERE deleted_at IS NOT NULL OR last_message_at < ?
       )`,
    params: [cutoff],
  };
}

/** 单类批量删除：删除语句重申同一谓词；返回本轮删除行数。 */
function deleteBatch(
  db: PlatformDatabase,
  table: string,
  predicate: { whereSql: string; params: SqlValue[] },
  batchLimit: number,
): number {
  const info = db
    .prepare(
      `DELETE FROM ${table}
        WHERE id IN (SELECT id FROM ${table} WHERE ${predicate.whereSql} ORDER BY id LIMIT ?)`,
    )
    .run(...predicate.params, batchLimit);
  return Number(info.changes) || 0;
}

/**
 * 行清理（会话 / 消息 / 运行行）：顺序运行 → 消息 → 会话（提案与事件由统一入口先行调用）。
 * 全同步、无 await；每条删除自持谓词与批量上限。
 */
export function cleanAiWorkbenchRows(
  db: PlatformDatabase,
  input: { retentionDays: number; batchLimit: number; now: number },
): { runs: number; messages: number; conversations: number } {
  const days = clampRetentionDays(input.retentionDays);
  const batchLimit = clampRetentionBatchLimit(input.batchLimit);
  const cutoff = input.now - days * DAY_MS;
  const runs = deleteBatch(db, 'ai_workbench_runs', expiredRunPredicate(cutoff), batchLimit);
  const messages = deleteBatch(
    db,
    'ai_workbench_messages',
    expiredMessagePredicate(cutoff),
    batchLimit,
  );
  const conversations = deleteBatch(
    db,
    'ai_workbench_conversations',
    expiredConversationPredicate(cutoff),
    batchLimit,
  );
  return { runs, messages, conversations };
}

/**
 * 统一清理入口（调度任务调用）：到期未决自动取消 → 终态提案 → 运行事件 → 运行 → 消息 → 会话。
 * 前三步调用批次 3 既有函数（admin 注入，语义与行为不回归）；全同步段，无等待窗口。
 */
export function cleanAiWorkbenchRetention(
  db: PlatformDatabase,
  input: CleanRetentionInput,
): WorkbenchRetentionCounts {
  const days = clampRetentionDays(input.retentionDays);
  const maxAgeMs = days * DAY_MS;
  const batchLimit = clampRetentionBatchLimit(input.batchLimit);
  const admin = input.admin;
  const cancelled = admin ? admin.autoCancelExpired(maxAgeMs) : 0;
  const proposals = admin ? admin.cleanExpiredProposals(maxAgeMs, batchLimit).proposals : 0;
  const events = admin ? admin.cleanExpiredRunEvents(maxAgeMs, batchLimit).events : 0;
  const rows = cleanAiWorkbenchRows(db, {
    retentionDays: days,
    batchLimit,
    now: input.now,
  });
  return { cancelled, proposals, events, ...rows };
}
