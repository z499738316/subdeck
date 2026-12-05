import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * B2-AC-08 / B3a-AC-09：不切换业务读写与边界。
 * 旧入口/旧 HTTP/旧 DB/web 页面相对 2.10.2 基线零 diff；3.0 新增的 fastify 面、
 * composition 装配、contracts 与生成类型允许演进（B3a 自身就要改这些）。
 * 业务代码不 import 平台层；auth_sessions 无运行时读写；依赖白名单不变。
 */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// B3a 任务基线（B0+B1+B2 已提交）；旧 HTTP/旧 DB/页面仍按该基线零 diff。
// B6a 入口切换：server.js / src/app.js / web/src/pages 是授权变更，不再冻结；
// 旧 HTTP 路由/中间件/旧 db 仍必须零 diff（B7 才删）。
const BASELINE_COMMIT = '8988a4f';
const PROTECTED_PATHS = [
  'src/db.js',
  'src/db',
  'src/http/routes',
  'src/http/router.js',
  'src/http/server.js',
  'src/http/response.js',
  'src/http/middleware',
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
  // src/entry 是 3.0 进程入口，允许 initDb/buildApp；业务代码不得 import 平台层。
  const files = [
    path.join(REPO_ROOT, 'src', 'app.js'),
    ...walkFiles(path.join(REPO_ROOT, 'src', 'http')),
    ...walkFiles(path.join(REPO_ROOT, 'src', 'modules')),
    ...walkFiles(path.join(REPO_ROOT, 'src')).filter(
      (file) => path.dirname(file) === path.join(REPO_ROOT, 'src') && file.endsWith('.js'),
    ),
  ];
  return files.filter((file) => /\.(js|mjs)$/.test(file));
}

test('旧入口/旧 HTTP/旧 DB/页面相对 B3a 基线零 diff（B6a 入口文件除外）', () => {
  const result = git(['diff', '--exit-code', BASELINE_COMMIT, '--', ...PROTECTED_PATHS]);
  assert.equal(result.status, 0, result.stdout || result.stderr);
  const untracked = git(['status', '--porcelain', '--', ...PROTECTED_PATHS]).stdout.trim();
  assert.equal(untracked, '', `不应改动受保护路径：\n${untracked}`);

  // B6a：默认入口是 Fastify；旧入口只在严格 '1' 时动态加载。
  const serverSource = fs.readFileSync(path.join(REPO_ROOT, 'server.js'), 'utf8');
  assert.match(serverSource, /SUB_DECK_LEGACY_HTTP === '1'/);
  assert.match(serverSource, /import\('\.\/src\/entry\/fastify-entry\.js'\)/);
  assert.match(serverSource, /import\('\.\/src\/entry\/legacy-entry\.js'\)/);
  assert.doesNotMatch(serverSource, /^import .*src\/db\.js/m);
  assert.doesNotMatch(serverSource, /^import .*src\/composition\/app\.js/m);
  assert.doesNotMatch(serverSource, /^import .*src\/http\/server\.js/m);

  const appSource = fs.readFileSync(path.join(REPO_ROOT, 'src/app.js'), 'utf8');
  assert.equal(appSource.match(/^export /gm)?.length, 1, 'src/app.js 只允许一个导出');
  assert.match(appSource, /export \{ buildApp \} from '\.\/composition\/fastify-app\.js'/);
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
