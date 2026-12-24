/*
 * 批次 1 唯一测试路径契约：
 * - `npm test` 先 build:backend，再用 dist loader 把测试对 `src/**` 的运行期 import 映射到 `dist/src/**`；
 * - 映射范围精确，dist 缺失/目标缺失/未加载 loader 失败关闭，不回落源码；
 * - 子进程、运行期 SQL 读取、e2e/ui:check 与 preload 显式走 dist；
 * - 仓库 data 守卫在 dist 布局下仍指向真实 `<repo>/data`（并拒绝 `<repo>/dist/data`）。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  DIST_LOADER_MARKER,
  DIST_ROOT,
  DIST_SRC_ROOT,
  isDistLoaderActive,
  mapSpecifierToDist,
} from './helpers/dist-loader.ts';
import {
  assertAllowedDataDirPath,
  DIST_DATA_DIR,
  REPO_DATA_DIR,
  REPO_ROOT as PLATFORM_REPO_ROOT,
} from '../src/platform/database-file.js';
import { PUBLIC_BASELINE } from '../scripts/check-no-new-js.ts';
import {
  TEST_B_PREFIX_FILES,
  TEST_FILE_GROUPS,
  TEST_MIGRATED_FILES,
  dirTs,
} from './helpers/structure-baseline.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 公开树是独立单提交历史：公开快照根提交是 HEAD 的祖先；私有 main 不含该提交。
// 排除内部流水线测试后，总数与 c*/p* 前缀计数相应减少；私有树仍按冻结计数断言。
const PUBLIC_TREE =
  spawnSync('git', ['merge-base', '--is-ancestor', PUBLIC_BASELINE, 'HEAD'], {
    cwd: ROOT,
    stdio: 'ignore',
  }).status === 0;
function assertMigratedGroups(names: string[], migrated: string[]): void {
  const migratedByPrefix = (prefix: string) =>
    names.filter((name) => name.startsWith(prefix) && name.endsWith('.test.ts'));
  if (!PUBLIC_TREE) {
    const migratedGroups = [
      'c',
      'd',
      'e',
      'f',
      'g',
      'h',
      'l',
      'm',
      'n',
      'o',
      'p',
      'r',
      's',
      't',
      'u',
      'v',
      'w',
    ];
    for (const prefix of migratedGroups)
      assert.equal(
        migratedByPrefix(prefix).length,
        TEST_FILE_GROUPS[prefix],
        `批次 8h ${prefix}* ${TEST_FILE_GROUPS[prefix]}`,
      );
    assert.equal(migrated.length, TEST_MIGRATED_FILES, '新增后 .test.ts 总数');
  }
  const dual = names.filter(
    (name) => name.endsWith('.test.ts') && names.includes(name.replace(/\.ts$/, '.js')),
  );
  assert.deepEqual(dual, [], '同基名不得同时存在 .test.js/.test.ts');
  for (const name of migrated)
    assert.ok(/^[abcdefghlmnoprstuvw]/.test(name), `批次 8a–8h 前缀不匹配：${name}`);
}
const TEST_PARENT = pathToFileURL(path.join(ROOT, 'test', 'sample.test.js')).href;
const HELPER_PARENT = pathToFileURL(path.join(ROOT, 'test', 'helpers', 'sample.js')).href;

function walk(dir: string, out: string[] = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(js|mjs|ts)$/.test(entry.name)) out.push(full);
  }
  return out;
}

test('dist loader 已加载，测试 import 的模块 URL 指向 dist/src', () => {
  assert.equal(
    (globalThis as Record<symbol, unknown>)[DIST_LOADER_MARKER],
    true,
    '必须通过 npm test / --import 加载 dist loader',
  );
  assert.equal(isDistLoaderActive(), true);
  const resolved = import.meta.resolve('../src/platform/db.js');
  assert.ok(resolved.startsWith(`${pathToFileURL(DIST_SRC_ROOT).href}/`), resolved);
  assert.equal(resolved, pathToFileURL(path.join(DIST_SRC_ROOT, 'platform', 'db.js')).href);
});

