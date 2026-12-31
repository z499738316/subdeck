/*
 * 会话导出（Phase 4 批 5，01 §4.5 / R-58…R-71）：
 * - 读取列白名单（消息 id/run_id/role/content/meta/interrupted/created_at、运行
 *   id/agent_reason/status/model、角色 name）；不读运行 input/title/diagnosis / 事件 /
 *   工具调用 / 反馈 / 引用清单；
 * - 文档结构固定：头、元信息列表、逐条消息小节、助手运行摘要行、澄清候选名、text 围栏；
 * - 围栏外动态串走 cleanDynamicText；正文走 cleanExportText；成品 > 1 MiB → 413 不截断；
 *   整份复扫命中 → 422 不产出半截文件；
 * - 仅成功导出写审计（detail 仅 messageCount / bytes）；事务零业务写入。
 */
import { VERSION } from '../../../infra/config.js';
import type { PlatformDatabase } from '../../../types/db.js';
import type { AuditWriter } from '../runtime/store.js';
import { RUN_STATUS_LABELS } from '../runtime/views.js';
import { cleanDynamicText, cleanExportText, exportDocumentBlocked } from './export-clean.js';

export const CONVERSATION_EXPORT_AUDIT_ACTION = 'ai.conversation.exported';
export const CONVERSATION_EXPORT_MAX_BYTES = 1_048_576;
export const CONVERSATION_EXPORT_MESSAGES = Object.freeze({
  notFound: '会话不存在',
  tooLarge: '会话内容超过导出上限（1 MiB）',
  blocked: '导出内容未通过安全检查',
});

const ROLE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  user: '用户',
  assistant: '助手',
  clarification: '澄清',
  system_note: '系统提示',
});

interface ExportMessageRow {
  id: number;
  run_id: number | null;
  role: string;
  content: string;
  meta: string | null;
  interrupted: number;
  created_at: number;
  run_pk: number | null;
  run_agent_reason: string | null;
  run_status: string | null;
  run_model: string | null;
  run_agent_name: string | null;
}

export interface ConversationExportDocument {
  body: string;
  messageCount: number;
}

export interface ExportActor {
  username: string;
  ip?: string;
  requestId?: string;
}

export type ConversationExportResult =
  | { ok: true; filename: string; body: string; bytes: number }
  | { ok: false; status: number; code: string; message: string };

function isoOf(ms: unknown): string {
  const value = Number(ms);
  return new Date(Number.isFinite(value) ? value : 0).toISOString();
}

function readConversationRow(
  db: PlatformDatabase,
  id: number,
): { id: number; title: string; created_at: number } | undefined {
  return db
    .prepare(
      'SELECT id, title, created_at FROM ai_workbench_conversations WHERE id = ? AND deleted_at IS NULL',
    )
    .get(id) as { id: number; title: string; created_at: number } | undefined;
}

function readMessageRows(db: PlatformDatabase, conversationId: number): ExportMessageRow[] {
  return db
    .prepare(
      `SELECT m.id, m.run_id, m.role, m.content, m.meta, m.interrupted, m.created_at,
              r.id AS run_pk, r.agent_reason AS run_agent_reason, r.status AS run_status,
              r.model AS run_model, a.name AS run_agent_name
         FROM ai_workbench_messages m
         LEFT JOIN ai_workbench_runs r ON r.id = m.run_id
         LEFT JOIN ai_workbench_agents a ON a.id = r.agent_id
        WHERE m.conversation_id = ?
        ORDER BY m.id`,
    )
    .all(conversationId) as unknown as ExportMessageRow[];
}

function longestBacktickRun(text: string): number {
  let max = 0;
  let run = 0;
  for (const ch of text) {
    if (ch === '`') {
      run += 1;
      if (run > max) max = run;
    } else {
      run = 0;
    }
  }
  return max;
}

function candidateNamesOf(metaText: string | null): string[] {
  if (!metaText) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(metaText);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
  const candidates = (parsed as Record<string, unknown>).candidates;
  if (!Array.isArray(candidates)) return [];
  const names: string[] = [];
  for (const item of candidates.slice(0, 5)) {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const name = (item as Record<string, unknown>).name;
      if (typeof name === 'string') names.push(name);
    }
  }
  return names;
}

function runSummaryLine(row: ExportMessageRow): string | null {
  if (row.run_pk === null || row.run_pk === undefined) return null;
  const reason = row.run_agent_reason === 'specified' ? '指定' : '自动';
  const roleRaw = row.run_agent_name === null ? '' : String(row.run_agent_name).trim();
  const roleName = roleRaw ? cleanDynamicText(roleRaw) : '已删除角色';
  const status = String(row.run_status ?? '');
  const statusLabel = RUN_STATUS_LABELS[status] ?? status;
  const model = cleanDynamicText(row.run_model ?? '');
  return `- 运行 #${Number(row.run_pk)} · ${reason} · ${roleName} · ${statusLabel} · 模型：${model}`;
}

