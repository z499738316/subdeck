import { expect, test, type Page } from '../helpers/playwright';
import { expectNoPageOverflow, gotoHash, loginApi } from '../helpers/e2e-helpers';

/*
 * 代理订阅编辑独立页（2026-11-28 用户反馈）：
 * - 列表卡编辑进入 `/subscriptions/<name>` 页面，搜索行 + 与 `?new=1` 进入 `/subscriptions/new`；
 * - 页面复用订阅编辑器，不再出现 Sheet 外壳；取消/返回遵守未保存确认；
 * - 390/900/1440 无横向溢出。
 * 本机 E2E 无 Sub-Store 引擎，用只读路由桩提供列表与详情，不写库。
 */

const CHECKS_ROUTE = /\/deck\/api\/v1\/subscription-checks\/overview(\?.*)?$/;
const DETAIL_ROUTE = /\/deck\/api\/v1\/subscriptions\/sub_mock-sub$/;
const CREATE_ROUTE = /\/deck\/api\/v1\/subscriptions$/;
const PAGINATION = { page: 1, pageSize: 200, total: 1, totalPages: 1, hasMore: false };

function checkItem(now: string) {
  return {
    subscriptionId: 'sub_mock-sub',
    name: 'mock-sub',
    displayName: '页面订阅',
    remark: '',
    source: 'remote',
    host: 'sub.invalid',
    enabled: true,
    multiAddress: false,
    noFlow: true,
    engineReady: true,
    running: false,
    status: 'ok',
    statusLabel: '正常',
    checkState: 'ok',
    latest: null,
    lastSuccessAt: now,
    configChanged: false,
    currentSignature: '',
    ttfb: { recent: 120, median: 120, sampleCount: 2, sampleLimit: 20, medianAt: now },
    traffic: {
      noFlow: true,
      present: false,
      upload: null,
      download: null,
      used: null,
      total: null,
      percent: null,
      stale: false,
      sourceAt: '',
    },
    expire: {
      value: null,
      known: false,
      expired: false,
      daysLeft: null,
      noExpiry: true,
      stale: false,
      sourceAt: '',
    },
    attention: { flowHit: false, expireHit: false, any: false, reasons: [] },
  };
}

function checksBody() {
  const now = new Date().toISOString();
  return {
    data: [checkItem(now)],
    pagination: PAGINATION,
    meta: {
      engineReady: true,
      summary: { total: 1, ok: 1, failed: 0, unknown: 0, local: 0, attention: 0 },
      lastCheckedAt: now,
      settings: { autoEnabled: false, intervalHours: 24, flowThreshold: 80, expireDays: 3 },
      auto: { enabled: false, intervalHours: 24, lastRunAt: '', nextRunAt: '', dueInSeconds: null },
      activeRun: false,
      generatedAt: now,
    },
  };
}

function detailBody() {
  return {
    data: {
      id: 'sub_mock-sub',
      name: 'mock-sub',
      displayName: '页面订阅',
      remark: '',
      source: 'remote',
      host: 'sub.invalid',
      tag: [],
      noCache: false,
      noFlow: false,
      mergeSources: '',
      process: [],
      processCount: 0,
      enabled: true,
      link: null,
      hasAccessToken: false,
      url: 'https://sub.invalid/mock',
      ua: '',
      subUserinfo: '',
    },
  };
}

async function stubSubscriptionApis(
  page: Page,
  onCreate?: (body: Record<string, unknown>) => void,
): Promise<void> {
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
    onCreate?.(route.request().postDataJSON() as Record<string, unknown>);
    return route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({
        data: {
          subscription: {
            id: 'sub_mock-sub',
            name: 'sub-newpagesub0001',
            displayName: 'new-page-sub',
            source: 'remote',
            enabled: true,
            hasAccessToken: false,
            link: null,
          },
        },
      }),
    });
  });
}

