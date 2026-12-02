// 契约测试共用：断言 scripts.test 与 gate:dev / gate:test 的“实际执行步骤”，
// 而不是只比 package.json 字符串。gate 若改为脚本，就解析脚本源码结构并读取
// scripts/lib/gate-steps.mjs 导出的步骤清单；若仍是 && 链，按链解析。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as espree from 'espree';

const STEPS_LIB = 'scripts/lib/gate-steps.mjs';
const LIB_SPECIFIER = './lib/gate-steps.mjs';
const TEST_SCRIPT_TOKENS = [
  'SUB_DECK_HOLIDAY_SCHEDULER=0',
  'node --no-warnings --test',
  'test/*.test.js',
  'mktemp',
];
const DEV_REQUIRED = [
  'docs:check',
  'lint',
  // S3-5b：全量 eslint . 0 error，替代已移除的 lint 基线。
  'lint:all',
  'format:check',
  'typecheck',
  'build:web',
  'check:size',
  'ui:check',
];
// 条件步骤（S2c）：只在改了 web/ 时执行，必须排在 build:web 之后；其余步骤不得带条件。
const DEV_CONDITIONAL = { 'ui:check': 'web-changed' };
const TEST_REQUIRED = ['test', 'test:web', 'e2e:sharded'];
const GATE_SCRIPT_RE = /^node(?:\s+--no-warnings)?\s+scripts\/(gate-dev|gate-test)\.mjs$/;

export function stepKey(item) {
  const args = [...item.args];
  if (item.cmd === 'npm' && args[0] === 'run' && args.length === 2) return args[1];
  if (item.cmd === 'npm' && args[0] === 'test' && args.length === 1) return 'test';
  return [item.cmd, ...args].join(' ');
}

function chainKey(part) {
  const run = /^npm run ([\w:.-]+)$/.exec(part);
  if (run) return run[1];
  if (part === 'npm test') return 'test';
  return part;
}

function walk(node, visit) {
  if (!node || typeof node.type !== 'string') return;
  visit(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) value.forEach((child) => walk(child, visit));
    else if (value && typeof value === 'object' && value !== node) walk(value, visit);
  }
}

