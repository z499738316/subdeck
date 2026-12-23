/*
 * W1-5 后台维护清理：到期条件下推 SQL（参数绑定）、有界分批删除、prepared 复用、
 * 单表失败隔离、版本保留数量/天数/最新 1 条边界、主机/监控保留清理。
 * 内存 SQLite + 可注入 clock + 包装 db 捕获 SQL/参数；不触仓库数据。
 */
import assert from 'node:assert/strict';
import { Database } from 'node:sqlite';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { cleanupVersionTable } from '../src/modules/b6a/tasks-support.js';
import {
  STATUS_EVENT_RETENTION_DAYS,
  runStatusEventRetentionCycle,
} from '../src/modules/b6a/tasks-status-events.js';
import {
  BACKGROUND_TASK_NAMES,
  RETENTION_BATCH_SIZE,
  RETENTION_MAX_BATCHES_PER_TABLE,
  VERSION_RETENTION_BATCH_SIZE,
  VERSION_RETENTION_MAX_BATCHES,
  runHostRetentionCycle,
  runLogRetention,
  runMonitorRetentionCycle,
} from '../src/modules/b6a/tasks.js';
import { listEventRows } from '../src/modules/b4/status-events/store.js';
import type { PlatformDatabase } from '../src/types/db.js';

const DAY = 24 * 3600 * 1000;
const NOW = Date.parse('2026-06-01T00:00:00.000Z');

