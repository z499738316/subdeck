import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { reservePrivateDir } from '../scripts/lib/migration-util.js';
import {
  cleanupFixture,
  createRerandomFixture,
  fileSha256,
  listFiles,
  modeOf,
  readRerandomState,
} from './helpers/rerandom-fixture.js';

/*
 * P22-8/P22-9 回归：并发 apply 的备份目录必须独占分配。
 *
 * 1. reservePrivateDir 用 worker_threads + SharedArrayBuffer 屏障制造同毫秒并发；
 * 2. 两个真实 CLI 进程同时 apply（同一计划 / 不同计划），必须恰好一个成功，
 *    且失败进程不得清理成功进程的备份目录。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(root, 'scripts', 'migrate-slug-rerandom.js');
const WORKER = new URL('./helpers/reserve-dir-worker.js', import.meta.url);
const THREADS = 8;
const ROUNDS = 10;
const fixtures = [];

function cleanEnv() {
  const env = { ...process.env };
  for (const name of [
    'SUBDECK_MIGRATION_TEST',
    'SUBDECK_MIGRATION_DEBUG',
    'SUBDECK_MIGRATION_CONFIRM_PRODUCTION',
    'SUBDECK_REALTEST_DIR',
    'DATA_DIR',
  ]) {
    delete env[name];
  }
  return env;
}

function fixture() {
  const created = createRerandomFixture();
  fixtures.push(created);
  return created;
}

function runSync(args, env = {}) {
  return spawnSync(process.execPath, ['--no-warnings', SCRIPT, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...cleanEnv(), ...env },
  });
}

function runAsync(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--no-warnings', SCRIPT, ...args], {
      cwd: root,
      env: cleanEnv(),
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

async function waitUntil(predicate, label) {
  const deadline = Date.now() + 20000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`等待超时：${label}`);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

test.after(() => {
  for (const item of fixtures) cleanupFixture(item);
});

test('reservePrivateDir：多线程同毫秒独占分配，各自只清理自己的目录', async () => {
  const parentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-reserve-dir-'));
  fs.chmodSync(parentDir, 0o700);
  const barrier = new SharedArrayBuffer(4 * Int32Array.BYTES_PER_ELEMENT);
  const view = new Int32Array(barrier);
  const messages = { reserved: [], deleted: [] };
  const errors = [];
  const workers = [];
  const exits = [];
  try {
    for (let index = 0; index < THREADS; index += 1) {
      const worker = new Worker(WORKER, {
        workerData: {
          parentDir,
          baseName: 'backup-20260101000000000',
          barrier,
          index,
        },
      });
      worker.on('message', (message) => messages[message.type]?.push(message));
      worker.on('error', (err) => errors.push(err));
      exits.push(new Promise((resolve) => worker.on('exit', resolve)));
      workers.push(worker);
    }
    await waitUntil(() => view[0] === THREADS, '线程屏障就绪');
    Atomics.store(view, 1, 1);
    Atomics.notify(view, 1);
    await waitUntil(() => messages.reserved.length === THREADS, '全部线程分配目录');
    assert.deepEqual(errors, []);

    const dirs = messages.reserved.map((message) => message.dir);
    assert.equal(new Set(dirs).size, THREADS, '并发分配出现同名目录');
    for (const message of messages.reserved) {
      assert.equal(fs.existsSync(message.dir), true);
      assert.equal(modeOf(message.dir), '700');
      assert.deepEqual(fs.readdirSync(message.dir), [`owner-${message.index}.txt`]);
    }

    await waitUntil(() => view[2] === THREADS, '全部线程写完 owner');
    Atomics.store(view, 3, 1);
    Atomics.notify(view, 3);
    await waitUntil(() => messages.deleted.length === THREADS, '全部线程删除自己的目录');
    await Promise.all(exits);
    assert.deepEqual(errors, []);
    for (const dir of dirs) assert.equal(fs.existsSync(dir), false);
    assert.equal(fs.existsSync(parentDir), true, '父目录不能被清理');
    assert.deepEqual(fs.readdirSync(parentDir), []);
  } finally {
    for (const worker of workers) await worker.terminate();
    fs.rmSync(parentDir, { recursive: true, force: true });
  }
});

test('reservePrivateDir：串行重复申请返回 -2，已有目录不被覆盖', () => {
  const parentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-reserve-dir-'));
  try {
    const first = reservePrivateDir(parentDir, 'backup-x');
    const second = reservePrivateDir(parentDir, 'backup-x');
    assert.notEqual(first, second);
    assert.equal(path.basename(first), 'backup-x');
    assert.equal(path.basename(second), 'backup-x-2');
    assert.equal(fs.existsSync(first), true);
    assert.equal(modeOf(second), '700');
  } finally {
    fs.rmSync(parentDir, { recursive: true, force: true });
  }
});

function makePlan(dbPath) {
  const result = runSync(['--report', '--db', dbPath, '--json']);
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.match(output.plan_sha256, /^[a-f0-9]{64}$/);
  return { path: output.report_path, sha: output.plan_sha256 };
}

function prepareRound(base, index) {
  const roundDir = path.join(base.dir, `round-${index}`);
  fs.mkdirSync(roundDir, { mode: 0o700 });
  fs.chmodSync(roundDir, 0o700);
  const dbPath = path.join(roundDir, 'subdeck.db');
  fs.copyFileSync(base.dbPath, dbPath);
  const secretKey = path.join(roundDir, 'secret.key');
  fs.copyFileSync(path.join(base.dir, 'secret.key'), secretKey);
  fs.chmodSync(secretKey, 0o600);
  return { roundDir, dbPath };
}

function applyArgs(dbPath, plan) {
  return [
    '--apply',
    '--db',
    dbPath,
    '--db-kind',
    'copy',
    '--plan',
    plan.path,
    '--plan-sha256',
    plan.sha,
    '--json',
  ];
}

function assertAppliedToPlan(dbPath, report) {
  const state = readRerandomState(dbPath);
  const rows = new Map();
  for (const row of state.resources) rows.set(`resources:${row.id}`, row.slug);
  for (const row of state.aggregates) rows.set(`aggregates:${row.id}`, row.slug);
  for (const row of state.mcpServers) rows.set(`mcp_servers:${row.id}`, row.slug);
  for (const row of state.mcpAggregations) rows.set(`mcp_aggregations:${row.id}`, row.slug);
  for (const row of state.members) {
    rows.set(`mcp_aggregation_servers:${row.aggregation_id}:${row.id}`, row.slug);
  }
  const settings = new Map(state.settings.map((row) => [row.key, row.value]));
  assert.equal(report.entries.length, 25);
  for (const entry of report.entries) {
    const key =
      entry.table === 'settings'
        ? `settings:${entry.key}`
        : entry.table === 'mcp_aggregation_servers'
          ? `mcp_aggregation_servers:${entry.aggregation_id}:${entry.id}`
          : `${entry.table}:${entry.id}`;
    const actual = entry.table === 'settings' ? settings.get(entry.key) : rows.get(key);
    assert.equal(actual, entry.new_slug, `${key} 未按成功进程的计划写入`);
  }
  const marker = JSON.parse(settings.get('slug_rerandom_marker'));
  assert.equal(marker.run_id, report.marker.run_id);
  return marker;
}

async function assertSingleWinner({ roundDir, dbPath, results, plans }) {
  const winners = results.filter((result) => result.status === 0);
  assert.equal(winners.length, 1, `应恰好一个进程成功：${JSON.stringify(results)}`);
  for (const loser of results.filter((result) => result.status !== 0)) {
    // 第二个进程可能先看到 marker，也可能在事务内因 marker/行数变化中止。
    assert.equal(loser.status === 0, false);
    assert.equal(loser.stdout.includes('"mode":"apply"'), false);
  }

  const output = JSON.parse(winners[0].stdout);
  const report = JSON.parse(fs.readFileSync(output.report_path, 'utf8'));
  assertAppliedToPlan(dbPath, report);
  const markerRows = readRerandomState(dbPath).settings.filter(
    (row) => row.key === 'slug_rerandom_marker',
  );
  assert.equal(markerRows.length, 1, 'marker 必须只有一条');

  // 失败进程绝不能清理成功进程的备份目录。
  assert.equal(fs.existsSync(output.backup_path), true, '成功进程的备份目录被删除');
  const manifest = JSON.parse(
    fs.readFileSync(path.join(output.backup_path, 'manifest.json'), 'utf8'),
  );
  assert.equal(manifest.source.sha256, fileSha256(plans.sourceDb));
  assert.equal(modeOf(output.backup_path), '700');

  assert.deepEqual(listFiles(roundDir, /^\.slug-rerandom-.*\.tmp-/), []);
  const finals = listFiles(roundDir, /^slug-rerandom-.*\.json$/);
  assert.equal(finals.length, 1);
  assert.equal(finals[0], output.report_path);
  return report;
}

test('两个 CLI 并发 apply 同一冻结计划：恰好一个成功且计划一致', async () => {
  const base = fixture();
  fs.chmodSync(base.dir, 0o700);
  const plan = makePlan(base.dbPath);
  for (let round = 0; round < ROUNDS; round += 1) {
    const { roundDir, dbPath } = prepareRound(base, `same-${round}`);
    const results = await Promise.all([
      runAsync(applyArgs(dbPath, plan)),
      runAsync(applyArgs(dbPath, plan)),
    ]);
    await assertSingleWinner({
      roundDir,
      dbPath,
      results,
      plans: { sourceDb: base.dbPath },
    });
  }
});

test('两个 CLI 并发 apply 不同冻结计划：恰好一个成功且无混合值', async () => {
  const base = fixture();
  fs.chmodSync(base.dir, 0o700);
  const planA = makePlan(base.dbPath);
  const planB = makePlan(base.dbPath);
  assert.notEqual(planA.sha, planB.sha, '两次 report 必须生成不同计划');
  for (let round = 0; round < ROUNDS; round += 1) {
    const { roundDir, dbPath } = prepareRound(base, `diff-${round}`);
    const results = await Promise.all([
      runAsync(applyArgs(dbPath, planA)),
      runAsync(applyArgs(dbPath, planB)),
    ]);
    await assertSingleWinner({
      roundDir,
      dbPath,
      results,
      plans: { sourceDb: base.dbPath },
    });
  }
});
