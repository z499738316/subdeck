import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  computeGateFingerprint,
  explainGateReuse,
  GATE_RECORD_FILE,
  readGateRecord,
  runGateDev,
  writeGateRecord,
} from '../scripts/lib/gate-steps.mjs';

/*
 * gate:dev 复用指纹/记录单测（S2a AC-04）。
 * 全部在 mkdtemp 的临时 git 仓库里进行，不读写仓库真实文件；用后清理。
 */

const tmpRoots = [];
test.after(() => {
  for (const dir of tmpRoots) fs.rmSync(dir, { recursive: true, force: true });
});

function git(cwd, ...args) {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function makeRepo() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-gate-test-'));
  tmpRoots.push(cwd);
  git(cwd, 'init', '-q');
  fs.writeFileSync(path.join(cwd, '.gitignore'), '.tmp-*\nnode_modules/\n');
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

const fp = (repo, env = repo.env) => {
  const result = computeGateFingerprint({ cwd: repo.cwd, env });
  assert.ok(result.ok, result.error);
  return result.fingerprint;
};
const write = (repo, rel, text) => fs.writeFileSync(path.join(repo.cwd, rel), text);

test('干净仓库指纹稳定，且含 HEAD 与 base', () => {
  const repo = makeRepo();
  const a = computeGateFingerprint({ cwd: repo.cwd, env: {} });
  assert.equal(a.fingerprint, fp(repo));
  assert.match(a.fingerprint, /^[0-9a-f]{64}$/);
  assert.equal(a.head, git(repo.cwd, 'rev-parse', 'HEAD'));
  assert.equal(a.baseCommit, a.head, '无 origin/main 时 base 退回 HEAD');
  assert.equal(a.baseRef, '');
});

const CASES = [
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

function stageOnly(repo) {
  write(repo, 'a.txt', 'staged\n');
  git(repo.cwd, 'add', 'a.txt');
  write(repo, 'a.txt', 'alpha\n');
}
function untrackedEdit(repo) {
  // 基线里已有一个未跟踪文件，再改其内容
  write(repo, 'u.txt', 'two\n');
}
function ignoredDir(repo) {
  fs.mkdirSync(path.join(repo.cwd, 'node_modules/x'), { recursive: true });
  write(repo, 'node_modules/x/i.js', 'x\n');
}
function roundTrip(repo) {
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

test('指纹：GATE_BASE_REF 变化（含未设 -> 设置）', () => {
  const repo = makeRepo();
  const none = fp(repo, {});
  const head = fp(repo, { GATE_BASE_REF: 'HEAD' });
  const first = fp(repo, { GATE_BASE_REF: repo.first });
  assert.notEqual(none, head, 'ref 原值计入指纹');
  assert.notEqual(head, first);
  assert.equal(first, fp(repo, { GATE_BASE_REF: repo.first }));
  const bad = computeGateFingerprint({ cwd: repo.cwd, env: { GATE_BASE_REF: 'nope-ref' } });
  assert.equal(bad.ok, false);
});

test('记录：写入字段齐全且无多余字段，explain 判定复用', () => {
  const repo = makeRepo();
  const env = { GATE_BASE_REF: repo.first, SECRET_TOKEN: 'should-not-leak' };
  const current = computeGateFingerprint({ cwd: repo.cwd, env });
  const file = path.join(repo.cwd, GATE_RECORD_FILE);
  writeGateRecord(file, current, new Date('2026-11-14T00:00:00Z'));
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(Object.keys(raw).sort(), [
    'baseCommit',
    'baseRef',
    'fingerprint',
    'head',
    'recordedAt',
    'version',
  ]);
  assert.equal(raw.version, 1);
  assert.equal(raw.baseRef, repo.first);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /should-not-leak|SECRET_TOKEN/);
  assert.equal(git(repo.cwd, 'status', '--porcelain'), '', '记录文件被 .tmp-* 忽略');
  const decision = explainGateReuse({ cwd: repo.cwd, env });
  assert.equal(decision.reuse, true);
  assert.equal(decision.record.recordedAt, '2026-11-14T00:00:00.000Z');
  const other = explainGateReuse({ cwd: repo.cwd, env: {} });
  assert.equal(other.reuse, false);
  assert.match(other.reason, /base 变化/);
  git(repo.cwd, 'commit', '-q', '--allow-empty', '-m', 'e');
  assert.match(explainGateReuse({ cwd: repo.cwd, env }).reason, /HEAD 变化/);
});

const BAD_RECORDS = [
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
      const rec = writeGateRecord(file, computeGateFingerprint({ cwd: repo.cwd, env: {} }));
      fs.writeFileSync(file, JSON.stringify({ ...rec, version: 2 }));
    } else if (text !== null) fs.writeFileSync(file, text);
    assert.equal(readGateRecord(file).ok, false);
    const decision = explainGateReuse({ cwd: repo.cwd, env: {} });
    assert.equal(decision.reuse, false);
    assert.match(decision.reason, reason);
  });
}

test('非 git 目录：explain 不复用、不抛', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-gate-test-nogit-'));
  tmpRoots.push(cwd);
  const decision = explainGateReuse({ cwd, env: {} });
  assert.equal(decision.reuse, false);
  assert.match(decision.reason, /无法计算指纹/);
});

const nodeStep = (name, code) => ({ name, cmd: process.execPath, args: ['-e', code] });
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
  const rc = runGateDev({ cwd: repo.cwd, env: process.env, steps: failing, log: quiet });
  assert.equal(rc, 7);
  assert.equal(fs.existsSync(marker), false, '失败后不执行后续步骤');
  assert.equal(fs.existsSync(file), false, '失败不写记录');
  const ok = runGateDev({ cwd: repo.cwd, env: {}, steps: [nodeStep('ok', '')], log: quiet });
  assert.equal(ok, 0);
  assert.equal(explainGateReuse({ cwd: repo.cwd, env: {} }).reuse, true);
});

test('runGateDev：运行期间工作区变化 -> 不写记录', () => {
  const repo = makeRepo();
  const target = path.join(repo.cwd, 'a.txt');
  const dirty = nodeStep('dirty', `require('fs').writeFileSync(${JSON.stringify(target)}, 'z')`);
  const rc = runGateDev({ cwd: repo.cwd, env: {}, steps: [dirty], log: quiet });
  assert.equal(rc, 0);
  assert.equal(fs.existsSync(path.join(repo.cwd, GATE_RECORD_FILE)), false);
});
