/*
 * 主机采样保留清理：
 * - 只删 host_samples 中 received_ms 早于 now-24h 的记录；
 * - 24 小时内（含边界）保留；
 * - hosts.last_sample_json（最后状态摘要）与累计流量不受清理影响；
 * - startHostRetention 启动即清理一次、每小时重复，timer.unref() 不阻止进程退出。
 * 使用临时 DATA_DIR 与注入 now，不等待真实时间。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'R2-T-H-retention-'));
process.env.DATA_DIR = dataDir;

const { db } = await import('../src/db.js');
const { runHostSampleCleanup, startHostRetention, stopHostRetention } =
  await import('../src/modules/monitor-hosts/retention.js');

test.after(() => {
  stopHostRetention();
  try {
    db.close();
  } catch {
    /* 已关闭 */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const HOUR_MS = 60 * 60 * 1000;

function seedHost(hash) {
  const now = new Date().toISOString();
  const result = db
    .prepare(
      `INSERT INTO hosts
         (name, name_key, token_cipher, token_hash, token_hint, last_seen_ms, last_ts,
          last_sample_json, created_at, updated_at)
       VALUES (?, ?, 'v1.test', ?, 'abcd', ?, 1, ?, ?, ?)`,
    )
    .run(
      `R2-T-H-${hash}`,
      `r2-t-h-${hash}`,
      hash,
      Date.now() - 90 * HOUR_MS,
      JSON.stringify({ cpuPct: 7, cpuCores: 2, netRxTotalBytes: 123456 }),
      now,
      now,
    );
  return Number(result.lastInsertRowid);
}

function seedSample(hostId, receivedMs) {
  db.prepare(
    `INSERT INTO host_samples
       (host_id, sampled_at, received_ms, ts, cpu_pct, mem_total_bytes, mem_used_bytes,
        disk_total_bytes, disk_used_bytes, net_rx_total_bytes, net_tx_total_bytes,
        load1, load5, load15, uptime_seconds, ip)
     VALUES (?, ?, ?, ?, 1, 2, 1, 4, 2, 10, 20, 0, 0, 0, 60, '')`,
  ).run(hostId, new Date(receivedMs).toISOString(), receivedMs, Math.floor(receivedMs / 1000));
}

function receivedTimes(hostId) {
  return db
    .prepare('SELECT received_ms FROM host_samples WHERE host_id = ? ORDER BY received_ms ASC')
    .all(hostId)
    .map((row) => Number(row.received_ms));
}

test('25 小时前删除、24 小时内（含边界）保留，最后快照与累计流量不动', () => {
  const hostId = seedHost('cleanup');
  const now = 1_800_000_000_000;
  const old = now - 25 * HOUR_MS;
  const boundary = now - 24 * HOUR_MS;
  const recent = now - 23 * HOUR_MS;
  seedSample(hostId, old);
  seedSample(hostId, boundary);
  seedSample(hostId, recent);

  const before = db
    .prepare('SELECT last_sample_json, last_seen_ms FROM hosts WHERE id = ?')
    .get(hostId);
  const result = runHostSampleCleanup(now);
  assert.equal(result.deleted, 1);
  assert.deepEqual(receivedTimes(hostId), [boundary, recent]);

  const host = db
    .prepare('SELECT last_sample_json, last_seen_ms FROM hosts WHERE id = ?')
    .get(hostId);
  assert.match(host.last_sample_json, /"netRxTotalBytes":123456/);
  assert.equal(host.last_seen_ms, before.last_seen_ms);

  const second = runHostSampleCleanup(now + HOUR_MS);
  assert.equal(second.deleted, 1);
  assert.deepEqual(receivedTimes(hostId), [recent]);
  assert.match(
    db.prepare('SELECT last_sample_json FROM hosts WHERE id = ?').get(hostId).last_sample_json,
    /"cpuCores":2/,
  );
});

test('startHostRetention 启动即清理一次，timer.unref()，重复调用幂等', () => {
  const hostId = seedHost('timer');
  const oldNow = Date.now() - 25 * HOUR_MS;
  seedSample(hostId, oldNow);
  const recent = Date.now() - HOUR_MS;
  seedSample(hostId, recent);

  const timer = startHostRetention();
  assert.ok(timer);
  assert.equal(typeof timer.hasRef, 'function');
  assert.equal(timer.hasRef(), false);
  assert.deepEqual(receivedTimes(hostId), [recent]);
  assert.equal(startHostRetention(), timer);
  stopHostRetention();
  assert.equal(startHostRetention() !== timer, true);
  stopHostRetention();
});
