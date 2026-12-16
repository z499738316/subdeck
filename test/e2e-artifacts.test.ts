import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import {
  E2E_ARTIFACT_MARKER,
  E2E_DEFAULT_KEEP_RUNS,
  pruneE2eArtifacts,
  readRunMarker,
  resolveKeepRuns,
  summarizePrune,
  writeRunMarker,
} from '../scripts/lib/e2e-artifacts.ts';

function makeRoot(t: TestContext): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-e2e-artifacts-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function addRun(
  root: string,
  shard: number,
  ts: number,
  pid: number,
  { marker = true, active = false } = {},
): string {
  const name = `shard-${shard}-${ts}-${pid}`;
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'result.txt'), 'artifact\n');
  if (marker) {
    writeRunMarker(dir, {
      version: 1,
      runId: `${ts}-${pid}`,
      kind: 'test',
      createdAt: new Date().toISOString(),
      shard,
      active,
      pid: active ? process.pid : undefined,
    });
  }
  return name;
}

const markedDirs = (root: string): string[] =>
  fs
    .readdirSync(root)
    .filter((name) => fs.existsSync(path.join(root, name, E2E_ARTIFACT_MARKER)))
    .sort();

test('resolveKeepRuns：默认 5、合法范围 1–50、非法值回退并明确告警', () => {
  assert.deepEqual(resolveKeepRuns({}), { keep: E2E_DEFAULT_KEEP_RUNS });
  assert.equal(E2E_DEFAULT_KEEP_RUNS, 5);
  assert.deepEqual(resolveKeepRuns({ E2E_KEEP_RUNS: ' 3 ' }), { keep: 3 });
  assert.deepEqual(resolveKeepRuns({ E2E_KEEP_RUNS: '1' }), { keep: 1 });
  assert.deepEqual(resolveKeepRuns({ E2E_KEEP_RUNS: '50' }), { keep: 50 });
  for (const raw of ['0', '51', '-1', 'abc', '2.5']) {
    const resolved = resolveKeepRuns({ E2E_KEEP_RUNS: raw });
    assert.equal(resolved.keep, 5, raw);
    assert.match(resolved.warning || '', /E2E_KEEP_RUNS 非法/, raw);
    assert.ok((resolved.warning || '').includes('回退默认 5'), raw);
  }
});

test('pruneE2eArtifacts：N 边界（≤N 不删、N+1 删最旧）与确定性排序', (t) => {
  const root = makeRoot(t);
  for (let i = 1; i <= 5; i += 1) addRun(root, 1, i * 100, 1000 + i);
  const atLimit = pruneE2eArtifacts({ root, keep: 5, log: () => {} });
  assert.deepEqual(atLimit.removed, []);
  assert.equal(markedDirs(root).length, 5);
  addRun(root, 2, 600, 9999);
  const over = pruneE2eArtifacts({ root, keep: 5, log: () => {} });
  assert.deepEqual(over.removed, ['shard-1-100-1001']);
  assert.equal(markedDirs(root).length, 5);
  assert.equal(fs.existsSync(path.join(root, 'shard-1-100-1001')), false);
  assert.ok(summarizePrune(over).includes('清理 1 份'));
});

test('pruneE2eArtifacts：绝不删除当前运行目录，即使它比保留窗口更旧', (t) => {
  const root = makeRoot(t);
  const current = addRun(root, 1, 100, 1);
  const currentRunId = readRunMarker(path.join(root, current))?.runId;
  for (let i = 2; i <= 6; i += 1) addRun(root, 1, i * 100, i);
  const result = pruneE2eArtifacts({
    root,
    keep: 2,
    currentRunIds: [currentRunId || ''],
    log: () => {},
  });
  assert.equal(result.removed.includes(current), false);
  assert.equal(fs.existsSync(path.join(root, current)), true);
  assert.equal(fs.existsSync(path.join(root, 'shard-1-600-6')), true);
  assert.deepEqual(result.removed.sort(), ['shard-1-200-2', 'shard-1-300-3', 'shard-1-400-4']);
  const keepDir = path.join(root, 'shard-1-500-5');
  const second = pruneE2eArtifacts({ root, keep: 1, keepDirs: [keepDir], log: () => {} });
  assert.equal(fs.existsSync(keepDir), true);
  assert.equal(second.removed.includes('shard-1-500-5'), false);
});

