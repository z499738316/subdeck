import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { GATE_DEV_STEPS, GATE_TEST_STEPS } from '../scripts/lib/gate-steps.ts';
import { resolveDistDir } from '../scripts/build-backend.ts';
import { baselineCount } from './helpers/structure-baseline.ts';

/*
 * 批次 0 构建路径契约（选 B：tsc -> dist）：
 * 锁定 npm 脚本、gate 步骤、tsconfig、Docker CMD/ENV、compose 路径与忽略规则，
 * 防止后续批次静默漂移回源码直跑或漏掉 dist 隔离。
 */
const ROOT = path.resolve(import.meta.dirname, '..');
const BUILD = path.join(ROOT, 'scripts', 'build-backend.ts');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const readJson = (rel: string) => JSON.parse(read(rel));
const runtimeStage = (text: string) => text.slice(text.lastIndexOf('\nFROM ') + 1);

// 批次 10k：strict 家族 8 项统一在 tsconfig.base.json 声明（单一事实来源），
// 派生配置（backend/build/test/scripts）继承且不得重复覆盖；backend/build allowJs:false。
const TSC = path.join(ROOT, 'node_modules', '.bin', 'tsc');
const STRICT_FAMILY_KEYS: readonly string[] = [
  'strict',
  'strictNullChecks',
  'strictFunctionTypes',
  'strictBindCallApply',
  'strictPropertyInitialization',
  'noImplicitThis',
  'useUnknownInCatchVariables',
  'noImplicitAny',
];

function assertStrictFamily(
  config: { compilerOptions: Record<string, unknown> },
  label: string,
): void {
  for (const key of STRICT_FAMILY_KEYS)
    assert.equal(config.compilerOptions[key], true, `${label} compilerOptions.${key} 应为 true`);
}

function assertNoStrictOverrides(
  config: { compilerOptions: Record<string, unknown> },
  label: string,
): void {
  for (const key of STRICT_FAMILY_KEYS)
    assert.equal(key in config.compilerOptions, false, `${label} 不应重复声明 ${key}`);
}

function assertBaseStrictFamily(): void {
  assertStrictFamily(readJson('tsconfig.base.json'), 'tsconfig.base');
}

