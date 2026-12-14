import {
  e2eApiContext,
  expect,
  test,
  type APIRequestContext,
  type Page,
} from '../helpers/playwright';
import {
  cleanupFixtures,
  expectNoFixtureResidue,
  expectNoOuterScroll,
  expectNoPageOverflow,
  gotoHash,
  loginApi,
  readContentFrame,
  scrollShellTo,
  seedFixtures,
  themeInitScript,
  uniqueSuffix,
  type Fixtures,
} from '../helpers/e2e-helpers';

/*
 * 2.6.3 AC-07：<900 固定壳与移动端。
 * - 390/720/899：外层无纵向/横向滚动；框 top 80、左右 8/视口−8、框底 = 页脚顶 − 8；
 * - 页脚 static 56–72 在底栏上方，底栏 fixed 64 不离开；框内唯一滚动；
 * - 视口高 844→700→844 框高跟随（Δ≤1），最后内容仍可滚到框内。
 * 临时 DATA_DIR + R1-T-MOB- 前缀夹具；afterAll 清理。
 */

const PREFIX = `R1-T-MOB-${uniqueSuffix()}-`;
let api: APIRequestContext;
let fixtures: Fixtures;

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await e2eApiContext(playwright, baseURL);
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
  theme: 'dark' | 'light' = 'dark',
) {
  await loginApi(page.request);
  await page.setViewportSize(viewport);
  await page.addInitScript(themeInitScript(theme));
  await gotoHash(page, hash);
}

interface MobileShellMetrics {
  nav: { top: number; bottom: number; height: number; position: string };
  footer: { top: number; bottom: number; height: number; position: string };
  frame: { top: number; bottom: number; left: number; right: number; height: number };
  outerScrollHeight: number;
  innerHeight: number;
  outerScrollWidth: number;
  clientWidth: number;
  windowScrollY: number;
}

async function readMobileShell(page: Page): Promise<MobileShellMetrics> {
  return page.evaluate(() => {
    const nav = document.querySelector('nav[aria-label="移动主导航"]') as HTMLElement;
    const footer = document.querySelector('[data-testid="shell-footer"]') as HTMLElement;
    const frame = document.querySelector('[data-testid="shell-content-frame"]') as HTMLElement;
    const navRect = nav.getBoundingClientRect();
    const footerRect = footer.getBoundingClientRect();
    const frameRect = frame.getBoundingClientRect();
    return {
      nav: {
        top: navRect.top,
        bottom: navRect.bottom,
        height: navRect.height,
        position: getComputedStyle(nav).position,
      },
      footer: {
        top: footerRect.top,
        bottom: footerRect.bottom,
        height: footerRect.height,
        position: getComputedStyle(footer).position,
      },
      frame: {
        top: frameRect.top,
        bottom: frameRect.bottom,
        left: frameRect.left,
        right: frameRect.right,
        height: frameRect.height,
      },
      outerScrollHeight: document.documentElement.scrollHeight,
      innerHeight: window.innerHeight,
      outerScrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      windowScrollY: window.scrollY,
    };
  });
}

for (const viewport of [
  { width: 390, height: 844 },
  { width: 720, height: 900 },
  { width: 899, height: 800 },
] as const) {
  test(`AC-07 ${viewport.width}×${viewport.height}：固定壳、页脚常驻、框内唯一滚动`, async ({
    page,
  }) => {
    await openApp(page, '#/', viewport, 'light');
    await expect(page.getByTestId('page-resources')).toBeVisible();
    const metrics = await readMobileShell(page);
    expect(metrics.outerScrollHeight, '无外层纵向滚动').toBeLessThanOrEqual(
      metrics.innerHeight + 1,
    );
    expect(metrics.outerScrollWidth, '无外层横向滚动').toBeLessThanOrEqual(metrics.clientWidth + 1);
    expect(metrics.windowScrollY).toBe(0);
    expect(metrics.nav.position).toBe('fixed');
    expect(metrics.nav.height).toBeCloseTo(64, 0);
    expect(metrics.nav.bottom, '底栏贴视口底').toBeCloseTo(viewport.height, 0);
    expect(metrics.footer.position).toBe('static');
    expect(metrics.footer.height).toBeGreaterThanOrEqual(55);
    expect(metrics.footer.height).toBeLessThanOrEqual(72);
    expect(metrics.footer.bottom, '页脚在底栏上方').toBeLessThanOrEqual(metrics.nav.top + 1);
    expect(metrics.frame.top).toBeCloseTo(80, 0);
    expect(metrics.frame.left).toBeCloseTo(8, 0);
    expect(metrics.frame.right).toBeCloseTo(metrics.clientWidth - 8, 0);
    expect(metrics.frame.bottom, '框底 = 页脚顶 − 8').toBeCloseTo(metrics.footer.top - 8, 0);
    const frame = await readContentFrame(page);
    expect(frame.scrollerCount).toBe(1);
    expect(frame.scrollerOverflowY).toBe('auto');
    await expectNoPageOverflow(page);
  });
}

