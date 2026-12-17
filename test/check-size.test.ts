import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const SCRIPT = path.join(import.meta.dirname, '..', 'scripts', 'check-size.ts');

type SizeEntry = {
  maxLines?: number;
  baseLines?: number;
  task?: string;
  reason?: string;
  skip?: boolean;
  functions?: Record<string, SizeEntry>;
};
type ExemptFiles = Record<string, SizeEntry>;

function git(cwd: string, args: string[]): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

function fillLines(count: number, makeLine: (i: number) => string): string {
  const lines = [];
  for (let i = 0; i < count; i += 1) lines.push(makeLine(i));
  return `${lines.join('\n')}\n`;
}

function codeLines(count: number): string {
  return fillLines(count, (i) => `const value${i} = ${i};`);
}

function tsxLines(count: number): string {
  return fillLines(count, (i) => `const value${i}: number = ${i};`);
}

function tsFunctionSource(name: string, bodyLines: number): string {
  return `export function ${name}(): void {\n${codeLines(bodyLines)}}\n`;
}

function cssLines(count: number): string {
  return fillLines(count, (i) => `.c${i} { color: #000; }`);
}

function functionSource(name: string, bodyLines: number): string {
  return `export function ${name}() {\n${codeLines(bodyLines)}}\n`;
}

function write(dir: string, rel: string, content: string): void {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function setupRepo(files: Record<string, string> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-size-'));
  git(dir, ['init', '-q']);
  git(dir, ['config', 'user.email', 'size@test.invalid']);
  git(dir, ['config', 'user.name', 'size']);
  for (const [rel, content] of Object.entries(files)) write(dir, rel, content);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '--allow-empty', '-m', 'base']);
  const base = git(dir, ['rev-parse', 'HEAD']).trim();
  return { dir, base };
}

