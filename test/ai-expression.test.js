import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-expression-test-'));
process.env.DATA_DIR = dataDir;

const {
  validateExpression,
  previewPricingExpression,
  buildRequestVariables,
  billableInputTokens,
  normalizeBillingProtocol,
  ExpressionError,
} = await import('../src/shared/ai/pricing/index.js');
const {
  BUILTIN_HOLIDAYS,
  BUILTIN_HOLIDAY_VERSION,
  BUILTIN_HOLIDAY_SOURCE,
  validateHolidayOverrides,
  resolveHolidayDay,
  parseBeijingTime,
} = await import('../src/shared/ai/holidays/index.js');
const {
  loadHolidayCalendar,
  resolveRequestDay,
  describeHolidayCalendar,
  saveHolidayOverrides,
  resetHolidayOverrides,
} = await import('../src/modules/holidays/service.js');
const { db } = await import('../src/db.js');

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const DECLARED_YEARS = [2026, 2027];

function expressionError(fn) {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof ExpressionError, `应抛出 ExpressionError，实际：${error}`);
    assert.ok(typeof error.message === 'string' && error.message.length > 0);
    assert.ok(Number.isInteger(error.index) && error.index >= 0, `index 非法：${error.index}`);
    assert.ok(Number.isInteger(error.length) && error.length >= 1, `length 非法：${error.length}`);
    return error;
  }
  assert.fail('表达式应被拒绝，但校验通过');
}

test('表达式默认样例：token 变量单位、len、北京时间与峰谷边界', () => {
  const at = createExpressionPreview();
  assertPeakExpressionPreview(at);
  assertExpressionBoundaries(at);
});

function createExpressionPreview() {
  const peak = [
    'weekday >= 1 && weekday <= 5 && !holiday',
    '&& ((hour >= 9 && hour < 12) || (hour >= 14 && hour < 18))',
    '? tier("peak", p * 2 + c * 8 + cr * 0.04)',
    ': tier("offpeak", p * 1 + c * 4 + cr * 0.02)',
  ].join(' ');
  const usage = { input: 1000, output: 500, cacheRead: 200, cacheWrite: 0 };
  const at = (time) =>
    previewPricingExpression({ expression: peak, usage, time });
  return at;
}

function assertPeakExpressionPreview(at) {
  const peakResult = at('2026-01-05 09:00');
  assert.equal(peakResult.cost, 0.006008);
  assert.equal(peakResult.tier, 'peak');
  assert.equal(peakResult.holiday, false);
  assert.equal(peakResult.workday, true);
  assert.deepEqual(
    {
      p: peakResult.variables.p,
      c: peakResult.variables.c,
      cr: peakResult.variables.cr,
      cc: peakResult.variables.cc,
      len: peakResult.variables.len,
      hour: peakResult.variables.hour,
      minute: peakResult.variables.minute,
      weekday: peakResult.variables.weekday,
      month: peakResult.variables.month,
      day: peakResult.variables.day,
      date: peakResult.variables.date,
    },
    {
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
    }
  );
}

