import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * B2-AC-08：不切换业务读写与边界。旧入口/旧 HTTP/旧 DB/web 相对 2.10.2 基线零 diff；
 * 业务代码不 import 平台层；auth_sessions 无运行时读写；依赖白名单不变。
 */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE_COMMIT = '9652e8e';
const PROTECTED_PATHS = [
  'server.js',
  'src/app.js',
  'src/db.js',
  'src/db',
  'src/http',
  'src/composition/fastify-app.js',
  'web',
];

function git(args) {
  return spawnSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8' });
}

function walkFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isSymbolicLink()) return [];
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walkFiles(full) : [full];
  });
}

function runtimeSourceFiles() {
  const files = [
    path.join(REPO_ROOT, 'server.js'),
    path.join(REPO_ROOT, 'src', 'app.js'),
    ...walkFiles(path.join(REPO_ROOT, 'src', 'http')),
    ...walkFiles(path.join(REPO_ROOT, 'src', 'modules')),
    ...walkFiles(path.join(REPO_ROOT, 'src')).filter(
      (file) => path.dirname(file) === path.join(REPO_ROOT, 'src') && file.endsWith('.js'),
    ),
  ];
  return files.filter((file) => /\.(js|mjs)$/.test(file));
}

test('旧入口/旧 HTTP/旧 DB/旧装配/web 相对 2.10.2 基线零 diff', () => {
  const result = git(['diff', '--exit-code', BASELINE_COMMIT, '--', ...PROTECTED_PATHS]);
  assert.equal(result.status, 0, result.stdout || result.stderr);
  const untracked = git(['status', '--porcelain', '--', ...PROTECTED_PATHS]).stdout.trim();
  const allowed = [
    '?? src/http/fastify/',
    '?? src/composition/fastify-app.js',
    '?? web/src/lib/contracts/',
  ];
  for (const line of untracked ? untracked.split('\n') : []) {
    const ok =
      allowed.some((prefix) => line.startsWith(prefix)) || /^\?\? src\/http\/fastify\//.test(line);
    assert.equal(ok, true, `B2 不应改动受保护路径：${line}`);
  }
});

test('业务代码不 import/引用平台层、schema_migrations 或 auth_sessions', () => {
  const forbidden = ['src/platform/', 'schema_migrations', 'auth_sessions'];
  for (const file of runtimeSourceFiles()) {
    const rel = path.relative(REPO_ROOT, file).split(path.sep).join('/');
    const text = fs.readFileSync(file, 'utf8');
    for (const needle of forbidden) {
      assert.equal(text.includes(needle), false, `${rel} 引用了 ${needle}`);
    }
  }
});

test('web 前端不引用服务端平台层；B2 不新增源码依赖', () => {
  for (const file of walkFiles(path.join(REPO_ROOT, 'web', 'src'))) {
    const text = fs.readFileSync(file, 'utf8');
    assert.equal(text.includes('src/platform'), false, `${file} 引用了 src/platform`);
    assert.equal(text.includes('schema_migrations'), false, `${file} 引用了 schema_migrations`);
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.deepEqual(Object.keys(pkg.dependencies || {}).sort(), ['@fastify/cookie', 'fastify']);
  assert.match(pkg.version, /^3\.0\.0-alpha\.\d+$/);
});

test('B2 只以新基线/CLI 替换 B0 探针，不残留旧入口', () => {
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'scripts', 'migrate-b0.mjs')), false);
  assert.equal(
    fs.existsSync(path.join(REPO_ROOT, 'src', 'platform', 'migrations', 'sql', '001_b0_probe.sql')),
    false,
  );
  const baseline = fs.readFileSync(
    path.join(REPO_ROOT, 'src', 'platform', 'migrations', 'sql', '001_baseline_3_0.sql'),
    'utf8',
  );
  assert.equal(baseline.includes('family_services'), true);
  assert.equal(/CREATE TABLE family_services/.test(baseline), false);
  for (const cli of [
    'db-migrate.mjs',
    'db-backup.mjs',
    'db-restore.mjs',
    'migrate-2.10.2-to-3.0.mjs',
  ]) {
    assert.equal(fs.existsSync(path.join(REPO_ROOT, 'scripts', cli)), true, cli);
  }
});