test('列表编辑进入独立页面，不再打开 Sheet', async ({ page }) => {
  await loginApi(page.request);
  await stubSubscriptionApis(page);
  await gotoHash(page, '#/subscriptions');
  await page.getByTestId('action-edit-subscription-mock-sub').click();
  await expect(page).toHaveURL(/#\/subscriptions\/sub_mock-sub$/);
  await expect(page.getByTestId('page-subscription')).toBeVisible();
  await expect(page.getByTestId('sheet-subscription')).toHaveCount(0);
  await expect(page.getByTestId('subscription-editor-title')).toHaveText('编辑代理订阅');
  await expect(page.getByLabel(/^名称/)).toHaveValue('页面订阅');
  await expect(page.getByLabel(/内部名称/)).toHaveCount(0);
  await expect(page.getByTestId('page-subscription')).toContainText('页面订阅');
  await expect(page.getByTestId('page-subscription')).not.toContainText('sub_mock-sub');
});

test('搜索行 + 与 ?new=1 都进入 /subscriptions/new 页面', async ({ page }) => {
  await loginApi(page.request);
  await stubSubscriptionApis(page);
  await gotoHash(page, '#/subscriptions');
  await page.getByTestId('action-new-resource').click();
  await expect(page).toHaveURL(/#\/subscriptions\/new$/);
  await expect(page.getByTestId('page-subscription')).toBeVisible();
  await expect(page.getByTestId('subscription-editor-title')).toHaveText('新建代理订阅');
  await expect(page.getByLabel(/^名称/)).toHaveValue('');
  await expect(page.getByLabel(/内部名称/)).toHaveCount(0);
  await expect(page.getByTestId('page-subscription')).not.toContainText(/sub-[A-Za-z0-9_-]{12,16}/);
  await expect(page.getByTestId('sheet-subscription')).toHaveCount(0);

  await gotoHash(page, '#/subscriptions?new=1');
  await expect(page).toHaveURL(/#\/subscriptions\/new$/);
  await expect(page.getByTestId('page-subscription')).toBeVisible();
});

test('取消与返回遵守未保存修改确认', async ({ page }) => {
  await loginApi(page.request);
  await stubSubscriptionApis(page);
  await gotoHash(page, '#/subscriptions/sub_mock-sub');
  await expect(page.getByTestId('page-subscription')).toBeVisible();
  await page.getByLabel(/^名称/).fill('改过的名称');
  await page.getByTestId('action-back').click();
  await expect(page.getByText('有未保存的修改')).toBeVisible();
  await page.getByRole('button', { name: '继续编辑' }).click();
  await expect(page).toHaveURL(/#\/subscriptions\/sub_mock-sub$/);

  await page.getByTestId('action-cancel-subscription').click();
  await expect(page.getByText('放弃未保存的修改？')).toBeVisible();
  await page.getByRole('button', { name: '放弃修改' }).click();
  await expect(page).toHaveURL(/#\/subscriptions$/);
  await expect(page.getByTestId('subscriptions-view')).toBeVisible();
});

test('创建保存后留在编辑页并收敛到 ID 地址，随机内部标识不出现在界面', async ({ page }) => {
  let created: Record<string, unknown> | null = null;
  await loginApi(page.request);
  await stubSubscriptionApis(page, (body) => {
    created = body;
  });
  await gotoHash(page, '#/subscriptions/new');
  await page.getByLabel(/^名称/).fill('新页面订阅');
  await expect(page.getByTestId('page-subscription')).not.toContainText(/sub-[A-Za-z0-9_-]{12,16}/);
  await page.getByRole('tab', { name: '来源' }).click();
  await page.getByLabel(/订阅地址/).fill('https://sub.invalid/new-page-sub');
  await page.getByTestId('action-save-subscription').click();
  await expect(page).toHaveURL(/#\/subscriptions\/sub_mock-sub$/);
  await expect(page.getByTestId('subscription-editor-title')).toHaveText('编辑代理订阅');
  await expect(page.getByTestId('page-subscription')).toBeVisible();
  expect(created).not.toBeNull();
  expect(created!.displayName).toBe('新页面订阅');
  expect(String(created!.name)).toMatch(/^sub-[A-Za-z0-9_-]{16}$/);
  expect(String(created!.name)).not.toContain('/');
});

test('编辑页 390/900/1440 无横向溢出', async ({ page }) => {
  await loginApi(page.request);
  await stubSubscriptionApis(page);
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 900, height: 900 },
    { width: 1440, height: 900 },
  ]) {
    await page.setViewportSize(viewport);
    await gotoHash(page, '#/subscriptions/sub_mock-sub');
    await expect(page.getByTestId('page-subscription')).toBeVisible();
    await expectNoPageOverflow(page);
    await expect(page.getByTestId('sheet-subscription')).toHaveCount(0);
  }
});
