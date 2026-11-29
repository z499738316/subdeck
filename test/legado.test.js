import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-legado-test-'));
process.env.DATA_DIR = dataDir;

const {
  LEGADO_BOOK_SOURCE_CONTENT_TYPE,
  LEGADO_BOOK_SOURCE_KIND,
  mergeBookSources,
  parseBookSourceDocument,
  stringifyBookSources,
} = await import('../src/legado.js');
const { normalizeResourceInput, renderPublicContent } = await import('../src/resources.js');
const { importResourceFromUrl } = await import('../src/resource-import.js');
const {
  buildBookSourceAggregateContent,
  normalizeAggregateInput,
  previewAggregateConfig,
} = await import('../src/aggregates.js');
const { db, insertResource } = await import('../src/db.js');
const { HttpError } = await import('../src/errors.js');

const originalFetch = globalThis.fetch;
test.after(() => {
  globalThis.fetch = originalFetch;
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

let slugCounter = 0;

function bookSource(overrides = {}) {
  return {
    bookSourceUrl: 'https://www.example.com',
    bookSourceName: '示例书源',
    bookSourceType: 0,
    enabled: true,
    searchUrl: 'https://www.example.com/search?q={key}',
    ruleSearch: { bookList: 'class.list@tag.a', name: 'tag.a@text' },
    ruleToc: { chapterList: 'class.chapter@tag.a', chapterName: 'tag.a@text' },
    ruleContent: { content: 'class.content@html' },
    ...overrides,
  };
}

function addBookResource(overrides = {}) {
  slugCounter += 1;
  return insertResource({
    slug: `book-${slugCounter}`,
    name: `书源 ${slugCounter}`,
    kind: LEGADO_BOOK_SOURCE_KIND,
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: stringifyBookSources([bookSource()]),
    accessToken: '',
    enabled: true,
    ...overrides,
  });
}

function textResponse(value) {
  return new Response(value, {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

test('单条书源对象自动包装成数组', () => {
  const parsed = parseBookSourceDocument(
    JSON.stringify(bookSource({ bookSourceUrl: ' https://a.example ' }))
  );
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].bookSourceUrl, 'https://a.example');
  assert.deepEqual(parsed.stats, {
    bookSources: 1,
    duplicates: 0,
    missingName: 0,
    invalidTypes: 0,
    invalidUrls: 0,
    invalidFields: 0,
    invalidHeaders: 0,
    missingRules: 0,
    missingSearch: 0,
  });
});

test('支持包装字段并保留第一次出现的书源', () => {
  const parsed = parseBookSourceDocument(
    JSON.stringify({
      sources: [
        bookSource({ bookSourceUrl: 'https://a.example', bookSourceName: 'A' }),
        bookSource({ bookSourceUrl: 'https://a.example', bookSourceName: '重复 A' }),
        bookSource({ bookSourceUrl: 'https://b.example', bookSourceName: 'B' }),
      ],
    })
  );
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(
    parsed.items.map((item) => item.bookSourceName),
    ['A', 'B']
  );
  assert.equal(parsed.stats.duplicates, 1);
  assert.match(parsed.warnings.join('\n'), /重复/);
});

test('缺少 bookSourceUrl 报错，非法类型与缺少名称给出警告', () => {
  const parsed = parseBookSourceDocument(
    JSON.stringify([
      { bookSourceName: '缺少地址' },
      bookSource({ bookSourceName: '', bookSourceType: 9 }),
    ])
  );
  assert.equal(parsed.items.length, 1);
  assert.match(parsed.errors.join('\n'), /缺少 bookSourceUrl/);
  assert.equal(parsed.stats.missingName, 1);
  assert.equal(parsed.stats.invalidTypes, 1);
});

test('书源资源保存时归一化为 JSON 数组并生成公开内容', () => {
  const input = normalizeResourceInput({
    name: '我的书源',
    slug: 'my-books',
    kind: LEGADO_BOOK_SOURCE_KIND,
    content: JSON.stringify(bookSource()),
    interval: 60,
  });
  assert.deepEqual(input.errors, []);
  assert.equal(input.value.behavior, 'classical');
  assert.equal(input.value.format, 'text');
  assert.equal(input.value.interval, 86400);
  const saved = JSON.parse(input.value.content);
  assert.ok(Array.isArray(saved));
  assert.equal(saved[0].bookSourceUrl, 'https://www.example.com');

  const published = renderPublicContent({
    ...input.value,
    content: JSON.stringify(bookSource()),
  });
  assert.equal(published.contentType, LEGADO_BOOK_SOURCE_CONTENT_TYPE);
  assert.ok(Array.isArray(JSON.parse(published.body)));
});

test('书源资源允许先建空内容，但拒绝非法 JSON', () => {
  const empty = normalizeResourceInput({
    name: '空书源',
    slug: 'empty-books',
    kind: LEGADO_BOOK_SOURCE_KIND,
    content: '',
  });
  assert.deepEqual(empty.errors, []);
  assert.equal(empty.value.content, '');

  const invalid = normalizeResourceInput({
    name: '坏书源',
    slug: 'bad-books',
    kind: LEGADO_BOOK_SOURCE_KIND,
    content: 'not-json',
  });
  assert.ok(invalid.errors.length > 0);
});

test('mergeBookSources 跳过停用与损坏资源并按地址去重', () => {
  const result = mergeBookSources([
    {
      kind: LEGADO_BOOK_SOURCE_KIND,
      name: '第一组',
      enabled: true,
      content: stringifyBookSources([
        bookSource({ bookSourceUrl: 'https://a.example', bookSourceName: 'A' }),
        bookSource({ bookSourceUrl: 'https://b.example', bookSourceName: 'B' }),
      ]),
    },
    {
      kind: LEGADO_BOOK_SOURCE_KIND,
      name: '重复组',
      enabled: true,
      content: stringifyBookSources([
        bookSource({ bookSourceUrl: 'https://a.example', bookSourceName: '重复 A' }),
        bookSource({ bookSourceUrl: 'https://c.example', bookSourceName: 'C' }),
      ]),
    },
    {
      kind: LEGADO_BOOK_SOURCE_KIND,
      name: '停用组',
      enabled: false,
      content: stringifyBookSources([bookSource({ bookSourceUrl: 'https://d.example' })]),
    },
    {
      kind: LEGADO_BOOK_SOURCE_KIND,
      name: '损坏组',
      enabled: true,
      content: '{}',
    },
    { kind: 'raw', name: '通用文件', enabled: true, content: 'x' },
  ]);

  const items = JSON.parse(result.content);
  assert.deepEqual(
    items.map((item) => item.bookSourceUrl),
    ['https://a.example', 'https://b.example', 'https://c.example']
  );
  assert.equal(result.stats.resources, 2);
  assert.equal(result.stats.duplicates, 1);
  assert.equal(result.stats.skipped, 2);
  assert.match(result.skipped.map((item) => item.reason).join('\n'), /已停用/);
});

test('没有可用书源时 mergeBookSources 抛出 502', () => {
  assert.throws(
    () =>
      mergeBookSources([
        { kind: LEGADO_BOOK_SOURCE_KIND, name: '停用', enabled: false, content: '' },
      ]),
    (err) => err instanceof HttpError && err.status === 502
  );
});

test('从第三方链接导入书源数组并归一化', async () => {
  globalThis.fetch = async () =>
    textResponse(
      JSON.stringify([
        bookSource({ bookSourceUrl: 'https://a.example', bookSourceName: 'A' }),
        bookSource({ bookSourceUrl: 'https://a.example', bookSourceName: '重复 A' }),
      ])
    );

  const result = await importResourceFromUrl({
    url: 'https://1.1.1.1/legado/books.json',
    kind: LEGADO_BOOK_SOURCE_KIND,
  });
  assert.equal(result.kind, LEGADO_BOOK_SOURCE_KIND);
  assert.equal(result.suggestedName, 'books');
  const items = JSON.parse(result.content);
  assert.equal(items.length, 1);
  assert.equal(result.stats.duplicates, 1);
});

test('导入书源支持包装对象并拒绝网页与缺失地址', async () => {
  globalThis.fetch = async () =>
    textResponse(JSON.stringify({ bookSources: [bookSource({ bookSourceUrl: 'https://x.example' })] }));
  const wrapped = await importResourceFromUrl({
    url: 'https://1.1.1.1/legado/wrapped.json',
    kind: LEGADO_BOOK_SOURCE_KIND,
  });
  assert.equal(JSON.parse(wrapped.content).length, 1);

  globalThis.fetch = async () => textResponse('<!doctype html><html></html>');
  await assert.rejects(
    importResourceFromUrl({ url: 'https://1.1.1.1/legado/page.json', kind: LEGADO_BOOK_SOURCE_KIND }),
    (err) => err instanceof HttpError && err.status === 502 && /网页/.test(err.message)
  );

  globalThis.fetch = async () => textResponse(JSON.stringify([{ bookSourceName: '无地址' }]));
  await assert.rejects(
    importResourceFromUrl({
      url: 'https://1.1.1.1/legado/broken.json',
      kind: LEGADO_BOOK_SOURCE_KIND,
    }),
    (err) => err instanceof HttpError && err.status === 502 && /bookSourceUrl/.test(err.message)
  );
});

test('书源订阅校验成员类型与启停状态', () => {
  const first = addBookResource({ name: '书源 A' });
  const disabled = addBookResource({ name: '停用书源', enabled: false });
  const raw = insertResource({
    slug: 'raw-for-book',
    name: '通用文件',
    kind: 'raw',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: 'hello',
    accessToken: '',
    enabled: true,
  });

  const normalized = normalizeAggregateInput({
    name: '书源合集',
    slug: 'book-collection',
    kind: 'book_source',
    config: { resourceIds: [first.id, disabled.id, raw.id, first.id] },
  });
  assert.deepEqual(normalized.errors, []);
  assert.deepEqual(normalized.value.config.resourceIds, [first.id, disabled.id]);
  assert.match(normalized.warnings.join('\n'), /不是书源合集/);
  assert.match(normalized.warnings.join('\n'), /停用，暂不参与聚合/);

  const empty = normalizeAggregateInput({
    name: '空集合',
    slug: 'book-empty',
    kind: 'book_source',
    config: { resourceIds: [] },
  });
  assert.match(empty.errors.join('\n'), /至少选择一个书源/);
});

test('书源订阅输出纯 JSON 数组并跳过停用资源', async () => {
  const first = addBookResource({
    name: '合集一',
    content: stringifyBookSources([
      bookSource({ bookSourceUrl: 'https://a.example', bookSourceName: 'A' }),
      bookSource({ bookSourceUrl: 'https://b.example', bookSourceName: 'B' }),
    ]),
  });
  const second = addBookResource({
    name: '合集二',
    content: stringifyBookSources([
      bookSource({ bookSourceUrl: 'https://b.example', bookSourceName: '重复 B' }),
      bookSource({ bookSourceUrl: 'https://c.example', bookSourceName: 'C' }),
    ]),
  });
  const disabled = addBookResource({ name: '停用合集', enabled: false });

  const normalized = normalizeAggregateInput({
    name: '书源合集输出',
    slug: 'book-output',
    kind: 'book_source',
    config: { resourceIds: [first.id, second.id, disabled.id] },
  });
  assert.deepEqual(normalized.errors, []);

  const built = buildBookSourceAggregateContent({
    ...normalized.value,
    id: 0,
    updatedAt: new Date().toISOString(),
  });
  assert.equal(built.contentType, LEGADO_BOOK_SOURCE_CONTENT_TYPE);
  assert.ok(built.content.endsWith('\n'));
  assert.deepEqual(
    JSON.parse(built.content).map((item) => item.bookSourceUrl),
    ['https://a.example', 'https://b.example', 'https://c.example']
  );
  assert.equal(built.stats.bookSources, 3);
  assert.equal(built.stats.duplicates, 1);
  assert.equal(built.stats.skipped, 1);

  const preview = await previewAggregateConfig(normalized.value);
  assert.equal(preview.kind, 'book_source');
  assert.deepEqual(JSON.parse(preview.content), JSON.parse(built.content));
  assert.ok(Array.isArray(preview.warnings));
});

test('书源订阅自动包含全部启用中的书源合集', () => {
  // 自动模式读取全库书源合集，先清掉前面用例留下的数据，保证断言稳定。
  db.prepare('DELETE FROM resources WHERE kind = ?').run(LEGADO_BOOK_SOURCE_KIND);
  seedAutoBookSources();

  const normalized = normalizeAutoBookAggregate();
  assert.deepEqual(normalized.errors, []);
  assert.equal(normalized.value.config.mode, 'all');
  assert.deepEqual(normalized.value.config.resourceIds, []);

  const build = createBookAggregateBuilder(normalized.value);

  const built = build();
  assertAutoAggregateBuilt(built);

  // 新增合集后无需修改订阅，下一次生成自动包含。
  addAutoBookSourceD();
  const rebuilt = build();
  const rebuiltUrls = JSON.parse(rebuilt.content).map((item) => item.bookSourceUrl);
  assert.ok(rebuiltUrls.includes('https://auto-d.example'));
});

function seedAutoBookSources() {
  addBookResource({
    name: '自动合集一',
    content: stringifyBookSources([
      bookSource({ bookSourceUrl: 'https://auto-a.example', bookSourceName: '自动 A' }),
      bookSource({ bookSourceUrl: 'https://auto-b.example', bookSourceName: '自动 B' }),
    ]),
  });
  addBookResource({
    name: '自动合集二',
    content: stringifyBookSources([
      bookSource({ bookSourceUrl: 'https://auto-b.example', bookSourceName: '重复 B' }),
      bookSource({ bookSourceUrl: 'https://auto-c.example', bookSourceName: '自动 C' }),
    ]),
  });
  addBookResource({
    name: '自动停用合集',
    enabled: false,
    content: stringifyBookSources([
      bookSource({ bookSourceUrl: 'https://auto-disabled.example', bookSourceName: '停用' }),
    ]),
  });
}

function normalizeAutoBookAggregate() {
  return normalizeAggregateInput({
    name: '自动书源订阅',
    slug: 'book-auto',
    kind: 'book_source',
    config: { mode: 'all' },
  });
}

function createBookAggregateBuilder(value) {
  return () =>
    buildBookSourceAggregateContent({
      ...value,
      id: 0,
      updatedAt: new Date().toISOString(),
    });
}

function assertAutoAggregateBuilt(built) {
  const urls = JSON.parse(built.content).map((item) => item.bookSourceUrl);
  assert.ok(urls.includes('https://auto-a.example'));
  assert.ok(urls.includes('https://auto-b.example'));
  assert.ok(urls.includes('https://auto-c.example'));
  assert.ok(!urls.includes('https://auto-disabled.example'));
  assert.equal(built.stats.duplicates, 1);
  assert.equal(built.stats.skipped, 1);
}

function addAutoBookSourceD() {
  addBookResource({
    name: '自动合集三',
    content: stringifyBookSources([
      bookSource({ bookSourceUrl: 'https://auto-d.example', bookSourceName: '自动 D' }),
    ]),
  });
}

test('书源合集保存时检查 URL、header、核心规则与搜索配置', () => {
  const parsed = parseBookSourceDocument(
    JSON.stringify([
      bookSource({
        bookSourceUrl: 'not-a-url',
        header: "{'User-Agent': 'x'}",
        searchUrl: '',
        ruleSearch: {},
      }),
      bookSource({
        bookSourceUrl: 'https://disabled.example',
        enabled: false,
        ruleSearch: {},
        ruleToc: {},
        ruleContent: {},
      }),
    ])
  );
  const warnings = parsed.warnings.join('\n');
  assert.match(warnings, /bookSourceUrl 不是合法的 http\/https 地址/);
  assert.match(warnings, /header 不是标准 JSON/);
  assert.match(warnings, /缺少 ruleSearch \/ ruleToc \/ ruleContent/);
  assert.match(warnings, /缺少完整搜索配置/);
  assert.equal(parsed.stats.invalidUrls, 1);
  assert.equal(parsed.stats.invalidHeaders, 1);
  // 停用书源不参与核心规则/搜索配置的缺失计数。
  assert.equal(parsed.stats.missingRules, 1);
  assert.equal(parsed.stats.missingSearch, 1);
});
