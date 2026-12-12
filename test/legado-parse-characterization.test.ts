import assert from 'node:assert/strict';
import test from 'node:test';

/*
 * S4-24 C1：src/legado.js parseBookSourceDocument 特征测试（BASE=dec403c 冻结）。
 * 纯函数直调、内联合成数据，无 DB/网络/临时目录；BOM 三态、控制字符全集、
 * 去重保首等基础分支由既有解析测试覆盖，本文件只做变体复跑，不重复展开。
 * 勘误登记（prep 实测）：书源非法 JSON 经 parseJsonDocument 抛 HttpError(502)
 * 且 legado.js 透传——不是 400；本文件按 502 冻结，catch 内 400 wrap 为死分支。
 */

const { parseBookSourceDocument } = await import('../src/modules/legado/core/index.js');
const { HttpError } = await import('../src/infra/errors.js');

type HttpErrorLike = Error & { status?: number };

const STATUS_STATS_KEYS = [
  'bookSources',
  'duplicates',
  'missingName',
  'invalidTypes',
  'invalidUrls',
  'invalidFields',
  'invalidHeaders',
  'missingRules',
  'missingSearch',
];

function minimalSource(overrides = {}) {
  return { bookSourceUrl: 'https://a.example', ...overrides };
}

function fullSource(overrides = {}) {
  return {
    bookSourceUrl: 'https://ok.example',
    bookSourceName: '示例书源',
    bookSourceType: 0,
    enabled: true,
    searchUrl: 'https://ok.example/search?q={key}',
    ruleSearch: { bookList: 'class.list@tag.a' },
    ruleToc: { chapterList: 'class.chapter@tag.a' },
    ruleContent: { content: 'class.content@html' },
    ...overrides,
  };
}

test('空文档抛 400「为空」：空串、纯空白、null/undefined 文本', () => {
  for (const text of ['', '   ', null, undefined]) {
    assert.throws(
      () => parseBookSourceDocument(text),
      (err) => err instanceof HttpError && err.status === 400 && err.message === '书源配置为空',
      `输入 ${JSON.stringify(text)}`,
    );
  }
});

test('非法 JSON 透传 502（BASE 冻结勘误：不是 400），文案前缀「不是合法 JSON」', () => {
  for (const text of ['not-json', '{', '<!doctype html><html></html>']) {
    assert.throws(
      () => parseBookSourceDocument(text),
      (err) =>
        err instanceof HttpError &&
        err.status === 502 &&
        /^书源配置不是合法 JSON：/.test(err.message),
      `输入 ${JSON.stringify(text).slice(0, 40)}`,
    );
  }
});

test('自定义 label 贯穿空文档与找不到书源数组的错误文案', () => {
  assert.throws(
    () => parseBookSourceDocument('', '书源「x」'),
    (err: HttpErrorLike) => err.status === 400 && err.message === '书源「x」为空',
  );
  assert.throws(
    () => parseBookSourceDocument('{}', '书源「x」'),
    (err: HttpErrorLike) => err.status === 400 && err.message === '书源「x」中找不到书源数组',
  );
});

test('非数组且非对象解析结果抛 400「必须是书源数组或单个书源对象」', () => {
  for (const text of ['"str"', '123', 'true']) {
    assert.throws(
      () => parseBookSourceDocument(text),
      (err: HttpErrorLike) =>
        err.status === 400 && err.message === '书源配置必须是书源数组或单个书源对象',
      `输入 ${text}`,
    );
  }
});

test('对象无 bookSourceUrl 且无包装数组抛 400「中找不到书源数组」', () => {
  assert.throws(
    () => parseBookSourceDocument('{}'),
    (err: HttpErrorLike) => err.status === 400 && err.message === '书源配置中找不到书源数组',
  );
});

test('四个 wrapper 键逐个解包，双键对象按 bookSources→sources→data→items 顺序取先者', () => {
  for (const key of ['bookSources', 'sources', 'data', 'items']) {
    const parsed = parseBookSourceDocument(
      JSON.stringify({ [key]: [minimalSource({ bookSourceName: key })] }),
    );
    assert.deepEqual(parsed.errors, [], key);
    assert.equal(parsed.items.length, 1, key);
    assert.equal(parsed.items[0].bookSourceName, key);
  }
  const both = parseBookSourceDocument(
    JSON.stringify({
      items: [minimalSource({ bookSourceName: 'from-items' })],
      sources: [minimalSource({ bookSourceName: 'from-sources' })],
    }),
  );
  assert.deepEqual(
    both.items.map((item) => item.bookSourceName),
    ['from-sources'],
  );
});