test('pruneE2eArtifacts：活跃 marker 目录保护', (t) => {
  const root = makeRoot(t);
  const active = addRun(root, 1, 100, 1, { active: true });
  for (let i = 2; i <= 6; i += 1) addRun(root, 1, i * 100, i);
  const result = pruneE2eArtifacts({ root, keep: 1, log: () => {} });
  assert.equal(result.removed.includes(active), false);
  assert.equal(fs.existsSync(path.join(root, active)), true);
});

test('pruneE2eArtifacts：无关文件/目录/无 marker/符号链接一律不删', (t) => {
  const root = makeRoot(t);
  const outside = makeRoot(t);
  fs.writeFileSync(path.join(root, 'notes.txt'), 'keep\n');
  fs.mkdirSync(path.join(root, 'other-dir'));
  const unmarked = addRun(root, 1, 100, 1, { marker: false });
  const target = path.join(outside, 'target');
  writeRunMarker(target, {
    version: 1,
    runId: '9-9',
    kind: 'test',
    createdAt: new Date().toISOString(),
  });
  const link = path.join(root, 'shard-1-150-2');
  fs.symlinkSync(target, link);
  for (let i = 2; i <= 5; i += 1) addRun(root, 2, i * 100, 10 + i);
  const result = pruneE2eArtifacts({ root, keep: 1, log: () => {} });
  assert.equal(fs.existsSync(path.join(root, 'notes.txt')), true);
  assert.equal(fs.existsSync(path.join(root, 'other-dir')), true);
  assert.equal(fs.existsSync(path.join(root, unmarked)), true);
  assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
  assert.equal(fs.existsSync(target), true);
  assert.equal(
    result.removed.some((name) => name.includes('150')),
    false,
  );
});

test('pruneE2eArtifacts：删除失败只告警降级，不抛错且不影响其它目录', (t) => {
  const root = makeRoot(t);
  for (let i = 1; i <= 4; i += 1) addRun(root, 1, i * 100, i);
  const warnings: string[] = [];
  const result = pruneE2eArtifacts({
    root,
    keep: 1,
    log: (line) => warnings.push(line),
    rmSyncImpl: (() => {
      const err: Error & { code?: string } = new Error('injected rm failure');
      err.code = 'EACCES';
      throw err;
    }) as typeof fs.rmSync,
  });
  assert.deepEqual(result.removed, []);
  assert.equal(result.kept.length, 1);
  assert.equal(result.warnings.length, 3);
  assert.equal(warnings.length, 3);
  assert.ok(warnings.every((line) => line.includes('[e2e-artifacts] 清理旧产物失败')));
  assert.ok(warnings.every((line) => line.includes('EACCES')));
  assert.equal(markedDirs(root).length, 4);
});

test('pruneE2eArtifacts：多轮模拟后自有目录数始终 ≤N 且当前目录保留', (t) => {
  const root = makeRoot(t);
  const seeded = ['shard-1-1-2', 'shard-1-2-3'];
  for (const old of seeded) {
    fs.mkdirSync(path.join(root, old));
  }
  for (let round = 1; round <= 8; round += 1) {
    const ts = 1000 * round;
    const runId = `${ts}-${2000 + round}`;
    const last = addRun(root, 1, ts, 2000 + round);
    pruneE2eArtifacts({ root, keep: 5, currentRunIds: [runId], log: () => {} });
    assert.ok(markedDirs(root).length <= 5, `round ${round}`);
    assert.equal(fs.existsSync(path.join(root, last)), true);
  }
  assert.equal(markedDirs(root).length, 5);
  assert.equal(fs.existsSync(path.join(root, 'shard-1-1-2')), true, '无 marker 历史目录不处理');
  assert.equal(fs.existsSync(path.join(root, 'shard-1-2-3')), true);
});

test('e2e-sharded 接入保留策略与所有权 marker；e2e 工作流仍上传 test-results/', () => {
  const script = fs.readFileSync(path.join(process.cwd(), 'scripts', 'e2e-sharded.ts'), 'utf8');
  assert.ok(script.includes('pruneE2eArtifacts'));
  assert.ok(script.includes('writeRunMarker'));
  assert.ok(script.includes('resolveKeepRuns'));
  assert.ok(script.includes('currentRunIds: [runId]'));
  const workflow = fs.readFileSync(
    path.join(process.cwd(), '.github', 'workflows', 'e2e.yml'),
    'utf8',
  );
  assert.ok(workflow.includes('path: test-results/'));
  assert.ok(workflow.includes('if: failure()'));
});