function cleanup(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

function runSize(
  dir: string,
  base: string,
  args: string[] = [],
  extraEnv: Record<string, string> = {},
) {
  const env: Record<string, string | undefined> = {
    ...process.env,
    GATE_BASE_REF: base,
    ...extraEnv,
  };
  if (!('SIZE_EXEMPT_TASK' in extraEnv)) delete env.SIZE_EXEMPT_TASK;
  const result = spawnSync(process.execPath, ['--no-warnings', SCRIPT, ...args], {
    cwd: dir,
    encoding: 'utf8',
    env,
  });
  return {
    status: result.status,
    output: `${result.stdout || ''}${result.stderr || ''}`,
  };
}

function expectSize(
  dir: string,
  base: string,
  status: number,
  needle?: string,
  env: Record<string, string> = {},
) {
  const result = runSize(dir, base, [], env);
  assert.equal(result.status, status, result.output);
  if (needle) assert.ok(result.output.includes(needle), `缺少输出：${needle}\n${result.output}`);
  return result;
}

test('新后端文件 400 行通过、401 行失败', (t) => {
  const { dir, base } = setupRepo();
  t.after(() => cleanup(dir));
  write(dir, 'src/new-module.js', codeLines(400));
  expectSize(dir, base, 0);
  write(dir, 'src/new-module.js', codeLines(401));
  expectSize(dir, base, 1, 'file-lines 401 > 400');
});

test('新前端页面/组件/CSS 超限失败', (t) => {
  const { dir, base } = setupRepo();
  t.after(() => cleanup(dir));
  const cases = [
    { rel: 'web/src/pages/demo/big-page.tsx', cap: 400, type: tsxLines },
    { rel: 'web/src/components/demo/big-card.tsx', cap: 300, type: tsxLines },
    { rel: 'web/src/lib/big-lib.ts', cap: 400, type: codeLines },
    { rel: 'web/src/styles/big.css', cap: 800, type: cssLines },
  ];
  for (const item of cases) {
    write(dir, item.rel, item.type(item.cap));
    expectSize(dir, base, 0);
    write(dir, item.rel, item.type(item.cap + 1));
    expectSize(dir, base, 1, `> ${item.cap}`);
    fs.rmSync(path.join(dir, item.rel));
  }
});

test('新函数 60/61 行（含 render 命名）', (t) => {
  const { dir, base } = setupRepo();
  t.after(() => cleanup(dir));
  write(dir, 'src/functions.js', functionSource('smallFn', 58));
  expectSize(dir, base, 0);
  write(dir, 'src/functions.js', functionSource('smallFn', 59));
  expectSize(dir, base, 1, 'smallFn 61 > 60');
  write(dir, 'src/functions.js', functionSource('renderPanel', 58));
  expectSize(dir, base, 0);
  write(dir, 'src/functions.js', functionSource('renderPanel', 59));
  expectSize(dir, base, 1, 'renderPanel 61 > 60');
});

test('TS/TSX 函数同样按 60 行判定', (t) => {
  const { dir, base } = setupRepo();
  t.after(() => cleanup(dir));
  write(dir, 'web/src/lib/functions.ts', tsFunctionSource('smallFn', 58));
  expectSize(dir, base, 0);
  write(dir, 'web/src/lib/functions.ts', tsFunctionSource('smallFn', 59));
  expectSize(dir, base, 1, 'smallFn 61 > 60');
  write(dir, 'web/src/pages/demo/render.tsx', tsFunctionSource('renderPanel', 58));
  write(dir, 'web/src/lib/functions.ts', tsFunctionSource('smallFn', 58));
  expectSize(dir, base, 0);
  write(dir, 'web/src/pages/demo/render.tsx', tsFunctionSource('renderPanel', 59));
  expectSize(dir, base, 1, 'renderPanel 61 > 60');
});

test('TSX 大驼峰组件与普通 helper 同按 60 行', (t) => {
  const { dir, base } = setupRepo();
  t.after(() => cleanup(dir));
  write(dir, 'web/src/components/demo/panel.tsx', tsFunctionSource('Panel', 58));
  expectSize(dir, base, 0);
  write(dir, 'web/src/components/demo/panel.tsx', tsFunctionSource('Panel', 59));
  expectSize(dir, base, 1, 'Panel 61 > 60');
  fs.rmSync(path.join(dir, 'web/src/components/demo/panel.tsx'));
  write(dir, 'web/src/components/demo/helper.tsx', tsFunctionSource('buildOptions', 59));
  expectSize(dir, base, 1, 'buildOptions 61 > 60');
});

test('存量已超限函数可以修短、不得变长', (t) => {
  const { dir, base } = setupRepo({ 'src/legacy-fn.js': functionSource('legacyFn', 68) });
  t.after(() => cleanup(dir));
  const edited = functionSource('legacyFn', 68).replace('const value0 = 0;', 'const value0 = 7;');
  write(dir, 'src/legacy-fn.js', edited);
  expectSize(dir, base, 0);
  write(dir, 'src/legacy-fn.js', functionSource('legacyFn', 69));
  expectSize(dir, base, 1, 'legacyFn 71 > 60');
});

test('存量 >1000 行文件只得变短或等长', (t) => {
  const { dir, base } = setupRepo({ 'src/legacy.js': codeLines(1001) });
  t.after(() => cleanup(dir));
  const edited = codeLines(1001).replace('const value0 = 0;', 'const value0 = 999;');
  write(dir, 'src/legacy.js', edited);
  expectSize(dir, base, 0);
  write(dir, 'src/legacy.js', codeLines(1002));
  expectSize(dir, base, 1, '>1000 行存量文件不得增长');
});

test('存量 500 行后端文件增长到 600 通过、601 失败', (t) => {
  const { dir, base } = setupRepo({ 'src/medium.js': codeLines(500) });
  t.after(() => cleanup(dir));
  write(dir, 'src/medium.js', codeLines(600));
  expectSize(dir, base, 0);
  write(dir, 'src/medium.js', codeLines(601));
  expectSize(dir, base, 1, '阈值跨越');
});

test('测试文件行数不设上限', (t) => {
  const { dir, base } = setupRepo();
  t.after(() => cleanup(dir));
  write(dir, 'test/huge.test.js', codeLines(1200));
  expectSize(dir, base, 0);
});

test('test/**/*.mjs 与 test/*.js 同归 test 类：不限文件行数、函数仍 60 行', (t) => {
  const { dir, base } = setupRepo();
  t.after(() => cleanup(dir));
  write(dir, 'test/helpers/huge.mjs', codeLines(1200));
  write(dir, 'test/nested/huge.mjs', codeLines(1200));
  expectSize(dir, base, 0);
  // 函数上限不变：functionSource(name, N) 产出 N + 2 行，58/59 → 物理 60/61 行。
  write(dir, 'test/helpers/fn.mjs', functionSource('smallFn', 58));
  expectSize(dir, base, 0);
  write(dir, 'test/helpers/fn.mjs', functionSource('smallFn', 59));
  expectSize(dir, base, 1, 'smallFn 61 > 60');
});

test('mjs/根 src 分类矩阵：仅 test/**/*.mjs 归 test，其余阈值不放宽', (t) => {
  const { dir, base } = setupRepo();
  t.after(() => cleanup(dir));
  const cases = [
    { rel: 'scripts/tool.mjs', lines: 601, needle: 'file-lines 601 > 400' },
    { rel: 'root-script.mjs', lines: 401, needle: 'file-lines 401 > 400' },
    { rel: 'test2/tool.mjs', lines: 401, needle: 'file-lines 401 > 400' },
    { rel: 'tools/pipeline.mjs', lines: 1601, needle: 'file-lines 1601 > 1600' },
    { rel: 'src/module.js', lines: 401, needle: 'file-lines 401 > 400' },
  ];
  for (const item of cases) {
    write(dir, item.rel, codeLines(item.lines));
    expectSize(dir, base, 1, item.needle);
    fs.rmSync(path.join(dir, item.rel));
  }
});

test('批次 0：src/**/*.ts 归 backend（401 行/61 行函数失败），test/**/*.ts 归 test（不限行数）', (t) => {
  const { dir, base } = setupRepo();
  t.after(() => cleanup(dir));
  write(dir, 'src/module.ts', codeLines(400));
  expectSize(dir, base, 0);
  write(dir, 'src/module.ts', codeLines(401));
  expectSize(dir, base, 1, 'src/module.ts:1 file-lines 401 > 400');
  fs.rmSync(path.join(dir, 'src/module.ts'));
  write(dir, 'src/fn.ts', tsFunctionSource('smallFn', 58));
  expectSize(dir, base, 0);
  write(dir, 'src/fn.ts', tsFunctionSource('smallFn', 59));
  expectSize(dir, base, 1, 'smallFn 61 > 60');
  fs.rmSync(path.join(dir, 'src/fn.ts'));
  write(dir, 'test/huge.test.ts', codeLines(1200));
  expectSize(dir, base, 0);
  write(dir, 'test/huge.test.ts', tsFunctionSource('bigFn', 59));
  expectSize(dir, base, 1, 'bigFn 61 > 60');
});

test('生成目录与构建产物不参与规模检查，但非根目录同名路径不再按路径段排除', (t) => {
  const { dir, base } = setupRepo();
  t.after(() => cleanup(dir));
  write(dir, 'data/generated.js', codeLines(1200));
  write(dir, 'substore/vendor.js', codeLines(1200));
  write(dir, 'dist/server.js', codeLines(1200));
  write(dir, 'coverage/report.js', codeLines(1200));
  write(dir, 'x.tsbuildinfo', codeLines(1200));
  write(dir, 'public/js/app.min.js', codeLines(1200));
  write(dir, 'public/js/legacy-page.js', codeLines(1200));
  write(dir, 'public/css/legacy.css', cssLines(1200));
  expectSize(dir, base, 0, '规模检查：0 个文件');
  write(dir, 'src/data/generated.js', codeLines(401));
  expectSize(dir, base, 1, 'src/data/generated.js:1 file-lines 401 > 400');
});

// 新增 skip 条目须带当前任务短码（S3-6c 防放大），此处以覆盖变量提供。
const SKIP_ENV = { SIZE_EXEMPT_TASK: 'S3-6c' };

test('新增文件写进 size-exempt 仍必须被检查并阻断', (t) => {
  const { dir, base } = setupRepo();
  t.after(() => cleanup(dir));
  write(
    dir,
    '.quality/size-exempt.json',
    `${JSON.stringify({ version: 1, files: { 'src/legacy-tool.js': { skip: true, task: 'S3-6c', reason: 'test' } } }, null, 2)}\n`,
  );
  write(dir, 'src/legacy-tool.js', codeLines(800));
  const result = expectSize(dir, base, 1, 'file-lines 800 > 400', SKIP_ENV);
  assert.ok(
    result.output.includes('忽略豁免（新增文件不得豁免）：src/legacy-tool.js'),
    result.output,
  );
});

test('存量文件可以显式豁免，移除豁免后恢复判定', (t) => {
  const { dir, base } = setupRepo({ 'src/medium.js': codeLines(500) });
  t.after(() => cleanup(dir));
  write(
    dir,
    '.quality/size-exempt.json',
    `${JSON.stringify({ version: 1, files: { 'src/medium.js': { skip: true, task: 'S3-6c', reason: 'test' } } }, null, 2)}\n`,
  );
  write(dir, 'src/medium.js', codeLines(601));
  expectSize(dir, base, 0, undefined, SKIP_ENV);
  fs.rmSync(path.join(dir, '.quality/size-exempt.json'));
  expectSize(dir, base, 1, '阈值跨越');
});

function exemptJson(files: ExemptFiles): string {
  return `${JSON.stringify({ version: 1, files }, null, 2)}\n`;
}

function writeExempt(dir: string, files: ExemptFiles): void {
  write(dir, '.quality/size-exempt.json', exemptJson(files));
}

// 豁免语义用例：条目随 base 提交，避免触发 S3-6c 的“新增/放大须带当前任务短码”校验。
function setupExemptRepo(files: Record<string, string>, exempt: ExemptFiles) {
  return setupRepo({ ...files, '.quality/size-exempt.json': exemptJson(exempt) });
}

test('maxLines 豁免：未超上限通过、超过上限失败', (t) => {
  const { dir, base } = setupExemptRepo(
    { 'src/legacy.js': codeLines(1001) },
    {
      'src/legacy.js': { maxLines: 1003, baseLines: 1001, task: 't', reason: 't' },
    },
  );
  t.after(() => cleanup(dir));
  write(dir, 'src/legacy.js', codeLines(1003));
  expectSize(dir, base, 0);
  write(dir, 'src/legacy.js', codeLines(1004));
  expectSize(dir, base, 1, 'file-lines 1004 > maxLines 1003（豁免上限）');
});

test('maxLines 豁免不放宽函数规模：存量超长函数变长仍失败', (t) => {
  const legacy = `${codeLines(1000)}${functionSource('legacyFn', 68)}`;
  const { dir, base } = setupExemptRepo(
    { 'src/legacy.js': legacy },
    {
      'src/legacy.js': { maxLines: 2000, baseLines: 1070, task: 't', reason: 't' },
    },
  );
  t.after(() => cleanup(dir));
  write(dir, 'src/legacy.js', `${codeLines(1000)}${functionSource('legacyFn', 69)}`);
  expectSize(dir, base, 1, 'legacyFn 71 > 60（存量 70 行）');
});

test('函数级 maxLines 豁免：存量超长函数不超上限通过、超过上限失败', (t) => {
  const { dir, base } = setupExemptRepo(
    { 'src/legacy-fn.js': functionSource('legacyFn', 68) },
    {
      'src/legacy-fn.js': {
        task: 't',
        reason: 't',
        functions: { 'legacyFn#0': { maxLines: 72, baseLines: 70, reason: 't' } },
      },
    },
  );
  t.after(() => cleanup(dir));
  write(dir, 'src/legacy-fn.js', functionSource('legacyFn', 70));
  expectSize(dir, base, 0);
  write(dir, 'src/legacy-fn.js', functionSource('legacyFn', 71));
  expectSize(dir, base, 1, 'legacyFn 73 > maxLines 72（legacyFn#0 豁免上限）');
});

test('函数级豁免只认登记的 key，不放宽同文件其他函数和新增函数', (t) => {
  const legacy = `${functionSource('legacyFn', 68)}${functionSource('otherFn', 68)}`;
  const { dir, base } = setupExemptRepo(
    { 'src/legacy-fn.js': legacy },
    {
      'src/legacy-fn.js': {
        task: 't',
        reason: 't',
        functions: {
          'legacyFn#0': { maxLines: 90, baseLines: 70, reason: 't' },
          'brandNew#0': { maxLines: 90, baseLines: 0, reason: 't' },
        },
      },
    },
  );
  t.after(() => cleanup(dir));
  write(
    dir,
    'src/legacy-fn.js',
    `${functionSource('legacyFn', 68)}${functionSource('otherFn', 69)}`,
  );
  expectSize(dir, base, 1, 'otherFn 71 > 60（存量 70 行）');
  write(dir, 'src/legacy-fn.js', `${legacy}${functionSource('brandNew', 62)}`);
  expectSize(dir, base, 1, 'brandNew 64 > 60（新增函数）');
});

test('函数级豁免对新增文件无效', (t) => {
  const { dir, base } = setupExemptRepo(
    {},
    {
      'src/fresh.js': { functions: { 'freshFn#0': { maxLines: 90, baseLines: 0, reason: 't' } } },
    },
  );
  t.after(() => cleanup(dir));
  write(dir, 'src/fresh.js', functionSource('freshFn', 62));
  const result = expectSize(dir, base, 1, 'freshFn 64 > 60（新文件函数上限）');
  assert.ok(result.output.includes('忽略豁免（新增文件不得豁免）：src/fresh.js'), result.output);
});

test('maxLines 豁免对新增文件无效', (t) => {
  const { dir, base } = setupExemptRepo(
    {},
    { 'src/fresh.js': { maxLines: 2000, baseLines: 0, task: 't', reason: 't' } },
  );
  t.after(() => cleanup(dir));
  write(dir, 'src/fresh.js', codeLines(1200));
  const result = expectSize(dir, base, 1, 'file-lines 1200 > 400（新文件上限）');
  assert.ok(result.output.includes('忽略豁免（新增文件不得豁免）：src/fresh.js'), result.output);
});

test('tooling 分类使用独立的新文件 1600 行与函数 60 行上限', (t) => {
  const { dir, base } = setupRepo();
  t.after(() => cleanup(dir));
  write(dir, 'tools/pipeline-large.mjs', codeLines(1600));
  expectSize(dir, base, 0);
  write(dir, 'tools/pipeline-large.mjs', codeLines(1601));
  expectSize(dir, base, 1, 'file-lines 1601 > 1600');
  // functionSource(name, N) 产出 N + 2 行（声明 + 闭合），58/59 → 物理 60/61 行。
  write(dir, 'tools/pipeline-large.mjs', functionSource('validateRequest', 58));
  expectSize(dir, base, 0);
  write(dir, 'tools/pipeline-large.mjs', functionSource('validateRequest', 59));
  expectSize(dir, base, 1, 'validateRequest 61 > 60');
});

test('无变更文件与非法 base 的退出码', (t) => {
  const { dir, base } = setupRepo();
  t.after(() => cleanup(dir));
  expectSize(dir, base, 0, '无变更文件');
  const invalid = runSize(dir, 'deadbeef');
  assert.equal(invalid.status, 2, invalid.output);
});

test('check:size:all 全仓只读检查：违规非零阻断、干净仓通过', (t) => {
  const { dir, base } = setupRepo();
  t.after(() => cleanup(dir));
  write(dir, 'src/ok.js', codeLines(100));
  const clean = runSize(dir, base, ['--all']);
  assert.equal(clean.status, 0, clean.output);
  assert.ok(clean.output.includes('0 个失败'), clean.output);
  write(dir, 'src/too-big.js', codeLines(401));
  const cleanDefault = expectSize(dir, base, 1, 'file-lines 401 > 400');
  assert.ok(cleanDefault.output.includes('1 个失败'), cleanDefault.output);
  const all = runSize(dir, base, ['--all']);
  assert.equal(all.status, 1, all.output);
  assert.ok(all.output.includes('file-lines 401 > 400'), all.output);
  assert.ok(all.output.includes('违规同样阻断'), all.output);
});

test('check:size:all 遵守豁免与排除路径（只读）', (t) => {
  const { dir, base } = setupExemptRepo(
    { 'src/legacy.js': codeLines(1001) },
    { 'src/legacy.js': { maxLines: 1003, baseLines: 1001, task: 't', reason: 't' } },
  );
  t.after(() => cleanup(dir));
  write(dir, 'src/legacy.js', codeLines(1004));
  const over = runSize(dir, base, ['--all']);
  assert.equal(over.status, 1, over.output);
  assert.ok(over.output.includes('file-lines 1004 > maxLines 1003'), over.output);
  write(dir, 'src/legacy.js', codeLines(1003));
  write(dir, 'public/js/big.js', codeLines(1200));
  write(dir, 'dist/server.js', codeLines(1200));
  write(dir, 'test/huge.test.ts', codeLines(1200));
  write(dir, 'web/src/lib/contracts/generated.ts', codeLines(1200));
  write(dir, 'node_modules/pkg/index.js', codeLines(1200));
  const ok = runSize(dir, base, ['--all']);
  assert.equal(ok.status, 0, ok.output);
  assert.equal(fs.readFileSync(path.join(dir, 'src/legacy.js'), 'utf8'), codeLines(1003));
});

// ---- S3-6c：size-exempt 防放大（只减不增；新增/放大须带当前任务短码且等于实际行数） ----

const LEGACY_EXEMPT: SizeEntry = { maxLines: 1010, baseLines: 1001, task: 'S3-6b2', reason: 't' };

function legacyRepo(exempt: ExemptFiles = { 'src/legacy.js': LEGACY_EXEMPT }) {
  return setupExemptRepo({ 'src/legacy.js': codeLines(1001) }, exempt);
}

function expectGuard(
  dir: string,
  base: string,
  env: Record<string, string>,
  status: number,
  needle?: string,
) {
  const result = runSize(dir, base, [], env);
  assert.equal(result.status, status, result.output);
  if (needle) assert.ok(result.output.includes(needle), `缺少输出：${needle}\n${result.output}`);
  return result;
}

function writePipeline(dir: string, state: Record<string, unknown>): void {
  write(dir, '.tooling/pipeline/current', 'demo-task\n');
  write(dir, '.tooling/pipeline/demo-task/state.json', `${JSON.stringify(state)}\n`);
}

test('size-exempt 减少或删除条目通过（无当前任务也通过）', (t) => {
  const { dir, base } = legacyRepo();
  t.after(() => cleanup(dir));
  writeExempt(dir, { 'src/legacy.js': { ...LEGACY_EXEMPT, maxLines: 1005 } });
  expectGuard(dir, base, {}, 0);
  writeExempt(dir, {});
  expectGuard(dir, base, {}, 0);
});

test('size-exempt 放大且 task 非当前任务失败，输出旧值与新值', (t) => {
  const { dir, base } = legacyRepo();
  t.after(() => cleanup(dir));
  writeExempt(dir, { 'src/legacy.js': { ...LEGACY_EXEMPT, maxLines: 1020 } });
  const env = { SIZE_EXEMPT_TASK: 'S3-6c' };
  const result = expectGuard(dir, base, env, 1, 'src/legacy.js maxLines（1010 → 1020）');
  assert.ok(result.output.includes('task "S3-6b2" 不等于当前任务短码 "S3-6c"'), result.output);
});

test('size-exempt 放大带当前任务但 maxLines 不等于实际行数失败；精确等于才通过', (t) => {
  const { dir, base } = setupExemptRepo(
    { 'src/legacy.js': codeLines(1001) },
    { 'src/legacy.js': { ...LEGACY_EXEMPT, maxLines: 1002 } },
  );
  t.after(() => cleanup(dir));
  const env = { SIZE_EXEMPT_TASK: 'S3-6c' };
  write(dir, 'src/legacy.js', codeLines(1003));
  writeExempt(dir, { 'src/legacy.js': { ...LEGACY_EXEMPT, maxLines: 1009, task: 'S3-6c' } });
  expectGuard(dir, base, env, 1, 'maxLines 必须等于实际行数 1003');
  writeExempt(dir, { 'src/legacy.js': { ...LEGACY_EXEMPT, maxLines: 1003, task: 'S3-6c' } });
  expectGuard(dir, base, env, 0);
});

test('size-exempt task 只认精确短码：完整流水线 id、大小写不同都失败', (t) => {
  const { dir, base } = legacyRepo({});
  t.after(() => cleanup(dir));
  const env = { SIZE_EXEMPT_TASK: 'S3-6c' };
  for (const task of ['20261116072814-s3-6c-依赖方向修正-分层检查门禁', 's3-6c', 'S3-6']) {
    writeExempt(dir, { 'src/legacy.js': { ...LEGACY_EXEMPT, maxLines: 1001, task } });
    expectGuard(dir, base, env, 1, `task "${task}" 不等于当前任务短码 "S3-6c"`);
  }
});

test('size-exempt 函数级 maxLines 放大或新增同样受约束', (t) => {
  const exempt: ExemptFiles = {
    'src/legacy-fn.js': {
      task: 'S3-6b2',
      reason: 't',
      functions: { 'legacyFn#0': { maxLines: 72, baseLines: 70, reason: 't' } },
    },
  };
  const { dir, base } = setupExemptRepo(
    { 'src/legacy-fn.js': functionSource('legacyFn', 68) },
    exempt,
  );
  t.after(() => cleanup(dir));
  const env = { SIZE_EXEMPT_TASK: 'S3-6c' };
  const grown = structuredClone(exempt);
  const grownEntry = grown['src/legacy-fn.js'];
  assert.ok(grownEntry, 'exempt 条目必须存在');
  const grownFunctions = grownEntry.functions;
  assert.ok(grownFunctions, '函数级条目必须存在');
  const grownFn = grownFunctions['legacyFn#0'];
  assert.ok(grownFn, '函数条目必须存在');
  grownFn.maxLines = 80;
  writeExempt(dir, grown);
  expectGuard(dir, base, env, 1, 'functions["legacyFn#0"].maxLines（72 → 80）');
  // 函数级 task 优先于文件级；带当前任务且等于实际函数行数（70）时通过。
  grownFunctions['legacyFn#0'] = { maxLines: 70, task: 'S3-6c', reason: 't' };
  writeExempt(dir, grown);
  expectGuard(dir, base, env, 0);
});

test('size-exempt 新增远大于实际行数的条目失败', (t) => {
  const { dir, base } = legacyRepo();
  t.after(() => cleanup(dir));
  writeExempt(dir, {
    'src/legacy.js': LEGACY_EXEMPT,
    'src/other.js': { maxLines: 5000, baseLines: 1, task: 'S3-6c', reason: 't' },
  });
  expectGuard(dir, base, { SIZE_EXEMPT_TASK: 'S3-6c' }, 1, 'src/other.js maxLines（新增 5000）');
});

test('size-exempt 当前任务短码：覆盖变量优先于 active 任务 title 首段', (t) => {
  const { dir, base } = legacyRepo({});
  t.after(() => cleanup(dir));
  writePipeline(dir, { status: 'active', title: 'S3-6c 依赖方向修正 + 分层检查门禁' });
  const entry = { ...LEGACY_EXEMPT, maxLines: 1001 };
  writeExempt(dir, { 'src/legacy.js': { ...entry, task: 'S3-6c' } });
  expectGuard(dir, base, {}, 0);
  expectGuard(dir, base, { SIZE_EXEMPT_TASK: 'S3-6x' }, 1, '不等于当前任务短码 "S3-6x"');
  writeExempt(dir, { 'src/legacy.js': { ...entry, task: 'S3-6x' } });
  expectGuard(dir, base, { SIZE_EXEMPT_TASK: 'S3-6x' }, 0);
});

test('size-exempt 无当前任务（无 current / 非 active / title 为空）时新增放大一律失败', (t) => {
  const { dir, base } = legacyRepo({});
  t.after(() => cleanup(dir));
  writeExempt(dir, { 'src/legacy.js': { ...LEGACY_EXEMPT, maxLines: 1001, task: 'S3-6c' } });
  const needle = '无当前任务短码';
  expectGuard(dir, base, {}, 1, 'SIZE_EXEMPT_TASK=<任务短码>');
  writePipeline(dir, { status: 'done', title: 'S3-6c 依赖方向修正' });
  expectGuard(dir, base, {}, 1, needle);
  writePipeline(dir, { status: 'active', title: '  ' });
  expectGuard(dir, base, {}, 1, needle);
  writePipeline(dir, { status: 'active', title: 'S3-6c 依赖方向修正' });
  expectGuard(dir, base, {}, 0);
});

test('size-exempt base 无该文件时所有条目按新增处理', (t) => {
  const { dir, base } = setupRepo({ 'src/legacy.js': codeLines(1001) });
  t.after(() => cleanup(dir));
  writeExempt(dir, { 'src/legacy.js': { ...LEGACY_EXEMPT, maxLines: 1001 } });
  expectGuard(dir, base, { SIZE_EXEMPT_TASK: 'S3-6c' }, 1, 'src/legacy.js maxLines（新增 1001）');
  writeExempt(dir, { 'src/legacy.js': { ...LEGACY_EXEMPT, maxLines: 1001, task: 'S3-6c' } });
  expectGuard(dir, base, { SIZE_EXEMPT_TASK: 'S3-6c' }, 0);
});

test('size-exempt 新增 skip 条目不带当前任务短码失败；带正确短码通过', (t) => {
  const { dir, base } = legacyRepo();
  t.after(() => cleanup(dir));
  const env = { SIZE_EXEMPT_TASK: 'S3-6c' };
  const skipEntry = { skip: true, reason: 't' };
  writeExempt(dir, { 'src/legacy.js': LEGACY_EXEMPT, 'src/other.js': skipEntry });
  const result = expectGuard(dir, base, env, 1, 'src/other.js skip:true（新增整文件豁免）');
  assert.ok(result.output.includes('task "" 不等于当前任务短码 "S3-6c"'), result.output);
  writeExempt(dir, {
    'src/legacy.js': LEGACY_EXEMPT,
    'src/other.js': { ...skipEntry, task: 'S3-6x' },
  });
  expectGuard(dir, base, env, 1, 'task "S3-6x" 不等于当前任务短码 "S3-6c"');
  writeExempt(dir, {
    'src/legacy.js': LEGACY_EXEMPT,
    'src/other.js': { ...skipEntry, task: 'S3-6c' },
  });
  expectGuard(dir, base, env, 0);
  writeExempt(dir, {
    'src/legacy.js': LEGACY_EXEMPT,
    'src/other.js': { ...skipEntry, task: 'S3-6c' },
  });
  expectGuard(dir, base, {}, 1, '无当前任务短码');
});

test('size-exempt 已有条目改为 skip 不带当前短码失败；带正确短码通过', (t) => {
  const { dir, base } = legacyRepo();
  t.after(() => cleanup(dir));
  const env = { SIZE_EXEMPT_TASK: 'S3-6c' };
  writeExempt(dir, { 'src/legacy.js': { ...LEGACY_EXEMPT, skip: true } });
  const needle = 'src/legacy.js skip:true（新增整文件豁免，原 maxLines 1010）';
  const result = expectGuard(dir, base, env, 1, needle);
  assert.ok(result.output.includes('task "S3-6b2" 不等于当前任务短码 "S3-6c"'), result.output);
  writeExempt(dir, { 'src/legacy.js': { skip: true, reason: 't' } });
  expectGuard(dir, base, env, 1, 'task "" 不等于当前任务短码 "S3-6c"');
  writeExempt(dir, { 'src/legacy.js': { ...LEGACY_EXEMPT, skip: true, task: 'S3-6c' } });
  expectGuard(dir, base, env, 0);
});

test('size-exempt 删除 skip 条目或去掉 skip 标记通过（无当前任务也通过）', (t) => {
  const skipped = { 'src/legacy.js': { ...LEGACY_EXEMPT, skip: true } };
  const { dir, base } = legacyRepo(skipped);
  t.after(() => cleanup(dir));
  expectGuard(dir, base, {}, 0);
  writeExempt(dir, { 'src/legacy.js': LEGACY_EXEMPT });
  expectGuard(dir, base, {}, 0);
  writeExempt(dir, {});
  expectGuard(dir, base, {}, 0);
});

test('size-exempt 拿不到 base 时失败关闭：非 git 目录、GATE_BASE_REF 无效', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-size-nogit-'));
  t.after(() => cleanup(dir));
  writeExempt(dir, { 'src/legacy.js': LEGACY_EXEMPT });
  const noGit = runSize(dir, '');
  assert.equal(noGit.status, 2, noGit.output);
  assert.ok(noGit.output.includes('不是 git 仓库'), noGit.output);
  const repo = legacyRepo();
  t.after(() => cleanup(repo.dir));
  const invalid = runSize(repo.dir, 'no-such-ref-s36c');
  assert.equal(invalid.status, 2, invalid.output);
  assert.ok(invalid.output.includes('GATE_BASE_REF 无效：no-such-ref-s36c'), invalid.output);
});