test('单个书源对象（含 bookSourceUrl）优先于 wrapper 数组', () => {
  const parsed = parseBookSourceDocument(
    JSON.stringify({
      bookSourceUrl: 'https://single.example',
      bookSourceName: '单个',
      items: [minimalSource({ bookSourceName: 'wrapper' })],
    }),
  );
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(
    parsed.items.map((item) => item.bookSourceUrl),
    ['https://single.example'],
  );
  assert.equal(parsed.items[0].bookSourceName, '单个');
});

test('超过 5000 个书源：报「最多包含 5000 个书源」且只处理前 5000 条', () => {
  const list = Array.from({ length: 5001 }, (_, i) => ({
    bookSourceUrl: `https://a${i}.example`,
  }));
  const parsed = parseBookSourceDocument(JSON.stringify(list));
  assert.deepEqual(parsed.errors, ['书源配置最多包含 5000 个书源']);
  assert.equal(parsed.items.length, 5000);
  assert.equal(parsed.items[0].bookSourceUrl, 'https://a0.example');
  assert.equal(parsed.items[4999].bookSourceUrl, 'https://a4999.example');
  assert.equal(parsed.stats.bookSources, 5000);
  // 第 5001 条被 slice 截断，不产生元素级 error。
  assert.equal(parsed.errors.filter((e) => /第 5001 个/.test(e)).length, 0);
});

test('非对象元素报「第 N 个书源不是 JSON 对象」，合法元素仍进 items', () => {
  const parsed = parseBookSourceDocument(
    JSON.stringify(['x', null, 123, minimalSource({ bookSourceName: '合法' })]),
  );
  assert.deepEqual(parsed.errors, [
    '第 1 个书源不是 JSON 对象',
    '第 2 个书源不是 JSON 对象',
    '第 3 个书源不是 JSON 对象',
  ]);
  assert.deepEqual(
    parsed.items.map((item) => item.bookSourceName),
    ['合法'],
  );
});

test('缺 bookSourceUrl（空白字符串与数字类型）报「缺少 bookSourceUrl」（复跑变体）', () => {
  const parsed = parseBookSourceDocument(
    JSON.stringify([{ bookSourceUrl: '   ' }, { bookSourceUrl: 123 }]),
  );
  assert.deepEqual(parsed.errors, [
    '第 1 个书源缺少 bookSourceUrl',
    '第 2 个书源缺少 bookSourceUrl',
  ]);
  assert.equal(parsed.items.length, 0);
});

test('bookSourceUrl 恰 2048 字符通过，2049 报「超过 2048 个字符」且不进 items', () => {
  const prefix = 'https://a.example/';
  const exact = prefix + 'a'.repeat(2048 - prefix.length);
  const tooLong = prefix + 'a'.repeat(2049 - prefix.length);
  const ok = parseBookSourceDocument(JSON.stringify([{ bookSourceUrl: exact }]));
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.items.length, 1);
  const bad = parseBookSourceDocument(JSON.stringify([{ bookSourceUrl: tooLong }]));
  assert.deepEqual(bad.errors, ['第 1 个书源的 bookSourceUrl 超过 2048 个字符']);
  assert.equal(bad.items.length, 0);
  assert.equal(bad.stats.invalidUrls, 0, '超长 URL 不再进入 http/https 校验');
});

test('去重按 trim 后 bookSourceUrl：前后空白与原值判同、保留第一次出现', () => {
  const parsed = parseBookSourceDocument(
    JSON.stringify([
      { bookSourceUrl: ' https://a.example', bookSourceName: '带空白' },
      { bookSourceUrl: 'https://a.example', bookSourceName: '无空白' },
      { bookSourceUrl: '\thttps://a.example\n', bookSourceName: '制表换行' },
      minimalSource({ bookSourceUrl: 'https://b.example', bookSourceName: '其他' }),
    ]),
  );
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.stats.duplicates, 2);
  assert.deepEqual(
    parsed.items.map((item) => item.bookSourceName),
    ['带空白', '其他'],
  );
});

