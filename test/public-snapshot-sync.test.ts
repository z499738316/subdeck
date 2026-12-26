/**
 * W4-4 私有 main → public-snapshot 同步：默认 dry-run 只读、复用公开清单与 public:check 规则、
 * 显式确认写/推送、写前导出树门禁、父目录符号链接与路径/git 参数安全、临时 git 仓库隔离。
 * 不触碰真实仓库 refs/tag/工作区，不依赖当前仓库分支/tag。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { main as syncMain } from '../scripts/public-snapshot-sync.ts';
import type { ExportTestRunner } from '../scripts/lib/public-snapshot-validation.ts';
import { updateIndexArgs } from '../scripts/lib/public-snapshot-git.ts';
import {
  checkPathComponents,
  gitSafeEnv,
  isSafeRelativePath,
  sanitizeLogText,
} from '../scripts/lib/git-safe.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts/public-snapshot-sync.ts');
const BASE = 'public-snapshot';

function fm(topic: string): string {
  return `---\nstatus: current\nowner: dev\nupdated: 2026-12-17\ncanonical_for: ["${topic}"]\n---\n\n# ${topic}\n`;
}

const FILES: Record<string, string> = {
  'AGENTS.md': '# AGENTS\n',
  'CLAUDE.md': '@AGENTS.md\n',
  'DESIGN.md': '# Design\n',
  'README.md': '# Fixture\n\n当前版本：**1.0.0**（以 package.json 为准）\n',
  'CHANGELOG.md': '# 版本历史\n\n### 1.0.0（2030-01-01）\n',
  'package.json': '{\n  "name": "fixture",\n  "version": "1.0.0"\n}\n',
  'docs/README.md': fm('docs-index'),
  'docs/architecture.md': fm('architecture'),
  'docs/coding-standards.md': fm('coding'),
  'docs/usage.md': fm('usage'),
  'docs/ai-workbench-mcp.md': fm('ai-mcp'),
  'docs/ai-model-types.md': fm('ai-model'),
  'docs/test-data-fixture.md': fm('fixture'),
  'docs/pipeline-artifacts.md': '# 任务产物\n',
};

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [file, content] of Object.entries(files)) {
    const full = path.join(root, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
}

function testGitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('GIT_')) delete env[key];
  }
  return {
    ...env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
  };
}

// 仅对本次命令的目标仓库显式放行 safe.directory：CI 以 sudo(root) 在 runner 属主
// 的 checkout 中运行且本 helper 禁用了全局/系统 git 配置，避免 dubious ownership。
function git(cwd: string, args: string[]): string {
  const result = spawnSync(
    'git',
    [
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.com',
      '-c',
      `safe.directory=${path.resolve(cwd)}`,
      ...args,
    ],
    { cwd, encoding: 'utf8', env: testGitEnv() },
  );
  assert.equal(result.status, 0, `${args.join(' ')}\n${result.stderr}`);
  return result.stdout.trim();
}

function makeRepo(extra: Record<string, string> = {}): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-public-sync-'));
  try {
    writeFiles(root, { ...FILES, ...extra });
    git(root, ['init', '-q', '-b', 'main']);
    git(root, ['add', '-A']);
    git(root, ['commit', '-qm', 'init']);
    return root;
  } catch (error) {
    fs.rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

function commitAll(root: string, message = 'change'): void {
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', message]);
}

function runSyncCli(root: string, args: string[] = []) {
  return spawnSync(process.execPath, ['--no-warnings', SCRIPT, '--root', root, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 60_000,
    env: testGitEnv(),
  });
}

function runSyncWithGate(
  root: string,
  args: string[],
  runExportTestsImpl: ExportTestRunner,
): { status: number; stdout: string; stderr: string } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const originalLog = console.log;
  const originalError = console.error;
  console.log = ((...parts: unknown[]) => {
    stdout.push(parts.map((part) => String(part)).join(' '));
  }) as typeof console.log;
  console.error = ((...parts: unknown[]) => {
    stderr.push(parts.map((part) => String(part)).join(' '));
  }) as typeof console.error;
  try {
    const status = syncMain(['--root', root, ...args], { runExportTestsImpl });
    return { status, stdout: stdout.join('\n'), stderr: stderr.join('\n') };
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
}

function createDriftRepo(): string {
  const root = makeRepo();
  try {
    git(root, ['branch', BASE]);
    writeFiles(root, {
      'docs/usage.md': fm('usage') + '\nmain 新增内容\n',
      'new-file.txt': 'new\n',
    });
    commitAll(root, 'main changes');
    git(root, ['switch', '-q', BASE]);
    writeFiles(root, { 'stale.txt': 'old\n' });
    commitAll(root, 'snapshot extra');
    git(root, ['switch', '-q', 'main']);
    return root;
  } catch (error) {
    fs.rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

function makeBareRemote(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-public-sync-remote-'));
  try {
    git(dir, ['init', '--bare', '-q']);
    return dir;
  } catch (error) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

function divergeRemote(remote: string): string {
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-public-sync-other-'));
  try {
    git(other, ['clone', '-q', remote, '.']);
    git(other, ['switch', '-q', '-c', BASE, `origin/${BASE}`]);
    writeFiles(other, { 'remote-only.txt': 'remote\n' });
    commitAll(other, 'remote diverge');
    git(other, ['push', '-q', 'origin', `${BASE}:refs/heads/${BASE}`]);
    return other;
  } catch (error) {
    fs.rmSync(other, { recursive: true, force: true });
    throw error;
  }
}

test('无漂移 dry-run 返回 0 且不创建分支/commit/不修改工作区', () => {
  let root: string | null = null;
  try {
    root = makeRepo();
    git(root, ['branch', BASE]);
    const before = git(root, ['rev-parse', BASE]);
    const statusBefore = git(root, ['status', '--porcelain']);
    const refsBefore = git(root, ['for-each-ref', '--format=%(refname) %(objectname)']);
    const result = runSyncCli(root);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /public-snapshot-sync: UP TO DATE/);
    assert.equal(git(root, ['rev-parse', BASE]), before);
    assert.equal(git(root, ['status', '--porcelain']), statusBefore);
    assert.equal(git(root, ['for-each-ref', '--format=%(refname) %(objectname)']), refsBefore);
  } finally {
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

test('漂移 dry-run：检测新增/更新/额外文件并返回非 0，不改目标分支与工作区', () => {
  let root: string | null = null;
  try {
    root = createDriftRepo();
    const before = git(root, ['rev-parse', BASE]);
    const statusBefore = git(root, ['status', '--porcelain']);
    const result = runSyncCli(root);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /new-file\.txt/);
    assert.match(result.stdout, /docs\/usage\.md/);
    assert.match(result.stdout, /stale\.txt/);
    assert.match(result.stdout, /漂移=是/);
    assert.match(result.stdout, /public-snapshot-sync: DRIFT/);
    assert.equal(git(root, ['rev-parse', BASE]), before);
    assert.equal(git(root, ['status', '--porcelain']), statusBefore);
  } finally {
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

test('目标分支含被排除/内部路径违规时非 0 报告', () => {
  let root: string | null = null;
  try {
    root = makeRepo();
    git(root, ['branch', BASE]);
    git(root, ['switch', '-q', BASE]);
    const internalDir = `.${'claude'}`;
    writeFiles(root, { [`${internalDir}/pipeline/secret.md`]: 'internal\n' });
    commitAll(root, 'internal leak');
    git(root, ['switch', '-q', 'main']);
    const result = runSyncCli(root);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /违规：目标分支包含被排除\/敏感路径/);
  } finally {
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

test('源树敏感文件/符号链接被拒绝，显式写模式也失败且不改引用', () => {
  let root: string | null = null;
  try {
    root = makeRepo({ 'secret.key': 'x'.repeat(32) });
    git(root, ['branch', BASE]);
    const before = git(root, ['rev-parse', BASE]);
    const result = runSyncCli(root);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /敏感文件进入发布集：secret\.key/);
    const write = runSyncCli(root, ['--write', '--confirm', BASE]);
    assert.equal(write.status, 1);
    assert.equal(git(root, ['rev-parse', BASE]), before);
  } finally {
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
  let linkRoot: string | null = null;
  try {
    linkRoot = makeRepo();
    fs.symlinkSync('README.md', path.join(linkRoot, 'linked.md'));
    commitAll(linkRoot, 'symlink');
    const result = runSyncCli(linkRoot);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /符号链接不得进入公开快照/);
  } finally {
    if (linkRoot) fs.rmSync(linkRoot, { recursive: true, force: true });
  }
});

test('目标分支缺失时明确报错非 0，不伪装一致', () => {
  let root: string | null = null;
  try {
    root = makeRepo();
    const result = runSyncCli(root);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /无法访问目标分支/);
  } finally {
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

test('写模式必须显式确认；确认后快进提交且再次 dry-run 无漂移', () => {
  let root: string | null = null;
  try {
    root = createDriftRepo();
    const oldTip = git(root, ['rev-parse', BASE]);
    const mainTip = git(root, ['rev-parse', 'main']);
    assert.notEqual(runSyncCli(root, ['--write']).status, 0);
    assert.notEqual(runSyncCli(root, ['--write', '--confirm', 'wrong']).status, 0);
    assert.notEqual(runSyncCli(root, ['--confirm', BASE]).status, 0);
    assert.equal(git(root, ['rev-parse', BASE]), oldTip);
    let gateCalls = 0;
    let gateTarget = '';
    let gateSawCandidate = false;
    const written = runSyncWithGate(root, ['--write', '--confirm', BASE], (target) => {
      gateCalls += 1;
      gateTarget = target;
      gateSawCandidate = target !== root && fs.existsSync(path.join(target, 'README.md'));
      return { status: 0, tests: 16 };
    });
    assert.equal(written.status, 0, written.stderr || written.stdout);
    assert.equal(gateCalls, 1);
    assert.ok(gateSawCandidate, '门禁必须运行在候选树副本上');
    assert.ok(gateTarget.startsWith(os.tmpdir()), '门禁目录应位于系统临时目录');
    assert.match(written.stdout, /导出树门禁：export_tests=16 export_failures=0 hits=0/);
    assert.match(written.stdout, /public-snapshot-sync: WRITTEN/);
    const newTip = git(root, ['rev-parse', BASE]);
    assert.notEqual(newTip, oldTip);
    assert.equal(git(root, ['merge-base', '--is-ancestor', oldTip, newTip]), '');
    assert.equal(git(root, ['rev-parse', 'main']), mainTip);
    assert.equal(git(root, ['ls-tree', '-r', '--name-only', BASE]).includes('stale.txt'), false);
    assert.ok(git(root, ['ls-tree', '-r', '--name-only', BASE]).includes('new-file.txt'));
    assert.equal(runSyncCli(root).status, 0);
  } finally {
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

test('写模式强制导出树门禁：默认门禁失败与注入失败均拒绝写入且不改引用', () => {
  let root: string | null = null;
  try {
    root = createDriftRepo();
    const oldTip = git(root, ['rev-parse', BASE]);
    // 夹具缺少完整导出树测试文件，默认门禁必须失败并拒绝写入（fail-closed）。
    const defaultRun = runSyncCli(root, ['--write', '--confirm', BASE]);
    assert.notEqual(defaultRun.status, 0);
    assert.match(defaultRun.stdout, /导出树门禁：export_tests=\d+ export_failures=1/);
    assert.match(defaultRun.stdout, /规则违规：导出树门禁失败/);
    assert.equal(git(root, ['rev-parse', BASE]), oldTip);
    const injected = runSyncWithGate(root, ['--write', '--confirm', BASE], () => ({
      status: 1,
      tests: 16,
    }));
    assert.equal(injected.status, 1);
    assert.match(injected.stdout, /导出树门禁：export_tests=16 export_failures=1/);
    assert.match(injected.stdout, /规则违规：导出树门禁失败/);
    assert.equal(git(root, ['rev-parse', BASE]), oldTip);
  } finally {
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

test('推送模式：显式确认快进推送成功；远端分叉时拒绝且不改本地/远端引用', () => {
  let root: string | null = null;
  let remote: string | null = null;
  let other: string | null = null;
  try {
    root = createDriftRepo();
    remote = makeBareRemote();
    git(root, ['push', '-q', remote, `refs/heads/${BASE}:refs/heads/${BASE}`]);
    const oldLocal = git(root, ['rev-parse', BASE]);
    const oldRemote = git(remote, ['rev-parse', `refs/heads/${BASE}`]);
    const gate: ExportTestRunner = () => ({ status: 0, tests: 16 });
    const ok = runSyncWithGate(
      root,
      ['--write', '--confirm', BASE, '--push', '--push-remote', remote],
      gate,
    );
    assert.equal(ok.status, 0, ok.stderr || ok.stdout);
    assert.match(ok.stdout, /已推送提交到远端/);
    assert.equal(git(root, ['rev-parse', BASE]), git(remote, ['rev-parse', `refs/heads/${BASE}`]));
    assert.notEqual(oldRemote, git(remote, ['rev-parse', `refs/heads/${BASE}`]));
    // 本地分支回到旧位置并制造远端分叉，验证非快进拒绝且不强制推送。
    git(root, ['update-ref', `refs/heads/${BASE}`, oldLocal]);
    other = divergeRemote(remote);
    const divergedRemote = git(remote, ['rev-parse', `refs/heads/${BASE}`]);
    const rejected = runSyncWithGate(
      root,
      ['--write', '--confirm', BASE, '--push', '--push-remote', remote],
      gate,
    );
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, /推送被拒绝|非快进/);
    assert.equal(git(root, ['rev-parse', BASE]), oldLocal);
    assert.equal(git(remote, ['rev-parse', `refs/heads/${BASE}`]), divergedRemote);
  } finally {
    if (other) fs.rmSync(other, { recursive: true, force: true });
    if (root) fs.rmSync(root, { recursive: true, force: true });
    if (remote) fs.rmSync(remote, { recursive: true, force: true });
  }
});

test('推送参数必须显式且拒绝 ext/非 https/非临时本地路径，缺失参数拒绝', () => {
  let root: string | null = null;
  try {
    root = createDriftRepo();
    assert.notEqual(runSyncCli(root, ['--push']).status, 0);
    assert.notEqual(runSyncCli(root, ['--write', '--confirm', BASE, '--push']).status, 0);
    for (const remote of ['ext::sh -c id', 'http://example.com/repo', '/etc/passwd']) {
      const result = runSyncCli(root, [
        '--write',
        '--confirm',
        BASE,
        '--push',
        '--push-remote',
        remote,
      ]);
      assert.notEqual(result.status, 0, remote);
    }
  } finally {
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

test('父目录/悬空符号链接与危险路径被拒绝，写模式不修改引用', () => {
  let root: string | null = null;
  try {
    root = makeRepo();
    git(root, ['branch', BASE]);
    const before = git(root, ['rev-parse', BASE]);
    // 父目录被替换为符号链接（仍指向本仓库内目录，但路径组件是链接）。
    fs.renameSync(path.join(root, 'docs'), path.join(root, 'docs-real'));
    fs.symlinkSync('docs-real', path.join(root, 'docs'));
    const dry = runSyncCli(root);
    assert.equal(dry.status, 1);
    assert.match(dry.stdout, /父目录符号链接不得进入公开快照：docs\//);
    const write = runSyncWithGate(root, ['--write', '--confirm', BASE], () => ({
      status: 0,
      tests: 16,
    }));
    assert.equal(write.status, 1);
    assert.equal(git(root, ['rev-parse', BASE]), before);
  } finally {
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
  let danglingRoot: string | null = null;
  try {
    danglingRoot = makeRepo();
    git(danglingRoot, ['branch', BASE]);
    fs.symlinkSync('missing-target', path.join(danglingRoot, 'dangling.md'));
    const result = runSyncCli(danglingRoot);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /符号链接不得进入公开快照：dangling\.md/);
  } finally {
    if (danglingRoot) fs.rmSync(danglingRoot, { recursive: true, force: true });
  }
  let dashRoot: string | null = null;
  try {
    dashRoot = makeRepo();
    git(dashRoot, ['branch', BASE]);
    fs.writeFileSync(path.join(dashRoot, '-evil.txt'), 'evil\n');
    git(dashRoot, ['add', '--', '-evil.txt']);
    git(dashRoot, ['commit', '-qm', 'dash path']);
    const result = runSyncCli(dashRoot);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /路径越界：-evil\.txt/);
  } finally {
    if (dashRoot) fs.rmSync(dashRoot, { recursive: true, force: true });
  }
});

test('路径校验：拒绝穿越、控制字符与 - 前缀', () => {
  assert.equal(isSafeRelativePath('docs/usage.md'), true);
  assert.equal(isSafeRelativePath('a-b/c_d.txt'), true);
  const badPaths = [
    '',
    '../x',
    'a/../b',
    '/abs',
    'a\\b',
    'a//b',
    'a/',
    '.',
    './a',
    '-evil.txt',
    'docs/-evil.md',
    ['a', 'b'].join('\n'),
    ['a', 'b'].join('\t'),
    `a${String.fromCharCode(0)}b`,
    `a${String.fromCharCode(0x2028)}b`,
  ];
  for (const bad of badPaths) {
    assert.equal(isSafeRelativePath(bad), false, JSON.stringify(bad));
  }
});

test('路径组件校验拒绝父目录/悬空符号链接、越界与缺失', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-path-check-'));
  try {
    fs.mkdirSync(path.join(root, 'real'), { recursive: true });
    fs.writeFileSync(path.join(root, 'real', 'file.txt'), 'ok\n');
    assert.deepEqual(checkPathComponents(root, 'real/file.txt'), { ok: true });
    fs.symlinkSync('real', path.join(root, 'linked-dir'));
    assert.deepEqual(checkPathComponents(root, 'linked-dir/file.txt'), {
      ok: false,
      issue: 'parent-symlink',
    });
    fs.symlinkSync('missing-target', path.join(root, 'real', 'dangling'));
    assert.deepEqual(checkPathComponents(root, 'real/dangling'), {
      ok: false,
      issue: 'symlink',
    });
    fs.symlinkSync('real/file.txt', path.join(root, 'file-link'));
    assert.deepEqual(checkPathComponents(root, 'file-link'), { ok: false, issue: 'symlink' });
    assert.deepEqual(checkPathComponents(root, '../outside'), { ok: false, issue: 'unsafe' });
    assert.deepEqual(checkPathComponents(root, 'missing.txt'), {
      ok: false,
      issue: 'missing',
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('update-index 参数带 -- 且拒绝危险路径/模式/SHA；日志文本过滤控制字符', () => {
  assert.deepEqual(updateIndexArgs('100644', 'a'.repeat(40), 'docs/a.md'), [
    'update-index',
    '--add',
    '--cacheinfo',
    `100644,${'a'.repeat(40)},docs/a.md`,
    '--',
  ]);
  assert.throws(() => updateIndexArgs('100644', 'a'.repeat(40), '-evil.txt'));
  assert.throws(() => updateIndexArgs('100644', 'a'.repeat(40), ['a', 'b'].join('\n')));
  assert.throws(() => updateIndexArgs('120000', 'a'.repeat(40), 'a.txt'));
  assert.throws(() => updateIndexArgs('100644', 'not-a-sha', 'a.txt'));
  const raw = `a${String.fromCharCode(27)}[31m`;
  assert.equal(sanitizeLogText(`x\n${raw}`), 'x a [31m');
  assert.equal(sanitizeLogText('x'.repeat(20), 10), `${'x'.repeat(10)}…`);
});

test('gitSafeEnv 清除调用方 GIT_* 变量并固定隔离配置', () => {
  const saved: Record<string, string | undefined> = {
    GIT_DIR: process.env.GIT_DIR,
    GIT_WORK_TREE: process.env.GIT_WORK_TREE,
    GIT_INDEX_FILE: process.env.GIT_INDEX_FILE,
    GIT_CONFIG_COUNT: process.env.GIT_CONFIG_COUNT,
    GIT_CONFIG_PARAMETERS: process.env.GIT_CONFIG_PARAMETERS,
  };
  try {
    process.env.GIT_DIR = '/tmp/other-repo';
    process.env.GIT_WORK_TREE = '/tmp/other-tree';
    process.env.GIT_INDEX_FILE = '/tmp/other-index';
    process.env.GIT_CONFIG_COUNT = '1';
    process.env.GIT_CONFIG_PARAMETERS = "'core.hooksPath=/tmp/evil'";
    const env = gitSafeEnv({ GIT_INDEX_FILE: '/tmp/explicit-index' });
    assert.equal(env.GIT_DIR, undefined);
    assert.equal(env.GIT_WORK_TREE, undefined);
    assert.equal(env.GIT_CONFIG_COUNT, undefined);
    assert.equal(env.GIT_CONFIG_PARAMETERS, undefined);
    assert.equal(env.GIT_INDEX_FILE, '/tmp/explicit-index');
    assert.equal(env.GIT_CONFIG_NOSYSTEM, '1');
    assert.equal(env.GIT_CONFIG_GLOBAL, '/dev/null');
    assert.equal(env.GIT_TERMINAL_PROMPT, '0');
    assert.equal(env.GIT_ALLOW_PROTOCOL, 'https:file');
    assert.equal(env.PATH, process.env.PATH);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('当前仓库 dry-run 只读：不改 git 状态/分支/tag/refs（不依赖本地分支是否存在）', () => {
  const statusBefore = git(ROOT, ['status', '--porcelain']);
  const branchesBefore = git(ROOT, ['branch', '--list']);
  const tagsBefore = git(ROOT, ['tag', '-l']);
  const refsBefore = git(ROOT, ['for-each-ref', '--format=%(refname) %(objectname)']);
  const result = spawnSync(process.execPath, ['--no-warnings', SCRIPT], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 120_000,
    env: testGitEnv(),
  });
  assert.ok([0, 1].includes(result.status ?? 99), result.stderr || result.stdout);
  if (result.stdout.includes('目标分支：')) {
    assert.match(result.stdout, /目标分支：refs\/heads\/public-snapshot/);
    assert.match(result.stdout, /public-snapshot-sync: (DRIFT|UP TO DATE)/);
  } else if (result.stderr.includes('无法访问目标分支')) {
    assert.equal(result.status, 1);
  } else {
    // 脚本固定隔离全局/系统 git 配置；当进程 uid 与仓库属主不同（如 CI 以 sudo root
    // 在 runner 属主 checkout 中运行）时，git ls-files 触发 dubious ownership，
    // dry-run 必须在候选文件列表处 fail-closed，且不写任何 filesystem/git 状态。
    assert.equal(result.status, 1);
    assert.match(result.stdout, /规则违规：无法读取候选文件列表（git ls-files 失败）/);
    assert.match(result.stderr, /候选公开树未通过检查/);
  }
  assert.equal(git(ROOT, ['status', '--porcelain']), statusBefore);
  assert.equal(git(ROOT, ['branch', '--list']), branchesBefore);
  assert.equal(git(ROOT, ['tag', '-l']), tagsBefore);
  assert.equal(git(ROOT, ['for-each-ref', '--format=%(refname) %(objectname)']), refsBefore);
});
