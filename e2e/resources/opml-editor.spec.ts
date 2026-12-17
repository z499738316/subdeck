import fs from 'node:fs';
import type { Download, Page } from '@playwright/test';
import { e2eApiContext, expect, test, type APIRequestContext } from '../helpers/playwright';
import {
  BASE_PATH,
  createResource,
  deleteEntity,
  expectNoFixtureResidue,
  expectNoPageOverflow,
  gotoHash,
  loginApi,
  uniqueSuffix,
  type ResourceFixture,
} from '../helpers/e2e-helpers';

/*
 * R13 OPML 编辑器真实浏览器链路：XML 导入归一为 content JSON、保存不 422、
 * 工具栏 / 预览导出 .opml XML 一致、DTD/ENTITY 客户端拒绝且不改内容、390 无溢出。
 * 全部夹具使用 R13-T- 前缀并在 afterAll 清理。
 */

const PREFIX = `R13-T-${uniqueSuffix()}-`;
const FEED_A = 'https://feed.example.test/a.xml';
const FEED_AI = 'https://feed.example.test/ai.xml';
const XML_OK = `<?xml version="1.0" encoding="UTF-8"?>
<opml version="2.0">
  <head><title>D2 &amp; OPML</title></head>
  <body>
    <outline text="未分类" title="未分类" xmlUrl="${FEED_A}" htmlUrl="https://feed.example.test/a" />
    <outline text="技术">
      <outline text="AI">
        <outline text="AI 周报" title="AI 周报" type="rss" xmlUrl="${FEED_AI}" />
        <outline text="重复" xmlUrl="${FEED_AI}" />
      </outline>
    </outline>
  </body>
</opml>`;
const XML_DTD = `<?xml version="1.0"?><!DOCTYPE opml><opml version="2.0"><body></body></opml>`;

let api: APIRequestContext;
let resource: ResourceFixture;
let emptyResource: ResourceFixture;

async function uploadFile(page: Page, name: string, mimeType: string, text: string): Promise<void> {
  const input = page.locator('[data-testid="editor-toolbar"] input[type="file"]');
  await input.setInputFiles({ name, mimeType, buffer: Buffer.from(text, 'utf8') });
}

async function readDownload(download: Download): Promise<string> {
  const filePath = await download.path();
  if (!filePath) throw new Error('下载文件不存在');
  return fs.readFileSync(filePath, 'utf8');
}

async function savedContent(): Promise<string> {
  const response = await api.get(`${BASE_PATH}/api/v1/resources/${resource.id}`);
  expect(response.status()).toBe(200);
  const payload = (await response.json()) as { data: { content: string } };
  return payload.data.content;
}

async function saveEditor(page: Page, id: number = resource.id): Promise<void> {
  const saved = page.waitForResponse(
    (response) =>
      response.url().includes(`/api/v1/resources/${id}`) && response.request().method() === 'PUT',
  );
  await page.getByTestId('editor-save').click();
  expect((await saved).status()).toBe(200);
}

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
  resource = await createResource(api, {
    name: `${PREFIX}OPML 清单`,
    slug: `${PREFIX.toLowerCase()}opml`,
    kind: 'opml',
    content: '',
    enabled: true,
  });
  emptyResource = await createResource(api, {
    name: `${PREFIX}空 OPML 清单`,
    slug: `${PREFIX.toLowerCase()}opml-empty`,
    kind: 'opml',
    content: '',
    enabled: true,
  });
});

test.afterAll(async () => {
  if (api && resource) {
    await deleteEntity(api, `${BASE_PATH}/api/v1/resources/${resource.id}`);
  }
  if (api && emptyResource) {
    await deleteEntity(api, `${BASE_PATH}/api/v1/resources/${emptyResource.id}`);
  }
  if (api) await expectNoFixtureResidue(api, PREFIX);
  await api?.dispose();
});