test('URL trim 规范化 clone：items 存 trim 值、其余字段与键序保持', () => {
  const parsed = parseBookSourceDocument(
    JSON.stringify({ bookSourceUrl: '  https://t.example  ', extra: 1 }),
  );
  assert.equal(parsed.items[0].bookSourceUrl, 'https://t.example');
  assert.deepEqual(parsed.items[0], { bookSourceUrl: 'https://t.example', extra: 1 });
  assert.deepEqual(Object.keys(parsed.items[0]), ['bookSourceUrl', 'extra']);
  // 无 trim 需求时不 clone，键序原样。
  const plain = parseBookSourceDocument(
    JSON.stringify({ bookSourceUrl: 'https://t.example', extra: 1 }),
  );
  assert.deepEqual(Object.keys(plain.items[0]), ['bookSourceUrl', 'extra']);
});

test('非 http/https 的 bookSourceUrl 计 invalidUrls 并出告警（ftp 新增、not-a-url 复跑）', () => {
  const parsed = parseBookSourceDocument(
    JSON.stringify([
      minimalSource({ bookSourceUrl: 'ftp://a.example' }),
      minimalSource({ bookSourceUrl: 'not-a-url' }),
    ]),
  );
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.items.length, 2, '非法 URL 仍进 items');
  assert.equal(parsed.stats.invalidUrls, 2);
  assert.match(
    parsed.warnings.join('\n'),
    /有 2 个书源的 bookSourceUrl 不是合法的 http\/https 地址（例如第 1、2 个）/,
  );
});

test('字段类型告警按处累加：字符串/数字/enabled，同源多错示例索引只记一次，null/undefined 跳过', () => {
  const parsed = parseBookSourceDocument(
    JSON.stringify([
      {
        bookSourceUrl: 'https://f.example',
        bookSourceName: 123,
        weight: 'x',
        enabled: 'yes',
      },
      minimalSource({
        bookSourceUrl: 'https://f2.example',
        bookSourceName: null,
        weight: undefined,
        enabled: null,
      }),
    ]),
  );
  assert.equal(parsed.stats.invalidFields, 3);
  assert.match(
    parsed.warnings.join('\n'),
    /有 3 处书源字段类型不符合预期（如 enabled 应为布尔、规则字段应为对象）（例如第 1 个）/,
  );
});

test('bookSourceType 0-3 边界：0/3 通过，4/-1/1.5 拒，数字字符串 "2" 经 Number() 通过', () => {
  const parsed = parseBookSourceDocument(
    JSON.stringify([
      minimalSource({ bookSourceUrl: 'https://t0.example', bookSourceType: 0 }),
      minimalSource({ bookSourceUrl: 'https://t3.example', bookSourceType: 3 }),
      minimalSource({ bookSourceUrl: 'https://t4.example', bookSourceType: 4 }),
      minimalSource({ bookSourceUrl: 'https://tn.example', bookSourceType: -1 }),
      minimalSource({ bookSourceUrl: 'https://tf.example', bookSourceType: 1.5 }),
      minimalSource({ bookSourceUrl: 'https://ts.example', bookSourceType: '2' }),
      minimalSource({ bookSourceUrl: 'https://tu.example', bookSourceType: null }),
      minimalSource({ bookSourceUrl: 'https://tv.example' }),
    ]),
  );
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.items.length, 8);
  assert.equal(parsed.stats.invalidTypes, 3);
  assert.equal(
    parsed.warnings
      .join('\n')
      .includes('有 3 个书源的 bookSourceType 不是 0-3（0 文本、1 音频、2 图片、3 网络文件）'),
    true,
  );
});

test('规则字段非对象计 invalidFields：ruleSearch 字符串与非核心 ruleExplore 数字、缺省核心规则也计入 missingRules', () => {
  const parsed = parseBookSourceDocument(
    JSON.stringify([
      { bookSourceUrl: 'https://r1.example', bookSourceName: 'N', ruleSearch: 'x' },
      { bookSourceUrl: 'https://r2.example', bookSourceName: 'M', ruleExplore: 123 },
    ]),
  );
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.stats.invalidFields, 2);
  // 第二条只声明了非核心 ruleExplore，但 ruleSearch/ruleToc/ruleContent 缺省仍计核心规则缺失。
  assert.equal(parsed.stats.missingRules, 2);
  assert.equal(parsed.stats.missingSearch, 2);
  assert.match(
    parsed.warnings.join('\n'),
    /有 2 个启用中的书源缺少 ruleSearch \/ ruleToc \/ ruleContent 对象（例如第 1、2 个）/,
  );
});

test('缺核心规则/缺搜索在 enabled:false 时豁免（复跑变体：searchUrl 非字符串）', () => {
  const parsed = parseBookSourceDocument(
    JSON.stringify([
      {
        bookSourceUrl: 'https://d1.example',
        bookSourceName: '停用',
        enabled: false,
        ruleSearch: {},
        ruleToc: {},
        ruleContent: {},
        searchUrl: 123,
      },
    ]),
  );
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.stats.missingRules, 0);
  assert.equal(parsed.stats.missingSearch, 0);
});

