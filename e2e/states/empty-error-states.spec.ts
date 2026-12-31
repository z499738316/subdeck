import {
  e2eApiContext,
  expect,
  test,
  type APIRequestContext,
  type Page,
} from '../helpers/playwright';
import {
  browserVersion,
  captureShot,
  cleanupFixtures,
  ensureVisualDir,
  expectNoFixtureResidue,
  gotoHash,
  loginApi,
  seedFixtures,
  themeInitScript,
  uniqueSuffix,
  type Fixtures,
} from '../helpers/e2e-helpers';

/*
 * 02 §9.2 的 12 张状态图：空态 / 错误态 / 禁用态 / 编辑器草稿与冲突。
 * 全部在临时 DATA_DIR 上运行；错误态通过 Playwright 路由拦截模拟接口 500。
 */

const PREFIX = `R1-T-S-${uniqueSuffix()}-`;
const VIEWPORT = { width: 1440, height: 900 } as const;

let api: APIRequestContext;
let fixtures: Fixtures;
let version = 'unknown';

test.beforeAll(async ({ playwright, baseURL, browser }) => {
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
  fixtures = await seedFixtures(api, PREFIX);
  version = await browserVersion(browser);
  ensureVisualDir();
});

test.afterAll(async () => {
  if (fixtures) {
    const leftovers = await cleanupFixtures(api, fixtures);
    expect(leftovers, '清理失败项').toEqual([]);
    await expectNoFixtureResidue(api, PREFIX);
  }
  await api?.dispose();
});

async function preparePage(page: Page): Promise<void> {
  await page.setViewportSize(VIEWPORT);
  await page.addInitScript(themeInitScript('dark'));
  await loginApi(page.request);
}

async function shot(page: Page, group: string, fixture: string, route: string, name: string) {
  await captureShot(
    page,
    {
      group,
      theme: 'dark',
      viewport: VIEWPORT,
      route,
      fixture,
      browserVersion: version,
    },
    `state-${name}-dark-1440`,
  );
}

/** 只拦截指定 GET 接口并返回 500，其他请求放行。 */
async function failGet(page: Page, pattern: RegExp, message: string): Promise<void> {
  await page.route(pattern, async (route) => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({
        error: {
          code: 'internal_error',
          message,
          fieldErrors: [],
          requestId: 'r1-e2e',
        },
      }),
    });
  });
}

test('S01 资源空态', async ({ page }) => {
  await preparePage(page);
  await gotoHash(page, '#/?q=R1-T-S-no-match');
  await expect(page.getByTestId('state-empty')).toBeVisible();
  await expect(page.getByText('没有匹配的结果。')).toBeVisible();
  await shot(page, 'S01', '资源空态', '#/?q=R1-T-S-no-match', 's01-resources-empty');
});

test('S02 资源错误态', async ({ page }) => {
  await preparePage(page);
  await failGet(page, /\/api\/v1\/resources(\?.*)?$/, 'R1-T 模拟资源接口失败');
  await gotoHash(page, '#/');
  await expect(page.getByTestId('state-error')).toBeVisible();
  await expect(page.getByText('资源加载失败')).toBeVisible();
  await shot(page, 'S02', '资源错误态', '#/', 's02-resources-error');
});

test('S03 聚合空态', async ({ page }) => {
  await preparePage(page);
  await gotoHash(page, '#/aggregates?kind=substore');
  await expect(page.getByText('没有匹配的结果。')).toBeVisible();
  await shot(page, 'S03', '聚合空态', '#/aggregates?kind=substore', 's03-aggregates-empty');
});

test('S04 聚合错误态', async ({ page }) => {
  await preparePage(page);
  await failGet(page, /\/api\/v1\/aggregates(\?.*)?$/, 'R1-T 模拟聚合接口失败');
  await gotoHash(page, '#/aggregates');
  await expect(page.getByTestId('page-aggregates')).toBeVisible();
  await expect(page.getByRole('alert')).toBeVisible();
  await shot(page, 'S04', '聚合错误态', '#/aggregates', 's04-aggregates-error');
});

test('S05 MCP 空态', async ({ page }) => {
  await preparePage(page);
  await gotoHash(page, '#/mcp?q=R1-T-S-no-match');
  await expect(page.getByText('没有匹配的 MCP')).toBeVisible();
  await shot(page, 'S05', 'MCP 空态', '#/mcp?q=R1-T-S-no-match', 's05-mcp-empty');
});

