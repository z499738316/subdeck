/*
 * 复盘草稿与看板读数用例（Phase 3 批次 2）：
 * - AC-06 事件未恢复不生成、恢复后生成恰一次、追加说明再生成、五段顺序、证据可定位、
 *   markdown 不覆盖、updated_at 不变、无记录不编造、停用/悬空/总开关、投递摘要标题、审计；
 * - AC-07 读数 6 指标键 × 4 窗口（12/24/28/30 点）、汇总逐项相等、保留期缺桶 null、
 *   保留期内空桶 0、空库 200 形状（empty / points=[] / coverageNote）、不维护 content。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { PlatformDatabase } from '../src/types/db.js';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import {
  evaluateOutputs,
  evaluateOutputsForEvent,
} from '../src/modules/ai-workbench/outputs/engine.js';
import { resetOutputEngineState } from '../src/modules/ai-workbench/outputs/engine-state.js';
import { resetOutputDeliveryStateForTest } from '../src/modules/ai-workbench/outputs/summary-delivery.js';
import { OUTPUT_AUDIT_ACTIONS } from '../src/modules/ai-workbench/outputs/audit.js';
import { getOutputRow } from '../src/modules/ai-workbench/outputs/store.js';
import { readingsBucketsOf } from '../src/modules/ai-workbench/outputs/windows.js';
import {
  computeReadings,
  getOutputReadingsView,
} from '../src/modules/ai-workbench/outputs/readings.js';

function makeDb(t: { after(fn: () => unknown): unknown }): PlatformDatabase {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-aiout-pm-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return db;
}

function addOutput(
  db: PlatformDatabase,
  input: { type: string; title: string; definition: unknown; delivery?: unknown },
): number {
  const info = db
    .prepare(
      `INSERT INTO ai_workbench_outputs
         (type, title, definition, schedule, delivery, enabled, content, last_generated_at,
          created_by, created_at, updated_at)
       VALUES (?, ?, ?, NULL, ?, 1, NULL, NULL, 'proposal', 10, 10)`,
    )
    .run(
      input.type,
      input.title,
      JSON.stringify(input.definition),
      JSON.stringify(input.delivery ?? {}),
    );
  return Number(info.lastInsertRowid);
}

const iso = (ms: number) => new Date(ms).toISOString();

function seedEvent(
  db: PlatformDatabase,
  input: { id: number; title: string; status: string; created: number; resolved?: number },
): void {
  db.prepare(
    `INSERT INTO status_page_events
       (id, title, status, scope_type, scope_monitor_ids, scope_group, created_at, updated_at, resolved_at)
     VALUES (?, ?, ?, 'monitors', '[1, 2]', '', ?, ?, ?)`,
  ).run(
    input.id,
    input.title,
    input.status,
    iso(input.created),
    iso(input.resolved ?? input.created),
    input.resolved ? iso(input.resolved) : null,
  );
}

function addEventUpdate(
  db: PlatformDatabase,
  eventId: number,
  status: string,
  note: string,
  at: number,
): void {
  db.prepare(
    'INSERT INTO status_page_event_updates (event_id, status, note, created_at) VALUES (?, ?, ?, ?)',
  ).run(eventId, status, note, iso(at));
}

function seedPostmortemFaults(db: PlatformDatabase, created: number, resolved: number): void {
  db.prepare(
    `INSERT INTO service_monitors
       (id, name, name_key, type, target_cipher, target_summary_cipher, created_at, updated_at)
     VALUES (1, '门户监控', 'portal', 'http', 'c', 's', '2026-01-01', '2026-01-01'),
            (2, '网关监控', 'gw', 'http', 'c', 's', '2026-01-01', '2026-01-01')`,
  ).run();
  db.prepare(
    `INSERT INTO service_heartbeats (monitor_id, status, checked_at)
     VALUES (1, 'up', ?), (1, 'down', ?), (2, 'up', ?), (2, 'down', ?)`,
  ).run(iso(created + 10_000), iso(created + 40_000), iso(created + 20_000), iso(created + 60_000));
  seedEvent(db, { id: 1, title: '门户抖动', status: 'resolved', created, resolved });
  addEventUpdate(db, 1, 'investigating', '开始排查', created + 30_000);
  addEventUpdate(db, 1, 'identified', '定位到订阅源', created + 60_000);
  addEventUpdate(db, 1, 'resolved', '已恢复', resolved);
  db.prepare(
    `INSERT INTO audit_logs (created_at, action, target_type, target_id, target_name, detail, username)
     VALUES (?, 'subscription.disable', 'subscription', 7, '机场A', '{}', 'admin')`,
  ).run(iso(created + 90_000));
  db.prepare(
    `INSERT INTO subscription_checks (subscription_name, display_name, status, error_kind, checked_at, created_at)
     VALUES ('sub-a', '机场A', 'failed', 'http_error', ?, ?)`,
  ).run(iso(created + 100_000), iso(created + 100_000));
  db.prepare(
    `INSERT INTO access_logs (created_at, kind, target_type, target_name, method, path, status, detail)
     VALUES (?, 'ai', 'aggregate', '聚合', 'POST', '/ai/x/v1/messages', 502, '{"error":{"type":"upstream"}}')`,
  ).run(iso(created + 120_000));
  db.prepare(
    `INSERT INTO access_logs (created_at, kind, target_type, target_name, method, path, status, bytes)
     VALUES (?, 'sub', 'aggregate', '聚合', 'GET', '/sub/x', 500, 10),
            (?, 'sub', 'aggregate', '聚合', 'GET', '/sub/x', 502, 10)`,
  ).run(iso(created + 150_000), iso(created + 160_000));
  db.prepare(
    `INSERT INTO notification_channels (id, name, type, enabled, config_encrypted, created_at, updated_at)
     VALUES (1, '渠道一', 'webhook', 1, '', '2026-01-01', '2026-01-01')`,
  ).run();
}

interface PostmortemWorld {
  db: PlatformDatabase;
  now: number;
  created: number;
  postmortemId: number;
  audit: Array<Record<string, unknown>>;
  deliveries: Array<{ channelId: number; title: string; body: string; eventType: string }>;
  deps: {
    db: PlatformDatabase;
    clock: () => number;
    warn: () => undefined;
    audit: { write: (e: Record<string, unknown>) => void };
    deliverToChannel: (p: {
      channelId: number;
      title: string;
      body: string;
      eventType: string;
    }) => { ok: boolean; retryable: boolean; errorKind: string };
  };
}

function setupPostmortem(t: { after(fn: () => unknown): unknown }): PostmortemWorld {
  resetOutputEngineState();
  resetOutputDeliveryStateForTest();
  const db = makeDb(t);
  const now = new Date(2026, 11, 29, 12, 0, 0).getTime();
  const created = now - 2 * 3_600_000;
  const resolved = now - 5 * 60_000;
  db.prepare(
    "INSERT INTO settings (key, value) VALUES ('ai_trigger_scheduler_enabled', '1')",
  ).run();
  seedPostmortemFaults(db, created, resolved);
  const postmortemId = addOutput(db, {
    type: 'postmortem',
    title: '门户抖动复盘',
    definition: { markdown: '# 人工正文\n\n- 不应被覆盖', sourceEventId: 1 },
    delivery: { channelIds: [1], deepLink: false },
  });
  const audit: Array<Record<string, unknown>> = [];
  const deliveries: PostmortemWorld['deliveries'] = [];
  const deps = {
    db,
    clock: () => now,
    warn: () => undefined,
    audit: { write: (e: Record<string, unknown>) => audit.push(e) },
    deliverToChannel: (p: PostmortemWorld['deliveries'][number]) => {
      deliveries.push(p);
      return { ok: true, retryable: false, errorKind: '' };
    },
  };
  return { db, now, created, postmortemId, audit, deliveries, deps };
}

function assertDraftContent(content: string): void {
  const sections = ['## 时间线', '## 影响面', '## 根因', '## 处置', '## 改进项'];
  const idx = sections.map((s) => content.indexOf(s));
  assert.ok(idx.every((i) => i >= 0) && [...idx].sort((a, b) => a - b).join() === idx.join());
  for (const needle of [
    'status_page_event_updates:1:0',
    'service_heartbeats:',
    'audit_logs:',
    'subscription_checks:',
    'access_logs:',
  ]) {
    assert.ok(content.includes(needle), `证据可定位 ${needle}`);
  }
  assert.ok(content.includes('订阅源失败回退') || content.includes('成员停用'), '根因引用诊断');
  assert.ok(content.includes('建议，待确认：'), '改进项带建议待确认');
  assert.ok(content.includes('窗口内'), '影响面错误率');
}

test('AC-06 复盘草稿：事件恢复驱动、五段确定性、证据定位、markdown 不覆盖、投递标题', async (t) => {
  const world = setupPostmortem(t);
  const first = await evaluateOutputsForEvent(world.deps, 1);
  assert.equal(first.generated, 1, '事件恢复后生成恰一次');
  const row = getOutputRow(world.db, world.postmortemId);
  assert.equal(row?.last_generated_at, world.now);
  assert.equal(row?.updated_at, 10, 'updated_at 不变');
  assert.equal(
    JSON.parse(String(row?.definition)).markdown,
    '# 人工正文\n\n- 不应被覆盖',
    'markdown 不被覆盖',
  );
  assertDraftContent(String(row?.content));
  const gen = world.audit.filter((e) => e.action === OUTPUT_AUDIT_ACTIONS.generated);
  assert.equal(gen.length, 1);
  assert.equal((gen[0].detail as Record<string, unknown>).source, 'event');
  assert.equal((gen[0].detail as Record<string, unknown>).eventId, 1);
  assert.equal(JSON.stringify(gen[0]).includes('时间线'), false, '审计不含正文');
  assert.equal(world.deliveries.length, 1);
  assert.equal(world.deliveries[0].title, '复盘取证草稿 · 门户抖动复盘');
  assert.equal(world.deliveries[0].eventType, 'ai_output_digest');
  assert.ok(world.deliveries[0].body.length <= 1000);
});

test('AC-06 复盘草稿：无更新不重复、追加说明再生成、调查中不预生成', async (t) => {
  const world = setupPostmortem(t);
  await evaluateOutputsForEvent(world.deps, 1);
  const repeat = await evaluateOutputsForEvent(
    { ...world.deps, clock: () => world.now + 60_000 },
    1,
  );
  assert.equal(repeat.generated, 0, '同一事件无更新不重复生成');
  const later = world.now + 120_000;
  addEventUpdate(world.db, 1, 'resolved', '补充：缓存已清理', later - 60_000);
  world.db
    .prepare('UPDATE status_page_events SET updated_at = ? WHERE id = 1')
    .run(iso(later - 60_000));
  const second = await evaluateOutputsForEvent({ ...world.deps, clock: () => later }, 1);
  assert.equal(second.generated, 1, '追加说明后再生成恰一次');
  assert.ok(
    String(getOutputRow(world.db, world.postmortemId)?.content).includes('补充：缓存已清理'),
  );
  seedEvent(world.db, {
    id: 2,
    title: '调查中事件',
    status: 'investigating',
    created: world.created + 180_000,
  });
  const pendingId = addOutput(world.db, {
    type: 'postmortem',
    title: '调查中复盘',
    definition: { markdown: '# 正文', sourceEventId: 2 },
  });
  const pending = await evaluateOutputsForEvent({ ...world.deps, clock: () => later + 60_000 }, 2);
  assert.equal(pending.generated, 0);
  assert.equal(getOutputRow(world.db, pendingId)?.content, null);
});

test('AC-06 复盘草稿：无记录不编造、创建时已恢复由周期兜底补生成', async (t) => {
  const world = setupPostmortem(t);
  world.db
    .prepare('UPDATE ai_workbench_outputs SET enabled = 0 WHERE id = ?')
    .run(world.postmortemId);
  const quietAt = world.now + 300_000;
  seedEvent(world.db, {
    id: 3,
    title: '安静事件',
    status: 'resolved',
    created: quietAt - 1000,
    resolved: quietAt,
  });
  // 含 unknown（未检查）与 warn（告警）MCP 行：不按检查失败，不应让根因变疑似
  world.db
    .prepare(
      `INSERT INTO mcp_servers (id, name, slug, transport, config_cipher, host, last_check_status,
         last_check_at, last_error, last_error_code, created_at, updated_at)
       VALUES (21, '未检查 MCP', 'mcp-u', 'http', 'c', '', 'unknown', NULL, '', '', '2026-01-01', '2026-01-01'),
              (22, '告警 MCP', 'mcp-w', 'http', 'c', '', 'warn', ?, '冲突', 'tool_name_conflict', '2026-01-01', '2026-01-01')`,
    )
    .run(iso(world.now));
  const quietId = addOutput(world.db, {
    type: 'postmortem',
    title: '安静复盘',
    definition: { markdown: '# 正文', sourceEventId: 3 },
  });
  const quietDeps = { ...world.deps, clock: () => quietAt + 1000 };
  const periodic = await evaluateOutputs(quietDeps);
  assert.equal(periodic.generated, 1, '创建时事件已恢复 → 周期兜底生成');
  const quiet = await evaluateOutputsForEvent(quietDeps, 3);
  assert.equal(quiet.generated, 0, '同一事件重复评估不重复生成');
  const quietContent = String(getOutputRow(world.db, quietId)?.content);
  assert.ok(quietContent.includes('- 本期无相关记录'));
  assert.ok(quietContent.includes('判定：待分析'));
  assert.ok(quietContent.includes('- 待补充'));
  assert.equal(quietContent.includes('建议，待确认：'), false, '未确定不臆造改进项');
});

function addReadingLog(
  db: PlatformDatabase,
  input: {
    at: number;
    kind: string;
    status: number;
    bytes: number;
    method?: string;
    path?: string;
    detail?: unknown;
  },
): void {
  db.prepare(
    `INSERT INTO access_logs (created_at, kind, target_type, target_name, method, path, status,
       bytes, detail)
     VALUES (?, ?, 'aggregate', '聚合', ?, ?, ?, ?, ?)`,
  ).run(
    iso(input.at),
    input.kind,
    input.method ?? 'GET',
    input.path ?? '/sub/x',
    input.status,
    input.bytes,
    JSON.stringify(input.detail ?? {}),
  );
}

function seedReadingLogs(db: PlatformDatabase, now: number): void {
  addReadingLog(db, { at: now - 10 * 60_000, kind: 'sub', status: 200, bytes: 0 });
  addReadingLog(db, { at: now - 2 * 3_600_000, kind: 'sub', status: 200, bytes: 100 });
  addReadingLog(db, { at: now - 3 * 3_600_000, kind: 'sub', status: 502, bytes: 50 });
  addReadingLog(db, {
    at: now - 4 * 3_600_000,
    kind: 'ai',
    status: 200,
    bytes: 20,
    method: 'POST',
    path: '/v1/chat/completions',
    detail: { cost: 0.25 },
  });
  addReadingLog(db, {
    at: now - 5 * 3_600_000,
    kind: 'ai',
    status: 500,
    bytes: 30,
    method: 'POST',
    path: '/v1/chat/completions',
    detail: { cost: 9 },
  });
}

function seedWidget(db: PlatformDatabase, title: string, range = '24h'): number {
  return addOutput(db, {
    type: 'widget',
    title,
    definition: {
      metrics: [
        'traffic.requests',
        'traffic.bytes',
        'traffic.errors',
        'ai.requests',
        'ai.errors',
        'ai.cost',
      ],
      range,
      display: { chart: 'line' },
    },
  });
}

function assertReadingsRanges(db: PlatformDatabase, widgetId: number, now: number): void {
  const row = getOutputRow(db, widgetId);
  assert.ok(row);
  const expectedPoints: Record<string, { count: number; step: number }> = {
    '1h': { count: 12, step: 5 * 60_000 },
    '24h': { count: 24, step: 3_600_000 },
    '7d': { count: 28, step: 6 * 3_600_000 },
    '30d': { count: 30, step: 86_400_000 },
  };
  for (const [range, expected] of Object.entries(expectedPoints)) {
    const def = JSON.parse(String(row.definition)) as Record<string, unknown>;
    const view = computeReadings(
      db,
      { id: widgetId, definition: JSON.stringify({ ...def, range }) },
      now,
    );
    assert.equal(view.range, range);
    assert.equal(view.granularityMs, expected.step, `${range} 粒度`);
    assert.equal(view.metrics.length, 6, '每键一个序列');
    for (const series of view.metrics) {
      assert.equal(series.points.length, expected.count, `${range} ${series.key} 点数`);
    }
    if (range !== '24h') continue;
    const map = new Map(view.metrics.map((m) => [m.key, m]));
    assert.equal(map.get('traffic.requests')?.summary?.total, 5);
    assert.equal(map.get('traffic.bytes')?.summary?.total, 200);
    assert.equal(map.get('traffic.errors')?.summary?.total, 2);
    assert.equal(map.get('ai.requests')?.summary?.total, 2);
    assert.equal(map.get('ai.errors')?.summary?.total, 1);
    assert.equal(map.get('ai.cost')?.summary?.total, 0.25);
    assert.equal(map.get('traffic.requests')?.missing, false);
    assert.ok((map.get('traffic.requests')?.points ?? []).every((p) => p.value !== null));
    assert.ok(
      (map.get('traffic.requests')?.points ?? []).some((p) => p.value === 0),
      '空桶为 0',
    );
  }
}

test('AC-07 读数：6 指标键 × 4 窗口、12/24/28/30 点、数值汇总逐项相等', (t) => {
  const db = makeDb(t);
  const now = new Date(2026, 11, 29, 12, 0, 0).getTime();
  seedReadingLogs(db, now);
  const widgetId = seedWidget(db, '六键看板');
  assertReadingsRanges(db, widgetId, now);
});

test('AC-07 读数：保留期缺桶 null、保留期内空桶 0、全过期与空库形状', (t) => {
  const db = makeDb(t);
  const now = new Date(2026, 11, 29, 12, 0, 0).getTime();
  seedReadingLogs(db, now);
  const widgetId = seedWidget(db, '六键看板');
  const row = getOutputRow(db, widgetId);
  assert.ok(row);
  db.prepare("INSERT INTO settings (key, value) VALUES ('log_retention_days', '1')").run();
  const partialDef = JSON.parse(String(row.definition)) as Record<string, unknown>;
  const partial = computeReadings(
    db,
    { id: widgetId, definition: JSON.stringify({ ...partialDef, range: '7d' }) },
    now,
  );
  assert.equal(partial.empty, false);
  assert.ok(partial.coverageNote?.startsWith('数据仅覆盖 '));
  const series = partial.metrics[0];
  assert.ok(
    series.points.some((p) => p.value === null),
    '保留期外桶缺数据',
  );
  assert.ok(series.missing);
  assert.ok(
    series.points.some((p) => p.value === 0),
    '保留期内空桶真实 0',
  );
  const emptyDb = makeDb(t);
  seedWidget(emptyDb, '空看板', '1h');
  const emptyView = computeReadings(
    emptyDb,
    {
      id: 1,
      definition: JSON.stringify({ metrics: ['traffic.requests', 'ai.cost'], range: '1h' }),
    },
    now,
  );
  assert.equal(emptyView.empty, true);
  for (const item of emptyView.metrics) {
    assert.deepEqual(item.points, []);
    assert.equal(item.summary, null);
    assert.equal(item.missing, true);
  }
  assert.ok(emptyView.coverageNote && emptyView.coverageNote.length > 0);
});

test('AC-07 读数查询入口：不存在 / 非看板 / 看板可查、widget 不写 content', (t) => {
  const db = makeDb(t);
  const now = new Date(2026, 11, 29, 12, 0, 0).getTime();
  const widgetId = seedWidget(db, '查询看板', '1h');
  const reportId = addOutput(db, {
    type: 'report',
    title: '报表',
    definition: { reportKind: 'traffic', period: 'day' },
  });
  assert.deepEqual(getOutputReadingsView(db, 999999, now), { ok: false, reason: 'not_found' });
  assert.deepEqual(getOutputReadingsView(db, reportId, now), { ok: false, reason: 'wrong_type' });
  assert.equal(getOutputReadingsView(db, widgetId, now).ok, true);
  const row = getOutputRow(db, widgetId);
  assert.equal(row?.content, null);
  assert.equal(row?.last_generated_at, null);
});

test('AC-06/C1 复盘行级预检：非法定义跳过不生成草稿，每次启动 1 条审计，reset 后再 1 条', async (t) => {
  const world = setupPostmortem(t);
  world.db
    .prepare('UPDATE ai_workbench_outputs SET enabled = 0 WHERE id = ?')
    .run(world.postmortemId);
  const at = world.now + 600_000;
  seedEvent(world.db, {
    id: 4,
    title: '非法定义事件',
    status: 'resolved',
    created: at - 1000,
    resolved: at,
  });
  const id = addOutput(world.db, {
    type: 'postmortem',
    title: '非法定义复盘',
    definition: { markdown: '见 https://example.com/leak', sourceEventId: 4 },
  });
  const warns: Array<{ message: string; fields?: Record<string, unknown> }> = [];
  const audit: Array<Record<string, unknown>> = [];
  const deps = {
    ...world.deps,
    clock: () => at + 1000,
    warn: (message: string, fields?: Record<string, unknown>) => warns.push({ message, fields }),
    audit: { write: (e: Record<string, unknown>) => audit.push(e) },
  };
  const first = await evaluateOutputsForEvent(deps, 4);
  assert.equal(first.generated, 0);
  assert.equal(first.failed, 0);
  assert.equal(first.skipped, 1, '行级预检跳过语义');
  assert.equal(getOutputRow(world.db, id)?.content, null, '非法定义不生成草稿');
  const failed = () => audit.filter((e) => e.action === OUTPUT_AUDIT_ACTIONS.generateFailed);
  assert.equal(failed().length, 1);
  assert.equal((failed()[0].detail as Record<string, unknown>).failureKind, 'invalid_definition');
  assert.equal(
    warns.filter((w) => w.message.includes('行级预检')).length,
    1,
    '本次启动首次告警一次',
  );
  const second = await evaluateOutputsForEvent({ ...deps, clock: () => at + 61_000 }, 4);
  assert.equal(second.failed, 0);
  assert.equal(second.skipped, 1);
  assert.equal(failed().length, 1, '同一次启动重复评估不新增审计');
  resetOutputEngineState();
  const third = await evaluateOutputsForEvent({ ...deps, clock: () => at + 121_000 }, 4);
  assert.equal(third.skipped, 1);
  assert.equal(failed().length, 2, 'reset（模拟重启）后再 1 条');
  assert.equal(warns.filter((w) => w.message.includes('行级预检')).length, 2);
  assert.equal(
    audit.some((e) => e.action === OUTPUT_AUDIT_ACTIONS.generated),
    false,
  );
  assert.equal(
    world.audit.filter((e) => e.action === OUTPUT_AUDIT_ACTIONS.generateFailed).length,
    0,
  );
});

test('AC-07 读数 30d 逐点核对：按本地日桶对齐，指定日桶数值精确匹配', (t) => {
  const db = makeDb(t);
  const now = new Date(2026, 11, 29, 12, 0, 0).getTime();
  const buckets = readingsBucketsOf('30d', now);
  addReadingLog(db, { at: buckets.starts[2] + 12 * 3_600_000, kind: 'sub', status: 200, bytes: 1 });
  addReadingLog(db, { at: buckets.starts[29] + 60_000, kind: 'sub', status: 500, bytes: 2 });
  addReadingLog(db, { at: buckets.windowStart - 60_000, kind: 'sub', status: 200, bytes: 3 });
  const widgetId = addOutput(db, {
    type: 'widget',
    title: '30d 看板',
    definition: {
      metrics: ['traffic.requests', 'traffic.errors'],
      range: '30d',
      display: { chart: 'bar' },
    },
  });
  const row = getOutputRow(db, widgetId);
  assert.ok(row);
  const view = computeReadings(db, { id: widgetId, definition: String(row.definition) }, now);
  const req = view.metrics.find((m) => m.key === 'traffic.requests');
  const err = view.metrics.find((m) => m.key === 'traffic.errors');
  assert.ok(req && err);
  assert.equal(req.points.length, 30);
  const values = req.points.map((p) => p.value);
  assert.deepEqual(
    values,
    Array.from({ length: 30 }, (_, i) => (i === 2 || i === 29 ? 1 : 0)),
    '请求数逐点精确匹配（窗口外日志不计）',
  );
  assert.deepEqual(
    err.points.map((p) => p.value),
    Array.from({ length: 30 }, (_, i) => (i === 29 ? 1 : 0)),
    '错误数逐点精确匹配',
  );
  assert.deepEqual(req.summary, { total: 2, peak: 1, trough: 0 });
  assert.deepEqual(err.summary, { total: 1, peak: 1, trough: 0 });
  assert.equal(req.points[2].at, buckets.starts[2]);
  assert.equal(view.granularityMs, 86_400_000);
});

test('r6 复盘构建 failureKind 透传：event_not_resolved / event_missing / 未知非枚举 → internal_error；抛错仍 internal_error', async (t) => {
  type Build = (db: never, eventId: number, title: string, now: number) => never;
  const cases: Array<[string, () => unknown, string]> = [
    [
      'event_not_resolved',
      () => ({ ok: false, failureKind: 'event_not_resolved' }),
      'event_not_resolved',
    ],
    ['event_missing', () => ({ ok: false, failureKind: 'event_missing' }), 'event_missing'],
    ['未知非枚举', () => ({ ok: false, failureKind: 'boom' }), 'internal_error'],
    [
      '构建抛错',
      () => {
        throw new Error('boom');
      },
      'internal_error',
    ],
  ];
  for (const [label, build, expected] of cases) {
    resetOutputEngineState();
    resetOutputDeliveryStateForTest();
    const world = setupPostmortem(t);
    const audit: Array<Record<string, unknown>> = [];
    const deps = {
      ...world.deps,
      audit: { write: (entry: Record<string, unknown>) => audit.push(entry) },
      buildPostmortem: build as unknown as Build,
    } as unknown as Parameters<typeof evaluateOutputsForEvent>[0];
    const result = await evaluateOutputsForEvent(deps, 1);
    assert.equal(result.generated, 0, `${label} 不生成`);
    assert.equal(result.failed, 1, `${label} 计入失败`);
    const failed = audit.filter((entry) => entry.action === OUTPUT_AUDIT_ACTIONS.generateFailed);
    assert.equal(failed.length, 1, `${label} 恰 1 条 generate_failed`);
    assert.equal(
      (failed[0].detail as Record<string, unknown>).failureKind,
      expected,
      `${label} 失败类别`,
    );
    assert.equal(getOutputRow(world.db, world.postmortemId)?.content, null, `${label} 不写正文`);
  }
  // 生产装配不注入测试缝（仅类型层可选）：tasks-trigger-scheduler.ts 的 outputDepsOf 无此字段。
  const schedulerSource = fs.readFileSync(
    path.join(process.cwd(), 'src/modules/b6a/tasks-trigger-scheduler.ts'),
    'utf8',
  );
  assert.equal(
    schedulerSource.includes('buildPostmortem'),
    false,
    '生产装配不注入 buildPostmortem',
  );
});
