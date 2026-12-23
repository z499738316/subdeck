import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { performance } from 'node:perf_hooks';
import { initDb } from '../src/platform/db.js';
import { createBackup } from '../src/platform/backup.js';
import { createAccessLogSink } from '../src/modules/b6a/access-log.js';
import { encryptCiphertext, generateSecretKey } from '../src/platform/crypto.js';
import type { PlatformDatabase } from '../src/types/db.js';

/*
 * W1-1 基准（仅 W1_BENCH=1 执行）：访问日志写、聚合/资源更新、备份耗时。
 * 不做脆弱时间断言；使用临时 DATA_DIR 并清理。
 */
const NOW = '2026-01-02T03:04:05.000Z';
const BENCH_ENABLED = process.env.W1_BENCH === '1';

function makeTempDir(t: TestContext, prefix = 'subdeck-w1-1-bench-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function median(values: number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.floor(sorted.length / 2)];
}

function measure(times: number, fn: (run: number) => void): { medianMs: number; runs: number[] } {
  const runs: number[] = [];
  for (let run = 0; run < times; run += 1) {
    const started = performance.now();
    fn(run);
    runs.push(performance.now() - started);
  }
  return { medianMs: median(runs), runs };
}

function seedAggregates(db: PlatformDatabase, count: number): void {
  const insert = db.prepare(
    "INSERT INTO aggregates (id, slug, name, collection, created_at, updated_at) VALUES (?, ?, ?, '', ?, ?)",
  );
  for (let id = 1; id <= count; id += 1) {
    insert.run(id, `bench-aggregate-${id}`, `Bench Aggregate ${id}`, NOW, NOW);
  }
}

function seedResources(db: PlatformDatabase, count: number): void {
  const insert = db.prepare(
    "INSERT INTO resources (id, slug, name, kind, created_at, updated_at) VALUES (?, ?, ?, 'rules', ?, ?)",
  );
  for (let id = 1; id <= count; id += 1) {
    insert.run(id, `bench-resource-${id}`, `Bench Resource ${id}`, NOW, NOW);
  }
}

function seedResourceVersions(db: PlatformDatabase, count: number): void {
  const insert = db.prepare(
    'INSERT INTO resource_versions (id, resource_id, version_no, created_at, source, content_hash, payload_encrypted) VALUES (?, ?, 1, ?, ?, ?, ?)',
  );
  for (let id = 1; id <= count; id += 1) {
    insert.run(id, id, NOW, 'manual', `bench-hash-${id}`, '');
  }
}

function benchAccessLogs(db: PlatformDatabase): { medianMs: number; runs: number[] } {
  const sink = createAccessLogSink(db);
  const writeBatch = (count: number, prefix: string) => {
    for (let index = 0; index < count; index += 1) {
      sink({
        createdAt: NOW,
        method: 'GET',
        path: `/profile/bench-${prefix}-${index}`,
        status: index % 17 === 0 ? 499 : 200,
        bytes: 512,
        durationMs: 2,
        ip: '192.0.2.10',
        userAgent: 'bench-agent',
        firstByteMs: 1,
        requestId: `bench-${prefix}-${index}`,
        context: {
          kind: 'http',
          targetType: 'public',
          slug: `bench-${index}`,
          detail: { bench: true },
        },
      });
      // 有界队列容量 2000（W1-2）：按容量分片 flush，模拟生产持续写入并保留批量落库吞吐语义。
      if ((index + 1) % 2000 === 0) sink.flush();
    }
    sink.flush();
  };
  writeBatch(200, 'warm');
  return measure(3, (run) => writeBatch(5000, `run${run}`));
}

function benchAggregateUpdates(
  db: PlatformDatabase,
  aggregateCount: number,
): { medianMs: number; runs: number[] } {
  const update = db.prepare(
    'UPDATE aggregates SET name = ?, updated_at = ?, revision = revision + 1 WHERE id = ?',
  );
  const runUpdates = () => {
    for (let index = 0; index < 500; index += 1) {
      const id = (index % aggregateCount) + 1;
      update.run(`Bench Updated ${index}`, NOW, id);
    }
  };
  for (let index = 0; index < 20; index += 1) update.run(`Warm ${index}`, NOW, 1);
  return measure(3, () => runUpdates());
}