test('映射范围：只改写仓库 src/** 的相对/file import，其余不碰', () => {
  assert.equal(
    mapSpecifierToDist('../src/platform/db.js', TEST_PARENT),
    path.join(DIST_SRC_ROOT, 'platform', 'db.js'),
  );
  assert.equal(
    mapSpecifierToDist('../../src/platform/crypto.js', HELPER_PARENT),
    path.join(DIST_SRC_ROOT, 'platform', 'crypto.js'),
  );
  assert.equal(
    mapSpecifierToDist('../../src/modules/b3b/crypto.js', HELPER_PARENT),
    path.join(DIST_SRC_ROOT, 'modules', 'b3b', 'crypto.js'),
  );
  assert.equal(mapSpecifierToDist('node:fs', TEST_PARENT), null);
  assert.equal(mapSpecifierToDist('fastify', TEST_PARENT), null);
  assert.equal(mapSpecifierToDist('./helpers/fake-http-server.ts', TEST_PARENT), null);
  assert.equal(mapSpecifierToDist('../scripts/build-backend.ts', TEST_PARENT), null);
  const distParent = pathToFileURL(path.join(DIST_SRC_ROOT, 'platform', 'db.js')).href;
  assert.equal(mapSpecifierToDist('./errors.js', distParent), null);
  const nodeModulesParent = pathToFileURL(path.join(ROOT, 'node_modules', 'pkg', 'index.js')).href;
  assert.equal(mapSpecifierToDist('../../src/platform/db.js', nodeModulesParent), null);
  const outsideParent = pathToFileURL(path.join(path.parse(ROOT).root, 'tmp', 'x.js')).href;
  assert.equal(mapSpecifierToDist('../src/platform/db.js', outsideParent), null);
  assert.equal(mapSpecifierToDist('file:///etc/passwd', TEST_PARENT), null);
});

test('失败关闭：未加载 loader / 映射目标缺失均为非 0，并提示 build:backend', () => {
  const sourceSpecifier = './src/platform/db.js';
  const noLoader = spawnSync(
    process.execPath,
    [
      '--no-warnings',
      '--input-type=module',
      '-e',
      `await import(${JSON.stringify(sourceSpecifier)})`,
    ],
    { cwd: ROOT, encoding: 'utf8' },
  );
  assert.notEqual(noLoader.status, 0, '未加载 loader 时不得回落到源码');
  assert.match(`${noLoader.stdout}${noLoader.stderr}`, /ERR_MODULE_NOT_FOUND|Cannot find module/);

  const missing = path.join(ROOT, 'test', 'helpers', 'dist-loader.ts');
  const probe = `
    import { registerDistLoader } from ${JSON.stringify(pathToFileURL(missing).href)};
    registerDistLoader({ exists: () => false });
    await import(${JSON.stringify(sourceSpecifier)});
  `;
  const failed = spawnSync(
    process.execPath,
    ['--no-warnings', '--input-type=module', '-e', probe],
    {
      cwd: ROOT,
      encoding: 'utf8',
    },
  );
  assert.notEqual(failed.status, 0, '映射目标缺失必须失败关闭');
  assert.match(`${failed.stdout}${failed.stderr}`, /build:backend/);
});

