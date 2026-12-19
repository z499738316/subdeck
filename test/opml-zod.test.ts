/*
 * DEP-P2 #9 OPML zod 归一化引擎的负向测试：
 * 错误映射形状（field/index/message 与既有文案逐字节一致）、错误累积与排序、
 * 字段白名单与原型污染防护、超限/非法协议拒绝、输入值不回显、成功路径字节序。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { normalizeOpmlContent, renderOpmlXml } from '../src/shared/opml.js';

const ROOT = path.resolve(import.meta.dirname, '..');

/** 组装最小合法 feed。 */
function feed(title: string, xmlUrl: string, extra: Record<string, unknown> = {}) {
  return { title, xmlUrl, ...extra };
}

/** 组装单 feed 内容并归一化。 */
function runFeed(rawFeed: unknown) {
  return normalizeOpmlContent(JSON.stringify({ version: 1, title: 'T', feeds: [rawFeed] }));
}

/** 组装完整内容并归一化。 */
function runContent(content: Record<string, unknown>, fallbackTitle?: unknown) {
  return normalizeOpmlContent(JSON.stringify(content), { fallbackTitle });
}

/** 校验明细按 field 路径取回（断言唯一性）。 */
function detailOf(result: ReturnType<typeof normalizeOpmlContent>, field: string) {
  const found = result.errorDetails.filter((item) => item.field === field);
  assert.equal(found.length, 1, `字段 ${field} 应恰好产生 1 条明细，实际 ${found.length}`);
  return found[0];
}

test('zod 错误映射形状：内容级 field/message 与既有文案逐字节一致', () => {
  const broken = normalizeOpmlContent('{broken');
  assert.deepEqual(broken.errors, ['订阅清单内容不是合法 JSON']);
  assert.deepEqual(broken.errorDetails, [
    { field: 'content', message: '订阅清单内容不是合法 JSON' },
  ]);
  assert.equal(broken.value, null);
  assert.equal(broken.parsed, undefined);
  assert.equal(broken.duplicates, undefined);
  assert.deepEqual(broken.warnings, []);

  for (const raw of ['42', '[1,2]', 'null', '"str"']) {
    const result = normalizeOpmlContent(raw);
    assert.deepEqual(result.errors, ['订阅清单必须是一个 JSON 对象']);
    assert.deepEqual(result.errorDetails, [
      { field: 'content', message: '订阅清单必须是一个 JSON 对象' },
    ]);
  }

  for (const version of [2, null, '1']) {
    const result = runContent({ version, title: 'T', feeds: [feed('A', 'https://a.example/f')] });
    assert.deepEqual(result.errorDetails, [
      { field: 'version', message: '订阅清单 version 只支持 1' },
    ]);
  }
});

test('zod 错误映射形状：标题与 feeds 数组级文案逐字节一致', () => {
  const noTitle = runContent({ version: 1, feeds: [feed('A', 'https://a.example/f')] });
  assert.deepEqual(noTitle.errorDetails, [{ field: 'title', message: '清单标题不能为空' }]);

  const longTitle = runContent({
    version: 1,
    title: 'x'.repeat(101),
    feeds: [feed('A', 'https://a.example/f')],
  });
  assert.deepEqual(longTitle.errorDetails, [
    { field: 'title', message: `清单标题不能超过 ${100} 个字符` },
  ]);

  const notArray = runContent({ version: 1, title: 'T', feeds: 'x' });
  assert.deepEqual(notArray.errorDetails, [{ field: 'feeds', message: 'feeds 字段必须是数组' }]);
  assert.equal(notArray.value, null);

  const emptyFeeds = runContent({ version: 1, title: 'T', feeds: [] });
  assert.deepEqual(emptyFeeds.errorDetails, [
    { field: 'feeds', message: '订阅清单至少需要 1 个 feed' },
  ]);
});

