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
  scrollShellTo,
  seedFixtures,
  themeInitScript,
  uniqueSuffix,
  type Fixtures,
} from '../helpers/e2e-helpers';

/*
 * 2.6.3 AC-05：固定框内浮层与页面组件不被裁剪/错位。
 * - 子页 sticky 页头在框内吸顶（1440 视口 top 96），不压顶栏；
 * - 路由进度条 fixed top 0、高 2、不被框裁剪；
 * - 整包保存条完整在视口、不压页脚；框内滚到底后最后一行不被保存条遮挡；
 * - Dialog/遮罩覆盖视口、关闭可达；Toast 在视口内且不压页脚；
 * - AI 输入条吸底、长页框内到底。
 * 临时 DATA_DIR + R1-T-OVL- 前缀夹具；afterAll 清理。
 */

const PREFIX = `R1-T-OVL-${uniqueSuffix()}-`;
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

test('sticky 页头在框内吸顶 96，不压顶栏；路由进度条不被裁剪', async ({ page }) => {
  await openApp(page, `#/r/${fixtures.ruleProxy.id}`);
  const header = page.getByTestId('resource-editor-header');
  await expect(header).toBeVisible();
  await scrollShellTo(page, 600);
  const top = await header.evaluate((element) => element.getBoundingClientRect().top);
  expect(top, 'sticky 页头贴框内容顶 96').toBeCloseTo(96, 0);
  expect(top, '不压顶栏 64').toBeGreaterThanOrEqual(64);
  const frame = await readContentFrame(page);
  expect(frame.top).toBeCloseTo(80, 0);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);

  // 切路由后 ≤400ms 内进度条在视口顶部可见且高度 2px。
  await page.getByTestId('sidebar-aggregates').click();
  const progress = page.locator('.sd-route-progress');
  await expect(progress).toHaveCount(1);
  const box = await progress.boundingBox();
  expect(box?.y ?? -1, '进度条贴视口顶').toBeCloseTo(0, 0);
  expect(box?.height ?? 0, '进度条高 2').toBeCloseTo(2, 0);
  await expect(page.getByTestId('page-aggregates')).toBeVisible();
  await expect(page.locator('.sd-route-progress')).toHaveCount(0);
  await expectNoOuterScroll(page);
});

test('整包保存条：完整在视口、不压页脚；滚到底最后一行不被遮挡', async ({ page }) => {
  await openApp(page, `#/profile/${fixtures.aggProfile.id}`);
  await expect(page.getByTestId('page-profile')).toBeVisible();
  const bar = page.getByTestId('profile-save-bar');
  await expect(bar).toBeVisible();
  const barBox = await bar.boundingBox();
  const footerTop = await page
    .getByTestId('shell-footer')
    .evaluate((element) => element.getBoundingClientRect().top);
  expect(barBox?.y ?? -1, '保存条在视口内').toBeGreaterThanOrEqual(0);
  expect((barBox?.y ?? 0) + (barBox?.height ?? 0), '保存条不压页脚').toBeLessThanOrEqual(
    footerTop + 1,
  );

  await scrollShellTo(page, 'bottom');
  const lastRow = await page.getByTestId('page-profile').locator(':scope > *').last().boundingBox();
  expect(
    (lastRow?.y ?? 0) + (lastRow?.height ?? 0),
    '最后一行 bottom ≤ 保存条 top + 1',
  ).toBeLessThanOrEqual((barBox?.y ?? 0) + 1);
  await expectNoOuterScroll(page);
});

test('Dialog 遮罩覆盖视口、弹窗在视口内且关闭可达；Toast 不压页脚', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await openApp(page, `#/r/${fixtures.ruleProxy.id}`);
  await expect(page.getByTestId('page-editor')).toBeVisible();

  await page.getByTestId('action-copy-content').click();
  const toast = page.locator('[data-sonner-toast]').first();
  await expect(toast).toBeVisible();
  const footerTop = await page
    .getByTestId('shell-footer')
    .evaluate((element) => element.getBoundingClientRect().top);
  // Toast 入场动画从 translateY(100%) 过渡到 0；等几何稳定后再断言最终位置。
  await expect
    .poll(async () => {
      const box = await toast.boundingBox();
      return (box?.y ?? 0) + (box?.height ?? 0);
    })
    .toBeLessThanOrEqual(footerTop + 1);
  const toastBox = await toast.boundingBox();
  expect(toastBox?.y ?? -1, 'Toast 在视口内').toBeGreaterThanOrEqual(0);
  expect((toastBox?.y ?? 0) + (toastBox?.height ?? 0), 'Toast 不压页脚').toBeLessThanOrEqual(
    footerTop + 1,
  );

  await gotoHash(page, '#/mcp');
  await page.getByRole('button', { name: '新建 MCP 服务' }).click();
  const dialog = page.getByTestId('dialog-mcp-editor');
  await expect(dialog).toBeVisible();
  const dialogBox = await dialog.boundingBox();
  expect(dialogBox?.x ?? -1).toBeGreaterThanOrEqual(-1);
  expect(dialogBox?.y ?? -1).toBeGreaterThanOrEqual(-1);
  expect((dialogBox?.x ?? 0) + (dialogBox?.width ?? 0)).toBeLessThanOrEqual(1441);
  expect((dialogBox?.y ?? 0) + (dialogBox?.height ?? 0)).toBeLessThanOrEqual(901);
  const overlay = await page.locator('.sd-dialog-overlay').evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right };
  });
  expect(overlay.top).toBeCloseTo(0, 0);
  expect(overlay.bottom).toBeCloseTo(900, 0);
  expect(overlay.left).toBeCloseTo(0, 0);
  expect(overlay.right).toBeCloseTo(1440, 0);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

test('390 弹窗全屏可关闭；AI 输入条吸底且长页可滚到底', async ({ page }) => {
  await openApp(page, '#/ai', { width: 390, height: 844 });
  await expect(page.getByTestId('page-ai')).toBeVisible();
  await expect(page.locator('#ai-compose-hint')).toBeVisible();
  await scrollShellTo(page, 'bottom');
  const frame = await readContentFrame(page);
  const hint = await page.locator('#ai-compose-hint').boundingBox();
  expect(frame.scrollerScrollTop ?? 0).toBeGreaterThanOrEqual(0);
  expect(hint?.y ?? -1).toBeGreaterThanOrEqual(0);
  expect((hint?.y ?? 0) + (hint?.height ?? 0), 'AI 输入条在框内').toBeLessThanOrEqual(
    (frame.contentBottom ?? 844) + 1,
  );
  await expectNoOuterScroll(page);

  await gotoHash(page, '#/mcp');
  await page.getByRole('button', { name: '新建 MCP 服务' }).click();
  const dialog = page.getByTestId('dialog-mcp-editor');
  await expect(dialog).toBeVisible();
  const box = await dialog.boundingBox();
  expect(box?.x ?? 999).toBeLessThanOrEqual(1);
  expect(box?.width ?? 0).toBeGreaterThanOrEqual(389);
  const close = dialog.getByRole('button', { name: /关闭/ }).first();
  await expect(close).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});
