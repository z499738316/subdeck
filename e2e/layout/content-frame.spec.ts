import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import {
  cleanupFixtures,
  expectNoFixtureResidue,
  expectNoPageOverflow,
  gotoHash,
  loginApi,
  readContentFrame,
  seedFixtures,
  themeInitScript,
  uniqueSuffix,
  type Fixtures,
} from '../helpers/e2e-helpers';

/*
 * 2.6.6 右侧内容框（与左菜单同卡）几何/材质回归：
 * - 桌面框 = 内容列外缘，顶底与菜单卡齐平（1440：296–1416 × 80–836；2636：654–2254 × 80–1019）；
 * - 1px 边框 + 15 内边距 = 内容内缘 16（1440：312–1400、顶 96）；移动 8 外留 + 1 + 7 = 16；
 * - 框只做视觉容器：overflow visible、无内部滚动；短页填满 main，长页随内容增长；
 * - sticky 页头贴顶 64、整包保存条与内容列对齐且不被裁剪；页面级无横向溢出。
 * 使用真实后端 + 临时 DATA_DIR；夹具前缀 R1-T-FRAME-，afterAll 清理，不写生产数据。
 */

const PREFIX = `R1-T-FRAME-${uniqueSuffix()}-`;

let api: APIRequestContext;
let fixtures: Fixtures;

const RESOURCES_ROUTE = /\/deck\/api\/resources(\?.*)?$/;
const AGGREGATES_ROUTE = /\/deck\/api\/aggregates(\?.*)?$/;
const MCP_AGGREGATIONS_ROUTE = /\/deck\/api\/mcp\/aggregations(\?.*)?$/;
const MCP_SERVERS_ROUTE = /\/deck\/api\/mcp\/servers(\?.*)?$/;
const SUBSCRIPTION_CHECKS_ROUTE = /\/deck\/api\/subscription-checks(\?.*)?$/;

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

async function openApp(
  page: Page,
  hash: string,
  viewport: { width: number; height: number },
  theme: 'dark' | 'light',
): Promise<void> {
  await page.setViewportSize(viewport);
  await page.addInitScript(themeInitScript(theme));
  await loginApi(page.request);
  await gotoHash(page, hash);
}

/** 空列表桩：让 390 的短页确定性短，不依赖夹具条数与内置 MCP 卡。 */
async function stubEmptyLists(page: Page): Promise<void> {
  for (const [pattern, body] of [
    [RESOURCES_ROUTE, { items: [] }],
    [AGGREGATES_ROUTE, { items: [], formats: [] }],
    [MCP_AGGREGATIONS_ROUTE, { items: [] }],
    [MCP_SERVERS_ROUTE, { items: [], builtinCount: 0, serverCount: 0 }],
    [SUBSCRIPTION_CHECKS_ROUTE, { items: [], summary: { total: 0 } }],
  ] as const) {
    await page.route(pattern, async (route) => {
      if (route.request().method() !== 'GET') {
        await route.continue();
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(body),
      });
    });
  }
}

/** 内容框只做装饰：从页面容器到 html 不得有 overflow hidden/clip 祖先（焦点环/sticky 不被裁）。 */
async function expectNoClippingAncestors(page: Page): Promise<void> {
  const clipping = await page.evaluate(() => {
    const start = document.querySelector<HTMLElement>('[data-testid="shell-content-frame"]');
    const hits: string[] = [];
    for (let node = start; node && node !== document.documentElement; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.overflow === 'hidden' || style.overflow === 'clip') {
        hits.push(`${node.tagName.toLowerCase()}:${style.overflow}`);
      }
    }
    return hits;
  });
  expect(clipping, '内容框到根节点之间不得有裁剪祖先').toEqual([]);
}