test('OPML 编辑器：XML 导入归一为 JSON、保存 200、工具栏与预览下载 .opml 一致', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await gotoHash(page, `#/r/${resource.id}`);
  await expect(page.getByTestId('page-opml')).toBeVisible();
  await uploadFile(page, 'feeds.opml', 'application/xml', XML_OK);
  await expect(page.getByTestId('field-opml-title')).toHaveValue('D2 & OPML');
  await expect(page.getByTestId('field-feed-title-0')).toHaveValue('未分类');
  await expect(page.getByTestId('field-feed-url-0')).toHaveValue(FEED_A);
  await expect(page.getByTestId('field-feed-title-1')).toHaveValue('AI 周报');
  await expect(page.getByTestId('field-feed-url-1')).toHaveValue(FEED_AI);
  await expect(page.locator('[data-testid^="field-feed-title-"]')).toHaveCount(2);
  await saveEditor(page);
  const content = await savedContent();
  expect(content.trim().startsWith('<')).toBe(false);
  const doc = JSON.parse(content) as {
    title: string;
    feeds: Array<{ title: string; xmlUrl: string; htmlUrl?: string; category?: string }>;
  };
  expect(doc.title).toBe('D2 & OPML');
  expect(doc.feeds).toHaveLength(2);
  expect(doc.feeds[0]).toMatchObject({
    title: '未分类',
    xmlUrl: FEED_A,
    htmlUrl: 'https://feed.example.test/a',
  });
  expect(doc.feeds[1]).toMatchObject({ title: 'AI 周报', xmlUrl: FEED_AI, category: '技术 / AI' });

  const toolbarDownload = page.waitForEvent('download');
  await page.getByTestId('action-download').click();
  const downloaded = await toolbarDownload;
  expect(downloaded.suggestedFilename()).toBe(`${resource.slug}.opml`);
  const xml = await readDownload(downloaded);
  expect(xml).toContain('<title>D2 &amp; OPML</title>');
  expect(xml).toContain('<outline text="技术 / AI" title="技术 / AI">');
  expect(xml.split(`xmlUrl="${FEED_AI}"`).length - 1).toBe(1);
  expect(xml.indexOf(FEED_A)).toBeLessThan(xml.indexOf(FEED_AI));

  await page.getByTestId('action-preview-opml').click();
  const dialog = page.getByTestId('dialog-opml-preview');
  await expect(dialog).toBeVisible();
  const previewDownload = page.waitForEvent('download');
  await dialog.getByTestId('action-download-opml-preview').click();
  const previewed = await previewDownload;
  expect(previewed.suggestedFilename()).toBe(`${resource.slug}.opml`);
  expect(await readDownload(previewed)).toBe(xml);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

test('OPML 编辑器：DTD 导入被拒绝且不改内容/不发保存，390 无横向溢出', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await gotoHash(page, `#/r/${resource.id}`);
  await expect(page.getByTestId('page-opml')).toBeVisible();
  await uploadFile(page, 'feeds.opml', 'application/xml', XML_OK);
  await expect(page.getByTestId('field-opml-title')).toHaveValue('D2 & OPML');
  const puts: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'PUT' && request.url().includes(`/api/v1/resources/${resource.id}`)) {
      puts.push(request.url());
    }
  });
  await uploadFile(page, 'evil.opml', 'application/xml', XML_DTD);
  const error = page.getByTestId('opml-import-error');
  await expect(error).toBeVisible();
  await expect(error).toContainText('DTD 或 ENTITY');
  await expect(page.getByTestId('field-opml-title')).toHaveValue('D2 & OPML');
  await expect(page.locator('[data-testid^="field-feed-title-"]')).toHaveCount(2);
  expect(puts).toEqual([]);

  await page.setViewportSize({ width: 390, height: 844 });
  await expectNoPageOverflow(page);
});

test('OPML 编辑器：空 XML 导入归一为空内容、保存 200 且导出合法 .opml', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await gotoHash(page, `#/r/${emptyResource.id}`);
  await expect(page.getByTestId('page-opml')).toBeVisible();
  const emptyXml =
    '<?xml version="1.0"?><opml version="2.0"><head><title></title></head><body></body></opml>';
  await uploadFile(page, 'empty.opml', 'application/xml', emptyXml);
  await expect(page.getByTestId('opml-import-error')).toBeHidden();
  await expect(page.getByTestId('field-opml-title')).toHaveValue('');
  await expect(page.locator('[data-testid^="field-feed-title-"]')).toHaveCount(0);
  // 空清单保持空内容：通过资源设置改名称触发保存，PUT 200 且内容仍为空串（不产生 feeds: [] JSON）。
  await page.getByTestId('action-open-settings').click();
  const settings = page.getByTestId('dialog-resource-settings');
  await expect(settings).toBeVisible();
  await settings.getByTestId('field-name').fill(`${PREFIX}空 OPML 已保存`);
  const saved = page.waitForResponse(
    (res) =>
      res.url().includes(`/api/v1/resources/${emptyResource.id}`) &&
      res.request().method() === 'PUT',
  );
  await settings.getByRole('button', { name: '保存设置' }).click();
  expect((await saved).status()).toBe(200);
  const response = await api.get(`${BASE_PATH}/api/v1/resources/${emptyResource.id}`);
  expect(response.status()).toBe(200);
  const payload = (await response.json()) as { data: { content: string; name: string } };
  expect(payload.data.content).toBe('');
  expect(payload.data.name).toBe(`${PREFIX}空 OPML 已保存`);
  const downloadPromise = page.waitForEvent('download');
  await page.getByTestId('action-download').click();
  const downloaded = await downloadPromise;
  expect(downloaded.suggestedFilename()).toBe(`${emptyResource.slug}.opml`);
  const xml = await readDownload(downloaded);
  expect(xml).toContain('<opml version="2.0">');
  expect(xml).toContain('</opml>');
  await expectNoPageOverflow(page);
});