type CapturedRun = { sql: string; params: unknown[] };
type Capture = { prepares: string[]; runs: CapturedRun[] };

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function memoryDb(t: TestContext): Database {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE access_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT);
    CREATE TABLE audit_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT);
    CREATE TABLE notification_deliveries (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT);
    CREATE TABLE notification_event_state (
      event_type TEXT NOT NULL, event_key TEXT NOT NULL, last_dispatched_at TEXT NOT NULL,
      PRIMARY KEY (event_type, event_key)
    );
    CREATE TABLE resource_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, resource_id INTEGER NOT NULL,
      version_no INTEGER NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE host_samples (id INTEGER PRIMARY KEY AUTOINCREMENT, received_ms INTEGER NOT NULL);
    CREATE TABLE host_install_links (
      id_hash TEXT PRIMARY KEY, expires_ms INTEGER NOT NULL, used_ms INTEGER
    );
    CREATE TABLE service_heartbeats (id INTEGER PRIMARY KEY AUTOINCREMENT, checked_at TEXT NOT NULL);
    CREATE TABLE status_page_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, status TEXT NOT NULL,
      scope_type TEXT NOT NULL, scope_monitor_ids TEXT NOT NULL, scope_group TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, resolved_at TEXT
    );
    CREATE TABLE status_page_event_updates (
      id INTEGER PRIMARY KEY AUTOINCREMENT, event_id INTEGER NOT NULL,
      status TEXT NOT NULL, note TEXT, created_at TEXT NOT NULL
    );
  `);
  return db;
}

function captureDb(db: Database, failSql = ''): { db: PlatformDatabase; capture: Capture } {
  const capture: Capture = { prepares: [], runs: [] };
  const wrapped = {
    exec(sql: string) {
      db.exec(sql);
    },
    prepare(sql: string) {
      capture.prepares.push(sql);
      if (failSql && sql.includes(failSql)) throw new Error(`injected ${failSql}`);
      const statement = db.prepare(sql);
      return {
        run(...params: unknown[]) {
          capture.runs.push({ sql, params });
          return statement.run(...(params as never[]));
        },
        get(...params: unknown[]) {
          return statement.get(...(params as never[]));
        },
        all(...params: unknown[]) {
          return statement.all(...(params as never[]));
        },
      };
    },
  };
  return { db: wrapped as unknown as PlatformDatabase, capture };
}

function setSetting(db: Database, key: string, value: string): void {
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(key, value);
}

function insertMany(db: Database, sql: string, rows: unknown[][], wrap = false): void {
  const statement = db.prepare(sql);
  if (wrap) db.exec('BEGIN');
  for (const row of rows) statement.run(...(row as never[]));
  if (wrap) db.exec('COMMIT');
}

function count(db: Database, table: string): number {
  return Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
}

function deleteSqls(capture: Capture, table: string): string[] {
  return capture.prepares.filter((sql) => sql.includes(`DELETE FROM ${table}`));
}

test('runLogRetention：SQL 到期条件/参数绑定与原有边界语义', (t) => {
  const db = memoryDb(t);
  setSetting(db, 'log_retention_days', '30');
  const accessCut = iso(NOW - 30 * DAY);
  const auditCut = iso(NOW - 365 * DAY);
  const stateCut = iso(NOW - 90 * DAY);
  insertMany(db, 'INSERT INTO access_logs (created_at) VALUES (?)', [
    [iso(NOW - 30 * DAY - 1)],
    [iso(NOW - 30 * DAY - 2)],
    [accessCut],
    [iso(NOW - 1000)],
  ]);
  insertMany(db, 'INSERT INTO audit_logs (created_at) VALUES (?)', [
    [iso(NOW - 365 * DAY - 1)],
    [auditCut],
    [iso(NOW - 1000)],
  ]);
  insertMany(db, 'INSERT INTO notification_deliveries (created_at) VALUES (?)', [
    [iso(NOW - 30 * DAY - 1)],
    [iso(NOW - 30 * DAY)],
    [iso(NOW - 500)],
  ]);
  insertMany(
    db,
    'INSERT INTO notification_event_state (event_type, event_key, last_dispatched_at) VALUES (?, ?, ?)',
    [
      ['a', 'old', iso(NOW - 90 * DAY - 1)],
      ['a', 'edge', stateCut],
      ['a', 'new', iso(NOW - 1000)],
    ],
  );
  const { db: wrapped, capture } = captureDb(db);
  runLogRetention({ db: wrapped, clock: () => NOW });
  assert.equal(count(db, 'access_logs'), 2, '恰好边界与近期保留');
  assert.equal(count(db, 'audit_logs'), 2);
  assert.equal(count(db, 'notification_deliveries'), 2);
  assert.equal(count(db, 'notification_event_state'), 2);
  const accessRun = capture.runs.find((run) => run.sql.includes('DELETE FROM access_logs'));
  assert.ok(accessRun);
  assert.deepEqual(accessRun?.params, [accessCut, RETENTION_BATCH_SIZE]);
  assert.match(String(accessRun?.sql), /created_at < \?/);
  assert.match(String(accessRun?.sql), /ORDER BY id LIMIT \?/);
  const auditRun = capture.runs.find((run) => run.sql.includes('DELETE FROM audit_logs'));
  assert.deepEqual(auditRun?.params, [auditCut, RETENTION_BATCH_SIZE]);
  const stateRun = capture.runs.find((run) =>
    run.sql.includes('DELETE FROM notification_event_state'),
  );
  assert.deepEqual(stateRun?.params, [stateCut, RETENTION_BATCH_SIZE]);
  assert.equal(
    capture.prepares.some((sql) => sql.includes(accessCut)),
    false,
    '不得拼接设置值',
  );
});

test('runLogRetention：大表删除有单轮上界、跨轮清完且每 SQL 只 prepare 一次', (t) => {
  const db = memoryDb(t);
  const oldIso = iso(NOW - 91 * DAY);
  const rows: unknown[][] = Array.from({ length: 2010 }, () => [oldIso]);
  rows.push([iso(NOW - 1000)]);
  insertMany(db, 'INSERT INTO access_logs (created_at) VALUES (?)', rows, true);
  const { db: wrapped, capture } = captureDb(db);
  runLogRetention({ db: wrapped, clock: () => NOW });
  const bounded = RETENTION_BATCH_SIZE * RETENTION_MAX_BATCHES_PER_TABLE;
  assert.equal(count(db, 'access_logs'), 2011 - bounded, '单轮最多删 maxBatches*batchSize');
  const accessRuns = capture.runs.filter((run) => run.sql.includes('DELETE FROM access_logs'));
  assert.equal(accessRuns.length, RETENTION_MAX_BATCHES_PER_TABLE);
  assert.equal(deleteSqls(capture, 'access_logs').length, 1, '同轮删除复用同一 prepared 语句');
  assert.equal(
    accessRuns.every((run) => run.params[1] === RETENTION_BATCH_SIZE),
    true,
  );
  runLogRetention({ db: wrapped, clock: () => NOW });
  assert.equal(count(db, 'access_logs'), 1, '下一轮清完剩余过期行');
});

test('runLogRetention：单表失败隔离，不阻断其他保留清理', (t) => {
  const db = memoryDb(t);
  insertMany(db, 'INSERT INTO access_logs (created_at) VALUES (?)', [
    [iso(NOW - 100 * DAY)],
    [iso(NOW - 1000)],
  ]);
  insertMany(db, 'INSERT INTO audit_logs (created_at) VALUES (?)', [
    [iso(NOW - 400 * DAY)],
    [iso(NOW - 400 * DAY)],
  ]);
  insertMany(
    db,
    'INSERT INTO notification_event_state (event_type, event_key, last_dispatched_at) VALUES (?, ?, ?)',
    [
      ['a', 'old', iso(NOW - 100 * DAY)],
      ['a', 'new', iso(NOW - 1000)],
    ],
  );
  const warns: Array<{ message: string; fields?: Record<string, unknown> }> = [];
  const { db: wrapped } = captureDb(db, 'audit_logs');
  runLogRetention({
    db: wrapped,
    clock: () => NOW,
    log: { warn: (message, fields) => warns.push({ message, fields }) },
  });
  assert.equal(count(db, 'access_logs'), 1, 'access_logs 仍被清理');
  assert.equal(count(db, 'audit_logs'), 2, '失败表不受影响');
  assert.equal(count(db, 'notification_event_state'), 1, '后续表仍被清理');
  assert.equal(warns.length, 1);
  assert.match(warns[0].message, /audit_logs/);
  assert.deepEqual(Object.keys(warns[0].fields || {}).sort(), ['code', 'name']);
});

function seedVersionBoundary(db: Database): void {
  setSetting(db, 'version_retention_count', '3');
  setSetting(db, 'version_retention_days', '180');
  const cutoff = iso(NOW - 180 * DAY);
  const rows: unknown[][] = [];
  for (let version = 1; version <= 5; version += 1) rows.push([1, version, iso(NOW - 1000)]);
  rows.push([2, 1, iso(NOW - 500 * DAY)]);
  rows.push([2, 2, iso(NOW - 500 * DAY)]);
  rows.push([3, 1, iso(NOW - 180 * DAY - 1)]);
  rows.push([3, 2, cutoff]);
  rows.push([3, 3, iso(NOW - 200 * DAY)]);
  insertMany(
    db,
    'INSERT INTO resource_versions (resource_id, version_no, created_at) VALUES (?, ?, ?)',
    rows,
  );
}

function versionsOf(db: Database, resourceId: number): number[] {
  return (
    db
      .prepare('SELECT version_no FROM resource_versions WHERE resource_id = ? ORDER BY version_no')
      .all(resourceId) as Array<{ version_no: number }>
  ).map((row) => Number(row.version_no));
}

test('cleanupVersionTable：数量/天数边界与最新 1 条必须保留', (t) => {
  const db = memoryDb(t);
  seedVersionBoundary(db);
  const { db: wrapped, capture } = captureDb(db);
  const removed = cleanupVersionTable(
    { db: wrapped, clock: () => NOW },
    'resource_versions',
    'resource_id',
  );
  assert.equal(removed, 4);
  assert.deepEqual(versionsOf(db, 1), [3, 4, 5]);
  assert.deepEqual(versionsOf(db, 2), [2], '最新 1 条即使超天数也保留');
  assert.deepEqual(versionsOf(db, 3), [2, 3], '恰等于 cutoff 的非最新版本保留');
  const sqls = deleteSqls(capture, 'resource_versions');
  assert.equal(sqls.length, 1, '每个 SQL 只 prepare 一次');
  assert.match(
    sqls[0],
    /row_number\(\) OVER \(PARTITION BY resource_id ORDER BY version_no DESC\)/,
  );
  assert.match(sqls[0], /ORDER BY id LIMIT \?/);
  const run = capture.runs.find((item) => item.sql.includes('DELETE FROM resource_versions'));
  assert.deepEqual(run?.params, [3, iso(NOW - 180 * DAY), VERSION_RETENTION_BATCH_SIZE]);
  assert.equal(capture.prepares.length <= 3, true, 'prepare 次数不随资源/版本数增长');
});

test('cleanupVersionTable：多资源不增加 prepare 次数，全表边界由 SQL 判定', (t) => {
  const db = memoryDb(t);
  setSetting(db, 'version_retention_count', '2');
  setSetting(db, 'version_retention_days', '180');
  const rows: unknown[][] = [];
  for (let resourceId = 1; resourceId <= 40; resourceId += 1) {
    for (let version = 1; version <= 4; version += 1) {
      rows.push([resourceId, version, iso(NOW - 1000)]);
    }
  }
  insertMany(
    db,
    'INSERT INTO resource_versions (resource_id, version_no, created_at) VALUES (?, ?, ?)',
    rows,
  );
  const { db: wrapped, capture } = captureDb(db);
  const removed = cleanupVersionTable(
    { db: wrapped, clock: () => NOW },
    'resource_versions',
    'resource_id',
  );
  assert.equal(removed, 80);
  assert.equal(count(db, 'resource_versions'), 80);
  assert.equal(deleteSqls(capture, 'resource_versions').length, 1);
  assert.equal(capture.prepares.length, 3);
  assert.equal(
    capture.prepares.some((sql) => sql.includes('SELECT DISTINCT')),
    false,
    '不得整表读取后在 JS 逐条删除',
  );
});

test('cleanupVersionTable：分批上限可跨轮清完', (t) => {
  const db = memoryDb(t);
  setSetting(db, 'version_retention_count', '1');
  const rows: unknown[][] = [];
  for (let version = 1; version <= 2031; version += 1) rows.push([1, version, iso(NOW - 1000)]);
  insertMany(
    db,
    'INSERT INTO resource_versions (resource_id, version_no, created_at) VALUES (?, ?, ?)',
    rows,
    true,
  );
  const { db: wrapped, capture } = captureDb(db);
  const first = cleanupVersionTable(
    { db: wrapped, clock: () => NOW },
    'resource_versions',
    'resource_id',
  );
  assert.equal(first, VERSION_RETENTION_BATCH_SIZE * VERSION_RETENTION_MAX_BATCHES);
  assert.equal(count(db, 'resource_versions'), 2031 - first);
  const runs = capture.runs.filter((run) => run.sql.includes('DELETE FROM resource_versions'));
  assert.equal(runs.length, VERSION_RETENTION_MAX_BATCHES);
  assert.equal(
    runs.every((run) => run.params[2] === VERSION_RETENTION_BATCH_SIZE),
    true,
  );
  const second = cleanupVersionTable(
    { db: wrapped, clock: () => NOW },
    'resource_versions',
    'resource_id',
  );
  assert.equal(second, 30);
  assert.deepEqual(versionsOf(db, 1), [2031]);
});

test('主机采样/安装短链/服务心跳清理：SQL 边界、参数与分批', (t) => {
  const db = memoryDb(t);
  insertMany(db, 'INSERT INTO host_samples (received_ms) VALUES (?)', [
    [Math.floor(NOW - DAY) - 1],
    [Math.floor(NOW - DAY)],
    [Math.floor(NOW - 1000)],
  ]);
  insertMany(db, 'INSERT INTO host_install_links (id_hash, expires_ms, used_ms) VALUES (?, ?, ?)', [
    ['used', Math.floor(NOW) + 100_000, 10],
    ['expired', Math.floor(NOW) - 1, null],
    ['edge', Math.floor(NOW), null],
    ['live', Math.floor(NOW) + 100_000, null],
  ]);
  insertMany(db, 'INSERT INTO service_heartbeats (checked_at) VALUES (?)', [
    [iso(NOW - 30 * DAY - 1)],
    [iso(NOW - 30 * DAY)],
    [iso(NOW - 1000)],
  ]);
  const { db: wrapped, capture } = captureDb(db);
  runHostRetentionCycle({ db: wrapped, clock: () => NOW });
  runMonitorRetentionCycle({ db: wrapped, clock: () => NOW });
  assert.equal(count(db, 'host_samples'), 2);
  assert.equal(count(db, 'host_install_links'), 2);
  assert.equal(count(db, 'service_heartbeats'), 2);
  const sampleRun = capture.runs.find((run) => run.sql.includes('DELETE FROM host_samples'));
  assert.deepEqual(sampleRun?.params, [Math.floor(NOW - DAY), RETENTION_BATCH_SIZE]);
  assert.match(String(sampleRun?.sql), /received_ms < \?/);
  const linkRun = capture.runs.find((run) => run.sql.includes('DELETE FROM host_install_links'));
  assert.deepEqual(linkRun?.params, [Math.floor(NOW), RETENTION_BATCH_SIZE]);
  assert.match(String(linkRun?.sql), /used_ms IS NOT NULL OR expires_ms < \?/);
  const beatRun = capture.runs.find((run) => run.sql.includes('DELETE FROM service_heartbeats'));
  assert.deepEqual(beatRun?.params, [iso(NOW - 30 * DAY), RETENTION_BATCH_SIZE]);
  assert.match(String(beatRun?.sql), /ORDER BY id LIMIT \?/);
});

/* ------------------------- 状态页事件保留清理（AC-01） ------------------------- */

interface EventSeed {
  status: string;
  createdAt: string;
  resolvedAt: string | null;
}

function insertStatusEvent(db: Database, seed: EventSeed): number {
  const info = db
    .prepare(
      `INSERT INTO status_page_events
         (title, status, scope_type, scope_monitor_ids, scope_group, created_at, updated_at, resolved_at)
       VALUES ('事件', ?, 'monitor', '[]', '', ?, ?, ?)`,
    )
    .run(seed.status, seed.createdAt, seed.resolvedAt || seed.createdAt, seed.resolvedAt);
  return Number(info.lastInsertRowid);
}

function insertStatusUpdates(db: Database, eventId: number, count: number): void {
  const statement = db.prepare(
    'INSERT INTO status_page_event_updates (event_id, status, note, created_at) VALUES (?, ?, ?, ?)',
  );
  for (let index = 0; index < count; index += 1) {
    statement.run(eventId, 'monitoring', `update-${index}`, iso(NOW - 92 * DAY));
  }
}

function eventIds(db: Database): number[] {
  return (
    db.prepare('SELECT id FROM status_page_events ORDER BY id').all() as Array<{ id: number }>
  ).map((row) => Number(row.id));
}

function orphanUpdates(db: Database): number {
  return Number(
    (
      db
        .prepare(
          'SELECT COUNT(*) AS n FROM status_page_event_updates WHERE event_id NOT IN (SELECT id FROM status_page_events)',
        )
        .get() as { n: number }
    ).n,
  );
}

function visibleIdsOf(db: Database): number[] {
  return listEventRows(db as unknown as PlatformDatabase).map((event) => event.id);
}

test('状态页事件保留清理：注册存在、固定 90 天、已恢复且恢复满保留期才删', (t) => {
  const db = memoryDb(t);
  assert.equal(STATUS_EVENT_RETENTION_DAYS, 90, '保留期固定 90 天');
  assert.ok(
    BACKGROUND_TASK_NAMES.includes('startStatusEventRetention'),
    '后台任务清单包含状态页事件清理',
  );
  const resolved = (daysAgo: number, createdDaysAgo = 100): EventSeed => ({
    status: 'resolved',
    createdAt: iso(NOW - createdDaysAgo * DAY),
    resolvedAt: iso(NOW - daysAgo * DAY),
  });
  // a) 已恢复 91 天前（>90，带 3 条更新）→ 删；b) 监控中 200 天 → 留；
  // c) 长事故刚恢复（创建 100 天前、恢复 10 天前）→ 留；d) 恢复 89 天前 → 留；
  // e) 已恢复但恢复时间为空 → 留；f) 恰好 90 天前（= 边界）→ 留。
  const eventA = insertStatusEvent(db, resolved(91));
  insertStatusUpdates(db, eventA, 3);
  const eventB = insertStatusEvent(db, {
    status: 'monitoring',
    createdAt: iso(NOW - 200 * DAY),
    resolvedAt: null,
  });
  const eventC = insertStatusEvent(db, resolved(10));
  const eventD = insertStatusEvent(db, resolved(89));
  const eventE = insertStatusEvent(db, {
    status: 'resolved',
    createdAt: iso(NOW - 100 * DAY),
    resolvedAt: null,
  });
  const eventF = insertStatusEvent(db, resolved(90));

  const before = visibleIdsOf(db);
  const removed = runStatusEventRetentionCycle({ db, clock: () => NOW });

  assert.equal(removed, 1);
  assert.equal(orphanUpdates(db), 0, '无孤儿更新行：a 的时间线一并删除');
  assert.equal(
    Number(
      (db.prepare('SELECT COUNT(*) AS n FROM status_page_event_updates').get() as { n: number }).n,
    ),
    0,
  );
  // 公开列表口径（进行中在前、已恢复按 updated_at 倒序）清理前后对比：
  assert.deepEqual(visibleIdsOf(db), [eventB, eventC, eventD, eventF, eventE]);
  assert.deepEqual(
    [...before].sort((x, y) => x - y),
    [...visibleIdsOf(db), eventA].sort((x, y) => x - y),
    '公开事件列表清理前后仅少一条（a）',
  );
});

test('状态页事件保留清理：失败只记告警，事件与时间线原样保留', (t) => {
  const db = memoryDb(t);
  const event = insertStatusEvent(db, {
    status: 'resolved',
    createdAt: iso(NOW - 100 * DAY),
    resolvedAt: iso(NOW - 91 * DAY),
  });
  insertStatusUpdates(db, event, 2);
  const warns: Array<{ message: string; fields?: Record<string, unknown> }> = [];
  const { db: wrapped } = captureDb(db, 'status_page_event_updates');
  const removed = runStatusEventRetentionCycle({
    db: wrapped,
    clock: () => NOW,
    log: { warn: (message, fields) => warns.push({ message, fields }) },
  });
  assert.equal(removed, 0);
  assert.deepEqual(eventIds(db), [event], '事务回滚：事件行与时间线一并保留');
  assert.equal(
    Number(
      (db.prepare('SELECT COUNT(*) AS n FROM status_page_event_updates').get() as { n: number }).n,
    ),
    2,
  );
  assert.equal(warns.length, 1);
  assert.match(warns[0].message, /status_page_events/);
  assert.deepEqual(Object.keys(warns[0].fields || {}).sort(), ['code', 'name']);
});
