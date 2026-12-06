import { e2eApiContext, expect, test, type APIRequestContext } from '../helpers/playwright';
import {
  BASE_PATH,
  createAggregate,
  createResource,
  deleteEntity,
  expectNoFixtureResidue,
  gotoHash,
  loginApi,
  uniqueSuffix,
  type AggregateFixture,
  type ResourceFixture,
} from '../helpers/e2e-helpers';

/*
 * 发布口径：资源只作为聚合来源，不再在资源卡/编辑器/设置里提供公开链接、复制或访问密钥；
 * 公开链接与访问密钥只能在聚合页创建。资源旧直链（rules/tvbox/booksource/opml/raw）
 * 对资源 slug 一律 404，发布出口只有聚合同形路径。对象前缀 R2-T-P-，结束后删除并核对零残留。
 * 测试 token 只保存在内存，不写入日志、断言消息或截图。
 */
const PREFIX = `R2-T-P-${uniqueSuffix()}-`;
const PUBLISH_TOKEN = `R2-T-publish-${uniqueSuffix()}`;

let api: APIRequestContext;
let ruleProxy: ResourceFixture;
let tvbox: ResourceFixture;
let bookSource: ResourceFixture;
let opml: ResourceFixture;
let raw: ResourceFixture;
let fileAggregate: AggregateFixture;

async function seedRuleAndTvbox(): Promise<{
  ruleProxy: ResourceFixture;
  tvbox: ResourceFixture;
}> {
  const ruleProxy = await createResource(api, {
    name: `${PREFIX}代理规则`,
    slug: `${PREFIX.toLowerCase()}rule-proxy`,
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
    content: 'DOMAIN-SUFFIX,r2-publish.example,PROXY\n',
    enabled: true,
  });
  const tvbox = await createResource(api, {
    name: `${PREFIX}TVBox源`,
    slug: `${PREFIX.toLowerCase()}tvbox`,
    kind: 'tvbox_json',
    content: '{"sites":[],"lives":[]}',
    enabled: true,
  });
  return { ruleProxy, tvbox };
}

async function seedBookSource(): Promise<ResourceFixture> {
  return createResource(api, {
    name: `${PREFIX}书源合集`,
    slug: `${PREFIX.toLowerCase()}book-source`,
    kind: 'legado_book_source',
    content: JSON.stringify([
      {
        bookSourceName: `${PREFIX}书源`,
        bookSourceUrl: 'https://example.com/r2-publish-source',
        bookSourceGroup: PREFIX,
        searchUrl: '/search?q=',
        ruleSearch: { bookList: '.result' },
        ruleExplore: { bookList: '.result' },
        ruleBookInfo: { name: '.name' },
        ruleToc: { chapterList: '.chapter' },
        ruleContent: { content: '.content' },
      },
    ]),
    enabled: true,
  });
}

async function seedOpmlAndRaw(): Promise<{ opml: ResourceFixture; raw: ResourceFixture }> {
  const opml = await createResource(api, {
    name: `${PREFIX}OPML清单`,
    slug: `${PREFIX.toLowerCase()}opml`,
    kind: 'opml',
    content: JSON.stringify({
      version: 1,
      title: `${PREFIX}OPML`,
      feeds: [{ title: `${PREFIX}feed`, xmlUrl: 'https://example.com/r2-publish-feed.xml' }],
    }),
    enabled: true,
  });
  const raw = await createResource(api, {
    name: `${PREFIX}通用资源`,
    slug: `${PREFIX.toLowerCase()}raw`,
    kind: 'raw',
    content: 'R2-T publish payload\n',
    enabled: true,
  });
  return { opml, raw };
}

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
  ({ ruleProxy, tvbox } = await seedRuleAndTvbox());
  bookSource = await seedBookSource();
  ({ opml, raw } = await seedOpmlAndRaw());
  fileAggregate = await createAggregate(api, {
    name: `${PREFIX}文件聚合`,
    kind: 'file',
    config: { format: 'opml', resourceIds: [opml.id] },
    accessToken: PUBLISH_TOKEN,
    enabled: true,
  });
});

test.afterAll(async () => {
  if (fileAggregate) {
    const removed = await deleteEntity(api, `${BASE_PATH}/api/v1/aggregates/${fileAggregate.id}`);
    expect([200, 204, 404]).toContain(removed.status);
  }
  for (const resource of [raw, opml, bookSource, tvbox, ruleProxy]) {
    if (!resource) continue;
    const removed = await deleteEntity(api, `${BASE_PATH}/api/v1/resources/${resource.id}`);
    expect([200, 204, 404]).toContain(removed.status);
  }
  await expectNoFixtureResidue(api, PREFIX);
  await api?.dispose();
});

interface LegacyPath {
  label: string;
  path: string;
}

function resourceDirectPaths(): LegacyPath[] {
  return [
    { label: '代理规则', path: `/rules/proxy/${ruleProxy.slug}.list` },
    { label: 'TVBox', path: `/tvbox/${tvbox.slug}.json` },
    { label: 'TVBox 单配置', path: `/tvbox/${tvbox.slug}.json?format=single` },
    { label: '书源', path: `/booksource/${bookSource.slug}.json` },
    { label: 'OPML', path: `/opml/${opml.slug}.xml` },
    { label: 'raw', path: `/raw/${raw.slug}.txt` },
  ];
}

