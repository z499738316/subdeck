import crypto from 'node:crypto';
import {
  e2eApiContext,
  expect,
  test,
  type APIRequestContext,
  type Page,
} from '../helpers/playwright';
import {
  BASE_PATH,
  deleteEntity,
  expectNoFixtureResidue,
  expectNoPageOverflow,
  gotoHash,
  loginApi,
  scanSecrets,
  seedSubstoreAggregate,
  uniqueSuffix,
  type AggregateFixture,
} from '../helpers/e2e-helpers';

/*
 * 聚合订阅链接二维码（2026-12-31）：四类入口冒烟、受保护二次确认与警告、Esc 回焦、
 * 390 命中区与无溢出、本地生成零外部请求、DQ 图像不泄漏 token。
 * 夹具唯一前缀 + afterAll 清理；含密钥二维码图片不落盘、不入库。
 */

const PREFIX = `QR-E2E-${uniqueSuffix()}-`;
const PROTECTED_TOKEN = `QR-E2E-token-${crypto.randomBytes(16).toString('hex')}`;

let api: APIRequestContext;
let publicAggregate: AggregateFixture;
let protectedAggregate: AggregateFixture;

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
  publicAggregate = await seedSubstoreAggregate(api, {
    name: `${PREFIX}公开`,
    slug: `qr-${uniqueSuffix()}a`,
  });
  protectedAggregate = await seedSubstoreAggregate(api, {
    name: `${PREFIX}受保护`,
    slug: `qr-${uniqueSuffix()}b`,
    accessToken: PROTECTED_TOKEN,
  });
});

test.afterAll(async () => {
  if (!api) return;
  for (const fixture of [publicAggregate, protectedAggregate]) {
    if (fixture) await deleteEntity(api, `${BASE_PATH}/api/v1/aggregates/${fixture.id}`);
  }
  await expectNoFixtureResidue(api, PREFIX);
  await api.dispose();
});

async function openLinkDialog(page: Page, aggregate: AggregateFixture) {
  await loginApi(page.request);
  await gotoHash(page, `#/aggregates?q=${encodeURIComponent(aggregate.name)}`);
  await expect(page.getByTestId('page-aggregates')).toBeVisible();
  await page.getByTestId(`action-formats-${aggregate.id}`).click();
  const dialog = page.getByRole('dialog', { name: '订阅链接', exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

function linksPosts(page: Page): string[] {
  const urls: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && /\/api\/v1\/aggregates\/\d+\/links$/.test(request.url())) {
      urls.push(request.url());
    }
  });
  return urls;
}

test('QR-E2E-01 公开订阅聚合：二维码弹层可见、Esc 关闭回焦、父弹窗保持且重新请求', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const dialog = await openLinkDialog(page, publicAggregate);
  const trigger = page.getByTestId('action-qr-format-mihomo');
  await expect(trigger).toHaveAccessibleName('显示二维码：Clash.Meta (mihomo)');
  const links = linksPosts(page);
  const posted = page.waitForRequest(
    (request) =>
      request.method() === 'POST' && /\/api\/v1\/aggregates\/\d+\/links$/.test(request.url()),
  );
  await trigger.click();
  expect((await posted).postDataJSON()).toMatchObject({ format: 'mihomo' });
  const qrDialog = page.getByTestId('dialog-link-qr');
  await expect(qrDialog).toBeVisible();
  const svg = qrDialog.locator('svg[role="img"]');
  await expect(svg).toBeVisible();
  await expect(svg).toHaveAttribute('aria-label', '订阅链接二维码：Clash.Meta (mihomo)');
  await expect(svg).toHaveAttribute('data-testid', 'link-qr-code');
  await expect(qrDialog.getByText('格式：Clash.Meta (mihomo)')).toBeVisible();
  await expect(qrDialog.locator('title, desc')).toHaveCount(0);

  await page.keyboard.press('Escape');
  await expect(qrDialog).toBeHidden();
  await expect(dialog).toBeVisible();
  await expect(trigger).toBeFocused();
  expect(links).toHaveLength(1);

  await trigger.click();
  await expect(qrDialog).toBeVisible();
  expect(links).toHaveLength(2);

  // 遮罩点击关闭二维码弹层，父弹窗保持。
  await page
    .locator('.sd-dialog-overlay')
    .last()
    .click({ position: { x: 5, y: 5 } });
  await expect(qrDialog).toBeHidden();
  await expect(dialog).toBeVisible();
});

