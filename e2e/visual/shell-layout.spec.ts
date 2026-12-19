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
  gotoHash,
  loginApi,
  readContentFrame,
  seedFixtures,
  themeInitScript,
  uniqueSuffix,
  type Fixtures,
} from '../helpers/e2e-helpers';

/*
 * 2.6.1/2.6.3 壳层 v4（居中双栏 + 固定内容框 + 无会话标签条）：
 * - 浮动菜单卡（260 可收起 / 76 rail）+ 内容列作为一个整体水平居中：body-max =
 *   inset×2 + 卡宽 + gap 12 + 内容最大宽（1920 / 1736 / 编辑器 2080）；
 * - 固定壳：壳根 100dvh + overflow hidden；菜单卡为 body 行内卡（top 80、
 *   高 = 100dvh − 64 − 16 − 48 − 16），不再依赖 sticky/页面滚动；
 * - 顶栏/页脚通栏玻璃背景 + 内部 sd-shell-frame，与 body 同宽同 inset；页脚为壳层末行；
 * - 内容框 overflow hidden + 内部唯一纵向滚动容器；
 * - 无会话标签条（无 shell-tabbar / tablist / tab pill），内容顶到顶栏下 16；
 * - 1440 页脚 48 通栏，层级 15 < 菜单卡 20。
 * 除整包编辑器保存条外只读页面；夹具使用临时 DATA_DIR，afterAll 清理，不写生产数据。
 */

const PREFIX = `R1-T-SHELL-${uniqueSuffix()}-`;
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
      z: Number(style.zIndex),
    };
  });
}

async function contentLeft(page: Page): Promise<number> {
  return page
    .getByTestId('shell-content')
    .evaluate((element) => element.getBoundingClientRect().left);
}

async function contentBox(page: Page) {
  return page.getByTestId('shell-content').evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const top = getComputedStyle(element).paddingTop;
    return {
      left: rect.left,
      right: rect.right,
      top: rect.top,
      width: rect.width,
      paddingTop: top,
    };
  });
}

async function bodyBox(page: Page) {
  return page.getByTestId('shell-body').evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      left: rect.left,
      right: rect.right,
      top: rect.top,
      width: rect.width,
      paddingTop: style.paddingTop,
      paddingLeft: style.paddingLeft,
      paddingRight: style.paddingRight,
    };
  });
}

async function expectNoTabs(page: Page): Promise<void> {
  await expect(page.getByTestId('shell-tabbar')).toHaveCount(0);
  await expect(page.getByRole('tablist', { name: '页面标签' })).toHaveCount(0);
  await expect(page.locator('[data-testid^="action-close-tab-"]')).toHaveCount(0);
}

test('1440×900 展开：菜单卡固定行内 260、顶栏通栏 frame、品牌同左缘 24', async ({ page }) => {
  await openApp(page, '#/');
  expect(await sidebarWidth(page)).toBeCloseTo(260, 0);
  const sidebar = page.getByTestId('shell-sidebar');
  await expect(sidebar.getByRole('group')).toHaveCount(5);
  for (const key of ['resources', 'aggregates', 'ai', 'monitor', 'logs', 'plugins', 'settings']) {
    await expect(page.getByTestId(`sidebar-${key}`)).toBeVisible();
  }
  await expect(page.getByTestId('sidebar-resources')).toHaveAttribute('aria-current', 'page');

  // 2.6.3：卡 left 24 / top 80（顶栏 64 + 16）/ height 756 / bottom 836；固定壳层行内卡（非 sticky）。
  const box = await sidebarBox(page);
  expect(box.position).toBe('static');
  expect(box.left).toBeCloseTo(24, 0);
  expect(box.top).toBeCloseTo(80, 0);
  expect(box.height).toBeCloseTo(756, 0);
  expect(box.bottom).toBeCloseTo(836, 0);
  expect(box.radius).toBeCloseTo(16, 0);
  expect(box.blur).toContain('blur(18px)');

  // 顶栏通栏 64 + 内部 frame；品牌胶囊与菜单卡同左缘（24），高 44。
  const topbar = page.getByTestId('shell-topbar');
  const topbarBox = await topbar.boundingBox();
  expect(topbarBox?.x ?? -1, '顶栏通栏从 0 开始').toBeCloseTo(0, 0);
  expect(topbarBox?.y ?? 0, '顶栏高 64').toBeCloseTo(0, 0);
  expect(topbarBox?.height ?? 0, '顶栏高 64').toBeCloseTo(64, 0);
  const frame = topbar.locator('.sd-shell-frame');
  await expect(frame).toHaveCount(1);
  const brand = topbar.getByRole('link', { name: 'subdeck 首页' });
  await expect(brand).toBeVisible();
  const brandBox = await brand.boundingBox();
  expect(brandBox?.x ?? -1, '品牌胶囊左缘 24').toBeCloseTo(24, 0);
  expect(brandBox?.height ?? 0, '品牌胶囊高 44').toBeCloseTo(44, 0);
  await expect(sidebar.getByRole('link', { name: 'subdeck 首页' })).toHaveCount(0);
});

