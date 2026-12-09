/**
 * 后端 JSDoc + checkJs 试点契约：tsconfig、npm 脚本、gate:dev 步骤与试点文件压制指令。
 * 只读仓库文件；末条会实际运行一次 typecheck:backend（native tsc，约 0.2 秒）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { GATE_DEV_STEPS } from '../scripts/lib/gate-steps.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const PILOT_FILES = ['src/shared/net-guard.js', 'src/shared/safe-target.js', 'src/shared/csv.js'];
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));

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

test('tsconfig.backend.json：试点选项与 include 冻结', () => {
  const config = readJson('tsconfig.backend.json');
  const options = config.compilerOptions;
  assert.equal(options.allowJs, true);
  assert.equal(options.checkJs, true);
  assert.equal(options.noEmit, true);
  assert.equal(options.skipLibCheck, true);
  assert.equal(options.strict, false);
  assert.equal(options.noImplicitAny, true);
  assert.equal(options.module, 'nodenext');
  assert.equal(options.moduleResolution, 'nodenext');
  assert.equal(options.target, 'es2022');
  assert.deepEqual(options.types, ['node']);
  assert.deepEqual([...config.include].sort(), [...PILOT_FILES].sort());
});

test('试点文件不含 @ts-ignore/@ts-nocheck/@ts-expect-error 与 any 压制', () => {
  for (const rel of PILOT_FILES) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.doesNotMatch(text, /@ts-(?:nocheck|ignore|expect-error)/, `${rel} 不得使用 TS 压制指令`);
    assert.doesNotMatch(
      text,
      /@(?:type|param|returns|typedef)\s*\{[^}]*\bany\b/,
      `${rel} JSDoc 不得使用 any`,
    );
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