async function expectLegacyNotFound(path: string, label: string): Promise<void> {
  // maxRedirects: 0 让 3xx 原样返回，确保“不 301/302”可被断言。
  const response = await api.get(path, { maxRedirects: 0 });
  expect(response.status(), `${label} 资源直链应 404`).toBe(404);
  expect(response.headers()['cache-control'], `${label} 404 不可缓存`).toBe('no-store');
  // 4.1 起公开作用域的 4xx 在 onSend 移除 ETag，404 不提供内容指纹。
  expect(response.headers().etag, `${label} 404 不应带 ETag`).toBeUndefined();
  expect(response.headers()['last-modified'], `${label} 404 不应带 Last-Modified`).toBeUndefined();
  expect((await response.text()).trim(), `${label} 404 文案`).toBe('Not Found');

  const head = await api.head(path);
  expect(head.status(), `${label} HEAD 应 404`).toBe(404);
  expect(head.headers()['cache-control']).toBe('no-store');
}

test('R2-P-01 资源列表卡不再提供公开链接/访问密钥/去聚合发布，编辑器保留发布引导', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);

  // 资源列表：无复制/接入，也没有「去聚合发布」快捷入口。
  await gotoHash(page, '#/generic');
  await expect(page.getByTestId('page-resources')).toBeVisible();
  const card = page.getByTestId(`card-raw-${raw.id}`);
  await expect(card).toBeVisible();
  await expect(card.getByTestId(`action-copy-link-${raw.id}`)).toHaveCount(0);
  await expect(card.getByTestId(`action-access-${raw.id}`)).toHaveCount(0);
  await expect(card).not.toContainText('受保护');
  await expect(card).not.toContainText('密钥已配置');
  await expect(card.getByTestId(`action-aggregate-${raw.id}`)).toHaveCount(0);
  await expect(card.getByRole('link', { name: /去聚合发布/ })).toHaveCount(0);
  await expect(card).not.toContainText('公开链接请在聚合中创建');
  await expect(card).not.toContainText(`/raw/${raw.slug}.txt`);

  // 资源编辑器：页头无复制公开链接，有去聚合发布；检查器不显示公开地址/密钥状态。
  await gotoHash(page, `#/r/${raw.id}`);
  await expect(page.getByTestId('page-editor')).toBeVisible();
  await expect(page.getByTestId('action-copy-public-link')).toHaveCount(0);
  await expect(page.getByTestId('action-editor-aggregate')).toHaveAttribute(
    'aria-label',
    '去聚合发布',
  );
  await expect(page.getByText('公开可访问')).toHaveCount(0);
  await expect(page.getByText('无访问密钥')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(`/raw/${raw.slug}.txt`);

  // 资源设置：无公开地址、复制、访问密钥区，只保留聚合发布提示。
  await page.getByTestId('action-open-settings').click();
  const dialog = page.getByTestId('dialog-resource-settings');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('field-public-address')).toHaveCount(0);
  await expect(dialog.getByTestId('action-copy-public-address')).toHaveCount(0);
  await expect(dialog.getByTestId('field-access-token')).toHaveCount(0);
  await expect(dialog.getByRole('switch', { name: '启用访问密钥' })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: /复制公开地址|复制受保护链接/ })).toHaveCount(0);
  await expect(dialog).toContainText('公开链接与访问密钥请在聚合页创建');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

test('R2-P-02 资源直链全部 404 且不可缓存，聚合链接是唯一发布出口', async () => {
  // 资源 API 不再对外返回公开地址与访问密钥字段。
  const list = await api.get(`${BASE_PATH}/api/v1/resources`);
  expect(list.status()).toBe(200);
  const listText = await list.text();
  for (const key of ['"publicPath"', '"accessToken"', '"hasAccessToken"', '"maskedUrl"']) {
    expect(listText, `资源 API 不应返回 ${key}`).not.toContain(key);
  }

  for (const item of resourceDirectPaths()) {
    await expectLegacyNotFound(item.path, item.label);
  }

  // 带旧 token（query / 头）仍 404，不出现 401/403 或无鉴权 200。
  const [first] = resourceDirectPaths();
  for (const path of [
    `${first.path}?token=${encodeURIComponent(PUBLISH_TOKEN)}`,
    `${first.path}?access_token=${encodeURIComponent(PUBLISH_TOKEN)}`,
  ]) {
    const response = await api.get(path, { maxRedirects: 0 });
    expect(response.status(), '资源直链带 token 应 404').toBe(404);
    expect(response.headers()['cache-control']).toBe('no-store');
  }
  const headerToken = await api.get(first.path, {
    maxRedirects: 0,
    headers: { 'X-Access-Token': PUBLISH_TOKEN },
  });
  expect(headerToken.status(), '资源直链带 token 头应 404').toBe(404);

  // 未知 slug 与旧资源 slug 表现一致。
  const unknown = await api.get(`/rules/proxy/${PREFIX.toLowerCase()}no-such-resource.list`, {
    maxRedirects: 0,
  });
  expect(unknown.status()).toBe(404);
  expect((await unknown.text()).trim()).toBe('Not Found');
  expect(unknown.headers()['cache-control']).toBe('no-store');
  expect(unknown.headers().etag, '未知 slug 404 不应带 ETag').toBeUndefined();

  // 聚合链接（同形路径的新 slug）是发布出口：无 token 404，带 token 200。
  const publicPath = fileAggregate.publicPath;
  expect(publicPath).toMatch(/^\/opml\/[A-Za-z0-9_-]+$/);
  const denied = await api.get(publicPath, { maxRedirects: 0 });
  expect(denied.status(), '聚合链接缺少 token 应 404').toBe(404);
  expect(denied.headers()['cache-control']).toBe('no-store');
  const allowed = await api.get(`${publicPath}?token=${encodeURIComponent(PUBLISH_TOKEN)}`);
  expect(allowed.status(), '聚合链接带 token 应 200').toBe(200);
  expect(allowed.headers()['content-type']).toContain('application/xml');
  expect(await allowed.text()).toContain('https://example.com/r2-publish-feed.xml');
});