test('zod 错误映射形状：feed 对象与标题 field/index/message 逐字节一致', () => {
  const notObject = runFeed('str');
  assert.deepEqual(notObject.errorDetails, [
    { field: 'feeds[0]', index: 0, message: '第 1 个 feed 必须是对象' },
  ]);
  assert.deepEqual(notObject.errors, ['第 1 个 feed 必须是对象']);

  const noTitle = runFeed(feed('', 'https://a.example/f'));
  assert.deepEqual(noTitle.errorDetails, [
    { field: 'feeds[0].title', index: 0, message: 'feed 标题不能为空' },
  ]);
  assert.deepEqual(noTitle.errors, ['第 1 个 feed 标题不能为空']);

  const longTitle = runFeed(feed('x'.repeat(101), 'https://a.example/f'));
  assert.deepEqual(longTitle.errorDetails, [
    { field: 'feeds[0].title', index: 0, message: `feed 标题不能超过 ${100} 个字符` },
  ]);
  assert.deepEqual(longTitle.errors, [`第 1 个 feed 标题不能超过 ${100} 个字符`]);
});

test('zod 错误映射形状：xmlUrl/htmlUrl 文案带「第 N 个 feed 的」前缀', () => {
  const emptyUrl = runFeed(feed('A', '  '));
  assert.deepEqual(emptyUrl.errorDetails, [
    { field: 'feeds[0].xmlUrl', index: 0, message: '第 1 个 feed 的 xmlUrl不能为空' },
  ]);
  assert.deepEqual(emptyUrl.errors, ['第 1 个 feed 的 xmlUrl不能为空']);

  const longUrl = runFeed(feed('A', `https://a.example/${'x'.repeat(1000)}`));
  assert.deepEqual(longUrl.errorDetails, [
    { field: 'feeds[0].xmlUrl', index: 0, message: '第 1 个 feed 的 xmlUrl不能超过 1000 个字符' },
  ]);

  const badUrl = runFeed(feed('A', 'not-a-url'));
  assert.deepEqual(badUrl.errorDetails, [
    { field: 'feeds[0].xmlUrl', index: 0, message: '第 1 个 feed 的 xmlUrl不是合法的 URL' },
  ]);

  const htmlUrlIssue = runFeed(
    feed('A', 'https://a.example/f', { htmlUrl: 'https://u:p@h.example' }),
  );
  assert.deepEqual(htmlUrlIssue.errorDetails, [
    { field: 'feeds[0].htmlUrl', index: 0, message: '第 1 个 feed 的 htmlUrl不能包含账号密码' },
  ]);

  // htmlUrl 与 xmlUrl 同样受 1000 字符上限约束（差分测试抓回的既有语义）。
  const htmlUrlLong = runFeed(
    feed('A', 'https://a.example/f', { htmlUrl: `https://h.example/${'x'.repeat(1000)}` }),
  );
  assert.deepEqual(htmlUrlLong.errorDetails, [
    { field: 'feeds[0].htmlUrl', index: 0, message: '第 1 个 feed 的 htmlUrl不能超过 1000 个字符' },
  ]);
  assert.equal(htmlUrlLong.value, null);
});

test('zod 错误映射形状：分类文案与可选字段豁免', () => {
  const categoryType = runFeed(feed('A', 'https://a.example/f', { category: 5 }));
  assert.deepEqual(categoryType.errorDetails, [
    { field: 'feeds[0].category', index: 0, message: 'feed 分类必须是字符串' },
  ]);
  assert.deepEqual(categoryType.errors, ['第 1 个 feed 的分类必须是字符串']);

  const categoryLong = runFeed(feed('A', 'https://a.example/f', { category: 'x'.repeat(51) }));
  assert.deepEqual(categoryLong.errorDetails, [
    { field: 'feeds[0].category', index: 0, message: `feed 分类不能超过 ${50} 个字符` },
  ]);
  assert.deepEqual(categoryLong.errors, [`第 1 个 feed 的分类不能超过 ${50} 个字符`]);

  // htmlUrl 缺失/空串/纯空白/非字符串不产生错误；category null 与纯空白也不产生错误。
  for (const rawFeed of [
    feed('A', 'https://a.example/f'),
    feed('A', 'https://a.example/f', { htmlUrl: '' }),
    feed('A', 'https://a.example/f', { htmlUrl: '   ' }),
    feed('A', 'https://a.example/f', { htmlUrl: 5 }),
    feed('A', 'https://a.example/f', { category: null }),
    feed('A', 'https://a.example/f', { category: '   ' }),
  ]) {
    const result = runFeed(rawFeed);
    assert.deepEqual(result.errors, [], JSON.stringify(rawFeed));
    assert.ok(result.value, JSON.stringify(rawFeed));
  }
});