test('1440×900 展开：居中 body / 内容左 296 / 无会话标签条 / 收起 112', async ({ page }) => {
  await openApp(page, '#/');
  // 居中体：body 顶 64、内容顶 80；内容左 = 24 + 260 + 12 = 296；1440 < 1920 时左右各 24。
  const body = await bodyBox(page);
  expect(body.top).toBeCloseTo(64, 0);
  expect(body.left).toBeCloseTo(0, 0);
  expect(body.right).toBeCloseTo(1440, 0);
  expect(body.paddingTop).toBe('16px');
  expect(body.paddingLeft).toBe('24px');
  expect(body.paddingRight).toBe('24px');
  const content = await contentBox(page);
  expect(content.left).toBeCloseTo(296, 0);
  expect(content.top).toBeCloseTo(80, 0);
  expect(content.width).toBeCloseTo(1120, 0);
  expect(content.right).toBeCloseTo(1416, 0);
  expect(await contentLeft(page)).toBeCloseTo(296, 0);

  await expectNoTabs(page);

  // 2.6.6：内容列包 1px 表面玻璃框；1 + 15 = 16，内容内缘仍 312/1400、顶 96。
  const frame = await readContentFrame(page);
  expect(frame.count, '内容框唯一').toBe(1);
  expect(frame.left).toBeCloseTo(296, 0);
  expect(frame.right).toBeCloseTo(1416, 0);
  expect(frame.top).toBeCloseTo(80, 0);
  expect(frame.bottom).toBeCloseTo(836, 0);
  expect(frame.maxWidth, '内容最大宽 1600').toBe('1600px');
  expect(frame.radius).toBeCloseTo(18, 0);
  expect(frame.borderLeft).toBeCloseTo(1, 1);
  expect(frame.paddingLeft, '内容首行/左缘仍 16').toBeCloseTo(15, 1);
  expect(frame.blur).toContain('blur(18px)');
  expect(frame.overflow).toBe('hidden');
  expect(frame.scrollerCount, '框内唯一纵向滚动容器').toBe(1);
  expect(frame.contentLeft, '内容左 312').toBeCloseTo(312, 0);
  expect(frame.contentRight, '内容右 1400').toBeCloseTo(1400, 0);
  expect(frame.contentTop, '内容顶 96（80+16）').toBeCloseTo(96, 0);
  expect(
    Math.abs((frame.sidebarBottom ?? 0) - frame.bottom),
    '框底与菜单卡齐平',
  ).toBeLessThanOrEqual(1);

  await page.getByTestId('sidebar-collapse').click();
  await expect.poll(() => sidebarWidth(page)).toBeCloseTo(76, 0);
  await expect.poll(() => contentLeft(page)).toBeCloseTo(112, 0);
  await expect(page.getByTestId('sidebar-collapse')).toHaveAttribute('aria-expanded', 'false');
  const collapsedBrand = await page
    .getByTestId('shell-topbar')
    .getByRole('link', { name: 'subdeck 首页' })
    .boundingBox();
  expect(collapsedBrand?.x ?? -1, '收起后品牌仍 24').toBeCloseTo(24, 0);
});

test('1024×900：强制 rail 76，折叠按钮不显示，内容左 104', async ({ page }) => {
  await openApp(page, '#/aggregates', { width: 1024, height: 900 });
  expect(await sidebarWidth(page)).toBeCloseTo(76, 0);
  await expect(page.getByTestId('sidebar-collapse')).toBeHidden();
  expect(await contentLeft(page)).toBeCloseTo(104, 0);
  const box = await sidebarBox(page);
  expect(box.position).toBe('static');
  expect(box.left).toBeCloseTo(16, 0);
  expect(box.top).toBeCloseTo(80, 0);
  expect(box.bottom).toBeCloseTo(836, 0);
  const brandBox = await page
    .getByTestId('shell-topbar')
    .getByRole('link', { name: 'subdeck 首页' })
    .boundingBox();
  expect(brandBox?.x ?? -1, '900–1199 品牌胶囊左缘 16').toBeCloseTo(16, 0);
});

