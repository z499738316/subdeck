import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { ESLint } from 'eslint';
import { isFormatCandidate, isFormatted } from '../scripts/lib/format-scope.js';

/*
 * 批次 0 工具链 .ts 支持（AC-04）：
 * - ESLint 对后端 .ts 生效 error 级 no-explicit-any / ban-ts-comment / JSDoc 类型标签，
 *   并带 Node globals；合规 .ts 0 error。
 * - Prettier 把 .ts 纳入检查，并能区分未格式化/已格式化。
 * check-size 与 contract registry 的 .ts 行为分别由 check-size.test.js 与 contract-registry-ts.test.js 覆盖。
 */
const ROOT = path.resolve(import.meta.dirname, '..');

async function lintSource(source: string, file = 'src/types/__probe_ts_rules.ts') {
  const eslint = new ESLint({ cwd: ROOT });
  const [result] = await eslint.lintText(source, { filePath: path.join(ROOT, file) });
  return result.messages.filter((message) => message.severity === 2);
}

test('ESLint：后端 .ts 的 any / @ts-ignore / JSDoc 类型标签均为 error', async () => {
  const errors = await lintSource(
    [
      '/** @type {string} */',
      'export const value: any = 1;',
      '// @ts-ignore',
      'export const next: number = value;',
    ].join('\n'),
  );
  const rules = new Set(errors.map((message) => message.ruleId));
  assert.ok(rules.has('@typescript-eslint/no-explicit-any'), JSON.stringify(errors));
  assert.ok(rules.has('@typescript-eslint/ban-ts-comment'), JSON.stringify(errors));
  assert.ok(rules.has('ts-migration/no-jsdoc-types'), JSON.stringify(errors));
});

test('ESLint：合规 .ts 0 error，且后端 .ts 带 Node globals', async () => {
  const errors = await lintSource('export const exitCode: number = process.exitCode ?? 0;\n');
  assert.deepEqual(errors, []);
});

test('Prettier：.ts 是格式检查候选，能区分未格式化与已格式化', async () => {
  const file = path.join(ROOT, 'src/types/__probe_format.ts');
  assert.equal(isFormatCandidate('src/types/__probe_format.ts'), true);
  assert.equal(await isFormatted('export type A=string\n', file), false);
  assert.equal(await isFormatted('export type A = string;\n', file), true);
});
