import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  computeGateFingerprint,
  explainGateReuse,
  explainGateTestReuse,
  GATE_RECORD_FILE,
  GATE_TEST_RECORD_FILE,
  readGateRecord,
  runGateDev,
  writeGateRecord,
  writeGateTestRecord,
} from '../scripts/lib/gate-steps.ts';

type Repo = { cwd: string; first: string; env: NodeJS.ProcessEnv };
type GateFingerprintResult = {
  ok: boolean;
  error?: string;
  fingerprint?: string;
  head?: string;
  baseRef?: string;
  baseCommit?: string;
  envHash?: string;
};
type FingerprintOptions = { cwd: string; env?: NodeJS.ProcessEnv };
type ComputeGateFingerprint = (options: FingerprintOptions) => GateFingerprintResult;
type GateReuseDecision = {
  reuse: boolean;
  reason: string;
  record?: { recordedAt: string };
};
type ReuseOptions = { cwd: string; env?: NodeJS.ProcessEnv; recordPath?: string };
type ExplainGateReuse = (options: ReuseOptions) => GateReuseDecision;
type GateTestReuseDecision = { reuse: boolean; reason: string };
type ExplainGateTestReuse = (options: ReuseOptions) => GateTestReuseDecision;
type GateStep = { name: string; cmd: string; args: string[]; when?: string };
type RunGateDevOptions = {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  recordPath?: string;
  steps?: GateStep[];
  log?: (line: string) => void;
  tee?: string;
};
type RunGateDev = (options: RunGateDevOptions) => number;
type GateCase = [string, (repo: Repo) => void, boolean];
type BadRecord = [string, string | null, RegExp];
type Runner = { dir: string; log: string };
type SeedTestRecordOptions = { env?: NodeJS.ProcessEnv; logPath?: string };
type RunCliOptions = { env?: NodeJS.ProcessEnv; args?: string[] };

/*
 * gate:dev / gate:test 复用指纹/记录单测（S2a AC-04、S6-Opt-6 AC-01/02/03）。
 * 全部在 mkdtemp 的临时 git 仓库里进行，不读写仓库真实文件；用后清理。
 * gate:test 全量路径用 PATH 上的假 npm 脚本注入步骤，绝不真跑仓库的 test/test:web/e2e。
 */

