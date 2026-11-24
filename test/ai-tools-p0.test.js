import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-tools-p0-'));
process.env.DATA_DIR = dataDir;

const {
  clearWebSearchCache,
  createAiToolContext,
  executeAiTool,
  getDomainPack,
  listDomainPacks,
  registerDomainPack,
  registerWebSearchProvider,
  runDomainPackTest,
} = await import('../src/modules/ai-tools/service.js');
const { db, findResourceBySlug, insertResource, setSetting } = await import('../src/db.js');
const { normalizeResourceInput } = await import('../src/resources.js');
const { ensureUnique } = await import('../src/shared/slug.js');

// 测试前生成未被资源命名空间占用的 slug。
function uniqueSlug(base) {
  return ensureUnique(base, (candidate) => Boolean(findResourceBySlug(candidate)));
}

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

const PUBLIC = 'https://93.184.216.34';

function textResponse(value, type = 'text/html; charset=utf-8') {
  return new Response(value, { status: 200, headers: { 'content-type': type } });
}

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function seedRawResource(content) {
  const input = normalizeResourceInput({
    name: 'P0 测试资源',
    slug: uniqueSlug('p0-resource'),
    kind: 'raw',
    format: 'text',
    content,
    enabled: true,
  });
  assert.deepEqual(input.errors, []);
  return insertResource(input.value);
}

test('fetch_raw：保留脚本/class/接口路径并标记不可信，超长截断', async () => {
  const body =
    '<html><body><div class="movie-item"><a href="/api.php/provide/vod/">入口</a></div>' +
    '<script>var api="/api.php/provide/vod/";</script></body></html>';
  globalThis.fetch = async () => textResponse(body);
  const result = await executeAiTool('fetch_raw', { url: `${PUBLIC}/page` }, createAiToolContext());
  assert.equal(result.ok, true);
  assert.equal(result.status, 200);
  assert.match(result.content, /movie-item/);
  assert.match(result.content, /api\.php\/provide\/vod/);
  assert.match(result.notice, /不可信/);
  assert.equal(result.truncated, false);

  globalThis.fetch = async () => textResponse('A'.repeat(3000));
  const truncated = await executeAiTool(
    'fetch_raw',
    { url: `${PUBLIC}/large`, max_bytes: 1024 },
    createAiToolContext()
  );
  assert.equal(truncated.ok, true);
  assert.equal(truncated.bytes, 3000);
  assert.equal(truncated.truncated, true);
  assert.equal(truncated.content.length, 1024);
});

test('fetch_raw：二进制、私网与重定向到私网被拒绝', async () => {
  globalThis.fetch = async () => textResponse('png', 'image/png');
  const binary = await executeAiTool('fetch_raw', { url: `${PUBLIC}/a.png` }, createAiToolContext());
  assert.equal(binary.ok, false);
  assert.equal(binary.error_code, 'binary_content');

  const privateUrl = await executeAiTool(
    'fetch_raw',
    { url: 'http://127.0.0.1/secret' },
    createAiToolContext()
  );
  assert.equal(privateUrl.ok, false);
  assert.equal(privateUrl.error_code, 'target_blocked');

  globalThis.fetch = async () =>
    new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest' } });
  const redirect = await executeAiTool(
    'fetch_raw',
    { url: `${PUBLIC}/redirect` },
    createAiToolContext()
  );
  assert.equal(redirect.ok, false);
  assert.equal(redirect.error_code, 'target_blocked');
});

test('inspect_page_structure：输出大纲、选择器、脚本与 API 候选', async () => {
  const html = `<html><head><title>测试站</title>
    <script src="/static/app.js"></script>
    <script>var api = "/api.php/provide/vod/";</script>
    </head><body><div class="movie-item" id="m1"><a href="/detail/1">影片一</a></div></body></html>`;
  const result = await executeAiTool(
    'inspect_page_structure',
    { html },
    createAiToolContext()
  );
  assert.equal(result.ok, true);
  assert.equal(result.outline.title, '测试站');
  assert.ok(result.outline.top_tags.some((item) => item.tag === 'div'));
  assert.ok(result.selectors.classes.some((item) => item.selector === '.movie-item'));
  assert.ok(result.selectors.ids.includes('#m1'));
  assert.equal(result.scripts.length, 2);
  assert.match(result.scripts[0].src, /app\.js/);
  assert.ok(result.api.candidates.some((item) => item.url.includes('/api.php/provide/vod/')));
  assert.match(result.notice, /不可信/);

  const both = await executeAiTool(
    'inspect_page_structure',
    { url: `${PUBLIC}/page`, html: '<div></div>' },
    createAiToolContext()
  );
  assert.equal(both.ok, false);
  assert.equal(both.error_code, 'invalid_arguments');
});