test('错误累积与排序：内容级在前、数组级在条目级之前，多条错误都收集', () => {
  const result = runContent({
    version: 2,
    title: '',
    feeds: [feed('', 'ftp://x'), feed('ok', 'https://a.example/f', { category: 5 })],
  });
  assert.equal(result.value, null);
  assert.deepEqual(result.errors, [
    '订阅清单 version 只支持 1',
    '清单标题不能为空',
    '第 1 个 feed 标题不能为空',
    '第 1 个 feed 的 xmlUrl只支持 http/https 地址',
    '第 2 个 feed 的分类必须是字符串',
  ]);
  assert.deepEqual(result.errorDetails, [
    { field: 'version', message: '订阅清单 version 只支持 1' },
    { field: 'title', message: '清单标题不能为空' },
    { field: 'feeds[0].title', index: 0, message: 'feed 标题不能为空' },
    { field: 'feeds[0].xmlUrl', index: 0, message: '第 1 个 feed 的 xmlUrl只支持 http/https 地址' },
    { field: 'feeds[1].category', index: 1, message: 'feed 分类必须是字符串' },
  ]);
  assert.deepEqual(result.warnings, []);
});

test('错误累积与排序：超 500 上限时数组级错误排在条目级之前', () => {
  const tooMany = runContent({
    version: 1,
    title: 'T',
    feeds: Array.from({ length: 501 }, (_, index) => {
      if (index === 3) return feed('bad', 'javascript:alert(1)');
      return feed(`f${index}`, `https://e.example/${index}.xml`);
    }),
  });
  assert.deepEqual(tooMany.errors, [
    '订阅清单最多支持 500 个 feed',
    '第 4 个 feed 的 xmlUrl只支持 http/https 地址',
  ]);
  assert.equal(tooMany.errorDetails[0].field, 'feeds');
  assert.equal(tooMany.value, null);
});

test('字段白名单：__proto__/constructor 不进输出、不污染原型，未知字段剥离', () => {
  const raw = JSON.stringify({
    version: 1,
    title: 'safe',
    ['__proto__']: { polluted: true },
    extra: { nested: 'strip-me' },
    constructor: 'not-a-content',
    feeds: [
      {
        title: 'feed',
        xmlUrl: 'https://a.example/feed',
        ['__proto__']: { polluted: true },
        constructor: 'not-a-feed',
        prototype: 'nope',
        extra: 'strip-me',
      },
    ],
  });
  const result = normalizeOpmlContent(raw);
  assert.deepEqual(result.errors, []);
  assert.ok(result.value);
  const parsed = JSON.parse(result.value) as { feeds: Array<Record<string, unknown>> };
  assert.deepEqual(Object.keys(parsed), ['version', 'title', 'feeds']);
  assert.deepEqual(Object.keys(parsed.feeds[0]).sort(), ['title', 'xmlUrl']);
  assert.equal((Object.prototype as Record<string, unknown>).polluted, undefined);
  const xml = renderOpmlXml(raw);
  assert.ok(!xml.includes('polluted'));
  assert.ok(!xml.includes('strip-me'));
  assert.ok(xml.includes('text="feed"'));
});

test('非法协议与协议相对 URL 拒绝：javascript:/data:/vbscript:/ftp/协议相对', () => {
  const cases: Array<[string, string]> = [
    ['ftp://example.com/feed', '只支持 http/https 地址'],
    ['javascript:alert(1)', '只支持 http/https 地址'],
    ['data:text/html;base64,PHNjcmlwdD4=', '只支持 http/https 地址'],
    ['//example.com/feed', '不是合法的 URL'],
    ['vbscript:msgbox(1)', '只支持 http/https 地址'],
  ];
  for (const [url, suffix] of cases) {
    const result = runFeed(feed('A', url));
    assert.deepEqual(result.errors, [`第 1 个 feed 的 xmlUrl${suffix}`], url);
    assert.equal(detailOf(result, 'feeds[0].xmlUrl').index, 0);
    assert.equal(result.value, null);
  }
});

test('输入值不回显：错误文案不含原始输入片段与 zod 英文文案', () => {
  const marker = 'SECRETMARKER12345';
  const echoProbe = runContent({
    version: 1,
    title: `${'x'.repeat(150)}${marker}`,
    feeds: [feed(`${'y'.repeat(150)}${marker}`, `ftp://${marker}.example/${marker}`)],
  });
  const serialized = JSON.stringify({
    errors: echoProbe.errors,
    errorDetails: echoProbe.errorDetails,
  });
  for (const token of ['SECRETMARKER', 'Invalid input', 'expected', 'received']) {
    assert.equal(serialized.includes(token), false, `错误不得包含 ${token}`);
  }
  assert.ok(echoProbe.errors.length >= 2, '超长标题与坏 URL 应分别产生错误');
  assert.equal(echoProbe.value, null);
});

