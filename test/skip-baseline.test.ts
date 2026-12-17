import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { zeroSkipFailure, type TapSummary } from '../scripts/lib/controlled-suites.ts';
import {
  SKIP_BASELINE_FILE,
  compareSkipBaseline,
  mergeBaselineMetadata,
  readSkipBaseline,
  scanSkipSources,
  scanSkipText,
  type SkipEntry,
} from '../scripts/lib/skip-baseline.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'check-skip-baseline.ts');

function entry(partial: Partial<SkipEntry> = {}): SkipEntry {
  return {
    file: 'test/sample.test.ts',
    kind: 'test-option',
    subject: 'case',
    condition: 'COND',
    count: 1,
    reason: '条件跳过',
    category: 'optional',
    ...partial,
  };
}

function runCli(args: string[], cwd = ROOT) {
  const result = spawnSync(process.execPath, ['--no-warnings', SCRIPT, ...args], {
    cwd,
    encoding: 'utf8',
  });
  return { status: result.status, output: `${result.stdout || ''}${result.stderr || ''}` };
}

test('scanSkipText：识别选项/简写/t.skip/skip 空参/fixme/skipIf 与 .only，忽略注释', () => {
  const samples = [
    ['test', '(', "'case A'", ', { skip: ', 'COND', ' }, () => {})'].join(''),
    ['test', '(', "'case B'", ', { skip }', ', () => {})'].join(''),
    ['t', '.skip(', "'host missing'", ')'].join(''),
    ['test', '.skip(', '!REAL', ', ', "'reason X'", ')'].join(''),
    ['test', '.skip(', ')'].join(''),
    ['test', '.fixme(', "'fixme A'", ', () => {})'].join(''),
    ['test', '.fixme(', ')'].join(''),
    ['test', '.skipIf(', 'process.env.CI', ')', '(', "'skipif A'", ', () => {})'].join(''),
    ['// ', 'test', '.skip(', "'commented'", ')'].join(''),
  ];
  const scanned = scanSkipText('test/sample.test.ts', samples.join('\n'));
  assert.deepEqual(scanned.only, []);
  const byKind = new Map<string, SkipEntry[]>();
  for (const item of scanned.entries) {
    const list = byKind.get(item.kind) || [];
    list.push(item);
    byKind.set(item.kind, list);
  }
  const options = byKind.get('test-option') || [];
  assert.equal(options.length, 2);
  assert.deepEqual(options.map((item) => [item.subject, item.condition]).sort(), [
    ['case A', 'COND'],
    ['case B', 'skip'],
  ]);
  const tSkip = byKind.get('t-skip') || [];
  assert.equal(tSkip.length, 1);
  assert.equal(tSkip[0].reason, 'host missing');
  const testSkip = byKind.get('test-skip') || [];
  assert.equal(testSkip.length, 2);
  assert.deepEqual(
    testSkip.map((item) => [item.subject, item.reason]).sort(),
    [
      ['!REAL', 'reason X'],
      ['(无参数)', '无参数跳过'],
    ].sort(),
  );
  const fixme = byKind.get('test-fixme') || [];
  assert.equal(fixme.length, 2);
  assert.deepEqual(fixme.map((item) => item.subject).sort(), ['(无参数)', 'fixme A']);
  const skipIf = byKind.get('test-skipif') || [];
  assert.equal(skipIf.length, 1);
  assert.equal(skipIf[0].subject, 'skipif A');
  assert.equal(skipIf[0].condition, 'process.env.CI');
  const onlySource = [['test', '.only(', "'x', () => {})"].join('')].join('\n');
  const only = scanSkipText('test/only.test.ts', `\n\n${onlySource}\n`);
  assert.equal(only.only.length, 1);
  assert.match(only.only[0], /test\/only\.test\.ts:\d+/);
});