// --showConfig 有效值：四个派生配置都继承到 strict 家族 8 项且 allowJs:false。
function assertEffectiveStrictContracts(): void {
  for (const rel of [
    'tsconfig.backend.json',
    'tsconfig.build.json',
    'tsconfig.test.json',
    'tsconfig.scripts.json',
  ]) {
    const result = spawnSync(TSC, ['-p', rel, '--showConfig'], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(result.status, 0, `${rel} --showConfig: ${result.stderr}`);
    const options = JSON.parse(result.stdout).compilerOptions;
    for (const key of STRICT_FAMILY_KEYS)
      assert.equal(options[key], true, `${rel} 有效配置 ${key} 应为 true`);
    assert.equal(options.allowJs, false, `${rel} 有效配置 allowJs 应为 false`);
  }
}

// 批次 10k：build 继承 base strict、allowJs:false、无 checkJs/JS include，仍产出 dist 且保留 CLI。
function assertBuildConfigContract(): void {
  const build = readJson('tsconfig.build.json');
  assert.equal(build.extends, './tsconfig.base.json');
  assertNoStrictOverrides(build, 'tsconfig.build');
  const options = build.compilerOptions;
  assert.equal(options.allowJs, false, '批次 10k 起 build allowJs:false');
  assert.equal('checkJs' in options, false, '批次 10k 起移除 checkJs');
  assert.equal(options.noEmit, false);
  assert.equal(options.outDir, 'dist');
  assert.equal(options.rootDir, '.');
  assert.equal(options.sourceMap, true);
  assert.equal(options.inlineSources, false);
  assert.equal(options.noEmitOnError, true);
  for (const entry of ['server.ts', 'src/**/*.ts']) {
    assert.ok(build.include.includes(entry), `build include 缺少 ${entry}`);
  }
  assert.equal(build.include.includes('src/**/*.js'), false, '批次 10k 起移除 src/**/*.js include');
  for (const cli of [
    'db-migrate.ts',
    'db-backup.ts',
    'db-backup-verify.ts',
    'db-restore.ts',
    'backup-decrypt.ts',
    'migrate-2.10.2-to-3.0.ts',
  ]) {
    assert.ok(
      build.include.some((entry: string) => entry.endsWith(cli)),
      `build include 缺少 ${cli}`,
    );
  }
}

// 批次 9a/9b：typecheck:scripts 直接调用本地 tsc，配置覆盖 scripts/**/*.ts 与 tools/**/*.ts 并允许 .ts 说明符。
function assertScriptsTypecheckContract(pkgScripts: Record<string, string>): void {
  assert.equal(pkgScripts['typecheck:scripts'], 'tsc -p tsconfig.scripts.json --noEmit');
  const scriptsConfig = readJson('tsconfig.scripts.json');
  assert.equal(scriptsConfig.extends, './tsconfig.base.json');
  assert.equal(scriptsConfig.compilerOptions.noEmit, true);
  assert.equal(scriptsConfig.compilerOptions.allowImportingTsExtensions, true);
  assertBaseStrictFamily();
  assertNoStrictOverrides(scriptsConfig, 'tsconfig.scripts');
  assert.equal(scriptsConfig.compilerOptions.allowJs, false, '批次 10i 起 allowJs:false');
  assert.equal('checkJs' in scriptsConfig.compilerOptions, false, '批次 10k 起移除 checkJs');
  assert.ok(scriptsConfig.include.includes('scripts/**/*.ts'));
  assert.ok(!scriptsConfig.include.includes('scripts/**/*.js'));
  assert.ok(!scriptsConfig.include.includes('scripts/**/*.mjs'));
  assert.ok(scriptsConfig.include.includes('tools/**/*.ts'));
  assert.equal(
    scriptsConfig.include.includes('tools/**/*.mjs'),
    false,
    'tools/**/*.mjs 已删除（41/41 .ts）',
  );
}

test('npm 脚本：start 走 dist，start:src 删除，dev 为 build+dist，build:backend 独立入口', () => {
  const pkg = readJson('package.json');
  assert.equal(pkg.scripts.start, 'node --no-warnings dist/server.js');
  assert.equal(pkg.scripts['start:src'], undefined, 'start:src 已删除，不保留源码直跑');
  assert.equal(
    pkg.scripts.dev,
    'npm run build:backend && node --no-warnings dist/server.js',
    'dev 必须先 build:backend 再运行 dist/server.js（无源码 watch）',
  );
  assert.equal(pkg.scripts['build:backend'], 'node --no-warnings scripts/build-backend.ts');
  assert.ok(fs.existsSync(path.join(ROOT, 'scripts/build-backend.ts')));
  assert.equal(pkg.scripts.test, 'node --no-warnings scripts/run-backend-tests.ts');
  const runner = read('scripts/run-backend-tests.ts');
  assert.match(runner, /build-backend\.ts/, 'npm test 必须先执行 build:backend');
  assert.match(runner, /dist-register\.ts/, 'npm test 必须加载 dist loader');
});

test('唯一测试路径：e2e/ui:check 从 dist 启动，sharded 构建 backend 一次', () => {
  const playwright = read('e2e/playwright.config.ts');
  assert.match(playwright, /node --no-warnings dist\/server\.js/);
  assert.doesNotMatch(playwright, /node --no-warnings server\.js/);
  const uiCheck = read('e2e/ui-check.config.ts');
  assert.match(uiCheck, /npm run build:backend && node --no-warnings dist\/server\.js/);
  assert.doesNotMatch(uiCheck, /node --no-warnings server\.js/);
  const sharded = read('scripts/e2e-sharded.ts');
  assert.match(sharded, /\['run', 'build:backend'\]/);
  const spec = read('e2e/monitor/status-page-b4.spec.ts');
  assert.match(spec, /\.\.\/\.\.\/dist\/src\/platform\/db\.js/);
  assert.doesNotMatch(spec, /\.\.\/\.\.\/src\/platform\//);
  assert.match(read('test/helpers/b4-fixtures.ts'), /\.\.\/\.\.\/dist\/src\/platform\/crypto\.js/);
});

function fakeRoot() {
  return path.join(os.tmpdir(), `subdeck-out-guard-${process.pid}-${Date.now()}`);
}

test('build:backend --out 护栏：默认 dist、仓库内 dist 子目录与 /tmp 放行', () => {
  const root = fakeRoot();
  assert.equal(resolveDistDir([], root), path.join(root, 'dist'));
  assert.equal(resolveDistDir(['--out', 'dist'], root), path.join(root, 'dist'));
  assert.equal(resolveDistDir(['--out', 'dist/nested'], root), path.join(root, 'dist/nested'));
  assert.equal(
    resolveDistDir(['--out', '.tmp-build/dist'], root),
    path.join(root, '.tmp-build', 'dist'),
  );
  assert.equal(
    resolveDistDir(['--out', '.tmp-build/dist/nested'], root),
    path.join(root, '.tmp-build', 'dist', 'nested'),
  );
  const tmpOut = path.join(os.tmpdir(), `subdeck-out-allowed-${process.pid}-${Date.now()}`);
  assert.equal(resolveDistDir(['--out', tmpOut], root), tmpOut);
});

test('build:backend --out 护栏：拒绝空/./文件系统根/仓库根/祖先/仓库内非 dist', () => {
  const root = fakeRoot();
  const cases: Array<[string[], RegExp]> = [
    [['--out'], /--out 缺少参数值/],
    [['--out', ''], /--out 缺少参数值/],
    [['--out', '--watch'], /--out 缺少参数值/],
    [['--out', '.'], /--out 不能是仓库根目录/],
    [['--out', '..'], /--out 不能是仓库祖先目录/],
    [['--out', path.parse(root).root], /--out 不能是文件系统根目录/],
    [['--out', root], /--out 不能是仓库根目录/],
    [['--out', path.dirname(root)], /--out 不能是仓库祖先目录/],
    [['--out', 'src'], /--out 在仓库内只允许 dist/],
    [['--out', 'public'], /--out 在仓库内只允许 dist/],
    [['--out', 'dist/../src'], /--out 在仓库内只允许 dist/],
  ];
  for (const [args, needle] of cases) {
    assert.throws(() => resolveDistDir(args, root), needle, `应拒绝：${args.join(' ')}`);
  }
  const outside = path.join(path.parse(root).root, `subdeck-out-outside-${process.pid}`);
  assert.throws(() => resolveDistDir(['--out', outside], root), /--out 在仓库外只允许临时目录/);
});

test('build:backend --out 拒绝时不删除目标（spawn 实测）', (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-out-spawn-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const sentinel = path.join(repo, 'keep.txt');
  fs.writeFileSync(sentinel, 'keep');
  const cases = [
    { args: ['--out', '.'], needle: /--out 不能是仓库根目录/ },
    { args: ['--out', '..'], needle: /--out 不能是仓库祖先目录/ },
    { args: ['--out', 'src'], needle: /--out 在仓库内只允许 dist/ },
  ];
  for (const { args, needle } of cases) {
    const result = spawnSync(process.execPath, ['--no-warnings', BUILD, ...args], {
      cwd: repo,
      encoding: 'utf8',
    });
    const output = `${result.stdout || ''}${result.stderr || ''}`;
    assert.equal(result.status, 1, output);
    assert.match(output, needle);
    assert.equal(fs.readFileSync(sentinel, 'utf8'), 'keep', `目标被误删：${args.join(' ')}`);
  }
});

test('build:backend --out 放行的 /tmp 与仓库内 dist 子目录只会在后续构建步骤失败', (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-out-allow-spawn-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const outs = [
    path.join(repo, '.tmp-build', 'dist'),
    path.join(os.tmpdir(), `subdeck-out-allow-${process.pid}-${Date.now()}`),
  ];
  for (const out of outs) {
    const result = spawnSync(process.execPath, ['--no-warnings', BUILD, '--out', out], {
      cwd: repo,
      encoding: 'utf8',
    });
    const output = `${result.stdout || ''}${result.stderr || ''}`;
    assert.equal(result.status, 1, output);
    assert.match(output, /TypeScript 7\.0\.2|无法执行 tsc/);
    assert.doesNotMatch(output, /--out/);
  }
});

test('gate:dev 必含非条件 build:backend，且排在 build:web 之后、check:size 之前', () => {
  const matched = GATE_DEV_STEPS.filter((item) => item.name === 'build:backend');
  assert.equal(matched.length, 1);
  assert.deepEqual([matched[0].cmd, ...matched[0].args], ['npm', 'run', 'build:backend']);
  assert.equal(matched[0].when, undefined);
  const names = GATE_DEV_STEPS.map((item) => item.name);
  assert.ok(names.indexOf('build:backend') > names.indexOf('build:web'));
  assert.ok(names.indexOf('build:backend') < names.indexOf('check:size'));
  assert.equal(
    GATE_TEST_STEPS.some((item) => item.name === 'build:backend'),
    false,
  );
  assert.equal(
    GATE_TEST_STEPS.some((item) => item.name === 'check:no-new-js'),
    true,
  );
  // 批次 8a：typecheck:test 为 gate:dev 非条件步骤，位于 typecheck:backend 后、build:web 前；
  // gate:test 不新增独立步骤（复用 gate:dev 或全跑 gate:dev）。
  const testTypecheck = GATE_DEV_STEPS.filter((item) => item.name === 'typecheck:test');
  assert.equal(testTypecheck.length, 1, 'gate:dev 必须恰含一个 typecheck:test');
  assert.deepEqual(
    [testTypecheck[0].cmd, ...testTypecheck[0].args],
    ['npm', 'run', 'typecheck:test'],
  );
  assert.equal(testTypecheck[0].when, undefined, 'typecheck:test 不是条件步骤');
  assert.ok(names.indexOf('typecheck:test') > names.indexOf('typecheck:backend'));
  assert.ok(names.indexOf('typecheck:test') < names.indexOf('build:web'));
  assert.equal(
    GATE_TEST_STEPS.some((item) => item.name === 'typecheck:test'),
    false,
    'gate:test 不新增独立 typecheck:test 步骤',
  );
  // 批次 9a：typecheck:scripts 为非条件步骤，位于 typecheck:test 后、build:web 前；gate:test 无独立步骤。
  const scriptsTypecheck = GATE_DEV_STEPS.filter((item) => item.name === 'typecheck:scripts');
  assert.equal(scriptsTypecheck.length, 1, 'gate:dev 必须恰含一个 typecheck:scripts');
  assert.deepEqual(
    [scriptsTypecheck[0].cmd, ...scriptsTypecheck[0].args],
    ['npm', 'run', 'typecheck:scripts'],
  );
  assert.equal(scriptsTypecheck[0].when, undefined, 'typecheck:scripts 不是条件步骤');
  assert.ok(names.indexOf('typecheck:scripts') > names.indexOf('typecheck:test'));
  assert.ok(names.indexOf('typecheck:scripts') < names.indexOf('build:web'));
  assert.equal(GATE_DEV_STEPS.length, baselineCount('gateDevSteps'), 'gate:dev 步骤数');
  assert.equal(
    GATE_TEST_STEPS.some((item) => item.name === 'typecheck:scripts'),
    false,
    'gate:test 不新增独立 typecheck:scripts 步骤',
  );
});

test('tsconfig：base/build/test/scripts 存在且构建配置锁死在 dist', () => {
  for (const name of ['base', 'build', 'test', 'scripts', 'backend']) {
    assert.ok(
      fs.existsSync(path.join(ROOT, `tsconfig.${name}.json`)),
      `缺少 tsconfig.${name}.json`,
    );
  }
  const base = readJson('tsconfig.base.json').compilerOptions;
  assert.equal(base.module, 'nodenext');
  assert.equal(base.moduleResolution, 'nodenext');
  assert.equal(base.target, 'es2022');
  assert.equal(base.verbatimModuleSyntax, true);
  assertBaseStrictFamily();
  // 批次 10k：test 继承 base strict 家族，不再重复声明；allowJs:false（dist 产物走运行时 seam）。
  const testConfig = readJson('tsconfig.test.json');
  assert.equal(testConfig.extends, './tsconfig.base.json');
  assertNoStrictOverrides(testConfig, 'tsconfig.test');
  assert.equal(testConfig.compilerOptions.allowJs, false, '批次 10j 起 allowJs:false');
  assert.equal('checkJs' in testConfig.compilerOptions, false, '批次 10k 起移除 checkJs');
  assert.equal(testConfig.compilerOptions.noEmit, true);
  assert.ok(
    testConfig.include.includes('test/**/*.ts'),
    'tsconfig.test.json 必须纳入 test/**/*.ts',
  );
  assert.ok(
    testConfig.exclude.includes('dist') && testConfig.exclude.includes('web'),
    'tsconfig.test.json 必须排除 dist/web',
  );
  const pkgScripts = readJson('package.json').scripts;
  assert.equal(pkgScripts['typecheck:test'], 'node --no-warnings scripts/typecheck-test.ts');
  assert.ok(fs.existsSync(path.join(ROOT, 'scripts/typecheck-test.ts')));
  const typecheckTestScript = read('scripts/typecheck-test.ts');
  assert.match(typecheckTestScript, /tsconfig\.test\.json/);
  assert.match(typecheckTestScript, /7\.0\.2/, 'typecheck:test 必须固定本地 tsc 7.0.2');
  assertScriptsTypecheckContract(pkgScripts);
  assertBuildConfigContract();
  assertEffectiveStrictContracts();
});

test('Docker/compose：运行阶段以 dist 启动，bundle 路径指向 dist', () => {
  const dockerfile = read('Dockerfile');
  assert.match(dockerfile, /^CMD \["node", "--no-warnings", "dist\/server\.js"\]$/m);
  assert.match(
    dockerfile,
    /^ {4}SUBSTORE_BUNDLE_PATH=\/app\/dist\/substore\/sub-store\.bundle\.cjs \\$/m,
  );
  assert.doesNotMatch(runtimeStage(dockerfile), /^COPY src \.\/src$/m, '运行阶段不得再复制 src');
  assert.match(dockerfile, /AS backend$/m, 'Dockerfile 缺少 backend 构建阶段');
  const compose = read('docker-compose.yml');
  assert.match(compose, /SUBSTORE_BUNDLE_PATH: \/app\/dist\/substore\/sub-store\.bundle\.cjs/);
});

test('dist 隔离：gitignore / prettierignore / dockerignore / eslint 均排除 dist', () => {
  assert.match(read('.gitignore'), /^\/dist\/$/m);
  assert.match(read('.gitignore'), /^\*\.tsbuildinfo$/m);
  assert.match(read('.prettierignore'), /^dist\/$/m);
  assert.match(read('.prettierignore'), /^\*\.tsbuildinfo$/m);
  assert.match(read('.dockerignore'), /^dist$/m);
  assert.match(read('.dockerignore'), /^\*\.tsbuildinfo$/m);
  assert.match(read('eslint.config.js'), /'dist\/\*\*'/);
  assert.match(read('eslint.config.js'), /\*\*\/\*\.tsbuildinfo/);
});

test('文档登记构建/启动方式（architecture 为唯一事实来源）', () => {
  assert.match(read('docs/architecture.md'), /npm run build:backend/);
  assert.match(read('docs/architecture.md'), /dist\/server\.js/);
  assert.match(read('docs/coding-standards.md'), /冻结/);
  assert.match(read('docs/coding-standards.md'), /新增.*\.ts/);
  assert.match(read('AGENTS.md'), /build:backend/);
});
