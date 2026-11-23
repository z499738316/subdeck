import { expect, test, type APIRequestContext } from '@playwright/test';
import {
  BASE_PATH,
  createResource,
  expectNoFixtureResidue,
  gotoHash,
  loginApi,
  uniqueSuffix,
  type ResourceFixture,
} from '../helpers/e2e-helpers';

/*
 * P2-1 / P3-2 浏览器腿：无访问密钥的资源点击“复制公开地址”必须把公开 URL
 * 写入真实 Chromium 剪贴板（不含 token）。对象前缀 R2-T-C-，结束后删除并核对零残留。
 */
const PREFIX = `R2-T-C-${uniqueSuffix()}-`;

let api: APIRequestContext;
let resource: ResourceFixture;
let publicPath: string;

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await playwright.request.newContext({ baseURL });
  await loginApi(api);
  resource = await createResource(api, {
    name: `${PREFIX}公开复制`,
    slug: `${PREFIX.toLowerCase()}copy`,
    kind: 'raw',
    content: 'R2-T copy payload\n',
    enabled: true,
  });
  publicPath = `/raw/${resource.slug}.txt`;
});

test.afterAll(async () => {
  if (resource) {
    const response = await api.delete(`${BASE_PATH}/api/resources/${resource.id}`);
    expect([200, 204, 404]).toContain(response.status());
  }
  await expectNoFixtureResidue(api, PREFIX);
  await api?.dispose();
});

test('R2-C-01 无密钥资源复制公开地址不写入 token', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await gotoHash(page, `#/r/${resource.id}`);
  await expect(page.getByTestId('page-editor')).toBeVisible();

  await page.getByTestId('action-open-settings').click();
  const dialog = page.getByTestId('dialog-resource-settings');
  await expect(dialog).toBeVisible();
  const copyButton = dialog.getByTestId('action-copy-public-address');
  await expect(copyButton).toContainText('复制公开地址');

  await copyButton.click();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '已复制' })).toBeVisible();

  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied, '无密钥资源应复制公开地址').toBe(`${baseURL}${publicPath}`);
  expect(copied).not.toContain('token=');
  await expect(dialog).not.toContainText('?token=');
});