function assertExpressionBoundaries(at) {
  // UTC 01:00 = 北京 09:00；时间按 Asia/Shanghai 解释。
  const utc = at('2026-01-05T01:00:00.000Z');
  assert.equal(utc.cost, 0.006008);
  assert.equal(utc.tier, 'peak');
  assert.equal(utc.time, '2026-01-05 09:00');

  const boundaries = [
    ['2026-01-05 08:59', 'offpeak'],
    ['2026-01-05 09:00', 'peak'],
    ['2026-01-05 11:59', 'peak'],
    ['2026-01-05 12:00', 'offpeak'],
    ['2026-01-05 13:59', 'offpeak'],
    ['2026-01-05 14:00', 'peak'],
    ['2026-01-05 17:59', 'peak'],
    ['2026-01-05 18:00', 'offpeak'],
    ['2026-01-05 23:59', 'offpeak'],
    ['2026-01-06 00:00', 'offpeak'],
    ['2026-01-03 10:00', 'offpeak'],
    ['2026-02-17 10:00', 'offpeak'],
    ['2026-02-14 10:00', 'offpeak'],
    ['2026-10-01 10:00', 'offpeak'],
    ['2027-02-05 10:00', 'offpeak'],
    ['2028-01-03 10:00', 'peak'],
  ];
  for (const [time, expected] of boundaries) {
    const result = at(time);
    assert.equal(result.tier, expected, `${time} 应命中 ${expected}`);
  }
  assert.equal(at('2026-02-17 10:00').holiday, true);
  assert.equal(at('2026-02-17 10:00').workday, false);
  assert.equal(at('2026-02-14 10:00').holiday, false);
  assert.equal(at('2026-02-14 10:00').workday, true);
  assert.deepEqual(
    at('2026-01-05 09:00').warnings,
    [],
    '2026 试算不应带出内部样例的 2028 缺失年份 warning'
  );
  assert.deepEqual(
    at('2027-02-05 10:00').warnings,
    [],
    '2027 试算不应带出内部样例的 2028 缺失年份 warning'
  );
  assert.ok(
    at('2028-01-03 10:00').warnings.some((message) => message.includes('2028 年节假日数据缺失')),
    '未知年份必须给出 warning'
  );
}

test('workday 变体：调休补班周末按工作日计高峰', () => {
  const expression = [
    'workday',
    '&& ((hour >= 9 && hour < 12) || (hour >= 14 && hour < 18))',
    '? tier("peak", fixed(0.01))',
    ': tier("offpeak", fixed(0.02))',
  ].join(' ');
  const at = (time) => previewPricingExpression({ expression, time });
  assert.equal(at('2026-02-14 10:00').tier, 'peak', '补班周六按 workday 命中高峰');
  assert.equal(at('2026-02-17 10:00').tier, 'offpeak', '春节假期不按工作日');
  assert.equal(at('2026-01-05 10:00').tier, 'peak');
  assert.equal(at('2026-01-04 10:00').tier, 'peak', '2026-01-04 调休上班');
  assert.equal(at('2026-01-03 10:00').tier, 'offpeak');
});

test('表达式语法、类型、白名单与复杂度拒绝，且错误可定位', () => {
  const cases = [
    ['p * (c + 1', /缺少右括号/],
    ['foo + 1', /未知变量 `foo`/, 0, 3],
    ['bar(1)', /未知函数 `bar`/],
    ['holiday + 1', /类型不匹配/],
    ['tier(p, 1)', /tier 档位名/],
    ['tier("", 1)', /tier 档位名/],
    [`tier("${'a'.repeat(33)}", 1)`, /tier 档位名/],
    ['fixed(p)', /fixed 金额/],
    ['fixed(-1)', /fixed 金额/],
    ['fixed(1 + 1)', /fixed 金额/],
    ['max(1)', /需要 2 个参数/],
    ['max(1, 2, 3)', /需要 2 个参数/],
    ['max(1, holiday)', /参数必须是数字/],
    ['tier("a", holiday)', /参数必须是数字/],
    ['abs(holiday)', /参数必须是数字/],
    ['p = 1', /不支持赋值/],
    ['p +', /表达式不完整|无法识别/],
    ['1 ? 2 : 3', /三元表达式条件必须是布尔值/],
    ['holiday ? 1 : workday', /两个分支类型必须一致/],
    ['holiday == 1', /类型不匹配/],
    ['!p', /类型不匹配/],
    ['p ** 2', /不支持幂运算/],
    ['1 & 2', /不支持按位运算/],
    ['1 | 2', /不支持按位运算/],
    ['p, c', /逗号表达式/],
    ['true ? 1 : 2', /未知变量 `true`/],
    ['"hello"', /字符串只能作为 tier/],
    ['tier("a\\"b", 1)', /字符串不支持转义/],
    ['1e3', /科学计数法/],
    ['1.2.3', /多个小数点/],
    ['1abc', /数字后不能紧跟字母/],
    [';', /不支持分号/],
    ['@', /无法识别的字符/],
  ];
  for (const [source, pattern, index, length] of cases) {
    const error = expressionError(() => validateExpression(source));
    assert.match(error.message, pattern, `${source} 的错误消息`);
    if (index !== undefined) assert.equal(error.index, index, `${source} 的 index`);
    if (length !== undefined) assert.equal(error.length, length, `${source} 的 length`);
  }
});

