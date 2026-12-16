import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..');
const SPEC = path.join(ROOT, 'e2e', 'a11y', 'axe-smoke.spec.ts');
const STANDARDS = path.join(ROOT, 'docs', 'coding-standards.md');

test('D-03：axe 基线保持为空且恢复 impact/节点数/未收敛/过期严格比对', () => {
  const spec = fs.readFileSync(SPEC, 'utf8');
  assert.match(spec, /const BASELINE: readonly BaselineEntry\[\] = \[\];/);
  for (const needle of [
    '新增违规：',
    'impact 不一致：',
    '节点数超出基线：',
    '基线未收敛：',
    '过期基线条目：',
    'entry.impact !== base.impact',
    'entry.count > base.count',
    'entry.count < base.count',
  ]) {
    assert.ok(spec.includes(needle), `axe 基线比对缺少严格校验：${needle}`);
  }
  for (const forbidden of [
    '.exclude(',
    '.include(',
    '.disableRules(',
    '.withTags(',
    'BASELINE.push',
  ]) {
    assert.equal(spec.includes(forbidden), false, `axe 冒烟不得使用抑制/扩基线写法：${forbidden}`);
  }
  assert.equal(spec.includes('eslint-disable'), false, 'axe 冒烟不得新增 eslint-disable');
  assert.match(spec, /AxeBuilder\(\{\s*page\s*\}\)\.analyze\(\)/);
});

test('D-03：coding-standards 与 axe 基线断言口径一致', () => {
  const standards = fs.readFileSync(STANDARDS, 'utf8');
  for (const needle of ['与登记不一致均失败', '节点数超出', '未收敛', '条目过期']) {
    assert.ok(standards.includes(needle), `文档缺少 axe 精确基线口径：${needle}`);
  }
});