function headingOf(id: number, titleRaw: string): string {
  const trimmed = titleRaw.trim();
  const title = trimmed ? cleanDynamicText(trimmed) : '';
  return title && title !== '（空）' ? `# 对话 #${id}：${title}` : `# 对话 #${id}`;
}

function appendMessageSection(lines: string[], row: ExportMessageRow, seq: number): void {
  const label = ROLE_LABELS[String(row.role)] ?? '系统提示';
  lines.push(`## ${seq}. ${label} · ${isoOf(row.created_at)}`, '');
  if (String(row.role) === 'assistant') {
    const summary = runSummaryLine(row);
    if (summary) lines.push(summary, '');
  }
  if (String(row.role) === 'clarification') {
    const names = candidateNamesOf(row.meta).map((name) => cleanDynamicText(name));
    if (names.length > 0) lines.push(`- 候选：${names.join('、')}`, '');
  }
  const body = cleanExportText(row.content);
  const fence = '`'.repeat(longestBacktickRun(body) + 1);
  lines.push(`${fence}text`, body, fence);
}

/** 构造导出文档（纯读取；不含审计 / 写入）。 */
export function buildConversationExportDocument(
  db: PlatformDatabase,
  conversationId: number,
  exportedAt: number,
): ConversationExportDocument | undefined {
  const conversation = readConversationRow(db, conversationId);
  if (!conversation) return undefined;
  const messages = readMessageRows(db, conversationId);
  const lines: string[] = [
    headingOf(Number(conversation.id), String(conversation.title ?? '')),
    '',
    `- 创建时间：${isoOf(conversation.created_at)}`,
    `- 导出时间：${isoOf(exportedAt)}`,
    `- 消息数：${messages.length}`,
    `- 文档版本：${VERSION}`,
    '',
    '---',
    '',
  ];
  messages.forEach((row, index) => {
    if (index > 0) lines.push('');
    appendMessageSection(lines, row, index + 1);
  });
  return { body: `${lines.join('\n')}\n`, messageCount: messages.length };
}

function writeExportAudit(
  audit: AuditWriter | undefined,
  warn: ((message: string, fields?: Record<string, unknown>) => void) | undefined,
  id: number,
  detail: { messageCount: number; bytes: number },
  actor: ExportActor,
): void {
  if (!audit) return;
  try {
    audit.write({
      action: CONVERSATION_EXPORT_AUDIT_ACTION,
      targetType: 'ai_conversation',
      targetId: id,
      targetName: `会话 #${id}`,
      detail,
      username: actor.username,
      ip: actor.ip ?? '',
      requestId: actor.requestId ?? '',
    });
  } catch {
    warn?.('ai.conversation.exported 审计写入失败', { conversationId: id });
  }
}

/** 导出服务：校验存在 → 构造 → 1 MiB 上限 → 整份复扫 → 写审计（仅成功）。 */
export function exportConversation(
  db: PlatformDatabase,
  conversationId: number,
  actor: ExportActor,
  deps: {
    audit?: AuditWriter;
    warn?: (message: string, fields?: Record<string, unknown>) => void;
    now?: () => number;
  },
): ConversationExportResult {
  const now = deps.now ?? Date.now;
  const exportedAt = now();
  const built = buildConversationExportDocument(db, conversationId, exportedAt);
  if (!built) {
    return {
      ok: false,
      status: 404,
      code: 'not_found',
      message: CONVERSATION_EXPORT_MESSAGES.notFound,
    };
  }
  const bytes = Buffer.byteLength(built.body, 'utf8');
  if (bytes > CONVERSATION_EXPORT_MAX_BYTES) {
    return {
      ok: false,
      status: 413,
      code: 'export_too_large',
      message: CONVERSATION_EXPORT_MESSAGES.tooLarge,
    };
  }
  if (exportDocumentBlocked(built.body)) {
    return {
      ok: false,
      status: 422,
      code: 'export_blocked',
      message: CONVERSATION_EXPORT_MESSAGES.blocked,
    };
  }
  const date = new Date(exportedAt).toISOString().slice(0, 10).replace(/-/g, '');
  const filename = `subdeck-conversation-${conversationId}-${date}.md`;
  writeExportAudit(
    deps.audit,
    deps.warn,
    conversationId,
    { messageCount: built.messageCount, bytes },
    actor,
  );
  return { ok: true, filename, body: built.body, bytes };
}
