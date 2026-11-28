import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import {
  cleanupFixtures,
  expectNoFixtureResidue,
  gotoHash,
  loginApi,
  seedFixtures,
  themeInitScript,
  uniqueSuffix,
  type Fixtures,
} from '../helpers/e2e-helpers';

/*
 * 2.6.0 壳层 v3（02-ui §15，参考 FastNet）：
 * - 浮动玻璃菜单卡：≥1200 260 可收起 / 900–1199 强制 76 rail；top 120、bottom 64；
 * - 内容左偏移 = inset + 卡宽 + gap（292/108/100/0）；顶栏 64 + 会话标签条 40/48；
 * - 桌面页脚 fixed 48 从内容左缘开始；<900 静态页脚 56；无场景头/粒子/聚光残留。
 * 除“聚合子路由归并标签”外只读页面；夹具使用临时 DATA_DIR，afterAll 清理，不写生产数据。
 */

const PREFIX = `R1-T-SHELL-${uniqueSuffix()}-`;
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

async function openApp(page: Page, hash: string, viewport = { width: 1440, height: 900 }) {
  await loginApi(page.request);
  await page.setViewportSize(viewport);
  await page.addInitScript(themeInitScript('dark'));
  await gotoHash(page, hash);
  await expect(page.getByTestId('shell-sidebar')).toBeVisible();
}

async function sidebarWidth(page: Page): Promise<number> {
  return page
    .getByTestId('shell-sidebar')
    .evaluate((element) => element.getBoundingClientRect().width);
}

async function sidebarBox(page: Page) {
  return page.getByTestId('shell-sidebar').evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      left: rect.left,
      top: rect.top,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
      radius: Number.parseFloat(style.borderTopLeftRadius),
      position: style.position,
      blur: style.backdropFilter,
    };
  });
}

async function contentLeft(page: Page): Promise<number> {
  return page
    .getByTestId('shell-content')
    .evaluate((element) => element.getBoundingClientRect().left);
}

test('≥1200：浮动卡 260 + 4 分组 + 6 项；收起为 76 且内容左偏移同步', async ({ page }) => {
  await openApp(page, '#/');
  expect(await sidebarWidth(page)).toBeCloseTo(260, 0);
  const sidebar = page.getByTestId('shell-sidebar');
  await expect(sidebar.getByRole('group')).toHaveCount(4);
  for (const key of ['resources', 'aggregates', 'ai', 'services', 'logs', 'settings']) {
    await expect(page.getByTestId(`sidebar-${key}`)).toBeVisible();
  }
  await expect(page.getByTestId('sidebar-resources')).toHaveAttribute('aria-current', 'page');
  // 02-ui §15.3：卡 left 24 / top 120 / bottom=视口−64 / 圆角 16 / 玻璃 18。
  const box = await sidebarBox(page);
  expect(box.position).toBe('fixed');
  expect(box.left).toBeCloseTo(24, 0);
  expect(box.top).toBeCloseTo(120, 0);
  expect(box.bottom).toBeCloseTo(836, 0);
  expect(box.height).toBeCloseTo(716, 0);
  expect(box.radius).toBeCloseTo(16, 0);
  expect(box.blur).toContain('blur(18px)');
  // 品牌在顶栏且与菜单卡同左缘（24），不再在侧栏。
  const brand = page
    .locator('[data-testid="shell-topbar"]')
    .getByRole('link', { name: '订阅控制台 Sub-Deck 首页' });
  await expect(brand).toBeVisible();
  const brandBox = await brand.boundingBox();
  expect(brandBox?.x ?? -1, '品牌胶囊左缘 24').toBeCloseTo(24, 0);
  expect(brandBox?.height ?? 0, '品牌胶囊高 44').toBeCloseTo(44, 0);
  await expect(sidebar.getByRole('link', { name: '订阅控制台 Sub-Deck 首页' })).toHaveCount(0);
  // 内容左偏移 = 24 + 260 + 8 = 292。
  expect(await contentLeft(page)).toBeCloseTo(292, 0);
  const topbar = await page.getByTestId('shell-topbar').boundingBox();
  expect(topbar?.height ?? 0, '顶栏 64').toBeCloseTo(64, 0);
  const tabbar = await page.getByTestId('shell-tabbar').boundingBox();
  expect(tabbar?.height ?? 0, '桌面页签条 40').toBeCloseTo(40, 0);
  expect((tabbar?.y ?? 0) + (tabbar?.height ?? 0), '页签条底 104').toBeCloseTo(104, 0);
  const gutter = await page
    .locator('.sd-page-gutter')
    .first()
    .evaluate((element) => ({
      maxWidth: getComputedStyle(element).maxWidth,
      paddingTop: getComputedStyle(element).paddingTop,
      paddingLeft: getComputedStyle(element).paddingLeft,
    }));
  expect(gutter.maxWidth, '内容最大宽 1600').toBe('1600px');
  expect(gutter.paddingTop, '内容首行 top 120').toBe('16px');
  expect(gutter.paddingLeft, 'gutter 16').toBe('16px');

  await page.getByTestId('sidebar-collapse').click();
  await expect.poll(() => sidebarWidth(page)).toBeCloseTo(76, 0);
  await expect.poll(() => contentLeft(page)).toBeCloseTo(108, 0);
  await expect(page.getByTestId('sidebar-collapse')).toHaveAttribute('aria-expanded', 'false');
});

