/*
 * AI 工作台保留清理（批次 4 T21-01..T21-05，AC-14）：
 * - 混入夹具：跨保留期的会话/消息/运行/事件/提案 + 未到期 + 运行中 + 未决/执行中提案；
 * - 只删到期终态：运行中的运行、未决/执行中提案零变化；软删会话立即纳入；
 * - 外键完整（foreign_key_check 空）；提案 run 外键 RESTRICT——提案未清完的运行留待下一轮；
 * - 批次 3 行为不回归：到期未决自动取消、终态才清、编号不复用（proposal-admin 不改，经端口调用）；
 * - 保留期钳制：0/负数/小数/字符串/超上限/空串回落 90，绝不解释为 0；
 * - 调度轮：每轮恰一条汇总审计（只记各类条数）、批量上限生效、保留期修改下一轮生效。
 * 使用临时 DATA_DIR（mkdtemp + 0700，用后清理）；不写仓库 data/。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { createProposalApprovalService } from '../src/modules/ai-workbench/proposals/proposal-admin.js';
import { proposalNumber } from '../src/modules/ai-workbench/proposals/state.js';
import {
  clampRetentionBatchLimit,
  clampRetentionDays,
  cleanAiWorkbenchRetention,
  type RetentionAdminPort,
} from '../src/modules/ai-workbench/runtime/retention-rows.js';
import { readAiWorkbenchRetentionDays } from '../src/modules/settings/core/read-helpers.js';
import { runAiWorkbenchRetentionCycle } from '../src/modules/b6a/tasks.js';
import type { PlatformDatabase } from '../src/types/db.js';

const DAY_MS = 86_400_000;
const NOW = 1_700_000_000_000;
const OLD = NOW - 200 * DAY_MS; // 远超上限保留期（90 天口径下已到期）
const RECENT = NOW - DAY_MS;

interface Fixture {
  db: PlatformDatabase;
  now: () => number;
  admin: RetentionAdminPort;
  audit: Array<Record<string, unknown>>;
  cleanRetention(input: {
    retentionDays: number;
    batchLimit?: number;
  }): ReturnType<typeof cleanAiWorkbenchRetention>;
  insertConversation(input: { lastMessageAt: number; deletedAt?: number }): number;
  insertMessage(input: { conversationId: number; createdAt: number }): number;
  insertRun(input: {
    status: string;
    createdAt: number;
    finishedAt?: number | null;
    conversationId?: number | null;
  }): number;
  insertEvent(input: { runId: number; createdAt: number }): void;
  insertProposal(input: {
    status: string;
    createdAt: number;
    runId?: number | null;
    conversationId?: number | null;
  }): number;
  count(table: string): number;
}

/** 临时 DATA_DIR 夹具：mkdtemp + 0700 + secret.key，用后清理（不写仓库 data/）。 */
function makeTempDb(t: { after(fn: () => unknown): unknown }): PlatformDatabase {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-wb-ret-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return db;
}

/** 审批服务夹具（批次 3 口径：经端口调用，autoCancel/clean 编号行为一致）。 */
function makeProposalAdmin(
  db: PlatformDatabase,
  auditWriter: { write: (entry: Record<string, unknown>) => unknown },
  clock: { now: number },
) {
  return createProposalApprovalService({
    db,
    audit: auditWriter,
    now: () => clock.now,
    warn: () => {},
    executor: {
      db,
      audit: auditWriter,
      warn: () => {},
      now: () => clock.now,
      domains: {},
      reloadCapability: () => ({ enabled: 1, stale: 0, schema_hash: 'hash', input_schema: '{}' }),
    },
  });
}

/** 会话/消息插入器（seq 与提案共用编号空间，仅作标题区分显示）。 */
function makeConversationInserters(db: PlatformDatabase, seq: { value: number }) {
  const insertConversation = (input: { lastMessageAt: number; deletedAt?: number }) => {
    seq.value += 1;
    const info = db
      .prepare(
        'INSERT INTO ai_workbench_conversations (title, status, deleted_at, created_at, updated_at, last_message_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(
        `夹具会话 ${seq.value}`,
        'active',
        input.deletedAt ?? null,
        input.lastMessageAt,
        input.lastMessageAt,
        input.lastMessageAt,
      );
    return Number(info.lastInsertRowid);
  };
  const insertMessage = (input: { conversationId: number; createdAt: number }) => {
    const info = db
      .prepare(
        "INSERT INTO ai_workbench_messages (conversation_id, run_id, role, content, created_at) VALUES (?, NULL, 'user', '夹具消息', ?)",
      )
      .run(input.conversationId, input.createdAt);
    return Number(info.lastInsertRowid);
  };
  return { insertConversation, insertMessage };
}

