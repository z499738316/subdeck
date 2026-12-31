/*
 * 用户反馈查询（Phase 4 批 5，01 §4.6 / R-73…R-83）：
 * 目标读取、创建后回读、列表 SQL 与 summary 聚合；不审计、不发通知、不调用模型。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { cleanFeedbackField } from '../export/export-clean.js';
import {
  feedbackItemOf,
  parseStoredFeedback,
  type FeedbackItem,
  type FeedbackListResult,
  type FeedbackSummary,
  type ListRow,
  type StoredFeedback,
  type TargetRow,
} from './feedback-model.js';

function readConversationTitle(database: PlatformDatabase, conversationId: number): string {
  const row = database
    .prepare('SELECT title FROM ai_workbench_conversations WHERE id = ?')
    .get(conversationId) as { title?: unknown } | undefined;
  return row && typeof row.title === 'string' ? row.title : '';
}

export function createdItemOf(
  db: PlatformDatabase,
  target: TargetRow,
  messageId: number,
  stored: StoredFeedback,
): FeedbackItem {
  const prevQuestionRow = db
    .prepare(
      `SELECT content FROM ai_workbench_messages
        WHERE conversation_id = ? AND role = 'user' AND id < ?
        ORDER BY id DESC LIMIT 1`,
    )
    .get(target.conversation_id, messageId) as { content?: unknown } | undefined;
  return feedbackItemOf(
    {
      messageId: Number(target.id),
      conversationId: Number(target.conversation_id),
      conversationTitle: readConversationTitle(db, Number(target.conversation_id)),
      questionContent:
        prevQuestionRow && typeof prevQuestionRow.content === 'string'
          ? prevQuestionRow.content
          : null,
      answerContent: String(target.content ?? ''),
    },
    stored,
  );
}

function listRows(
  database: PlatformDatabase,
  filter: { rating?: string; agentId?: number; cursor?: number; limit: number },
): ListRow[] {
  const rating = filter.rating ?? null;
  const agentId = filter.agentId ?? null;
  const cursor = filter.cursor ?? null;
  return database
    .prepare(
      `SELECT m.id AS message_id, m.conversation_id, c.title AS conversation_title,
              m.run_id, m.role, m.content, m.meta,
              (SELECT content FROM ai_workbench_messages um
                WHERE um.conversation_id = m.conversation_id AND um.role = 'user'
                  AND um.id < m.id ORDER BY um.id DESC LIMIT 1) AS question_content
         FROM ai_workbench_messages m
         JOIN ai_workbench_conversations c ON c.id = m.conversation_id
        WHERE c.deleted_at IS NULL
          AND json_valid(m.meta) = 1
          AND json_type(m.meta, '$.feedback') = 'object'
          AND (? IS NULL OR json_extract(m.meta, '$.feedback.rating') = ?)
          AND (? IS NULL OR json_extract(m.meta, '$.feedback.agentId') = ?)
          AND (? IS NULL OR m.id < ?)
        ORDER BY m.id DESC
        LIMIT ?`,
    )
    .all(
      rating,
      rating,
      agentId,
      agentId,
      cursor,
      cursor,
      filter.limit + 1,
    ) as unknown as ListRow[];
}

function summaryOf(db: PlatformDatabase): FeedbackSummary {
  const rows = db
    .prepare(
      `SELECT m.meta
         FROM ai_workbench_messages m
         JOIN ai_workbench_conversations c ON c.id = m.conversation_id
        WHERE c.deleted_at IS NULL
          AND json_valid(m.meta) = 1
          AND json_type(m.meta, '$.feedback') = 'object'`,
    )
    .all() as Array<{ meta: unknown }>;
  const totals = { up: 0, down: 0 };
  const roles = new Map<
    string,
    { agentId: number | null; agentName: string; up: number; down: number }
  >();
  const models = new Map<string, { model: string; up: number; down: number }>();
  for (const row of rows) {
    const fb = parseStoredFeedback(row.meta);
    if (!fb) continue;
    totals[fb.rating] += 1;
    const agentName = cleanFeedbackField(fb.agentName);
    const roleKey = `${fb.agentId === null ? 'null' : fb.agentId}\u0000${agentName}`;
    const roleEntry = roles.get(roleKey) ?? { agentId: fb.agentId, agentName, up: 0, down: 0 };
    roleEntry[fb.rating] += 1;
    roles.set(roleKey, roleEntry);
    const modelName = cleanFeedbackField(fb.model);
    const modelEntry = models.get(modelName) ?? { model: modelName, up: 0, down: 0 };
    modelEntry[fb.rating] += 1;
    models.set(modelName, modelEntry);
  }
  const sortCounts = <T extends { up: number; down: number }>(list: T[]) =>
    list.sort((a, b) => b.down - a.down || b.up - a.up);
  return {
    totals,
    byRole: sortCounts([...roles.values()]).slice(0, 20),
    byModel: sortCounts([...models.values()]).slice(0, 20),
  };
}

export function listFeedback(
  db: PlatformDatabase,
  filter: { rating?: string; agentId?: number; cursor?: number; limit: number },
): FeedbackListResult {
  const rows = listRows(db, filter);
  const page = rows.slice(0, filter.limit);
  const data: FeedbackItem[] = [];
  for (const row of page) {
    const fb = parseStoredFeedback(row.meta);
    if (!fb) continue;
    data.push(
      feedbackItemOf(
        {
          messageId: Number(row.message_id),
          conversationId: Number(row.conversation_id),
          conversationTitle: String(row.conversation_title ?? ''),
          questionContent: row.question_content,
          answerContent: String(row.content ?? ''),
        },
        fb,
      ),
    );
  }
  const nextCursor = rows.length > filter.limit ? Number(rows[filter.limit - 1].message_id) : null;
  return { data, nextCursor, summary: summaryOf(db) };
}
