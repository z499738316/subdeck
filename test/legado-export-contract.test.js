import assert from 'node:assert/strict';
import test from 'node:test';

/*
 * S4-24 C1：src/legado.js 与 src/legado-rules.js 公共导出契约（BASE=dec403c 冻结）。
 * 22 导出（6 + 16）的名称集合、typeof、函数 arity 与 11 个常量值深比较，
 * 作为 C2 门面 re-export 的导出求差基线；域文件内部导出（如 sourceKey）
 * 不在根 namespace，不算公共面。纯函数直调，无 DB/网络/临时目录。
 */

const legado = await import('../src/legado.js');
const rules = await import('../src/legado-rules.js');

test('legado.js 导出名恰为 6 个（3 常量 + 3 函数），无多余导出', () => {
  assert.deepEqual(Object.keys(legado).sort(), [
    'LEGADO_BOOK_SOURCE_CONTENT_TYPE',
    'LEGADO_BOOK_SOURCE_KIND',
    'LEGADO_BOOK_SOURCE_MAX',
    'mergeBookSources',
    'parseBookSourceDocument',
    'stringifyBookSources',
  ]);
});

test('legado-rules.js 导出名恰为 16 个（8 常量 + 8 函数），无多余导出', () => {
  // 按 JS 字符串排序（大写字母 < '_'）：LEGADO_RULE_TYPES 先于 LEGADO_RULE_TYPE_*、
  // RULE_TYPES 先于 RULE_TYPE_PROXY。
  assert.deepEqual(Object.keys(rules).sort(), [
    'LEGADO_RULE_CONTENT_TYPE',
    'LEGADO_RULE_FALLBACK_ID_BASE',
    'LEGADO_RULE_MAX',
    'LEGADO_RULE_TYPES',
    'LEGADO_RULE_TYPE_REPLACE',
    'LEGADO_RULE_TYPE_TOC',
    'RULE_TYPES',
    'RULE_TYPE_PROXY',
    'ensureUniqueRuleIds',
    'isLegadoRuleType',
    'legadoRuleKey',
    'legadoRuleLabel',
    'mergeLegadoRules',
    'normalizeRuleType',
    'parseLegadoRuleDocument',
    'stringifyLegadoRules',
  ]);
});

test('11 个导出函数 typeof 为 function 且 arity 冻结（BASE 实测：默认参数不计入 length）', () => {
  const contract = [
    [legado.parseBookSourceDocument, 1],
    [legado.stringifyBookSources, 1],
    [legado.mergeBookSources, 1],
    [rules.isLegadoRuleType, 1],
    [rules.normalizeRuleType, 1],
    [rules.legadoRuleLabel, 1],
    [rules.legadoRuleKey, 2],
    [rules.ensureUniqueRuleIds, 1],
    [rules.parseLegadoRuleDocument, 2],
    [rules.stringifyLegadoRules, 1],
    [rules.mergeLegadoRules, 2],
  ];
  for (const [fn, arity] of contract) {
    assert.equal(typeof fn, 'function', `${fn.name} typeof`);
    assert.equal(fn.length, arity, `${fn.name} arity`);
  }
  assert.equal(contract.length, 11);
});

test('11 个导出常量的 typeof 与值深比较（数组顺序保留，不排序比较）', () => {
  assert.equal(typeof legado.LEGADO_BOOK_SOURCE_KIND, 'string');
  assert.equal(typeof legado.LEGADO_BOOK_SOURCE_MAX, 'number');
  assert.equal(typeof legado.LEGADO_BOOK_SOURCE_CONTENT_TYPE, 'string');
  assert.equal(typeof rules.LEGADO_RULE_TYPE_REPLACE, 'string');
  assert.equal(typeof rules.LEGADO_RULE_TYPE_TOC, 'string');
  assert.equal(typeof rules.RULE_TYPE_PROXY, 'string');
  assert.equal(typeof rules.RULE_TYPES, 'object');
  assert.equal(typeof rules.LEGADO_RULE_TYPES, 'object');
  assert.equal(typeof rules.LEGADO_RULE_CONTENT_TYPE, 'string');
  assert.equal(typeof rules.LEGADO_RULE_MAX, 'number');
  assert.equal(typeof rules.LEGADO_RULE_FALLBACK_ID_BASE, 'number');

  assert.equal(legado.LEGADO_BOOK_SOURCE_KIND, 'legado_book_source');
  assert.equal(legado.LEGADO_BOOK_SOURCE_MAX, 5000);
  assert.equal(legado.LEGADO_BOOK_SOURCE_CONTENT_TYPE, 'application/json; charset=utf-8');
  assert.equal(rules.LEGADO_RULE_TYPE_REPLACE, 'replace');
  assert.equal(rules.LEGADO_RULE_TYPE_TOC, 'toc');
  assert.equal(rules.RULE_TYPE_PROXY, 'proxy');
  assert.deepEqual(rules.RULE_TYPES, ['proxy', 'replace', 'toc']);
  assert.deepEqual(rules.LEGADO_RULE_TYPES, ['replace', 'toc']);
  assert.equal(rules.LEGADO_RULE_CONTENT_TYPE, 'application/json; charset=utf-8');
  assert.equal(rules.LEGADO_RULE_MAX, 5000);
  assert.equal(rules.LEGADO_RULE_FALLBACK_ID_BASE, 9_000_000_000_000);
});
