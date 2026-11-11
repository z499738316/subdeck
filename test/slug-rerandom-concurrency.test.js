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
  removeFinalRerandomReportFiles,
  removeRerandomReportTemps,
  reserveReportFiles,
} from '../scripts/lib/rerandom-report-files.js';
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
const REPORT_WORKER = new URL('./helpers/report-reserve-worker.js', import.meta.url);
const THREADS = 8;
const ROUNDS = 10;
const FIXED_STAMP = '20260101000000000';
const CONCURRENT_ENV = {
  SUBDECK_MIGRATION_TEST: '1',
  SUBDECK_MIGRATION_RUN_STAMP: FIXED_STAMP,
};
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

function runAsync(args, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--no-warnings', SCRIPT, ...args], {
      cwd: root,
      env: { ...cleanEnv(), ...env },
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

/*
 * N7：报告文件占位必须用 openSync(..., 'wx') 独占分配。以下用例用
 * worker 屏障/固定 runStamp 制造真实同名并发，验证不会覆盖或误删他人报告。
 */

function assertReservedUnique(reserved) {
  const jsonPaths = reserved.map((message) => message.json);
  const markdownPaths = reserved.map((message) => message.markdown);
  assert.equal(new Set(jsonPaths).size, THREADS, '并发占位出现同名 JSON');
  assert.equal(new Set(markdownPaths).size, THREADS, '并发占位出现同名 Markdown');
  for (const message of reserved) {
    assert.equal(fs.existsSync(message.json), true);
    assert.equal(fs.existsSync(message.markdown), true);
    assert.equal(fs.statSync(message.json).size, 0, '占位必须是空文件');
    assert.equal(fs.statSync(message.markdown).size, 0, '占位必须是空文件');
    assert.equal(modeOf(message.json), '600');
    assert.equal(modeOf(message.markdown), '600');
  }
}

function assertEvenCleanupIsolated(reserved) {
  for (const message of reserved) {
    if (message.index % 2 === 0) {
      assert.equal(fs.existsSync(message.json), false);
      assert.equal(fs.existsSync(message.tempJson), false);
    } else {
      assert.equal(fs.existsSync(message.json), true, '偶数线程误删了奇数线程的占位');
      assert.equal(fs.existsSync(message.tempJson), true, '偶数线程误删了奇数线程的临时报告');
    }
  }
}

function assertAllReservationsCleaned(reserved) {
  for (const message of reserved) {
    assert.equal(fs.existsSync(message.json), false);
    assert.equal(fs.existsSync(message.markdown), false);
    assert.equal(fs.existsSync(message.tempJson), false);
    assert.equal(fs.existsSync(message.tempMarkdown), false);
  }
}

test('reserveReportFiles：多线程同毫秒独占分配，各进程只清理自己的报告', async () => {
  const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-report-reserve-'));
  fs.chmodSync(workspaceRoot, 0o700);
  const barrier = new SharedArrayBuffer(8 * Int32Array.BYTES_PER_ELEMENT);
  const view = new Int32Array(barrier);
  const reserved = [];
  const deleted = [];
  const errors = [];
  const workers = [];
  const exits = [];
  try {
    for (let index = 0; index < THREADS; index += 1) {
      const worker = new Worker(REPORT_WORKER, {
        workerData: { workspaceRoot, runStamp: FIXED_STAMP, barrier, index },
      });
      worker.on('message', (message) => {
        if (message.type === 'reserved') reserved.push(message);
        if (message.type === 'deleted') deleted.push(message);
      });
      worker.on('error', (err) => errors.push(err));
      exits.push(new Promise((resolve) => worker.on('exit', resolve)));
      workers.push(worker);
    }
    await waitUntil(() => view[0] === THREADS, '报告 worker 屏障就绪');
    Atomics.store(view, 1, 1);
    Atomics.notify(view, 1);
    await waitUntil(() => reserved.length === THREADS, '全部线程占位报告文件');
    assert.deepEqual(errors, []);
    assertReservedUnique(reserved);

    // 偶数线程先清理：奇数线程的占位与临时报告必须原样保留。
    Atomics.store(view, 3, 1);
    Atomics.notify(view, 3);
    await waitUntil(() => view[4] === THREADS / 2, '偶数线程清理完成');
    assertEvenCleanupIsolated(reserved);

    Atomics.store(view, 5, 1);
    Atomics.notify(view, 5);
    await waitUntil(() => view[6] === THREADS / 2, '奇数线程清理完成');
    await Promise.all(exits);
    assert.deepEqual(errors, []);
    assert.equal(deleted.length, THREADS);
    assertAllReservationsCleaned(reserved);
    assert.deepEqual(fs.readdirSync(workspaceRoot), []);
  } finally {
    for (const worker of workers) await worker.terminate();
    fs.rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

test('reserveReportFiles：串行 -2 分配，失败清理不删除他人最终报告', () => {
  const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-report-reserve-'));
  fs.chmodSync(workspaceRoot, 0o700);
  try {
    const first = reserveReportFiles(workspaceRoot, FIXED_STAMP);
    const second = reserveReportFiles(workspaceRoot, FIXED_STAMP);
    assert.equal(path.basename(first.jsonPath), `slug-rerandom-${FIXED_STAMP}.json`);
    assert.equal(path.basename(second.jsonPath), `slug-rerandom-${FIXED_STAMP}-2.json`);
    assert.notEqual(first.markdownPath, second.markdownPath);

    removeFinalRerandomReportFiles(first);
    removeRerandomReportTemps(first);
    assert.equal(fs.existsSync(first.jsonPath), false);
    assert.equal(fs.existsSync(second.jsonPath), true, '清理第一个进程时删除了第二个进程的报告');
    assert.equal(fs.existsSync(second.markdownPath), true);
    removeFinalRerandomReportFiles(second);
    removeRerandomReportTemps(second);
    assert.deepEqual(fs.readdirSync(workspaceRoot), []);

    // Markdown 已被他人占用时，本进程必须撤回刚占位的 JSON 再尝试下一个后缀。
    const foreignMarkdown = path.join(workspaceRoot, `slug-rerandom-${FIXED_STAMP}.md`);
    fs.writeFileSync(foreignMarkdown, 'other process report\n', { mode: 0o600 });
    const third = reserveReportFiles(workspaceRoot, FIXED_STAMP);
    const fourth = reserveReportFiles(workspaceRoot, FIXED_STAMP);
    assert.equal(path.basename(third.jsonPath), `slug-rerandom-${FIXED_STAMP}-2.json`);
    assert.equal(path.basename(fourth.jsonPath), `slug-rerandom-${FIXED_STAMP}-3.json`);
    assert.equal(
      fs.existsSync(path.join(workspaceRoot, `slug-rerandom-${FIXED_STAMP}.json`)),
      false,
      'Markdown 冲突时未撤回自己的 JSON 占位',
    );
    assert.equal(fs.readFileSync(foreignMarkdown, 'utf8'), 'other process report\n');
    removeFinalRerandomReportFiles(third);
    removeFinalRerandomReportFiles(fourth);
    assert.equal(fs.existsSync(foreignMarkdown), true, '清理时删除了他人的 Markdown 报告');
  } finally {
    fs.rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

test('两个 CLI 并发 report 同毫秒：各自独立报告，plan_sha256 可按文件复算', async () => {
  const base = fixture();
  fs.chmodSync(base.dir, 0o700);
  for (let round = 0; round < ROUNDS; round += 1) {
    const { roundDir, dbPath } = prepareRound(base, `report-${round}`);
    const results = await Promise.all([
      runAsync(['--report', '--db', dbPath, '--db-kind', 'copy', '--json'], CONCURRENT_ENV),
      runAsync(['--report', '--db', dbPath, '--db-kind', 'copy', '--json'], CONCURRENT_ENV),
    ]);
    for (const result of results) assert.equal(result.status, 0, result.stderr);
    const outputs = results.map((result) => JSON.parse(result.stdout));
    assert.notEqual(outputs[0].report_path, outputs[1].report_path, `第 ${round} 轮覆盖同名报告`);
    for (const output of outputs) {
      const report = JSON.parse(fs.readFileSync(output.report_path, 'utf8'));
      assert.equal(report.mode, 'report');
      assert.equal(output.plan_sha256, fileSha256(output.report_path));
      assert.equal(modeOf(output.report_path), '600');
      assert.equal(modeOf(output.report_markdown_path), '600');
      assert.ok(fs.statSync(output.report_markdown_path).size > 0);
    }
    assert.deepEqual(listFiles(roundDir, /^\.slug-rerandom-.*\.tmp-/), []);
    const finals = listFiles(roundDir, /^slug-rerandom-.*\.json$/);
    assert.equal(finals.length, 2);
    for (const filePath of finals) assert.ok(fs.statSync(filePath).size > 0);
  }
});

function prepareMixedRound(base, index, plan) {
  const roundDir = path.join(base.dir, `mixed-${index}`);
  fs.mkdirSync(roundDir, { mode: 0o700 });
  fs.chmodSync(roundDir, 0o700);
  const reportDb = path.join(roundDir, 'report.db');
  const applyDb = path.join(roundDir, 'apply.db');
  fs.copyFileSync(base.dbPath, reportDb);
  fs.copyFileSync(base.dbPath, applyDb);
  const secretKey = path.join(roundDir, 'secret.key');
  fs.copyFileSync(path.join(base.dir, 'secret.key'), secretKey);
  fs.chmodSync(secretKey, 0o600);
  return { roundDir, reportDb, applyDb, applyResult: applyArgs(applyDb, plan) };
}

test('并发 report + apply 同毫秒：apply 已落盘报告不被 report 覆盖', async () => {
  const base = fixture();
  fs.chmodSync(base.dir, 0o700);
  const plan = makePlan(base.dbPath);
  for (let round = 0; round < ROUNDS; round += 1) {
    const { roundDir, reportDb, applyDb, applyResult } = prepareMixedRound(base, round, plan);
    const results = await Promise.all([
      runAsync(['--report', '--db', reportDb, '--db-kind', 'copy', '--json'], CONCURRENT_ENV),
      runAsync(applyResult, CONCURRENT_ENV),
    ]);
    for (const result of results) assert.equal(result.status, 0, result.stderr);
    const reportOut = JSON.parse(results[0].stdout);
    const applyOut = JSON.parse(results[1].stdout);
    assert.notEqual(reportOut.report_path, applyOut.report_path, `第 ${round} 轮报告重名`);
    assert.equal(reportOut.plan_sha256, fileSha256(reportOut.report_path));

    const reportBody = JSON.parse(fs.readFileSync(reportOut.report_path, 'utf8'));
    const applyBody = JSON.parse(fs.readFileSync(applyOut.report_path, 'utf8'));
    assert.equal(reportBody.mode, 'report');
    assert.equal(applyBody.mode, 'apply', 'apply 报告被并发 report 覆盖');
    assertAppliedToPlan(applyDb, applyBody);
    assert.equal(applyBody.plan_sha256 ?? '', '', 'plan_sha256 不得写进报告 JSON');

    assert.deepEqual(listFiles(roundDir, /^\.slug-rerandom-.*\.tmp-/), []);
    const finals = listFiles(roundDir, /^slug-rerandom-.*\.json$/);
    assert.equal(finals.length, 2);
    for (const filePath of finals) assert.ok(fs.statSync(filePath).size > 0);
  }
});
