import { expect, test, type Page } from '../helpers/playwright';
import { gotoHash, loginApi } from '../helpers/e2e-helpers';

/*
 * 代理订阅新建后的落点与返回守卫（3.0 契约）：
 * - 保存后停留在编辑页并收敛到不可变 ID 地址 `#/subscriptions/<sub_...>`；
 * - 3.0 不再有一次性链接面板/未复制离开确认：保存成功后返回不弹确认；
 * - 有未保存修改时返回/取消仍弹「有未保存的修改」，留下/放弃行为正确。
 * 本机 e2e 无 Sub-Store 引擎，列表概览、创建与详情接口用 page.route 桩；
 * 断言只覆盖前端导航与守卫，不写库。
 */
const CHECKS_ROUTE = /\/api\/v1\/subscription-checks\/overview(\?.*)?$/;
const CREATE_ROUTE = /\/api\/v1\/subscriptions$/;
const CREATED_NAME = 'R1-T-OTL-created';
const CREATED_ID = 'sub_R1TOTLcreated0001';
const DETAIL_ROUTE = new RegExp(`/api/v1/subscriptions/${CREATED_ID}$`);
const PAGINATION = { page: 1, pageSize: 200, total: 0, totalPages: 1, hasMore: false };

function checksBody() {
  return {
    data: [],
    pagination: PAGINATION,
    meta: {
      engineReady: true,
      summary: { total: 0, ok: 0, failed: 0, unknown: 0, local: 0, attention: 0 },
      lastCheckedAt: new Date().toISOString(),
      settings: { autoEnabled: false, intervalHours: 24, flowThreshold: 80, expireDays: 3 },
      auto: {
        enabled: false,
        intervalHours: 24,
        lastRunAt: '',
        nextRunAt: '',
        dueInSeconds: null,
      },
      activeRun: false,
      generatedAt: new Date().toISOString(),
    },
  };
}

function detailBody() {
  return {
    data: {
      id: CREATED_ID,
      name: CREATED_NAME,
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
      link: null,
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
  await page.route(DETAIL_ROUTE, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(detailBody()),
    }),
  );
  await page.route(CREATE_ROUTE, (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    return route.fulfill({
      status: 201,
      contentType: 'application/json',
      headers: { Location: `/api/v1/subscriptions/${CREATED_ID}` },
      body: JSON.stringify({
        data: {
          subscription: {
            id: CREATED_ID,
            name: CREATED_NAME,
            displayName: 'R1-T-OTL 页面订阅',
            source: 'remote',
            enabled: true,
            hasAccessToken: true,
            link: null,
          },
        },
      }),
    });
  });
}

async function fillForm(page: Page): Promise<void> {
  await page.getByLabel(/^名称/).fill('R1-T-OTL 页面订阅');
  await page.getByRole('tab', { name: '来源' }).click();
  await page.locator('#subscription-url').fill('https://sub.example.test/list');
}

async function fillAndSave(page: Page): Promise<void> {
  await fillForm(page);
  await page.getByTestId('action-save-subscription').click();
}

test('保存后留在编辑页并收敛到 ID 地址，返回列表不弹确认', async ({ page }) => {
  await loginApi(page.request);
  await stubApis(page);
  await gotoHash(page, '#/subscriptions?q=R1-T-OTL');
  await page.getByTestId('action-new-resource').click();
  await expect(page).toHaveURL(/#\/subscriptions\/new$/);
  await fillAndSave(page);

  await expect(page).toHaveURL(new RegExp(`#/subscriptions/${CREATED_ID}$`));
  await expect(page.getByTestId('subscription-editor-title')).toHaveText('编辑代理订阅');
  await expect(page.getByTestId('page-subscription')).toBeVisible();
  // 3.0 不再有一次性链接面板；密钥不回到页面，提示统一 16–128。
  await expect(page.getByText('一次性订阅链接')).toHaveCount(0);
  await expect(page.getByText(/一次性面板/)).toHaveCount(0);
  await expect(page.getByText(/(?<!1)6–128/)).toHaveCount(0);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);

  await page.getByTestId('action-back').click();
  await expect(page).toHaveURL(/#\/subscriptions\?q=R1-T-OTL$/);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
});

test('未保存修改返回：弹「有未保存的修改」；留下保留，放弃回列表', async ({ page }) => {
  await loginApi(page.request);
  await stubApis(page);
  await gotoHash(page, '#/subscriptions?q=R1-T-OTL');
  await page.getByTestId('action-new-resource').click();
  await expect(page).toHaveURL(/#\/subscriptions\/new$/);

  await page.getByLabel(/^名称/).fill('R1-T-OTL 未保存草稿');
  await page.getByTestId('action-back').click();
  const dialog = page.getByRole('dialog').filter({ hasText: '有未保存的修改' });
  await expect(dialog).toContainText('有未保存的修改');
  await expect(dialog).toContainText('离开后当前修改会丢失');
  await dialog.getByRole('button', { name: '继续编辑' }).click();
  await expect(page).toHaveURL(/#\/subscriptions\/new$/);
  await expect(page.getByLabel(/^名称/)).toHaveValue('R1-T-OTL 未保存草稿');

  await page.getByTestId('action-back').click();
  await page
    .getByRole('dialog')
    .filter({ hasText: '有未保存的修改' })
    .getByRole('button', { name: '放弃修改' })
    .click();
  await expect(page).toHaveURL(/#\/subscriptions\?q=R1-T-OTL$/);
});
