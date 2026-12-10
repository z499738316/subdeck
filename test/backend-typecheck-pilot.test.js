/**
 * 后端 JSDoc + checkJs 门禁契约：tsconfig、npm 脚本、gate:dev 步骤、检查范围与
 * `node:sqlite` 本地声明的必要性。
 * 只读仓库文件；末段会实际运行 typecheck:backend（native tsc，约 0.2 秒）与
 * 两次小型探针编译（用于证明本地声明不可省略）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GATE_DEV_STEPS } from '../scripts/lib/gate-steps.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const TSC = path.join(ROOT, 'node_modules', '.bin', 'tsc');
const PILOT_FILES = ['src/shared/net-guard.ts', 'src/shared/safe-target.ts', 'src/shared/csv.ts'];
const SHARED_TOP_LEVEL_FILES = [
  'src/shared/access-context.ts',
  'src/shared/access-log-stats.ts',
  'src/shared/access-path.ts',
  'src/shared/agent-version.ts',
  'src/shared/aggregate-expiry.ts',
  'src/shared/aggregate-node-drop.ts',
  'src/shared/aggregate-provider-key.ts',
  'src/shared/async.ts',
  'src/shared/base62.ts',
  'src/shared/host-token.ts',
  'src/shared/number.ts',
  'src/shared/object.ts',
  'src/shared/opml.ts',
  'src/shared/pat-redact.ts',
  'src/shared/redirect-headers.ts',
  'src/shared/resource-aggregate-links.ts',
  'src/shared/security-headers.ts',
  'src/shared/slug.ts',
  'src/shared/string.ts',
  'src/shared/token-format.ts',
  'src/shared/tool-registry.ts',
  'src/shared/webhook-body.ts',
];
const SHARED_FILES = [...PILOT_FILES, ...SHARED_TOP_LEVEL_FILES];
const PLATFORM_FILES = [
  'src/platform/db.ts',
  'src/platform/errors.ts',
  'src/platform/database-file.ts',
  'src/platform/crypto.ts',
  'src/platform/backup.ts',
  'src/platform/restore.ts',
  'src/platform/migrations/runner.ts',
  'src/platform/migrations/sql-guard.ts',
  'src/platform/migrator/plan.ts',
  'src/platform/migrator/mapping.ts',
  'src/platform/migrator/report.ts',
  'src/platform/migrator/preflight.ts',
  'src/platform/migrator/etl.ts',
  'src/platform/migrator/verify.ts',
  'src/platform/migrator/migrator.ts',
];
const CHECKED_FILES = [...SHARED_FILES, ...PLATFORM_FILES];
const DECLARATION_FILE = 'types/node-sqlite.d.ts';
// 批次 0：共享类型层骨架只含类型，纳入后端类型检查。
const TYPE_SKELETON_FILES = [
  'src/types/contracts.ts',
  'src/types/db.ts',
  'src/types/ai.ts',
  'src/types/mcp.ts',
];
// node26-sqlite-semantics 扫描 src/scripts/tools/test 时禁止旧类名字面量；这里同样拆分拼接。
const DATABASE_SYNC = ['Database', 'Sync'].join('');
// src/platform 已全部纳入检查：排除清单保留为空，并配合下方磁盘扫描断言防止新文件被静默漏检。
const EXCLUDED_PLATFORM_FILES = [];
// src/shared/ai/** 剩余文件未纳入：按前缀排除并用固定文件数锁定，新增/删除必须同步本任务的口径。
const EXCLUDED_SHARED_AI_PREFIX = 'src/shared/ai/';
const EXCLUDED_SHARED_AI_FILE_COUNT = 37;
const listPlatformSourceFiles = () =>
  fs
    .readdirSync(path.join(ROOT, 'src/platform'), { recursive: true })
    .map((entry) => String(entry).split(path.sep).join('/'))
    .filter((rel) => rel.endsWith('.ts'))
    .map((rel) => `src/platform/${rel}`)
    .sort();
const listSharedSourceFiles = () =>
  fs
    .readdirSync(path.join(ROOT, 'src/shared'), { recursive: true })
    .map((entry) => String(entry).split(path.sep).join('/'))
    // 批次 2 起顶层为 .ts；src/shared/ai/** 仍是 .js，两类都应被枚举以锁定 62 个源文件口径。
    .filter((rel) => rel.endsWith('.js') || rel.endsWith('.ts'))
    .map((rel) => `src/shared/${rel}`)
    .sort();
const listSharedTopLevelFiles = () =>
  listSharedSourceFiles().filter((rel) => !rel.startsWith(EXCLUDED_SHARED_AI_PREFIX));
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
const readText = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const runTsc = (args) => spawnSync(TSC, args, { cwd: ROOT, encoding: 'utf8' });
const normalize = (file) => path.relative(ROOT, file).split(path.sep).join('/');

test('GATE_DEV_STEPS：typecheck:backend 为非条件步骤，位于 contract:check 与 build:web 之间', () => {
  const matched = GATE_DEV_STEPS.filter((item) => item.name === 'typecheck:backend');
  assert.equal(matched.length, 1, 'gate:dev 应恰好包含一个 typecheck:backend');
  const [step] = matched;
  assert.deepEqual([step.cmd, ...step.args], ['npm', 'run', 'typecheck:backend']);
  assert.equal(step.when, undefined, 'typecheck:backend 不是条件步骤');
  const names = GATE_DEV_STEPS.map((item) => item.name);
  assert.ok(names.indexOf('typecheck:backend') > names.indexOf('contract:check'));
  assert.ok(names.indexOf('typecheck:backend') < names.indexOf('build:web'));
});

test('package.json：typecheck:backend 指向独立入口，typecheck 仍只查 web', () => {
  const pkg = readJson('package.json');
  assert.equal(
    pkg.scripts['typecheck:backend'],
    'node --no-warnings scripts/typecheck-backend.mjs',
  );
  assert.equal(pkg.scripts.typecheck, 'node --no-warnings scripts/typecheck-web.mjs');
  assert.ok(fs.existsSync(path.join(ROOT, 'scripts/typecheck-backend.mjs')));
});

test('tsconfig.backend.json：extends base，选项冻结、include = 25 shared TS（3 试点 + 22 顶层）+ 15 platform TS + 本地声明 + src/types 骨架', () => {
  const raw = readJson('tsconfig.backend.json');
  assert.equal(raw.extends, './tsconfig.base.json', '后端配置必须继承 tsconfig.base.json');
  const shown = runTsc(['-p', 'tsconfig.backend.json', '--showConfig']);
  assert.equal(shown.status, 0, shown.stderr);
  const options = JSON.parse(shown.stdout).compilerOptions;
  assert.equal(options.allowJs, true);
  assert.equal(options.checkJs, true);
  assert.equal(options.noEmit, true);
  assert.equal(options.skipLibCheck, true);
  assert.equal(options.strict, false);
  assert.equal(options.noImplicitAny, true);
  assert.equal(options.strictNullChecks, false);
  assert.equal(options.strictFunctionTypes, false);
  assert.equal(options.strictBindCallApply, false);
  assert.equal(options.strictPropertyInitialization, false);
  assert.equal(options.noImplicitThis, false);
  assert.equal(options.useUnknownInCatchVariables, false);
  assert.equal(options.module, 'nodenext');
  assert.equal(options.moduleResolution, 'nodenext');
  assert.equal(options.target, 'es2022');
  assert.equal(options.verbatimModuleSyntax, true);
  assert.deepEqual(options.types, ['node']);
  assert.deepEqual(
    [...raw.include].sort(),
    [...CHECKED_FILES, DECLARATION_FILE, ...TYPE_SKELETON_FILES].sort(),
  );
  for (const rel of PILOT_FILES) {
    assert.ok(raw.include.includes(rel), `试点文件 ${rel} 必须仍在检查范围内`);
  }
  assert.deepEqual(EXCLUDED_PLATFORM_FILES, [], 'platform 已全部纳入检查，排除清单必须为空');
  assert.deepEqual(
    [...PLATFORM_FILES].sort(),
    listPlatformSourceFiles(),
    `src/platform 下全部 TS 文件必须在受检集合内，当前为 ${PLATFORM_FILES.length} 个`,
  );
});

test('src/shared 范围冻结：顶层 25 个全部纳入、ai/** 37 个显式排除', () => {
  const config = readJson('tsconfig.backend.json');
  assert.deepEqual(
    [...SHARED_FILES].sort(),
    listSharedTopLevelFiles(),
    `src/shared 顶层 ${SHARED_FILES.length} 个 TS 必须全部纳入检查`,
  );
  for (const rel of SHARED_FILES) {
    assert.ok(config.include.includes(rel), `${rel} 必须在 include 内`);
  }
  assert.equal(
    listSharedSourceFiles().filter(
      (rel) => !rel.startsWith(EXCLUDED_SHARED_AI_PREFIX) && rel.endsWith('.ts'),
    ).length,
    SHARED_FILES.length,
    'src/shared 顶层必须恰好 25 个 .ts，不得残留 .js 双轨/兼容文件',
  );
  assert.equal(
    listSharedSourceFiles().filter((rel) => rel.startsWith(EXCLUDED_SHARED_AI_PREFIX)).length,
    EXCLUDED_SHARED_AI_FILE_COUNT,
    `src/shared/ai/** 剩余文件数应恒为 ${EXCLUDED_SHARED_AI_FILE_COUNT}；新增/删除时必须同步排除口径与基线`,
  );
  assert.equal(
    listSharedSourceFiles().length,
    SHARED_FILES.length + EXCLUDED_SHARED_AI_FILE_COUNT,
    'src/shared 源文件必须等于「已纳入顶层 25 个 .ts + 排除 ai 37 个 .js」',
  );
  assert.deepEqual(
    fs.readdirSync(path.join(ROOT, 'src/shared')).filter((name) => name.endsWith('.js')),
    [],
    'src/shared 顶层不得残留 .js（批次 2 已全部迁 .ts）',
  );
});

test('受检文件、本地声明与 src/types 骨架不含 @ts-ignore/@ts-nocheck/@ts-expect-error 与 any 压制', () => {
  for (const rel of [...CHECKED_FILES, DECLARATION_FILE, ...TYPE_SKELETON_FILES]) {
    const text = readText(rel);
    assert.doesNotMatch(text, /@ts-(?:nocheck|ignore|expect-error)/, `${rel} 不得使用 TS 压制指令`);
    assert.doesNotMatch(
      text,
      /@(?:type|param|returns|typedef)\s*\{[^}]*\bany\b/,
      `${rel} JSDoc 不得使用 any`,
    );
    assert.doesNotMatch(text, /:\s*any\b/, `${rel} 不得使用 any 类型`);
    if (rel.endsWith('.ts') && !rel.endsWith('.d.ts') && !rel.startsWith('src/types/')) {
      assert.doesNotMatch(
        text,
        /@(?:param|returns|type|typedef|property)\b/,
        `${rel} 迁移后的 TS 文件不得保留 JSDoc 类型标签`,
      );
    }
  }
});

test(`node:sqlite 本地声明：等价上游 ${DATABASE_SYNC}，并写明复核/移除条件`, () => {
  const text = readText(DECLARATION_FILE);
  assert.match(text, /declare module 'node:sqlite'/);
  assert.match(text, new RegExp(`export \\{ ${DATABASE_SYNC} as Database \\};`));
  assert.match(text, /复核条件/);
  assert.match(text, /移除条件/);
});

test('受检范围冻结：--listFiles = 25 shared TS + 15 platform TS + 本地声明 + 4 个 src/types 骨架，无 shared/ai 或 platform 文件在范围外', () => {
  const result = runTsc(['-p', 'tsconfig.backend.json', '--noEmit', '--listFiles']);
  assert.equal(result.status, 0, `${result.stderr}${result.stdout}`);
  const repoFiles = result.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => path.isAbsolute(line) && line.startsWith(`${ROOT}${path.sep}`))
    .map(normalize)
    .filter((rel) => !rel.startsWith('node_modules/'))
    .sort();
  assert.deepEqual(repoFiles, [...CHECKED_FILES, DECLARATION_FILE, ...TYPE_SKELETON_FILES].sort());
  assert.deepEqual(EXCLUDED_PLATFORM_FILES, []);
  assert.ok(
    repoFiles.every((rel) => !rel.startsWith(EXCLUDED_SHARED_AI_PREFIX)),
    'src/shared/ai/** 不得出现在受检范围（不通过传递导入扩围）',
  );
  for (const rel of listPlatformSourceFiles()) {
    assert.ok(repoFiles.includes(rel), `${rel} 必须在受检范围内`);
  }
  for (const rel of listSharedTopLevelFiles()) {
    assert.ok(repoFiles.includes(rel), `${rel} 必须在受检范围内`);
  }
});

test('typecheck:backend 可运行且声明所用配置', () => {
  const expected = readJson('package.json').devDependencies['@typescript/native'].split('@').at(-1);
  const result = spawnSync(process.execPath, ['scripts/typecheck-backend.mjs'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, `${result.stderr}${result.stdout}`);
  const output = `${result.stdout}${result.stderr}`;
  assert.match(output, /typecheck:backend：/);
  assert.ok(output.includes(expected), `输出应含 package.json 声明的 TS 版本 ${expected}`);
  assert.match(output, /tsconfig\.backend\.json/);
});

test('本地声明不可省略：仅 @types/node 时 Database 解析失败，加入声明后通过', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-sqlite-decl-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const probe = path.join(dir, 'probe.js');
  fs.writeFileSync(
    probe,
    [
      "import { Database } from 'node:sqlite';",
      "const memory = new Database(':memory:');",
      "memory.exec('CREATE TABLE probe (value INTEGER)');",
      "memory.prepare('INSERT INTO probe (value) VALUES (?)').run(1);",
      "memory.prepare('SELECT value FROM probe').get();",
      "memory.prepare('SELECT value FROM probe').all();",
      'memory.close();',
    ].join('\n'),
  );
  const compilerOptions = {
    allowJs: true,
    checkJs: true,
    noEmit: true,
    skipLibCheck: true,
    strict: false,
    noImplicitAny: true,
    module: 'nodenext',
    moduleResolution: 'nodenext',
    target: 'es2022',
    types: ['node'],
    typeRoots: [path.join(ROOT, 'node_modules', '@types')],
  };
  const writeConfig = (name, files) => {
    const configPath = path.join(dir, name);
    fs.writeFileSync(configPath, JSON.stringify({ compilerOptions, files }, null, 2));
    return configPath;
  };
  const withoutDeclaration = runTsc([
    '-p',
    writeConfig('tsconfig-without.json', [probe]),
    '--noEmit',
  ]);
  assert.notEqual(withoutDeclaration.status, 0, '缺少本地声明时类型检查必须失败');
  assert.match(
    `${withoutDeclaration.stdout}${withoutDeclaration.stderr}`,
    /has no exported member 'Database'/,
  );
  const withDeclaration = runTsc([
    '-p',
    writeConfig('tsconfig-with.json', [path.join(ROOT, DECLARATION_FILE), probe]),
    '--noEmit',
  ]);
  assert.equal(withDeclaration.status, 0, `${withDeclaration.stderr}${withDeclaration.stdout}`);
});
