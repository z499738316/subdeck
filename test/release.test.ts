/**
 * scripts/release.ts：发版版本号同步。
 * 只在临时目录夹具上读写，绝不写仓库真实文件。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  ReleaseError,
  applyPlan,
  compareVersions,
  parseArgs,
  planRelease,
} from '../scripts/release.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(root, 'scripts', 'release.ts');
const DATE = '2030-01-02';

type ParsedArgs = { mode: string; positional: string[]; version: string; strict?: boolean };

const FIXTURE = {
  'package.json': '{\n  "name": "sub-deck",\n  "version": "1.2.3",\n  "private": true\n}\n',
  'package-lock.json': [
    '{',
    '  "name": "sub-deck",',
    '  "version": "1.2.3",',
    '  "lockfileVersion": 3,',
    '  "packages": {',
    '    "": {',
    '      "name": "sub-deck",',
    '      "version": "1.2.3",',
    '      "devDependencies": { "dep": "^1.2.3" }',
    '    },',
    '    "node_modules/dep": {',
    '      "version": "1.2.3",',
    '      "resolved": "https://registry.example/dep-1.2.3.tgz"',
    '    }',
    '  }',
    '}',
    '',
  ].join('\n'),
  'README.md': '# Sub-Deck\n\n当前版本：**1.2.3**（以 `package.json` 为准）\n',
  'README.en.md': '# Sub-Deck\n\nCurrent version: **1.2.3** (source of truth: `package.json`).\n',
  'src/modules/mcp-server/core/constants.ts':
    "// 1.2.3 起新增兜底（历史注释不改）\nexport const V = packageInfo.version || '1.2.3';\n",
  'src/shared/agent-version.ts':
    "export const AGENT_VERSION_PATTERN = /^\\d+\\.\\d+\\.\\d+$/;\nexport const AGENT_VERSION = '1.2.3';\n",
  'CHANGELOG.md': [
    '# 版本历史',
    '',
    '说明段。',
    '',
    '### 1.2.3（2030-01-01）',
    '',
    '旧段：1.2.3 内容不改。',
    '',
  ].join('\n'),
};

function makeFixture(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-release-test-'));
  for (const [file, content] of Object.entries({ ...FIXTURE, ...overrides })) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), content);
  }
  return dir;
}

function snapshot(dir: string) {
  return Object.fromEntries(
    Object.keys(FIXTURE).map((file) => [file, fs.readFileSync(path.join(dir, file), 'utf8')]),
  );
}

function withFixture(overrides: Record<string, string>, fn: (dir: string) => unknown) {
  const dir = makeFixture(overrides);
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function runCli(args: string[]) {
  return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
}

function changedLines(before: string, after: string) {
  const [a, b] = [before.split('\n'), after.split('\n')];
  assert.equal(a.length, b.length);
  return a.flatMap((line, i) => (line === b[i] ? [] : [[line, b[i]]]));
}

test('版本比较与参数解析', () => {
  assert.equal(compareVersions('1.10.0', '1.9.9'), 1);
  assert.equal(compareVersions('1.2.3', '1.2.3'), 0);
  assert.equal(compareVersions('0.9.0', '1.0.0'), -1);
  assert.equal(parseArgs(['1.2.4']).mode, 'dry-run');
  assert.equal(parseArgs(['1.2.4', '--dry-run']).mode, 'dry-run');
  assert.equal(parseArgs(['1.2.4', '--write']).mode, 'write');
  assert.throws(() => parseArgs(['1.2.4', '--dry-run', '--write']), ReleaseError);
  assert.throws(() => parseArgs(['1.2.4', '--force']), ReleaseError);
  assert.throws(() => parseArgs(['1.2.4', '1.2.5']), ReleaseError);
  assert.equal((parseArgs(['1.2.4', '--strict']) as ParsedArgs).strict, true);
  assert.equal((parseArgs(['1.2.4']) as ParsedArgs).strict, undefined);
});

test('SemVer 预发布排序与 --strict', () => {
  const ordered = [
    '3.0.0-alpha.1',
    '3.0.0-alpha.2',
    '3.0.0-alpha.10',
    '3.0.0-beta.2',
    '3.0.0-rc.1',
    '3.0.0',
  ];
  for (let i = 1; i < ordered.length; i += 1)
    assert.equal(
      compareVersions(ordered[i], ordered[i - 1]),
      1,
      `${ordered[i]} > ${ordered[i - 1]}`,
    );
  assert.equal(compareVersions('3.0.0-alpha', '3.0.0-alpha.1'), -1);
  assert.throws(() => compareVersions('3.0.0-alpha.2', '3.0.0-alpha.02'), ReleaseError);
  withFixture({}, (dir) => {
    assert.doesNotThrow(() => planRelease({ root: dir, version: '1.3.0-alpha.1', date: DATE }));
    assert.throws(
      () => planRelease({ root: dir, version: '1.3.0-alpha.1', date: DATE, strict: true }),
      ReleaseError,
    );
    assert.doesNotThrow(() =>
      planRelease({ root: dir, version: '1.3.0', date: DATE, strict: true }),
    );
  });
});

test('非法版本：格式错误、等于、小于当前版本均报错且不写盘', () => {
  withFixture({}, (dir) => {
    const before = snapshot(dir);
    for (const version of [
      'abc',
      'v1.2.4',
      '1.2',
      '1.2.4-',
      '1.2.4-01',
      '1.2.4+build.1',
      '1.2.4-rc..1',
      '1.2.4-rc_1',
      '01.2.4',
      '1.2.3',
      '1.2.2',
      '0.9.9',
    ]) {
      assert.throws(() => planRelease({ root: dir, version, date: DATE }), ReleaseError, version);
    }
    assert.deepEqual(snapshot(dir), before);
  });
});

test('计划：6 类位点各恰好 1 处，lock 只改根与 packages[""] 两行', () => {
  withFixture({}, (dir) => {
    const plan = planRelease({ root: dir, version: '1.3.0', date: DATE });
    const sites = plan.edits.map((e) => `${e.file}:${e.line}`).sort();
    const expected = [
      'README.md:3',
      'README.en.md:3',
      'package-lock.json:3',
      'package-lock.json:8',
    ];
    expected.push('package.json:3', 'src/modules/mcp-server/core/constants.ts:2');
    assert.deepEqual(sites, expected.sort());
    const lockFile = plan.files.get('package-lock.json');
    assert.ok(lockFile);
    const lock = changedLines(FIXTURE['package-lock.json'], lockFile);
    assert.deepEqual(lock, [
      ['  "version": "1.2.3",', '  "version": "1.3.0",'],
      ['      "version": "1.2.3",', '      "version": "1.3.0",'],
    ]);
    const mcpFile = plan.files.get('src/modules/mcp-server/core/constants.ts');
    assert.ok(mcpFile);
    const mcp = changedLines(FIXTURE['src/modules/mcp-server/core/constants.ts'], mcpFile);
    assert.deepEqual(mcp, [
      [
        "export const V = packageInfo.version || '1.2.3';",
        "export const V = packageInfo.version || '1.3.0';",
      ],
    ]);
  });
});

test('CHANGELOG：插在第一个 ### 段之前，格式与占位齐全，旧段不改', () => {
  withFixture({}, (dir) => {
    const text = planRelease({ root: dir, version: '1.3.0', date: DATE }).files.get('CHANGELOG.md');
    assert.ok(text);
    const lines = text.split('\n');
    assert.deepEqual(lines.slice(0, 4), FIXTURE['CHANGELOG.md'].split('\n').slice(0, 4));
    assert.equal(lines[4], '### 1.3.0（2030-01-02）');
    const block = lines.slice(4, lines.indexOf('### 1.2.3（2030-01-01）')).join('\n');
    assert.match(block, /待补：一句话概述/);
    assert.match(block, /待补：改动要点/);
    assert.match(block, /\*\*不兼容变更（旧 → 新）\*\*/);
    assert.ok(text.endsWith(FIXTURE['CHANGELOG.md'].split('\n').slice(4).join('\n')));
    assert.ok(text.includes('旧段：1.2.3 内容不改。'));
  });
});

