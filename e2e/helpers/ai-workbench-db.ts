import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/*
 * e2e 临时库直写辅助（Phase 3 批 3，R-27 / R-28）：
 * - 只针对 playwright 创建的临时 DATA_DIR（系统临时目录前缀 + 所有权前缀或标记，拒绝符号链接）；
 * - 只写 ai_workbench_outputs / access_logs / audit_logs / ai_workbench_agents.tool_policy；
 * - 每次连接 PRAGMA busy_timeout=5000，写完即 close，不遗留连接；
 * - 仅存在于 e2e/**，不新增任何后端写入口或测试种子端点。
 */

function isRealMarkerFile(marker: string): boolean {
  try {
    const stat = fs.lstatSync(marker);
    return stat.isFile() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

function assertOwnedDataDir(): string {
  const raw = process.env.E2E_DATA_DIR;
  if (!raw) throw new Error('E2E_DATA_DIR 未设置，拒绝直写临时库');
  const resolved = path.resolve(raw);
  const tmpRoot = path.resolve(os.tmpdir());
  const relative = path.relative(tmpRoot, resolved);
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`E2E_DATA_DIR 必须位于系统临时目录下：${resolved}`);
  }
  const dirStat = fs.lstatSync(resolved);
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new Error(`E2E_DATA_DIR 必须是非符号链接目录：${resolved}`);
  }
  const marker = path.join(resolved, '.subdeck-e2e-owned');
  if (!path.basename(resolved).startsWith('subdeck-r1-e2e-') && !isRealMarkerFile(marker)) {
    throw new Error(`E2E_DATA_DIR 缺少所有权前缀或 .subdeck-e2e-owned 标记：${resolved}`);
  }
  const dbPath = path.join(resolved, 'subdeck.db');
  const dbStat = fs.lstatSync(dbPath);
  if (dbStat.isSymbolicLink() || !dbStat.isFile()) {
    throw new Error(`subdeck.db 必须是普通文件：${dbPath}`);
  }
  return dbPath;
}

function withDb<T>(fn: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(assertOwnedDataDir());
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    return fn(db);
  } finally {
    db.close();
  }
}