test('成功路径字节序：2 空格缩进 + 尾换行、trim 合并与键序', () => {
  const result = runContent({
    version: 1,
    title: ' T ',
    extra: 'strip',
    feeds: [feed(' A ', ' https://a.example/f ', { htmlUrl: '   ', category: ' C ' })],
  });
  assert.deepEqual(result.errors, []);
  assert.equal(
    result.value,
    `${JSON.stringify(
      {
        version: 1,
        title: 'T',
        feeds: [{ title: 'A', xmlUrl: 'https://a.example/f', category: 'C' }],
      },
      null,
      2,
    )}\n`,
  );
  const parsed = JSON.parse(result.value ?? '{}') as { feeds: Array<Record<string, unknown>> };
  assert.deepEqual(Object.keys(parsed.feeds[0]), ['title', 'xmlUrl', 'category']);
  assert.equal(result.duplicates, 0);
  assert.deepEqual(result.warnings, []);

  const duplicate = runContent({
    version: 1,
    title: 'T',
    feeds: [
      feed('first', 'https://e.example/feed'),
      feed('second', ' https://e.example/feed ', { category: 'dup' }),
    ],
  });
  assert.equal(duplicate.duplicates, 1);
  assert.equal(duplicate.warnings[0], '已按 xmlUrl 去重 1 条，保留首次出现的条目');
  assert.ok(duplicate.value?.includes('first'));
  assert.ok(!duplicate.value?.includes('second'));
});

test('去重参与与错误路径统计：坏字段条目照常参与，duplicates 不外露', () => {
  // 错误路径：去重警告照常产出，但不返回 duplicates/parsed。
  const mixed = runContent({
    version: 1,
    title: 'T',
    feeds: [
      feed('first', 'https://e.example/feed', { htmlUrl: 'ftp://bad.example' }),
      feed('second', 'https://e.example/feed'),
    ],
  });
  assert.deepEqual(mixed.errors, ['第 1 个 feed 的 htmlUrl只支持 http/https 地址']);
  assert.equal(mixed.warnings[0], '已按 xmlUrl 去重 1 条，保留首次出现的条目');
  assert.equal(mixed.value, null);
  assert.equal(mixed.duplicates, undefined);
  assert.equal(mixed.parsed, undefined);

  // 去重参与只看 title/xmlUrl trim 后非空，与字段是否合法无关：
  // 坏 URL 条目与超长标题条目同样参与去重计数（差分测试抓回的既有语义）。
  const badUrlDups = runContent({
    version: 1,
    title: 'T',
    feeds: [feed('a', 'javascript:1'), feed('b', 'javascript:1'), feed('c', 'javascript:1')],
  });
  assert.equal(badUrlDups.errors.length, 3);
  assert.equal(badUrlDups.warnings[0], '已按 xmlUrl 去重 2 条，保留首次出现的条目');
  assert.equal(badUrlDups.value, null);

  const longTitleDup = runContent({
    version: 1,
    title: 'T',
    feeds: [
      feed('x'.repeat(101), 'https://e.example/feed'),
      feed('ok', ' https://e.example/feed '),
    ],
  });
  assert.deepEqual(longTitleDup.errors, [`第 1 个 feed 标题不能超过 ${100} 个字符`]);
  assert.equal(longTitleDup.warnings[0], '已按 xmlUrl 去重 1 条，保留首次出现的条目');
  assert.equal(longTitleDup.value, null);
});

test('静态边界：归一化收敛为单一 zod 路径，禁用 passthrough/loose', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src/shared/opml.ts'), 'utf8');
  assert.ok(source.includes('safeParse'), '归一化必须走 zod safeParse');
  assert.ok(source.includes('z.object('), '结构校验必须使用 zod object schema');
  for (const needle of ['passthrough', 'looseObject', 'catchall', 'z.looseObject']) {
    assert.equal(source.includes(needle), false, `opml.ts 不得包含 ${needle}（白名单 strip 口径）`);
  }
});
