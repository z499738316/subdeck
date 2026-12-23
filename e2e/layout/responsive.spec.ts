import {
  e2eApiContext,
  expect,
  test,
  type APIRequestContext,
  type Locator,
  type Page,
} from '../helpers/playwright';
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
 * 02 §9.5 响应式 12 项：6 个页面组 × 390/900。
 * 断言页面级无横向溢出、移动底栏 6 项且触控 >=40、弹窗不超视口、
 * 表格/代码容器内部横滚、900 断点显示图标轨。
 */

const PREFIX = `R1-T-W-${uniqueSuffix()}-`;
const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 900, height: 900 },
] as const;

/** 等作用域内有限时长动效结束；无限动画（如 spinner）跳过，避免挂起。 */
async function waitForAnimations(scope: Locator): Promise<void> {
  await scope.evaluate(async (element) => {
    const animations = element.getAnimations({ subtree: true }).filter((animation) => {
      const timing = animation.effect?.getComputedTiming();
      return timing?.iterations !== Infinity;
    });
    await Promise.all(animations.map((animation) => animation.finished.catch(() => undefined)));
  });
}

/** 2.6.4 弹窗底栏按钮几何：主/次按钮同为 lg 档，桌面与移动均 44px。 */
async function assertFooterButtonsAligned(
  footer: Locator,
  label: string,
  buttons: Locator[],
): Promise<void> {
  const boxes = await Promise.all(buttons.map((button) => button.boundingBox()));
  for (const [index, box] of boxes.entries()) {
    expect(box, `${label}：第 ${index + 1} 个按钮应有布局盒`).not.toBeNull();
    if (!box) continue;
    expect(
      Math.abs(box.height - 44),
      `${label}：第 ${index + 1} 个按钮高度应为 44±1`,
    ).toBeLessThanOrEqual(1);
  }
  const [baseline] = boxes;
  if (!baseline) return;
  for (const [index, box] of boxes.slice(1).entries()) {
    if (!box) continue;
    expect(
      Math.abs(box.height - baseline.height),
      `${label}：第 ${index + 2} 个按钮与首个按钮高度差 ≤1px`,
    ).toBeLessThanOrEqual(1);
    const centerDelta = Math.abs(box.y + box.height / 2 - (baseline.y + baseline.height / 2));
    expect(
      centerDelta,
      `${label}：第 ${index + 2} 个按钮与首个按钮垂直中心差 ≤1px`,
    ).toBeLessThanOrEqual(1);
  }
  const overflow = await footer.evaluate((element) => ({
    scroll: element.scrollWidth,
    client: element.clientWidth,
  }));
  expect(overflow.scroll, `${label}：底栏无横向溢出`).toBeLessThanOrEqual(overflow.client + 1);
}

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

const pageGroups = [
  { name: '资源', route: '#/', testId: 'page-resources' },
  { name: '聚合', route: '#/aggregates', testId: 'page-aggregates' },
  { name: 'MCP', route: '#/mcp', testId: 'page-mcp' },
  { name: '日志', route: '#/logs?tab=access', testId: 'page-logs' },
  { name: '设置', route: '#/settings', testId: 'page-settings' },
  { name: '监控', route: '#/monitor/hosts', testId: 'page-monitor' },
] as const;