function escapeLikePrefix(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

export interface InsertOutputInput {
  title: string;
  type: 'widget' | 'report' | 'postmortem';
  definition: Record<string, unknown>;
  schedule?: string | null;
  delivery?: Record<string, unknown>;
  enabled?: boolean;
  lastGeneratedAt?: number | null;
  content?: string | null;
  createdBy?: string;
  createdAt: number;
  updatedAt: number;
}

export interface OutputRowSnapshot {
  id: number;
  title: string;
  type: string;
  enabled: number;
  content: string | null;
  definition: string;
  delivery: string;
  last_generated_at: number | null;
  updated_at: number;
}

export function insertOutputRow(input: InsertOutputInput): number {
  return withDb((db) => {
    const result = db
      .prepare(
        `INSERT INTO ai_workbench_outputs
           (type, title, definition, schedule, delivery, enabled, last_generated_at, content,
            created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.type,
        input.title,
        JSON.stringify(input.definition),
        input.schedule ?? null,
        JSON.stringify(input.delivery ?? {}),
        input.enabled === false ? 0 : 1,
        input.lastGeneratedAt ?? null,
        input.content ?? null,
        input.createdBy ?? 'e2e-output',
        input.createdAt,
        input.updatedAt,
      );
    return Number(result.lastInsertRowid);
  });
}

export function getOutputRow(id: number): OutputRowSnapshot | undefined {
  return withDb((db) => {
    const row = db
      .prepare(
        `SELECT id, title, type, enabled, content, definition, delivery, last_generated_at,
                updated_at
           FROM ai_workbench_outputs WHERE id = ?`,
      )
      .get(id) as OutputRowSnapshot | undefined;
    return row ? { ...row, id: Number(row.id), enabled: Number(row.enabled) } : undefined;
  });
}

export function deleteOutputRow(id: number): void {
  withDb((db) => {
    db.prepare('DELETE FROM ai_workbench_outputs WHERE id = ?').run(id);
  });
}

export function deleteOutputsByTitlePrefix(prefix: string): number {
  return withDb((db) => {
    const result = db
      .prepare("DELETE FROM ai_workbench_outputs WHERE title LIKE ? ESCAPE '\\'")
      .run(`${escapeLikePrefix(prefix)}%`);
    return Number(result.changes);
  });
}

export function countOutputsByTitlePrefix(prefix: string): number {
  return withDb((db) => {
    const row = db
      .prepare("SELECT COUNT(*) AS n FROM ai_workbench_outputs WHERE title LIKE ? ESCAPE '\\'")
      .get(`${escapeLikePrefix(prefix)}%`) as { n: number };
    return Number(row.n);
  });
}

export interface InsertAccessLogInput {
  createdAt: string;
  path: string;
  bytes?: number;
  status?: number;
  method?: string;
}

export function insertAccessLogRow(input: InsertAccessLogInput): number {
  return withDb((db) => {
    const result = db
      .prepare(
        `INSERT INTO access_logs
           (created_at, kind, target_type, target_id, target_name, slug, variant, method, path,
            status, bytes, duration_ms, ip, user_agent, detail, request_id)
         VALUES (?, 'proxy', 'aggregate', NULL, 'e2e-output', '', '', ?, ?, ?, ?, 1, '127.0.0.1',
                 'e2e-output', '{}', '')`,
      )
      .run(
        input.createdAt,
        input.method ?? 'GET',
        input.path,
        input.status ?? 200,
        input.bytes ?? 0,
      );
    return Number(result.lastInsertRowid);
  });
}

export function deleteAccessLogsByPathPrefix(prefix: string): number {
  return withDb((db) => {
    const result = db
      .prepare("DELETE FROM access_logs WHERE path LIKE ? ESCAPE '\\'")
      .run(`${escapeLikePrefix(prefix)}%`);
    return Number(result.changes);
  });
}

export interface InsertAuditInput {
  createdAt: string;
  action: string;
  targetType: string;
  targetId?: number | null;
  targetName: string;
  detail: Record<string, unknown>;
  username?: string;
}

export function insertAuditRow(input: InsertAuditInput): number {
  return withDb((db) => {
    const result = db
      .prepare(
        `INSERT INTO audit_logs
           (created_at, action, target_type, target_id, target_name, detail, username, ip,
            user_agent, request_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, '127.0.0.1', 'e2e-output', '')`,
      )
      .run(
        input.createdAt,
        input.action,
        input.targetType,
        input.targetId ?? null,
        input.targetName,
        JSON.stringify(input.detail),
        input.username ?? 'admin',
      );
    return Number(result.lastInsertRowid);
  });
}

export function deleteAuditRowsByTargetNamePrefix(prefix: string): number {
  return withDb((db) => {
    const result = db
      .prepare("DELETE FROM audit_logs WHERE target_name LIKE ? ESCAPE '\\'")
      .run(`${escapeLikePrefix(prefix)}%`);
    return Number(result.changes);
  });
}

export function listAuditRowsByTargetNamePrefix(
  prefix: string,
): Array<{ id: number; action: string; target_name: string; detail: string }> {
  return withDb((db) => {
    const rows = db
      .prepare(
        `SELECT id, action, target_name, detail FROM audit_logs
          WHERE target_name LIKE ? ESCAPE '\\' ORDER BY id`,
      )
      .all(`${escapeLikePrefix(prefix)}%`) as Array<{
      id: number;
      action: string;
      target_name: string;
      detail: string;
    }>;
    return rows.map((row) => ({ ...row, id: Number(row.id) }));
  });
}

export function listAuditRowsByAction(action: string): Array<{
  id: number;
  action: string;
  target_name: string;
  detail: string;
}> {
  return withDb((db) => {
    const rows = db
      .prepare(
        'SELECT id, action, target_name, detail FROM audit_logs WHERE action = ? ORDER BY id',
      )
      .all(action) as Array<{
      id: number;
      action: string;
      target_name: string;
      detail: string;
    }>;
    return rows.map((row) => ({ ...row, id: Number(row.id) }));
  });
}

export function readAgentToolPolicy(name: string): string | null {
  return withDb((db) => {
    const row = db
      .prepare('SELECT tool_policy FROM ai_workbench_agents WHERE name = ?')
      .get(name) as { tool_policy: string } | undefined;
    return row ? row.tool_policy : null;
  });
}

export function writeAgentToolPolicy(name: string, policyJson: string): void {
  withDb((db) => {
    db.prepare('UPDATE ai_workbench_agents SET tool_policy = ? WHERE name = ?').run(
      policyJson,
      name,
    );
  });
}

export function listProposalNumbersByTitleFragment(fragment: string): string[] {
  return withDb((db) => {
    const rows = db
      .prepare("SELECT number_text FROM ai_workbench_proposals WHERE title LIKE ? ESCAPE '\\'")
      .all(`%${escapeLikePrefix(fragment)}%`) as Array<{ number_text: string }>;
    return rows.map((row) => row.number_text);
  });
}

export function deleteProposalAuditByNumbers(numbers: string[]): number {
  if (numbers.length === 0) return 0;
  return withDb((db) => {
    let changes = 0;
    for (const number of numbers) {
      const result = db
        .prepare("DELETE FROM audit_logs WHERE target_name = ? AND action LIKE 'ai.proposal.%'")
        .run(number);
      changes += Number(result.changes);
    }
    return changes;
  });
}
