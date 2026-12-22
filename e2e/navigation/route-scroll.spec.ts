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
  gotoHash,
  loginApi,
  readContentFrame,
  seedFixtures,
  themeInitScript,
  uniqueSuffix,
  type Fixtures,
} from '../helpers/e2e-helpers';

/*
 * 2.6.3 AC-04：路由滚动作用于内容框内唯一滚动容器。
 * - PUSH 回框顶；POP 恢复该 key 上次 scrollTop（±2）；查询参数非 POP 回顶；
 * - Skip Link 聚焦 main 不滚动外层；reduced-motion 无平滑滚动副作用。
 * 临时 DATA_DIR + R1-T-SCROLL- 前缀夹具；afterAll 清理。
 */

const PREFIX = `R1-T-SCROLL-${uniqueSuffix()}-`;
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

async function openApp(page: Page, hash: string, viewport = { width: 1440, height: 900 }) {
  await loginApi(page.request);
  await page.setViewportSize(viewport);
  await page.addInitScript(themeInitScript('dark'));
  await gotoHash(page, hash);
}

async function scrollerTop(page: Page): Promise<number> {
  return (await readContentFrame(page)).scrollerScrollTop ?? 0;
}

/** 用真实滚轮在框内滚动，并等 scroll 事件落地（RouteEffects 依赖滚动监听记录位置）。 */
async function wheelScroll(page: Page, delta: number): Promise<number> {
  const box = await page.getByTestId('shell-content-scroll').boundingBox();
  await page.mouse.move((box?.x ?? 0) + (box?.width ?? 0) / 2, (box?.y ?? 0) + 300);
  await page.mouse.wheel(0, delta);
  await expect.poll(() => scrollerTop(page)).toBeGreaterThan(0);
  return scrollerTop(page);
}

test('PUSH 切换路由回到框顶；POP 后退恢复框内位置（±2）', async ({ page }) => {
  await openApp(page, '#/');
  await expect(page.getByTestId('page-resources')).toBeVisible();
  const frame = await readContentFrame(page);
  expect(frame.scrollerScrollHeight ?? 0).toBeGreaterThan((frame.scrollerClientHeight ?? 0) + 1);
  const saved = await wheelScroll(page, 320);
  expect(saved).toBeGreaterThan(0);

  await page.locator('nav[aria-label="主导航"] a', { hasText: '聚合' }).first().click();
  await expect(page.getByTestId('page-aggregates')).toBeVisible();
  expect(await scrollerTop(page), 'PUSH 回框顶').toBe(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);

  await page.goBack();
  await expect(page.getByTestId('page-resources')).toBeVisible();
  await expect.poll(() => scrollerTop(page)).toBeGreaterThanOrEqual(saved - 2);
  expect(await scrollerTop(page)).toBeLessThanOrEqual(saved + 2);

  await page.goForward();
  await expect(page.getByTestId('page-aggregates')).toBeVisible();
  expect(await scrollerTop(page), '前进按 PUSH 语义回框顶').toBe(0);
});

test('查询参数非 POP 回框顶，缓存不清空，后退恢复', async ({ page }) => {
  // 造 24 条真实访问日志，让访问日志页在 1440×900 必须框内滚动。
  for (let index = 0; index < 24; index += 1) {
    await api.get(
      `/rules/proxy/${fixtures.aggRules.slug}?token=${encodeURIComponent(
        fixtures.aggRules.accessToken,
      )}`,
    );
  }
  // 日志落库走有界队列（W1-2）：打开日志页前先轮询接口等到行出现（前端列表不自动重拉）。
  await expect
    .poll(
      async () => {
        const listed = await api.get(
          `/api/v1/logs/access?kind=rules&range=24h&pageSize=100&q=${encodeURIComponent(
            fixtures.aggRules.slug,
          )}`,
        );
        expect(listed.status()).toBe(200);
        return (((await listed.json()) as { data?: unknown[] }).data ?? []).length;
      },
      { timeout: 5_000 },
    )
    .toBeGreaterThanOrEqual(24);
  await openApp(page, '#/logs?tab=access');
  await expect(page.getByTestId('page-logs')).toBeVisible();
  const frame = await readContentFrame(page);
  expect(frame.scrollerScrollHeight ?? 0).toBeGreaterThan((frame.scrollerClientHeight ?? 0) + 1);
  // 先聚焦「通知」页签（preventScroll），再把框内滚动到中部并派发 scroll 事件：
  // 该页的表格区域会吞掉合成滚轮，此处用脚本滚动验证查询参数语义；真实滚轮由
  // shell-fixed-frame.spec.ts 覆盖。
  await page.evaluate(() =>
    document
      .querySelector<HTMLElement>('[data-testid="logs-tab-notify"]')
      ?.focus({ preventScroll: true }),
  );
  const saved = await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>('[data-testid="shell-content-scroll"]');
    if (!scroller) throw new Error('缺少 shell-content-scroll');
    scroller.scrollTop = 400;
    scroller.dispatchEvent(new Event('scroll'));
    return scroller.scrollTop;
  });
  expect(saved).toBeGreaterThan(0);

  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/tab=notify/);
  await expect.poll(() => scrollerTop(page), '查询参数切换回框顶').toBe(0);

  await page.goBack();
  await expect(page).toHaveURL(/tab=access/);
  await expect.poll(() => scrollerTop(page)).toBeGreaterThanOrEqual(saved - 2);
});

test('Skip Link 聚焦 main 不滚动外层也不改变框内位置', async ({ page }) => {
  await openApp(page, '#/');
  await expect(page.getByTestId('page-resources')).toBeVisible();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(page.locator('#main-content')).toBeFocused();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  expect(await page.evaluate(() => window.scrollX)).toBe(0);
  expect(await scrollerTop(page)).toBe(0);
  await expectNoOuterScroll(page);
});

test('reduced-motion 下切路由无平滑滚动残留', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openApp(page, '#/');
  await expect(page.getByTestId('page-resources')).toBeVisible();
  await wheelScroll(page, 300);
  await page.getByTestId('sidebar-aggregates').click();
  await expect(page.getByTestId('page-aggregates')).toBeVisible();
  expect(await scrollerTop(page)).toBe(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

test('390 窄屏：PUSH 回框顶、POP 恢复', async ({ page }) => {
  await openApp(page, '#/', { width: 390, height: 844 });
  await expect(page.getByTestId('page-resources')).toBeVisible();
  const saved = await wheelScroll(page, 260);
  expect(saved).toBeGreaterThan(0);
  await page.locator('nav[aria-label="移动主导航"] a', { hasText: '聚合' }).first().click();
  await expect(page.getByTestId('page-aggregates')).toBeVisible();
  expect(await scrollerTop(page)).toBe(0);
  await page.goBack();
  await expect(page.getByTestId('page-resources')).toBeVisible();
  await expect.poll(() => scrollerTop(page)).toBeGreaterThanOrEqual(saved - 2);
});