// ---- S4-25 第 0 步：rename 归属按存量判定（--find-renames=90% 显式阈值，01 §5 裁决方案 1） ----
// rename 映射内的新路径按存量判定（baseSource/baseLines 读旧路径）；未搬移/非 rename/低相似
// 高仿/纯 copy/未 stage 的新路径一律仍按新文件严判，新文件严判本身不放宽。

// git mv 自动 stage；目标目录不存在时 git mv 失败，先建目录。
function gitMv(dir: string, from: string, to: string): void {
  fs.mkdirSync(path.dirname(path.join(dir, to)), { recursive: true });
  git(dir, ['mv', from, to]);
}

// 500 行 + 70 行超限函数：按新文件严判必红（570 > 400、函数 70 > 60），按存量判定必绿。
const RENAME_LEGACY = `${codeLines(500)}${functionSource('legacyFn', 68)}`;

test('纯 rename 按存量判定：git mv 后不再按新文件严判', (t) => {
  const { dir, base } = setupRepo({ 'src/legacy.js': RENAME_LEGACY });
  t.after(() => cleanup(dir));
  gitMv(dir, 'src/legacy.js', 'src/modules/legacy/service.js');
  const result = expectSize(dir, base, 0, '规模检查：1 个文件');
  assert.ok(!result.output.includes('新文件上限'), result.output);
  assert.ok(!result.output.includes('新文件函数上限'), result.output);
  assert.ok(!result.output.includes('忽略豁免（新增文件不得豁免）'), result.output);
});