const tmpRoots: string[] = [];
test.after(() => {
  for (const dir of tmpRoots) fs.rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function makeRepo(): Repo {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-gate-test-'));
  tmpRoots.push(cwd);
  git(cwd, 'init', '-q');
  fs.writeFileSync(path.join(cwd, '.gitignore'), '.tmp-*\nnode_modules/\n.quality/logs/\n');
  fs.writeFileSync(path.join(cwd, 'a.txt'), 'alpha\n');
  fs.writeFileSync(path.join(cwd, 'b.txt'), 'beta\n');
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-qm', 'first');
  const first = git(cwd, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(cwd, 'c.txt'), 'gamma\n');
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-qm', 'second');
  return { cwd, first, env: {} };
}

const fp = (repo: Repo, env: NodeJS.ProcessEnv = repo.env): string => {
  const result = (computeGateFingerprint as ComputeGateFingerprint)({ cwd: repo.cwd, env });
  if (!result.ok) throw new Error(result.error);
  assert.ok(result.fingerprint, 'computeGateFingerprint 成功时必须返回指纹');
  return result.fingerprint;
};
const write = (repo: Repo, rel: string, text: string) =>
  fs.writeFileSync(path.join(repo.cwd, rel), text);

test('干净仓库指纹稳定，且含 HEAD 与 base', () => {
  const repo = makeRepo();
  const a = (computeGateFingerprint as ComputeGateFingerprint)({ cwd: repo.cwd, env: {} });
  assert.equal(a.fingerprint, fp(repo));
  assert.match(a.fingerprint, /^[0-9a-f]{64}$/);
  assert.equal(a.head, git(repo.cwd, 'rev-parse', 'HEAD'));
  assert.equal(a.baseCommit, a.head, '无 origin/main 时 base 退回 HEAD');
  assert.equal(a.baseRef, '');
});

const CASES: GateCase[] = [
  ['改已跟踪文件', (r) => write(r, 'a.txt', 'alpha2\n'), true],
  ['只暂存（工作区再改回）', (r) => stageOnly(r), true],
  ['删除已跟踪文件', (r) => fs.rmSync(path.join(r.cwd, 'b.txt')), true],
  ['新增未跟踪文件', (r) => write(r, 'new.txt', 'x\n'), true],
  ['未跟踪文件内容变化', (r) => untrackedEdit(r), true],
  ['新增 ignored 文件', (r) => write(r, '.tmp-x', 'ignored\n'), false],
  ['ignored 目录', (r) => ignoredDir(r), false],
  ['改了又改回', (r) => roundTrip(r), false],
  ['空提交改变 HEAD', (r) => git(r.cwd, 'commit', '-q', '--allow-empty', '-m', 'e'), true],
];

function stageOnly(repo: Repo) {
  write(repo, 'a.txt', 'staged\n');
  git(repo.cwd, 'add', 'a.txt');
  write(repo, 'a.txt', 'alpha\n');
}
function untrackedEdit(repo: Repo) {
  // 基线里已有一个未跟踪文件，再改其内容
  write(repo, 'u.txt', 'two\n');
}
function ignoredDir(repo: Repo) {
  fs.mkdirSync(path.join(repo.cwd, 'node_modules/x'), { recursive: true });
  write(repo, 'node_modules/x/i.js', 'x\n');
}
function roundTrip(repo: Repo) {
  write(repo, 'a.txt', 'changed\n');
  write(repo, 'a.txt', 'alpha\n');
}

for (const [name, mutate, changes] of CASES) {
  test(`指纹：${name} -> ${changes ? '变化' : '不变'}`, () => {
    const repo = makeRepo();
    if (name === '未跟踪文件内容变化') write(repo, 'u.txt', 'one\n');
    const before = fp(repo);
    mutate(repo);
    assert.equal(fp(repo) !== before, changes);
  });
}

test('指纹：base 归一化为解析后的 commit（GATE_BASE_REF 写法不影响）', () => {
  const repo = makeRepo();
  const full = fp(repo, { GATE_BASE_REF: repo.first });
  const short = fp(repo, { GATE_BASE_REF: repo.first.slice(0, 7) });
  const head = fp(repo, { GATE_BASE_REF: 'HEAD' });
  assert.equal(full, short, '同一 commit 的完整/短 sha 写法 → 指纹相同');
  assert.notEqual(head, full, '解析后的 base commit 不同 → 指纹不同');
  assert.equal(full, fp(repo, { GATE_BASE_REF: repo.first }));
  const bad = (computeGateFingerprint as ComputeGateFingerprint)({
    cwd: repo.cwd,
    env: { GATE_BASE_REF: 'nope-ref', SECRET_TOKEN: 'do-not-leak-value' },
  });
  assert.equal(bad.ok, false);
  assert.equal(String(bad.error).includes('do-not-leak-value'), false);
});

test('记录：写入字段齐全且无多余字段，explain 判定复用', () => {
  const repo = makeRepo();
  const env = { GATE_BASE_REF: repo.first, SECRET_TOKEN: 'should-not-leak' };
  const current = (computeGateFingerprint as ComputeGateFingerprint)({ cwd: repo.cwd, env });
  const file = path.join(repo.cwd, GATE_RECORD_FILE);
  writeGateRecord(file, current, new Date('2026-11-14T00:00:00Z'));
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(Object.keys(raw).sort(), [
    'baseCommit',
    'baseRef',
    'envHash',
    'fingerprint',
    'head',
    'recordedAt',
    'version',
  ]);
  assert.equal(raw.version, 1);
  assert.equal(raw.baseRef, repo.first);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /should-not-leak|SECRET_TOKEN/);
  assert.equal(git(repo.cwd, 'status', '--porcelain'), '', '记录文件被 .tmp-* 忽略');
  const decision = (explainGateReuse as ExplainGateReuse)({ cwd: repo.cwd, env });
  assert.equal(decision.reuse, true);
  assert.ok(decision.record, '复用时必须带记录');
  assert.equal(decision.record.recordedAt, '2026-11-14T00:00:00.000Z');
  const other = (explainGateReuse as ExplainGateReuse)({ cwd: repo.cwd, env: {} });
  assert.equal(other.reuse, false);
  assert.match(other.reason, /base 变化/);
  git(repo.cwd, 'commit', '-q', '--allow-empty', '-m', 'e');
  assert.match((explainGateReuse as ExplainGateReuse)({ cwd: repo.cwd, env }).reason, /HEAD 变化/);
});

const BAD_RECORDS: BadRecord[] = [
  ['缺失', null, /无记录/],
  ['非 JSON', '{', /非 JSON/],
  ['数组', '[]', /格式不对/],
  ['缺字段', JSON.stringify({ version: 1, fingerprint: 'a'.repeat(64) }), /格式不对/],
  ['版本不对', null, /格式不对/],
];

for (const [name, text, reason] of BAD_RECORDS) {
  test(`记录${name} -> 不复用且不抛异常`, () => {
    const repo = makeRepo();
    const file = path.join(repo.cwd, GATE_RECORD_FILE);
    if (name === '版本不对') {
      const rec = writeGateRecord(
        file,
        (computeGateFingerprint as ComputeGateFingerprint)({ cwd: repo.cwd, env: {} }),
      );
      fs.writeFileSync(file, JSON.stringify({ ...rec, version: 2 }));
    } else if (text !== null) fs.writeFileSync(file, text);
    assert.equal(readGateRecord(file).ok, false);
    const decision = (explainGateReuse as ExplainGateReuse)({ cwd: repo.cwd, env: {} });
    assert.equal(decision.reuse, false);
    assert.match(decision.reason, reason);
  });
}

test('非 git 目录：explain 不复用、不抛', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-gate-test-nogit-'));
  tmpRoots.push(cwd);
  const decision = (explainGateReuse as ExplainGateReuse)({ cwd, env: {} });
  assert.equal(decision.reuse, false);
  assert.match(decision.reason, /无法计算指纹/);
});

