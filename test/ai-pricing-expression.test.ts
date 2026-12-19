import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { AiExprNode } from '../src/types/ai.js';
import {
  BILLING_MODES,
  EXPRESSION_MAX_CHARS,
  EXPRESSION_MAX_DEPTH,
  EXPRESSION_MAX_LITERAL,
  EXPRESSION_MAX_NODES,
  EXPRESSION_MAX_RESULT,
  EXPRESSION_MAX_STEPS,
  ExpressionError,
  ExpressionEvaluationError,
  MAX_BILLING_COST,
  buildRequestVariables,
  compileExpression,
  evaluateAst,
  evaluateRequestExpression,
  isValidBillingMode,
  normalizeBillingMode,
  parseExpression,
  perRequestModeCost,
  perUnitModeCost,
  previewPricingExpression,
  usageModeCost,
  validateExpression,
} from '../src/shared/ai/pricing/index.js';
import { FUNCTION_ARITY, VARIABLES } from '../src/shared/ai/pricing/expression-core.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PRICING_DIR = path.join(ROOT, 'src', 'shared', 'ai', 'pricing');
const VARIABLE_KEYS = [
  'p',
  'c',
  'cr',
  'cc',
  'len',
  'chars',
  'audioSeconds',
  'images',
  'videoSeconds',
  'units',
  'requests',
  'hour',
  'minute',
  'weekday',
  'month',
  'day',
  'date',
  'holiday',
  'workday',
];
const PREVIEW_KEYS = [
  'c',
  'cc',
  'cr',
  'date',
  'day',
  'hour',
  'len',
  'minute',
  'month',
  'p',
  'weekday',
];
const PREVIEW_UNIT_KEYS = [
  'audioSeconds',
  'c',
  'cc',
  'chars',
  'cr',
  'date',
  'day',
  'hour',
  'images',
  'len',
  'minute',
  'month',
  'p',
  'requests',
  'units',
  'videoSeconds',
  'weekday',
];

const BASE_VARS: Record<string, number | boolean> = {
  p: 1.5,
  c: 0.5,
  cr: 0.2,
  cc: 0.1,
  len: 1000,
  chars: 0,
  audioSeconds: 0,
  images: 0,
  videoSeconds: 0,
  units: 0,
  requests: 0,
  hour: 9,
  minute: 30,
  weekday: 1,
  month: 1,
  day: 5,
  date: 5,
  holiday: false,
  workday: true,
};

const PEAK_EXPRESSION = [
  'weekday >= 1 && weekday <= 5 && !holiday',
  '&& ((hour >= 9 && hour < 12) || (hour >= 14 && hour < 18))',
  '? tier("peak", p * 2 + c * 8 + cr * 0.04)',
  ': tier("offpeak", p * 1 + c * 4 + cr * 0.02)',
].join(' ');

type ErrorExpectation = [source: string, message: string, index: number, length: number];

const TYPE_CASES: ErrorExpectation[] = [
  ['holiday', '表达式结果必须是数字', 0, 7],
  ['holiday && workday', '表达式结果必须是数字', 8, 2],
  ['!holiday', '表达式结果必须是数字', 0, 1],
  ['p ? 1 : 2', '类型不匹配：三元表达式条件必须是布尔值', 0, 1],
  ['1 ? 2 : 3', '类型不匹配：三元表达式条件必须是布尔值', 0, 1],
  ['holiday ? 1 : workday', '类型不匹配：三元表达式两个分支类型必须一致', 8, 1],
  ['holiday ? workday : 1', '类型不匹配：三元表达式两个分支类型必须一致', 8, 1],
  ['1 + holiday', '类型不匹配：`+` 两侧必须是数字', 2, 1],
  ['1 < holiday', '类型不匹配：`<` 两侧必须是数字', 2, 1],
  ['1 < 2 < 3', '类型不匹配：`<` 两侧必须是数字', 6, 1],
  ['holiday == 1', '类型不匹配：`==` / `!=` 两侧必须是同类型数字或布尔值', 8, 2],
  ['1 == holiday', '类型不匹配：`==` / `!=` 两侧必须是同类型数字或布尔值', 2, 2],
  ['p && workday', '类型不匹配：`&&` 两侧必须是布尔值', 2, 2],
  ['p || 1', '类型不匹配：`||` 两侧必须是布尔值', 2, 2],
  ['!p', '类型不匹配：`!` 后面必须是布尔值', 0, 1],
  ['-holiday', '类型不匹配：`-` 后面必须是数字', 0, 1],
  ['tier("a", holiday)', '函数 `tier` 的参数必须是数字', 10, 7],
  ['max(holiday, 1)', '函数 `max` 的参数必须是数字', 4, 7],
  ['abs(1 > 0)', '函数 `abs` 的参数必须是数字', 6, 1],
];

