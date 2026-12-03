import {
  cleanupWorld,
  createHandlerWorld,
  db,
  store,
  uniqueName,
} from './helpers/monitor-services-world.js';
import assert from 'node:assert/strict';
import test from 'node:test';

const DAY = 86400_000;

function seedHeartbeats(monitorId, rows) {
  const insert = db.prepare(
    `INSERT INTO service_heartbeats
      (monitor_id, status, checked_at, response_ms, attempts, error_type, http_status,
       cert_expires_at, redirects)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const row of rows) {
    insert.run(
      monitorId,
      row.status,
      row.checkedAt,
      row.responseMs === undefined ? null : row.responseMs,
      row.attempts || 1,
      row.errorType || '',
      row.httpStatus || 0,
      null,
      0,
    );
  }
}

async function createMonitor(world, label) {
  const response = await world.call('handleCreateMonitor', {
    body: {
      name: uniqueName(label),
      type: 'http',
      target: `http://10.9.8.7:8123/${label}`,
      retries: 0,
    },
  });
  assert.equal(response.status, 201);
  return response.json().monitor.id;
}

function iso(ms) {
  return new Date(ms).toISOString();
}

test('心跳：最近 50 条升序、字段契约与缺失桶', async () => {
  cleanupWorld();
  const world = createHandlerWorld();
  try {
    const id = await createMonitor(world, 'beats');
    const now = Date.UTC(2026, 0, 1, 12, 0, 0);
    const rows = Array.from({ length: 60 }, (_, index) => ({
      status: index % 2 === 0 ? 'up' : 'down',
      checkedAt: iso(now - (60 - index) * 60_000),
      responseMs: index % 2 === 0 ? index : null,
    }));
    seedHeartbeats(id, rows);
    const beats = store.listRecentHeartbeats(id, 50);
    assert.equal(beats.length, 50);
    assert.ok(Date.parse(beats[0].checkedAt) < Date.parse(beats.at(-1).checkedAt));
    assert.deepEqual(Object.keys(beats[0]).sort(), [
      'attempts',
      'checkedAt',
      'errorType',
      'httpStatus',
      'responseMs',
      'status',
    ]);
    assert.equal(beats.at(-1).checkedAt, rows.at(-1).checkedAt);
    assert.equal(store.listRecentHeartbeats(999999).length, 0);
  } finally {
    cleanupWorld();
  }
});

test('可用率：24h/30d 滚动窗口、两位小数、无心跳 null', async () => {
  cleanupWorld();
  const world = createHandlerWorld();
  try {
    const id = await createMonitor(world, 'uptime');
    const now = Date.UTC(2026, 0, 31, 0, 0, 0);
    assert.equal(store.availability(id, iso(now - DAY)), null);
    seedHeartbeats(id, [
      { status: 'up', checkedAt: iso(now - 1000) },
      { status: 'up', checkedAt: iso(now - 2000) },
      { status: 'up', checkedAt: iso(now - 3000) },
      { status: 'down', checkedAt: iso(now - 4000) },
      { status: 'down', checkedAt: iso(now - 2 * DAY) },
    ]);
    assert.equal(store.availability(id, iso(now - DAY)), 75);
    assert.equal(store.availability(id, iso(now - 30 * DAY)), 60);
    seedHeartbeats(id, [
      { status: 'down', checkedAt: iso(now - 5000) },
      { status: 'down', checkedAt: iso(now - 6000) },
      { status: 'down', checkedAt: iso(now - 7000) },
    ]);
    assert.equal(store.availability(id, iso(now - DAY)), 42.86);
  } finally {
    cleanupWorld();
  }
});

test('曲线：24h/5 分钟桶、仅成功心跳、桶内平均、缺失桶不返回', async () => {
  cleanupWorld();
  const world = createHandlerWorld();
  try {
    const id = await createMonitor(world, 'chart');
    const base = Date.UTC(2026, 0, 1, 12, 0, 0);
    seedHeartbeats(id, [
      { status: 'up', checkedAt: iso(base + 10_000), responseMs: 100 },
      { status: 'up', checkedAt: iso(base + 20_000), responseMs: 200 },
      { status: 'up', checkedAt: iso(base + 5 * 60_000 + 1), responseMs: 300 },
      { status: 'down', checkedAt: iso(base + 30_000), responseMs: 999 },
      { status: 'up', checkedAt: iso(base + 40_000), responseMs: null },
      { status: 'up', checkedAt: iso(base - 25 * 3600_000), responseMs: 400 },
    ]);
    const points = store.chartSeries(id, base + 60_000);
    assert.equal(points.length, 2);
    assert.equal(points[0].at, Math.floor(base / 300_000) * 300_000);
    assert.equal(points[0].ms, 150);
    assert.equal(points[1].ms, 300);
    assert.ok(points.length <= 288);
    assert.equal(store.chartSeries(999999, base).length, 0);
  } finally {
    cleanupWorld();
  }
});

test('清理：31 天前删除、30 天内保留、分批执行', async () => {
  cleanupWorld();
  const world = createHandlerWorld();
  try {
    const id = await createMonitor(world, 'retention');
    const now = Date.UTC(2026, 0, 31, 0, 0, 0);
    seedHeartbeats(id, [
      { status: 'up', checkedAt: iso(now - 29 * DAY) },
      { status: 'up', checkedAt: iso(now - 30 * DAY) },
      { status: 'up', checkedAt: iso(now - 31 * DAY) },
      { status: 'up', checkedAt: iso(now - 40 * DAY) },
    ]);
    const cutoff = iso(now - 30 * DAY);
    const removed = store.deleteOldHeartbeats(cutoff, { batchSize: 1 });
    assert.equal(removed, 2);
    const remaining = store.listRecentHeartbeats(id, 50);
    assert.equal(remaining.length, 2);
    assert.equal(store.availability(id, iso(now - 30 * DAY)), 100);
  } finally {
    cleanupWorld();
  }
});

test('删除级联与改类型/目标清空心跳；暂停保留历史', async () => {
  cleanupWorld();
  const world = createHandlerWorld();
  try {
    const id = await createMonitor(world, 'cascade');
    seedHeartbeats(id, [{ status: 'up', checkedAt: iso(Date.now()) }]);
    await world.call('handlePauseMonitor', { params: [String(id)] });
    assert.equal(store.listRecentHeartbeats(id).length, 1);
    const cipher = store.encryptTargetFields('http://10.9.8.9/new', 'http://10.9.8.9');
    store.replaceMonitorTargetTx(id, {
      type: 'http',
      targetCipher: cipher.targetCipher,
      targetSummaryCipher: cipher.targetSummaryCipher,
      nowIso: iso(Date.now()),
    });
    assert.equal(store.listRecentHeartbeats(id).length, 0);
    assert.equal(store.getMonitorRow(id).status, 'pending');
    seedHeartbeats(id, [{ status: 'down', checkedAt: iso(Date.now()) }]);
    const row = store.getMonitorRow(id);
    assert.equal(store.deleteMonitorRow(id), true);
    assert.equal(store.getMonitorRow(id), null);
    assert.equal(
      db.prepare('SELECT COUNT(*) AS count FROM service_heartbeats WHERE monitor_id = ?').get(id)
        .count,
      0,
    );
    assert.equal(row.id, id);
  } finally {
    cleanupWorld();
  }
});