const nodeStep = (name: string, code: string): GateStep => ({
  name,
  cmd: process.execPath,
  args: ['-e', code],
});
const quiet = () => {};

test('runGateDev：全部成功写记录；失败返回该步 rc、后续不跑、不写记录', () => {
  const repo = makeRepo();
  const file = path.join(repo.cwd, GATE_RECORD_FILE);
  const marker = path.join(repo.cwd, '.tmp-marker');
  const failing = [
    nodeStep('ok', ''),
    nodeStep('boom', 'process.exit(7)'),
    nodeStep('after', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'x')`),
  ];
  const rc = (runGateDev as RunGateDev)({
    cwd: repo.cwd,
    env: process.env,
    steps: failing,
    log: quiet,
  });
  assert.equal(rc, 7);
  assert.equal(fs.existsSync(marker), false, '失败后不执行后续步骤');
  assert.equal(fs.existsSync(file), false, '失败不写记录');
  const ok = (runGateDev as RunGateDev)({
    cwd: repo.cwd,
    env: {},
    steps: [nodeStep('ok', '')],
    log: quiet,
  });
  assert.equal(ok, 0);
  assert.equal((explainGateReuse as ExplainGateReuse)({ cwd: repo.cwd, env: {} }).reuse, true);
});

test('runGateDev：运行期间工作区变化 -> 不写记录', () => {
  const repo = makeRepo();
  const target = path.join(repo.cwd, 'a.txt');
  const dirty = nodeStep('dirty', `require('fs').writeFileSync(${JSON.stringify(target)}, 'z')`);
  const rc = (runGateDev as RunGateDev)({ cwd: repo.cwd, env: {}, steps: [dirty], log: quiet });
  assert.equal(rc, 0);
  assert.equal(fs.existsSync(path.join(repo.cwd, GATE_RECORD_FILE)), false);
});

/* ---------- gate:test 复用：CLI + PATH 假 npm（注入假步骤，不跑真实测试套件） ---------- */

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ENTRY = path.join(ROOT, 'scripts/gate-test.ts');
// 假 npm：记录被调用脚本名，可按 NPM_SHIM_FAIL/SLOW 让指定步骤失败或延迟并打印标记。
const NPM_SHIM = `#!/bin/sh
key="$1"
[ "$key" = "run" ] && key="$2"
printf '%s\\n' "\${key:-?}" >> "$NPM_SHIM_LOG"
if [ "\${NPM_SHIM_FAIL:-}" = "$key" ]; then exit "\${NPM_SHIM_EXIT:-7}"; fi
if [ "\${NPM_SHIM_SLOW:-}" = "$key" ]; then
  echo "SHIM_MARK $key"
  sleep "\${NPM_SHIM_SLEEP:-1}"
fi
exit 0
`;

function makeRunner(): Runner {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-gate-shim-'));
  tmpRoots.push(dir);
  fs.writeFileSync(path.join(dir, 'npm'), NPM_SHIM, { mode: 0o755 });
  return { dir, log: path.join(dir, 'npm-calls.log') };
}

function cliEnv(runner: Runner, extraEnv: NodeJS.ProcessEnv = {}) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GATE_BASE_REF: '',
    PATH: `${runner.dir}:${process.env.PATH}`,
    NPM_SHIM_LOG: runner.log,
    ...extraEnv,
  };
  // seed 记录用 env:{} 计算指纹；清掉会影响指纹的环境键，保证 CLI 与 seed 同口径。
  for (const key of [
    'VM_ENABLED',
    'VM_URL',
    'VM_TEST_BINARY',
    'SUBDECK_REALTEST_DIR',
    'E2E_VM_URL',
    'E2E_VM_ENABLED',
    'E2E_SHARDS',
    'HOST_AGENT_ASSET_DIR',
  ]) {
    delete env[key];
  }
  return env;
}

function runCli(repo: Repo, runner: Runner, { env = {}, args = [] }: RunCliOptions = {}) {
  return spawnSync(process.execPath, ['--no-warnings', ENTRY, ...args], {
    cwd: repo.cwd,
    env: cliEnv(runner, env),
    encoding: 'utf8',
    timeout: 30000,
  });
}

const shimCalls = (runner: Runner) =>
  fs.existsSync(runner.log) ? fs.readFileSync(runner.log, 'utf8').split('\n').filter(Boolean) : [];
const logDir = (repo: Repo) => path.join(repo.cwd, '.quality', 'logs');
const logEntries = (repo: Repo) =>
  fs.existsSync(logDir(repo)) ? fs.readdirSync(logDir(repo)) : [];
const testRecordFile = (repo: Repo) => path.join(repo.cwd, GATE_TEST_RECORD_FILE);
const readTestRecord = (repo: Repo) => JSON.parse(fs.readFileSync(testRecordFile(repo), 'utf8'));

function seedDevRecord(repo: Repo) {
  const current = (computeGateFingerprint as ComputeGateFingerprint)({ cwd: repo.cwd, env: {} });
  if (!current.ok) throw new Error(current.error);
  writeGateRecord(path.join(repo.cwd, GATE_RECORD_FILE), current);
}

function seedTestRecord(
  repo: Repo,
  { env = {}, logPath = '.quality/logs/seed.log' }: SeedTestRecordOptions = {},
) {
  const current = (computeGateFingerprint as ComputeGateFingerprint)({ cwd: repo.cwd, env });
  if (!current.ok) throw new Error(current.error);
  writeGateTestRecord(testRecordFile(repo), current, logPath);
}

test('gate:test 复用：同指纹第二次直接复用，不执行步骤、不新建日志、不改记录', () => {
  const repo = makeRepo();
  const runner = makeRunner();
  seedDevRecord(repo);
  const first = runCli(repo, runner);
  assert.equal(first.status, 0, first.stderr);
  assert.deepEqual(shimCalls(runner), [
    'check:no-new-js',
    'licenses:check',
    'public:check',
    'check:skip-baseline',
    'test',
    'test:web',
    'e2e:sharded',
  ]);
  const raw = readTestRecord(repo);
  assert.deepEqual(
    Object.keys(raw).sort(),
    [
      'baseCommit',
      'baseRef',
      'envHash',
      'fingerprint',
      'head',
      'logPath',
      'recordedAt',
      'version',
    ].sort(),
  );
  assert.equal(raw.version, 1);
  assert.equal(raw.head, git(repo.cwd, 'rev-parse', 'HEAD'));
  assert.match(raw.logPath, /^\.quality\/logs\/gate-test-.+\.log$/);
  const logFile = path.join(repo.cwd, raw.logPath);
  assert.ok(fs.existsSync(logFile), '记录 logPath 指向的日志应存在');
  const logText = fs.readFileSync(logFile, 'utf8');
  assert.match(logText, /\[gate:test\] 1\/7 check:no-new-js: npm run check:no-new-js/);
  assert.match(logText, /\[gate:test\] 2\/7 licenses:check: npm run licenses:check/);
  assert.match(logText, /\[gate:test\] 3\/7 public:check: npm run public:check/);
  assert.match(logText, /\[gate:test\] 4\/7 check:skip-baseline: npm run check:skip-baseline/);
  assert.match(logText, /\[gate:test\] 5\/7 test: npm test/);
  assert.match(logText, /\[gate:test\] 6\/7 test:web: npm run test:web/);
  assert.match(logText, /\[gate:test\] 7\/7 e2e: npm run e2e:sharded/);
  assert.equal(git(repo.cwd, 'status', '--porcelain'), '', '记录与日志被 gitignore 覆盖');
  const snap = {
    log: logText,
    record: raw,
    entries: logEntries(repo),
    calls: shimCalls(runner).length,
  };
  const second = runCli(repo, runner);
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /\[gate:test\] 复用上次 gate:test 结果（HEAD [0-9a-f]{7}，记录于 /);
  assert.ok(second.stdout.includes(raw.logPath), '复用输出应带日志路径');
  assert.equal(shimCalls(runner).length, snap.calls, '复用不执行测试步骤');
  assert.deepEqual(logEntries(repo), snap.entries, '复用不新建日志');
  assert.deepEqual(readTestRecord(repo), snap.record, '复用不改记录');
  assert.equal(fs.readFileSync(logFile, 'utf8'), snap.log, '复用不改日志');
});

test('gate:test 不复用：HEAD 变化（--explain 明确原因，全跑后刷新记录）', () => {
  const repo = makeRepo();
  const runner = makeRunner();
  seedDevRecord(repo);
  seedTestRecord(repo);
  git(repo.cwd, 'commit', '-q', '--allow-empty', '-m', 'move');
  const explain = runCli(repo, runner, { args: ['--explain'] });
  assert.equal(explain.status, 0);
  assert.match(explain.stdout, /不复用 gate:test 结果：HEAD 变化/);
  assert.deepEqual(shimCalls(runner), [], '--explain 不执行步骤');
  const full = runCli(repo, runner);
  assert.equal(full.status, 0, full.stderr);
  assert.equal(readTestRecord(repo).head, git(repo.cwd, 'rev-parse', 'HEAD'));
  assert.deepEqual(shimCalls(runner).slice(-3), ['test', 'test:web', 'e2e:sharded']);
});

test('gate:test 不复用：工作区脏（--explain 明确；脏态全量通过不写记录）', () => {
  const repo = makeRepo();
  const runner = makeRunner();
  seedDevRecord(repo);
  write(repo, 'a.txt', 'changed\n');
  const explain = runCli(repo, runner, { args: ['--explain'] });
  assert.equal(explain.status, 0);
  assert.match(explain.stdout, /\[gate:test\] 不复用（工作区不干净）/);
  assert.deepEqual(shimCalls(runner), [], '--explain 不执行步骤');
  assert.equal(fs.existsSync(logDir(repo)), false, '--explain 不建日志目录');
  const full = runCli(repo, runner);
  assert.equal(full.status, 0, full.stderr);
  assert.match(full.stdout, /通过但工作区脏，不写复用记录/);
  assert.equal(fs.existsSync(testRecordFile(repo)), false, '脏工作区通过也不写记录');
  assert.equal(logEntries(repo).length, 1, '全量运行（即使脏）留下日志');
});

test('gate:test 不复用：记录版本/格式不符、损坏或缺 logPath', () => {
  const repo = makeRepo();
  const runner = makeRunner();
  const explain = () => runCli(repo, runner, { args: ['--explain'] }).stdout;
  seedTestRecord(repo);
  const raw = readTestRecord(repo);
  fs.writeFileSync(testRecordFile(repo), JSON.stringify({ ...raw, version: 2 }));
  assert.match(explain(), /不复用 gate:test 结果：记录格式不对/);
  fs.writeFileSync(testRecordFile(repo), '{');
  assert.match(explain(), /记录损坏（非 JSON）/);
  writeGateRecord(
    testRecordFile(repo),
    (computeGateFingerprint as ComputeGateFingerprint)({ cwd: repo.cwd, env: {} }),
  );
  assert.match(explain(), /记录格式不对（缺 logPath）/);
});

test('gate:test 不复用：解析后的 base commit 变化', () => {
  const repo = makeRepo();
  const runner = makeRunner();
  seedTestRecord(repo, { env: { GATE_BASE_REF: repo.first } });
  const explain = runCli(repo, runner, { args: ['--explain'] });
  assert.equal(explain.status, 0);
  assert.match(explain.stdout, /不复用 gate:test 结果：base 变化/);
});

test('gate:test 失败：退出码透传、后续不跑、不写记录，修复后全跑写记录', () => {
  const repo = makeRepo();
  const runner = makeRunner();
  seedDevRecord(repo);
  const failed = runCli(repo, runner, { env: { NPM_SHIM_FAIL: 'test:web' } });
  assert.equal(failed.status, 7, failed.stderr);
  assert.deepEqual(shimCalls(runner), [
    'check:no-new-js',
    'licenses:check',
    'public:check',
    'check:skip-baseline',
    'test',
    'test:web',
  ]);
  assert.equal(fs.existsSync(testRecordFile(repo)), false, '失败不写记录');
  const entries = logEntries(repo);
  assert.equal(entries.length, 1, '失败也保留日志');
  const logText = fs.readFileSync(path.join(logDir(repo), entries[0]), 'utf8');
  assert.match(logText, /\[gate:test\] test:web 失败（exit 7），后续步骤不再执行/);
  const ok = runCli(repo, runner);
  assert.equal(ok.status, 0, ok.stderr);
  assert.ok(fs.existsSync(testRecordFile(repo)), '修复后全跑写记录');
  assert.deepEqual(shimCalls(runner).slice(-3), ['test', 'test:web', 'e2e:sharded']);
});

test('gate:test 复用：test 记录存在而 dev 记录缺失仍复用 test 级', () => {
  const repo = makeRepo();
  const runner = makeRunner();
  seedTestRecord(repo);
  const out = runCli(repo, runner);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /不复用 gate:dev 结果：无记录/);
  assert.match(out.stdout, /复用上次 gate:test 结果/);
  assert.deepEqual(shimCalls(runner), [], '复用不执行步骤');
});

test('--explain：两级判定、exit 0、不执行步骤、不写记录、不建日志', () => {
  const repo = makeRepo();
  const runner = makeRunner();
  const out = runCli(repo, runner, { args: ['--explain'] });
  assert.equal(out.status, 0);
  assert.match(out.stdout, /\[gate:test\] 不复用 gate:dev 结果：无记录/);
  assert.match(out.stdout, /\[gate:test\] 不复用 gate:test 结果：无记录/);
  assert.deepEqual(shimCalls(runner), []);
  assert.equal(fs.existsSync(testRecordFile(repo)), false);
  assert.equal(fs.existsSync(logDir(repo)), false);
});

test('gate:test 复用：仅新增 gitignored 文件仍复用', () => {
  const repo = makeRepo();
  seedTestRecord(repo);
  write(repo, '.tmp-extra', 'ignored\n');
  const decision = (explainGateTestReuse as ExplainGateTestReuse)({ cwd: repo.cwd, env: {} });
  assert.equal(decision.reuse, true, decision.reason);
});

test('gate:test：非 git 目录 / 无效 GATE_BASE_REF 不复用且不抛', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-gate-test-nogit-'));
  tmpRoots.push(cwd);
  const none = (explainGateTestReuse as ExplainGateTestReuse)({ cwd, env: {} });
  assert.equal(none.reuse, false);
  assert.match(none.reason, /无法计算指纹/);
  const repo = makeRepo();
  const bad = (explainGateTestReuse as ExplainGateTestReuse)({
    cwd: repo.cwd,
    env: { GATE_BASE_REF: 'no-such-ref' },
  });
  assert.equal(bad.reuse, false);
  assert.match(bad.reason, /无法计算指纹/);
});

test('gate:test 指纹无法计算：无效 GATE_BASE_REF 全跑通过但不写记录、不抛异常', () => {
  const repo = makeRepo();
  const runner = makeRunner();
  // 无效 base：指纹计算失败但步骤照常执行；git diff --check 等步骤仍可跑（仓库有效）。
  const out = runCli(repo, runner, { env: { GATE_BASE_REF: 'no-such-ref' } });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /\[gate:test\] 不复用 gate:test 结果：无法计算指纹/);
  assert.match(out.stdout, /\[gate:test\] 通过，但无法计算指纹/);
  assert.equal(fs.existsSync(testRecordFile(repo)), false);
  assert.deepEqual(shimCalls(runner).slice(-3), ['test', 'test:web', 'e2e:sharded']);
});

test('gate:test 日志：步骤结束前已实时落盘（tee 非结束一次性写入）', async () => {
  const repo = makeRepo();
  const runner = makeRunner();
  seedDevRecord(repo);
  const env = cliEnv(runner, { NPM_SHIM_SLOW: 'test', NPM_SHIM_SLEEP: '1' });
  const child = spawn(process.execPath, ['--no-warnings', ENTRY], {
    cwd: repo.cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const killer = setTimeout(() => child.kill('SIGKILL'), 15000);
  const closed = new Promise((resolve) => child.on('close', resolve));
  let printed = '';
  child.stdout.on('data', (chunk) => (printed += chunk));
  let sawLive = false;
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline && child.exitCode === null) {
    const entries = logEntries(repo);
    if (entries.length > 0) {
      const text = fs.readFileSync(path.join(logDir(repo), entries[0]), 'utf8');
      if (text.includes('SHIM_MARK test')) {
        sawLive = child.exitCode === null;
        if (sawLive) break;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const code = await closed;
  clearTimeout(killer);
  assert.equal(code, 0, printed);
  assert.equal(sawLive, true, '步骤仍在运行时日志应已包含输出');
  assert.ok(fs.existsSync(testRecordFile(repo)), '实时路径同样写记录');
});
