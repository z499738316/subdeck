/*
 * m5 persistResolvedTarget 回写用例（执行链级，临时 DATA_DIR）：
 * - create_output 成功且 resolvedTargetId 非空 → 提案 target_id 回写为新编号（字符串）；
 * - 资源 / 触发器 create（无 resolvedTargetId）→ target_id 仍 NULL；
 * - 原 target_id 非空不覆盖；
 * - 回写失败（临时库触发器模拟 SQLite UPDATE 失败）→ 提案仍 completed、域审计与
 *   ai.proposal.executed 照写、仅 warn；回写不进入 exec_result。
 * 不新增生产注入点；唯一前缀 aiout-target-writeback-。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { insertProposal } from '../src/modules/ai-workbench/proposals/state.js';
import { executeApprovedProposal } from '../src/modules/ai-workbench/proposals/executors.js';
import type { WriteDomainPort } from '../src/modules/ai-workbench/proposals/executors.js';
import { PROPOSAL_AUDIT_ACTIONS } from '../src/modules/ai-workbench/proposals/audit.js';
import { OUTPUT_AUDIT_ACTIONS } from '../src/modules/ai-workbench/outputs/audit.js';
import type { PlatformDatabase } from '../src/types/db.js';

const PREFIX = 'aiout-target-writeback-';
const SCHEMA_HASH = 'b'.repeat(64);
const NOW = 1_700_000_000_000;

function makeDb(t: { after(fn: () => unknown): unknown }): PlatformDatabase {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${PREFIX}db-`));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return db;
}

function domainOf(toolName: string, resolvedTargetId?: number): WriteDomainPort {
  const isOutput = toolName === 'create_output';
  const action = isOutput
    ? OUTPUT_AUDIT_ACTIONS.created
    : toolName === 'create_trigger'
      ? 'ai.trigger.created'
      : 'resource.create';
  const targetType = isOutput
    ? 'ai_workbench_output'
    : toolName === 'create_trigger'
      ? 'ai_workbench_trigger'
      : 'resource';
  return {
    kind: 'create',
    targetType,
    dryRun: () => ({ ok: true, summary: '将创建', targetName: '示例' }),
    checkTarget: () => ({ ok: true }),
    execute: () => ({
      ok: true,
      ...(resolvedTargetId === undefined ? {} : { resolvedTargetId }),
      auditAction: action,
      auditTargetId: resolvedTargetId ?? 1,
      auditTargetName: '示例',
      auditDetail: { id: resolvedTargetId ?? 1 },
    }),
    domainAudit: () => ({
      action,
      targetType,
      targetId: resolvedTargetId ?? 1,
      targetName: '示例',
      detail: { id: resolvedTargetId ?? 1 },
    }),
  };
}

function seedExecutingProposal(
  db: PlatformDatabase,
  input: {
    toolName: 'create_output' | 'create_trigger' | 'create_resource';
    targetType: string;
    targetId: string | null;
  },
): number {
  const row = insertProposal(db, {
    runId: null,
    conversationId: null,
    toolName: input.toolName,
    operationId: input.toolName,
    method: 'POST',
    path: 'tool:test/create',
    capabilityHash: SCHEMA_HASH,
    kind: 'create',
    targetType: input.targetType,
    targetId: input.targetId,
    targetRevision: null,
    targetFingerprint: null,
    title: `新建 ${input.targetType}`,
    payload: JSON.stringify({ body: { title: '示例' } }),
    diffJson: null,
    summary: '将创建',
    risk: 'write',
    elevated: false,
    origin: '[{"tool":"create","seq":0,"objectTypes":[]}]',
    createdBy: 'admin',
    now: NOW,
  });
  db.prepare("UPDATE ai_workbench_proposals SET status = 'executing' WHERE id = ?").run(row.id);
  return row.id;
}

async function runExec(
  db: PlatformDatabase,
  toolName: 'create_output' | 'create_trigger' | 'create_resource',
  options: { resolvedTargetId?: number; targetId?: string | null } = {},
): Promise<{
  result: { status: string; errorCode?: string };
  audit: Array<Record<string, unknown>>;
  warns: Array<{ message: string; fields?: Record<string, unknown> }>;
  id: number;
}> {
  const id = seedExecutingProposal(db, {
    toolName,
    targetType:
      toolName === 'create_output'
        ? 'output'
        : toolName === 'create_trigger'
          ? 'trigger'
          : 'resource',
    targetId: options.targetId ?? null,
  });
  const audit: Array<Record<string, unknown>> = [];
  const warns: Array<{ message: string; fields?: Record<string, unknown> }> = [];
  const deps = {
    db,
    audit: { write: (entry: Record<string, unknown>) => audit.push(entry) },
    warn: (message: string, fields?: Record<string, unknown>) => warns.push({ message, fields }),
    now: () => NOW,
    domains: { [toolName]: domainOf(toolName, options.resolvedTargetId) },
    reloadCapability: () => ({
      enabled: 1,
      stale: 0,
      schema_hash: SCHEMA_HASH,
      input_schema: JSON.stringify({ type: 'object', properties: { body: {} } }),
    }),
  };
  const result = await executeApprovedProposal(deps, id, 'admin', 1);
  return { result, audit, warns, id };
}

function targetIdOf(db: PlatformDatabase, id: number): string | null {
  const row = db.prepare('SELECT target_id FROM ai_workbench_proposals WHERE id = ?').get(id) as
    { target_id: string | null } | undefined;
  assert.ok(row, '提案存在');
  return row.target_id;
}

function execResultOf(db: PlatformDatabase, id: number): Record<string, unknown> {
  const row = db.prepare('SELECT exec_result FROM ai_workbench_proposals WHERE id = ?').get(id) as
    { exec_result: string | null } | undefined;
  assert.ok(row?.exec_result, 'exec_result 存在');
  return JSON.parse(row.exec_result) as Record<string, unknown>;
}

test('m5 create_output 成功后 target_id = 新产出编号；资源 / 触发器 create 仍 NULL', async (t) => {
  const db = makeDb(t);
  const output = await runExec(db, 'create_output', { resolvedTargetId: 42 });
  assert.equal(output.result.status, 'completed');
  assert.equal(targetIdOf(db, output.id), '42', 'create_output 回写新编号（字符串）');
  const execResult = execResultOf(db, output.id);
  assert.equal(Object.hasOwn(execResult, 'resolvedTargetId'), false, '回写不进入 exec_result');
  assert.equal(Object.hasOwn(execResult, 'targetId'), false);
  assert.deepEqual(
    output.audit.map((entry) => entry.action),
    [OUTPUT_AUDIT_ACTIONS.created, PROPOSAL_AUDIT_ACTIONS.executed],
    '域审计与提案执行审计照写',
  );
  const trigger = await runExec(db, 'create_trigger');
  assert.equal(trigger.result.status, 'completed');
  assert.equal(targetIdOf(db, trigger.id), null, '触发器 create 不回写 target_id');
  const resource = await runExec(db, 'create_resource');
  assert.equal(resource.result.status, 'completed');
  assert.equal(targetIdOf(db, resource.id), null, '资源 create 不回写 target_id');
});

test('m5 原 target_id 非空不被覆盖', async (t) => {
  const db = makeDb(t);
  const existing = await runExec(db, 'create_output', {
    resolvedTargetId: 42,
    targetId: '777',
  });
  assert.equal(existing.result.status, 'completed');
  assert.equal(targetIdOf(db, existing.id), '777', '原值保留不覆盖');
});

test('m5 回写失败：提案仍完成、两类审计照写、仅 warn，业务结果保留', async (t) => {
  const db = makeDb(t);
  db.exec(
    `CREATE TRIGGER pb_target_write_fail BEFORE UPDATE OF target_id ON ai_workbench_proposals
     WHEN NEW.target_id IS NOT NULL
     BEGIN SELECT RAISE(ABORT, 'target writeback boom'); END`,
  );
  const failed = await runExec(db, 'create_output', { resolvedTargetId: 42 });
  assert.equal(failed.result.status, 'completed', '回写失败不影响提案完成');
  assert.equal(failed.result.errorCode, undefined);
  assert.equal(targetIdOf(db, failed.id), null, '回写失败 target_id 保持空');
  assert.ok(
    failed.warns.some((item) => item.message.includes('提案目标编号回写失败')),
    '仅 warn 记录回写失败',
  );
  assert.deepEqual(
    failed.audit.map((entry) => entry.action),
    [OUTPUT_AUDIT_ACTIONS.created, PROPOSAL_AUDIT_ACTIONS.executed],
    '业务审计与提案执行审计照写',
  );
  const execResult = execResultOf(db, failed.id);
  assert.equal(execResult.ok, true);
  assert.equal(Object.hasOwn(execResult, 'resolvedTargetId'), false);
});