test('web_search：未配置返回 search_unconfigured，Mock Provider 可用且命中缓存', async () => {
  clearWebSearchCache();
  setSetting('web_search_provider', '');
  const unconfigured = await executeAiTool(
    'web_search',
    { query: 'Sub-Deck' },
    createAiToolContext()
  );
  assert.equal(unconfigured.ok, false);
  assert.equal(unconfigured.error_code, 'search_unconfigured');

  let calls = 0;
  let received = null;
  registerWebSearchProvider('mock-p0', async (params) => {
    calls += 1;
    received = params;
    return [{ title: '结果', url: `${PUBLIC}/a`, snippet: '摘要', publishedAt: '' }];
  });
  setSetting('web_search_provider', 'mock-p0');
  clearWebSearchCache();

  const first = await executeAiTool(
    'web_search',
    { query: 'Sub-Deck', count: 99, site: 'example.com', freshness: 'week' },
    createAiToolContext()
  );
  assert.equal(first.ok, true);
  assert.equal(first.provider, 'mock-p0');
  assert.equal(first.count, 1);
  assert.equal(first.cached, false);
  assert.equal(received.count, 10);
  assert.equal(received.site, 'example.com');
  assert.equal(received.freshness, 'week');

  const second = await executeAiTool(
    'web_search',
    { query: 'Sub-Deck', count: 99, site: 'example.com', freshness: 'week' },
    createAiToolContext()
  );
  assert.equal(second.cached, true);
  assert.equal(calls, 1);
});

test('read_resource_content：按 id/slug 读取，脱敏密钥并按 max_chars 截断', async () => {
  const resource = seedRawResource(
    `apiKey: "p0-super-secret-value"\n${'正文'.repeat(2000)}`
  );
  const byId = await executeAiTool(
    'read_resource_content',
    { resource_id: resource.id, max_chars: 1000 },
    createAiToolContext()
  );
  assert.equal(byId.ok, true);
  assert.equal(byId.id, resource.id);
  assert.equal(byId.truncated, true);
  assert.equal(byId.content.length, 1000);
  assert.equal(JSON.stringify(byId).includes('p0-super-secret-value'), false);
  assert.match(byId.content, /\[REDACTED\]/);
  assert.match(byId.notice, /脱敏/);

  const bySlug = await executeAiTool(
    'read_resource_content',
    { slug: resource.slug, max_chars: 50000 },
    createAiToolContext()
  );
  assert.equal(bySlug.ok, true);
  assert.equal(bySlug.id, resource.id);

  const missing = await executeAiTool(
    'read_resource_content',
    { resource_id: 999999 },
    createAiToolContext()
  );
  assert.equal(missing.ok, false);
  assert.equal(missing.error_code, 'not_found');
});

test('read_resource_content / inspect_page_structure：未加引号 Authorization/Bearer/Basic/Cookie 整段脱敏，无尾部残留', async () => {
  const assertNoResidue = createResidueAsserter();
  await assertReadResourceRedaction(assertNoResidue);
  await assertInspectPageRedaction(assertNoResidue);
});