test('同一路径 .js → .ts 扩展名 rename 按存量判定（类型化后相似度跌破 90% 仍配对）', (t) => {
  const { dir, base } = setupRepo({ 'src/legacy.js': RENAME_LEGACY });
  t.after(() => cleanup(dir));
  git(dir, ['rm', '-q', 'src/legacy.js']);
  // 200 行改为类型注解形态：git 相似度低于 90%，但仍是同一路径的 .js→.ts 迁移。
  const typed = `${codeLines(300)}${fillLines(
    200,
    (i) => `const typed${i}: number = ${i};`,
  )}${functionSource('legacyFn', 68)}`;
  write(dir, 'src/legacy.ts', typed);
  git(dir, ['add', 'src/legacy.ts']);
  const result = expectSize(dir, base, 0, '规模检查：1 个文件');
  assert.ok(!result.output.includes('新文件上限'), result.output);
  assert.ok(!result.output.includes('新文件函数上限'), result.output);
  // 批次 9a：同一路径 .mjs → .ts 扩展名 rename 同样按存量判定（32 个 scripts .mjs 迁移）。
  const mjs = setupRepo({ 'src/legacy.mjs': RENAME_LEGACY });
  t.after(() => cleanup(mjs.dir));
  git(mjs.dir, ['rm', '-q', 'src/legacy.mjs']);
  write(mjs.dir, 'src/legacy.ts', typed);
  git(mjs.dir, ['add', 'src/legacy.ts']);
  const mjsResult = expectSize(mjs.dir, mjs.base, 0, '规模检查：1 个文件');
  assert.ok(!mjsResult.output.includes('新文件上限'), mjsResult.output);
  assert.ok(!mjsResult.output.includes('新文件函数上限'), mjsResult.output);
});

