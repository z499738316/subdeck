/*
 * 用户反馈服务（Phase 4 批 5，01 §4.6 / R-73…R-83）：
 * - 存储复用 ai_workbench_messages.meta.feedback（无迁移）；合并写只设置 feedback 键，
 *   其他键与键序保留；清除删键；随会话删除 / 保留清理自动消失；
 * - 目标校验：消息不存在或会话已删 → 404；非助手 / 澄清角色 → 422；运行中 → 422；
 *   运行行已被保留清理（run_id 悬空）视为非运行中，快照取空串 / null；
 * - 备注去首尾空白、≤500 码点、拒绝 C0（换行 / 制表除外）/ C1 / Cf / 双向字符与凭据样式；
 * - 读取列表按消息 id 倒序、游标 = 消息 id；summary 恒为全局；摘录走导出同一清洗函数，
 *   单项 hasSensitiveResidue 复扫命中替换为 ••••；不审计、不发通知、不调用模型、不改提示词。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import {
  FEEDBACK_MESSAGES,
  buildFeedbackRecord,
  failure,
  parseBodyInput,
  parseMetaObject,
  parseStoredFeedback,
  readTarget,
  validateTarget,
  type FeedbackClearResult,
  type FeedbackWriteResult,
} from './feedback-model.js';
import { createdItemOf, listFeedback } from './feedback-query.js';

export { FEEDBACK_MESSAGES, FEEDBACK_RATINGS, FEEDBACK_REASONS } from './feedback-model.js';
export type {
  FeedbackActor,
  FeedbackClearResult,
  FeedbackItem,
  FeedbackListResult,
  FeedbackSummary,
  FeedbackWriteResult,
} from './feedback-model.js';

function setFeedback(
  db: PlatformDatabase,
  now: () => number,
  messageId: number,
  input: unknown,
): FeedbackWriteResult {
  const target = readTarget(db, messageId);
  if (!target) return failure(404, 'not_found', FEEDBACK_MESSAGES.messageNotFound);
  const invalid = validateTarget(target);
  if (invalid) return invalid;
  const parsed = parseBodyInput(input);
  if (!parsed.ok) return failure(422, 'validation_failed', parsed.message);
  const existingMeta = parseMetaObject(target.meta);
  if (existingMeta === null) {
    return failure(422, 'validation_failed', FEEDBACK_MESSAGES.corruptMeta);
  }
  const feedback = buildFeedbackRecord(target, parsed.body, now());
  existingMeta.feedback = feedback;
  const serialized = JSON.stringify(existingMeta);
  const update = db
    .prepare('UPDATE ai_workbench_messages SET meta = ? WHERE id = ?')
    .run(serialized, messageId);
  if (Number((update as { changes?: number | bigint }).changes ?? 0) !== 1) {
    return failure(404, 'not_found', FEEDBACK_MESSAGES.messageNotFound);
  }
  const stored = parseStoredFeedback(serialized);
  if (!stored) return failure(422, 'validation_failed', FEEDBACK_MESSAGES.corruptMeta);
  return { ok: true, item: createdItemOf(db, target, messageId, stored) };
}

function clearFeedback(db: PlatformDatabase, messageId: number): FeedbackClearResult {
  const target = readTarget(db, messageId);
  if (!target) return failure(404, 'not_found', FEEDBACK_MESSAGES.messageNotFound);
  const meta = parseMetaObject(target.meta);
  if (meta === null) return { ok: true };
  if (!Object.hasOwn(meta, 'feedback')) return { ok: true };
  delete meta.feedback;
  db.prepare('UPDATE ai_workbench_messages SET meta = ? WHERE id = ?').run(
    JSON.stringify(meta),
    messageId,
  );
  return { ok: true };
}

export function createFeedbackService(deps: { db: PlatformDatabase; now?: () => number }) {
  const db = deps.db;
  const now = deps.now ?? Date.now;
  return {
    setFeedback: (messageId: number, input: unknown) => setFeedback(db, now, messageId, input),
    clearFeedback: (messageId: number) => clearFeedback(db, messageId),
    listFeedback: (filter: { rating?: string; agentId?: number; cursor?: number; limit: number }) =>
      listFeedback(db, filter),
  };
}

export type FeedbackService = ReturnType<typeof createFeedbackService>;
