/*
 * 外部 MCP 授权表存储（Phase 4 批 7 / F9，迁移 023）：只读写工作台自有表
 * ai_workbench_external_mcp_grants（不触碰任何 MCP 表）。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { FINGERPRINT_PATTERN } from '../../../shared/external-mcp/constants.js';

export interface ExternalGrantRow {
  id: number;
  agent_id: number;
  server_id: number;
  tool_name: string;
  tool_fingerprint: string;
  state_fingerprint: string;
  created_by: string;
  created_at: number;
}

export interface NewExternalGrant {
  serverId: number;
  toolName: string;
  toolFingerprint: string;
  stateFingerprint: string;
}

export function listGrantRows(db: PlatformDatabase, agentId: number): ExternalGrantRow[] {
  return db
    .prepare(
      `SELECT id, agent_id, server_id, tool_name, tool_fingerprint, state_fingerprint,
              created_by, created_at
         FROM ai_workbench_external_mcp_grants
        WHERE agent_id = ?
        ORDER BY server_id ASC, tool_name ASC`,
    )
    .all(agentId) as unknown as ExternalGrantRow[];
}

export function getGrantRow(
  db: PlatformDatabase,
  agentId: number,
  serverId: number,
  toolName: string,
): ExternalGrantRow | null {
  const row = db
    .prepare(
      `SELECT id, agent_id, server_id, tool_name, tool_fingerprint, state_fingerprint,
              created_by, created_at
         FROM ai_workbench_external_mcp_grants
        WHERE agent_id = ? AND server_id = ? AND tool_name = ?`,
    )
    .get(agentId, serverId, toolName) as unknown as ExternalGrantRow | undefined;
  return row ?? null;
}

export function deleteGrantRow(
  db: PlatformDatabase,
  agentId: number,
  serverId: number,
  toolName: string,
): void {
  db.prepare(
    `DELETE FROM ai_workbench_external_mcp_grants
      WHERE agent_id = ? AND server_id = ? AND tool_name = ?`,
  ).run(agentId, serverId, toolName);
}

/** 角色删除同事务显式清理（与 FK CASCADE 双保险，role-store 删除事务内调用同一 SQL）。 */
export function deleteGrantsForAgent(db: PlatformDatabase, agentId: number): void {
  db.prepare('DELETE FROM ai_workbench_external_mcp_grants WHERE agent_id = ?').run(agentId);
}

function grantKey(serverId: number, toolName: string): string {
  return `${serverId}\u0000${toolName}`;
}

export interface ReplaceResult {
  added: number;
  removed: number;
  count: number;
  serverIds: number[];
}

/** 写入前校验两指纹（服务层强制 64 位小写 hex 非空）；失败抛错、零写入（批次 9 F9 m-07）。 */
export function assertValidGrantFingerprints(grants: readonly NewExternalGrant[]): void {
  const ok = grants.every(
    (grant) =>
      FINGERPRINT_PATTERN.test(grant.toolFingerprint) &&
      FINGERPRINT_PATTERN.test(grant.stateFingerprint),
  );
  if (!ok) throw new Error('外部 MCP 授权指纹校验未通过');
}

/**
 * 全量替换某角色授权（单事务原子：旧删 + 新插）：失败零变更。
 * added/removed 按 (server_id, tool_name) 键集合差计算（指纹刷新但键集不变 → 0/0）。
 */
export function replaceAgentGrants(
  db: PlatformDatabase,
  agentId: number,
  grants: readonly NewExternalGrant[],
  createdBy: string,
  nowMs: number,
): ReplaceResult {
  assertValidGrantFingerprints(grants);
  const oldRows = listGrantRows(db, agentId);
  const oldKeys = new Set(oldRows.map((row) => grantKey(Number(row.server_id), row.tool_name)));
  const newKeys = new Set(grants.map((grant) => grantKey(grant.serverId, grant.toolName)));
  const added = [...newKeys].filter((key) => !oldKeys.has(key)).length;
  const removed = [...oldKeys].filter((key) => !newKeys.has(key)).length;
  db.exec('BEGIN IMMEDIATE');
  try {
    deleteGrantsForAgent(db, agentId);
    const insert = db.prepare(
      `INSERT INTO ai_workbench_external_mcp_grants
        (agent_id, server_id, tool_name, tool_fingerprint, state_fingerprint, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const grant of grants) {
      insert.run(
        agentId,
        grant.serverId,
        grant.toolName,
        grant.toolFingerprint,
        grant.stateFingerprint,
        createdBy,
        nowMs,
      );
    }
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw error;
  }
  const serverIds = [...new Set(grants.map((grant) => grant.serverId))].sort(
    (left, right) => left - right,
  );
  return { added, removed, count: grants.length, serverIds };
}
