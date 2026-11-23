import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cnDocument,
  expectInvalidSchema,
  holidays,
  offDay,
  workDay,
} from './helpers/s423-holiday-world.js';

const validate = holidays.__holidayFetchTest.validateFetchedDocument;
const parse = (value, year = 2026) => validate('holiday-cn', JSON.stringify(value), year);

test('C1 CN01：顶层类型与文件年必须是范围内的整数', () => {
  for (const value of [null, [], 's423'])
    expectInvalidSchema('holiday-cn', value, 2026, '顶层必须是 JSON 对象');
  for (const year of ['2026', 2026.5, 1999, 2101]) {
    expectInvalidSchema(
      'holiday-cn',
      { year, days: [offDay('2026-01-01')] },
      2026,
      'year 必须是 2000–2100 的整数',
    );
  }
});

test('C1 CN02：有 year 但缺 days 拒绝；空对象仍先拒绝 year', () => {
  expectInvalidSchema('holiday-cn', { year: 2026 }, 2026, 'days 必须是数组');
  expectInvalidSchema('holiday-cn', {}, 2025, 'year 必须是 2000–2100 的整数');
  for (const days of [{}, null, 's423']) {
    expectInvalidSchema('holiday-cn', { year: 2026, days }, 2026, 'days 必须是数组');
  }
});

test('C1 CN03：2000/2100 文件年保留范围内日期并冻结绝对年边界', () => {
  const early = cnDocument(2000, [
    offDay('1999-12-31'),
    offDay('2000-01-01'),
    offDay('2001-01-01'),
  ]);
  expectInvalidSchema('holiday-cn', early, 2000, '日期格式非法或超出 2000–2100');
  const earlyValid = cnDocument(2000, [offDay('2000-01-01'), offDay('2001-01-01')]);
  assert.deepEqual(parse(earlyValid, 2000), {
    notPublished: false,
    records: [
      { date: '2000-01-01', year: 2000, offDay: true, name: 's423假日' },
      { date: '2001-01-01', year: 2001, offDay: true, name: 's423假日' },
    ],
    papers: [],
  });
  const late = cnDocument(2100, [offDay('2100-12-31'), offDay('2101-01-01')]);
  expectInvalidSchema('holiday-cn', late, 2100, '日期格式非法或超出 2000–2100');
  const lateValid = cnDocument(2100, [offDay('2099-12-31'), offDay('2100-12-31')]);
  assert.deepEqual(
    parse(lateValid, 2100).records.map((record) => Object.keys(record)),
    [
      ['date', 'year', 'offDay', 'name'],
      ['date', 'year', 'offDay', 'name'],
    ],
  );
});

test('C1 CN04：只有邻年或超出邻年范围、无请求年记录均整份拒绝', () => {
  for (const date of ['2025-01-01', '2027-01-01', '2028-01-01']) {
    expectInvalidSchema(
      'holiday-cn',
      cnDocument(2026, [offDay(date)]),
      2026,
      date.startsWith('2028') ? '日期超出请求年份前后 1 年范围' : '文件未包含请求年份的数据',
    );
  }
});

test('C1 CN05：400 条保留原顺序，401 条与非对象条目拒绝', () => {
  const days = [];
  for (let index = 0; index < 400; index += 1) {
    const date = new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10);
    days.push(offDay(date, `s423-${index}`));
  }
  const result = parse(cnDocument(2026, days));
  assert.equal(result.records.length, 400);
  assert.deepEqual(
    result.records.map((record) => record.name),
    days.map((item) => item.name),
  );
  expectInvalidSchema(
    'holiday-cn',
    cnDocument(2026, [...days, offDay('2027-03-01')]),
    2026,
    'days 不能超过 400 条',
  );
  for (const item of [null, []]) {
    expectInvalidSchema(
      'holiday-cn',
      cnDocument(2026, [offDay('2026-01-01'), item]),
      2026,
      'days 条目必须是对象',
    );
  }
});

test('C1 CN06：同日同值仍保留重复，相反值拒绝；名称严格类型且截断 100', () => {
  const result = parse(
    cnDocument(2026, [offDay('2026-01-01'), offDay('2026-01-01'), workDay('2026-01-02')]),
  );
  assert.equal(result.records.length, 3);
  expectInvalidSchema(
    'holiday-cn',
    cnDocument(2026, [offDay('2026-01-01'), workDay('2026-01-01')]),
    2026,
    '同一日期 isOffDay 冲突',
  );
  expectInvalidSchema(
    'holiday-cn',
    cnDocument(2026, [{ date: '2026-01-01', isOffDay: true, name: 1 }]),
    2026,
    'name 必须是字符串',
  );
  const longName = 's423'.repeat(26);
  assert.equal(
    parse(cnDocument(2026, [offDay('2026-01-01', longName)])).records[0].name,
    longName.slice(0, 100),
  );
});