test('rename 后函数变长仍按存量拦截（被检查且按存量的探针）', (t) => {
  const { dir, base } = setupRepo({ 'src/legacy.js': RENAME_LEGACY });
  t.after(() => cleanup(dir));
  gitMv(dir, 'src/legacy.js', 'src/modules/legacy/service.js');
  const grown = `${codeLines(500)}${functionSource('legacyFn', 69)}`;
  write(dir, 'src/modules/legacy/service.js', grown);
  expectSize(dir, base, 1, 'legacyFn 71 > 60（存量 70 行）');
});

test('rename 后 >1000 行存量文件不得增长仍拦截', (t) => {
  const { dir, base } = setupRepo({ 'src/legacy.js': codeLines(1001) });
  t.after(() => cleanup(dir));
  gitMv(dir, 'src/legacy.js', 'src/modules/legacy/service.js');
  write(dir, 'src/modules/legacy/service.js', codeLines(1002));
  expectSize(dir, base, 1, '>1000 行存量文件不得增长');
});

test('同仓库未搬移的新增文件仍按新文件严判', (t) => {
  const { dir, base } = setupRepo({ 'src/legacy.js': RENAME_LEGACY });
  t.after(() => cleanup(dir));
  gitMv(dir, 'src/legacy.js', 'src/modules/legacy/service.js');
  write(dir, 'src/new-module.js', codeLines(401));
  expectSize(dir, base, 1, 'file-lines 401 > 400（新文件上限）');
});

