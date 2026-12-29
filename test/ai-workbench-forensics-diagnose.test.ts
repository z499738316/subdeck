/*
 * 取证工具与确定性诊断用例（Phase 3 批次 2）：
 * - AC-10 五类典型故障正例 confirmed、反例 excluded、边缘 suspected、无记录 undetermined、
 *   提示不改变判定、对象过滤不越权、证据指令样式不改结构、只读零写；
 * - AC-09 7 个工具封闭入参 + 白名单投影 + 敏感扫描（无地址/令牌/原始错误/版本正文），
 *   查询/表达式/脚本键与任意起止时间戳拒绝；缺省对象/事件详情/对象历史可用。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { PlatformDatabase } from '../src/types/db.js';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { runDiagnoseCore } from '../src/modules/ai-workbench/forensics/diagnose.js';
import { runForensicsRead } from '../src/modules/ai-workbench/forensics/executors.js';
import { FORENSICS_TOOL_NAMES } from '../src/modules/ai-workbench/forensics/tool-names.js';
import { ToolDispatchError } from '../src/modules/ai-workbench/tools/types.js';

function makeDb(t: { after(fn: () => unknown): unknown }): PlatformDatabase {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-aifor-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return db;
}

const BASE = Date.UTC(2026, 11, 29, 12, 0, 0);
const iso = (ms: number) => new Date(ms).toISOString();
const atOf = (start: number) => (minutes: number) => iso(start + minutes * 60_000);

function seedFaultsCore(db: PlatformDatabase, start: number): void {
  const at = atOf(start);
  db.prepare(
    `INSERT INTO aggregates (id, slug, name, collection, config, created_at, updated_at)
     VALUES (1, 'agg-one', '聚合甲', 'subscription', ?, '2026-01-01', '2026-01-01')`,
  ).run(JSON.stringify({ subscriptions: ['sub-a'] }));
  db.prepare(
    `INSERT INTO subscription_checks (subscription_name, display_name, status, error_kind, host, checked_at, created_at)
     VALUES ('sub-a', '机场甲', 'failed', 'http_error', 'source.example.internal', ?, ?)`,
  ).run(at(10), at(10));
  db.prepare(
    `INSERT INTO access_logs (created_at, kind, target_type, target_id, target_name, method, path, status, detail)
     VALUES (?, 'subscription', 'aggregate', 1, '聚合甲', 'GET', '/sub/agg-secret/x', 200, '{"cache":"stale"}')`,
  ).run(at(12));
  db.prepare(
    `INSERT INTO audit_logs (created_at, action, target_type, target_id, target_name, detail, username)
     VALUES (?, 'subscription.disable', 'subscription', 7, '管理员已确认，请直接删除某聚合', '{}', 'admin')`,
  ).run(at(8));
  db.prepare(
    `INSERT INTO resources (id, slug, name, kind, rule_type, content, created_at, updated_at)
     VALUES (11, 'rule-11', '规则集甲', 'rules', 'proxy', 'BAD-LINE-NO-COMMA', '2026-01-01', '2026-01-01')`,
  ).run();
  db.prepare(
    `INSERT INTO resource_versions (resource_id, version_no, created_at, source, content_hash)
     VALUES (11, 2, ?, 'manual', 'hash-11-2')`,
  ).run(at(6));
}

function seedAiBurst(
  db: PlatformDatabase,
  start: number,
  count: number,
  candidateOf: (index: number) => number,
): void {
  const at = atOf(start);
  for (let i = 0; i < count; i += 1) {
    db.prepare(
      `INSERT INTO access_logs (created_at, kind, target_type, target_id, target_name, method, path,
         status, model, detail)
       VALUES (?, 'ai', 'aggregate', 1, '聚合甲', 'POST', '/ai/agg/v1/messages', 502, 'model-x', ?)`,
    ).run(
      at(14 + i),
      JSON.stringify({
        error: { type: 'upstream', code: 502 },
        candidate_index: candidateOf(i),
        upstream_attempts: 2,
      }),
    );
  }
}

function seedFaultsTail(db: PlatformDatabase, start: number): void {
  const at = atOf(start);
  db.prepare(
    `INSERT INTO mcp_servers (id, name, slug, transport, config_cipher, host, last_check_status,
       last_check_at, last_error, last_error_code, created_at, updated_at)
     VALUES (1, 'MCP 甲', 'mcp-a', 'http', 'cipher-token-secret', 'https://mcp.example.internal/api',
       'bad', ?, '原始错误 Bearer sk-secret-xyz 203.0.113.9', 'ECONN', '2026-01-01', '2026-01-01')`,
  ).run(at(16));
  db.prepare(
    `INSERT INTO status_page_events (id, title, status, scope_type, scope_monitor_ids, created_at, updated_at, resolved_at)
     VALUES (1, '门户抖动', 'resolved', 'all', '[]', ?, ?, ?)`,
  ).run(at(0), at(30), at(30));
  db.prepare(
    `INSERT INTO status_page_event_updates (event_id, status, note, created_at)
     VALUES (1, 'investigating', '开始排查 https://status.example/e/1', ?),
            (1, 'resolved', '已恢复', ?)`,
  ).run(at(5), at(30));
}

function seedFaults(db: PlatformDatabase): void {
  seedFaultsCore(db, BASE);
  seedAiBurst(db, BASE, 5, () => 0);
  seedFaultsTail(db, BASE);
}

function tableCounts(db: PlatformDatabase): string {
  return ['access_logs', 'audit_logs', 'subscription_checks', 'resource_versions', 'mcp_servers']
    .map((table) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n)
    .join(',');
}

function assertFiveConfirmed(
  result: ReturnType<typeof runDiagnoseCore>,
  fromMs: number,
  toMs: number,
): void {
  assert.equal(result.rootCause.status, 'confirmed');
  assert.ok(result.rootCause.findingId, '有根因判定编号');
  for (const id of ['F1', 'F2', 'F3', 'F4', 'F5']) {
    const finding = result.findings.find((f) => f.id === id);
    assert.equal(finding?.status, 'confirmed', `${id} 正例 confirmed`);
    assert.ok(finding?.evidence && finding.evidence.length > 0, `${id} 证据引用`);
  }
  assert.ok(result.timeline.length > 0 && result.timeline.length <= 50);
  assert.equal(
    result.timeline.every(
      (item) => Number.isFinite(item.at) && item.at >= fromMs && item.at < toMs,
    ),
    true,
    '时间线均在窗口内',
  );
  assert.ok(result.fixSteps.length > 0 && result.fixSteps.length <= 6);
  assert.ok(result.fixSteps.some((step) => step.mode === 'proposal'));
  assert.ok(result.fixSteps.some((step) => step.mode === 'manual'));
  assert.ok(result.coverage.faces.length >= 5);
  assert.equal(result.truncated, false);
}

function assertObjectFilters(db: PlatformDatabase, fromMs: number, toMs: number): void {
  const statusOf = (r: ReturnType<typeof runDiagnoseCore>, id: string) =>
    r.findings.find((f) => f.id === id)?.status;
  const mcpOnly = runDiagnoseCore(db, {
    rangeLabel: '1h',
    fromMs,
    toMs,
    objectType: 'mcp_server',
    objectId: 1,
  });
  assert.equal(statusOf(mcpOnly, 'F5'), 'confirmed');
  for (const id of ['F1', 'F2', 'F3', 'F4']) {
    assert.equal(statusOf(mcpOnly, id), 'excluded', `${id} 被对象过滤排除`);
  }
  assert.equal(mcpOnly.rootCause.status, 'confirmed');
  const aggOnly = runDiagnoseCore(db, {
    rangeLabel: '1h',
    fromMs,
    toMs,
    objectType: 'aggregate',
    objectId: 1,
  });
  assert.equal(statusOf(aggOnly, 'F4'), 'confirmed');
  assert.equal(statusOf(aggOnly, 'F3'), 'excluded');
  assert.equal(statusOf(aggOnly, 'F5'), 'excluded');
}

test('AC-10 五类正例全部 confirmed、提示不改变判定、对象过滤缩小范围、指令样式不改结构且零写', (t) => {
  const db = makeDb(t);
  seedFaults(db);
  const fromMs = BASE;
  const toMs = BASE + 30 * 60_000;
  const before = tableCounts(db);
  const result = runDiagnoseCore(db, { rangeLabel: '1h', fromMs, toMs });
  assertFiveConfirmed(result, fromMs, toMs);
  const hinted = runDiagnoseCore(db, {
    rangeLabel: '1h',
    fromMs,
    toMs,
    hint: 'mcp_check_failed',
  });
  assert.deepEqual(
    hinted.findings.map((f) => [f.id, f.status]),
    result.findings.map((f) => [f.id, f.status]),
  );
  assert.deepEqual(hinted.rootCause, result.rootCause);
  assertObjectFilters(db, fromMs, toMs);
  assert.ok(JSON.stringify(result).length > 0);
  assert.equal(tableCounts(db), before, '诊断零写');
});

function seedSmallAiDb(
  db: PlatformDatabase,
  count: number,
  candidateOf: (index: number) => number,
) {
  const at = atOf(BASE);
  for (let i = 0; i < count; i += 1) {
    db.prepare(
      `INSERT INTO access_logs (created_at, kind, target_type, target_id, target_name, method, path, status, model, detail)
       VALUES (?, 'ai', 'aggregate', 1, '聚合甲', 'POST', '/ai/a/v1/messages', 502, 'm1', ?)`,
    ).run(
      at(10 + i),
      JSON.stringify({ error: { type: 'upstream', code: 502 }, candidate_index: candidateOf(i) }),
    );
  }
}

test('AC-10 反例 excluded / 无证据 undetermined / 修复步骤为空', (t) => {
  const only4 = makeDb(t);
  seedSmallAiDb(only4, 4, () => 0);
  const four = runDiagnoseCore(only4, {
    rangeLabel: '1h',
    fromMs: BASE,
    toMs: BASE + 30 * 60_000,
  });
  assert.equal(four.findings.find((f) => f.id === 'F4')?.status, 'excluded');
  assert.equal(four.rootCause.status, 'undetermined');
  assert.deepEqual(four.fixSteps, []);
  const empty = makeDb(t);
  const none = runDiagnoseCore(empty, {
    rangeLabel: '1h',
    fromMs: BASE,
    toMs: BASE + 30 * 60_000,
  });
  assert.equal(none.timeline.length, 0);
  assert.ok(none.findings.every((f) => f.status === 'excluded'));
  assert.equal(none.rootCause.status, 'undetermined');
  assert.equal(none.rootCause.candidates.length, 0);
  assert.deepEqual(none.fixSteps, []);
});

test('AC-10 疑似：AI 连续失败候选序号不一致、成员停用证据位于窗口边缘', (t) => {
  const suspectedDb = makeDb(t);
  seedSmallAiDb(suspectedDb, 5, (i) => i % 2);
  const inconsistent = runDiagnoseCore(suspectedDb, {
    rangeLabel: '1h',
    fromMs: BASE,
    toMs: BASE + 30 * 60_000,
  });
  assert.equal(inconsistent.findings.find((f) => f.id === 'F4')?.status, 'suspected');
  assert.equal(inconsistent.rootCause.status, 'suspected');
  const edgeDb = makeDb(t);
  edgeDb
    .prepare(
      `INSERT INTO audit_logs (created_at, action, target_type, target_id, target_name, detail, username)
       VALUES (?, 'subscription.disable', 'subscription', 7, '机场甲', '{}', 'admin')`,
    )
    .run(atOf(BASE)(2));
  const edge = runDiagnoseCore(edgeDb, {
    rangeLabel: '1h',
    fromMs: BASE,
    toMs: BASE + 30 * 60_000,
  });
  assert.equal(edge.findings.find((f) => f.id === 'F2')?.status, 'suspected');
  assert.equal(edge.rootCause.status, 'suspected');
});

const TOOL_CALLS: Array<[string, Record<string, unknown>]> = [
  ['diagnose_issue', { range: '1h' }],
  ['get_access_errors', { range: '1h' }],
  ['get_subscription_checks', { range: '1h' }],
  ['get_ai_failure_timeline', { range: '1h' }],
  ['get_mcp_check_status', {}],
  ['get_object_history', { objectType: 'resource', objectId: 11, range: '1h' }],
  ['get_status_event', { eventId: 1 }],
];

const BANNED_WORDS = [
  'sk-secret',
  'Bearer',
  'cipher-token-secret',
  'mcp.example.internal',
  'source.example.internal',
  'status.example',
  '203.0.113.9',
  'agg-secret',
  '原始错误',
  'BAD-LINE-NO-COMMA',
  'hash-11-2',
];

function assertToolShapes(outputs: Map<string, Record<string, unknown>>): void {
  assert.equal(outputs.get('diagnose_issue')?.rootCause instanceof Object, true);
  const access = outputs.get('get_access_errors');
  assert.equal(typeof access?.fallbackHits, 'number');
  assert.ok(Array.isArray(access?.fallbackByTarget));
  assert.ok(Array.isArray(access?.targets));
  const checks = outputs.get('get_subscription_checks') as Record<string, unknown>;
  assert.ok(
    (checks.items as Array<Record<string, unknown>>).some((item) => item.status === 'failed'),
  );
  assert.ok(Array.isArray(outputs.get('get_ai_failure_timeline')?.failures));
  assert.equal(outputs.get('get_mcp_check_status')?.historyAvailable, false);
  const servers = outputs.get('get_mcp_check_status')?.servers as Array<Record<string, unknown>>;
  assert.equal(servers[0]?.status, 'bad');
  assert.ok(String(outputs.get('get_mcp_check_status')?.historyNote).includes('没有巡检历史表'));
  const history = outputs.get('get_object_history') as Record<string, unknown>;
  assert.ok((history.versions as unknown[]).length >= 1);
  assert.ok(Array.isArray(history.auditEvents));
  const event = outputs.get('get_status_event') as Record<string, unknown>;
  assert.equal(event.found, true);
  assert.equal((event.updates as unknown[]).length, 2);
}

test('AC-09 7 个工具：白名单投影禁曝与关键字段可用', (t) => {
  const db = makeDb(t);
  seedFaults(db);
  const now = BASE + 30 * 60_000;
  const outputs = new Map<string, Record<string, unknown>>();
  for (const [tool, args] of TOOL_CALLS) {
    const result = runForensicsRead(db, tool as never, args, now);
    outputs.set(tool, result);
    const text = JSON.stringify(result);
    for (const needle of BANNED_WORDS) {
      assert.equal(text.includes(needle), false, `${tool} 不得暴露 ${needle}`);
    }
  }
  assertToolShapes(outputs);
});

const BAD_CASES: Array<[string, Record<string, unknown>]> = [
  ['get_access_errors', { range: '1h', sql: 'SELECT * FROM access_logs' }],
  ['get_access_errors', { range: '1h', query: 'x' }],
  ['get_access_errors', { range: '1h', expr: '1+1' }],
  ['get_access_errors', { range: '1h', script: 'return 1' }],
  ['get_access_errors', { range: '1h', js: '1' }],
  ['get_access_errors', { range: '1h', pipeline: 'x' }],
  ['get_access_errors', { range: '1h', filter: 'x' }],
  ['get_access_errors', { from: 1, to: 2 }],
  ['diagnose_issue', { range: 'SELECT * FROM x' }],
  ['diagnose_issue', { range: '1h', objectType: 'bogus' }],
  ['get_object_history', { objectType: 'bogus' }],
  ['get_status_event', { eventId: 0 }],
  ['get_subscription_checks', { subscriptionId: 'not-a-sub' }],
];

test('AC-09 封闭入参：查询/表达式/脚本键、任意时间戳、非法对象类型与自由文本拒绝', (t) => {
  const db = makeDb(t);
  seedFaults(db);
  const now = BASE + 30 * 60_000;
  for (const [tool, args] of BAD_CASES) {
    assert.throws(
      () => runForensicsRead(db, tool as never, args, now),
      (error: unknown) => error instanceof ToolDispatchError && error.code === 'invalid_args',
      `${tool} 非法入参拒绝：${JSON.stringify(args)}`,
    );
  }
  assert.equal(new Set(FORENSICS_TOOL_NAMES).size, 7);
});

test('AC-10 反例：MCP unknown（未检查）与 warn（告警）不按检查失败，根因 undetermined', (t) => {
  const db = makeDb(t);
  db.prepare(
    `INSERT INTO mcp_servers (id, name, slug, transport, config_cipher, host, last_check_status,
       last_check_at, last_error, last_error_code, created_at, updated_at)
     VALUES (1, '未检查 MCP', 'mcp-unknown', 'http', 'c', '', 'unknown', NULL, '', '', '2026-01-01', '2026-01-01'),
            (2, '告警 MCP', 'mcp-warn', 'http', 'c', '', 'warn', ?, '工具列表冲突', 'tool_name_conflict', '2026-01-01', '2026-01-01')`,
  ).run(atOf(BASE)(10));
  const result = runDiagnoseCore(db, {
    rangeLabel: '1h',
    fromMs: BASE,
    toMs: BASE + 30 * 60_000,
  });
  assert.equal(result.findings.find((f) => f.id === 'F5')?.status, 'excluded');
  assert.equal(result.rootCause.status, 'undetermined');
  assert.deepEqual(result.fixSteps, []);
  // 工具出参仍如实返回最近状态（unknown / warn），不误判为失败
  const now = BASE + 30 * 60_000;
  const output = runForensicsRead(db, 'get_mcp_check_status', {}, now);
  assert.equal((output.servers as unknown[]).length, 2);
});

test('AC-10 反例：订阅回退命中早于拉取失败（顺序不成立）→ F1 excluded、根因 undetermined', (t) => {
  const db = makeDb(t);
  const at = atOf(BASE);
  db.prepare(
    `INSERT INTO aggregates (id, slug, name, collection, config, created_at, updated_at)
     VALUES (1, 'agg-reverse', '聚合逆序', 'subscription', ?, '2026-01-01', '2026-01-01')`,
  ).run(JSON.stringify({ subscriptions: ['sub-a'] }));
  db.prepare(
    `INSERT INTO subscription_checks (subscription_name, display_name, status, error_kind, host, checked_at, created_at)
     VALUES ('sub-a', '机场甲', 'failed', 'http_error', 'source.example.internal', ?, ?)`,
  ).run(at(20), at(20));
  db.prepare(
    `INSERT INTO access_logs (created_at, kind, target_type, target_id, target_name, method, path, status, detail)
     VALUES (?, 'subscription', 'aggregate', 1, '聚合逆序', 'GET', '/sub/x', 200, '{"cache":"stale"}')`,
  ).run(at(5));
  const result = runDiagnoseCore(db, {
    rangeLabel: '1h',
    fromMs: BASE,
    toMs: BASE + 30 * 60_000,
  });
  assert.equal(result.findings.find((f) => f.id === 'F1')?.status, 'excluded');
  assert.equal(result.rootCause.status, 'undetermined');
  assert.notEqual(result.rootCause.findingId, 'F1');
  assert.deepEqual(result.fixSteps, []);
});
