import { expect, test, type Page } from '@playwright/test';
import { gotoHash, loginApi } from '../helpers/e2e-helpers';

/*
 * AC-22 / AC-24-1：带一次性链接的新建代理订阅保存后留在编辑页。
 * 本机 e2e 无 Sub-Store 引擎，创建与详情接口用 page.route 桩；断言只覆盖前端导航与守卫。
 */
const CHECKS_ROUTE = /\/deck\/api\/subscription-checks$/;
const CREATE_ROUTE = /\/deck\/api\/substore\/subscriptions$/;
const DETAIL_ROUTE = /\/deck\/api\/substore\/subscriptions\/(R1-T-OTL-[^/]+)$/;
const CREATED_NAME = 'R1-T-OTL-created';
const ONE_TIME_LINK = `https://deck.example.test/sub/${CREATED_NAME}?token=R1-T-OTL-ONE-TIME`;

function checksBody() {
  return {
    engineReady: true,
    items: [],
    summary: { total: 0, ok: 0, attention: 0 },
    lastCheckedAt: new Date().toISOString(),
    generatedAt: new Date().toISOString(),
    activeRun: false,
  };
}

function detailBody(name: string) {
  return {
    subscription: {
      name,
      displayName: 'R1-T-OTL 页面订阅',
      remark: '',
      source: 'remote',
      host: 'sub.example.test',
      tag: [],
      noCache: false,
      noFlow: false,
      mergeSources: '',
      process: [],
      processCount: 0,
      enabled: true,
      hasAccessToken: true,
      url: 'https://sub.example.test/list',
      ua: '',
      subUserinfo: '',
    },
  };
}

async function stubApis(page: Page): Promise<void> {
  await page.route(CHECKS_ROUTE, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(checksBody()),
    }),
  );
  await page.route(DETAIL_ROUTE, (route) => {
    const name = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop() || '');
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(detailBody(name)),
    });
  });
  await page.route(CREATE_ROUTE, (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    return route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({
        subscription: { name: CREATED_NAME },
        oneTimeLink: ONE_TIME_LINK,
      }),
    });
  });
}

async function fillAndSave(page: Page): Promise<void> {
  await page.getByLabel(/^名称/).fill('R1-T-OTL 页面订阅');
  await page.getByRole('tab', { name: '来源' }).click();
  await page.locator('#subscription-url').fill('https://sub.example.test/list');
  await page.getByTestId('action-save-subscription').click();
}

test.beforeEach(async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
});

test('保存后留在编辑页：不弹确认、链接可复制、复制后返回不弹', async ({ page }) => {
  await loginApi(page.request);
  await stubApis(page);
  await gotoHash(page, '#/subscriptions?q=R1-T-OTL');
  await page.getByTestId('action-new-resource').click();
  await expect(page).toHaveURL(/#\/subscriptions\/new$/);
  await fillAndSave(page);

  await expect(page).toHaveURL(new RegExp(`#/subscriptions/${CREATED_NAME}$`));
  await expect(page.getByTestId('subscription-editor-title')).toHaveText('编辑代理订阅');
  await expect(page.getByText('一次性订阅链接')).toBeVisible();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);

  await page.getByRole('button', { name: '复制链接' }).click();
  await expect(page.getByRole('button', { name: '已复制' })).toBeVisible();
  await page.getByTestId('action-back').click();
  await expect(page).toHaveURL(/#\/subscriptions\?q=R1-T-OTL$/);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
});

test('未复制直接返回：弹「一次性链接尚未复制」；留下保留链接，离开回列表', async ({ page }) => {
  await loginApi(page.request);
  await stubApis(page);
  await gotoHash(page, '#/subscriptions?q=R1-T-OTL');
  await page.getByTestId('action-new-resource').click();
  await fillAndSave(page);
  await expect(page).toHaveURL(new RegExp(`#/subscriptions/${CREATED_NAME}$`));

  await page.getByTestId('action-back').click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('一次性链接尚未复制，确定离开？');
  await expect(dialog).toContainText('离开后链接会从内存清除，无法再次查看');
  await page.getByRole('button', { name: '留下' }).click();
  await expect(page).toHaveURL(new RegExp(`#/subscriptions/${CREATED_NAME}$`));
  await expect(page.getByText('一次性订阅链接')).toBeVisible();

  await page.getByTestId('action-back').click();
  await page.getByRole('button', { name: '离开' }).click();
  await expect(page).toHaveURL(/#\/subscriptions\?q=R1-T-OTL$/);
});
