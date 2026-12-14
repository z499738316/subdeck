import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { GATE_DEV_STEPS, GATE_TEST_STEPS } from '../scripts/lib/gate-steps.ts';
import {
  BASELINE_ENV,
  BLOCKED_EXTENSIONS,
  EXEMPT_SCOPES,
  MIGRATION_BASELINE,
  PUBLIC_BASELINE,
  SCANNED_SCOPES,
  inScope,
  isBlockedExtension,
} from '../scripts/check-no-new-js.ts';

/*
 * 冻结期「禁止新增业务 JS」契约（批次 0；批次 10k 起 test/scripts/tools 纳入）：
 * scope = 仓库根（含 server.*）、src/**、web/src/**、test/**、scripts/**、tools/**，无豁免目录。
 * 判定固定使用批次 0 基线 79df9c73，不随门禁 base（含 push-to-main 的 HEAD）漂移；
 * 公开全新历史无该提交时回退到公开快照根提交 f356d681，判定口径不变。
 * 叠加文件系统扫描（含 gitignore 隐藏与符号链接），不依赖 renamed/A。
 */
const REPO = path.resolve(import.meta.dirname, '..');
const SCRIPT = path.join(REPO, 'scripts', 'check-no-new-js.ts');
const roots: string[] = [];
test.after(() => {
  for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function write(cwd: string, rel: string, content: string = 'export {};\n') {
  const file = path.join(cwd, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function makeRepo() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-no-new-js-'));
  roots.push(cwd);
  git(cwd, 'init', '-q');
  write(cwd, '.gitignore', '.tmp-*\n*.hidden.js\n');
  write(cwd, 'package.json', '{"name":"fixture","private":true}\n');
  write(cwd, 'server.js', 'export {};\n');
  write(cwd, 'eslint.config.js', 'export default [];\n');
  write(cwd, 'vitest.config.mjs', 'export default {};\n');
  write(cwd, 'src/legacy.js', 'export const legacy = true;\n');
  write(cwd, 'web/src/main.ts', 'export {};\n');
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-qm', 'base');
  return { cwd, base: git(cwd, 'rev-parse', 'HEAD') };
}

// 默认清掉环境里的门禁/基线变量：固定基线不依赖 GATE_BASE_REF。
function run(cwd: string, { baseline, gateBase }: { baseline?: string; gateBase?: string } = {}) {
  const env = { ...process.env };
  delete env.GATE_BASE_REF;
  delete env[BASELINE_ENV];
  if (baseline !== undefined) env[BASELINE_ENV] = baseline;
  if (gateBase !== undefined) env.GATE_BASE_REF = gateBase;
  const result = spawnSync(process.execPath, ['--no-warnings', SCRIPT], {
    cwd,
    encoding: 'utf8',
    env,
  });
  return { status: result.status, output: `${result.stdout || ''}${result.stderr || ''}` };
}

function expectStatus(
  cwd: string,
  baseline: string,
  status: number,
  needle?: string,
  gateBase?: string,
) {
  const result = run(cwd, { baseline, gateBase });
  assert.equal(result.status, status, result.output);
  if (needle) assert.match(result.output, new RegExp(needle));
  return result;
}

// 逐个写入被阻断的 JS 文件：rc1 且输出仓库相对路径，然后删除恢复。
function expectBlockedEach(cwd: string, baseline: string, rels: readonly string[]): void {
  for (const rel of rels) {
    write(cwd, rel);
    const result = expectStatus(cwd, baseline, 1, '新增业务 JS 源文件');
    assert.ok(result.output.includes(rel), `输出应包含 ${rel}`);
    fs.rmSync(path.join(cwd, rel));
  }
}

test('规则常量：scope/豁免/扩展名/固定基线冻结', () => {
  assert.deepEqual(SCANNED_SCOPES, [
    '<root>/*',
    'src/**',
    'web/src/**',
    'test/**',
    'scripts/**',
    'tools/**',
  ]);
  assert.deepEqual(EXEMPT_SCOPES, []);
  assert.deepEqual(BLOCKED_EXTENSIONS, ['.js', '.jsx', '.mjs', '.cjs']);
  assert.equal(BASELINE_ENV, 'GATE_JS_BASELINE_REF');
  assert.equal(MIGRATION_BASELINE, '79df9c73be8dc20ce8d52691cec3cbcac12665cd');
  assert.equal(PUBLIC_BASELINE, 'f356d681b04ff20d6147a2d31571be9e0a2de906');
  for (const ext of BLOCKED_EXTENSIONS)
    assert.equal(isBlockedExtension(`a/b${ext.toUpperCase()}`), true);
  assert.equal(isBlockedExtension('src/types/a.d.ts'), false);
  assert.equal(isBlockedExtension('src/types/a.mts'), false);
  assert.equal(isBlockedExtension('src/types/a.cts'), false);
  assert.equal(inScope('server.js'), true);
  assert.equal(inScope('eslint.config.js'), true);
  assert.equal(inScope('root-new.mjs'), true);
  assert.equal(inScope('src/deep/a.js'), true);
  assert.equal(inScope('web/src/a.js'), true);
  assert.equal(inScope('test/a.js'), true);
  assert.equal(inScope('scripts/a.mjs'), true);
  assert.equal(inScope('tools/a.mjs'), true);
  assert.equal(inScope('web/public/a.js'), false);
  assert.equal(inScope('docs/a.mjs'), false);
  assert.equal(inScope('e2e/a.mjs'), false);
  // 非扫描目录（点目录/文档/e2e/构建输出）不在 scope；内部工具目录在真实仓库扫描中同样 rc0。
  assert.equal(inScope('.internal/a.mjs'), false);
  assert.equal(inScope('coverage/a.js'), false);
  const help = spawnSync(process.execPath, ['--no-warnings', SCRIPT, '--help'], {
    cwd: REPO,
    encoding: 'utf8',
  });
  assert.equal(help.status, 0, help.stderr);
  for (const scope of ['test/**', 'scripts/**', 'tools/**'])
    assert.ok(help.stdout.includes(scope), `帮助应包含新范围 ${scope}`);
  assert.doesNotMatch(help.stdout, /豁免/);
});

test('固定基线提交存在于本地历史（CI 需 fetch-depth: 0）', () => {
  const candidates = [MIGRATION_BASELINE, PUBLIC_BASELINE];
  const found = candidates.filter(
    (ref) => spawnSync('git', ['cat-file', '-e', `${ref}^{commit}`], { cwd: REPO }).status === 0,
  );
  assert.ok(
    found.length > 0,
    '私有/公开冻结基线提交均不在本地历史中；CI 需要完整历史（fetch-depth: 0）',
  );
});

test('gate:dev 与 gate:test 必含非条件 check:no-new-js 步骤', () => {
  for (const steps of [GATE_DEV_STEPS, GATE_TEST_STEPS]) {
    const matched = steps.filter((item) => item.name === 'check:no-new-js');
    assert.equal(matched.length, 1, '每个门禁应恰好包含一个 check:no-new-js');
    assert.deepEqual([matched[0].cmd, ...matched[0].args], ['npm', 'run', 'check:no-new-js']);
    assert.equal(matched[0].when, undefined, 'check:no-new-js 不是条件步骤');
  }
  const devNames = GATE_DEV_STEPS.map((item) => item.name);
  assert.ok(devNames.indexOf('check:no-new-js') > devNames.indexOf('contract:check'));
  assert.ok(devNames.indexOf('check:no-new-js') < devNames.indexOf('typecheck:backend'));
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts['check:no-new-js'], 'node --no-warnings scripts/check-no-new-js.ts');
});

test('干净仓库：存量 JS/根配置、新增 TS 与 test/scripts/tools JS 通过', (t) => {
  const { cwd, base } = makeRepo();
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  expectStatus(cwd, base, 0, '通过');
  // 基线中已有的根配置与入口 JS 可修改，不误伤。
  write(cwd, 'eslint.config.js', 'export default [{ rules: {} }];\n');
  write(cwd, 'vitest.config.mjs', 'export default { test: {} };\n');
  write(cwd, 'server.js', 'export const entry = true;\n');
  expectStatus(cwd, base, 0, '通过');
  for (const rel of [
    'src/types/contracts.ts',
    'web/src/new.ts',
    'web/src/new.tsx',
    'src/types/table.d.ts',
    'test/new.test.ts',
    'scripts/new.ts',
    'tools/new.ts',
    'src/types/new.mts',
    'src/types/new.cts',
  ]) {
    write(cwd, rel);
  }
  expectStatus(cwd, base, 0, '通过');
});

test('负向：src/web/src/server.* 新增 .js/.jsx/.mjs/.cjs 均失败并打印相对路径', (t) => {
  const { cwd, base } = makeRepo();
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  expectBlockedEach(cwd, base, [
    'src/__probe_new.js',
    'src/__probe_new.mjs',
    'src/__probe_new.cjs',
    'src/deep/__probe_new.jsx',
    'web/src/__probe_new.js',
    'web/src/__probe_new.mjs',
    'server.probe.js',
    'server.probe.mjs',
    'server.probe.cjs',
    'server.probe.jsx',
    'src/__probe_upper.JS',
  ]);
  // 批次 10k：test/scripts/tools 不再豁免，普通/大写扩展同样拦截。
  expectBlockedEach(cwd, base, [
    'test/__probe_new.js',
    'test/__probe_new.mjs',
    'test/__probe_new.cjs',
    'test/deep/__probe_new.jsx',
    'scripts/__probe_new.js',
    'scripts/lib/__probe_new.mjs',
    'tools/__probe_new.js',
    'tools/fixture/__probe_new.mjs',
    'tools/__probe_upper.JS',
  ]);
  expectStatus(cwd, base, 0);
});

test('负向：仓库根新增 JS（含大小写与 dotfile）均失败并打印相对路径', (t) => {
  const { cwd, base } = makeRepo();
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  expectBlockedEach(cwd, base, [
    'root-probe.js',
    'root-probe.jsx',
    'root-probe.mjs',
    'root-probe.cjs',
    'RootProbe.JS',
    '.newconfig.cjs',
  ]);
  expectStatus(cwd, base, 0);
});

test('负向：符号链接与 .gitignore 隐藏的 JS（根与 src）也被文件系统扫描拦下', (t) => {
  const { cwd, base } = makeRepo();
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.symlinkSync('legacy.js', path.join(cwd, 'src', '__probe_link.js'));
  expectStatus(cwd, base, 1, '__probe_link\\.js');
  fs.rmSync(path.join(cwd, 'src', '__probe_link.js'));

  fs.symlinkSync('eslint.config.js', path.join(cwd, '__probe_root_link.js'));
  expectStatus(cwd, base, 1, '__probe_root_link\\.js');
  fs.rmSync(path.join(cwd, '__probe_root_link.js'));

  fs.appendFileSync(path.join(cwd, '.gitignore'), 'src/generated/\n');
  write(cwd, 'src/generated/hidden.js');
  expectStatus(cwd, base, 1, 'src/generated/hidden\\.js');

  write(cwd, 'root.hidden.js');
  expectStatus(cwd, base, 1, 'root\\.hidden\\.js');

  // 批次 10k：新范围的隐藏文件与被忽略目录同样由文件系统扫描发现。
  fs.appendFileSync(path.join(cwd, '.gitignore'), 'test/generated/\nscripts/generated/\n');
  write(cwd, 'test/generated/hidden.js');
  expectStatus(cwd, base, 1, 'test/generated/hidden\\.js');
  write(cwd, 'scripts/generated/hidden.mjs');
  expectStatus(cwd, base, 1, 'scripts/generated/hidden\\.mjs');
  fs.mkdirSync(path.join(cwd, 'tools'), { recursive: true });
  fs.symlinkSync('legacy.js', path.join(cwd, 'tools', '__probe_link.js'));
  expectStatus(cwd, base, 1, 'tools/__probe_link\\.js');
  fs.rmSync(path.join(cwd, 'tools', '__probe_link.js'));
});

test('rename：根配置 JS→TS 放行，JS→新路径根 JS 失败', (t) => {
  const { cwd, base } = makeRepo();
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  git(cwd, 'mv', 'eslint.config.js', 'eslint.config.ts');
  expectStatus(cwd, base, 0);
  git(cwd, 'mv', 'eslint.config.ts', 'eslint.config.js');
  expectStatus(cwd, base, 0);
  git(cwd, 'mv', 'eslint.config.js', 'eslint.config.mjs');
  expectStatus(cwd, base, 1, 'eslint\\.config\\.mjs');
});

test('rename：src 存量 JS→TS 放行，JS→新路径 JS 失败', (t) => {
  const { cwd, base } = makeRepo();
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  git(cwd, 'mv', 'src/legacy.js', 'src/legacy.ts');
  expectStatus(cwd, base, 0);
  git(cwd, 'mv', 'src/legacy.ts', 'src/legacy.js');
  git(cwd, 'mv', 'src/legacy.js', 'src/legacy-renamed.js');
  expectStatus(cwd, base, 1, 'src/legacy-renamed\\.js');
});

test('固定基线：门禁 base=HEAD（push-to-main）时新增 JS 仍被拦下', (t) => {
  const { cwd, base } = makeRepo();
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  write(cwd, 'root-committed.js');
  write(cwd, 'src/committed-new.js');
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-qm', 'add js after baseline');
  // 旧实现按 base=HEAD 判定会把这两个文件当存量而空转；固定基线必须仍报错。
  const headResult = expectStatus(cwd, base, 1, 'root-committed\\.js', 'HEAD');
  assert.ok(headResult.output.includes('src/committed-new.js'));
  // 不设 GATE_BASE_REF 时同样按固定基线判定，不依赖 merge-base/HEAD 回退。
  const noBaseResult = expectStatus(cwd, base, 1, 'root-committed\\.js');
  assert.ok(noBaseResult.output.includes('src/committed-new.js'));
});

test('fail closed：基线不可解析（无效 ref / 夹具缺少固定基线）时 exit 2', (t) => {
  const { cwd } = makeRepo();
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const invalid = run(cwd, { baseline: 'not-a-ref' });
  assert.equal(invalid.status, 2, invalid.output);
  assert.match(invalid.output, /fail closed/);

  const missing = run(cwd, {});
  assert.equal(missing.status, 2, missing.output);
  assert.match(missing.output, /冻结基线/);
  assert.match(missing.output, /fetch-depth: 0/);
});
