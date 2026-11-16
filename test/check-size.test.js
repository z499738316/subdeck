import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const SCRIPT = path.join(import.meta.dirname, '..', 'scripts', 'check-size.js');

function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

function fillLines(count, makeLine) {
  const lines = [];
  for (let i = 0; i < count; i += 1) lines.push(makeLine(i));
  return `${lines.join('\n')}\n`;
}

function codeLines(count) {
  return fillLines(count, (i) => `const value${i} = ${i};`);
}

function tsxLines(count) {
  return fillLines(count, (i) => `const value${i}: number = ${i};`);
}

function tsFunctionSource(name, bodyLines) {
  return `export function ${name}(): void {\n${codeLines(bodyLines)}}\n`;
}

function cssLines(count) {
  return fillLines(count, (i) => `.c${i} { color: #000; }`);
}

function functionSource(name, bodyLines) {
  return `export function ${name}() {\n${codeLines(bodyLines)}}\n`;
}

function write(dir, rel, content) {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function setupRepo(files = {}) {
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

function cleanup(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

function runSize(dir, base, args = []) {
  const result = spawnSync(process.execPath, ['--no-warnings', SCRIPT, ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, GATE_BASE_REF: base },
  });
  return {
    status: result.status,
    output: `${result.stdout || ''}${result.stderr || ''}`,
  };
}

function expectSize(dir, base, status, needle) {
  const result = runSize(dir, base);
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

test('新函数 60/61 行与 render 80/81 行', (t) => {
  const { dir, base } = setupRepo();
  t.after(() => cleanup(dir));
  write(dir, 'src/functions.js', functionSource('smallFn', 58));
  expectSize(dir, base, 0);
  write(dir, 'src/functions.js', functionSource('smallFn', 59));
  expectSize(dir, base, 1, 'smallFn 61 > 60');
  write(dir, 'src/functions.js', functionSource('renderPanel', 78));
  expectSize(dir, base, 0);
  write(dir, 'src/functions.js', functionSource('renderPanel', 79));
  expectSize(dir, base, 1, 'renderPanel 81 > 80');
});

test('TS/TSX 函数同样按 60/80 行判定', (t) => {
  const { dir, base } = setupRepo();
  t.after(() => cleanup(dir));
  write(dir, 'web/src/lib/functions.ts', tsFunctionSource('smallFn', 58));
  expectSize(dir, base, 0);
  write(dir, 'web/src/lib/functions.ts', tsFunctionSource('smallFn', 59));
  expectSize(dir, base, 1, 'smallFn 61 > 60');
  write(dir, 'web/src/pages/demo/render.tsx', tsFunctionSource('renderPanel', 78));
  write(dir, 'web/src/lib/functions.ts', tsFunctionSource('smallFn', 58));
  expectSize(dir, base, 0);
  write(dir, 'web/src/pages/demo/render.tsx', tsFunctionSource('renderPanel', 79));
  expectSize(dir, base, 1, 'renderPanel 81 > 80');
});

test('TSX 大驼峰组件按 render 上限，普通 helper 仍按 60 行', (t) => {
  const { dir, base } = setupRepo();
  t.after(() => cleanup(dir));
  write(dir, 'web/src/components/demo/panel.tsx', tsFunctionSource('Panel', 78));
  expectSize(dir, base, 0);
  write(dir, 'web/src/components/demo/panel.tsx', tsFunctionSource('Panel', 79));
  expectSize(dir, base, 1, 'Panel 81 > 80');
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

test('生成目录与构建产物不参与规模检查，但非根目录同名路径不再按路径段排除', (t) => {
  const { dir, base } = setupRepo();
  t.after(() => cleanup(dir));
  write(dir, 'data/generated.js', codeLines(1200));
  write(dir, 'substore/vendor.js', codeLines(1200));
  write(dir, 'public/js/app.min.js', codeLines(1200));
  write(dir, 'public/js/legacy-page.js', codeLines(1200));
  write(dir, 'public/css/legacy.css', cssLines(1200));
  expectSize(dir, base, 0, '规模检查：0 个文件');
  write(dir, 'src/data/generated.js', codeLines(401));
  expectSize(dir, base, 1, 'src/data/generated.js:1 file-lines 401 > 400');
});

test('新增文件写进 size-exempt 仍必须被检查并阻断', (t) => {
  const { dir, base } = setupRepo();
  t.after(() => cleanup(dir));
  write(
    dir,
    '.quality/size-exempt.json',
    `${JSON.stringify({ version: 1, files: { 'src/legacy-tool.js': { skip: true, reason: 'test' } } }, null, 2)}\n`,
  );
  write(dir, 'src/legacy-tool.js', codeLines(800));
  const result = expectSize(dir, base, 1, 'file-lines 800 > 400');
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
    `${JSON.stringify({ version: 1, files: { 'src/medium.js': { skip: true, reason: 'test' } } }, null, 2)}\n`,
  );
  write(dir, 'src/medium.js', codeLines(601));
  expectSize(dir, base, 0);
  fs.rmSync(path.join(dir, '.quality/size-exempt.json'));
  expectSize(dir, base, 1, '阈值跨越');
});

function writeExempt(dir, files) {
  write(dir, '.quality/size-exempt.json', `${JSON.stringify({ version: 1, files }, null, 2)}\n`);
}

test('maxLines 豁免：未超上限通过、超过上限失败', (t) => {
  const { dir, base } = setupRepo({ 'src/legacy.js': codeLines(1001) });
  t.after(() => cleanup(dir));
  writeExempt(dir, {
    'src/legacy.js': { maxLines: 1003, baseLines: 1001, task: 't', reason: 't' },
  });
  write(dir, 'src/legacy.js', codeLines(1003));
  expectSize(dir, base, 0);
  write(dir, 'src/legacy.js', codeLines(1004));
  expectSize(dir, base, 1, 'file-lines 1004 > maxLines 1003（豁免上限）');
});

test('maxLines 豁免不放宽函数规模：存量超长函数变长仍失败', (t) => {
  const legacy = `${codeLines(1000)}${functionSource('legacyFn', 68)}`;
  const { dir, base } = setupRepo({ 'src/legacy.js': legacy });
  t.after(() => cleanup(dir));
  writeExempt(dir, {
    'src/legacy.js': { maxLines: 2000, baseLines: 1070, task: 't', reason: 't' },
  });
  write(dir, 'src/legacy.js', `${codeLines(1000)}${functionSource('legacyFn', 69)}`);
  expectSize(dir, base, 1, 'legacyFn 71 > 60（存量 70 行）');
});

test('函数级 maxLines 豁免：存量超长函数不超上限通过、超过上限失败', (t) => {
  const { dir, base } = setupRepo({ 'src/legacy-fn.js': functionSource('legacyFn', 68) });
  t.after(() => cleanup(dir));
  writeExempt(dir, {
    'src/legacy-fn.js': {
      task: 't',
      reason: 't',
      functions: { 'legacyFn#0': { maxLines: 72, baseLines: 70, reason: 't' } },
    },
  });
  write(dir, 'src/legacy-fn.js', functionSource('legacyFn', 70));
  expectSize(dir, base, 0);
  write(dir, 'src/legacy-fn.js', functionSource('legacyFn', 71));
  expectSize(dir, base, 1, 'legacyFn 73 > maxLines 72（legacyFn#0 豁免上限）');
});

test('函数级豁免只认登记的 key，不放宽同文件其他函数和新增函数', (t) => {
  const legacy = `${functionSource('legacyFn', 68)}${functionSource('otherFn', 68)}`;
  const { dir, base } = setupRepo({ 'src/legacy-fn.js': legacy });
  t.after(() => cleanup(dir));
  writeExempt(dir, {
    'src/legacy-fn.js': {
      task: 't',
      reason: 't',
      functions: {
        'legacyFn#0': { maxLines: 90, baseLines: 70, reason: 't' },
        'brandNew#0': { maxLines: 90, baseLines: 0, reason: 't' },
      },
    },
  });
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
  const { dir, base } = setupRepo();
  t.after(() => cleanup(dir));
  writeExempt(dir, {
    'src/fresh.js': { functions: { 'freshFn#0': { maxLines: 90, baseLines: 0, reason: 't' } } },
  });
  write(dir, 'src/fresh.js', functionSource('freshFn', 62));
  const result = expectSize(dir, base, 1, 'freshFn 64 > 60（新文件函数上限）');
  assert.ok(result.output.includes('忽略豁免（新增文件不得豁免）：src/fresh.js'), result.output);
});

test('maxLines 豁免对新增文件无效', (t) => {
  const { dir, base } = setupRepo();
  t.after(() => cleanup(dir));
  writeExempt(dir, { 'src/fresh.js': { maxLines: 2000, baseLines: 0, task: 't', reason: 't' } });
  write(dir, 'src/fresh.js', codeLines(1200));
  const result = expectSize(dir, base, 1, 'file-lines 1200 > 400（新文件上限）');
  assert.ok(result.output.includes('忽略豁免（新增文件不得豁免）：src/fresh.js'), result.output);
});

test('tooling 分类使用独立的新文件与函数上限', (t) => {
  const { dir, base } = setupRepo();
  t.after(() => cleanup(dir));
  write(dir, 'tools/feishu-pipeline.mjs', codeLines(1600));
  expectSize(dir, base, 0);
  write(dir, 'tools/feishu-pipeline.mjs', codeLines(1601));
  expectSize(dir, base, 1, 'file-lines 1601 > 1600');
  write(dir, 'tools/feishu-pipeline.mjs', functionSource('validateRequest', 88));
  expectSize(dir, base, 0);
  write(dir, 'tools/feishu-pipeline.mjs', functionSource('validateRequest', 89));
  expectSize(dir, base, 1, 'validateRequest 91 > 90');
});

test('无变更文件与非法 base 的退出码', (t) => {
  const { dir, base } = setupRepo();
  t.after(() => cleanup(dir));
  expectSize(dir, base, 0, '无变更文件');
  const invalid = runSize(dir, 'deadbeef');
  assert.equal(invalid.status, 2, invalid.output);
});

test('check:size:all 只读报告不阻断', (t) => {
  const { dir, base } = setupRepo();
  t.after(() => cleanup(dir));
  write(dir, 'src/too-big.js', codeLines(401));
  expectSize(dir, base, 1, 'file-lines 401 > 400');
  const all = runSize(dir, base, ['--all']);
  assert.equal(all.status, 0, all.output);
  assert.ok(all.output.includes('file-lines 401 > 400'), all.output);
});