test('1440×900 短页（深色）：框与菜单卡同顶底，内容内缘不变', async ({ page }) => {
  await openApp(page, '#/logs?tab=notify', { width: 1440, height: 900 }, 'dark');
  await expect(page.getByTestId('page-logs')).toBeVisible();
  const frame = await readContentFrame(page);
  expect(frame.count, '内容框唯一').toBe(1);
  expect(frame.left).toBeCloseTo(296, 0);
  expect(frame.right).toBeCloseTo(1416, 0);
  expect(frame.top).toBeCloseTo(80, 0);
  // 短页填满 main：main 底 852 − margin 16 = 836，与菜单卡同底。
  expect(frame.bottom).toBeCloseTo(836, 0);
  expect(frame.height).toBeCloseTo(756, 0);
  expect(frame.contentLeft).toBeCloseTo(312, 0);
  expect(frame.contentRight).toBeCloseTo(1400, 0);
  expect(frame.contentTop).toBeCloseTo(96, 0);
  expect(frame.contentBottom).toBeCloseTo(820, 0);
  expect(frame.borderLeft, '1px 边框').toBeCloseTo(1, 1);
  expect(frame.paddingLeft, 'border 1 + padding 15 = 16').toBeCloseTo(15, 1);
  expect(frame.marginBottom, '框底留 16').toBeCloseTo(16, 1);
  expect(frame.radius, '壳面板档 18 圆角').toBeCloseTo(18, 0);
  expect(frame.blur, '与菜单卡同语言玻璃').toContain('blur(18px)');
  expect(frame.overflow, '不裁剪内容').toBe('visible');
  expect(frame.maxWidth, '内容最大宽 1600').toBe('1600px');
  expect(frame.boxShadow, '软阴影在').not.toBe('none');
  expect(frame.background, '深色表面玻璃（surface 档）').toBe('rgba(10, 21, 36, 0.6)');
  expect(frame.mainOverflowY).not.toBe('auto');
  expect(frame.mainOverflowY).not.toBe('scroll');
  expect(frame.sidebarTop).not.toBeNull();
  expect(Math.abs((frame.sidebarTop ?? 0) - frame.top), '框顶 = 菜单卡顶').toBeLessThanOrEqual(1);
  expect(
    Math.abs((frame.sidebarBottom ?? 0) - frame.bottom),
    '框底 = 菜单卡底',
  ).toBeLessThanOrEqual(1);
  await expectNoPageOverflow(page);
  await expectNoClippingAncestors(page);
});

test('1440×900 短页（浅色）：玻璃底/阴影随主题切换，几何不变', async ({ page }) => {
  await openApp(page, '#/logs?tab=notify', { width: 1440, height: 900 }, 'light');
  await expect(page.getByTestId('page-logs')).toBeVisible();
  const frame = await readContentFrame(page);
  expect(frame.left).toBeCloseTo(296, 0);
  expect(frame.right).toBeCloseTo(1416, 0);
  expect(frame.top).toBeCloseTo(80, 0);
  expect(frame.bottom).toBeCloseTo(836, 0);
  expect(frame.contentLeft).toBeCloseTo(312, 0);
  expect(frame.contentRight).toBeCloseTo(1400, 0);
  expect(frame.contentTop).toBeCloseTo(96, 0);
  expect(frame.background, '浅色表面玻璃').toBe('rgba(245, 251, 255, 0.6)');
  await expectNoPageOverflow(page);
});

test('2636×1083 短页（浅色）：居中 body 内框与菜单卡同顶底、内容左 670', async ({ page }) => {
  await openApp(page, '#/logs?tab=notify', { width: 2636, height: 1083 }, 'light');
  await expect(page.getByTestId('page-logs')).toBeVisible();
  const frame = await readContentFrame(page);
  expect(frame.left).toBeCloseTo(654, 0);
  expect(frame.right).toBeCloseTo(2254, 0);
  expect(frame.top).toBeCloseTo(80, 0);
  expect(frame.bottom).toBeCloseTo(1019, 0);
  expect(frame.contentLeft).toBeCloseTo(670, 0);
  expect(frame.contentRight).toBeCloseTo(2238, 0);
  expect(frame.contentTop).toBeCloseTo(96, 0);
  expect(frame.maxWidth).toBe('1600px');
  expect(frame.sidebarLeft).toBeCloseTo(382, 0);
  expect(Math.abs((frame.sidebarTop ?? 0) - frame.top)).toBeLessThanOrEqual(1);
  expect(Math.abs((frame.sidebarBottom ?? 0) - frame.bottom)).toBeLessThanOrEqual(1);
  await expectNoPageOverflow(page);
});