test('低于阈值的高仿新文件不进 rename 映射，仍按新文件严判', (t) => {
  const { dir, base } = setupRepo({ 'src/legacy.js': codeLines(400) });
  t.after(() => cleanup(dir));
  git(dir, ['rm', '-q', 'src/legacy.js']);
  // 保留前 240 行 + 换 161 行 ≈ 60% 相似：git 默认 50% 阈值会判 R（洗白路径），90% 不得配对。
  const lookalike = `${codeLines(240)}${fillLines(161, (i) => `const moved${i} = ${i};`)}`;
  write(dir, 'src/legacy-lookalike.js', lookalike);
  git(dir, ['add', 'src/legacy-lookalike.js']);
  expectSize(dir, base, 1, 'file-lines 401 > 400（新文件上限）');
});

test('纯 copy（旧路径未删）不进 rename 映射，新路径仍按新文件严判', (t) => {
  const { dir, base } = setupRepo({ 'src/legacy.js': RENAME_LEGACY });
  t.after(() => cleanup(dir));
  fs.mkdirSync(path.join(dir, 'src/modules/legacy'), { recursive: true });
  fs.copyFileSync(path.join(dir, 'src/legacy.js'), path.join(dir, 'src/modules/legacy/service.js'));
  git(dir, ['add', 'src/modules/legacy/service.js']);
  expectSize(dir, base, 1, 'file-lines 570 > 400（新文件上限）');
});