async function seedAccessLog(): Promise<void> {
  // 造一条真实访问记录，确保移动端卡片/表格有数据行可验证。
  await api.get(
    `/rules/proxy/${fixtures.aggRules.slug}?token=${encodeURIComponent(
      fixtures.aggRules.accessToken,
    )}`,
  );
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
    .toBeGreaterThanOrEqual(1);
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
  // 2.6.6/2.6.3：内容框可见，8 外留 + 1 边框 + 7 内边距，内容仍从 16 开始；框内唯一滚动。
  const frame = await readContentFrame(page);
  expect(frame.count, '移动内容框唯一').toBe(1);
  expect(frame.overflow, '框裁圆角').toBe('hidden');
  expect(frame.scrollerCount, '框内唯一纵向滚动容器').toBe(1);
  expect(frame.scrollerOverflowY).toBe('auto');
  expect(frame.left, '390 框左 8').toBeCloseTo(8, 0);
  expect(frame.right, '390 框右 = 视口 - 8').toBeCloseTo(frame.clientWidth - 8, 0);
  expect(frame.contentLeft, '390 内容左 16').toBeCloseTo(16, 0);
  expect(frame.contentRight, '390 内容右 374').toBeCloseTo(frame.clientWidth - 16, 0);
  expect(frame.outerScrollHeight, '外层无纵向滚动').toBeLessThanOrEqual(
    frame.outerClientHeight + 1,
  );
  expect(frame.windowScrollY).toBe(0);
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
  // 2.6.6/2.6.3：内容框与菜单卡同顶（80），内容内缘左 120；框内唯一滚动。
  const frame = await readContentFrame(page);
  expect(frame.count, '桌面临近断点的内容框唯一').toBe(1);
  expect(frame.overflow).toBe('hidden');
  expect(frame.scrollerCount, '框内唯一纵向滚动容器').toBe(1);
  expect(frame.left, '900 框左 104').toBeCloseTo(104, 0);
  expect(frame.contentLeft, '900 内容左 120').toBeCloseTo(120, 0);
  expect(Math.abs((frame.sidebarTop ?? 0) - frame.top), '框顶 = 菜单卡顶').toBeLessThanOrEqual(1);
  expect(frame.outerScrollHeight, '外层无纵向滚动').toBeLessThanOrEqual(
    frame.outerClientHeight + 1,
  );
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
  // 2.6.4：取消（次）与创建并编辑（主）同为 lg 档，必须等高、垂直居中且底栏不横向溢出。
  const cancel = dialog.getByRole('button', { name: '取消', exact: true });
  const submit = dialog.getByRole('button', { name: '创建并编辑', exact: true });
  await expect(cancel).toBeVisible();
  await expect(submit).toBeVisible();
  await waitForAnimations(dialog);
  await assertFooterButtonsAligned(cancel.locator('..'), `新建规则弹窗 ${viewport.width}px`, [
    cancel,
    submit,
  ]);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
}

/*
 * 2.6.4 AC-01：新建规则弹窗底栏在 390/900/1440/1568 四视口按钮等高；
 * 390 另跑一次深色，保证深浅色各至少一次。
 */
test('新建规则弹窗底栏按钮等高 390/900/1440/1568', async ({ page }) => {
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 900, height: 900 },
    { width: 1440, height: 900 },
    { width: 1568, height: 1226 },
  ] as const) {
    await page.setViewportSize(viewport);
    await loginApi(page.request);
    await assertNewResourceDialog(page, viewport);
  }
});

test('新建规则弹窗底栏按钮等高（390 深色）', async ({ page }) => {
  const viewport = { width: 390, height: 844 };
  await page.setViewportSize(viewport);
  await page.addInitScript(themeInitScript('dark'));
  await loginApi(page.request);
  await assertNewResourceDialog(page, viewport);
});

/*
 * 2.6.4 AC-02/AC-03：通知渠道弹窗底栏（取消/发送测试/创建渠道）同为 lg 档。
 * 三个按钮挤在一行在 390 最易溢出，因此在该视口实测等高与无横向溢出。
 */
test('通知渠道弹窗底栏按钮等高 390', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await loginApi(page.request);
  await gotoHash(page, '#/settings?section=notify');
  await expect(page.getByTestId('section-notify')).toBeVisible();
  await page.getByTestId('action-add-channel').click();
  const dialog = page.getByTestId('dialog-channel');
  await expect(dialog).toBeVisible();
  const cancel = dialog.getByRole('button', { name: '取消', exact: true });
  const testSend = dialog.getByTestId('action-test-draft-channel');
  const save = dialog.getByTestId('action-save-channel');
  await expect(cancel).toBeVisible();
  await expect(testSend).toBeVisible();
  await expect(save).toBeVisible();
  await waitForAnimations(dialog);
  await assertFooterButtonsAligned(save.locator('..'), '通知渠道弹窗 390px', [
    cancel,
    testSend,
    save,
  ]);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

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