test('npm test 构建前置：runner 先 build:backend，构建失败不启动测试', () => {
  const runner = fs.readFileSync(path.join(ROOT, 'scripts', 'run-backend-tests.ts'), 'utf8');
  const buildIndex = runner.indexOf('scripts/build-backend.ts');
  const testIndex = runner.indexOf("'--test'");
  assert.ok(buildIndex > 0 && testIndex > buildIndex, 'build:backend 必须先于 node --test');
  assert.match(runner, /build\.status !== 0/);
  assert.match(runner, /测试未启动/);
  assert.match(runner, /dist-register\.ts/);
  // 批次 8a：runner 同时发现 `.test.js` 与 `.test.ts`，且不丢构建前置/失败关闭。
  assert.match(runner, /name\.endsWith\('\.test\.js'\)/, 'runner 必须发现 .test.js');
  assert.match(runner, /name\.endsWith\('\.test\.ts'\)/, 'runner 必须发现 .test.ts');
  assert.match(runner, /SUB_DECK_TEST_CONCURRENCY/);
  assert.match(runner, /--test-concurrency=\$\{testConcurrency\}/);
  assert.match(runner, /mkdtempSync/);
  assert.match(runner, /rmSync\(tempDir/);
  // 文件面：批次 8a–8i 已迁移 .test.ts 存在；同基名不得残留 .js 双轨/兼容副本。
  const testDir = path.join(ROOT, 'test');
  const names = fs.readdirSync(testDir);
  const migrated = names.filter(
    (name) => /^[abcdefghlmnoprstuvw]/.test(name) && name.endsWith('.test.ts'),
  );
  assert.ok(migrated.length > 0, '缺少批次 8a 已迁移 .test.ts');
  assert.ok(fs.existsSync(path.join(testDir, 'ai-assistant-mcp-doc.test.ts')));
  // 批次 8b：33 个 `test/b*.test.ts`（含 b3c/b4/b6a/b7/backend/background/backup）全部存在。
  const migratedB = names.filter((name) => /^b/.test(name) && name.endsWith('.test.ts'));
  assert.equal(
    migratedB.length,
    TEST_B_PREFIX_FILES,
    '批次 8b、B 批 2/3、C2、W2、DEP-P1 与 4.30 体检批 2 新增应有 47 个 b* .test.ts',
  );
  // 批次 8c–8h：c/d/e/f/g/h/l/m/n/o/p/r/s/t/u/v/w 全部存在（8i 另迁 helpers/fixtures）。
  assertMigratedGroups(names, migrated);
});

function assertStaticGovernanceSqlReads(files: string[]): void {
  const runtimeReads = [];
  for (const file of files) {
    const rel = path.relative(ROOT, file).split(path.sep).join('/');
    if (
      rel === 'test/helpers/dist-loader.ts' ||
      rel === 'test/helpers/dist-register.ts' ||
      rel === 'test/dist-test-path-contract.test.ts'
    ) {
      continue;
    }
    const source = fs.readFileSync(file, 'utf8');
    if (/(?<!dist\/)src\/platform\/migrations\/sql(?![-_a-zA-Z])/.test(source)) {
      runtimeReads.push(rel);
    }
  }
  const staticGovernance = new Set([
    'test/backend-dist-entry.test.ts',
    'test/backup-automation-security.test.ts',
    'test/fastify-b2-boundary.test.ts',
    'test/vm-docs-contract.test.ts',
    'test/plugin-host-subscriptions-contract.test.ts',
  ]);
  assert.deepEqual(
    runtimeReads.filter((rel) => !staticGovernance.has(rel)),
    [],
    '运行期 SQL 读取必须走 dist；静态治理读取需登记',
  );
}

test('子进程与运行期读取：测试不 spawn 源码 server/DB CLI，迁移 SQL 读 dist', () => {
  const files = walk(path.join(ROOT, 'test'));
  const offenders: string[] = [];
  for (const file of files) {
    const rel = path.relative(ROOT, file).split(path.sep).join('/');
    const source = fs.readFileSync(file, 'utf8');
    source.split('\n').forEach((line, index) => {
      const where = `${rel}:${index + 1}`;
      if (
        /\b(spawn|spawnSync|spawnNode)\(/.test(line) &&
        /['"]server\.(?:js|ts)['"]/.test(line) &&
        !/\bdist\b/.test(line)
      ) {
        offenders.push(`${where} spawn 源码 server`);
      }
      if (
        /\b(spawn|spawnSync)\b|\brun\(process\.execPath/.test(line) &&
        /['"]scripts\/(?:db-|backup-decrypt|migrate-2\.10\.2)/.test(line)
      ) {
        offenders.push(`${where} spawn 源码 DB CLI`);
      }
    });
  }
  assert.deepEqual(offenders, [], offenders.join('\n'));
  if (!PUBLIC_TREE) assert.equal(files.filter((f) => f.endsWith('.ts')).length, dirTs('test'));
  assert.deepEqual(
    files.filter((file) => /\.(js|mjs)$/.test(file)),
    [],
    'test/** 不得残留 .js/.mjs',
  );
  assert.equal(
    files.filter((file) => /[/\\]helpers[/\\][^/\\]+\.ts$/.test(file)).length,
    dirTs('test/helpers'),
  );
  assert.equal(
    files.filter((file) => /[/\\]fixtures[/\\].*\.ts$/.test(file)).length,
    dirTs('test/fixtures'),
  );

  assertStaticGovernanceSqlReads(files);
});

test('preload 与 e2e/ui:check：outbound-http 与 webServer 走 dist', () => {
  for (const rel of ['test/helpers/realtest-preload.ts', 'test/helpers/p2cd-fetch-stub.ts']) {
    const source = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.match(source, /dist\/src\/infra\/outbound-http\.js/, rel);
    assert.doesNotMatch(source, /from '\.\.\/\.\.\/src\/infra\/outbound-http\.js'/, rel);
  }
  assert.match(
    fs.readFileSync(path.join(ROOT, 'e2e/playwright.config.ts'), 'utf8'),
    /node --no-warnings dist\/server\.js/,
  );
  assert.match(
    fs.readFileSync(path.join(ROOT, 'e2e/ui-check.config.ts'), 'utf8'),
    /build:backend && node --no-warnings dist\/server\.js/,
  );
  assert.match(
    fs.readFileSync(path.join(ROOT, 'scripts/e2e-sharded.ts'), 'utf8'),
    /\['run', 'build:backend'\]/,
  );
});

test('platform 产物：dist 为 .js 且无 .ts/.d.ts，迁移 SQL 字节与源码一致', () => {
  const platformDist = path.join(DIST_SRC_ROOT, 'platform');
  assert.ok(fs.existsSync(platformDist), 'dist 缺失时本测试应失败（npm test 先构建）');
  const files = walk(platformDist);
  assert.ok(files.length > 0);
  assert.deepEqual(
    files.filter((file) => file.endsWith('.ts')),
    [],
    'dist 不得包含 TS 源文件',
  );
  const sqlDir = path.join(ROOT, 'src', 'platform', 'migrations', 'sql');
  for (const name of fs.readdirSync(sqlDir)) {
    if (!name.endsWith('.sql')) continue;
    const source = fs.readFileSync(path.join(sqlDir, name));
    const built = fs.readFileSync(
      path.join(DIST_ROOT, 'src', 'platform', 'migrations', 'sql', name),
    );
    assert.ok(source.equals(built), `${name} 字节必须一致`);
  }
});

test('仓库 data 守卫：dist 布局仍解析真实 `<repo>/data`，且拒绝 `<repo>/dist/data`', () => {
  assert.equal(PLATFORM_REPO_ROOT, ROOT, 'dist 布局必须解析到真实仓库根');
  assert.equal(REPO_DATA_DIR, path.join(ROOT, 'data'));
  assert.equal(DIST_DATA_DIR, path.join(ROOT, 'dist', 'data'));
  for (const candidate of [
    path.join(REPO_DATA_DIR, 'nested'),
    fileURLToPath(pathToFileURL(REPO_DATA_DIR)),
    path.join(DIST_DATA_DIR, 'nested'),
  ]) {
    assert.throws(
      () => assertAllowedDataDirPath(candidate, { allowDataRoot: true }),
      (error: { code?: string }) => error?.code === 'DATA_DIR_FORBIDDEN',
      candidate,
    );
  }
});