test('CHANGELOG：有 ### 未发布 时合并进新版本段并移除未发布段', () => {
  const changelog = [
    '# 版本历史',
    '',
    '说明段。',
    '',
    '### 未发布',
    '',
    '- **改动 A**：内容 A',
    '- **不兼容变更（旧 → 新）**：无',
    '',
    '### 1.2.3（2030-01-01）',
    '',
    '旧段：1.2.3 内容不改。',
    '',
  ].join('\n');
  withFixture({ 'CHANGELOG.md': changelog }, (dir) => {
    const plan = planRelease({ root: dir, version: '1.3.0', date: DATE });
    const text = plan.files.get('CHANGELOG.md');
    assert.ok(text);
    assert.ok(plan.changelog.removeEnd != null);
    assert.match(text, /### 1\.3\.0（2030-01-02）\n\n- \*\*改动 A\*\*：内容 A/);
    assert.doesNotMatch(text, /### 未发布/);
    assert.match(text, /### 1\.2\.3（2030-01-01）/);
    assert.ok(text.includes('旧段：1.2.3 内容不改。'));
  });
});

test('位点 0 匹配或多匹配：整体报错且不做任何部分写入', () => {
  const cases = {
    'README 0 处': { 'README.md': '# Sub-Deck\n\n当前版本：1.2.3\n' },
    'mcp 多处': {
      'src/modules/mcp-server/core/constants.ts':
        "packageInfo.version || '1.2.3';\npackageInfo.version || '1.2.3';\n",
    },
    'lock 根多处': {
      'package-lock.json': FIXTURE['package-lock.json'].replace(
        '  "lockfileVersion": 3,',
        '  "version": "1.2.3",',
      ),
    },
    'CHANGELOG 无版本段': { 'CHANGELOG.md': '# 版本历史\n' },
  };
  for (const [name, overrides] of Object.entries(cases)) {
    withFixture(overrides, (dir) => {
      const before = snapshot(dir);
      assert.throws(
        () => planRelease({ root: dir, version: '1.3.0', date: DATE }),
        ReleaseError,
        name,
      );
      const cli = runCli(['1.3.0', '--write', '--root', dir, '--date', DATE]);
      assert.notEqual(cli.status, 0, name);
      assert.deepEqual(snapshot(dir), before, `${name} 不应写入任何文件`);
    });
  }
});

test('目标版本段已存在：报错且不重复插入', () => {
  const changelog = FIXTURE['CHANGELOG.md'].replace(
    '### 1.2.3',
    '### 1.3.0（2030-01-01）\n\n### 1.2.3',
  );
  withFixture({ 'CHANGELOG.md': changelog }, (dir) => {
    assert.throws(() => planRelease({ root: dir, version: '1.3.0', date: DATE }), /已存在 1\.3\.0/);
    assert.equal(snapshot(dir)['CHANGELOG.md'], changelog);
  });
});

test('applyPlan 写盘后与计划一致；同版本再执行报错', () => {
  withFixture({}, (dir) => {
    const plan = planRelease({ root: dir, version: '2.0.0', date: DATE, strict: true });
    assert.deepEqual(applyPlan(plan).sort(), Object.keys(FIXTURE).sort());
    for (const [file, content] of plan.files)
      assert.equal(fs.readFileSync(path.join(dir, file), 'utf8'), content);
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version,
      '2.0.0',
    );
    assert.throws(() => planRelease({ root: dir, version: '2.0.0', date: DATE }), ReleaseError);
  });
});

test('CLI：预发布默认可 dry-run，--strict 拒绝预发布', () => {
  withFixture({}, (dir) => {
    const before = snapshot(dir);
    const prerelease = runCli(['1.3.0-rc.1', '--dry-run', '--root', dir, '--date', DATE]);
    assert.equal(prerelease.status, 0, prerelease.stderr);
    assert.match(prerelease.stdout, /版本：1\.2\.3 → 1\.3\.0-rc\.1/);
    const strict = runCli(['1.3.0-rc.1', '--strict', '--dry-run', '--root', dir]);
    assert.notEqual(strict.status, 0);
    assert.match(strict.stderr, /--strict 只接受 X\.Y\.Z/);
    const stable = runCli(['1.3.0', '--strict', '--dry-run', '--root', dir, '--date', DATE]);
    assert.equal(stable.status, 0, stable.stderr);
    assert.deepEqual(snapshot(dir), before);
  });
});

test('CLI：默认与 --dry-run 只预览不写盘；--write 写入；缺参数打印用法', () => {
  withFixture({}, (dir) => {
    const before = snapshot(dir);
    for (const flags of [[], ['--dry-run']]) {
      const cli = runCli(['1.2.4', ...flags, '--root', dir, '--date', DATE]);
      assert.equal(cli.status, 0, cli.stderr);
      assert.match(
        cli.stdout,
        /README\.md:3 {2}当前版本：\*\*1\.2\.3\*\*.* → 当前版本：\*\*1\.2\.4\*\*/,
      );
      assert.match(cli.stdout, /### 1\.2\.4（2030-01-02）/);
      assert.equal(cli.stdout.trim().split('\n').at(-1), 'dry-run：未写入任何文件');
      assert.deepEqual(snapshot(dir), before);
    }
    const both = runCli(['1.2.4', '--dry-run', '--write', '--root', dir]);
    assert.notEqual(both.status, 0);
    const usage = runCli([]);
    assert.notEqual(usage.status, 0);
    assert.match(usage.stderr, /用法：node scripts\/release\.ts/);
    assert.deepEqual(snapshot(dir), before);
    const write = runCli(['1.2.4', '--write', '--root', dir, '--date', DATE]);
    assert.equal(write.status, 0, write.stderr);
    assert.match(write.stdout, /已写入：.*手工 commit/);
    assert.match(write.stdout, /npm run contract:generate/, '发版后提示同步 OpenAPI 契约');
    assert.match(snapshot(dir)['README.md'], /当前版本：\*\*1\.2\.4\*\*/);
    const pkgVersion = JSON.parse(snapshot(dir)['package.json']).version;
    assert.match(
      snapshot(dir)['README.en.md'],
      new RegExp(`Current version: \\*\\*${pkgVersion}\\*\\*`),
    );
  });
});
