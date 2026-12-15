/*
 * AC-10：保留期边界、总量上限、写入路径自保、清理失败隔离与关闭后仍清理。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { initDb } from '../src/platform/db.js';
import { createSampleStore } from '../src/modules/ai-gateway/sampling/store.js';
import { runSamplingRetention } from '../src/modules/ai-gateway/sampling/retention.js';
import { createSamplingService } from '../src/modules/ai-gateway/sampling/service.js';

function makeStore(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-sampling-retention-'));
  const { db } = initDb({ dataDir: dir });
  const store = createSampleStore({
    db,
    dataDir: dir,
    logger: { warn() {} },
  } as Parameters<typeof createSampleStore>[0]);
  t.after(() => {
    store.dispose();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { db, store, dir };
}

function insertAt(db: ReturnType<typeof initDb>['db'], createdAt: string, index = 0) {
  db.prepare(
    `INSERT INTO ai_request_samples
       (created_at, request_id, aggregate_name, client_model, endpoint_type, protocol,
        client_status, error_category)
     VALUES (?, ?, 'A', 'm', 'chat', 'openai', 200, 'none')`,
  ).run(createdAt, `req-${index}-${createdAt}`);
}

function insertNamedAt(
  db: ReturnType<typeof initDb>['db'],
  createdAt: string,
  requestId: string,
  aggregateName: string,
  model: string,
): number {
  const result = db
    .prepare(
      `INSERT INTO ai_request_samples
         (created_at, request_id, aggregate_name, client_model, endpoint_type, protocol,
          client_status, error_category)
       VALUES (?, ?, ?, ?, 'chat', 'openai', 200, 'none')`,
    )
    .run(createdAt, requestId, aggregateName, model);
  return Number(result.lastInsertRowid);
}

const NOW = Date.parse('2026-12-08T12:00:00.000Z');

type PreparedStatement = ReturnType<Database['prepare']>;

function countRows(statement: PreparedStatement, ...params: SQLInputValue[]): number {
  const row = statement.get(...params);
  assert.ok(row && typeof row === 'object' && 'n' in row);
  return Number(row.n);
}

test('保留 1 小时边界：早于阈值删除、恰等于阈值保留', (t) => {
  const { db, store } = makeStore(t);
  for (const minutes of [30, 59, 60, 61, 120]) {
    insertAt(db, new Date(NOW - minutes * 60_000).toISOString(), minutes);
  }
  const deleted = runSamplingRetention({
    store,
    now: NOW,
    retentionHours: 1,
    maxTotal: 20_000,
  } as Parameters<typeof runSamplingRetention>[0]);
  assert.equal(deleted, 2);
  const left = db
    .prepare('SELECT created_at FROM ai_request_samples ORDER BY created_at ASC')
    .all()
    .map((row) => row.created_at);
  assert.equal(left.length, 3);
  assert.equal(left.includes(new Date(NOW - 60 * 60_000).toISOString()), true, '等于阈值保留');
  assert.equal(left.includes(new Date(NOW - 61 * 60_000).toISOString()), false);
});

test('保留 72 小时边界与修改保留期后下一轮生效', (t) => {
  const { db, store } = makeStore(t);
  insertAt(db, new Date(NOW - 72 * 3_600_000).toISOString());
  insertAt(db, new Date(NOW - 73 * 3_600_000).toISOString());
  assert.equal(
    runSamplingRetention({ store, now: NOW, retentionHours: 72 } as Parameters<
      typeof runSamplingRetention
    >[0]),
    1,
  );
  const one = new Date(NOW - 10 * 60_000).toISOString();
  insertAt(db, one);
  assert.equal(
    runSamplingRetention({ store, now: NOW, retentionHours: 1 } as Parameters<
      typeof runSamplingRetention
    >[0]),
    1,
  );
  assert.equal(countRows(db.prepare('SELECT COUNT(*) AS n FROM ai_request_samples')), 1);
});

test('总量 20,100：最旧优先删除到 20,000', (t) => {
  const { db, store } = makeStore(t);
  db.exec('BEGIN');
  for (let index = 0; index < 20_100; index += 1) {
    insertAt(db, new Date(NOW - (20_100 - index) * 1000).toISOString(), index);
  }
  db.exec('COMMIT');
  const deleted = runSamplingRetention({
    store,
    now: NOW,
    retentionHours: 72,
    maxTotal: 20_000,
  } as Parameters<typeof runSamplingRetention>[0]);
  assert.equal(deleted, 100);
  assert.equal(countRows(db.prepare('SELECT COUNT(*) AS n FROM ai_request_samples')), 20_000);
  const oldest = countRows(
    db.prepare("SELECT COUNT(*) AS n FROM ai_request_samples WHERE request_id = 'req-0-' || ?"),
    new Date(NOW - 20_100 * 1000).toISOString(),
  );
  assert.equal(Number(oldest), 0, '最旧样本已删除');
  const newest = countRows(
    db.prepare('SELECT COUNT(*) AS n FROM ai_request_samples WHERE request_id = ?'),
    `req-20099-${new Date(NOW - 1000).toISOString()}`,
  );
  assert.equal(Number(newest), 1, '最新样本保留');
});

test('写入路径自保：已满 20,000 时插入新样本会删最旧一条', (t) => {
  const { db, store } = makeStore(t);
  db.exec('BEGIN');
  for (let index = 0; index < 20_000; index += 1) {
    insertAt(db, new Date(NOW - (20_000 - index) * 1000).toISOString(), index);
  }
  db.exec('COMMIT');
  const result = store.insert(
    {
      createdAt: new Date(NOW).toISOString(),
      requestId: 'newest',
      aggregateId: 1,
      aggregateName: 'A',
      resourceId: 1,
      resourceName: 'R',
      clientModel: 'm',
      upstreamModel: 'm',
      protocol: 'openai',
      endpointType: 'chat',
      isStream: 0,
      candidateIndex: 1,
      attempts: 1,
      upstreamStatus: 200,
      clientStatus: 200,
      responseType: 'json',
      usageSource: 'upstream',
      firstByteMs: 1,
      durationMs: 2,
      inputTokens: 1,
      outputTokens: 1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      messageCount: 1,
      hasSystem: 0,
      toolCount: 0,
      maxTokens: 1,
      stopReason: 'stop',
      errorCategory: 'none',
      upstreamErrorStatus: 0,
      streamError: 0,
      abortStage: '',
    },
    { maxPerHour: 1000, maxTotal: 20_000, now: NOW },
  );
  assert.equal(result.inserted, true);
  assert.equal(countRows(db.prepare('SELECT COUNT(*) AS n FROM ai_request_samples')), 20_000);
  assert.equal(
    countRows(
      db.prepare("SELECT COUNT(*) AS n FROM ai_request_samples WHERE request_id = 'newest'"),
    ),
    1,
  );
  assert.equal(
    countRows(
      db.prepare("SELECT COUNT(*) AS n FROM ai_request_samples WHERE request_id LIKE 'req-0-%'"),
    ),
    0,
  );
});

test('清理失败只返回 0 不抛错；关闭采样后仍按保留期清理', (t) => {
  const { db } = makeStore(t);
  const failing = {
    deleteExpired() {
      throw Object.assign(new Error('busy'), { code: 'SQLITE_BUSY' });
    },
  };
  assert.equal(
    runSamplingRetention({ store: failing, now: NOW, retentionHours: 1 } as Parameters<
      typeof runSamplingRetention
    >[0]),
    0,
  );

  insertAt(db, new Date(NOW - 2 * 3_600_000).toISOString());
  const service = createSamplingService({
    db,
    dataDir: '',
    now: () => NOW,
  } as Parameters<typeof createSamplingService>[0]);
  t.after(() => service.dispose());
  service.updateConfig({
    enabled: false,
    ratioPercent: 10,
    maxPerHour: 100,
    retentionHours: 1,
  });
  assert.equal(service.readConfig().enabled, false);
  assert.equal(service.runRetention(), 1, '采样关闭时历史样本仍清理');
});

test('S-03 清理锁等待：短 busy_timeout 快速放弃，释放锁后下一轮继续', (t) => {
  const { db, store, dir } = makeStore(t);
  for (const minutes of [61, 120]) {
    insertAt(db, new Date(NOW - minutes * 60_000).toISOString(), minutes);
  }
  // 第二个连接持有写锁，模拟自动备份 VACUUM INTO/长事务与清理重叠。
  const holder = new Database(path.join(dir, 'subdeck.db'));
  t.after(() => holder.close());
  holder.exec('BEGIN IMMEDIATE');
  const startedAt = Date.now();
  assert.throws(
    () => store.deleteExpired({ now: NOW, retentionHours: 1, maxTotal: 20_000 }),
    (error: { code?: string; errcode?: number }) =>
      error.code === 'ERR_SQLITE_ERROR' && error.errcode === 5,
    '清理应因锁等待超时而失败',
  );
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed >= 50, `短 busy_timeout 应等待约 100ms：${elapsed}ms`);
  assert.ok(elapsed < 1000, `清理不得按主连接 5s busy_timeout 阻塞事件循环：${elapsed}ms`);
  assert.equal(
    runSamplingRetention({ store, now: NOW, retentionHours: 1, maxTotal: 20_000 } as Parameters<
      typeof runSamplingRetention
    >[0]),
    0,
    '锁等待失败只返回 0，不抛到调度器',
  );
  holder.exec('ROLLBACK');
  assert.equal(
    runSamplingRetention({ store, now: NOW, retentionHours: 1, maxTotal: 20_000 } as Parameters<
      typeof runSamplingRetention
    >[0]),
    2,
    '锁释放后下一轮继续清理',
  );
  assert.equal(countRows(db.prepare('SELECT COUNT(*) AS n FROM ai_request_samples')), 0);
});

test('清空只删采样表', (t) => {
  const { db, store } = makeStore(t);
  insertAt(db, new Date(NOW).toISOString());
  db.prepare(
    `INSERT INTO access_logs
       (created_at, kind, target_type, target_name, slug, variant, method, path, status,
        bytes, duration_ms, ip, user_agent, detail, model, upstream_model, input_tokens,
        output_tokens, is_stream, first_byte_ms, request_id)
     VALUES (?, 'ai', 'aggregate', 'A', 's', '/v1/chat/completions', 'POST',
             '/v1/chat/completions', 200, 1, 1, '127.0.0.1', 'UA', '{}', 'm', 'm', 1, 1, 0, 1, 'r')`,
  ).run(new Date(NOW).toISOString());
  assert.equal(store.clear(), 1);
  assert.equal(countRows(db.prepare('SELECT COUNT(*) AS n FROM ai_request_samples')), 0);
  assert.equal(countRows(db.prepare('SELECT COUNT(*) AS n FROM access_logs')), 1);
});

test('B5 列表/汇总/facets/详情按保留期过滤，含边界与分页', (t) => {
  const { db, store } = makeStore(t);
  const cutoff = NOW - 24 * 3_600_000;
  const expiredId = insertNamedAt(
    db,
    new Date(cutoff - 1).toISOString(),
    'req-expired',
    'ExpiredAgg',
    'expired-model',
  );
  const boundaryAt = new Date(cutoff).toISOString();
  const boundaryId = insertNamedAt(db, boundaryAt, 'req-boundary', 'BoundaryAgg', 'boundary-model');
  const insideId = insertNamedAt(
    db,
    new Date(cutoff + 1).toISOString(),
    'req-inside',
    'InsideAgg',
    'inside-model',
  );
  const oldishId = insertNamedAt(
    db,
    new Date(NOW - 2 * 3_600_000).toISOString(),
    'req-oldish',
    'OldishAgg',
    'oldish-model',
  );
  const options = { now: NOW, retentionHours: 24, maxTotal: 20_000 };
  const page1 = store.list({ pageSize: 2 }, options);
  assert.equal(page1.pagination.total, 3);
  assert.equal(page1.pagination.totalPages, 2);
  assert.equal(page1.pagination.hasMore, true);
  assert.equal(page1.items.length, 2);
  assert.equal(page1.meta.total, 3);
  assert.equal(page1.meta.earliest, boundaryAt);
  assert.deepEqual([...page1.meta.facets.aggregates].sort(), [
    'BoundaryAgg',
    'InsideAgg',
    'OldishAgg',
  ]);
  assert.deepEqual([...page1.meta.facets.models].sort(), [
    'boundary-model',
    'inside-model',
    'oldish-model',
  ]);
  const all = store.list({ pageSize: 50 }, options);
  assert.deepEqual(
    all.items.map((item) => item.id),
    [oldishId, insideId, boundaryId],
  );
  assert.ok(store.get(boundaryId, options), '恰等于保留期下界可见');
  assert.equal(store.get(expiredId, options), null, '过期样本详情不可见');
});

test('B5 无保留期样本时总量/earliest/facets 为空且清理边界一致', (t) => {
  const { db, store } = makeStore(t);
  const cutoff = NOW - 24 * 3_600_000;
  insertNamedAt(
    db,
    new Date(cutoff - 1).toISOString(),
    'req-expired',
    'ExpiredAgg',
    'expired-model',
  );
  insertNamedAt(
    db,
    new Date(cutoff).toISOString(),
    'req-boundary',
    'BoundaryAgg',
    'boundary-model',
  );
  const options = { now: NOW, retentionHours: 24, maxTotal: 20_000 };
  const empty = store.list({}, { now: NOW, retentionHours: 1, maxTotal: 20_000 });
  assert.equal(empty.pagination.total, 0);
  assert.equal(empty.pagination.totalPages, 1);
  assert.equal(empty.pagination.hasMore, false);
  assert.equal(empty.meta.total, 0);
  assert.equal(empty.meta.earliest, '');
  assert.deepEqual(empty.meta.facets, { aggregates: [], models: [] });

  assert.equal(store.deleteExpired(options), 1, '清理只删早于下界的过期行');
  assert.equal(countRows(db.prepare('SELECT COUNT(*) AS n FROM ai_request_samples')), 1);
  assert.equal(
    countRows(
      db.prepare("SELECT COUNT(*) AS n FROM ai_request_samples WHERE request_id = 'req-boundary'"),
    ),
    1,
    '恰等于下界保留',
  );
});

type SampleListView = {
  items: Array<{ id: number }>;
  pagination: { total: number; totalPages: number; hasMore: boolean };
  meta: {
    total: number;
    earliest: string;
    facets: { aggregates: string[]; models: string[] };
  };
};

test('B5 保留期调小立即隐藏、调大可见未清理且仍在保留期样本', (t) => {
  const { db } = makeStore(t);
  const service = createSamplingService({
    db,
    dataDir: '',
    now: () => NOW,
  } as Parameters<typeof createSamplingService>[0]);
  t.after(() => service.dispose());
  const oldId = insertNamedAt(
    db,
    new Date(NOW - 25 * 3_600_000).toISOString(),
    'req-svc-old',
    'SvcOld',
    'svc-old',
  );
  const recentId = insertNamedAt(
    db,
    new Date(NOW - 60_000).toISOString(),
    'req-svc-recent',
    'SvcNew',
    'svc-new',
  );
  const initial = service.list({}) as SampleListView;
  assert.equal(initial.pagination.total, 1);
  assert.equal(initial.meta.total, 1);
  assert.equal(initial.meta.facets.aggregates.includes('SvcOld'), false);
  assert.equal(initial.meta.facets.aggregates.includes('SvcNew'), true);
  assert.ok(service.get(recentId));
  assert.equal(service.get(oldId), null);

  service.updateConfig({ enabled: false, ratioPercent: 10, maxPerHour: 100, retentionHours: 72 });
  const widened = service.list({}) as SampleListView;
  assert.equal(widened.pagination.total, 2);
  assert.deepEqual(
    widened.items.map((item) => item.id),
    [recentId, oldId],
  );
  assert.ok(service.get(oldId), '调大保留期后 25 小时前样本可见');

  service.updateConfig({ enabled: false, ratioPercent: 10, maxPerHour: 100, retentionHours: 1 });
  const narrowed = service.list({}) as SampleListView;
  assert.equal(narrowed.pagination.total, 1);
  assert.equal(narrowed.items[0].id, recentId);
  assert.equal(service.get(oldId), null, '调小保留期立即隐藏');
  assert.ok(service.get(recentId));
});

test('B5 小时上限由 DB 派生：重建实例（模拟重启）后同一小时不突破', (t) => {
  const { db, store, dir } = makeStore(t);
  const record = {
    createdAt: new Date(NOW).toISOString(),
    requestId: 'restart',
    aggregateId: 1,
    aggregateName: 'A',
    resourceId: 1,
    resourceName: 'R',
    clientModel: 'm',
    upstreamModel: 'm',
    protocol: 'openai',
    endpointType: 'chat',
    isStream: 0,
    candidateIndex: 1,
    attempts: 1,
    upstreamStatus: 200,
    clientStatus: 200,
    responseType: 'json',
    usageSource: 'upstream',
    firstByteMs: 1,
    durationMs: 2,
    inputTokens: 1,
    outputTokens: 1,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    messageCount: 1,
    hasSystem: 0,
    toolCount: 0,
    maxTokens: 1,
    stopReason: 'stop',
    errorCategory: 'none',
    upstreamErrorStatus: 0,
    streamError: 0,
    abortStage: '',
  };
  const limits = { maxPerHour: 2, maxTotal: 20_000, now: NOW };
  assert.equal(store.insert(record, limits).inserted, true);
  assert.equal(store.insert(record, limits).inserted, true);
  assert.equal(store.insert(record, limits).dropped, 'hour_limit');
  store.dispose();
  const restarted = createSampleStore({
    db,
    dataDir: dir,
    logger: { warn() {} },
  } as Parameters<typeof createSampleStore>[0]);
  t.after(() => restarted.dispose());
  assert.equal(restarted.insert(record, limits).dropped, 'hour_limit', '重启后不得清零计数');
});
