/**
 * W4-4 发布/tag 前置检查（只读）：版本位点、支持线、镜像版本、OpenAPI、CHANGELOG 与 tag。
 * 全部使用临时夹具/临时 git 仓库，不修改真实仓库与 tag。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runReleasePrecheck } from '../scripts/release-precheck.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts/release-precheck.ts');

const FIXTURE: Record<string, string> = {
  'package.json': '{\n  "name": "sub-deck",\n  "version": "1.2.3"\n}\n',
  'package-lock.json':
    '{\n  "name": "sub-deck",\n  "version": "1.2.3",\n  "packages": {\n    "": {\n      "version": "1.2.3"\n    },\n    "node_modules/x": {\n      "version": "9.9.9"\n    }\n  }\n}\n',
  'README.md':
    '# Sub-Deck\n\n当前版本：**1.2.3**（以 package.json 为准）\n\n公开镜像：Docker Hub `z499738316/subdeck`（`1.2.3` / `latest`）\n',
  'README.en.md': '# Sub-Deck\n\nCurrent version: **1.2.3**\n',
  'src/modules/mcp-server/core/constants.ts': "export const V = packageInfo.version || '1.2.3';\n",
  'src/shared/agent-version.ts': "export const AGENT_VERSION = '1.2.3';\n",
  'SECURITY.md':
    '# 安全策略\n\n## 支持版本\n\n| 版本 | 安全支持 |\n| --- | --- |\n| 1.2.x | 是 |\n| 1.2 之前的版本 | 否（请先升级到 1.2.x） |\n',
  'docs/en/security.md': '## 11. Supported versions\n\n- current 1.2.x line.\n',
  'docs/release-policy.md': '- **当前支持线**：`1.2.x`\n',
  'docs/en/deployment.md':
    '- Published image: Docker Hub `z499738316/subdeck` (`1.2.3` / `latest`).\n',
  'contracts/openapi.json': '{\n  "info": {\n    "version": "1.2.3"\n  }\n}\n',
  'CHANGELOG.md': '# 版本历史\n\n### 1.2.3（2030-01-01）\n\n- 初始版本。\n',
};

function writeFixture(dir: string, overrides: Record<string, string> = {}): void {
  for (const [file, content] of Object.entries({ ...FIXTURE, ...overrides })) {
    const full = path.join(dir, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
}

function makeFixture(overrides: Record<string, string> = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-precheck-'));
  try {
    writeFixture(dir, overrides);
    return dir;
  } catch (error) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

function withFixture<T>(overrides: Record<string, string>, fn: (dir: string) => T): T {
  const dir = makeFixture(overrides);
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function snapshot(dir: string, files: string[]): Record<string, string> {
  return Object.fromEntries(
    files.map((file) => [file, fs.readFileSync(path.join(dir, file), 'utf8')]),
  );
}

function gitEnv(): NodeJS.ProcessEnv {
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
function git(dir: string, args: string[]): string {
  const result = spawnSync(
    'git',
    [
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.com',
      '-c',
      `safe.directory=${path.resolve(dir)}`,
      ...args,
    ],
    { cwd: dir, encoding: 'utf8', env: gitEnv() },
  );
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function initRepo(dir: string, tag?: string): void {
  git(dir, ['init', '-q']);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'init']);
  if (tag) git(dir, ['tag', tag]);
}

function runCli(args: string[]) {
  return spawnSync(process.execPath, ['--no-warnings', SCRIPT, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
  });
}

test('夹具与当前仓库只读预检通过且不写文件/不改 git 状态', () => {
  withFixture({}, (dir) => {
    const before = snapshot(dir, Object.keys(FIXTURE));
    const result = runReleasePrecheck({ root: dir, strict: true });
    assert.equal(result.ok, true, result.findings.join('\n'));
    assert.equal(result.version, '1.2.3');
    assert.equal(result.supportedLine, '1.2.x');
    assert.deepEqual(snapshot(dir, Object.keys(FIXTURE)), before);
  });
  const statusBefore = git(ROOT, ['status', '--porcelain']);
  const tagsBefore = git(ROOT, ['tag', '-l']);
  const refsBefore = git(ROOT, ['for-each-ref', '--format=%(refname) %(objectname)']);
  const run = runCli([]);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /release-precheck: PASSED/);
  assert.equal(git(ROOT, ['status', '--porcelain']), statusBefore);
  assert.equal(git(ROOT, ['tag', '-l']), tagsBefore);
  assert.equal(git(ROOT, ['for-each-ref', '--format=%(refname) %(objectname)']), refsBefore);
});

test('版本位点逐项不一致时指出来源、期望与实际', () => {
  const cases: Array<[Record<string, string>, string, string]> = [
    [
      {
        'package-lock.json': FIXTURE['package-lock.json'].replace(
          '"version": "1.2.3"',
          '"version": "1.2.2"',
        ),
      },
      'package-lock.json 根 version',
      '1.2.2',
    ],
    [
      { 'README.md': FIXTURE['README.md'].replace('**1.2.3**', '**1.2.2**') },
      'README.md 当前版本',
      '1.2.2',
    ],
    [
      { 'README.en.md': FIXTURE['README.en.md'].replace('**1.2.3**', '**1.2.2**') },
      'README.en.md current version',
      '1.2.2',
    ],
    [
      { 'src/modules/mcp-server/core/constants.ts': "packageInfo.version || '1.2.2';\n" },
      'constants.ts 兜底版本',
      '1.2.2',
    ],
    [
      { 'package.json': FIXTURE['package.json'].replace('1.2.3', '1.2.4') },
      'README.md 当前版本',
      '期望 1.2.4，实际 1.2.3',
    ],
  ];
  for (const [overrides, source, actual] of cases) {
    withFixture(overrides, (dir) => {
      const result = runReleasePrecheck({ root: dir });
      assert.equal(result.ok, false, source);
      const joined = result.findings.join('\n');
      assert.ok(joined.includes(source), `${source}: ${joined}`);
      assert.ok(joined.includes(actual), `${source} 期望包含 ${actual}：${joined}`);
    });
  }
  withFixture(
    { 'src/shared/agent-version.ts': "export const AGENT_VERSION = '1.2.0';\n" },
    (dir) => {
      assert.equal(runReleasePrecheck({ root: dir }).ok, true, '非 strict 不检查采集器版本');
      const strict = runReleasePrecheck({ root: dir, strict: true });
      assert.equal(strict.ok, false);
      assert.ok(strict.findings.join('\n').includes('AGENT_VERSION'));
      assert.ok(strict.findings.join('\n').includes('1.2.0'));
    },
  );
});

test('支持线在 SECURITY/英文安全文档/策略文档间不一致时失败', () => {
  const cases: Array<[Record<string, string>, string]> = [
    [
      { 'SECURITY.md': FIXTURE['SECURITY.md'].replace('| 1.2.x | 是 |', '| 1.1.x | 是 |') },
      'SECURITY.md 支持版本表',
    ],
    [
      { 'SECURITY.md': FIXTURE['SECURITY.md'].replace('| 1.2.x | 是 |\n', '') },
      'SECURITY.md 支持版本表',
    ],
    [{ 'docs/en/security.md': 'current 1.1.x line.\n' }, 'docs/en/security.md 支持线'],
    [{ 'docs/release-policy.md': '- **当前支持线**：`1.1.x`\n' }, 'docs/release-policy.md 支持线'],
  ];
  for (const [overrides, source] of cases) {
    withFixture(overrides, (dir) => {
      const result = runReleasePrecheck({ root: dir });
      assert.equal(result.ok, false, source);
      assert.ok(result.findings.join('\n').includes(source), result.findings.join('\n'));
      assert.ok(result.findings.join('\n').includes('1.2.x'));
    });
  }
});

test('镜像版本文案、OpenAPI 版本与 CHANGELOG 语义检查', () => {
  const cases: Array<[Record<string, string>, string]> = [
    [
      { 'README.md': FIXTURE['README.md'].replace('`1.2.3` / `latest`', '`1.2.2` / `latest`') },
      'README.md Docker Hub 镜像版本',
    ],
    [
      { 'docs/en/deployment.md': FIXTURE['docs/en/deployment.md'].replace('`1.2.3`', '`1.2.2`') },
      'docs/en/deployment.md 镜像版本',
    ],
    [
      { 'contracts/openapi.json': '{"info":{"version":"1.2.2"}}\n' },
      'contracts/openapi.json info.version',
    ],
    [{ 'CHANGELOG.md': '# 版本历史\n\n### 1.2.2（2030-01-01）\n' }, 'CHANGELOG.md 1.2.3 版本段'],
    [
      { 'CHANGELOG.md': `${FIXTURE['CHANGELOG.md']}\n### 1.2.3（2030-01-02）\n` },
      'CHANGELOG.md 1.2.3 版本段',
    ],
  ];
  for (const [overrides, source] of cases) {
    withFixture(overrides, (dir) => {
      const result = runReleasePrecheck({ root: dir });
      assert.equal(result.ok, false, source);
      assert.ok(result.findings.join('\n').includes(source), result.findings.join('\n'));
    });
  }
  withFixture(
    { 'CHANGELOG.md': `${FIXTURE['CHANGELOG.md']}\n### 1.3.0（2030-01-02）\n` },
    (dir) => {
      const existing = runReleasePrecheck({ root: dir, nextVersion: '1.3.0' });
      assert.equal(existing.ok, false);
      assert.match(existing.findings.join('\n'), /CHANGELOG\.md 已存在 1\.3\.0 版本段/);
      const lower = runReleasePrecheck({ root: dir, nextVersion: '1.2.0' });
      assert.equal(lower.ok, false);
      assert.match(lower.findings.join('\n'), /必须大于当前版本/);
      assert.equal(runReleasePrecheck({ root: dir, nextVersion: '1.4.0' }).ok, true);
    },
  );
});

test('tag 前置检查：临时仓库有/无 tag、损坏 ref、非 git 与远端注入均 fail-closed', () => {
  withFixture({}, (dir) => {
    initRepo(dir, 'v1.2.3');
    const exists = runReleasePrecheck({ root: dir, checkTag: true });
    assert.equal(exists.ok, false);
    assert.match(exists.findings.join('\n'), /目标 tag v1\.2\.3 已存在于本地/);
    const injected = runReleasePrecheck({
      root: dir,
      checkTag: true,
      localTagQuery: () => ({ exists: false }),
      remote: 'https://example.com/repo',
      remoteTagQuery: () => ({ exists: true }),
    });
    assert.equal(injected.ok, false);
    assert.match(injected.findings.join('\n'), /已存在于远端/);
    const failed = runReleasePrecheck({
      root: dir,
      checkTag: true,
      localTagQuery: () => ({ exists: false, error: 'tag 查询失败，无法判定' }),
    });
    assert.equal(failed.ok, false);
    assert.match(failed.findings.join('\n'), /无法判定/);
  });
});

test('tag 前置检查：无 tag 通过、有 tag 拒绝、非 git 与损坏 ref fail-closed', () => {
  // 无 tag 的临时 git 仓库：按 AC-06 目标 tag 不存在则通过。
  withFixture({}, (dir) => {
    initRepo(dir);
    const result = runReleasePrecheck({ root: dir, checkTag: true });
    assert.equal(result.ok, true, result.findings.join('\n'));
    const cli = runCli(['--root', dir, '--check-tag']);
    assert.equal(cli.status, 0, cli.stderr);
    assert.match(cli.stdout, /PASSED/);
    assert.match(cli.stdout, /tag 前置检查通过/);
  });

  // 有 tag 的临时 git 仓库：CLI 必须拒绝并说明原因（不依赖当前仓库 tag）。
  withFixture({}, (dir) => {
    initRepo(dir, 'v1.2.3');
    const cli = runCli(['--root', dir, '--check-tag']);
    assert.notEqual(cli.status, 0);
    assert.match(cli.stderr, /目标 tag v1\.2\.3 已存在于本地/);
  });

  // 非 git 目录：无法判定本地 tag，必须 fail-closed，不得按“不存在”放行。
  withFixture({}, (dir) => {
    const result = runReleasePrecheck({ root: dir, checkTag: true });
    assert.equal(result.ok, false);
    assert.match(result.findings.join('\n'), /无法判定/);
    const cli = runCli(['--root', dir, '--check-tag']);
    assert.notEqual(cli.status, 0);
  });

  // 损坏的 tag ref：git 返回警告时按无法判定失败，不伪装不存在。
  withFixture({}, (dir) => {
    initRepo(dir);
    fs.mkdirSync(path.join(dir, '.git', 'refs', 'tags'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.git', 'refs', 'tags', 'v1.2.3'), 'not-a-sha\n');
    const result = runReleasePrecheck({ root: dir, checkTag: true });
    assert.equal(result.ok, false);
    assert.match(result.findings.join('\n'), /无法判定/);
    const cli = runCli(['--root', dir, '--check-tag']);
    assert.notEqual(cli.status, 0);
    assert.match(cli.stderr, /无法判定/);
  });
});

test('--remote 本地 bare 远端夹具：存在 tag 拒绝、缺 tag 通过', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-precheck-remote-'));
  try {
    const src = path.join(base, 'src');
    fs.mkdirSync(src, { recursive: true });
    writeFixture(src);
    initRepo(src, 'v1.2.3');
    const taggedRemote = path.join(base, 'tagged.git');
    git(base, ['init', '--bare', '-q', taggedRemote]);
    git(src, ['push', '-q', taggedRemote, 'v1.2.3']);
    withFixture({}, (dir) => {
      initRepo(dir);
      const result = runReleasePrecheck({ root: dir, checkTag: true, remote: taggedRemote });
      assert.equal(result.ok, false);
      assert.match(result.findings.join('\n'), /目标 tag v1\.2\.3 已存在于远端/);
    });
    const emptyRemote = path.join(base, 'empty.git');
    git(base, ['init', '--bare', '-q', emptyRemote]);
    withFixture({}, (dir) => {
      initRepo(dir);
      const result = runReleasePrecheck({ root: dir, checkTag: true, remote: emptyRemote });
      assert.equal(result.ok, true, result.findings.join('\n'));
    });
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('--remote 必须与 --check-tag 同用，非法远端拒绝', () => {
  withFixture({}, (dir) => {
    initRepo(dir);
    const withoutTag = runReleasePrecheck({
      root: dir,
      remote: 'https://example.com/repo',
    });
    assert.equal(withoutTag.ok, false);
    assert.match(withoutTag.findings.join('\n'), /--remote 必须与 --check-tag 一起使用/);
    const cli = runCli(['--root', dir, '--remote', 'https://example.com/repo']);
    assert.notEqual(cli.status, 0);
    assert.match(cli.stderr, /--remote 必须与 --check-tag 一起使用/);
    for (const remote of ['ext::sh -c id', 'http://example.com/repo', '/etc/passwd']) {
      const result = runReleasePrecheck({ root: dir, checkTag: true, remote });
      assert.equal(result.ok, false, remote);
      assert.match(result.findings.join('\n'), /--remote 非法/);
    }
  });
});

test('文件读取拒绝父目录符号链接', () => {
  withFixture({}, (dir) => {
    const docs = path.join(dir, 'docs');
    const realDocs = path.join(dir, 'docs-real');
    fs.renameSync(docs, realDocs);
    fs.symlinkSync('docs-real', docs);
    const result = runReleasePrecheck({ root: dir });
    assert.equal(result.ok, false);
    assert.match(result.findings.join('\n'), /父目录包含符号链接/);
  });
});

test('CLI 参数错误与 --root 夹具执行', () => {
  const bad = runCli(['--bogus']);
  assert.notEqual(bad.status, 0);
  withFixture({}, (dir) => {
    const run = runCli(['--strict', '--root', dir]);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /PASSED/);
  });
});
