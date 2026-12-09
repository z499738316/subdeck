import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * B2-AC-08 / B3a-AC-09 / B7：边界不变量。
 * B7 起旧 HTTP/旧 DB 已删除：断言文件不存在、server.js 只有 Fastify 默认入口、
 * 业务代码不 import 平台层、auth_sessions 仅允许会话存储模块读写、依赖白名单不变。
 */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// B7：旧 HTTP/旧 DB 路径必须全部不存在（删除项，不得回流）。
const REMOVED_PATHS = [
  'src/db.js',
  'src/db',
  'src/http/routes',
  'src/http/router.js',
  'src/http/server.js',
  'src/http/response.js',
  'src/http/middleware',
  'src/app.js',
  'src/composition/app.js',
  'src/entry/legacy-entry.js',
  'src/infra/lifecycle.js',
  'src/infra/shutdown.js',
  'src/infra/background-tasks.js',
];

function walkFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isSymbolicLink()) return [];
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walkFiles(full) : [full];
  });
}

function runtimeSourceFiles() {
  // src/entry 是 3.0 进程入口，允许 initDb/buildApp；业务代码不得 import 平台层。
  const files = [
    ...walkFiles(path.join(REPO_ROOT, 'src', 'http')),
    ...walkFiles(path.join(REPO_ROOT, 'src', 'modules')),
    ...walkFiles(path.join(REPO_ROOT, 'src')).filter(
      (file) => path.dirname(file) === path.join(REPO_ROOT, 'src') && file.endsWith('.js'),
    ),
  ];
  return files.filter((file) => /\.(js|mjs)$/.test(file));
}

test('B7：旧入口/旧 HTTP/旧 DB 文件全部不存在；server.js 只保留 Fastify 默认入口', () => {
  for (const rel of REMOVED_PATHS) {
    assert.equal(fs.existsSync(path.join(REPO_ROOT, rel)), false, `${rel} 必须不存在`);
  }
  const serverSource = fs.readFileSync(path.join(REPO_ROOT, 'server.js'), 'utf8');
  assert.doesNotMatch(serverSource, /SUB_DECK_LEGACY_HTTP/);
  assert.doesNotMatch(serverSource, /legacy-entry/);
  assert.match(serverSource, /import\('\.\/src\/entry\/fastify-entry\.js'\)/);
  assert.doesNotMatch(serverSource, /^import .*src\/db\.js/m);
  assert.doesNotMatch(serverSource, /^import .*src\/composition\/app\.js/m);
  assert.doesNotMatch(serverSource, /^import .*src\/http\/server\.js/m);
});

test('业务代码不 import/引用平台层、schema_migrations；auth_sessions 仅限会话存储', () => {
  const forbidden = ['src/platform/', 'schema_migrations', 'auth_sessions'];
  const authSessionsAllowed = new Set(['src/modules/auth/core/session-store.js']);
  for (const file of runtimeSourceFiles()) {
    const rel = path.relative(REPO_ROOT, file).split(path.sep).join('/');
    const text = fs.readFileSync(file, 'utf8');
    for (const needle of forbidden) {
      if (needle === 'auth_sessions' && authSessionsAllowed.has(rel)) continue;
      assert.equal(text.includes(needle), false, `${rel} 引用了 ${needle}`);
    }
  }
  // 进程入口允许 initDb，但只能动态加载 fastify-entry（默认分支不加载旧层）。
  const entry = fs.readFileSync(path.join(REPO_ROOT, 'src/entry/fastify-entry.js'), 'utf8');
  assert.match(entry, /from '\.\.\/platform\/db\.js'/);
  assert.doesNotMatch(entry, /from '\.\.\/db\.js'/);
  assert.doesNotMatch(entry, /from '\.\.\/http\/server\.js'/);
  assert.doesNotMatch(entry, /from '\.\.\/composition\/app\.js'/);
});

test('web 前端不引用服务端平台层；B2 不新增源码依赖', () => {
  for (const file of walkFiles(path.join(REPO_ROOT, 'web', 'src'))) {
    const text = fs.readFileSync(file, 'utf8');
    assert.equal(text.includes('src/platform'), false, `${file} 引用了 src/platform`);
    assert.equal(text.includes('schema_migrations'), false, `${file} 引用了 schema_migrations`);
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.deepEqual(Object.keys(pkg.dependencies || {}).sort(), [
    '@fastify/cookie',
    '@fastify/cors',
    '@fastify/csrf-protection',
    '@fastify/env',
    '@fastify/error',
    '@fastify/etag',
    '@fastify/helmet',
    '@fastify/multipart',
    '@fastify/rate-limit',
    '@fastify/request-context',
    '@fastify/static',
    'fastify',
    'nodemailer',
    'pino',
    'undici',
  ]);
  assert.match(pkg.version, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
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