function createResidueAsserter() {
  const secrets = [
    'TEST_API_KEY_123456',
    'TEST_BEARER_VALUE_123456',
    'TEST_COOKIE_123456',
    'TEST_LOWER_BEARER_123456',
    'TEST_BASIC_VALUE_123456',
    'TEST_TOKEN_VALUE_123456',
    'TEST_TITLE_BEARER_123456',
    'TEST_HEADING_COOKIE_123456',
    'TEST_ID_TOKEN_123456',
    'TEST_CLASS_TOKEN_123456',
  ];
  const assertNoResidue = (value, label) => {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    for (const secret of secrets) {
      assert.equal(text.includes(secret), false, `${label} 出现完整凭据 ${secret}`);
      for (let index = 0; index <= secret.length - 4; index += 1) {
        assert.equal(
          text.includes(secret.slice(index)),
          false,
          `${label} 残留凭据尾部 ${secret.slice(index)}`
        );
      }
      for (let length = 4; length <= secret.length; length += 1) {
        assert.equal(
          text.includes(secret.slice(0, length)),
          false,
          `${label} 残留凭据前缀 ${secret.slice(0, length)}`
        );
      }
    }
  };
  return assertNoResidue;
}

async function assertReadResourceRedaction(assertNoResidue) {
  const resource = seedRawResource(
    [
      'api_key: TEST_API_KEY_123456',
      'Authorization: Bearer TEST_BEARER_VALUE_123456',
      'Cookie: session=TEST_COOKIE_123456',
    ].join('\n')
  );
  const read = await executeAiTool(
    'read_resource_content',
    { resource_id: resource.id, max_chars: 50000 },
    createAiToolContext()
  );
  assert.equal(read.ok, true);
  assert.match(read.content, /api_key: \[REDACTED\]/);
  assert.match(read.content, /Authorization: \[REDACTED\]/);
  assert.match(read.content, /Cookie: \[REDACTED\]/);
  assertNoResidue(read, 'read_resource_content');
}

async function assertInspectPageRedaction(assertNoResidue) {
  const html =
    '<title>Authorization: Bearer TEST_TITLE_BEARER_123456</title>' +
    '<h1>Cookie: session=TEST_HEADING_COOKIE_123456</h1>' +
    '<div id="token=TEST_ID_TOKEN_123456" class="token=TEST_CLASS_TOKEN_123456">x</div>' +
    '<script>var h = { Authorization: Bearer TEST_BEARER_VALUE_123456 };</script>' +
    '<script>var a = { AUTHORIZATION: bearer TEST_LOWER_BEARER_123456 };' +
    'var b = { Proxy-Authorization: Basic TEST_BASIC_VALUE_123456 };' +
    'var c = { token: TEST_TOKEN_VALUE_123456 };</script>';
  const inspect = await executeAiTool(
    'inspect_page_structure',
    { html, mode: 'all' },
    createAiToolContext()
  );
  assert.equal(inspect.ok, true);
  assert.equal(inspect.scripts.length, 2);
  assert.match(inspect.scripts[0].inline_sample, /Authorization: \[REDACTED\]/);
  assert.match(inspect.outline.title, /Authorization: \[REDACTED\]/);
  assert.match(inspect.outline.headings[0], /Cookie: \[REDACTED\]/);
  assert.ok(inspect.selectors.ids.some((id) => id.includes('[REDACTED]')));
  assert.ok(inspect.selectors.classes.some((item) => item.selector.includes('[REDACTED]')));
  assertNoResidue(inspect, 'inspect_page_structure');
}

test('validate_resource：Legado 静态扫描 @js/@xpath/<js/javascript，不联网且合法书源通过', async () => {
  await runLegadoStaticValidation();
});

function createLegadoValidationFixture() {
  const base = {
    bookSourceName: '静态校验书源',
    bookSourceUrl: PUBLIC,
    searchUrl: `${PUBLIC}/search?q={{key}}`,
    ruleSearch: {
      bookList: '@css:.book-item',
      name: '@css:.title@text',
      author: '@css:.author@text',
      bookUrl: '@css:.title@href',
    },
    ruleBookInfo: {
      name: '@css:.book-title@text',
      intro: '@css:.intro@text',
      tocUrl: '@css:.toc@href',
    },
    ruleToc: {
      chapterList: '@css:.chapter',
      chapterName: '@css:.chapter@text',
      chapterUrl: '@css:.chapter@href',
    },
    ruleContent: { content: '@css:.content@text' },
    header: '{"User-Agent":"Sub-Deck-Test"}',
  };
  const unsupportedCases = [
    ['ruleSearch.bookList', '@js:return []'],
    ['ruleToc.chapterList', '@xpath://div[@class="chapter"]'],
    ['ruleContent.content', '<js>return document.body.innerText</js>'],
    ['header', 'javascript:void(0)'],
    ['headers', { Authorization: '@js:return {};' }],
  ];
  return { base, unsupportedCases };
}