test('未 stage 的搬移（untracked 新路径）仍按新文件严判', (t) => {
  const { dir, base } = setupRepo({ 'src/legacy.js': RENAME_LEGACY });
  t.after(() => cleanup(dir));
  fs.mkdirSync(path.join(dir, 'src/modules/legacy'), { recursive: true });
  fs.renameSync(path.join(dir, 'src/legacy.js'), path.join(dir, 'src/modules/legacy/service.js'));
  expectSize(dir, base, 1, 'file-lines 570 > 400（新文件上限）');
});

test('size-exempt 条目随 rename re-key 后豁免按存量生效', (t) => {
  const { dir, base } = setupExemptRepo(
    { 'src/legacy.js': codeLines(500) },
    { 'src/legacy.js': { skip: true, task: 'S3-6c', reason: 't' } },
  );
  t.after(() => cleanup(dir));
  gitMv(dir, 'src/legacy.js', 'src/modules/legacy/service.js');
  writeExempt(dir, {
    'src/modules/legacy/service.js': { skip: true, task: 'S3-6c', reason: 't' },
  });
  const result = expectSize(dir, base, 0, '规模检查：0 个文件', SKIP_ENV);
  assert.ok(!result.output.includes('忽略豁免（新增文件不得豁免）'), result.output);
});