test('AC-07 390×844 页脚 56 时框 80–716（高 636），框高不随内容变化', async ({ page }) => {
  await openApp(page, '#/logs?tab=notify', { width: 390, height: 844 });
  await expect(page.getByTestId('page-logs')).toBeVisible();
  const metrics = await readMobileShell(page);
  expect(metrics.footer.height).toBeCloseTo(56, 0);
  expect(metrics.frame.top).toBeCloseTo(80, 0);
  expect(metrics.frame.bottom).toBeCloseTo(716, 0);
  expect(metrics.frame.height).toBeCloseTo(636, 0);
  // 短页与长列表（资源页）同高。
  await gotoHash(page, '#/');
  await expect(page.getByTestId('page-resources')).toBeVisible();
  const long = await readMobileShell(page);
  expect(long.frame.height, '内容长短不改变框高').toBeCloseTo(metrics.frame.height, 0);
});

test('AC-07 视口高度 844→700→844：框高跟随、无外层滚动、最后内容可滚到', async ({ page }) => {
  await openApp(page, '#/', { width: 390, height: 844 });
  await expect(page.getByTestId('page-resources')).toBeVisible();
  const baseline = await readMobileShell(page);
  expect(baseline.frame.height).toBeCloseTo(636, 0);

  await page.setViewportSize({ width: 390, height: 700 });
  await expect.poll(async () => (await readMobileShell(page)).frame.height).toBeCloseTo(492, 0);
  const shrunk = await readMobileShell(page);
  expect(shrunk.outerScrollHeight).toBeLessThanOrEqual(700 + 1);
  expect(shrunk.windowScrollY).toBe(0);
  await scrollShellTo(page, 'bottom');
  const frame = await readContentFrame(page);
  expect(frame.scrollerScrollTop ?? 0).toBeGreaterThan(0);
  expect(frame.scrollerScrollTop ?? 0).toBeLessThanOrEqual(
    (frame.scrollerScrollHeight ?? 0) - (frame.scrollerClientHeight ?? 0) + 1,
  );

  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(async () => (await readMobileShell(page)).frame.height).toBeCloseTo(636, 0);
  await expectNoOuterScroll(page);
});

test('AC-07 390 深色与首页/资源/聚合/设置/日志/编辑器抽查：壳几何一致', async ({ page }) => {
  await loginApi(page.request);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(themeInitScript('dark'));
  const routes = [
    { hash: '#/', testId: 'page-resources' },
    { hash: '#/rules', testId: 'page-resources' },
    { hash: '#/aggregates?kind=ai', testId: 'page-aggregates' },
    { hash: '#/settings', testId: 'page-settings' },
    { hash: '#/logs?tab=notify', testId: 'page-logs' },
    { hash: `#/r/${fixtures.ruleProxy.id}`, testId: 'page-editor' },
  ];
  for (const route of routes) {
    await gotoHash(page, route.hash);
    await expect(page.getByTestId(route.testId)).toBeVisible();
    await expect(page.getByTestId('shell-footer')).toBeVisible();
    const metrics = await readMobileShell(page);
    expect(metrics.frame.top, `${route.hash} 框顶 80`).toBeCloseTo(80, 0);
    expect(metrics.frame.bottom, `${route.hash} 框底 = 页脚顶 − 8`).toBeCloseTo(
      metrics.footer.top - 8,
      0,
    );
    expect(metrics.outerScrollHeight, `${route.hash} 无外层纵向滚动`).toBeLessThanOrEqual(
      metrics.innerHeight + 1,
    );
    expect(metrics.windowScrollY, `${route.hash} window.scrollY=0`).toBe(0);
    await expectNoPageOverflow(page);
  }
});