async function runLegadoStaticValidation() {
  const { base, unsupportedCases } = createLegadoValidationFixture();
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error('静态校验不允许联网');
  };
  try {
    await assertUnsupportedLegadoRules(base, unsupportedCases);
    await assertLegalLegadoSources(base);
    assert.equal(fetchCalls, 0, '静态校验不得发起网络请求');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function assertUnsupportedLegadoRules(base, unsupportedCases) {
    for (const [field, value] of unsupportedCases) {
      const source = structuredClone(base);
      if (field === 'headers') source.headers = value;
      else if (field.includes('.')) {
        const [parent, child] = field.split('.');
        source[parent][child] = value;
      } else source[field] = value;
      const result = await executeAiTool(
        'validate_resource',
        { kind: 'legado_book_source', content: JSON.stringify(source) },
        createAiToolContext()
      );
      assert.equal(result.ok, false, `${field} 应校验失败`);
      assert.ok(
        result.errors.some((item) => item.includes('unsupported_rule')),
        `${field} 错误应包含 unsupported_rule：${JSON.stringify(result.errors)}`
      );
      assert.ok(
        result.errors.some((item) => item.includes(field)),
        `${field} 错误应定位到字段：${JSON.stringify(result.errors)}`
      );
    }
}

async function assertLegalLegadoSources(base) {
    const legal = await executeAiTool(
      'validate_resource',
      { kind: 'legado_book_source', content: JSON.stringify(base) },
      createAiToolContext()
    );
    assert.equal(legal.ok, true);
    assert.equal(legal.count, 1);
    assert.deepEqual(legal.errors, []);

    const jsonSource = structuredClone(base);
    jsonSource.searchUrl = `${PUBLIC}/api/search?q={{key}}`;
    jsonSource.ruleSearch = {
      bookList: '@json:data.books',
      name: '@json:name',
      author: '@json:author',
      bookUrl: '@json:url',
    };
    jsonSource.ruleBookInfo = { name: '@json:name', tocUrl: '@json:tocUrl' };
    jsonSource.ruleToc = {
      chapterList: '@json:data.chapters',
      chapterName: '@json:title',
      chapterUrl: '@json:url',
    };
    jsonSource.ruleContent = { content: '@json:data.content' };
    const legalJson = await executeAiTool(
      'validate_resource',
      { kind: 'legado_book_source', content: JSON.stringify(jsonSource) },
      createAiToolContext()
    );
    assert.equal(legalJson.ok, true);
    assert.deepEqual(legalJson.errors, []);
}

test('validate_resource：规则/TVBox/OPML 本地校验与不支持类型', async () => {
  const rules = await executeAiTool(
    'validate_resource',
    { kind: 'rules', rule_type: 'proxy', content: 'DOMAIN,example.com,PROXY' },
    createAiToolContext()
  );
  assert.equal(rules.ok, true);
  assert.equal(rules.count, 1);

  const tvbox = await executeAiTool(
    'validate_resource',
    {
      kind: 'tvbox_json',
      content: JSON.stringify({
        sites: [{ key: 'a', name: 'A', type: 0, api: `${PUBLIC}/api.php/provide/vod/` }],
      }),
    },
    createAiToolContext()
  );
  assert.equal(tvbox.ok, true);
  assert.equal(tvbox.sites, 1);

  const broken = await executeAiTool(
    'validate_resource',
    { kind: 'tvbox_json', content: '{not json' },
    createAiToolContext()
  );
  assert.equal(broken.ok, false);
  assert.ok(broken.errors.length > 0);

  const unsupported = await executeAiTool(
    'validate_resource',
    { kind: 'nope', content: 'x' },
    createAiToolContext()
  );
  assert.equal(unsupported.ok, false);
  assert.equal(unsupported.error_code, 'unsupported_kind');
});

test('test_tvbox_site：type=1/3 明确不支持，type=0 逐段实测', async () => {
  const typeOne = await executeAiTool(
    'test_tvbox_site',
    { url: `${PUBLIC}/api.php/provide/vod/`, type: 1 },
    createAiToolContext()
  );
  assert.equal(typeOne.ok, false);
  assert.equal(typeOne.error_code, 'unsupported_type');

  const spider = await executeAiTool(
    'test_tvbox_site',
    { url: `${PUBLIC}/api.php/provide/vod/`, type: 3 },
    createAiToolContext()
  );
  assert.equal(spider.ok, false);
  assert.equal(spider.error_code, 'unsupported_spider');

  globalThis.fetch = async (rawUrl) => {
    const url = new URL(String(rawUrl));
    if (url.searchParams.get('ac') === 'detail') {
      return jsonResponse({
        list: [
          {
            vod_id: 1,
            vod_name: '测试影片',
            vod_play_url: `第1集$${PUBLIC}/play.m3u8`,
          },
        ],
      });
    }
    if (url.pathname === '/play.m3u8') return textResponse('#EXTM3U\n');
    return textResponse(
      '<rss><list><video><id>1</id><name>测试影片</name></video></list></rss>',
      'application/xml'
    );
  };
  const result = await executeAiTool(
    'test_tvbox_site',
    { url: `${PUBLIC}/api.php/provide/vod/`, type: 0, keyword: '测试' },
    createAiToolContext()
  );
  assert.equal(result.ok, true);
  assert.equal(result.verdict, 'pass');
  assert.deepEqual(
    result.stages.map((stage) => stage.stage),
    ['search', 'detail', 'play']
  );
  assert.ok(result.stages.every((stage) => stage.ok));
});

test('test_legado_book_source：CSS 四段实测通过；@js 返回 unsupported_rule', async () => {
  const source = createLegadoBookSource();
  stubLegadoBookFetch();
  await assertLegadoBookTestPass(source);
  await assertLegadoBookTestUnsupported(source);
});

function createLegadoBookSource() {
  return {
    bookSourceUrl: PUBLIC,
    searchUrl: `${PUBLIC}/search?q={{key}}`,
    ruleSearch: {
      bookList: '@css:.book-item',
      name: '@css:.title@text',
      author: '@css:.author@text',
      bookUrl: '@css:.title@href',
    },
    ruleBookInfo: {
      name: '@css:.book-title@text',
      intro: '@css:.intro@text',
      tocUrl: '@css:.toc@href',
    },
    ruleToc: {
      chapterList: '@css:.chapter',
      chapterName: '@css:.chapter@text',
      chapterUrl: '@css:.chapter@href',
    },
    ruleContent: { content: '@css:.content@text' },
  };
}

function stubLegadoBookFetch() {
  globalThis.fetch = async (rawUrl) => {
    const url = new URL(String(rawUrl));
    if (url.pathname === '/search') {
      return textResponse(
        '<ul><li class="book-item"><a class="title" href="' +
          `${PUBLIC}/book/1">测试书</a><span class="author">作者</span></li></ul>`
      );
    }
    if (url.pathname === '/book/1') {
      return textResponse(
        `<h1 class="book-title">测试书</h1><div class="intro">简介</div>` +
          `<a class="toc" href="${PUBLIC}/toc">目录</a>`
      );
    }
    if (url.pathname === '/toc') {
      return textResponse(
        `<a class="chapter" href="${PUBLIC}/chapter/1">第一章</a>` +
          `<a class="chapter" href="${PUBLIC}/chapter/2">第二章</a>` +
          `<a class="chapter" href="${PUBLIC}/chapter/3">第三章</a>`
      );
    }
    if (url.pathname === '/chapter/1') {
      return textResponse('<div class="content">正文内容</div>');
    }
    return new Response('not found', { status: 404 });
  };
}

async function assertLegadoBookTestPass(source) {
  const result = await executeAiTool(
    'test_legado_book_source',
    { book_source: source, keyword: '测试', max_items: 2 },
    createAiToolContext()
  );
  assert.equal(result.ok, true);
  assert.equal(result.verdict, 'pass');
  assert.deepEqual(
    result.stages.map((stage) => stage.stage),
    ['search', 'detail', 'toc', 'content']
  );
  assert.ok(result.stages.every((stage) => stage.ok));
  assert.ok(result.stages.every((stage) => Array.isArray(stage.matched_selectors)));
  const tocStage = result.stages.find((stage) => stage.stage === 'toc');
  assert.equal(tocStage.item_count, 2);
  assert.deepEqual(tocStage.sample, ['第一章', '第二章']);
  assert.ok(result.matched_selectors.includes('@css:.book-item'));
}

async function assertLegadoBookTestUnsupported(source) {
  const unsupported = await executeAiTool(
    'test_legado_book_source',
    { book_source: { ...source, searchUrl: `${PUBLIC}/search?q=@js:doit()` } },
    createAiToolContext()
  );
  assert.equal(unsupported.ok, false);
  assert.equal(unsupported.error_code, 'unsupported_rule');

  const unsupportedRule = await executeAiTool(
    'test_legado_book_source',
    {
      book_source: {
        ...source,
        ruleSearch: { ...source.ruleSearch, bookList: '@js:return []' },
      },
    },
    createAiToolContext()
  );
  assert.equal(unsupportedRule.ok, true);
  assert.equal(unsupportedRule.verdict, 'unsupported');
  assert.equal(unsupportedRule.unsupported_rule, '@js:return []');
}

test('领域包：TVBox/Legado 已注册；新增最小领域包只需注册即可被 validate_resource 分派', async () => {
  await assertDomainPacksRegistered();
  await assertDomainPackDispatch();
});

async function assertDomainPacksRegistered() {
  const packs = listDomainPacks();
  assert.deepEqual(
    packs.map((pack) => pack.kind).sort(),
    ['legado_book_source', 'tvbox_json']
  );
  for (const pack of packs) {
    assert.ok(pack.label);
    assert.ok(pack.description);
    assert.ok(Array.isArray(pack.templates) && pack.templates.length > 0);
    assert.equal(typeof getDomainPack(pack.kind).validate, 'function');
    assert.equal(typeof getDomainPack(pack.kind).test, 'function');
  }

  // 测试专用最小领域包：不修改 AI 循环、MCP 协议或展示函数。
  const registered = registerDomainPack({
    kind: 'demo_domain',
    label: '演示领域',
    description: '仅测试用最小领域包',
    validate: ({ content }) => ({ ok: true, kind: 'demo_domain', length: content.length, errors: [], warnings: [] }),
    test: async () => ({ ok: true, stage: 'demo', verdict: 'pass' }),
    templates: [{ id: 'demo', label: '演示模板' }],
  });
  assert.equal(registered.kind, 'demo_domain');
  assert.equal(getDomainPack('demo_domain').label, '演示领域');
}

async function assertDomainPackDispatch() {
  const viaTool = await executeAiTool(
    'validate_resource',
    { kind: 'demo_domain', content: 'hello' },
    createAiToolContext()
  );
  assert.equal(viaTool.ok, true);
  assert.equal(viaTool.kind, 'demo_domain');
  assert.equal(viaTool.length, 5);

  const viaTest = await runDomainPackTest('demo_domain', {});
  assert.equal(viaTest.ok, true);
  assert.equal(viaTest.verdict, 'pass');

  const unknown = await executeAiTool(
    'validate_resource',
    { kind: 'missing_domain', content: 'x' },
    createAiToolContext()
  );
  assert.equal(unknown.ok, false);
  assert.equal(unknown.error_code, 'unsupported_kind');
  assert.equal((await runDomainPackTest('missing_domain', {})).error_code, 'unsupported_kind');

  assert.throws(
    () =>
      registerDomainPack({
        kind: 'demo_domain',
        label: '重复',
        validate: () => ({}),
        test: async () => ({}),
        templates: [],
      }),
    /已注册/
  );
  assert.throws(
    () => registerDomainPack({ kind: 'bad_domain', label: '缺方法', templates: [] }),
    /缺少 validate/
  );
}