test('S06 MCP 错误态', async ({ page }) => {
  await preparePage(page);
  await failGet(page, /\/api\/v1\/mcp\/servers(\?.*)?$/, 'R1-T 模拟 MCP 接口失败');
  await gotoHash(page, '#/mcp');
  await expect(page.getByTestId('page-mcp')).toBeVisible();
  await expect(page.getByRole('alert')).toBeVisible();
  await shot(page, 'S06', 'MCP 错误态', '#/mcp', 's06-mcp-error');
});

/** 只拦截 GET 通知投递列表并返回契约空列表，隔离共享库中其他用例产生的投递记录。 */
async function emptyNotificationDeliveries(page: Page): Promise<void> {
  await page.route(/\/api\/v1\/notification-deliveries(\?.*)?$/, async (route) => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        data: [],
        pagination: { page: 1, pageSize: 50, total: 0, totalPages: 0, hasMore: false },
        meta: { retentionDays: 30 },
      }),
    });
  });
}

test('S07 通知日志空态', async ({ page }) => {
  await preparePage(page);
  await emptyNotificationDeliveries(page);
  await gotoHash(page, '#/logs?tab=notify');
  await expect(page.getByText('还没有发送记录').first()).toBeVisible();
  await shot(page, 'S07', '通知日志空态', '#/logs?tab=notify', 's07-logs-empty');
});

test('S08 通知日志错误态', async ({ page }) => {
  await preparePage(page);
  await failGet(page, /\/api\/v1\/notification-deliveries(\?.*)?$/, 'R1-T 模拟通知日志接口失败');
  await gotoHash(page, '#/logs?tab=notify');
  await expect(page.getByText('无法读取通知记录')).toBeVisible();
  await shot(page, 'S08', '通知日志错误态', '#/logs?tab=notify', 's08-logs-error');
});

test('S09 设置错误态', async ({ page }) => {
  await preparePage(page);
  await failGet(page, /\/api\/v1\/settings(\?.*)?$/, 'R1-T 模拟设置接口失败');
  await gotoHash(page, '#/settings');
  await expect(page.getByTestId('page-settings')).toBeVisible();
  await expect(page.getByText('设置读取失败')).toBeVisible();
  await shot(page, 'S09', '设置错误态', '#/settings', 's09-settings-error');
});

test('S11 编辑器草稿态', async ({ page }) => {
  await preparePage(page);
  await gotoHash(page, `#/r/${fixtures.ruleProxy.id}`);
  await expect(page.getByTestId('page-editor')).toBeVisible();
  await expect(page.getByTestId('editor-codemirror')).toBeVisible();
  await page.locator('[data-testid="editor-codemirror"] .cm-content').click();
  await page.keyboard.type('DOMAIN,r1-draft.example,DIRECT');
  await expect(page.getByTestId('editor-dirty')).toBeVisible();
  await expect(page.getByTestId('editor-dirty')).toContainText('未保存');
  await shot(page, 'S11', '编辑器草稿态', `#/r/${fixtures.ruleProxy.id}`, 's11-editor-dirty');
});

test('S12 编辑器保存冲突态', async ({ page }) => {
  const id = fixtures.ruleProxy.id;
  await preparePage(page);
  await gotoHash(page, `#/r/${id}`);
  await expect(page.getByTestId('editor-codemirror')).toBeVisible();

  // 读取当前修订号，再用 API 制造一次服务端更新，让编辑器持有的修订号过期。
  const current = await api.get(`/api/v1/resources/${id}`);
  expect(current.status()).toBe(200);
  const currentPayload = (await current.json()) as { data: { revision: number } };
  const updated = await api.put(`/api/v1/resources/${id}`, {
    headers: { 'If-Match': `"rev-${currentPayload.data.revision}"` },
    data: {
      name: fixtures.ruleProxy.name,
      content: 'DOMAIN,r1-external.example,DIRECT\n',
    },
  });
  expect(updated.status(), await updated.text()).toBe(200);

  await page.locator('[data-testid="editor-codemirror"] .cm-content').click();
  await page.keyboard.type('DOMAIN,r1-local.example,DIRECT');
  await expect(page.getByTestId('editor-dirty')).toBeVisible();
  await page.getByTestId('editor-save').click();
  await expect(page.getByTestId('editor-conflict')).toBeVisible();
  await shot(page, 'S12', '编辑器冲突态', `#/r/${id}`, 's12-editor-conflict');
  await page.getByTestId('editor-conflict').getByRole('button', { name: '取消' }).click();
  await expect(page.getByTestId('editor-conflict')).toBeHidden();
});