/** 运行/事件插入器（不占用 seq 编号空间）。 */
function makeRunInserters(db: PlatformDatabase) {
  const insertRun = (input: {
    status: string;
    createdAt: number;
    finishedAt?: number | null;
    conversationId?: number | null;
  }) => {
    const info = db
      .prepare(
        'INSERT INTO ai_workbench_runs (conversation_id, input, status, started_by, created_at, finished_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(
        input.conversationId ?? null,
        '夹具输入',
        input.status,
        '',
        input.createdAt,
        input.finishedAt ?? null,
      );
    return Number(info.lastInsertRowid);
  };
  const insertEvent = (input: { runId: number; createdAt: number }) => {
    db.prepare(
      "INSERT INTO ai_workbench_run_events (run_id, seq, type, payload, created_at) VALUES (?, 1, 'run.started', '{}', ?)",
    ).run(input.runId, input.createdAt);
  };
  return { insertRun, insertEvent };
}

/** 提案插入器（seq 与会话共用编号空间：编号 PB-xxxxxx 由 seq 派生）。 */
function makeProposalInserter(db: PlatformDatabase, seq: { value: number }) {
  return (input: {
    status: string;
    createdAt: number;
    runId?: number | null;
    conversationId?: number | null;
  }) => {
    seq.value += 1;
    const info = db
      .prepare(
        `INSERT INTO ai_workbench_proposals
           (number_text, run_id, conversation_id, tool_name, operation_id, path, title, payload, risk, kind, status, created_at, updated_at)
         VALUES (?, ?, ?, 'toggle_aggregate', 'aggregateSetEnabled', '/api/v1/aggregates/1', ?, '{}', 'write', 'update', ?, ?, ?)`,
      )
      .run(
        `PB-${String(seq.value).padStart(6, '0')}`,
        input.runId ?? null,
        input.conversationId ?? null,
        `夹具提案 ${seq.value}`,
        input.status,
        input.createdAt,
        input.createdAt,
      );
    return Number(info.lastInsertRowid);
  };
}

function makeFixture(t: { after(fn: () => unknown): unknown }): Fixture {
  const db = makeTempDb(t);
  const clock = { now: NOW };
  const audit: Array<Record<string, unknown>> = [];
  const auditWriter = { write: (entry: Record<string, unknown>) => void audit.push(entry) };
  const proposals = makeProposalAdmin(db, auditWriter, clock);
  const seq = { value: 0 };
  const { insertConversation, insertMessage } = makeConversationInserters(db, seq);
  const { insertRun, insertEvent } = makeRunInserters(db);
  const insertProposal = makeProposalInserter(db, seq);
  const count = (table: string) => {
    const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
    return Number(row.n);
  };
  return {
    db,
    now: () => clock.now,
    admin: proposals,
    audit,
    cleanRetention: (input) =>
      cleanAiWorkbenchRetention(db, {
        retentionDays: input.retentionDays,
        batchLimit: input.batchLimit ?? 500,
        now: clock.now,
        admin: proposals,
      }),
    insertConversation,
    insertMessage,
    insertRun,
    insertEvent,
    insertProposal,
    count,
  };
}

test('保留期钳制：非法值回落 90，绝不解释为 0', () => {
  assert.equal(clampRetentionDays(0), 90);
  assert.equal(clampRetentionDays(-3), 90);
  assert.equal(clampRetentionDays(7.5), 90);
  assert.equal(clampRetentionDays('abc'), 90);
  assert.equal(clampRetentionDays(''), 90);
  assert.equal(clampRetentionDays('400'), 90);
  assert.equal(clampRetentionDays('90'), 90);
  assert.equal(clampRetentionDays(365), 365);
  assert.equal(clampRetentionDays(7), 7);
  const bulk = Number.MAX_SAFE_INTEGER;
  assert.equal(clampRetentionBatchLimit(0), 1);
  assert.equal(clampRetentionBatchLimit(-1), 1);
  assert.equal(clampRetentionBatchLimit(1.5), 1);
  assert.equal(clampRetentionBatchLimit(5000), 2000, '超出硬顶截断');
  assert.equal(clampRetentionBatchLimit(bulk), 2000);
  assert.equal(clampRetentionBatchLimit(50), 50);
});

