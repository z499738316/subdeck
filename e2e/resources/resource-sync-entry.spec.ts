import { e2eApiContext, expect, test, type APIRequestContext } from '../helpers/playwright';
import {
  cleanupFixtures,
  createResource,
  deleteEntity,
  expectNoFixtureResidue,
  expectNoPageOverflow,
  gotoHash,
  loginApi,
  seedFixtures,
  themeInitScript,
  uniqueSuffix,
  type Fixtures,
  type ResourceFixture,
} from '../helpers/e2e-helpers';

/*
 * AC-07 同步入口可见（2026-11-30 界面批）：
 * - 有来源地址的资源：卡片操作栏左侧、表格行内、编辑器工具栏都有可见入口；
 * - 无 sourceUrl 的自定义资源不渲染入口（不是禁用）；
 * - 点击走确认，未确认不发请求，确认后恰好一次；
 * - 卡片请求体保持空对象，编辑器请求体带 revision（R4）；
 * - 「资源设置」里的「立即同步」保留。
 * 使用真实后端 + 临时 DATA_DIR；同步接口用 route stub，不真实外呼。
 */

const PREFIX = `R1-T-SYNC-${uniqueSuffix()}-`;
const SOURCE_URL = 'https://example.test/tvbox.json';

let api: APIRequestContext;
let fixtures: Fixtures;
let withSource: ResourceFixture;
let withoutSource: ResourceFixture;

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
  fixtures = await seedFixtures(api, PREFIX);
  withSource = await createResource(api, {
    name: `${PREFIX}同步源`,
    slug: `${PREFIX.toLowerCase()}sync-tvbox`,
    kind: 'tvbox_json',
    content: '{"sites":[],"lives":[]}',
    enabled: true,
    sourceUrl: SOURCE_URL,
  });
  withoutSource = await createResource(api, {
    name: `${PREFIX}自定义源`,
    slug: `${PREFIX.toLowerCase()}custom-tvbox`,
    kind: 'tvbox_json',
    content: '{"sites":[],"lives":[]}',
    enabled: true,
  });
});

test.afterAll(async () => {
  for (const resource of [withSource, withoutSource]) {
    if (!resource) continue;
    const response = await deleteEntity(api, `/deck/api/v1/resources/${resource.id}`);
    expect([200, 204, 404], `清理 ${resource.id}`).toContain(response.status);
  }
  if (fixtures) {
    const leftovers = await cleanupFixtures(api, fixtures);
    expect(leftovers, '清理失败项').toEqual([]);
    await expectNoFixtureResidue(api, PREFIX);
  }
  await api?.dispose();
});

function syncRoute(id: number): RegExp {
  return new RegExp(`/deck/api/v1/resources/${id}/actions/sync(\\?.*)?$`);
}

test('卡片：有来源地址显示同步按钮，自定义资源不渲染', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(themeInitScript('dark'));
  await loginApi(page.request);
  await gotoHash(page, '#/tvbox');
  const syncCard = page.getByTestId(`card-tvbox_json-${withSource.id}`);
  await expect(syncCard).toBeVisible();
  const button = syncCard.getByTestId(`action-sync-resource-${withSource.id}`);
  await expect(button).toBeVisible();
  await expect(button).toHaveAccessibleName(`同步 ${withSource.name}`);
  await expect(button).toHaveAttribute('title', '同步');

  const customCard = page.getByTestId(`card-tvbox_json-${withoutSource.id}`);
  await expect(customCard).toBeVisible();
  await expect(customCard.getByTestId(`action-sync-resource-${withoutSource.id}`)).toHaveCount(0);
  // 「⋯」菜单不再有「从来源更新」。
  await syncCard.getByTestId(`action-more-resource-${withSource.id}`).click();
  await expect(page.getByRole('menu')).not.toContainText('从来源更新');
  await page.keyboard.press('Escape');
});

