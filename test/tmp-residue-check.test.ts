import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_HISTORY_MIN_AGE_MS,
  OWNED_TEMP_MARKER,
  cleanHistoricalResidue,
  formatHistoryCleanup,
  formatResidueReport,
  scanResidue,
  snapshotTmpDir,
  writeBaselineFile,
} from '../scripts/lib/tmp-residue.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'check-tmp-residue.ts');
const SECRET_CONTENT = 'TOP-SECRET-DO-NOT-PRINT-123';

function makeTmpRoot(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-residue-root-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeDir(root: string, name: string, secret = false): string {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  if (secret) fs.writeFileSync(path.join(dir, 'secret.key'), SECRET_CONTENT);
  return dir;
}

function runCli(args: string[]): { status: number | null; output: string } {
  const result = spawnSync(process.execPath, ['--no-warnings', SCRIPT, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  return { status: result.status, output: `${result.stdout || ''}${result.stderr || ''}` };
}

const OLD_AGE_MS = 2 * 60 * 60_000;

function writeMarker(dir: string, info: Record<string, unknown>): void {
  fs.writeFileSync(path.join(dir, OWNED_TEMP_MARKER), `${JSON.stringify(info)}\n`);
}

function ageDir(dir: string, ageMs: number): void {
  const when = new Date(Date.now() - ageMs);
  fs.utimesSync(dir, when, when);
}

function makeMarkedDir(
  root: string,
  name: string,
  {
    info = { kind: 'test', pid: 999999, active: false },
    ageMs = 0,
    secret = false,
  }: { info?: Record<string, unknown>; ageMs?: number; secret?: boolean } = {},
): string {
  const dir = makeDir(root, name, secret);
  writeMarker(dir, info);
  if (ageMs > 0) ageDir(dir, ageMs);
  return dir;
}

test('scanResidue：基线外新残留阻断，既有目录不误报', (t) => {
  const root = makeTmpRoot(t);
  makeDir(root, 'subdeck-old-dir', true);
  const baseline = snapshotTmpDir(root, ['subdeck-']);
  makeDir(root, 'subdeck-new-dir', true);
  const report = scanResidue({
    tmpRoot: root,
    baselineEntries: baseline.entries,
    prefixes: ['subdeck-'],
  });
  assert.equal(report.residue.length, 1);
  assert.equal(report.residue[0].name, 'subdeck-new-dir');
  assert.equal(report.residue[0].reason, 'new-since-baseline');
  assert.equal(report.ignoredPreexisting, 1);
  const lines = formatResidueReport(report).join('\n');
  assert.ok(lines.includes('subdeck-new-dir'));
  assert.equal(lines.includes(SECRET_CONTENT), false);
});

test('scanResidue：并发其他 runId、活动 marker 与符号链接不误报不删除', (t) => {
  const root = makeTmpRoot(t);
  const baseline = snapshotTmpDir(root, ['subdeck-']);
  const concurrent = makeDir(root, 'subdeck-concurrent-dir');
  writeMarker(concurrent, { runId: 'other-run', kind: 'test', pid: 999999 });
  const active = makeDir(root, 'subdeck-active-dir');
  writeMarker(active, { active: true, pid: process.pid });
  const target = makeDir(root, 'target-outside');
  fs.writeFileSync(path.join(target, 'secret.key'), SECRET_CONTENT);
  const link = path.join(root, 'subdeck-link-dir');
  fs.symlinkSync(target, link);
  const report = scanResidue({
    tmpRoot: root,
    baselineEntries: baseline.entries,
    prefixes: ['subdeck-'],
    runId: 'current-run',
  });
  assert.deepEqual(report.residue, []);
  assert.equal(report.ignoredForeign, 1);
  assert.equal(report.ignoredSymlinks, 1);
  assert.equal(report.ignoredActive, 1);
  assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
  assert.equal(fs.existsSync(path.join(target, 'secret.key')), true);
});

test('scanResidue：当前 runId 所有权残留判定（marker 或目录名）', (t) => {
  const root = makeTmpRoot(t);
  const marked = makeDir(root, `subdeck-owned-${process.pid}`);
  writeMarker(marked, { runId: 'run-123', kind: 'test' });
  makeDir(root, 'subdeck-named-run-123-dir');
  const report = scanResidue({ tmpRoot: root, prefixes: ['subdeck-'], runId: 'run-123' });
  assert.equal(report.residue.length, 2);
  assert.ok(report.residue.every((item) => item.reason === 'owned'));
});

test('CLI：注入残留非零退出且不输出密钥内容；既有/并发目录返回 0 且不删除', (t) => {
  const root = makeTmpRoot(t);
  const baselineFile = path.join(root, 'baseline.json');
  makeDir(root, 'subdeck-preexisting', true);
  assert.equal(runCli(['--record-baseline', baselineFile, '--tmp-root', root]).status, 0);
  const clean = runCli(['--baseline-file', baselineFile, '--tmp-root', root, '--run-id', 'cur']);
  assert.equal(clean.status, 0, clean.output);
  const foreign = makeDir(root, 'subdeck-foreign');
  writeMarker(foreign, { runId: 'other', kind: 'test' });
  assert.equal(
    runCli(['--baseline-file', baselineFile, '--tmp-root', root, '--run-id', 'cur']).status,
    0,
  );
  const injected = makeDir(root, 'subdeck-injected', true);
  const blocked = runCli(['--baseline-file', baselineFile, '--tmp-root', root, '--run-id', 'cur']);
  assert.equal(blocked.status, 1, blocked.output);
  assert.ok(blocked.output.includes('subdeck-injected'), blocked.output);
  assert.equal(blocked.output.includes(SECRET_CONTENT), false);
  assert.equal(fs.existsSync(injected), true, '门禁检查只报告不删除');
  assert.equal(fs.existsSync(foreign), true, '并发目录不删除');
  const missingMode = runCli(['--tmp-root', root]);
  assert.equal(missingMode.status, 2, '缺少基线/runId 应报用法错误');
  assert.ok(missingMode.output.includes('用法：'), missingMode.output);
  const noArgs = runCli([]);
  assert.equal(noArgs.status, 2, '无参数必须明确用法错误，不默认全量扫描');
  assert.ok(noArgs.output.includes('用法：'), noArgs.output);
  const help = runCli(['--help']);
  assert.equal(help.status, 0, help.output);
  assert.ok(help.output.includes('用法：'), help.output);
  assert.equal(
    runCli(['--baseline-file', path.join(root, 'missing.json'), '--tmp-root', root]).status,
    2,
  );
});

test('历史清理显式路径：仅删带所有权标记且过龄的自建窄前缀目录', (t) => {
  const root = makeTmpRoot(t);
  makeMarkedDir(root, 'subdeck-test-history-a', { secret: true, ageMs: OLD_AGE_MS });
  makeMarkedDir(root, 'subdeck-test-history-b', { ageMs: OLD_AGE_MS });
  const unmarked = makeDir(root, 'subdeck-test-unmarked', true);
  ageDir(unmarked, OLD_AGE_MS);
  const fixtureMarked = makeMarkedDir(root, 'fixture-history-marked', { ageMs: OLD_AGE_MS });
  const target = makeDir(root, 'keep-target');
  fs.writeFileSync(path.join(target, 'secret.key'), SECRET_CONTENT);
  fs.symlinkSync(target, path.join(root, 'subdeck-test-history-link'));
  const active = makeMarkedDir(root, 'subdeck-test-history-active', {
    info: { runId: 'run-x', active: true, pid: process.pid },
    ageMs: OLD_AGE_MS,
  });
  const recent = makeMarkedDir(root, 'subdeck-test-history-recent');
  makeDir(root, 'unrelated-dir');
  const result = runCli(['--clean-history', '--tmp-root', root, '--min-age-minutes', '60']);
  assert.equal(result.status, 0, result.output);
  assert.ok(result.output.includes('删除 2'), result.output);
  assert.ok(result.output.includes('缺少所有权标记 1'), result.output);
  assert.equal(result.output.includes(SECRET_CONTENT), false);
  assert.equal(fs.existsSync(path.join(root, 'subdeck-test-history-a')), false);
  assert.equal(fs.existsSync(path.join(root, 'subdeck-test-history-b')), false);
  assert.equal(fs.existsSync(unmarked), true, '无所有权标记的历史目录不得删除');
  assert.equal(fs.existsSync(fixtureMarked), true, '默认窄前缀不匹配 fixture-');
  assert.equal(fs.existsSync(active), true, '活动目录不得删除');
  assert.equal(fs.existsSync(recent), true, '未过龄目录不得删除');
  assert.equal(fs.lstatSync(path.join(root, 'subdeck-test-history-link')).isSymbolicLink(), true);
  assert.equal(fs.existsSync(path.join(target, 'secret.key')), true);
  assert.equal(fs.existsSync(path.join(root, 'unrelated-dir')), true);
});

test('历史清理显式前缀仍要求所有权标记；最小年龄为 0/非法值时拒绝', (t) => {
  const root = makeTmpRoot(t);
  const unmarked = makeDir(root, 'subdeck-test-explicit-unmarked', true);
  ageDir(unmarked, OLD_AGE_MS);
  const marked = makeMarkedDir(root, 'subdeck-test-explicit-marked', { ageMs: OLD_AGE_MS });
  for (const minutes of ['0', '-1', 'abc', '1.5']) {
    const bad = runCli([
      '--clean-history',
      '--tmp-root',
      root,
      '--prefix',
      'subdeck-',
      '--min-age-minutes',
      minutes,
    ]);
    assert.equal(bad.status, 2, `${minutes}: ${bad.output}`);
    assert.ok(bad.output.includes('正整数'), bad.output);
    assert.equal(fs.existsSync(marked), true, '参数非法不得删除目录');
  }
  const ok = runCli([
    '--clean-history',
    '--tmp-root',
    root,
    '--prefix',
    'subdeck-',
    '--min-age-minutes',
    '1',
  ]);
  assert.equal(ok.status, 0, ok.output);
  assert.ok(ok.output.includes('删除 1'), ok.output);
  assert.ok(ok.output.includes('缺少所有权标记 1'), ok.output);
  assert.equal(fs.existsSync(unmarked), true, '显式前缀也不得删无标记目录');
  assert.equal(fs.existsSync(marked), false);
});

test('历史清理与删除失败降级：失败只计数/告警，不抛出且不代表门禁失败', (t) => {
  const root = makeTmpRoot(t);
  makeMarkedDir(root, 'subdeck-test-fail-a', { secret: true, ageMs: OLD_AGE_MS });
  makeMarkedDir(root, 'subdeck-test-fail-b', { ageMs: OLD_AGE_MS });
  const logs: string[] = [];
  const result = cleanHistoricalResidue({
    tmpRoot: root,
    prefixes: ['subdeck-'],
    minAgeMs: DEFAULT_HISTORY_MIN_AGE_MS,
    rmSyncImpl: (() => {
      const err: Error & { code?: string } = new Error('injected rm failure');
      err.code = 'EPERM';
      throw err;
    }) as typeof fs.rmSync,
    log: (line) => logs.push(line),
  });
  assert.equal(result.failed, 2);
  assert.equal(result.removed, 0);
  assert.equal(result.scanned, 2);
  assert.equal(logs.length, 2);
  assert.ok(logs.every((line) => line.includes('EPERM') && !line.includes(SECRET_CONTENT)));
  assert.ok(formatHistoryCleanup(result).includes('失败 2'));
  assert.equal(fs.existsSync(path.join(root, 'subdeck-test-fail-a')), true);
  assert.throws(
    () => cleanHistoricalResidue({ tmpRoot: root, prefixes: ['subdeck-'], minAgeMs: 0 }),
    /不得低于 1 分钟/,
  );
  assert.throws(
    () => cleanHistoricalResidue({ tmpRoot: root, prefixes: ['subdeck-'], minAgeMs: 59_999 }),
    /不得低于 1 分钟/,
  );
  const recentRoot = makeTmpRoot(t);
  const recentDir = makeMarkedDir(recentRoot, 'subdeck-test-recent-dir');
  const recent = cleanHistoricalResidue({ tmpRoot: recentRoot, prefixes: ['subdeck-'] });
  assert.equal(recent.skippedRecent, 1);
  assert.equal(recent.removed, 0);
  assert.equal(fs.existsSync(recentDir), true);
  writeBaselineFile(path.join(root, 'b.json'), snapshotTmpDir(root, ['subdeck-']));
});