test('2636×1083 整包编辑器（深色）：框/保存条与内容列对齐、不被裁剪', async ({ page }) => {
  await openApp(page, `#/profile/${fixtures.aggProfile.id}`, { width: 2636, height: 1083 }, 'dark');
  await expect(page.getByTestId('page-profile')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-shell-editor', 'true');
  const frame = await readContentFrame(page);
  expect(frame.left).toBeCloseTo(574, 0);
  expect(frame.right).toBeCloseTo(2334, 0);
  expect(frame.top).toBeCloseTo(80, 0);
  expect(frame.maxWidth, '编辑器上限 1760').toBe('1760px');
  expect(frame.borderLeft).toBeCloseTo(1, 1);
  expect(frame.paddingLeft).toBeCloseTo(15, 1);
  expect(frame.marginBottom).toBeCloseTo(16, 1);
  expect(frame.contentLeft).toBeCloseTo(590, 0);
  expect(frame.contentRight).toBeCloseTo(2318, 0);
  expect(frame.contentTop).toBeCloseTo(96, 0);
  // 短页填满 main；若该分区内容超过一屏，框应增长而不是被裁。
  expect(frame.bottom).toBeGreaterThanOrEqual(frame.mainBottom - 16 - 1);
  expect(frame.overflow).toBe('visible');

  const bar = page.getByTestId('profile-save-bar');
  await expect(bar).toBeVisible();
  const barBox = await bar.boundingBox();
  const innerBox = await bar.locator(':scope > div').first().boundingBox();
  expect(barBox?.x ?? -1, '保存条外缘 = 框外缘').toBeCloseTo(frame.left, 0);
  expect((barBox?.x ?? 0) + (barBox?.width ?? 0), '保存条外缘右 = 框外缘右').toBeCloseTo(
    frame.right,
    0,
  );
  expect(innerBox?.x ?? -1, '保存条内层 = 内容内缘').toBeCloseTo(frame.contentLeft, 0);
  expect((innerBox?.x ?? 0) + (innerBox?.width ?? 0)).toBeCloseTo(frame.contentRight, 0);
  expect(barBox?.y ?? -1, '保存条完整在视口内').toBeGreaterThanOrEqual(0);
  expect((barBox?.y ?? 0) + (barBox?.height ?? 0)).toBeLessThanOrEqual(1083 + 1);
  expect(barBox?.height ?? 0, '保存条高度不被裁').toBeGreaterThanOrEqual(63.5);
  await expectNoPageOverflow(page);
  await expectNoClippingAncestors(page);
});

test('900×800 rail（深色）：框顶=菜单卡顶、框底=菜单卡底且在固定页脚之上', async ({ page }) => {
  await openApp(page, '#/logs?tab=notify', { width: 900, height: 800 }, 'dark');
  await expect(page.getByTestId('page-logs')).toBeVisible();
  const frame = await readContentFrame(page);
  expect(frame.left).toBeCloseTo(104, 0);
  expect(frame.right).toBeCloseTo(884, 0);
  expect(frame.top).toBeCloseTo(80, 0);
  expect(frame.bottom).toBeCloseTo(736, 0);
  expect(frame.contentLeft).toBeCloseTo(120, 0);
  expect(frame.contentRight).toBeCloseTo(868, 0);
  expect(frame.contentTop).toBeCloseTo(96, 0);
  expect(frame.sidebarLeft).toBeCloseTo(16, 0);
  expect(Math.abs((frame.mainBottom ?? 0) - frame.bottom - 16), '框底留 16').toBeLessThanOrEqual(1);
  expect(frame.bottom, '框底不进入固定页脚（页脚顶 752）').toBeLessThanOrEqual(752 - 1);
  expect(Math.abs((frame.sidebarBottom ?? 0) - frame.bottom)).toBeLessThanOrEqual(1);
  await expectNoPageOverflow(page);
});

test('390×844（浅色）：框 8 外留 + 7 内边距，内容仍从 16 开始；无横向溢出', async ({ page }) => {
  await openApp(page, '#/', { width: 390, height: 844 }, 'light');
  await expect(page.getByTestId('page-resources')).toBeVisible();
  const frame = await readContentFrame(page);
  expect(frame.count).toBe(1);
  expect(frame.left).toBeCloseTo(8, 0);
  expect(frame.right).toBeCloseTo(382, 0);
  expect(frame.top).toBeCloseTo(80, 0);
  expect(frame.contentLeft).toBeCloseTo(16, 0);
  expect(frame.contentRight).toBeCloseTo(374, 0);
  expect(frame.contentTop).toBeCloseTo(96, 0);
  expect(frame.marginLeft).toBeCloseTo(8, 1);
  expect(frame.paddingLeft, 'margin 8 + border 1 + padding 7 = 16').toBeCloseTo(7, 1);
  expect(frame.marginBottom, '移动框底留 8').toBeCloseTo(8, 1);
  expect(frame.radius).toBeCloseTo(18, 0);
  expect(frame.blur).toContain('blur(18px)');
  expect(frame.overflow).toBe('visible');
  expect(frame.sidebarTop, '390 无菜单卡').toBeNull();
  expect(
    Math.abs(frame.mainBottom - frame.bottom - frame.marginBottom),
    '框底与 main 底相距一个 margin',
  ).toBeLessThanOrEqual(1);
  await expectNoPageOverflow(page);
  await expectNoClippingAncestors(page);
});

test('390×844 短页填满 main（空列表桩），无断层', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(themeInitScript('dark'));
  await stubEmptyLists(page);
  await loginApi(page.request);
  // AI 聚合空态在 390 短于一屏（探针实测 scrollHeight=视口高），用于验证 flex 填满。
  await gotoHash(page, '#/aggregates?kind=ai');
  await expect(page.getByTestId('page-aggregates')).toBeVisible();
  await expect(page.getByRole('region', { name: '聚合列表' })).toBeVisible();
  await expect(page.getByText('还没有 AI 聚合。')).toBeVisible();
  const frame = await readContentFrame(page);
  expect(frame.contentLeft).toBeCloseTo(16, 0);
  expect(frame.contentRight).toBeCloseTo(374, 0);
  // 短内容：框 flex 填满 main，只留 8 底部 margin。
  expect(Math.abs(frame.mainBottom - frame.bottom - 8)).toBeLessThanOrEqual(1);
  expect(frame.mainTop).toBeCloseTo(80, 0);
  expect(frame.height).toBeGreaterThan(600);
  const metrics = await page.evaluate(() => ({
    scrollHeight: document.documentElement.scrollHeight,
    innerHeight: window.innerHeight,
  }));
  expect(metrics.scrollHeight, '短页不产生纵向滚动').toBeLessThanOrEqual(metrics.innerHeight + 1);
  await expectNoPageOverflow(page);
});