const BANNED_CASES: ErrorExpectation[] = [
  ['1 // x', '不支持注释', 2, 2],
  ['1 /* x */', '不支持注释', 2, 2],
  ['1 # x', '不支持注释', 2, 1],
  ['`1`', '不支持反引号', 0, 1],
  ['1 \\ 2', '不支持转义字符', 2, 1],
  ['1e3', '不支持科学计数法', 1, 1],
  ['1E3', '不支持科学计数法', 1, 1],
  ['0x10', '数字后不能紧跟字母', 1, 1],
  ['1 = 2', '不支持赋值', 2, 1],
  ['1 === 2', '不支持赋值', 4, 1],
  ['1 & 2', '不支持按位运算', 2, 1],
  ['1 | 2', '不支持按位运算', 2, 1],
  ['1 ^ 2', '无法识别的字符 `^`', 2, 1],
  ['1 << 2', '无法识别的标记 `<`', 3, 1],
  ['1 >> 2', '无法识别的标记 `>`', 3, 1],
  ['1 ** 2', '不支持幂运算', 2, 2],
  ['p[0]', '不支持下标访问', 1, 1],
  ['p.constructor', '不支持属性访问 `.`', 1, 1],
  ['process.env', '不支持属性访问 `.`', 7, 1],
  ['1, 2', '不支持逗号表达式', 1, 1],
  ['1; 2', '不支持分号', 1, 1],
  ['"abc"', '字符串只能作为 tier 的档位名', 0, 5],
  ['eval("1")', '未知函数 `eval`', 0, 4],
  ['tier("a" + "b", 1)', '函数 `tier` 需要 2 个参数', 9, 1],
  ['1.2.3', '非法数字（多个小数点）', 3, 1],
  ['1..2', '非法数字（多个小数点）', 2, 1],
  ['$x', '无法识别的字符 `$`', 0, 1],
  ['new Function("1")', '未知变量 `new`', 0, 3],
  ['__proto__', '未知变量 `__proto__`', 0, 9],
  ['constructor', '未知变量 `constructor`', 0, 11],
  ['process', '未知变量 `process`', 0, 7],
  ['P', '未知变量 `P`', 0, 1],
  ['NaN', '未知变量 `NaN`', 0, 3],
  ['Infinity', '未知变量 `Infinity`', 0, 8],
  ['', '表达式不能为空', 0, 1],
  ['   ', '表达式不能为空', 0, 1],
  ['1+', '表达式不完整', 2, 1],
  ['()', '无法识别的标记 `)`', 1, 1],
  ['(1+2', '缺少右括号 `)`', 4, 1],
  ['holiday ? 1', '三元表达式缺少 `:`', 11, 1],
  ['max(,1)', '不支持逗号表达式', 4, 1],
  ['tier("a", 1', '缺少右括号 `)`', 11, 1],
];

const CODEPOINT_CASES: ErrorExpectation[] = [
  ['foo + 1', '未知变量 `foo`', 0, 3],
  ['tier("😀", 1) + foo', '未知变量 `foo`', 15, 3],
  ['tier("😀😀", 1) + foo', '未知变量 `foo`', 16, 3],
  ['tier("a😀b", 1) + foo', '未知变量 `foo`', 17, 3],
  ['tier("峰时", 1) + foo', '未知变量 `foo`', 16, 3],
  ['tier("😀", 1) + ', '表达式不完整', 15, 1],
  ['1 + 🐱', '无法识别的字符 `🐱`', 4, 1],
  ['tier("😀", 1) + 🐱', '无法识别的字符 `🐱`', 15, 1],
  ['😀 + ', '无法识别的字符 `😀`', 0, 1],
  ['  😀 + 1', '无法识别的字符 `😀`', 2, 1],
];

const TIER_INVALID_CASES: ErrorExpectation[] = [
  ['tier("", 1)', 'tier 档位名必须是 1–32 个字符的字符串字面量', 5, 2],
  [`tier("${'a'.repeat(33)}", 1)`, 'tier 档位名必须是 1–32 个字符的字符串字面量', 5, 35],
  [`tier("${'😀'.repeat(33)}", 1)`, 'tier 档位名必须是 1–32 个字符的字符串字面量', 5, 35],
  ['tier(1, 2)', 'tier 档位名必须是 1–32 个字符的字符串字面量', 5, 1],
  ['tier(p, 1)', 'tier 档位名必须是 1–32 个字符的字符串字面量', 5, 1],
  ['tier(p + 1, 1)', 'tier 档位名必须是 1–32 个字符的字符串字面量', 5, 1],
  [`tier("a'b", 1)`, 'tier 档位名不能包含控制字符、引号或反斜杠', 5, 5],
  [`tier('a"b', 1)`, 'tier 档位名不能包含控制字符、引号或反斜杠', 5, 5],
  ['tier("a\\b", 1)', '字符串不支持转义', 7, 1],
  ['tier("a\tb", 1)', '字符串不能包含控制字符', 7, 1],
  ['tier("a\u0001b", 1)', '字符串不能包含控制字符', 7, 1],
  ['tier("a\u007fb", 1)', '字符串不能包含控制字符', 7, 1],
  ['tier("a\nb", 1)', '字符串未闭合', 5, 2],
  ['tier("abc', '字符串未闭合', 5, 4],
  ['tier("a")', '函数 `tier` 需要 2 个参数', 8, 1],
  ['tier("a", 1, 2)', '缺少右括号 `)`', 11, 1],
  ['tier("a", holiday)', '函数 `tier` 的参数必须是数字', 10, 7],
];