test('2560×1200 宽屏：body 320–2240（1920）居中，菜单 344，内容 616–2216，留白对称', async ({
  page,
}) => {
  await openApp(page, '#/', { width: 2560, height: 1200 });
  const body = await bodyBox(page);
  expect(body.left).toBeCloseTo(320, 0);
  expect(body.right).toBeCloseTo(2240, 0);
  expect(body.width).toBeCloseTo(1920, 0);

  const box = await sidebarBox(page);
  expect(box.left, '菜单卡左 344').toBeCloseTo(344, 0);
  expect(box.width).toBeCloseTo(260, 0);
  const content = await contentBox(page);
  expect(content.left, '内容左 616').toBeCloseTo(616, 0);
  expect(content.right, '内容右 2216').toBeCloseTo(2216, 0);
  expect(content.width, '内容宽 1600').toBeCloseTo(1600, 0);
  // 左右留白对称：菜单卡左缘 = 内容列右侧留白。
  expect(2560 - content.right, '内容右留白 = 菜单卡左缘').toBeCloseTo(box.left, 0);
  const grid = await page.getByTestId('resources-grid').boundingBox();
  expect(grid?.x ?? -1, '卡片区左 632').toBeCloseTo(632, 0);
  // 2.6.3：正文盒右缘 = 框内容内缘 2200 − scrollbar-gutter 10px（稳定的经典滚动条槽）。
  expect((grid?.x ?? 0) + (grid?.width ?? 0), '卡片区右 2190').toBeCloseTo(2190, 0);
  const frame = await readContentFrame(page);
  expect(frame.contentLeft, '框内容内缘左 632').toBeCloseTo(632, 0);
  expect(frame.contentRight, '框内容内缘右 2200').toBeCloseTo(2200, 0);
  // 2026-11-30：「全部」页 AI 模型卡使用 ai-cluster-card-*，统一按 article.sd-card 取首卡。
  const card = await page.locator('article.sd-card').first().boundingBox();
  expect(card?.x ?? -1, '首卡左 632').toBeCloseTo(632, 0);
  await expectNoTabs(page);
});

