import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  detectWebChanges,
  explainGateReuse,
  GATE_DEV_STEPS,
  GATE_RECORD_FILE,
  runGateDev,
} from '../scripts/lib/gate-steps.ts';

type Repo = { cwd: string; base?: string; env: NodeJS.ProcessEnv };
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
type WebChangeOptions = { cwd: string; env?: NodeJS.ProcessEnv };
type WebChangeResult = {
  ok: boolean;
  error?: string;
  base: string;
  source: string;
  files: string[];
};
type DetectWebChanges = (options: WebChangeOptions) => WebChangeResult;
type GateReuseDecision = { reuse: boolean };
type ExplainGateReuse = (options: WebChangeOptions) => GateReuseDecision;
type WebCase = [string, (repo: Repo) => unknown, number];

/*
 * gate:dev 条件步骤 ui:check 单测（S2c AC-04）。
 * 全部在 mkdtemp 的临时 git 仓库里进行，不读写仓库真实文件；用后清理。
 * 用 node -e 的假步骤代替真实 ui:check，只验证“跑 / 跳过 / 判定不了照跑 / 失败阻断”的编排。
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

function write(cwd: string, rel: string, text: string) {
  fs.mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true });
  fs.writeFileSync(path.join(cwd, rel), text);
}

// base 提交含 web/a.tsx 与 docs/a.md；env 固定 GATE_BASE_REF=base，与 gate 默认口径一致。
function makeRepo(): Repo {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-gate-web-'));
  tmpRoots.push(cwd);
  git(cwd, 'init', '-q');
  write(cwd, '.gitignore', '.tmp-*\nweb/dist/\n');
  write(cwd, 'web/a.tsx', 'a\n');
  write(cwd, 'docs/a.md', 'a\n');
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-qm', 'base');
  const base = git(cwd, 'rev-parse', 'HEAD');
  return { cwd, base, env: { GATE_BASE_REF: base } };
}

const commitAll = (repo: Repo, msg: string) => {
  git(repo.cwd, 'add', '-A');
  git(repo.cwd, 'commit', '-qm', msg);
};

const CASES: WebCase[] = [
  ['已提交的 web/ 修改', (r) => (write(r.cwd, 'web/a.tsx', 'b\n'), commitAll(r, 'c')), 1],
  ['工作区未暂存的 web/ 修改', (r) => write(r.cwd, 'web/a.tsx', 'b\n'), 1],
  ['暂存区的 web/ 新文件', (r) => (write(r.cwd, 'web/b.tsx', 'b\n'), git(r.cwd, 'add', '-A')), 1],
  ['未跟踪的 web/ 文件', (r) => write(r.cwd, 'web/new.tsx', 'n\n'), 1],
  ['删除 web/ 文件', (r) => fs.rmSync(path.join(r.cwd, 'web/a.tsx')), 1],
  ['重命名 web/ → src/', (r) => (git(r.cwd, 'mv', 'web/a.tsx', 'src-a.tsx'), commitAll(r, 'm')), 1],
  ['重命名 docs/ → web/', (r) => (git(r.cwd, 'mv', 'docs/a.md', 'web/a.md'), commitAll(r, 'm')), 1],
  ['只改 docs/', (r) => (write(r.cwd, 'docs/a.md', 'b\n'), commitAll(r, 'd')), 0],
  ['被忽略的 web/dist 产物', (r) => write(r.cwd, 'web/dist/x.js', 'x\n'), 0],
  ['webby/ 前缀不算 web/', (r) => write(r.cwd, 'webby/x.txt', 'x\n'), 0],
];

for (const [name, mutate, expected] of CASES) {
  test(`web/ 改动判定：${name} -> ${expected ? '改了' : '没改'}`, () => {
    const repo = makeRepo();
    mutate(repo);
    const result = (detectWebChanges as DetectWebChanges)({ cwd: repo.cwd, env: repo.env });
    if (!result.ok) throw new Error(result.error);
    assert.equal(result.files.length > 0, expected === 1, JSON.stringify(result.files));
    assert.equal(result.source, 'GATE_BASE_REF');
    assert.equal(result.base, repo.base);
  });
}

test('GATE_DEV_STEPS：ui:check 是条件步骤且排在 build:web 之后', () => {
  const names = GATE_DEV_STEPS.map((item) => item.name);
  const ui = GATE_DEV_STEPS.find((item) => item.name === 'ui:check');
  assert.ok(ui, 'gate:dev 应包含 ui:check');
  assert.equal(ui.when, 'web-changed');
  assert.deepEqual([ui.cmd, ...ui.args], ['npm', 'run', 'ui:check']);
  assert.ok(names.indexOf('ui:check') > names.indexOf('build:web'));
  const conditional = GATE_DEV_STEPS.filter((item) => item.when).map((item) => item.name);
  assert.deepEqual(conditional, ['ui:check'], '只有 ui:check 是条件步骤');
});

const marker = (repo: Repo) => path.join(repo.cwd, '.tmp-ui-ran');
const uiStep = (repo: Repo, exitCode = 0): GateStep => ({
  name: 'ui:check',
  cmd: process.execPath,
  args: [
    '-e',
    `require('fs').writeFileSync(${JSON.stringify(marker(repo))}, 'x'); process.exit(${exitCode})`,
  ],
  when: 'web-changed',
});
const okStep: GateStep = { name: 'ok', cmd: process.execPath, args: ['-e', ''] };

function runWithLog(repo: Repo, steps: GateStep[], env: NodeJS.ProcessEnv = repo.env) {
  const lines: string[] = [];
  const rc = (runGateDev as RunGateDev)({
    cwd: repo.cwd,
    env,
    steps,
    log: (line) => lines.push(line),
  });
  return { rc, log: lines.join('\n') };
}

test('改了 web/：执行 ui:check，打印序号、base 与改动数；通过后写记录', () => {
  const repo = makeRepo();
  write(repo.cwd, 'web/a.tsx', 'b\n');
  commitAll(repo, 'web');
  const { rc, log } = runWithLog(repo, [okStep, uiStep(repo)]);
  assert.equal(rc, 0);
  assert.ok(fs.existsSync(marker(repo)), 'ui:check 应执行');
  const base = repo.base;
  assert.ok(base, 'base 必须存在');
  const short = base.slice(0, 7);
  assert.match(log, new RegExp(`2/2 ui:check：相对 base ${short}（来源 GATE_BASE_REF）`));
  assert.match(log, /检测到 1 个 web\/ 改动/);
  assert.match(log, /2\/2 ui:check: /, '打印实际执行的命令');
  assert.equal(
    (explainGateReuse as ExplainGateReuse)({ cwd: repo.cwd, env: repo.env }).reuse,
    true,
  );
});

test('没改 web/：跳过 ui:check 并打印原因，其余步骤照常，写记录', () => {
  const repo = makeRepo();
  write(repo.cwd, 'docs/a.md', 'b\n');
  commitAll(repo, 'docs');
  const { rc, log } = runWithLog(repo, [okStep, uiStep(repo)]);
  assert.equal(rc, 0);
  assert.equal(fs.existsSync(marker(repo)), false, 'ui:check 不应执行');
  const base = repo.base;
  assert.ok(base, 'base 必须存在');
  const short = base.slice(0, 7);
  assert.match(
    log,
    new RegExp(`ui:check 跳过：相对 base ${short}（来源 GATE_BASE_REF）未改动 web/`),
  );
  assert.doesNotMatch(log, /2\/2 ui:check: /);
  assert.ok(fs.existsSync(path.join(repo.cwd, GATE_RECORD_FILE)), '合法跳过仍写记录');
});

test('base 无法解析：不跳过，照常执行 ui:check 并打印原因', () => {
  const repo = makeRepo();
  const env = { GATE_BASE_REF: 'no-such-ref' };
  const { rc, log } = runWithLog(repo, [uiStep(repo)], env);
  assert.equal(rc, 0);
  assert.ok(fs.existsSync(marker(repo)), '判定不了时宁可多跑');
  assert.match(log, /无法判定 web\/ 改动（GATE_BASE_REF 无效：no-such-ref），照常执行/);
});

test('非 git 目录：照常执行 ui:check', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-gate-web-nogit-'));
  tmpRoots.push(cwd);
  const repo = { cwd, env: {} };
  const { log } = runWithLog(repo, [uiStep(repo)]);
  assert.ok(fs.existsSync(marker(repo)));
  assert.match(log, /无法判定 web\/ 改动/);
});

for (const code of [1, 2]) {
  test(`ui:check 退出码 ${code}：gate:dev 失败、后续不跑、不写记录`, () => {
    const repo = makeRepo();
    write(repo.cwd, 'web/a.tsx', 'b\n');
    commitAll(repo, 'web');
    const after = path.join(repo.cwd, '.tmp-after');
    const tail = {
      name: 'after',
      cmd: process.execPath,
      args: ['-e', `require('fs').writeFileSync(${JSON.stringify(after)}, 'x')`],
    };
    const { rc, log } = runWithLog(repo, [uiStep(repo, code), tail]);
    assert.equal(rc, code);
    assert.match(log, /ui:check 失败/);
    assert.equal(fs.existsSync(after), false, '失败后不执行后续步骤');
    assert.equal(fs.existsSync(path.join(repo.cwd, GATE_RECORD_FILE)), false, '失败不写记录');
  });
}
