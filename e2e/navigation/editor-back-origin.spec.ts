import {
  e2eApiContext,
  expect,
  test,
  type APIRequestContext,
  type Page,
} from '../helpers/playwright';
import {
  cleanupFixtures,
  createResource,
  expectNoFixtureResidue,
  gotoHash,
  loginApi,
  readContentFrame,
  seedFixtures,
  themeInitScript,
  uniqueSuffix,
  type Fixtures,
  type ResourceFixture,
} from '../helpers/e2e-helpers';

/*
 * AC-06 返回回到来时页面（2026-11-30 界面批）：
 * - 类型页滚动后进入编辑器，返回按钮与浏览器后退都回到同一类型页并还原滚动位置；
 * - 「全部」页返回还原 URL 与滚动；
 * - 无来路直开编辑链接返回所属类型页（5 类）；
 * - 删除后回所属类型页顶部；
 * - 加载失败后返回不丢来路；
 * - 未保存守卫先拦截，留下不导航、丢弃后离开（R2）。
 * 使用真实后端 + 临时 DATA_DIR；夹具前缀 R1-T-BACK-，afterAll 清理。
 */

const PREFIX = `R1-T-BACK-${uniqueSuffix()}-`;

let api: APIRequestContext;
let fixtures: Fixtures;
const extra: ResourceFixture[] = [];

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
  fixtures = await seedFixtures(api, PREFIX);
  // 12 条代理规则让类型页可滚（3 列 × 4 行，356 高/行）。
  for (let index = 0; index < 12; index += 1) {
    extra.push(
      await createResource(api, {
        name: `${PREFIX}滚动规则 ${index}`,
        slug: `${PREFIX.toLowerCase()}scroll-${index}`,
        kind: 'rules',
        ruleType: 'proxy',
        behavior: 'classical',
        format: 'text',
        content: `DOMAIN-SUFFIX,scroll-${index}.example.com,PROXY\n`,
        enabled: true,
      }),
    );
  }
});

test.afterAll(async () => {
  for (const resource of extra) {
    const detail = await api.get(`/deck/api/v1/resources/${resource.id}`);
    if (detail.status() === 404) continue;
    const revision = Number(
      ((await detail.json()) as { data?: { revision?: number } }).data?.revision,
    );
    const response = await api.delete(`/deck/api/v1/resources/${resource.id}`, {
      headers: { 'If-Match': `"rev-${Number.isFinite(revision) && revision > 0 ? revision : 1}"` },
    });
    expect([200, 204, 404], `清理 ${resource.id}`).toContain(response.status());
  }
  if (fixtures) {
    const leftovers = await cleanupFixtures(api, fixtures);
    expect(leftovers, '清理失败项').toEqual([]);
    await expectNoFixtureResidue(api, PREFIX);
  }
  await api?.dispose();
});

async function openApp(page: Page, hash: string): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(themeInitScript('dark'));
  await loginApi(page.request);
  await gotoHash(page, hash);
}

async function scrollerTop(page: Page): Promise<number> {
  return (await readContentFrame(page)).scrollerScrollTop ?? 0;
}

async function wheelScroll(page: Page, delta: number): Promise<number> {
  const box = await page.getByTestId('shell-content-scroll').boundingBox();
  await page.mouse.move((box?.x ?? 0) + (box?.width ?? 0) / 2, (box?.y ?? 0) + 300);
  await page.mouse.wheel(0, delta);
  await expect.poll(() => scrollerTop(page)).toBeGreaterThan(0);
  return scrollerTop(page);
}

/** 直接触发卡片编辑链接，避免 Playwright 自动滚动改变列表 scrollTop。 */
async function clickEditWithoutScroll(page: Page, id: number): Promise<void> {
  await page.evaluate((resourceId) => {
    const link = document.querySelector(`[data-testid="action-edit-resource-${resourceId}"]`);
    if (!(link instanceof HTMLElement)) throw new Error(`缺少编辑链接 ${resourceId}`);
    link.click();
  }, id);
}