test('2560 整包编辑器：body 320–2240（1920），与列表页同宽，保存条与内容列同左右缘', async ({
  page,
}) => {
  await openApp(page, `#/profile/${fixtures.aggProfile.id}`, { width: 2560, height: 1200 });
  await expect(page.getByTestId('page-profile')).toBeVisible();
  const body = await bodyBox(page);
  expect(body.left).toBeCloseTo(320, 0);
  expect(body.right).toBeCloseTo(2240, 0);
  expect(body.width).toBeCloseTo(1920, 0);
  const box = await sidebarBox(page);
  expect(box.left, '菜单卡左 344').toBeCloseTo(344, 0);
  const content = await contentBox(page);
  expect(content.left, '内容左 616').toBeCloseTo(616, 0);
  expect(content.right, '内容右 2216').toBeCloseTo(2216, 0);
  expect(content.width, '内容宽 1600').toBeCloseTo(1600, 0);
  const frame = await readContentFrame(page);
  expect(frame.left, '框左 616').toBeCloseTo(616, 0);
  expect(frame.right, '框右 2216').toBeCloseTo(2216, 0);
  expect(frame.maxWidth, '内容上限 1600').toBe('1600px');
  expect(frame.contentLeft, '框内容内缘左 632').toBeCloseTo(632, 0);
  expect(frame.contentRight, '框内容内缘右 2200').toBeCloseTo(2200, 0);
  expect(await page.locator('html').getAttribute('data-shell-editor')).toBeNull();

  const bar = await page.getByTestId('profile-save-bar').boundingBox();
  expect(bar?.x ?? -1, '保存条左 616').toBeCloseTo(616, 0);
  expect((bar?.x ?? 0) + (bar?.width ?? 0), '保存条右 2216').toBeCloseTo(2216, 0);
  const inner = await page
    .getByTestId('profile-save-bar')
    .locator(':scope > div')
    .first()
    .boundingBox();
  expect(inner?.x ?? -1, '保存条内层左 632').toBeCloseTo(632, 0);
  expect((inner?.x ?? 0) + (inner?.width ?? 0), '保存条内层右 2200').toBeCloseTo(2200, 0);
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

test('无会话标签条：直接 URL 打开页面、无 tablist/tab pill，URL 不被改写', async ({ page }) => {
  await openApp(page, '#/');
  for (const [route, testId] of [
    ['#/logs?tab=traffic', 'page-logs'],
    ['#/settings', 'page-settings'],
    ['#/aggregates?kind=ai', 'page-aggregates'],
  ] as const) {
    await gotoHash(page, route);
    await expect(page.getByTestId(testId)).toBeVisible();
    await expectNoTabs(page);
    // 页面内 PageTabs（如日志/设置分区）不是会话标签条，只核壳层 tab pill 已消失。
    await expect(page.locator('[data-testid="shell-tabbar"] [data-testid^="tab-"]')).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(route.replace(/[/?]/g, '\\$&')));
  }
});

test('390×844：移动顶栏 64 + body-top 16 + 常驻页脚 56 + 底栏 64，框内唯一滚动', async ({
  page,
}) => {
  await loginApi(page.request);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(themeInitScript('dark'));
  await gotoHash(page, '#/');
  await expect(page.getByTestId('mobile-topbar')).toBeVisible();
  await expect(page.getByTestId('shell-sidebar')).toBeHidden();
  await expectNoTabs(page);
  const nav = page.locator('nav[aria-label="移动主导航"]');
  await expect(nav.getByRole('link')).toHaveCount(6);
  const footer = page.getByTestId('shell-footer');
  expect(await footer.evaluate((element) => getComputedStyle(element).position)).toBe('static');
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    scrollHeight: document.documentElement.scrollHeight,
    innerHeight: window.innerHeight,
  }));
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
  expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.innerHeight + 1);
  expect(await contentLeft(page)).toBeCloseTo(0, 0);
  const body = await bodyBox(page);
  expect(body.paddingLeft, '390 body 无水平 padding').toBe('0px');
  const content = await contentBox(page);
  expect(content.top, '内容顶 80（顶栏 64 + body-top 16）').toBeCloseTo(80, 0);
  // 2.6.3：移动端框 8–382，内容内缘仍从 16 开始（8 margin + 1 border + 7 padding）；框内唯一滚动。
  const frame = await readContentFrame(page);
  expect(frame.count).toBe(1);
  expect(frame.overflow).toBe('hidden');
  expect(frame.scrollerCount).toBe(1);
  expect(frame.left, '框左 8').toBeCloseTo(8, 0);
  expect(frame.right, '框右 382').toBeCloseTo(382, 0);
  expect(frame.top, '框顶 80').toBeCloseTo(80, 0);
  expect(frame.marginLeft, '移动外留 8').toBeCloseTo(8, 1);
  expect(frame.paddingLeft, '内边距 7（+1 边框 = 16）').toBeCloseTo(7, 1);
  expect(frame.contentLeft, '390 内容左 16').toBeCloseTo(16, 0);
  expect(frame.contentRight, '390 内容右 374').toBeCloseTo(374, 0);
  expect(frame.contentTop, '390 内容顶 96').toBeCloseTo(96, 0);
  expect(frame.sidebarTop, '390 无菜单卡').toBeNull();
});

test('桌面页脚：壳层静态末行 48 通栏、内部 frame 与 body 同 inset，层级 15 < 菜单卡 20', async ({
  page,
}) => {
  await openApp(page, '#/');
  const footer = await page.getByTestId('shell-footer').evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      position: style.position,
      height: rect.height,
      bottom: rect.bottom,
      left: rect.left,
      right: rect.right,
      z: Number(style.zIndex),
    };
  });
  // 2.6.3：页脚是固定壳层末行（静态定位），视觉位置不变。
  expect(footer.position).toBe('static');
  expect(footer.height).toBeCloseTo(48, 0);
  expect(footer.bottom).toBeCloseTo(900, 0);
  expect(footer.left, '页脚通栏从 0 开始').toBeCloseTo(0, 0);
  expect(footer.right).toBeCloseTo(1440, 0);
  expect(footer.z).toBe(15);
  const box = await sidebarBox(page);
  expect(footer.z).toBeLessThan(box.z);

  const inner = page.getByTestId('shell-footer').locator('.sd-shell-frame');
  await expect(inner).toHaveCount(1);
  const innerBox = await inner.boundingBox();
  const innerPadding = await inner.evaluate((element) => ({
    left: getComputedStyle(element).paddingLeft,
    right: getComputedStyle(element).paddingRight,
  }));
  expect(innerBox?.x ?? -1, '页脚 frame 左 0（inset 由 padding 提供）').toBeCloseTo(0, 0);
  expect(innerPadding.left, '页脚内边距 24 与菜单卡同左缘').toBe('24px');
  expect(innerPadding.right).toBe('24px');
  const brandLabel = await inner.getByTestId('brand-logo').boundingBox();
  expect(brandLabel?.x ?? -1, '页脚品牌 x=24').toBeCloseTo(24, 0);

  await expect(page.locator('[data-scene-header]')).toHaveCount(0);
  await expect(page.locator('canvas.sd-particles')).toHaveCount(0);
});