const FIXED_INVALID_CASES: ErrorExpectation[] = [
  ['fixed(-1)', 'fixed 金额必须是非负数值字面量', 6, 1],
  ['fixed(p)', 'fixed 金额必须是非负数值字面量', 6, 1],
  ['fixed(1+1)', 'fixed 金额必须是非负数值字面量', 7, 1],
  ['fixed(max(1, 2))', 'fixed 金额必须是非负数值字面量', 6, 3],
  ['fixed(holiday)', 'fixed 金额必须是非负数值字面量', 6, 7],
  ['fixed(tier("a",1))', 'fixed 金额必须是非负数值字面量', 6, 4],
  ['fixed(1000000001)', '数值字面量不能超过 1,000,000,000', 6, 10],
];

const ARITY_INVALID_CASES: ErrorExpectation[] = [
  ['max()', '函数 `max` 需要 2 个参数', 0, 3],
  ['max(1)', '函数 `max` 需要 2 个参数', 0, 3],
  ['max(1,2,3)', '函数 `max` 需要 2 个参数', 0, 3],
  ['min()', '函数 `min` 需要 2 个参数', 0, 3],
  ['min(1)', '函数 `min` 需要 2 个参数', 0, 3],
  ['abs()', '函数 `abs` 需要 1 个参数', 0, 3],
  ['abs(1,2)', '函数 `abs` 需要 1 个参数', 0, 3],
  ['ceil(1,2)', '函数 `ceil` 需要 1 个参数', 0, 4],
  ['floor(1,2)', '函数 `floor` 需要 1 个参数', 0, 5],
  ['max(1,)', '函数 `max` 需要 2 个参数', 0, 3],
  ['foo(1)', '未知函数 `foo`', 0, 3],
  ['MAX(1,2)', '未知函数 `MAX`', 0, 3],
  ['max + 1', '函数 `max` 需要括号调用', 0, 3],
  ['tier + 1', '函数 `tier` 需要括号调用', 0, 4],
];

const PREVIEW_ERROR_CASES: Array<[Record<string, unknown>, string, number, number]> = [
  [{ expression: '1/0', time: '2026-01-05 09:00' }, '试算失败（场景：全 0）：除数为 0', 1, 1],
  [{ expression: 'foo + 1', time: '2026-01-05 09:00' }, '未知变量 `foo`', 0, 3],
  [{ expression: '', time: '2026-01-05 09:00' }, '表达式不能为空', 0, 1],
  [{ expression: 'p', time: 'bad-time' }, '时间无效', 0, 1],
  [
    { expression: 'p', time: '2026-01-05 09:00', usage: { input: -1 } },
    '样例 token 必须是非负整数（不超过 1,000,000,000,000）',
    0,
    1,
  ],
  [
    { expression: 'p', time: '2026-01-05 09:00', usage: { input: 1.5 } },
    '样例 token 必须是非负整数（不超过 1,000,000,000,000）',
    0,
    1,
  ],
  [
    { expression: 'p', time: '2026-01-05 09:00', usage: { characters: 1.5 } },
    '样例字符必须是非负整数（不超过 1,000,000,000,000）',
    0,
    1,
  ],
  [
    { expression: 'p', time: '2026-01-05 09:00', usage: { audioSeconds: -1 } },
    '样例音频秒必须是非负数字（不超过 1,000,000,000,000）',
    0,
    1,
  ],
];

const HISTORY_CASES: Array<[string, Record<string, number | boolean>, number, string]> = [
  ['fixed(0.01) + p * 2 + c * 8 + cr * 0.04 + cc * 2', {}, 7.218, ''],
  ['len <= 32000 ? tier("short", fixed(0.01)) : tier("long", fixed(0.05))', {}, 0.01, 'short'],
  [
    'len <= 32000 ? tier("short", fixed(0.01)) : tier("long", fixed(0.05))',
    { len: 40000 },
    0.05,
    'long',
  ],
  [
    'weekday >= 1 && weekday <= 5 && !holiday ? tier("peak", p * 2 + c * 8) : tier("offpeak", p * 1 + c * 4)',
    {},
    7,
    'peak',
  ],
  [
    'weekday >= 1 && weekday <= 5 && !holiday ? tier("peak", p * 2 + c * 8) : tier("offpeak", p * 1 + c * 4)',
    { weekday: 0 },
    3.5,
    'offpeak',
  ],
  ['tier("peak", p * 2 + c * 8 + cr * 0.04)', {}, 7.008, 'peak'],
  [
    'weekday >= 1 && weekday <= 5 ? (hour >= 9 && hour < 18 ? tier("day", fixed(0.02)) : tier("night", fixed(0.01))) : tier("weekend", fixed(0.03))',
    {},
    0.02,
    'day',
  ],
  ['tier("a", tier("b", 4)) + fixed(3)', {}, 7, 'a'],
  ['tier("a", 1) + tier("b", 2)', {}, 3, 'b'],
];