test('设置读取：ai_workbench_retention_days 越界/非法回落默认 90', () => {
  const get = (stored: string) => (key: string, fallback?: string) =>
    key === 'ai_workbench_retention_days' ? stored || fallback || '' : (fallback ?? '');
  assert.equal(readAiWorkbenchRetentionDays(get('')), 90);
  assert.equal(readAiWorkbenchRetentionDays(get('0')), 90);
  assert.equal(readAiWorkbenchRetentionDays(get('-5')), 90);
  assert.equal(readAiWorkbenchRetentionDays(get('6')), 90);
  assert.equal(readAiWorkbenchRetentionDays(get('366')), 90);
  assert.equal(readAiWorkbenchRetentionDays(get('7.5')), 90);
  assert.equal(readAiWorkbenchRetentionDays(get('abc')), 90);
  assert.equal(readAiWorkbenchRetentionDays(get('90')), 90);
  assert.equal(readAiWorkbenchRetentionDays(get('30')), 30);
  assert.equal(readAiWorkbenchRetentionDays(get('365')), 365);
});

/** 按 id 计行数/存在性（断言辅助，避免用例内重复拼接 COUNT SQL）。 */
function rowCountById(db: PlatformDatabase, table: string, id: number): number {
  return Number(
    (db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE id = ?`).get(id) as { n: number }).n,
  );
}
function runExistsOf(db: PlatformDatabase, id: number): boolean {
  return rowCountById(db, 'ai_workbench_runs', id) > 0;
}
function conversationExistsOf(db: PlatformDatabase, id: number): boolean {
  return rowCountById(db, 'ai_workbench_conversations', id) > 0;
}
function messageCountOfConversation(db: PlatformDatabase, conversationId: number): number {
  return Number(
    (
      db
        .prepare('SELECT COUNT(*) AS n FROM ai_workbench_messages WHERE conversation_id = ?')
        .get(conversationId) as { n: number }
    ).n,
  );
}
function eventCountOfRun(db: PlatformDatabase, runId: number): number {
  return Number(
    (
      db
        .prepare('SELECT COUNT(*) AS n FROM ai_workbench_run_events WHERE run_id = ?')
        .get(runId) as { n: number }
    ).n,
  );
}

/** 混入夹具造态：到期/未到期/运行中/软删会话等；返回需要断言的行 id。 */
function seedMixedRetentionRows(f: Fixture) {
  // 到期终态运行 + 事件（应删）。
  const oldRun = f.insertRun({ status: 'completed', createdAt: OLD, finishedAt: OLD });
  f.insertEvent({ runId: oldRun, createdAt: OLD });
  // 到期运行中的运行（不应删）。
  const runningRun = f.insertRun({ status: 'running', createdAt: OLD, finishedAt: null });
  f.insertEvent({ runId: runningRun, createdAt: OLD });
  // 未到期终态运行（不应删）。
  f.insertRun({ status: 'failed', createdAt: RECENT, finishedAt: RECENT });
  // 到期终态运行带未决提案（提案未到期 → 运行本轮不删，无约束错误）。
  const protectedRun = f.insertRun({ status: 'completed', createdAt: OLD, finishedAt: OLD });
  f.insertProposal({ status: 'awaiting_approval', createdAt: RECENT, runId: protectedRun });
  // 未决提案（不应删，运行外键保住保护运行）。
  f.insertProposal({ status: 'pending', createdAt: RECENT });
  // 执行中提案（不应删）。
  f.insertProposal({ status: 'executing', createdAt: RECENT });
  // 会话：到期会话 + 消息（应删）；未到期会话 + 消息（不应删）；软删会话（立即删）。
  const oldConv = f.insertConversation({ lastMessageAt: OLD });
  f.insertMessage({ conversationId: oldConv, createdAt: OLD });
  const recentConv = f.insertConversation({ lastMessageAt: RECENT });
  f.insertMessage({ conversationId: recentConv, createdAt: RECENT });
  const softDeleted = f.insertConversation({ lastMessageAt: RECENT, deletedAt: RECENT });
  // 软删会话的终态运行行：到期 → 应删；未到期 → 会话删后外键置 NULL（保留元数据行，同 T8-06）。
  const softRunOld = f.insertRun({
    status: 'aborted',
    createdAt: OLD,
    finishedAt: OLD,
    conversationId: softDeleted,
  });
  const softRunRecent = f.insertRun({
    status: 'completed',
    createdAt: RECENT,
    finishedAt: RECENT,
    conversationId: softDeleted,
  });
  return {
    oldRun,
    runningRun,
    protectedRun,
    oldConv,
    recentConv,
    softDeleted,
    softRunOld,
    softRunRecent,
  };
}

test('只删到期终态：未到期、运行中、未决/执行中提案零变化；外键完整', (t) => {
  const f = makeFixture(t);
  const ids = seedMixedRetentionRows(f);

  const counts = f.cleanRetention({ retentionDays: 90 });

  assert.equal(counts.runs, 2, '只删到期终态运行（完成 + 软删会话的中止）');
  assert.equal(rowCountById(f.db, 'ai_workbench_runs', ids.oldRun), 0, '到期终态运行已删');
  assert.equal(runExistsOf(f.db, ids.runningRun), true, '运行中的运行零变化');
  assert.equal(
    runExistsOf(f.db, ids.protectedRun),
    true,
    '提案未清完的运行不删（RESTRICT 前置检查）',
  );
  assert.equal(runExistsOf(f.db, ids.softRunOld), false, '软删会话的到期终态运行已删');
  assert.equal(runExistsOf(f.db, ids.softRunRecent), true, '未到期运行不删');
  assert.equal(f.count('ai_workbench_proposals'), 3, '未决/执行中提案零变化');
  assert.equal(counts.messages >= 1, true, '到期与软删会话的消息已删');
  assert.equal(messageCountOfConversation(f.db, ids.recentConv), 1, '未到期会话的消息保留');
  assert.equal(counts.conversations, 2, '到期会话 + 软删会话已删（软删立即纳入）');
  assert.equal(conversationExistsOf(f.db, ids.oldConv), false);
  assert.equal(conversationExistsOf(f.db, ids.softDeleted), false);
  assert.equal(conversationExistsOf(f.db, ids.recentConv), true);
  const softRecentRow = f.db
    .prepare('SELECT conversation_id FROM ai_workbench_runs WHERE id = ?')
    .get(ids.softRunRecent) as { conversation_id: number | null };
  assert.equal(softRecentRow.conversation_id, null, '会话删除后运行外键置 NULL（保留元数据行）');
  assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(), [], '外键完整（T21-03）');
  assert.equal(f.count('ai_workbench_run_events'), 1, '只删到期终态运行的事件');
  assert.equal(eventCountOfRun(f.db, ids.runningRun), 1, '运行中运行的事件保留');
});

test('提案清完后运行下一轮可删；到期未决提案自动取消（批次 3 行为不回归）', (t) => {
  const f = makeFixture(t);
  const runId = f.insertRun({ status: 'completed', createdAt: OLD, finishedAt: OLD });
  const proposalId = f.insertProposal({ status: 'awaiting_approval', createdAt: RECENT, runId });
  f.insertEvent({ runId, createdAt: OLD });

  const first = f.cleanRetention({ retentionDays: 7 });
  assert.equal(first.cancelled, 0, '未决提案未到期不取消');
  assert.equal(first.proposals, 0, '未到期提案不清理');
  assert.equal(first.events, 1, '到期终态运行的事件首轮已清理（batch 3 口径）');
  assert.equal(first.runs, 0, '提案未清完的运行首轮不删');
  const statusRow = f.db
    .prepare('SELECT status FROM ai_workbench_proposals WHERE id = ?')
    .get(proposalId) as { status: string } | undefined;
  assert.equal(statusRow?.status, 'awaiting_approval', '未到期未决提案保持原状态');

  // 时间推进 30 天：未决提案到期 → 自动取消；同轮终态提案被批次 3 清理，随后运行可删。
  f.db
    .prepare('UPDATE ai_workbench_proposals SET created_at = ? WHERE id = ?')
    .run(NOW - 30 * DAY_MS, proposalId);
  const second = f.cleanRetention({ retentionDays: 7 });
  assert.equal(second.cancelled, 1, '到期未决提案被自动取消（batch 3 autoCancelExpired）');
  assert.equal(second.proposals, 1, '取消后终态提案被清理（batch 3 cleanExpiredProposals）');
  assert.equal(f.count('ai_workbench_proposals'), 0);
  assert.equal(second.runs, 1, '提案清完后到期终态运行本轮删除');
  assert.equal(second.events, 0, '事件首轮已清，第二轮无余量');
  assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('编号不复用（批次 3 口径）：清理后新提案 id 与编号不回落', (t) => {
  const f = makeFixture(t);
  const runId = f.insertRun({ status: 'completed', createdAt: OLD, finishedAt: OLD });
  const deletedId = f.insertProposal({ status: 'cancelled', createdAt: OLD, runId });
  f.cleanRetention({ retentionDays: 7 });
  assert.equal(f.count('ai_workbench_proposals'), 0);
  const newId = f.insertProposal({ status: 'awaiting_approval', createdAt: NOW, runId: null });
  assert.ok(newId > deletedId, 'AUTOINCREMENT 序列不复用 id');
  assert.equal(
    proposalNumber(newId),
    `PB-${String(newId).padStart(6, '0')}`,
    '编号由 id 派生，不复用',
  );
});

test('起算时间（取舍 6）：刚结束的运行按 finished_at 起算不删；提案按 created_at（批次 3 口径）', (t) => {
  const f = makeFixture(t);
  // created 很早但刚结束：不删。
  f.insertRun({ status: 'completed', createdAt: NOW - 200 * DAY_MS, finishedAt: RECENT });
  // 刚创建的终态提案（挂在到期运行上）：运行本轮不删，提案也不删（created_at 起算）。
  const oldRun = f.insertRun({ status: 'failed', createdAt: OLD, finishedAt: OLD });
  f.insertProposal({ status: 'completed', createdAt: RECENT, runId: oldRun });
  const counts = f.cleanRetention({ retentionDays: 30 });
  assert.equal(counts.runs, 0, '按结束时间起算，刚结束的运行不删');
  assert.equal(
    f.count('ai_workbench_proposals'),
    1,
    '刚创建的提案不删（批次 3 created_at 口径不变）',
  );
  assert.equal(f.count('ai_workbench_runs'), 2, '被提案引用的到期运行也不删');
});

test('批量上限生效：单轮每类至多 limit 条，余量留到下一轮', (t) => {
  const f = makeFixture(t);
  const convIds: number[] = [];
  for (let i = 0; i < 5; i += 1) convIds.push(f.insertConversation({ lastMessageAt: OLD }));
  for (const id of convIds) f.insertMessage({ conversationId: id, createdAt: OLD });
  for (let i = 0; i < 5; i += 1)
    f.insertRun({ status: 'completed', createdAt: OLD, finishedAt: OLD });

  const first = f.cleanRetention({ retentionDays: 90, batchLimit: 2 });
  assert.equal(first.conversations, 2, '会话单轮上限 2');
  assert.equal(first.messages, 2, '消息单轮上限 2');
  assert.equal(first.runs, 2, '运行单轮上限 2');
  const second = f.cleanRetention({ retentionDays: 90, batchLimit: 500 });
  assert.equal(second.conversations, 3);
  assert.equal(second.runs, 3);
  assert.equal(second.messages, 3);
  assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('保留期非法值不删库：直接改库为 0 后运行清理零删除', (t) => {
  const f = makeFixture(t);
  f.insertRun({
    status: 'completed',
    createdAt: NOW - 365 * DAY_MS,
    finishedAt: NOW - 365 * DAY_MS,
  });
  f.insertConversation({ lastMessageAt: NOW - 365 * DAY_MS });
  // 模拟设置被直写为非法值：入口钳制回落 90（该数据 365 天旧 > 90 天，会删）。
  // 再取 89 天旧的数据：在回落的 90 天口径内不删——证明 0 未被解释为「全删」（T21-01）。
  const conv = f.insertConversation({ lastMessageAt: NOW - 89 * DAY_MS });
  const run = f.insertRun({
    status: 'completed',
    createdAt: NOW - 89 * DAY_MS,
    finishedAt: NOW - 89 * DAY_MS,
  });
  const counts = f.cleanRetention({ retentionDays: 0 });
  assert.equal(counts.runs, 1, '365 天旧数据按回落后的 90 天口径删除');
  const exists = (id: number, table: string) =>
    Number(
      (f.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE id = ?`).get(id) as { n: number }).n,
    ) > 0;
  assert.equal(exists(run, 'ai_workbench_runs'), true, '89 天旧数据在回落 90 天口径内不删');
  assert.equal(exists(conv, 'ai_workbench_conversations'), true, '0 绝不解释为全删（T21-01）');
});

