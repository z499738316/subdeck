/*
 * 用户反馈模型与查询（Phase 4 批 5，01 §4.6 / R-73…R-83）：
 * 常量、meta.feedback 解析与写记录构造、目标校验、列表查询与汇总；
 * 清洗复用导出同一函数 cleanFeedbackField；不审计、不发通知、不调用模型。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { isPlainObject } from '../../../shared/object.js';
import { isInvisibleCodePoint } from '../../../shared/version-redaction.js';
import { cleanFeedbackField } from '../export/export-clean.js';
import { hasCredentialLike } from '../roles/role-validation.js';

export const FEEDBACK_RATINGS = ['up', 'down'] as const;
export const FEEDBACK_REASONS = [
  'inaccurate',
  'incomplete',
  'irrelevant',
  'too_slow',
  'unsafe',
  'tool_error',
  'other',
] as const;

export const FEEDBACK_MESSAGES = Object.freeze({
  messageNotFound: '消息不存在',
  onlyAssistant: '只能对助手回答提交反馈',
  running: '回答完成后才能反馈',
  reasonsOnlyDown: '原因码仅适用于点踩',
  reasonsInvalid: '原因码不合法',
  noteLength: '备注最多 500 个字符',
  noteChars: '备注包含不支持的字符',
  noteCredential: '备注不能包含密钥或令牌样式的内容',
  corruptMeta: '消息反馈数据损坏，无法更新',
});

export interface FeedbackActor {
  username: string;
  ip?: string;
  requestId?: string;
}

export interface FeedbackItem {
  messageId: number;
  conversationId: number;
  conversationTitle: string;
  runId: number | null;
  rating: 'up' | 'down';
  reasons: string[];
  note: string;
  createdAt: number;
  questionExcerpt: string;
  answerExcerpt: string;
  agent: { id: number | null; name: string };
  model: string;
}

export interface FeedbackSummary {
  totals: { up: number; down: number };
  byRole: Array<{ agentId: number | null; agentName: string; up: number; down: number }>;
  byModel: Array<{ model: string; up: number; down: number }>;
}

export type FeedbackWriteResult =
  { ok: true; item: FeedbackItem } | { ok: false; status: number; code: string; message: string };

export type FeedbackClearResult =
  { ok: true } | { ok: false; status: number; code: string; message: string };

export interface FeedbackListResult {
  data: FeedbackItem[];
  nextCursor: number | null;
  summary: FeedbackSummary;
}

export interface StoredFeedback {
  rating: 'up' | 'down';
  reasons: string[];
  note: string;
  at: number;
  runId: number | null;
  agentId: number | null;
  agentName: string;
  model: string;
}

export interface TargetRow {
  id: number;
  conversation_id: number;
  role: string;
  content: string;
  meta: string | null;
  run_id: number | null;
  run_pk: number | null;
  run_status: string | null;
  run_agent_id: number | null;
  run_model: string | null;
  run_agent_name: string | null;
}

export interface ListRow {
  message_id: number;
  conversation_id: number;
  conversation_title: string;
  run_id: number | null;
  role: string;
  content: string;
  meta: string;
  question_content: string | null;
}

export interface FeedbackBody {
  rating: 'up' | 'down';
  reasons: string[];
  note?: string;
}

export function failure(status: number, code: string, message: string) {
  return { ok: false as const, status, code, message };
}

export function parseStoredFeedback(metaText: unknown): StoredFeedback | null {
  if (typeof metaText !== 'string' || !metaText.trim()) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(metaText);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  const fb = parsed.feedback;
  if (!isPlainObject(fb)) return null;
  if (fb.rating !== 'up' && fb.rating !== 'down') return null;
  const reasons = Array.isArray(fb.reasons)
    ? fb.reasons.filter(
        (item): item is string =>
          typeof item === 'string' && (FEEDBACK_REASONS as readonly string[]).includes(item),
      )
    : [];
  return {
    rating: fb.rating,
    reasons,
    note: typeof fb.note === 'string' ? fb.note : '',
    at: typeof fb.at === 'number' && Number.isFinite(fb.at) ? fb.at : 0,
    runId: typeof fb.runId === 'number' ? fb.runId : null,
    agentId: typeof fb.agentId === 'number' ? fb.agentId : null,
    agentName: typeof fb.agentName === 'string' ? fb.agentName : '',
    model: typeof fb.model === 'string' ? fb.model : '',
  };
}

export function parseMetaObject(metaText: string | null): Record<string, unknown> | null {
  if (metaText === null || metaText === undefined || !String(metaText).trim()) return {};
  try {
    const parsed: unknown = JSON.parse(metaText);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function feedbackItemOf(
  base: {
    messageId: number;
    conversationId: number;
    conversationTitle: string;
    questionContent: string | null;
    answerContent: string;
  },
  fb: StoredFeedback,
): FeedbackItem {
  return {
    messageId: base.messageId,
    conversationId: base.conversationId,
    conversationTitle: cleanFeedbackField(base.conversationTitle),
    runId: fb.runId,
    rating: fb.rating,
    reasons: fb.reasons,
    note: cleanFeedbackField(fb.note),
    createdAt: fb.at,
    questionExcerpt: cleanFeedbackField(base.questionContent ?? '', 120),
    answerExcerpt: cleanFeedbackField(base.answerContent ?? '', 200),
    agent: { id: fb.agentId, name: cleanFeedbackField(fb.agentName) },
    model: cleanFeedbackField(fb.model),
  };
}

export function readTarget(db: PlatformDatabase, messageId: number): TargetRow | undefined {
  return db
    .prepare(
      `SELECT m.id, m.conversation_id, m.role, m.content, m.meta, m.run_id,
              r.id AS run_pk, r.status AS run_status, r.agent_id AS run_agent_id,
              r.model AS run_model, a.name AS run_agent_name
         FROM ai_workbench_messages m
         JOIN ai_workbench_conversations c ON c.id = m.conversation_id
         LEFT JOIN ai_workbench_runs r ON r.id = m.run_id
         LEFT JOIN ai_workbench_agents a ON a.id = r.agent_id
        WHERE m.id = ? AND c.deleted_at IS NULL`,
    )
    .get(messageId) as TargetRow | undefined;
}

export function validateTarget(
  target: TargetRow,
): { ok: false; status: number; code: string; message: string } | null {
  const role = String(target.role);
  if (role !== 'assistant' && role !== 'clarification') {
    return failure(422, 'validation_failed', FEEDBACK_MESSAGES.onlyAssistant);
  }
  if (target.run_pk !== null && target.run_pk !== undefined && target.run_status === 'running') {
    return failure(422, 'validation_failed', FEEDBACK_MESSAGES.running);
  }
  return null;
}

function validNoteCheck(
  raw: unknown,
): { ok: true; note?: string } | { ok: false; message: string } {
  if (raw === undefined) return { ok: true };
  if (typeof raw !== 'string') return { ok: false, message: FEEDBACK_MESSAGES.noteChars };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true };
  if (Array.from(trimmed).length > 500) return { ok: false, message: FEEDBACK_MESSAGES.noteLength };
  for (const ch of trimmed) {
    const code = ch.codePointAt(0) ?? 0;
    if (code === 0x0a || code === 0x09) continue;
    if (isInvisibleCodePoint(code)) return { ok: false, message: FEEDBACK_MESSAGES.noteChars };
  }
  if (hasCredentialLike(trimmed)) {
    return { ok: false, message: FEEDBACK_MESSAGES.noteCredential };
  }
  return { ok: true, note: trimmed };
}

function validReasonsCheck(raw: unknown): { ok: true; reasons: string[] } | { ok: false } {
  if (raw === undefined) return { ok: true, reasons: [] };
  if (!Array.isArray(raw) || raw.length > 7) return { ok: false };
  const seen = new Set<string>();
  const reasons: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !(FEEDBACK_REASONS as readonly string[]).includes(item)) {
      return { ok: false };
    }
    if (seen.has(item)) return { ok: false };
    seen.add(item);
    reasons.push(item);
  }
  return { ok: true, reasons };
}

export function parseBodyInput(
  input: unknown,
): { ok: true; body: FeedbackBody } | { ok: false; message: string } {
  if (!isPlainObject(input)) return { ok: false, message: '格式不正确' };
  const allowed = new Set(['rating', 'reasons', 'note']);
  if (Object.keys(input).some((key) => !allowed.has(key))) {
    return { ok: false, message: '不支持的字段' };
  }
  const rating = input.rating;
  if (rating !== 'up' && rating !== 'down') return { ok: false, message: '格式不正确' };
  if (rating === 'up' && input.reasons !== undefined) {
    return { ok: false, message: FEEDBACK_MESSAGES.reasonsOnlyDown };
  }
  const reasons = validReasonsCheck(input.reasons);
  if (!reasons.ok) return { ok: false, message: FEEDBACK_MESSAGES.reasonsInvalid };
  const note = validNoteCheck(input.note);
  if (!note.ok) return { ok: false, message: note.message };
  return {
    ok: true,
    body: {
      rating,
      reasons: rating === 'down' ? reasons.reasons : [],
      ...(note.note !== undefined ? { note: note.note } : {}),
    },
  };
}

export function buildFeedbackRecord(target: TargetRow, body: FeedbackBody, at: number) {
  const runExists = target.run_pk !== null && target.run_pk !== undefined;
  const runId = runExists
    ? Number(target.run_pk)
    : target.run_id === null
      ? null
      : Number(target.run_id);
  const agentId = runExists && target.run_agent_id !== null ? Number(target.run_agent_id) : null;
  const agentName =
    runExists && target.run_agent_id !== null && target.run_agent_name !== null
      ? String(target.run_agent_name)
      : '';
  const model = runExists && target.run_model !== null ? String(target.run_model) : '';
  return {
    rating: body.rating,
    ...(body.reasons.length > 0 ? { reasons: body.reasons } : {}),
    ...(body.note !== undefined ? { note: body.note } : {}),
    at,
    runId,
    agentId,
    agentName,
    model,
  };
}
