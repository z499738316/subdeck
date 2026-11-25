import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

/*
 * S6-Opt-3 A3：traffic-stats 短 TTL 缓存单测（缓存开启路径本身，不是“关缓存跑旧测试”）。
 * - 键隔离（range/tz/since）、TTL 过期重算、SUB_DECK_STATS_CACHE=0 实时读取、
 *   错误不缓存、条目上限、命中路径仍先 flushAccessLogs、返回值不共享可变引用。
 */
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-stats-cache-'));
process.env.DATA_DIR = dataDir;
process.env.AI_EXPRESSION_TIME_BUDGET_MS = '600000';

const { db } = await import('../src/db.js');
const { flushAccessLogs, getTrafficStats, recordAccessLog } = await import('../src/logs.js');
const { clearTrafficStatsCache, trafficStatsCacheInfo } =
  await import('../src/modules/logs/traffic-stats/index.js');

const NOW_MS = Date.parse('2026-11-25T12:00:00.000Z');
const DAY_MS = 86_400_000;
const BASE = { range: '24h', now: NOW_MS, tzMinutes: 480 };

test.after(() => {
  try {
    flushAccessLogs();
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test.beforeEach(() => {
  flushAccessLogs();
  db.exec('DELETE FROM access_logs');
  clearTrafficStatsCache();
  delete process.env.SUB_DECK_STATS_CACHE;
});

function aiLog(createdAt, overrides = {}) {
  recordAccessLog({
    createdAt,
    kind: 'ai',
    targetType: 'ai_model',
    targetId: 1,
    targetName: 'synthetic-target-ai',
    slug: 'synthetic-channel-a',
    method: 'POST',
    path: '/cc/synthetic-channel-a/v1/messages',
    status: 200,
    durationMs: 200,
    firstByteMs: 100,
    model: 'synthetic-model-a',
    detail: { resource_id: 1 },
    ...overrides,
  });
}

function countRows() {
  flushAccessLogs();
  return Number(db.prepare('SELECT COUNT(*) AS n FROM access_logs').get().n);
}

test('默认开启：同参数命中、字段顺序与未缓存一致、返回不共享引用', () => {
  aiLog(new Date(NOW_MS - 3_600_000).toISOString());
  const cached = getTrafficStats(BASE);
  const info = trafficStatsCacheInfo();
  assert.equal(info.enabled, true);
  assert.ok(info.ttlMs > 0 && info.ttlMs <= 10_000, `TTL=${info.ttlMs}`);
  assert.equal(info.size, 1);

  process.env.SUB_DECK_STATS_CACHE = '0';
  const uncached = getTrafficStats(BASE);
  delete process.env.SUB_DECK_STATS_CACHE;
  assert.deepStrictEqual(uncached, cached);
  assert.equal(JSON.stringify(uncached), JSON.stringify(cached), '字段顺序/浮点一致');

  const hit = getTrafficStats(BASE);
  assert.notStrictEqual(hit, cached);
  hit.totals.requests = 999;
  hit.series.length = 0;
  assert.equal(getTrafficStats(BASE).totals.requests, cached.totals.requests);
  assert.ok(getTrafficStats(BASE).series.length > 0);
});

test('命中路径仍先 flushAccessLogs：队列里的新日志会落库，但统计在 TTL 内可陈旧', () => {
  aiLog(new Date(NOW_MS - 3_600_000).toISOString());
  const first = getTrafficStats(BASE);
  assert.equal(first.totals.requests, 1);
  aiLog(new Date(NOW_MS - 60_000).toISOString());
  const hit = getTrafficStats(BASE);
  assert.equal(hit.totals.requests, 1, 'TTL 内命中旧聚合结果');
  assert.equal(countRows(), 2, '命中路径也必须先 flushAccessLogs');
});

test('TTL 过期后重算并反映新数据', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW_MS });
  try {
    aiLog(new Date(NOW_MS - 3_600_000).toISOString());
    assert.equal(getTrafficStats(BASE).totals.requests, 1);
    aiLog(new Date(NOW_MS - 1_000).toISOString());
    assert.equal(getTrafficStats(BASE).totals.requests, 1, 'TTL 内不重算');
    t.mock.timers.tick(trafficStatsCacheInfo().ttlMs + 1);
    const refreshed = getTrafficStats({ ...BASE, now: NOW_MS + trafficStatsCacheInfo().ttlMs + 1 });
    assert.equal(refreshed.totals.requests, 2);
  } finally {
    t.mock.timers.reset();
  }
});