test('scanSkipSources：默认覆盖 test/**/*.test.ts、e2e/**/*.spec.ts 与 web/src/**/*.test.{ts,tsx}', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-skip-scan-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (rel: string, text: string) => {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text);
  };
  const call = (...parts: string[]) => parts.join('');
  write('test/a.test.ts', `${call('test', ".skip('a', () => {});")}\n`);
  write('test/sub/nested.test.ts', `${call('test', ".fixme('nested', () => {});")}\n`);
  write('e2e/sub/b.spec.ts', `${call('test', ".skip(!REAL, 'vm');")}\n`);
  write(
    'web/src/components/c.test.tsx',
    `${call('test', ".skipIf(process.env.CI)('c', () => {});")}\n`,
  );
  write('web/src/helpers/not-a-test.ts', `${call('test', ".skip('ignored', () => {});")}\n`);
  const scanned = scanSkipSources(root);
  assert.equal(scanned.filesScanned, 4);
  const files = [...new Set(scanned.entries.map((item) => item.file))].sort();
  assert.deepEqual(files, [
    'e2e/sub/b.spec.ts',
    'test/a.test.ts',
    'test/sub/nested.test.ts',
    'web/src/components/c.test.tsx',
  ]);
  assert.deepEqual(scanned.entries.map((item) => item.kind).sort(), [
    'test-fixme',
    'test-skip',
    'test-skip',
    'test-skipif',
  ]);
});

test('compareSkipBaseline：已登记通过；新增未登记、计数变化、基线过期/缺原因失败', () => {
  const base = [entry()];
  assert.deepEqual(compareSkipBaseline([entry()], base), { ok: true, problems: [] });
  const added = compareSkipBaseline([entry(), entry({ subject: 'new case' })], base);
  assert.equal(added.ok, false);
  assert.ok(added.problems.some((item) => item.includes('未登记跳过')));
  const countChanged = compareSkipBaseline([entry({ count: 2 })], base);
  assert.equal(countChanged.ok, false);
  assert.ok(countChanged.problems.some((item) => item.includes('计数与基线不一致')));
  const stale = compareSkipBaseline([], base);
  assert.equal(stale.ok, false);
  assert.ok(stale.problems.some((item) => item.includes('基线登记但源码已无对应跳过')));
  const noReason = compareSkipBaseline([entry()], [entry({ reason: '' })]);
  assert.equal(noReason.ok, false);
  assert.ok(noReason.problems.some((item) => item.includes('缺少 reason')));
});

test('mergeBaselineMetadata：保留既有 reason/category，新增条目用扫描默认值', () => {
  const merged = mergeBaselineMetadata(
    [
      entry({ reason: 'default', category: 'optional' }),
      entry({ subject: 'new', condition: 'OTHER', reason: 'default' }),
    ],
    [entry({ reason: '人工原因', category: 'controlled' })],
  );
  assert.equal(merged[0].reason, '人工原因');
  assert.equal(merged[0].category, 'controlled');
  assert.equal(merged[1].reason, 'default');
});

test('仓库 skip 基线：覆盖 realdata/perf/真实 VM 与可选环境跳过且原因非空', () => {
  const loaded = readSkipBaseline(path.join(ROOT, SKIP_BASELINE_FILE));
  assert.equal(loaded.ok, true);
  const entries = loaded.ok ? loaded.baseline.entries : [];
  const files = new Set(entries.map((item) => item.file));
  for (const required of [
    'test/ai-gateway-p5-realdata.test.ts',
    'test/handler-modules-p2cd-realdata.test.ts',
    'test/mcp-p4-realdata.test.ts',
    'test/subscriptions-realdata.test.ts',
    'test/fixture-perf.test.ts',
    'test/w1-1-bench.test.ts',
    'e2e/monitor/monitor-history-real-vm.spec.ts',
    'test/monitor-probe-http.test.ts',
    'test/dockerfile-open-source.test.ts',
    'test/monitor-install-script.test.ts',
    'test/vm-query-api.test.ts',
    'test/visual-manifest-contract.test.ts',
    'test/smtp-nodemailer.test.ts',
  ]) {
    assert.ok(files.has(required), `基线缺少 ${required}`);
  }
  for (const item of entries) {
    assert.ok(item.reason && item.reason.trim().length > 0, `${item.file} 缺少跳过原因`);
    assert.ok(item.category === 'controlled' || item.category === 'optional');
  }
  const controlled = entries
    .filter((item) => item.category === 'controlled')
    .map((item) => item.file);
  for (const file of [
    'test/ai-gateway-p5-realdata.test.ts',
    'test/fixture-perf.test.ts',
    'test/w1-1-bench.test.ts',
    'e2e/monitor/monitor-history-real-vm.spec.ts',
  ]) {
    assert.ok(controlled.includes(file), `${file} 应标记 controlled`);
  }
});