test('表达式安全红线：注入、属性访问、下标、反引号、注释、字符串拼接全部拒绝', () => {
  const injections = [
    'eval("1")',
    'new Function("return 1")()',
    'constructor',
    '__proto__',
    'prototype',
    'process.env',
    'process',
    'require("fs")',
    'globalThis',
    'import("fs")',
    'p.toString()',
    'p.constructor',
    'p["x"]',
    'p[0]',
    '`x`',
    '// comment\n1',
    '/* comment */ 1',
    '# comment',
    'p + "x"',
    'tier("a" + "b", 1)',
    'this',
    'window',
    'document',
    'Function',
    'setTimeout',
  ];
  for (const source of injections) {
    expressionError(() => validateExpression(source));
  }

  // 静态确认引擎源码没有调用动态执行路径（注释里出现说明文字不算调用）。
  const pricingDir = new URL('../src/shared/ai/pricing/', import.meta.url);
  const source = fs
    .readdirSync(pricingDir)
    .filter((name) => name.endsWith('.js'))
    .map((name) => fs.readFileSync(new URL(name, pricingDir), 'utf8'))
    .join('\n');
  assert.ok(!/\beval\s*\(/.test(source), '不得调用 eval(');
  assert.ok(!/\bnew\s+Function\s*\(/.test(source), '不得调用 new Function(');
  assert.ok(!/from\s+['"]node:vm['"]/.test(source), '不得引入 node:vm');
  assert.ok(!/require\s*\(\s*['"]vm['"]/.test(source), '不得 require vm');
  assert.ok(!/\bimport\s*\(/.test(source), '不得动态 import');
});

test('表达式长度、节点、深度、字面量与结果上限', () => {
  assert.match(expressionError(() => validateExpression('1 + '.repeat(1000) + '1')).message, /不能超过 2,000 个字符/);
  assert.match(expressionError(() => validateExpression('('.repeat(33) + '1' + ')'.repeat(33))).message, /嵌套过深/);
  assert.match(
    expressionError(() => validateExpression(Array(502).fill('1').join('+'))).message,
    /节点/
  );
  assert.match(expressionError(() => validateExpression('1000000001')).message, /字面量不能超过/);
  assert.match(expressionError(() => validateExpression('-1')).message, /不能为负数/);
  assert.match(expressionError(() => validateExpression('1/0')).message, /除数为 0/);
  assert.match(expressionError(() => validateExpression('0/0')).message, /除数为 0/);
  assert.match(expressionError(() => validateExpression('fixed(1000001)')).message, /上限/);
  assert.match(expressionError(() => validateExpression('1000000.1')).message, /试算结果超过/);
  assert.match(expressionError(() => validateExpression('')).message, /不能为空/);
  assert.match(expressionError(() => validateExpression('   ')).message, /不能为空/);

  // 恰好 2,000 字符、500 节点以内、32 层与 1,000,000 结果上限可通过。
  const maxExpression = `fixed(${1000000})`;
  assert.equal(previewPricingExpression({ expression: maxExpression }).cost, 1_000_000);
  const exactly32 = '('.repeat(32) + '1' + ')'.repeat(32);
  assert.doesNotThrow(() => validateExpression(exactly32));
  const borderline = Array(250).fill('1').join('+');
  assert.doesNotThrow(() => validateExpression(borderline));
  const longButValid = `1${' '.repeat(1996)}+ 1`;
  assert.equal(Array.from(longButValid).length, 2000);
  assert.doesNotThrow(() => validateExpression(longButValid));
  const exactly2000 = `1${' '.repeat(1997)}+1`;
  assert.equal(Array.from(exactly2000).length, 2000);
  assert.doesNotThrow(() => validateExpression(exactly2000), '2,000 字符边界应允许');
});

test('运算语义、短路、三元、函数与 tier 最后命中', () => {
  const evalAt = (expression, time = '2026-01-05 09:00') =>
    previewPricingExpression({ expression, time });
  assert.equal(evalAt('1 + 2 * 3').cost, 7);
  assert.equal(evalAt('(1 + 2) * 3').cost, 9);
  assert.equal(evalAt('10 % 3').cost, 1);
  assert.equal(evalAt('-0 + abs(-2)').cost, 2);
  assert.equal(evalAt('ceil(1.2) + floor(1.8)').cost, 3);
  assert.equal(evalAt('max(1, 2) + min(3, 4)').cost, 5);
  assert.equal(evalAt('1 < 2 ? 3 : 4').cost, 3);
  assert.equal(evalAt('1 >= 2 ? 3 : 1 <= 2 ? 4 : 5').cost, 4);
  assert.equal(evalAt('holiday == workday ? 1 : 2').cost, 2);
  assert.equal(evalAt('holiday != workday ? 1 : 2').cost, 1);
  // 短路必须阻止未执行分支的除零。
  assert.equal(evalAt('(1 > 0 || 1 / 0 > 0) ? 1 : 2').cost, 1);
  assert.equal(evalAt('(1 < 0 && 1 / 0 > 0) ? 1 : 2').cost, 2);
  // tier 多次调用以最后执行者为准。
  const tier = evalAt('tier("first", 1) + tier("last", 2)');
  assert.equal(tier.cost, 3);
  assert.equal(tier.tier, 'last');
  // fixed 可与 token 项混用。
  const mixed = previewPricingExpression({
    expression: 'fixed(0.01) + p * 2 + c * 8 + cr * 0.04 + cc * 2',
    usage: { input: 1000, output: 500, cacheRead: 200, cacheWrite: 100 },
    time: '2026-01-05 09:00',
  });
  assert.equal(mixed.cost, 0.016208);
  assert.equal(mixed.variables.cc, 0.0001);
});

test('OpenAI 缓存变量：p 扣除缓存，len 为完整输入；Anthropic 不扣减', () => {
  const openai = buildRequestVariables(
    {
      input: 1_200_000,
      output: 500_000,
      cacheRead: 200_000,
      cacheWrite: 100_000,
      protocol: 'openai',
    },
    '2026-01-05T01:00:00.000Z'
  );
  assert.equal(openai.billableInput, 1_000_000);
  assert.equal(openai.variables.p, 1);
  assert.equal(openai.variables.cr, 0.2);
  assert.equal(openai.variables.cc, 0.1);
  assert.equal(openai.variables.len, 1_300_000);

  const anthropic = buildRequestVariables(
    {
      input: 1_200_000,
      output: 500_000,
      cacheRead: 200_000,
      cacheWrite: 100_000,
      protocol: 'anthropic',
    },
    '2026-01-05T01:00:00.000Z'
  );
  assert.equal(anthropic.billableInput, 1_200_000);
  assert.equal(anthropic.variables.len, 1_500_000);

  assert.equal(normalizeBillingProtocol('', '/v1/chat/completions'), 'openai');
  assert.equal(normalizeBillingProtocol('', '/v1/responses/compact'), 'openai');
  assert.equal(normalizeBillingProtocol('', '/v1/messages'), 'anthropic');
  assert.equal(normalizeBillingProtocol('', '/v1/unknown'), 'anthropic');
  assert.equal(
    billableInputTokens({ input: 100, cacheRead: 200, protocol: 'openai' }),
    0
  );
});

test('试算接口错误：未知变量、非法样例与非法时间均带 index/length', () => {
  const unknown = expressionError(() =>
    previewPricingExpression({ expression: 'foo + 1' })
  );
  assert.match(unknown.message, /未知变量/);
  assert.equal(unknown.index, 0);
  assert.equal(unknown.length, 3);

  const badUsage = expressionError(() =>
    previewPricingExpression({
      expression: 'p * 2',
      usage: { input: -1 },
    })
  );
  assert.match(badUsage.message, /非负整数/);

  const fractional = expressionError(() =>
    previewPricingExpression({
      expression: 'p * 2',
      usage: { input: 1.5 },
    })
  );
  assert.match(fractional.message, /非负整数/);

  const badTime = expressionError(() =>
    previewPricingExpression({ expression: 'p * 2', time: '2026-13-01 09:00' })
  );
  assert.match(badTime.message, /时间无效/);

  const badRuntime = expressionError(() =>
    previewPricingExpression({ expression: 'fixed(0.01) / c', time: '2026-01-05 09:00' })
  );
  assert.match(badRuntime.message, /除数为 0/);

  // 试算不落库。
  const before = db.prepare('SELECT COUNT(*) AS n FROM resources').get().n;
  previewPricingExpression({ expression: 'fixed(0.01)', time: '2026-01-05 09:00' });
  const after = db.prepare('SELECT COUNT(*) AS n FROM resources').get().n;
  assert.equal(after, before);
});

test('内置 2026/2027 节假日表逐日与调休口径正确', () => {
  assertBuiltinHolidayTables();
  assertHolidayWorkdayResolve();
});

function assertBuiltinHolidayTables() {
  assert.equal(BUILTIN_HOLIDAY_VERSION, 'builtin-2026-2027.1');
  assert.equal(BUILTIN_HOLIDAY_SOURCE, '国务院办公厅');
  assert.deepEqual(Object.keys(BUILTIN_HOLIDAYS).map(Number).sort(), DECLARED_YEARS);

  const expected = {
    2026: {
      holidays: [
        '2026-01-01', '2026-01-02', '2026-01-03',
        '2026-02-15', '2026-02-16', '2026-02-17', '2026-02-18', '2026-02-19',
        '2026-02-20', '2026-02-21', '2026-02-22', '2026-02-23',
        '2026-04-04', '2026-04-05', '2026-04-06',
        '2026-05-01', '2026-05-02', '2026-05-03', '2026-05-04', '2026-05-05',
        '2026-06-19', '2026-06-20', '2026-06-21',
        '2026-09-25', '2026-09-26', '2026-09-27',
        '2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04', '2026-10-05',
        '2026-10-06', '2026-10-07',
      ],
      workdays: [
        '2026-01-04', '2026-02-14', '2026-02-28', '2026-05-09',
        '2026-09-20', '2026-10-10',
      ],
    },
    2027: {
      holidays: [
        '2027-01-01', '2027-01-02', '2027-01-03',
        '2027-02-05', '2027-02-06', '2027-02-07', '2027-02-08', '2027-02-09',
        '2027-02-10', '2027-02-11', '2027-02-12', '2027-02-13',
        '2027-04-03', '2027-04-04', '2027-04-05',
        '2027-05-01', '2027-05-02', '2027-05-03', '2027-05-04', '2027-05-05',
        '2027-06-09',
        '2027-09-15',
        '2027-10-01', '2027-10-02', '2027-10-03', '2027-10-04', '2027-10-05',
        '2027-10-06', '2027-10-07',
      ],
      workdays: [
        '2027-01-31', '2027-02-14', '2027-05-08',
        '2027-09-26', '2027-10-09',
      ],
    },
  };
  for (const year of DECLARED_YEARS) {
    assert.deepEqual(BUILTIN_HOLIDAYS[year].holidays, expected[year].holidays, `${year} 放假日`);
    assert.deepEqual(BUILTIN_HOLIDAYS[year].workdays, expected[year].workdays, `${year} 调休日`);
    const holidays = new Set(BUILTIN_HOLIDAYS[year].holidays);
    for (const date of BUILTIN_HOLIDAYS[year].workdays) {
      assert.ok(!holidays.has(date), `${date} 不能同时是 holiday 与 workday`);
    }
  }
}

function assertHolidayWorkdayResolve() {
  // 假期内周末仍是 holiday；调休补班 holiday=false、workday=true。
  for (const [date, holiday, workday] of [
    ['2026-01-01', true, false],
    ['2026-01-04', false, true],
    ['2026-02-14', false, true],
    ['2026-02-17', true, false],
    ['2026-02-21', true, false],
    ['2026-02-28', false, true],
    ['2026-10-01', true, false],
    ['2026-10-10', false, true],
    ['2027-02-06', true, false],
    ['2027-02-14', false, true],
    ['2027-06-09', true, false],
  ]) {
    const resolved = resolveRequestDay(`${date} 10:00`);
    assert.equal(resolved.holiday, holiday, `${date} holiday`);
    assert.equal(resolved.workday, workday, `${date} workday`);
    assert.equal(resolved.missingYear, null, `${date} 不应缺失年份`);
  }
}

test('节假日覆盖 JSON：校验、按年替换、非法值不覆盖旧数据、恢复内置', () => {
  assertHolidayOverrideSave();
  assertHolidayOverrideInvalidCases();
  assertHolidayOverrideLimits();
});

function assertHolidayOverrideSave() {
  resetHolidayOverrides();
  const valid = {
    version: 'custom-2028.1',
    source: '国务院办公厅',
    years: {
      2028: {
        holidays: ['2028-01-01', '2028-01-02'],
        workdays: ['2028-01-03'],
      },
    },
  };
  const before = validateHolidayOverrides(JSON.stringify(valid));
  assert.equal(before.ok, true);
  assert.deepEqual(before.warnings, []);
  assert.deepEqual(before.value.years['2028'].holidays, ['2028-01-01', '2028-01-02']);

  const saved = saveHolidayOverrides(JSON.stringify(valid));
  assert.equal(saved.ok, true);
  assert.deepEqual(saved.overrides.years, [2028]);
  assert.equal(saved.overrides.version, 'custom-2028.1');
  assert.equal(saved.overrides.source, '国务院办公厅');
  assert.match(saved.json, /custom-2028\.1/);

  const calendar = loadHolidayCalendar();
  const jan1 = resolveHolidayDay(calendar, parseBeijingTime('2028-01-01 10:00'));
  assert.equal(jan1.holiday, true);
  assert.equal(jan1.workday, false);
  const jan3 = resolveHolidayDay(calendar, parseBeijingTime('2028-01-03 10:00'));
  assert.equal(jan3.holiday, false);
  assert.equal(jan3.workday, true);
  assert.equal(jan3.missingYear, null, '覆盖 2028 后不再缺失');
  // 未覆盖的年份仍走内置表。
  assert.equal(resolveRequestDay('2026-10-01 10:00', calendar).holiday, true);
}

function assertHolidayOverrideInvalidCases() {
  const invalidCases = [
    ['not json', /JSON/],
    ['[]', /顶层/],
    [JSON.stringify({ years: { 2028: {} } }), /version/],
    [JSON.stringify({ version: 'v', years: {} }), /1–20/],
    [JSON.stringify({ version: 'v', years: { 1999: { holidays: [] } } }), /2000–2100/],
    [JSON.stringify({ version: 'v', years: { 2028: { holidays: ['2028-02-30'] } } }), /有效日期/],
    [JSON.stringify({ version: 'v', years: { 2028: { holidays: ['2027-01-01'] } } }), /不属于/],
    [JSON.stringify({ version: 'v', years: { 2028: { holidays: ['2028-01-01', '2028-01-01'] } } }), /重复/],
    [
      JSON.stringify({
        version: 'v',
        years: { 2028: { holidays: ['2028-01-01'], workdays: ['2028-01-01'] } },
      }),
      /同时出现/,
    ],
    [
      JSON.stringify({ version: 'v', years: { 2028: { holidays: Array(401).fill('2028-01-01') } } }),
      /超过 400 条/,
    ],
    [
      JSON.stringify({ version: 'v', years: { 2028: { holidays: ['x'] } } }),
      /有效日期/,
    ],
    [
      JSON.stringify({ version: 'v', years: { 2028: { holidays: [1] } } }),
      /必须是字符串/,
    ],
  ];
  for (const [json, pattern] of invalidCases) {
    const result = validateHolidayOverrides(json);
    assert.equal(result.ok, false, `${json.slice(0, 60)} 应被拒绝`);
    assert.ok(
      result.errors.some((error) => pattern.test(error.message)),
      `${json.slice(0, 60)} 的错误消息：${result.errors.map((error) => error.message).join(' | ')}`
    );
  }
}

function assertHolidayOverrideLimits() {
  // 非法保存不能覆盖旧覆盖表。
  const failed = saveHolidayOverrides('{"version":"broken","years":{}}');
  assert.equal(failed.ok, false);
  assert.match(describeHolidayCalendar().json, /custom-2028\.1/);

  // 未知字段只给 warning，不阻断。
  const unknown = validateHolidayOverrides(
    JSON.stringify({
      version: 'v',
      source: 's',
      years: { 2028: { holidays: [], workdays: [], extra: true } },
      extraTop: 1,
    })
  );
  assert.equal(unknown.ok, true);
  assert.ok(unknown.warnings.some((message) => message.includes('extraTop')));
  assert.ok(unknown.warnings.some((message) => message.includes('extra')));

  // 64 KB 上限。
  const huge = JSON.stringify({
    version: 'v',
    source: 'x'.repeat(70 * 1024),
    years: { 2028: { holidays: [], workdays: [] } },
  });
  const oversize = validateHolidayOverrides(huge);
  assert.equal(oversize.ok, false);
  assert.ok(oversize.errors.some((error) => error.message.includes('64 KB')));
  assert.equal(saveHolidayOverrides('').ok, true);
  assert.equal(describeHolidayCalendar().overrides, null);
  assert.match(describeHolidayCalendar().builtin.yearsText, /2026–2027/);
}

test('北京时间解析与服务器 TZ 无关', () => {
  assert.deepEqual(
    parseBeijingTime('2026-01-05T01:00:00.000Z').dateText,
    '2026-01-05'
  );
  assert.equal(parseBeijingTime('2026-01-05T01:00:00.000Z').hour, 9);
  assert.equal(parseBeijingTime('2026-01-05 09:00').hour, 9);
  assert.equal(parseBeijingTime('2026-01-05T17:00:00-08:00').hour, 9);

  const script = `
    import { previewPricingExpression } from ${JSON.stringify(
      pathToFileURL(path.join(process.cwd(), 'src/shared/ai/pricing/index.js')).href
    )};
    const result = previewPricingExpression({
      expression: 'hour == 9 && weekday == 1 ? tier("peak", fixed(0.01)) : fixed(0.02)',
      time: '2026-01-05T01:00:00.000Z',
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    });
    console.log(JSON.stringify({ cost: result.cost, tier: result.tier, hour: result.variables.hour }));
  `;
  const outputs = [];
  for (const tz of ['UTC', 'Asia/Shanghai', 'America/New_York']) {
    const child = spawnSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', script], {
      cwd: path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'),
      env: { ...process.env, TZ: tz, DATA_DIR: dataDir },
      encoding: 'utf8',
      timeout: 20_000,
    });
    assert.equal(child.status, 0, `${tz} 子进程失败：${child.stderr}`);
    outputs.push(JSON.parse(child.stdout.trim()));
  }
  for (const item of outputs) {
    assert.equal(item.hour, 9);
    assert.equal(item.tier, 'peak');
    assert.equal(item.cost, 0.01);
  }
});
