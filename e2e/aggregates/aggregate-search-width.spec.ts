import { expect, test } from '../helpers/playwright';
import { expectNoPageOverflow, gotoHash, loginApi, themeInitScript } from '../helpers/e2e-helpers';

/*
 * AC-04 聚合搜索框固定宽度（2026-11-30 界面批）：
 * - 1440×900 下 9 个类型页签的 #aggregate-search 均为 380px；
 * - 与资源页 #resource-search 同宽；
 * - 390 下占满一行、无横向溢出；
 * - 加载态与空态不改变工具栏结构。
 * 使用真实后端 + 临时 DATA_DIR；只读，不创建数据。
 */

const KINDS = ['all', 'rules', 'tvbox', 'book_source', 'ai', 'profile', 'file', 'substore', 'mcp'];

test('1440：9 个页签搜索框均为 380px，与资源页一致', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(themeInitScript('dark'));
  await loginApi(page.request);

  for (const kind of KINDS) {
    await gotoHash(page, `#/aggregates?kind=${kind}`);
    const search = page.locator('#aggregate-search');
    await expect(search).toBeVisible();
    const box = await search.boundingBox();
    expect(box?.width ?? 0, `kind=${kind} 搜索框宽 380`).toBeCloseTo(380, 0);
  }

  await gotoHash(page, '#/rules/proxy');
  const resourceSearch = page.locator('#resource-search');
  await expect(resourceSearch).toBeVisible();
  const resourceBox = await resourceSearch.boundingBox();
  expect(resourceBox?.width ?? 0, '资源页搜索框同为 380').toBeCloseTo(380, 0);
});

test('1440：加载态与空态搜索框仍为 380px，工具栏结构不跳', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(themeInitScript('dark'));
  await loginApi(page.request);

  await page.route(/\/api\/v1\/aggregates(\?.*)?$/, async (route) => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 1200));
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        data: [],
        pagination: { page: 1, pageSize: 50, total: 0, totalPages: 1, hasMore: false },
        meta: {
          formats: [],
          stats: {
            total: 0,
            enabled: 0,
            protected: 0,
            expired: 0,
            kinds: { substore: 0, rules: 0, tvbox: 0, ai: 0, book_source: 0, profile: 0, file: 0 },
          },
        },
      }),
    });
  });
  await gotoHash(page, '#/aggregates?kind=rules');
  const search = page.locator('#aggregate-search');
  await expect(search).toBeVisible();
  const duringLoad = await search.boundingBox();
  expect(duringLoad?.width ?? 0, '加载态 380').toBeCloseTo(380, 0);
  await expect(page.getByText('共 0 个结果')).toBeVisible({ timeout: 10_000 });
  const empty = await search.boundingBox();
  expect(empty?.width ?? 0, '空态 380').toBeCloseTo(380, 0);
  await page.unroute(/\/api\/v1\/aggregates(\?.*)?$/);
});

test('390：搜索框占满一行且无横向溢出', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(themeInitScript('light'));
  await loginApi(page.request);
  await gotoHash(page, '#/aggregates?kind=all');
  const search = page.locator('#aggregate-search');
  await expect(search).toBeVisible();
  const box = await search.boundingBox();
  expect(box?.width ?? 0, '390 搜索框 > 300').toBeGreaterThan(300);
  const toolbar = page.getByRole('toolbar', { name: '聚合搜索' });
  const toolbarBox = await toolbar.boundingBox();
  expect(box?.width ?? 0, '接近工具栏内容宽').toBeGreaterThan((toolbarBox?.width ?? 0) * 0.8);
  await expectNoPageOverflow(page);
});