test('SUB_DECK_STATS_CACHE=0 每次实时读取：关闭不写缓存，重新开启后恢复缓存', () => {
  process.env.SUB_DECK_STATS_CACHE = '0';
  aiLog(new Date(NOW_MS - 3_600_000).toISOString());
  assert.equal(getTrafficStats(BASE).totals.requests, 1);
  aiLog(new Date(NOW_MS - 60_000).toISOString());
  assert.equal(getTrafficStats(BASE).totals.requests, 2, '关闭时每次实时聚合');
  assert.equal(trafficStatsCacheInfo().size, 0);
  delete process.env.SUB_DECK_STATS_CACHE;
  const enabled = getTrafficStats(BASE);
  assert.equal(enabled.totals.requests, 2);
  assert.equal(trafficStatsCacheInfo().size, 1);
  assert.equal(trafficStatsCacheInfo().enabled, true);
});

test('缓存键隔离：range / tz / since 任一不同都不命中', () => {
  aiLog(new Date(NOW_MS - 3_600_000).toISOString());
  getTrafficStats(BASE);
  assert.equal(trafficStatsCacheInfo().size, 1);
  getTrafficStats(BASE);
  assert.equal(trafficStatsCacheInfo().size, 1, '同键命中');
  getTrafficStats({ ...BASE, range: '7d' });
  assert.equal(trafficStatsCacheInfo().size, 2);
  getTrafficStats({ ...BASE, tzMinutes: 0 });
  assert.equal(trafficStatsCacheInfo().size, 3);
  getTrafficStats({ ...BASE, now: NOW_MS + DAY_MS });
  assert.equal(trafficStatsCacheInfo().size, 4);
});

test('错误结果不缓存：注入查询异常连续两次抛错，恢复后正常计算', () => {
  aiLog(new Date(NOW_MS - 3_600_000).toISOString());
  flushAccessLogs();
  const originalPrepare = db.prepare;
  db.prepare = function patchedPrepare(sql) {
    if (String(sql).includes('FROM access_logs')) throw new Error('injected_query_failure');
    return originalPrepare.call(db, sql);
  };
  try {
    assert.throws(
      () => getTrafficStats({ ...BASE, range: '30d', tzMinutes: 60 }),
      /injected_query_failure/,
    );
    assert.throws(
      () => getTrafficStats({ ...BASE, range: '30d', tzMinutes: 60 }),
      /injected_query_failure/,
    );
    assert.equal(trafficStatsCacheInfo().size, 0, '错误不得写入缓存');
  } finally {
    delete db.prepare;
  }
  const ok = getTrafficStats({ ...BASE, range: '30d', tzMinutes: 60 });
  assert.ok(ok.totals.requests >= 1);
  assert.equal(trafficStatsCacheInfo().size, 1);
});

test('条目硬上限：超过上限时淘汰最久未使用条目', () => {
  aiLog(new Date(NOW_MS - 3_600_000).toISOString());
  const ranges = ['24h', '7d', '30d'];
  for (let index = 0; index < 40; index += 1) {
    getTrafficStats({ range: ranges[index % 3], now: NOW_MS + index * DAY_MS, tzMinutes: index });
  }
  const info = trafficStatsCacheInfo();
  assert.equal(info.maxEntries, 32);
  assert.ok(info.size <= info.maxEntries, `size=${info.size}`);
  assert.equal(info.size, info.maxEntries);
});