test('调度轮：每轮恰一条汇总审计、detail 只含各类条数、保留期经设置读取', (t) => {
  const f = makeFixture(t);
  f.insertRun({ status: 'completed', createdAt: OLD, finishedAt: OLD });
  f.insertConversation({ lastMessageAt: OLD });
  const audit: Array<Record<string, unknown>> = [];
  const cleanCalls: Array<{ retentionDays: number; batchLimit: number }> = [];
  let retentionFromSettings = 90;
  const result = runAiWorkbenchRetentionCycle({
    services: {
      auditWriter: { write: (entry) => void audit.push(entry) },
      settingsService: { readAiWorkbenchRetentionDays: () => retentionFromSettings },
      aiWorkbench: {
        cleanRetention: (input) => {
          cleanCalls.push(input);
          return f.cleanRetention(input);
        },
      },
    },
    log: { warn: () => {} },
  });
  assert.equal(result.runs, 1);
  assert.equal(result.conversations, 1);
  assert.equal(cleanCalls.length, 1, '每轮恰一次清理调用');
  assert.equal(cleanCalls[0].retentionDays, 90);
  assert.equal(cleanCalls[0].batchLimit, 500);
  assert.equal(audit.length, 1, '每轮恰一条汇总审计（T21-04）');
  const entry = audit[0];
  assert.equal(entry.action, 'ai.retention.cleaned');
  assert.equal(entry.username, 'system');
  assert.deepEqual(entry.detail, {
    cancelled: 0,
    proposals: 0,
    events: 0,
    runs: 1,
    messages: 0,
    conversations: 1,
  });
  assert.ok(!JSON.stringify(entry).includes('夹具'), '审计不含内容');
  // 保留期修改后下一轮生效。
  retentionFromSettings = 7;
  f.insertRun({ status: 'completed', createdAt: NOW - 91 * DAY_MS, finishedAt: NOW - 91 * DAY_MS });
  const next = runAiWorkbenchRetentionCycle({
    services: {
      auditWriter: { write: () => {} },
      settingsService: { readAiWorkbenchRetentionDays: () => retentionFromSettings },
      aiWorkbench: {
        cleanRetention: (input) => {
          cleanCalls.push(input);
          return f.cleanRetention(input);
        },
      },
    },
    log: { warn: () => {} },
  });
  assert.equal(cleanCalls[1].retentionDays, 7, '修改保留期下一轮生效（AC-14-3）');
  assert.equal(next.runs, 1);
});