function parseModule(root, rel) {
  const text = fs.readFileSync(path.join(root, rel), 'utf8').replace(/^#!.*\n/, '\n');
  return espree.parse(text, { ecmaVersion: 'latest', sourceType: 'module' });
}

function callsOf(ast) {
  const calls = [];
  walk(ast, (node) => {
    if (node.type === 'CallExpression' && node.callee.type === 'Identifier') calls.push(node);
  });
  return calls;
}

function importedFromLib(ast) {
  const names = new Set();
  for (const node of ast.body) {
    if (node.type !== 'ImportDeclaration' || node.source.value !== LIB_SPECIFIER) continue;
    for (const spec of node.specifiers) names.add(spec.imported?.name);
  }
  return names;
}

function overridesSteps(call) {
  return call.arguments.some(
    (arg) =>
      arg.type !== 'ObjectExpression' ||
      arg.properties.some((prop) => prop.type !== 'Property' || prop.key?.name === 'steps'),
  );
}

// 脚本必须从 gate-steps.mjs 导入并真正调用 name；runGateDev 不得覆盖 steps。
function assertCalls(ast, rel, name) {
  assert.ok(importedFromLib(ast).has(name), `${rel} 必须从 ${LIB_SPECIFIER} 导入 ${name}`);
  const calls = callsOf(ast).filter((call) => call.callee.name === name);
  assert.ok(calls.length > 0, `${rel} 必须调用 ${name}()`);
  return calls;
}

function assertRunGateDevUsesSteps(root) {
  const ast = parseModule(root, STEPS_LIB);
  let fn = null;
  walk(ast, (node) => {
    if (node.type === 'FunctionDeclaration' && node.id?.name === 'runGateDev') fn = node;
  });
  assert.ok(fn, `${STEPS_LIB} 必须定义 runGateDev`);
  const ids = new Set();
  walk(fn, (node) => node.type === 'Identifier' && ids.add(node.name));
  assert.ok(ids.has('GATE_DEV_STEPS'), 'runGateDev 必须执行 GATE_DEV_STEPS');
  const runs = callsOf(fn).filter((call) => call.callee.name === 'runSteps');
  assert.ok(runs.length > 0, 'runGateDev 必须调用 runSteps 执行步骤');
}

function assertConditionalSteps(steps) {
  const keys = steps.map(stepKey);
  const conditional = Object.fromEntries(
    steps.filter((item) => item.when).map((item) => [stepKey(item), item.when]),
  );
  assert.deepEqual(conditional, DEV_CONDITIONAL, 'gate:dev 条件步骤清单不符');
  for (const name of Object.keys(DEV_CONDITIONAL)) {
    assert.ok(keys.indexOf(name) > keys.indexOf('build:web'), `${name} 必须排在 build:web 之后`);
  }
}

async function loadSteps(root) {
  const mod = await import(pathToFileURL(path.join(root, STEPS_LIB)).href);
  assert.ok(Array.isArray(mod.GATE_DEV_STEPS), `${STEPS_LIB} 缺少 GATE_DEV_STEPS`);
  assert.ok(Array.isArray(mod.GATE_TEST_STEPS), `${STEPS_LIB} 缺少 GATE_TEST_STEPS`);
  assert.ok(
    mod.GATE_TEST_STEPS.every((item) => !item.when),
    'gate:test 测试步骤任何情况下都不跳过',
  );
  assertConditionalSteps(mod.GATE_DEV_STEPS);
  return { dev: mod.GATE_DEV_STEPS.map(stepKey), test: mod.GATE_TEST_STEPS.map(stepKey) };
}

function gateDevViaScript(ast, rel) {
  for (const call of assertCalls(ast, rel, 'runGateDev')) {
    assert.ok(!overridesSteps(call), `${rel} 调用 runGateDev 不得覆盖 steps`);
  }
}

async function analyzeGateScript(root, kind) {
  const rel = `scripts/${kind}.mjs`;
  const ast = parseModule(root, rel);
  assertRunGateDevUsesSteps(root);
  const lists = await loadSteps(root);
  gateDevViaScript(ast, rel);
  if (kind === 'gate-dev') return { steps: lists.dev, coversGateDev: true };
  assertCalls(ast, rel, 'explainGateReuse');
  const runs = assertCalls(ast, rel, 'runSteps').filter(
    (call) =>
      call.arguments[0]?.type === 'Identifier' && call.arguments[0].name === 'GATE_TEST_STEPS',
  );
  assert.ok(runs.length > 0, `${rel} 必须调用 runSteps(GATE_TEST_STEPS, ...)`);
  return { steps: [...lists.dev, ...lists.test], coversGateDev: true };
}

async function resolveGate(root, scripts, name, depth = 0) {
  const value = String(scripts[name] ?? '').trim();
  assert.ok(value, `缺少 scripts.${name}`);
  assert.ok(depth < 3, `scripts.${name} 递归过深`);
  const script = GATE_SCRIPT_RE.exec(value);
  if (script) return analyzeGateScript(root, script[1]);
  const steps = [];
  let coversGateDev = false;
  for (const part of value.split('&&').map((item) => item.trim())) {
    const key = chainKey(part);
    if (key === 'gate:dev') {
      const dev = await resolveGate(root, scripts, 'gate:dev', depth + 1);
      steps.push(...dev.steps);
      coversGateDev = true;
    } else steps.push(key);
  }
  return { steps, coversGateDev: coversGateDev || name === 'gate:dev' };
}

function assertCovers(steps, required, label) {
  const missing = required.filter((name) => !steps.includes(name));
  assert.deepEqual(missing, [], `${label} 实际步骤缺少：${missing.join(', ')}`);
}

export function assertTestScript(value) {
  for (const token of TEST_SCRIPT_TOKENS) {
    assert.ok(String(value ?? '').includes(token), `scripts.test 必须包含 ${token}`);
  }
}

export async function assertGateScriptsContract(root) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assertTestScript(pkg.scripts.test);
  const dev = await resolveGate(root, pkg.scripts, 'gate:dev');
  assert.ok(
    dev.steps.some((key) => key.startsWith('git diff --check')),
    'gate:dev 实际步骤缺少 git diff --check',
  );
  assertCovers(dev.steps, DEV_REQUIRED, 'gate:dev');
  const gateTest = await resolveGate(root, pkg.scripts, 'gate:test');
  assert.ok(gateTest.coversGateDev, 'gate:test 必须经过 gate:dev（直接执行或复用判定）');
  assertCovers(gateTest.steps, [...DEV_REQUIRED, ...TEST_REQUIRED], 'gate:test');
}