test('390×844 长列表：框随内容增长，无框内滚动', async ({ page }) => {
  await openApp(page, '#/', { width: 390, height: 844 }, 'dark');
  await expect(page.getByTestId('page-resources')).toBeVisible();
  const frame = await readContentFrame(page);
  expect(frame.overflow).toBe('visible');
  expect(frame.mainOverflowY).not.toBe('auto');
  expect(frame.mainOverflowY).not.toBe('scroll');
  const metrics = await page.evaluate(() => ({
    scrollHeight: document.documentElement.scrollHeight,
    innerHeight: window.innerHeight,
  }));
  expect(metrics.scrollHeight, '长内容整页滚动').toBeGreaterThan(metrics.innerHeight + 1);
  expect(frame.height, '框随内容增长而不是停在视口高度').toBeGreaterThan(844 - 144);
  expect(frame.bottom).toBeGreaterThan(metrics.innerHeight);
  await expectNoPageOverflow(page);
});

test('1440×900 长编辑器：滚动后 sticky 页头贴顶 64，框不被裁剪', async ({ page }) => {
  await openApp(page, `#/r/${fixtures.ruleProxy.id}`, { width: 1440, height: 900 }, 'dark');
  const header = page.getByTestId('resource-editor-header');
  await expect(header).toBeVisible();
  const frame = await readContentFrame(page);
  expect(frame.overflow).toBe('visible');
  expect(frame.contentLeft).toBeCloseTo(312, 0);
  expect(frame.contentRight).toBeCloseTo(1400, 0);
  expect(frame.height, '长内容框随内容增长').toBeGreaterThan(756);
  await page.evaluate(() => window.scrollTo(0, 600));
  await expect(header).toBeVisible();
  const metrics = await page.evaluate(() => {
    const headerNode = document.querySelector('[data-testid="resource-editor-header"]');
    const main = document.querySelector('main');
    return {
      headerTop: headerNode?.getBoundingClientRect().top ?? -1,
      headerBottom: headerNode?.getBoundingClientRect().bottom ?? -1,
      mainOverflowY: main ? getComputedStyle(main).overflowY : 'missing',
      scrollY: window.scrollY,
      innerHeight: window.innerHeight,
    };
  });
  expect(metrics.scrollY).toBeGreaterThanOrEqual(100);
  expect(Math.abs(metrics.headerTop - 64), '滚动后页头贴顶栏 64').toBeLessThanOrEqual(1);
  expect(metrics.headerBottom).toBeGreaterThan(64);
  expect(metrics.mainOverflowY).not.toBe('auto');
  expect(metrics.mainOverflowY).not.toBe('scroll');
  await expectNoPageOverflow(page);
  await expectNoClippingAncestors(page);
});