test('CLI：默认门禁通过；--suite 要求目标套件 0 skip（含解析失败分支）', () => {
  const defaultRun = runCli([]);
  assert.equal(defaultRun.status, 0, defaultRun.output);
  assert.ok(defaultRun.output.includes('[skip-baseline] 通过'), defaultRun.output);
  const suiteRun = runCli(['--suite', 'test/auth-totp.test.ts']);
  assert.equal(suiteRun.status, 0, suiteRun.output);
  assert.ok(suiteRun.output.includes('目标套件 0 skip'), suiteRun.output);
  assert.equal(runCli(['--suite']).status, 2);
  assert.equal(runCli(['--suite', 'test/not-exist.test.ts']).status, 2);
  assert.equal(runCli(['--unknown']).status, 2);
});

test('zeroSkipFailure：0 skip 通过；skip/fail/cancelled/空套件均失败', () => {
  const ok: TapSummary = { tests: 3, pass: 3, fail: 0, skipped: 0, cancelled: 0, todo: 0 };
  assert.equal(zeroSkipFailure(ok), null);
  assert.match(zeroSkipFailure({ ...ok, skipped: 1 }) || '', /跳过用例/);
  assert.match(zeroSkipFailure({ ...ok, fail: 1 }) || '', /失败用例/);
  assert.match(zeroSkipFailure({ ...ok, cancelled: 1 }) || '', /取消用例/);
  assert.match(zeroSkipFailure({ ...ok, tests: 0, pass: 0 }) || '', /未执行/);
  assert.match(zeroSkipFailure(null) || '', /无法解析/);
});

function cleanControlledEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  for (const key of [
    'SUBDECK_REALTEST_DIR',
    'CONTROLLED_MODE',
    'CONTROLLED_REALTEST_DIR',
    'CONTROLLED_PERF_SUITES',
    'FIXTURE_PERF',
    'W1_BENCH',
    'GITHUB_STEP_SUMMARY',
  ]) {
    delete env[key];
  }
  return { ...env, ...extra };
}

test('受控测试脚本：缺环境明确输出 skipped/unavailable 与摘要；非法输入报错', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-controlled-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const summary = path.join(dir, 'summary.md');
  const script = path.join(ROOT, 'scripts', 'run-controlled-tests.ts');
  const env = cleanControlledEnv({ GITHUB_STEP_SUMMARY: summary });
  const missing = spawnSync(process.execPath, ['--no-warnings', script, '--mode', 'all'], {
    cwd: ROOT,
    encoding: 'utf8',
    env,
  });
  const missingOut = `${missing.stdout || ''}${missing.stderr || ''}`;
  assert.equal(missing.status, 0, missingOut);
  assert.ok(missingOut.includes('::notice'), missingOut);
  assert.ok(missingOut.includes('SUBDECK_REALTEST_DIR 未设置'), missingOut);
  assert.ok(missingOut.includes('FIXTURE_PERF/W1_BENCH 未启用'), missingOut);
  const summaryText = fs.readFileSync(summary, 'utf8');
  assert.ok(summaryText.includes('skipped/unavailable'), summaryText);
  const badMode = spawnSync(process.execPath, ['--no-warnings', script, '--mode', 'prod'], {
    cwd: ROOT,
    encoding: 'utf8',
    env,
  });
  assert.equal(badMode.status, 2);
  const badDir = spawnSync(process.execPath, ['--no-warnings', script, '--mode', 'realdata'], {
    cwd: ROOT,
    encoding: 'utf8',
    env: cleanControlledEnv({ SUBDECK_REALTEST_DIR: path.join(dir, 'missing-master') }),
  });
  assert.equal(badDir.status, 2);
});