test('C1 CN07：papers 只取前 20 项，非法项忽略，合法字符串原值截断 500', () => {
  const longUrl = `https://example.test/${'a'.repeat(510)}`;
  const result = parse(
    cnDocument(
      2026,
      [offDay('2026-01-01')],
      [
        '  https://example.test/string  ',
        { url: 'http://example.test/object' },
        '',
        null,
        'ftp://example.test/ignored',
        'not-a-url',
        longUrl,
      ],
    ),
  );
  assert.deepEqual(result.papers, [
    'https://example.test/string',
    'http://example.test/object',
    longUrl.slice(0, 500),
  ]);
  const papers = Array.from({ length: 21 }, (_, index) => `https://example.test/${index}`);
  assert.equal(parse(cnDocument(2026, [offDay('2026-01-01')], papers)).papers.length, 20);
  assert.equal(parse(cnDocument(2026, [offDay('2026-01-01')], papers)).papers.at(-1), papers[19]);
  expectInvalidSchema(
    'holiday-cn',
    cnDocument(2026, [offDay('2026-01-01')], 'bad'),
    2026,
    'papers 必须是数组',
  );
});

test('C1 T01：Timor 404 与缺省 holiday 未发布，code 使用严格数值比较', () => {
  for (const value of [{ code: 404 }, { code: '404' }, { code: 0 }, { code: 0, holiday: null }]) {
    assert.deepEqual(validate('timor', JSON.stringify(value), 2026), { notPublished: true });
  }
  for (const code of [1, '0']) expectInvalidSchema('timor', { code }, 2026, 'timor 返回 code 非 0');
});

test('C1 T02：Timor holiday 与条目必须是对象', () => {
  for (const holiday of [[], 's423'])
    expectInvalidSchema('timor', { code: 0, holiday }, 2026, 'holiday 必须是对象');
  for (const item of [null, []]) {
    expectInvalidSchema(
      'timor',
      { code: 0, holiday: { '01-01': item } },
      2026,
      'holiday 条目必须是对象',
    );
  }
});

test('C1 T03：Timor 日期键、声明日期与 MIN/MAX 请求年严格校验', () => {
  for (const key of ['1-01', '02-30']) {
    expectInvalidSchema(
      'timor',
      { code: 0, holiday: { [key]: { holiday: true } } },
      2026,
      '日期键必须是 MM-DD',
    );
  }
  for (const date of ['bad', '2025-01-01']) {
    expectInvalidSchema(
      'timor',
      { code: 0, holiday: { '01-01': { holiday: true, date } } },
      2026,
      'date 与日期键不一致',
    );
  }
  assert.deepEqual(
    validate('timor', JSON.stringify({ code: 0, holiday: { '12-31': { holiday: true } } }), 2000)
      .records[0].date,
    '2000-12-31',
  );
  assert.deepEqual(
    validate('timor', JSON.stringify({ code: 0, holiday: { '01-01': { holiday: true } } }), 2100)
      .records[0].date,
    '2100-01-01',
  );
});

test('C1 T04：Timor 放假/补班、名称截断、空 papers 及键序保持', () => {
  expectInvalidSchema(
    'timor',
    { code: 0, holiday: { '01-01': { holiday: true, name: 1 } } },
    2026,
    'name 必须是字符串',
  );
  const longName = 's423'.repeat(26);
  const result = validate(
    'timor',
    JSON.stringify({
      code: 0,
      holiday: {
        '01-01': { holiday: true, name: longName },
        '01-02': { holiday: false },
      },
    }),
    2026,
  );
  assert.deepEqual(Object.keys(result), ['notPublished', 'records', 'papers']);
  assert.equal(result.records[0].name, longName.slice(0, 100));
  assert.deepEqual(
    result.records.map(({ date, offDay: value }) => ({ date, value })),
    [
      { date: '2026-01-01', value: true },
      { date: '2026-01-02', value: false },
    ],
  );
  assert.deepEqual(result.papers, []);
});

test('C1 X01：非主源字符串走 Timor 分发，不新增自动纠错', () => {
  const result = validate(
    's423-other',
    JSON.stringify({ code: 0, holiday: { '01-01': { holiday: true } } }),
    2026,
  );
  assert.equal(result.records[0].date, '2026-01-01');
});
