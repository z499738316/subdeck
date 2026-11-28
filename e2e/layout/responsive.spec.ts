import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import {
  cleanupFixtures,
  expectNoFixtureResidue,
  expectNoPageOverflow,
  gotoHash,
  loginApi,
  seedFixtures,
  uniqueSuffix,
  type Fixtures,
} from '../helpers/e2e-helpers';

/*
 * 02 §9.5 响应式 12 项：6 个页面组 × 390/900。
 * 断言页面级无横向溢出、移动底栏 6 项且触控 >=40、弹窗不超视口、
 * 表格/代码容器内部横滚、900 断点显示图标轨。
 */

const PREFIX = `R1-T-W-${uniqueSuffix()}-`;
const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 900, height: 900 },
] as const;

let api: APIRequestContext;
let fixtures: Fixtures;

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await playwright.request.newContext({ baseURL });
  await loginApi(api);
  fixtures = await seedFixtures(api, PREFIX);
});

test.afterAll(async () => {
  if (fixtures) {
    const leftovers = await cleanupFixtures(api, fixtures);
    expect(leftovers, '清理失败项').toEqual([]);
    await expectNoFixtureResidue(api, PREFIX);
  }
  await api?.dispose();
});

const pageGroups = [
  { name: '资源', route: '#/', testId: 'page-resources' },
  { name: '聚合', route: '#/aggregates', testId: 'page-aggregates' },
  { name: 'MCP', route: '#/mcp', testId: 'page-mcp' },
  { name: '日志', route: '#/logs?tab=access', testId: 'page-logs' },
  { name: '设置', route: '#/settings', testId: 'page-settings' },
  { name: '接入', route: '#/services/family', testId: 'page-services' },
] as const;

async function seedAccessLog(): Promise<void> {
  // 造一条真实访问记录，确保移动端卡片/表格有数据行可验证。
  await api.get(
    `/rules/proxy/${fixtures.aggRules.slug}.list?token=${encodeURIComponent(
      fixtures.aggRules.accessToken,
    )}`,
  );
}

async function assertMobileShell(page: Page): Promise<void> {
  const mobileNav = page.locator('nav[aria-label="移动主导航"]');
  await expect(mobileNav).toBeVisible();
  const navHeight = await mobileNav.evaluate((element) => element.getBoundingClientRect().height);
  expect(navHeight, '移动底栏高度 64').toBeCloseTo(64, 0);
  const links = mobileNav.getByRole('link');
  await expect(links).toHaveCount(6);
  for (const link of await links.all()) {
    const box = await link.boundingBox();
    expect(box, '底栏链接应有布局盒').not.toBeNull();
    if (box) {
      expect(box.height, '触控高度应 >= 40').toBeGreaterThanOrEqual(40);
      expect(box.width, '触控宽度应 >= 40').toBeGreaterThanOrEqual(40);
    }
  }
  // 2.6.0：底栏留白在壳根节点（footer 静态块之后的 padding），内容区不再重复。
  const rootPaddingBottom = await page.evaluate(() => {
    const root = document.querySelector('#root > div');
    return root ? getComputedStyle(root).paddingBottom : '0px';
  });
  expect(Number.parseFloat(rootPaddingBottom), '壳根节点应给底栏留出空间').toBeGreaterThanOrEqual(
    63.5,
  );
  const shellPaddingBottom = await page
    .getByTestId('shell-content')
    .evaluate((element) => getComputedStyle(element).paddingBottom);
  expect(Number.parseFloat(shellPaddingBottom), '移动内容区不重复底栏留白').toBeLessThanOrEqual(1);
  // F-A 补充：移动底栏按真实路由高亮，当前一级项恰好 1 个 aria-current="page"。
  await expect(mobileNav.locator('a[aria-current="page"]'), '移动底栏应恰好 1 项高亮').toHaveCount(
    1,
  );
}

async function assertDesktopShell(page: Page): Promise<void> {
  await expect(page.locator('nav[aria-label="移动主导航"]')).toBeHidden();
  await expect(page.locator('aside').first()).toBeVisible();
  const asideWidth = await page
    .locator('aside')
    .first()
    .evaluate((element) => element.getBoundingClientRect().width);
  expect(asideWidth, '900 断点应显示 76px 图标轨').toBeCloseTo(76, 0);
}

async function assertLogsRegion(page: Page, width: number): Promise<void> {
  const region = page.getByRole('region', { name: /访问日志.*可横向滚动/ });
  await expect(region).toBeVisible();
  // 02 §9.5：<lg 用移动卡片（字段名可见），>=lg 用表格；容器本身可横向滚动，
  // 页面级不得溢出（由 expectNoPageOverflow 断言）。
  if (width < 900) {
    await expect(region.getByRole('button', { name: /访问日志 #/ }).first()).toBeVisible();
    await expect(region.locator('table').first()).toBeHidden();
  } else {
    await expect(region.locator('table').first()).toBeVisible();
  }
  const overflowX = await region.evaluate((element) => getComputedStyle(element).overflowX);
  expect(['auto', 'scroll'], '容器应允许内部横向滚动').toContain(overflowX);
  await expectNoPageOverflow(page);
}

async function assertNewResourceDialog(
  page: Page,
  viewport: { width: number; height: number },
): Promise<void> {
  // 类型页的按钮直接打开本类型创建，不再出现资源类型选择器。
  await gotoHash(page, '#/rules');
  await expect(page.getByTestId('page-resources')).toBeVisible();
  await page.getByTestId('action-new-resource').click();
  const dialog = page.getByTestId('dialog-new-resource');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('新建规则');
  await expect(dialog.getByTestId('field-kind')).toHaveCount(0);
  await expect(dialog.getByTestId('field-ruleType-proxy')).toBeVisible();
  const box = await dialog.boundingBox();
  expect(box).not.toBeNull();
  if (box) {
    expect(box.x).toBeGreaterThanOrEqual(-1);
    expect(box.y).toBeGreaterThanOrEqual(-1);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 1);
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
}

for (const group of pageGroups) {
  for (const viewport of VIEWPORTS) {
    test(`响应式 ${group.name} ${viewport.width}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await loginApi(page.request);
      if (group.name === '日志') await seedAccessLog();
      await gotoHash(page, group.route);
      await expect(page.getByTestId(group.testId)).toBeVisible();
      await expectNoPageOverflow(page);
      if (viewport.width < 900) await assertMobileShell(page);
      else await assertDesktopShell(page);
      if (group.name === '日志') await assertLogsRegion(page, viewport.width);
      if (group.name === '资源') await assertNewResourceDialog(page, viewport);
    });
  }
}
