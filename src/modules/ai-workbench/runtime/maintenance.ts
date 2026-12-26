/*
 * 运行时维护操作（Phase 1 批次 2）：
 * - 启动收敛（T8-05）：恰收敛 status='running'，补终态事件与终态审计（决定人为系统）；
 * - 删除会话（T8-06）：同一事务内中止在途运行、删消息、清事件与 input，保留元数据行。
 * 收敛位置由入口保证：数据库就绪后、listen() 之前。不打印任何正文。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import {
  emitTerminalEvents,
  getRun,
  transitionRunningRun,
  writeRunAudit,
  type AuditWriter,
  type RunRow,
} from './store.js';
import { ERROR_MESSAGES } from './constants.js';

/** 启动收敛：每行追加终态事件 + 条件更新为 aborted + 终态审计（决定人为系统）。返回收敛数。 */
export function convergeRunningRuns(
  db: PlatformDatabase,
  audit: AuditWriter | undefined,
  now: number,
  warn: (message: string, fields?: Record<string, unknown>) => void = () => {},
): number {
  const rows = db
    .prepare("SELECT id FROM ai_workbench_runs WHERE status = 'running'")
    .all() as Array<{ id: number }>;
  let count = 0;
  for (const row of rows) {
    const run = getRun(db, row.id);
    if (!run || run.status !== 'running') continue;
    emitTerminalEvents(
      db,
      run,
      { status: 'aborted', reason: 'aborted', actor: 'system', error: ERROR_MESSAGES.aborted },
      '{}',
      now,
    );
    const applied = transitionRunningRun(
      db,
      run.id,
      'aborted',
      { error: ERROR_MESSAGES.aborted, interrupted: true, finishedAt: now },
      now,
    );
    if (!applied) continue;
    if (
      !writeRunAudit(
        audit,
        'ai.run.aborted',
        run,
        { reason: 'aborted', actor: 'system', agentId: run.agent_id },
        run.started_by,
      )
    ) {
      warn('ai.run 启动收敛审计写入失败', { runId: run.id, action: 'ai.run.aborted' });
    }
    count += 1;
  }
  return count;
}

/**
 * 删除会话（T8-06）：同一事务内——在途运行置 aborted（条件更新）→ 删消息 → 清事件与 input
 * → 置软删标记；运行元数据行保留。返回受影响运行编号与运行数（调用方据此关流、写审计）。
 * 调用方须在事务外先对在途运行发中止信号（内存中的控制器不在事务内操作）。
 */
export interface DeleteConversationResult {
  affectedRuns: number;
  runIds: number[];
  runningRunIds: number[];
}

export function deleteConversationData(
  db: PlatformDatabase,
  conversationId: number,
  now: number,
): DeleteConversationResult {
  const runs = db
    .prepare('SELECT id, status FROM ai_workbench_runs WHERE conversation_id = ?')
    .all(conversationId) as Array<{ id: number; status: string }>;
  const runningRunIds = runs.filter((run) => run.status === 'running').map((run) => run.id);
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const runId of runningRunIds) {
      transitionRunningRun(
        db,
        runId,
        'aborted',
        { error: ERROR_MESSAGES.aborted, interrupted: true, finishedAt: now },
        now,
      );
    }
    db.prepare('DELETE FROM ai_workbench_messages WHERE conversation_id = ?').run(conversationId);
    for (const run of runs) {
      db.prepare('DELETE FROM ai_workbench_run_events WHERE run_id = ?').run(run.id);
    }
    // 诊断结论属内容而非元数据：随 input / title 一并清除（T8-06-1）；summary / usage 为纯数值可留。
    db.prepare(
      "UPDATE ai_workbench_runs SET input = ?, title = '', diagnosis_json = NULL WHERE conversation_id = ?",
    ).run('[已删除]', conversationId);
    db.prepare(
      'UPDATE ai_workbench_conversations SET deleted_at = ?, updated_at = ? WHERE id = ?',
    ).run(now, now, conversationId);
    db.exec('COMMIT');
    return { affectedRuns: runs.length, runIds: runs.map((run) => run.id), runningRunIds };
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 忽略回滚异常 */
    }
    throw err;
  }
}

export type { RunRow };