async function expectBackToList(page: Page, hash: string, saved: number): Promise<void> {
  await expect(page).toHaveURL(new RegExp(`${hash.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
  await expect(page.getByTestId('page-resources')).toBeVisible();
  await expect.poll(() => scrollerTop(page), '滚动位置还原 ±2').toBeGreaterThanOrEqual(saved - 2);
  expect(await scrollerTop(page)).toBeLessThanOrEqual(saved + 2);
}

const TYPE_PAGE = `#/rules/proxy?q=${PREFIX}`;

test('类型页滚动 → 卡片编辑 → 返回按钮：URL 与滚动位置还原', async ({ page }) => {
  await openApp(page, TYPE_PAGE);
  await expect(page.getByTestId('page-resources')).toBeVisible();
  const saved = await wheelScroll(page, 400);
  const target = extra[8];
  await clickEditWithoutScroll(page, target.id);
  await expect(page.getByTestId('page-editor')).toBeVisible();
  await page.getByTestId('action-back').click();
  await expectBackToList(page, TYPE_PAGE, saved);
});

test('类型页滚动 → 卡片编辑 → 浏览器后退：与返回按钮一致', async ({ page }) => {
  await openApp(page, TYPE_PAGE);
  await expect(page.getByTestId('page-resources')).toBeVisible();
  const saved = await wheelScroll(page, 400);
  const target = extra[7];
  await clickEditWithoutScroll(page, target.id);
  await expect(page.getByTestId('page-editor')).toBeVisible();
  await page.goBack();
  await expectBackToList(page, TYPE_PAGE, saved);
});

test('「全部」页滚动后进入编辑器再返回：回 #/ 并还原滚动', async ({ page }) => {
  await openApp(page, '#/');
  await expect(page.getByTestId('page-resources')).toBeVisible();
  const saved = await wheelScroll(page, 300);
  await page.getByTestId(`action-edit-resource-${extra[2].id}`).click();
  await expect(page.getByTestId('page-editor')).toBeVisible();
  await page.getByTestId('action-back').click();
  await expect(page).toHaveURL(/\/deck\/#\/$/);
  await expect(page.getByTestId('page-resources')).toBeVisible();
  await expect.poll(() => scrollerTop(page)).toBeGreaterThanOrEqual(saved - 2);
});

test('无来路直开 5 类编辑链接：返回到所属类型页', async ({ page }) => {
  const cases: [string, string, string][] = [
    [`#/r/${fixtures.ruleProxy.id}`, 'action-back', '#/rules/proxy'],
    [`#/r/${fixtures.aiModel.id}`, 'action-back', '#/ai-models'],
    ['#/subscriptions/new', 'action-back', '#/subscriptions'],
    [`#/profile/${fixtures.aggProfile.id}`, '返回聚合列表', '#/aggregates?kind=profile'],
    [`#/aggregates/mcp/${fixtures.mcp.aggregationId}`, '返回聚合', '#/aggregates?kind=mcp'],
  ];
  for (const [route, backName, expected] of cases) {
    await openApp(page, route);
    await expect(page.getByTestId('shell-content')).toBeVisible();
    if (backName === 'action-back') {
      await page.getByTestId('action-back').click();
    } else {
      await page.getByRole('link', { name: backName }).click();
    }
    await expect(page).toHaveURL(new RegExp(`${expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
    expect(await scrollerTop(page), `${route} 返回后回顶`).toBe(0);
  }
});

test('删除资源后回所属类型页顶部', async ({ page }) => {
  const doomed = await createResource(api, {
    name: `${PREFIX}待删除`,
    slug: `${PREFIX.toLowerCase()}doomed`,
    kind: 'rules',
    ruleType: 'replace',
    content: '[]',
    enabled: true,
  });
  extra.push(doomed);
  await openApp(page, `#/r/${doomed.id}`);
  await expect(page.getByTestId('page-editor')).toBeVisible();
  await page.getByTestId('action-more').click();
  await page.getByRole('menuitem', { name: '删除资源' }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toContainText('删除资源');
  await confirm.getByRole('checkbox').click();
  await confirm.getByRole('button', { name: '删除资源' }).click();
  await expect(page).toHaveURL(/#\/rules\/replace$/);
  await expect(page.getByTestId('page-resources')).toBeVisible();
  expect(await scrollerTop(page), '删除后回类型页顶部').toBe(0);
});

test('加载失败后返回：回来时页面，不丢来路', async ({ page }) => {
  await openApp(page, TYPE_PAGE);
  await expect(page.getByTestId('page-resources')).toBeVisible();
  const detailRoute = /\/deck\/api\/v1\/resources\/\d+(\?.*)?$/;
  await page.route(detailRoute, async (route) => {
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
          message: 'R1 模拟资源接口失败',
          fieldErrors: [],
          requestId: 'r1-e2e',
        },
      }),
    });
  });
  await page.getByTestId(`action-edit-resource-${extra[3].id}`).click();
  await expect(page.getByTestId('editor-error')).toBeVisible();
  await page.getByTestId('action-back').click();
  await expect(page).toHaveURL(new RegExp(`${TYPE_PAGE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
  await page.unroute(detailRoute);
});

test('未保存守卫：返回先拦截，留下不导航、放弃后离开', async ({ page }) => {
  await openApp(page, TYPE_PAGE);
  await expect(page.getByTestId('page-resources')).toBeVisible();
  const saved = await wheelScroll(page, 200);
  await clickEditWithoutScroll(page, extra[6].id);
  await expect(page.getByTestId('page-editor')).toBeVisible();
  const content = page.getByTestId('editor-codemirror').locator('.cm-content');
  await content.click();
  await page.keyboard.type('DOMAIN-SUFFIX,dirty.example.com,PROXY\n');
  await expect(page.getByTestId('editor-dirty')).toBeVisible();

  await page.getByTestId('action-back').click();
  await expect(page.getByText('有未保存的修改')).toBeVisible();
  await page.getByRole('button', { name: '继续编辑' }).click();
  await expect(page.getByTestId('page-editor')).toBeVisible();

  await page.getByTestId('action-back').click();
  await page.getByRole('button', { name: '放弃修改' }).click();
  await expectBackToList(page, TYPE_PAGE, saved);
});