test('卡片：未确认不发请求，确认后恰好一次且请求体为空对象', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(themeInitScript('dark'));
  await loginApi(page.request);
  const bodies: string[] = [];
  await page.route(syncRoute(withSource.id), async (route) => {
    if (route.request().method() !== 'POST') {
      await route.continue();
      return;
    }
    bodies.push(route.request().postData() ?? '');
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: { changed: true, warnings: [] } }),
    });
  });
  await gotoHash(page, '#/tvbox');
  const card = page.getByTestId(`card-tvbox_json-${withSource.id}`);
  await card.getByTestId(`action-sync-resource-${withSource.id}`).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toContainText('从来源更新');
  await confirm.getByRole('button', { name: '取消' }).click();
  expect(bodies, '取消不发请求').toHaveLength(0);

  await card.getByTestId(`action-sync-resource-${withSource.id}`).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '继续更新' }).click();
  await expect.poll(() => bodies.length, '确认后恰好一次').toBe(1);
  expect(bodies[0], '卡片同步不携带请求体').toBe('');
  await page.unroute(syncRoute(withSource.id));
});

test('表格视图：行内有可见同步按钮，自定义资源不渲染', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(themeInitScript('light'));
  await loginApi(page.request);
  await gotoHash(page, '#/tvbox?view=table');
  await expect(page.getByTestId('resource-table')).toBeVisible();
  await expect(page.getByTestId(`action-sync-resource-${withSource.id}`).first()).toBeVisible();
  await expect(page.getByTestId(`action-sync-resource-${withoutSource.id}`)).toHaveCount(0);
});

test('编辑器：工具栏「同步」可见，确认后请求不带 revision；自定义资源无入口', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(themeInitScript('dark'));
  await loginApi(page.request);

  const bodies: string[] = [];
  await page.route(syncRoute(withSource.id), async (route) => {
    if (route.request().method() !== 'POST') {
      await route.continue();
      return;
    }
    bodies.push(route.request().postData() ?? '');
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: { changed: false, warnings: [] } }),
    });
  });
  await gotoHash(page, `#/r/${withSource.id}`);
  const toolbar = page.getByTestId('editor-toolbar');
  const sync = toolbar.getByTestId('action-editor-sync');
  await expect(sync).toBeVisible();
  await expect(sync).toContainText('同步');
  await expect(sync).toHaveAttribute('title', '从来源同步');
  await sync.click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toContainText('立即从来源同步？');
  await expect(confirm).toContainText('未保存修改会丢失');
  await confirm.getByRole('button', { name: '开始同步' }).click();
  await expect.poll(() => bodies.length, '编辑器同步恰好一次').toBe(1);
  expect(bodies[0], '编辑器同步不带 revision（3.0 用服务端当前修订）').toBe('');
  await page.unroute(syncRoute(withSource.id));

  await gotoHash(page, `#/r/${withoutSource.id}`);
  await expect(page.getByTestId('page-editor')).toBeVisible();
  await expect(page.getByTestId('action-editor-sync')).toHaveCount(0);
});

test('「资源设置」弹窗里的「立即同步」保留', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(themeInitScript('dark'));
  await loginApi(page.request);
  await gotoHash(page, `#/r/${withSource.id}`);
  await page.getByTestId('action-open-settings').click();
  const dialog = page.getByTestId('dialog-resource-settings');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('action-sync-source')).toContainText('立即同步');
});

test('390：同步按钮可见、命中区 ≥40，无横向溢出', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(themeInitScript('light'));
  await loginApi(page.request);
  await gotoHash(page, '#/tvbox');
  const button = page.getByTestId(`action-sync-resource-${withSource.id}`);
  await expect(button).toBeVisible();
  const box = await button.boundingBox();
  expect(box?.width ?? 0, '390 同步命中区宽').toBeGreaterThanOrEqual(40);
  expect(box?.height ?? 0, '390 同步命中区高').toBeGreaterThanOrEqual(40);
  await expectNoPageOverflow(page);
});