function expectExpressionError(fn: () => unknown): ExpressionError {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof ExpressionError, `期望 ExpressionError，实际：${String(error)}`);
    assert.equal(error.code, 'invalid_expression');
    return error;
  }
  return assert.fail('期望抛出 ExpressionError');
}

function expectEvaluationError(fn: () => unknown): ExpressionEvaluationError {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof ExpressionEvaluationError, `期望求值错误，实际：${String(error)}`);
    return error;
  }
  return assert.fail('期望抛出 ExpressionEvaluationError');
}

function parseFailure(source: unknown) {
  const error = expectExpressionError(() => parseExpression(source));
  return { message: error.message, index: error.index, length: error.length };
}

function evaluateValue(source: string, overrides: Record<string, number | boolean> = {}) {
  return evaluateAst(parseExpression(source), { ...BASE_VARS, ...overrides });
}

function evaluateFailure(
  source: string,
  overrides: Record<string, number | boolean> = {},
): ExpressionEvaluationError {
  return expectEvaluationError(() => evaluateValue(source, overrides));
}

function numberNode(value: number): AiExprNode {
  return { type: 'number', nodeType: 'number', value, index: 0, length: 1 };
}

function manualCall(argsCount: number): AiExprNode {
  return {
    type: 'call',
    nodeType: 'number',
    name: 'max',
    index: 0,
    length: 1,
    args: Array.from({ length: argsCount }, () => numberNode(1)),
  };
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

function assertParseCases(cases: ErrorExpectation[]) {
  for (const [source, message, index, length] of cases) {
    assert.deepEqual(parseFailure(source), { message, index, length }, source);
  }
}

test('白名单与上限常量：VARIABLES 19 键、FUNCTION_ARITY 7 函数', () => {
  const keys = Object.keys(VARIABLES);
  assert.equal(keys.length, 19);
  assert.deepEqual(keys, VARIABLE_KEYS);
  assert.equal(keys.filter((key) => VARIABLES[key] === 'number').length, 17);
  assert.equal(VARIABLES.holiday, 'boolean');
  assert.equal(VARIABLES.workday, 'boolean');
  assert.equal(Object.keys(FUNCTION_ARITY).length, 7);
  assert.deepEqual(FUNCTION_ARITY, {
    tier: 2,
    fixed: 1,
    max: 2,
    min: 2,
    abs: 1,
    ceil: 1,
    floor: 1,
  });
  assert.equal(EXPRESSION_MAX_CHARS, 2000);
  assert.equal(EXPRESSION_MAX_NODES, 500);
  assert.equal(EXPRESSION_MAX_DEPTH, 32);
  assert.equal(EXPRESSION_MAX_LITERAL, 1_000_000_000);
  assert.equal(EXPRESSION_MAX_RESULT, 1_000_000);
  assert.equal(EXPRESSION_MAX_STEPS, 20_000);
});

test('ExpressionError / ExpressionEvaluationError 形状与位置默认值', () => {
  const error = new ExpressionError('自定义消息', -5, 0);
  assert.equal(error.name, 'ExpressionError');
  assert.equal(error.code, 'invalid_expression');
  assert.equal(error.message, '自定义消息');
  assert.equal(error.index, 0);
  assert.equal(error.length, 1);
  const explicit = new ExpressionError('x', 3, 2);
  assert.equal(explicit.index, 3);
  assert.equal(explicit.length, 2);
  const evalError = new ExpressionEvaluationError('求值失败', -2, 0);
  assert.equal(evalError.name, 'ExpressionEvaluationError');
  assert.equal(evalError.message, '求值失败');
  assert.equal(evalError.index, 0);
  assert.equal(evalError.length, 1);
  assert.equal((evalError as { code?: unknown }).code, undefined);
  const evalExplicit = new ExpressionEvaluationError('y', 4, 5);
  assert.equal(evalExplicit.index, 4);
  assert.equal(evalExplicit.length, 5);
});

test('算术、比较、逻辑、三元与函数求值语义表', () => {
  const cases: Array<{
    source: string;
    cost: number;
    tier?: string;
    vars?: Record<string, number | boolean>;
  }> = [
    { source: '1 + 2 * 3 - 4 / 2 % 3', cost: 5 },
    { source: '(1 + 2) * 3', cost: 9 },
    { source: 'abs(0 - p) + +c', cost: 2 },
    { source: 'max(1, 5) + min(2, 9) + abs(0 - 3) + ceil(1.2) + floor(1.8)', cost: 13 },
    { source: 'fixed(1.5) + fixed(0)', cost: 1.5 },
    { source: 'tier("peak", p * 2 + c * 8 + cr * 0.04)', cost: 7.008, tier: 'peak' },
    { source: 'fixed(3) + tier("a", tier("b", 4))', cost: 7, tier: 'a' },
    { source: 'tier("a", 1) + tier("b", 2)', cost: 3, tier: 'b' },
    { source: 'tier("峰时", 1)', cost: 1, tier: '峰时' },
    { source: '1 < 2 && 2 <= 2 && 3 > 2 && 3 >= 3 ? 1 : 0', cost: 1 },
    { source: '1 == 1 && 1 != 2 ? 2 : 0', cost: 2 },
    { source: 'holiday == workday ? 1 : 2', cost: 2 },
    { source: 'holiday != workday ? 1 : 2', cost: 1 },
    { source: '!holiday && workday ? 3 : 4', cost: 3 },
    { source: 'holiday || workday ? 5 : 6', cost: 5 },
    { source: 'holiday ? 1 : workday ? 2 : 3', cost: 2 },
    { source: 'holiday ? 1 : 2', cost: 2 },
    { source: 'holiday ? 1 : 2', cost: 1, vars: { holiday: true } },
  ];
  for (const item of cases) {
    const result = evaluateValue(item.source, item.vars);
    assert.equal(result.cost, item.cost, item.source);
    assert.equal(result.tier, item.tier ?? '', item.source);
  }
});

test('短路求值与三元分支：被放弃的一侧不求值', () => {
  assert.deepEqual(evaluateValue('holiday ? 1 : 1 / 0', { holiday: true }), { cost: 1, tier: '' });
  const falseBranch = evaluateFailure('holiday ? 1 : 1 / 0', { holiday: false });
  assert.equal(falseBranch.message, '除数为 0');
  assert.equal(falseBranch.index, 16);
  assert.deepEqual(evaluateValue('holiday || (1 / 0 > 0) ? 1 : 2', { holiday: true }), {
    cost: 1,
    tier: '',
  });
  assert.equal(
    evaluateFailure('holiday || (1 / 0 > 0) ? 1 : 2', { holiday: false }).message,
    '除数为 0',
  );
  assert.deepEqual(evaluateValue('holiday && (1 / 0 > 0) ? 1 : 2', { holiday: false }), {
    cost: 2,
    tier: '',
  });
  assert.equal(
    evaluateFailure('holiday && (1 / 0 > 0) ? 1 : 2', { holiday: true }).message,
    '除数为 0',
  );
});

test('类型规则：数字/布尔、比较/相等/逻辑、三元分支与顶层必须数字', () => {
  assertParseCases(TYPE_CASES);
});

test('禁止语法与注入：精确错误码、中文消息、位置与长度', () => {
  assertParseCases(BANNED_CASES);
});

test('错误位置按 Unicode 码点计算（emoji/代理对/中文）', () => {
  assertParseCases(CODEPOINT_CASES);
  // 😀 在 UTF-16 中占 2 个码元（整串 19）；foo 位于码点 15 / UTF-16 16。
  assert.equal('tier("😀", 1) + foo'.length, 19);
});

test('tier 档位标签：1–32 码点、仅字符串字面量、禁控制/引号/反斜杠', () => {
  const label32 = '😀'.repeat(32);
  const ast = parseExpression(`tier("${label32}", 1)`);
  assert.ok(ast.args);
  assert.equal(ast.args[0].value, label32);
  assert.equal(ast.args[0].length, 34);
  assert.deepEqual(evaluateValue(`tier("${label32}", 1)`), { cost: 1, tier: label32 });
  assert.deepEqual(evaluateValue('tier("峰时", fixed(2))'), { cost: 2, tier: '峰时' });
  assertParseCases(TIER_INVALID_CASES);
});

test('fixed 字面量规则与函数参数个数/未知函数', () => {
  assert.deepEqual(evaluateValue('fixed(1.5)'), { cost: 1.5, tier: '' });
  assert.deepEqual(evaluateValue('fixed(0)'), { cost: 0, tier: '' });
  assert.deepEqual(evaluateValue('fixed(1000000000) * 0'), { cost: 0, tier: '' });
  assertParseCases(FIXED_INVALID_CASES);
  assertParseCases(ARITY_INVALID_CASES);
});

test('字符数上限 2,000 码点（trim 后）与 emoji 计数', () => {
  const at2000 = `1${' '.repeat(1997)}+1`;
  assert.equal(at2000.length, 2000);
  assert.equal(parseExpression(at2000).type, 'binary');
  const at2001 = `1${' '.repeat(1998)}+1`;
  assert.equal(at2001.length, 2001);
  assert.deepEqual(parseFailure(at2001), {
    message: '表达式不能超过 2,000 个字符',
    index: 2000,
    length: 1,
  });
  assert.deepEqual(parseFailure('😀'.repeat(2001)), {
    message: '表达式不能超过 2,000 个字符',
    index: 2000,
    length: 1,
  });
  assert.deepEqual(parseFailure('😀'.repeat(2000)), {
    message: '无法识别的字符 `😀`',
    index: 0,
    length: 1,
  });
});

test('节点上限 500 与深度上限 32 边界', () => {
  const terms = (count: number) => Array.from({ length: count }, () => '1').join('+');
  assert.equal(parseExpression(terms(250)).type, 'binary');
  assert.deepEqual(parseFailure(terms(251)), {
    message: '表达式过于复杂（超过 500 个节点）',
    index: 499,
    length: 1,
  });
  assert.equal(parseExpression(`-1+${terms(249)}`).type, 'binary');
  assert.deepEqual(parseFailure(`--1+${terms(249)}`), {
    message: '表达式过于复杂（超过 500 个节点）',
    index: 499,
    length: 1,
  });
  const nest = (count: number) => `${'('.repeat(count)}1${')'.repeat(count)}`;
  assert.equal(parseExpression(nest(32)).type, 'number');
  assert.deepEqual(parseFailure(nest(33)), {
    message: '表达式嵌套过深（超过 32 层）',
    index: 32,
    length: 1,
  });
  assert.equal(parseExpression(`${'-'.repeat(32)}1`).type, 'unary');
  assert.deepEqual(parseFailure(`${'-'.repeat(33)}1`), {
    message: '表达式嵌套过深（超过 32 层）',
    index: 32,
    length: 1,
  });
});

test('字面量上限 1e9 与负数前缀', () => {
  assert.equal(parseExpression('1000000000').type, 'number');
  assert.deepEqual(parseFailure('1000000001'), {
    message: '数值字面量不能超过 1,000,000,000',
    index: 0,
    length: 10,
  });
  assert.deepEqual(parseFailure('p + 1000000001'), {
    message: '数值字面量不能超过 1,000,000,000',
    index: 4,
    length: 10,
  });
  assert.deepEqual(parseFailure('-1000000001'), {
    message: '数值字面量不能超过 1,000,000,000',
    index: 1,
    length: 10,
  });
});

test('求值步数 20,000 上限（手工 AST 边界）', () => {
  // parser 节点上限 500，正常情况下步数不可达；手工 AST 验证 evaluateAst 仍强制 20,000 步。
  assert.deepEqual(evaluateAst(manualCall(19999), BASE_VARS), { cost: 1, tier: '' });
  const steps = expectEvaluationError(() => evaluateAst(manualCall(20000), BASE_VARS));
  assert.equal(steps.message, '表达式求值步数超过 20,000');
  assert.equal(steps.index, 0);
  assert.equal(steps.length, 1);
});

test('结果上限/负数/除零拒绝对齐', () => {
  assert.deepEqual(evaluateValue('1000000'), { cost: 1_000_000, tier: '' });
  const tooBig = evaluateFailure('1000000.0001');
  assert.equal(tooBig.message, '表达式结果超过 1,000,000 元/次上限');
  assert.deepEqual([tooBig.index, tooBig.length], [0, 12]);
  const big = evaluateFailure('2000000');
  assert.equal(big.message, '表达式结果超过 1,000,000 元/次上限');
  assert.deepEqual([big.index, big.length], [0, 7]);
  const negative = evaluateFailure('0 - 1');
  assert.equal(negative.message, '表达式结果不能为负数');
  assert.deepEqual([negative.index, negative.length], [2, 1]);
  assert.deepEqual(evaluateValue('1 - 1'), { cost: 0, tier: '' });
  assert.deepEqual(evaluateValue('abs(0 - 5)'), { cost: 5, tier: '' });
  assert.deepEqual(evaluateValue('max(0 - 5, 0)'), { cost: 0, tier: '' });
  assert.equal(evaluateFailure('1 / 0').message, '除数为 0');
  assert.equal(evaluateFailure('1 % 0').message, '取模除数为 0');
  assert.equal(evaluateFailure('1 / (p - 1.5)').message, '除数为 0');
  assert.equal(evaluateFailure('1/0').index, 1);
});

test('非有限值、溢出与缺失变量求值错误', () => {
  const overflow = evaluateFailure(`1000000000${' * 1000000000'.repeat(40)}`);
  assert.equal(overflow.message, '结果不是有限数字');
  assert.deepEqual([overflow.index, overflow.length], [440, 1]);
  const missing = expectEvaluationError(() => evaluateAst(parseExpression('p'), {}));
  assert.equal(missing.message, '表达式结果不是有限数字');
  const missingPlus = expectEvaluationError(() => evaluateAst(parseExpression('p + 1'), {}));
  assert.equal(missingPlus.message, '结果不是有限数字');
  const nan = expectEvaluationError(() => evaluateAst(parseExpression('p + 1'), { p: Number.NaN }));
  assert.equal(nan.message, '结果不是有限数字');
});

test('validateExpression：归一化、缺失年份 warning、试算错误包装与码点长度', () => {
  const validated = validateExpression('  1 + p  ');
  assert.equal(validated.normalized, '1 + p');
  assert.equal(validated.length, 5);
  assert.equal(validated.ast.type, 'binary');
  assert.deepEqual(validated.warnings, ['2028 年节假日数据缺失，已按非节假日/周一至周五处理']);
  assert.deepEqual(validateExpression('1').warnings, validated.warnings);
  const emojiExpr = 'tier("😀", 1)';
  const emojiValidated = validateExpression(emojiExpr);
  assert.equal(emojiValidated.length, 12);
  assert.equal(emojiExpr.length, 13);
  const divZero = expectExpressionError(() => validateExpression('1/0'));
  assert.equal(divZero.message, '试算失败（场景：全 0）：除数为 0');
  assert.deepEqual([divZero.index, divZero.length], [1, 1]);
  const tooBig = expectExpressionError(() => validateExpression('2000000'));
  assert.equal(tooBig.message, '试算结果超过 1,000,000 元/次上限（场景：全 0）');
  assert.deepEqual([tooBig.index, tooBig.length], [0, 7]);
  const negative = expectExpressionError(() => validateExpression('0 - 1'));
  assert.equal(negative.message, '试算结果不能为负数（场景：全 0）');
  assert.deepEqual([negative.index, negative.length], [2, 1]);
  const unknown = expectExpressionError(() => validateExpression('foo + 1'));
  assert.equal(unknown.message, '未知变量 `foo`');
  assert.deepEqual([unknown.index, unknown.length], [0, 3]);
  expectExpressionError(() => validateExpression(''));
});

test('previewPricingExpression：固定时间样本与 11 键变量', () => {
  const time = '2026-01-05T01:00:00.000Z';
  const usage = { input: 1000, output: 500, cacheRead: 200, cacheWrite: 0, protocol: 'anthropic' };
  const preview = previewPricingExpression({ expression: PEAK_EXPRESSION, usage, time });
  assert.equal(preview.cost, 0.006008);
  assert.equal(preview.tier, 'peak');
  assert.equal(preview.holiday, false);
  assert.equal(preview.workday, true);
  assert.equal(preview.time, '2026-01-05 09:00');
  assert.equal(preview.weekday, 1);
  assert.deepEqual(preview.variables, {
    p: 0.001,
    c: 0.0005,
    cr: 0.0002,
    cc: 0,
    len: 1200,
    hour: 9,
    minute: 0,
    weekday: 1,
    month: 1,
    day: 5,
    date: 20260105,
  });
  assert.deepEqual(Object.keys(preview.variables).sort(), PREVIEW_KEYS);
});

test('previewPricingExpression：单位样例展开 17 键并计算费用', () => {
  const time = '2026-01-05T01:00:00.000Z';
  const withUnits = previewPricingExpression({
    expression: 'chars + audioSeconds + images + videoSeconds + units + requests',
    time,
    usage: {
      characters: 2,
      audioSeconds: 3.5,
      images: 4,
      videoSeconds: 5.5,
      units: 6,
      requests: 7,
    },
  });
  assert.equal(withUnits.cost, 28);
  assert.deepEqual(Object.keys(withUnits.variables).sort(), PREVIEW_UNIT_KEYS);
  assert.equal(withUnits.variables.chars, 2);
  assert.equal(withUnits.variables.audioSeconds, 3.5);
  assert.equal(withUnits.variables.images, 4);
  assert.equal(withUnits.variables.videoSeconds, 5.5);
  assert.equal(withUnits.variables.units, 6);
  assert.equal(withUnits.variables.requests, 7);
  const zeroUnit = previewPricingExpression({
    expression: 'p',
    time,
    usage: { characters: 0 },
  });
  assert.equal(Object.keys(zeroUnit.variables).length, 17);
});

test('previewPricingExpression：OpenAI 计费输入扣缓存读且 len 保留完整输入', () => {
  const preview = previewPricingExpression({
    expression: 'p * 1000 + len / 1000000',
    time: '2026-01-05T01:00:00.000Z',
    usage: { input: 1000, output: 0, cacheRead: 200, cacheWrite: 100, protocol: 'openai' },
  });
  assert.equal(preview.cost, 0.8011);
  assert.equal(preview.usage.billableInput, 800);
  assert.equal(preview.variables.p, 0.0008);
  assert.equal(preview.variables.len, 1100);
});

test('previewPricingExpression：非法表达式/用量/时间错误统一 invalid_expression', () => {
  for (const [input, message, index, length] of PREVIEW_ERROR_CASES) {
    const error = expectExpressionError(() => previewPricingExpression(input));
    assert.deepEqual(
      { message: error.message, index: error.index, length: error.length },
      { message, index, length },
    );
  }
});

test('保存校验、试算、请求求值共用同一 AST/求值结果', () => {
  const time = '2026-01-05T01:00:00.000Z';
  const usage = { input: 1000, output: 500, cacheRead: 200, cacheWrite: 0, protocol: 'anthropic' };
  const validated = validateExpression(PEAK_EXPRESSION);
  assert.deepEqual(compileExpression(PEAK_EXPRESSION), validated.ast);
  assert.deepEqual(parseExpression(PEAK_EXPRESSION), validated.ast);
  const built = buildRequestVariables(usage, time);
  const direct = evaluateAst(validated.ast, built.variables);
  const preview = previewPricingExpression({ expression: PEAK_EXPRESSION, usage, time });
  const request = evaluateRequestExpression(validated.ast, usage, time);
  assert.deepEqual(direct, { cost: 0.006008, tier: 'peak' });
  assert.equal(preview.cost, direct.cost);
  assert.equal(preview.tier, direct.tier);
  assert.equal(request.ok, true);
  assert.equal(request.cost, direct.cost);
  assert.equal(request.tier, direct.tier);
  assert.equal(request.holiday, false);
  assert.equal(request.workday, true);
  assert.equal(request.missingYear, null);
  assert.deepEqual(request.variables, built.variables);
  assert.equal(Object.keys(request.variables).length, 19);
});

test('请求求值失败降级与非对话单位变量', () => {
  const time = '2026-01-05T01:00:00.000Z';
  const failed = evaluateRequestExpression(parseExpression('1/0'), { input: 1 }, time);
  assert.equal(failed.ok, false);
  assert.equal(failed.message, '除数为 0');
  assert.deepEqual([failed.index, failed.length], [1, 1]);
  assert.ok(failed.error instanceof ExpressionEvaluationError);
  const unit = evaluateRequestExpression(
    parseExpression('units * 0.5'),
    { billingUnit: 'characters', characters: 123, requests: 1 },
    time,
  );
  assert.equal(unit.ok, true);
  assert.equal(unit.cost, 61.5);
  assert.equal(unit.variables.chars, 123);
  assert.equal(unit.variables.units, 123);
  assert.equal(unit.variables.requests, 1);
});

test('历史表达式兼容与缺失年份求值降级', () => {
  for (const [source, overrides, cost, tier] of HISTORY_CASES) {
    const result = evaluateValue(source, overrides);
    assert.equal(result.cost, cost, source);
    assert.equal(result.tier, tier, source);
  }
  const missingYear = evaluateRequestExpression(
    parseExpression('holiday ? 1 : 2'),
    { input: 1 },
    '2028-01-01T02:00:00.000Z',
  );
  assert.equal(missingYear.ok, true);
  assert.equal(missingYear.cost, 2);
  assert.equal(missingYear.holiday, false);
  assert.equal(missingYear.workday, false);
  assert.equal(missingYear.missingYear, 2028);
});

test('既有计费模式与费用计算口径稳定（6 位小数/上限/null）', () => {
  assert.deepEqual(BILLING_MODES, ['usage', 'per_request', 'per_unit', 'expression']);
  assert.equal(normalizeBillingMode(' expression '), 'expression');
  assert.equal(normalizeBillingMode('bogus'), 'usage');
  assert.equal(isValidBillingMode('per_unit'), true);
  assert.equal(isValidBillingMode('per_token'), false);
  assert.equal(MAX_BILLING_COST, 1_000_000_000_000);
  const usageCost = usageModeCost(
    { input: 2, output: 8, request: 1, multiplier: 2 },
    { billableInputTokens: 1_000_000, outputTokens: 500_000, billableRequests: 2 },
  );
  assert.equal(usageCost, 16);
  assert.equal(perRequestModeCost({ request: 0.25 }, 4), 1);
  assert.equal(perUnitModeCost({ unitSize: 3, unitPrice: 0.1, multiplier: 1 }, 10), 0.333333);
  assert.equal(perUnitModeCost({ unitSize: 3, unitPrice: 0.1 }, -1), null);
  assert.equal(perUnitModeCost({ unitSize: 3, unitPrice: 0.1 }, Number.POSITIVE_INFINITY), null);
  assert.equal(perUnitModeCost({ unitSize: 3, unitPrice: 0.1 }, Number.NaN), null);
  assert.equal(perUnitModeCost({ unitPrice: 1e12 }, 1e6), null);
});

test('pricing 源码静态边界：无 eval/new Function/vm/env/console/Math.random 且仅相对导入', () => {
  const files = fs
    .readdirSync(PRICING_DIR)
    .filter((name) => name.endsWith('.ts'))
    .sort();
  assert.ok(files.includes('lexer.ts'));
  assert.ok(files.includes('parser.ts'));
  assert.ok(files.includes('evaluate.ts'));
  const forbidden: Array<[RegExp, string]> = [
    [/\beval\s*\(/, 'eval('],
    [/\bnew\s+Function\b/, 'new Function'],
    [/node:vm|['"]vm['"]/, 'vm'],
    [/\bprocess\.env\b/, 'process.env'],
    [/\bconsole\./, 'console.'],
    [/\bMath\.random\s*\(/, 'Math.random'],
  ];
  for (const file of files) {
    const source = stripComments(fs.readFileSync(path.join(PRICING_DIR, file), 'utf8'));
    for (const [pattern, label] of forbidden) {
      assert.equal(pattern.test(source), false, `${file} 不应包含 ${label}`);
    }
    const specifiers = [...source.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    const sideEffects = [...source.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    for (const specifier of [...specifiers, ...sideEffects]) {
      assert.ok(specifier.startsWith('.'), `${file} 仅允许相对导入：${specifier}`);
    }
    assert.equal(/\bimport\s*\(/.test(source), false, `${file} 不应有动态 import`);
  }
});