test('header 三态：@js/<js> 表达式与合法 JSON 零告警，非表达式非 JSON 计数，空/纯空白/非字符串跳过', () => {
  const parsed = parseBookSourceDocument(
    JSON.stringify([
      minimalSource({ bookSourceUrl: 'https://h1.example', header: '@js: java header' }),
      minimalSource({ bookSourceUrl: 'https://h2.example', header: '<js>xml header' }),
      minimalSource({ bookSourceUrl: 'https://h3.example', header: '  @JS: upper' }),
      minimalSource({ bookSourceUrl: 'https://h4.example', header: '{"User-Agent":"x"}' }),
      minimalSource({ bookSourceUrl: 'https://h5.example', header: '@jsx not json' }),
      minimalSource({ bookSourceUrl: 'https://h6.example', header: '   {broken' }),
      minimalSource({ bookSourceUrl: 'https://h7.example', header: '' }),
      minimalSource({ bookSourceUrl: 'https://h8.example', header: '   ' }),
      minimalSource({ bookSourceUrl: 'https://h9.example', header: 123 }),
    ]),
  );
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.items.length, 9);
  assert.equal(parsed.stats.invalidHeaders, 2);
  assert.match(
    parsed.warnings.join('\n'),
    /有 2 个书源的 header 不是标准 JSON，也不是 Legado 的 @js \/ <js> 表达式（Legado 可能仍能按宽松模式解析）（例如第 5、6 个）/,
  );
});

test('8 类 warnings 文案与示例采样：超过 5 个不同索引截断到 5 个', () => {
  const list = Array.from({ length: 7 }, (_, i) => ({
    bookSourceUrl: `ftp://f${i}.example`,
  }));
  const parsed = parseBookSourceDocument(JSON.stringify(list));
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.stats.invalidUrls, 7);
  assert.match(
    parsed.warnings.join('\n'),
    /有 7 个书源的 bookSourceUrl 不是合法的 http\/https 地址（例如第 1、2、3、4、5 个）/,
  );
  assert.equal(parsed.warnings.join('\n').includes('第 6 个）'), false);
});

test('kitchen-sink：stats 9 键序、全计数器、items 顺序与 warnings 出现顺序冻结', () => {
  const parsed = parseBookSourceDocument(
    JSON.stringify([
      fullSource(),
      { bookSourceUrl: 'https://ok.example' },
      {
        bookSourceUrl: 'ftp://bad.example',
        bookSourceName: 123,
        weight: 'x',
        enabled: 'yes',
        bookSourceType: 4,
        header: 'not-json',
      },
    ]),
  );
  assert.deepEqual(Object.keys(parsed), ['items', 'errors', 'warnings', 'stats']);
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(Object.keys(parsed.stats), STATUS_STATS_KEYS);
  assert.deepEqual(parsed.stats, {
    bookSources: 2,
    duplicates: 1,
    missingName: 1,
    invalidTypes: 1,
    invalidUrls: 1,
    invalidFields: 3,
    invalidHeaders: 1,
    missingRules: 1,
    missingSearch: 1,
  });
  assert.deepEqual(
    parsed.items.map((item) => item.bookSourceUrl),
    ['https://ok.example', 'ftp://bad.example'],
  );
  assert.deepEqual(parsed.warnings, [
    '有 1 个书源的 bookSourceUrl 重复，已保留第一次出现的书源',
    '有 1 个书源缺少 bookSourceName，客户端会显示为空白名称',
    '有 1 个书源的 bookSourceType 不是 0-3（0 文本、1 音频、2 图片、3 网络文件）',
    '有 1 个书源的 bookSourceUrl 不是合法的 http/https 地址（例如第 3 个）',
    '有 3 处书源字段类型不符合预期（如 enabled 应为布尔、规则字段应为对象）（例如第 3 个）',
    '有 1 个书源的 header 不是标准 JSON，也不是 Legado 的 @js / <js> 表达式（Legado 可能仍能按宽松模式解析）（例如第 3 个）',
    '有 1 个启用中的书源缺少 ruleSearch / ruleToc / ruleContent 对象（例如第 3 个）',
    '有 1 个启用中的书源缺少完整搜索配置（searchUrl 与 ruleSearch），只能使用发现页（例如第 3 个）',
  ]);
});