test('调度轮：清理入口抛错向上抛（由任务侧捕获告警）；服务缺失返回零计数且不写审计', () => {
  assert.deepEqual(
    runAiWorkbenchRetentionCycle({
      services: {},
      log: { warn: () => {} },
    }),
    { cancelled: 0, proposals: 0, events: 0, runs: 0, messages: 0, conversations: 0 },
    '无服务时零计数',
  );
  const audits: Array<Record<string, unknown>> = [];
  assert.throws(
    () =>
      runAiWorkbenchRetentionCycle({
        services: {
          auditWriter: { write: (entry) => void audits.push(entry) },
          aiWorkbench: {
            cleanRetention: () => {
              throw new Error('cleanup failed');
            },
          },
        },
        log: { warn: () => {} },
      }),
    /cleanup failed/,
    '清理失败向上抛，任务侧捕获后只告警',
  );
  assert.equal(audits.length, 0, '失败轮不写汇总审计');
});

test('服务端口 cleanRetention：经真实服务端口触发同一清理链', async (t) => {
  const f = makeFixture(t);
  const runId = f.insertRun({ status: 'completed', createdAt: OLD, finishedAt: OLD });
  const { createAiWorkbenchService } = await import('../src/modules/ai-workbench/service.js');
  const service = createAiWorkbenchService({
    db: f.db,
    readAiConfig: () => ({ baseUrl: '', model: '', apiKey: '' }),
    callTool: {} as Parameters<typeof createAiWorkbenchService>[0]['callTool'],
  });
  const counts = service.cleanRetention({ retentionDays: 90, batchLimit: 500 });
  assert.equal(counts.runs, 1);
  assert.equal(
    Number(
      (
        f.db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_runs WHERE id = ?').get(runId) as {
          n: number;
        }
      ).n,
    ),
    0,
  );
});