test('900–1199：强制 rail 76，折叠按钮不显示，内容左 100', async ({ page }) => {
  await openApp(page, '#/aggregates', { width: 1024, height: 900 });
  expect(await sidebarWidth(page)).toBeCloseTo(76, 0);
  await expect(page.getByTestId('sidebar-collapse')).toBeHidden();
  expect(await contentLeft(page)).toBeCloseTo(100, 0);
  const box = await sidebarBox(page);
  expect(box.left).toBeCloseTo(16, 0);
  expect(box.top).toBeCloseTo(120, 0);
  expect(box.bottom).toBeCloseTo(836, 0);
  const brandBox = await page
    .locator('[data-testid="shell-topbar"]')
    .getByRole('link', { name: '订阅控制台 Sub-Deck 首页' })
    .boundingBox();
  expect(brandBox?.x ?? -1, '900–1199 品牌胶囊左缘 16').toBeCloseTo(16, 0);
});

test('顶栏面包屑：层级、祖先可点、当前页 aria-current 且不可点', async ({ page }) => {
  await openApp(page, '#/rules/proxy');
  const crumb = page.getByTestId('shell-breadcrumb');
  await expect(crumb.getByRole('link', { name: '首页' })).toBeVisible();
  await expect(crumb.getByRole('link', { name: '资源' })).toBeVisible();
  await expect(crumb.getByRole('link', { name: '规则' })).toBeVisible();
  await expect(crumb.getByText('代理规则')).toHaveAttribute('aria-current', 'page');
  await expect(crumb.getByRole('link', { name: '代理规则' })).toHaveCount(0);
});

test('会话标签条：访问生成标签、query 不新开标签、关闭当前回相邻', async ({ page }) => {
  await openApp(page, '#/');
  await gotoHash(page, '#/logs?tab=traffic');
  await expect(page.getByTestId('page-logs')).toBeVisible();
  const tabbar = page.getByTestId('shell-tabbar');
  await expect(tabbar.getByRole('tab')).toHaveCount(2);
  await expect(page.getByTestId('tab-root')).toBeVisible();
  await expect(page.getByTestId('tab-logs')).toHaveAttribute('aria-selected', 'true');

  await page
    .getByRole('tab', { name: /流量|访问|统计与日志/ })
    .first()
    .click();
  await gotoHash(page, '#/logs?tab=access');
  await expect(tabbar.getByRole('tab')).toHaveCount(2);

  await page.getByTestId('action-close-tab-logs').click();
  await expect(page).toHaveURL(/#\/$/);
  await expect(page.getByTestId('tab-logs')).toHaveCount(0);
});

test('聚合子路由（整包编辑器/MCP 详情）归并为一个会话标签', async ({ page }) => {
  await openApp(page, '#/aggregates?kind=ai');
  const tabbar = page.getByTestId('shell-tabbar');
  await expect(tabbar.getByRole('tab')).toHaveCount(1);
  await expect(page.getByTestId('tab-aggregates')).toHaveAttribute('aria-selected', 'true');

  await gotoHash(page, `#/profile/${fixtures.aggProfile.id}`);
  await expect(page.getByTestId('page-profile')).toBeVisible();
  await expect(tabbar.getByRole('tab')).toHaveCount(1);
  await expect(page.getByTestId('tab-aggregates')).toHaveAttribute(
    'href',
    new RegExp(`/profile/${fixtures.aggProfile.id}$`),
  );

  await gotoHash(page, `#/aggregates/mcp/${fixtures.mcp.aggregationId}`);
  await expect(page.getByTestId('page-mcp-aggregate')).toBeVisible();
  await expect(tabbar.getByRole('tab')).toHaveCount(1);
  await expect(page.getByTestId('tab-aggregates')).toHaveAttribute(
    'href',
    new RegExp(`/aggregates/mcp/${fixtures.mcp.aggregationId}$`),
  );

  await gotoHash(page, '#/aggregates?kind=file');
  await expect(tabbar.getByRole('tab')).toHaveCount(1);
  await expect(page.getByTestId('tab-aggregates')).toHaveAttribute(
    'href',
    /\/aggregates\?kind=file$/,
  );
});

test('390：移动顶栏 64 + 标签条 48 + 底栏 64 + 页脚静态 56，无横向溢出', async ({ page }) => {
  await loginApi(page.request);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(themeInitScript('dark'));
  await gotoHash(page, '#/');
  await expect(page.getByTestId('mobile-topbar')).toBeVisible();
  await expect(page.getByTestId('shell-sidebar')).toBeHidden();
  const tabbarHeight = await page
    .getByTestId('shell-tabbar')
    .evaluate((element) => element.getBoundingClientRect().height);
  expect(tabbarHeight).toBeCloseTo(48, 0);
  const nav = page.locator('nav[aria-label="移动主导航"]');
  await expect(nav.getByRole('link')).toHaveCount(6);
  const footer = page.getByTestId('shell-footer');
  expect(await footer.evaluate((element) => getComputedStyle(element).position)).toBe('static');
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
  expect(await contentLeft(page)).toBeCloseTo(0, 0);
  const gutterLeft = await page
    .locator('.sd-page-gutter')
    .first()
    .evaluate((element) => getComputedStyle(element).paddingLeft);
  expect(gutterLeft, '390 gutter 16').toBe('16px');
});

test('桌面页脚固定 48 且从内容左缘开始；无旧场景头/粒子', async ({ page }) => {
  await openApp(page, '#/');
  const footer = await page.getByTestId('shell-footer').evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      position: getComputedStyle(element).position,
      height: rect.height,
      bottom: rect.bottom,
      left: rect.left,
    };
  });
  expect(footer.position).toBe('fixed');
  expect(footer.height).toBeCloseTo(48, 0);
  expect(footer.bottom).toBeCloseTo(900, 0);
  expect(footer.left, '页脚从内容左缘 292 开始').toBeCloseTo(292, 0);
  await expect(page.locator('[data-scene-header]')).toHaveCount(0);
  await expect(page.locator('canvas.sd-particles')).toHaveCount(0);
});