test('QR-E2E-02 受保护聚合：取消不请求，确认后展示警告且 DOM/storage 无 token', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openLinkDialog(page, protectedAggregate);
  const trigger = page.getByTestId('action-qr-format-mihomo');
  const links = linksPosts(page);
  await trigger.click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText('显示受保护链接的二维码？');
  await expect(confirm).toContainText('二维码包含访问密钥');
  await confirm.getByRole('button', { name: '取消' }).click();
  await expect(confirm).toBeHidden();
  await expect(page.getByTestId('dialog-link-qr')).toBeHidden();
  expect(links).toHaveLength(0);

  await trigger.click();
  await confirm.getByRole('button', { name: '显示二维码' }).click();
  const qrDialog = page.getByTestId('dialog-link-qr');
  await expect(qrDialog).toBeVisible();
  await expect(qrDialog.getByText('含访问密钥，请勿截图或分享')).toBeVisible();
  await expect(qrDialog.locator('svg[role="img"]')).toBeVisible();
  expect(links).toHaveLength(1);
  expect(await qrDialog.innerText()).not.toContain(PROTECTED_TOKEN);
  expect((await scanSecrets(page, [PROTECTED_TOKEN])).hits).toEqual([]);

  await page.keyboard.press('Escape');
  await expect(qrDialog).toBeHidden();
  expect((await scanSecrets(page, [PROTECTED_TOKEN])).hits).toEqual([]);
});

test('QR-E2E-03 390：命中区 44、二维码弹层与父弹窗均无横向溢出、底部入口可用', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const dialog = await openLinkDialog(page, publicAggregate);
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(
    true,
  );
  const trigger = page.getByTestId('action-qr-format-mihomo');
  const box = await trigger.boundingBox();
  expect(box?.width ?? 0).toBeGreaterThanOrEqual(43.5);
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(43.5);
  await trigger.click();
  const qrDialog = page.getByTestId('dialog-link-qr');
  await expect(qrDialog).toBeVisible();
  const svg = qrDialog.locator('svg[role="img"]');
  await expect(svg).toBeVisible();
  const svgBox = await svg.boundingBox();
  expect(svgBox?.width ?? 0).toBeGreaterThanOrEqual(200);
  expect(svgBox?.width ?? 0).toBeLessThanOrEqual(240.5);
  expect(await qrDialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(
    true,
  );
  await expectNoPageOverflow(page);
  await page.keyboard.press('Escape');
  await expect(qrDialog).toBeHidden();
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('action-qr-default')).toHaveAccessibleName('显示二维码：公开地址');

  await page.getByTestId('action-qr-default').click();
  await expect(qrDialog).toBeVisible();
  await expect(qrDialog.getByText('默认链接')).toBeVisible();
});

test('QR-E2E-04 本地生成：无外部资源请求，深色主题下二维码仍白底黑码', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openLinkDialog(page, publicAggregate);
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'dark';
  });
  const external: string[] = [];
  const links = linksPosts(page);
  page.on('request', (request) => {
    if (new URL(request.url()).origin !== new URL(page.url()).origin) external.push(request.url());
  });
  await page.getByTestId('action-qr-format-json').click();
  const qrDialog = page.getByTestId('dialog-link-qr');
  const svg = qrDialog.locator('svg[role="img"]');
  await expect(svg).toBeVisible();
  const colors = await svg.evaluate((element) => ({
    rect: element.querySelector('rect')?.getAttribute('fill'),
    path: element.querySelector('path')?.getAttribute('fill'),
    shape: element.getAttribute('shape-rendering'),
  }));
  expect(colors).toEqual({ rect: 'white', path: 'black', shape: 'crispEdges' });
  expect(await qrDialog.locator('img, iframe, svg image').count()).toBe(0);
  expect(links).toHaveLength(1);
  expect(external).toEqual([]);
});