function benchResourceTxUpdates(
  db: PlatformDatabase,
  resourceCount: number,
): { medianMs: number; runs: number[] } {
  const update = db.prepare('UPDATE resources SET name = ?, updated_at = ? WHERE id = ?');
  const runTx = (run: number) => {
    for (let tx = 0; tx < 50; tx += 1) {
      db.exec('BEGIN IMMEDIATE');
      for (let row = 0; row < 10; row += 1) {
        const id = ((tx * 10 + row + run) % resourceCount) + 1;
        update.run(`Bench Tx ${tx}-${row}`, NOW, id);
      }
      db.exec('COMMIT');
    }
  };
  db.exec('BEGIN IMMEDIATE');
  update.run('Warm Tx', NOW, 1);
  db.exec('COMMIT');
  return measure(3, (run) => runTx(run));
}

function prepareBackupDataset(t: TestContext): { dataDir: string } {
  const dataDir = path.join(makeTempDir(t), 'backup-data');
  const { db } = initDb({ dataDir });
  try {
    seedAggregates(db, 1000);
    seedResources(db, 1000);
    seedResourceVersions(db, 1000);
    const sink = createAccessLogSink(db);
    for (let index = 0; index < 10000; index += 1) {
      sink({
        createdAt: NOW,
        method: 'GET',
        path: `/profile/bench-backup-${index}`,
        status: 200,
        bytes: 1024,
        durationMs: 2,
        ip: '192.0.2.10',
        userAgent: 'bench-backup',
        firstByteMs: 1,
        requestId: `bench-backup-${index}`,
        context: { kind: 'http', targetType: 'public', slug: `bench-${index}`, detail: {} },
      });
    }
    const key = generateSecretKey(path.join(dataDir, 'secret.key'));
    db.prepare(
      'INSERT INTO hosts (id, name, name_key, token_cipher, token_hash, created_at, updated_at) VALUES (1, ?, ?, ?, ?, ?, ?)',
    ).run(
      'Bench Host',
      'bench-host',
      encryptCiphertext(key, 'bench-token'),
      'bench-hash',
      NOW,
      NOW,
    );
  } finally {
    db.close();
  }
  return { dataDir };
}

function benchBackup(
  t: TestContext,
  dataDir: string,
): { medianMs: number; runs: number[]; dbBytes: number; bundleBytes: number } {
  const root = makeTempDir(t, 'subdeck-w1-1-bench-backup-');
  let dbBytes = 0;
  let bundleBytes = 0;
  const result = measure(4, (run) => {
    const out = path.join(root, `bundle-${run}`);
    const summary = createBackup({ dataDir, backupDir: out, appVersion: '4.22.0' });
    dbBytes = summary.database.size;
    bundleBytes = fs.statSync(path.join(out, 'subdeck.db')).size;
  });
  const timed = result.runs.slice(1);
  return { medianMs: median(timed), runs: timed, dbBytes, bundleBytes };
}

test('W1-1 基准：访问日志写 / 聚合与资源更新 / 备份（WAL+FULL）', { skip: !BENCH_ENABLED }, (t) => {
  const root = makeTempDir(t);
  const dataDir = path.join(root, 'data');
  const { db } = initDb({ dataDir });
  try {
    const access = benchAccessLogs(db);
    seedAggregates(db, 200);
    seedResources(db, 200);
    const aggregate = benchAggregateUpdates(db, 200);
    const resource = benchResourceTxUpdates(db, 200);
    const mode = (db.prepare('PRAGMA journal_mode').get() as Record<string, unknown> | undefined)
      ?.journal_mode;
    const sync = (db.prepare('PRAGMA synchronous').get() as Record<string, unknown> | undefined)
      ?.synchronous;
    console.log(
      `[w1-1-bench] node=${process.version} os=${process.platform} mode=${String(mode)} synchronous=${String(sync)}`,
    );
    console.log(
      `[w1-1-bench] access_logs_x5000 median_ms=${access.medianMs.toFixed(2)} runs=${access.runs
        .map((value) => value.toFixed(2))
        .join(',')}`,
    );
    console.log(
      `[w1-1-bench] aggregate_single_x500 median_ms=${aggregate.medianMs.toFixed(2)} runs=${aggregate.runs
        .map((value) => value.toFixed(2))
        .join(',')}`,
    );
    console.log(
      `[w1-1-bench] resource_tx_50x10 median_ms=${resource.medianMs.toFixed(2)} runs=${resource.runs
        .map((value) => value.toFixed(2))
        .join(',')}`,
    );
    assert.equal(String(mode), 'wal');
    assert.equal(Number(sync), 2);
  } finally {
    db.close();
  }
  const backupData = prepareBackupDataset(t);
  const backup = benchBackup(t, backupData.dataDir);
  console.log(
    `[w1-1-bench] backup_10k_logs_1k_tables median_ms=${backup.medianMs.toFixed(2)} db_bytes=${backup.dbBytes} bundle_bytes=${backup.bundleBytes} runs=${backup.runs
      .map((value) => value.toFixed(2))
      .join(',')}`,
  );
});
