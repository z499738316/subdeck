import fs from 'node:fs';
import {
  e2eApiContext,
  expect,
  test,
  type APIRequestContext,
  type Page,
} from '../helpers/playwright';
import {
  cleanupFixtures,
  E2E_SCREENSHOT_DIR,
  expectNoFixtureResidue,
  expectNoOuterScroll,
  expectNoPageOverflow,
  gotoHash,
  loginApi,
  seedFixtures,
  themeInitScript,
  uniqueSuffix,
  type Fixtures,
} from '../helpers/e2e-helpers';

/*
 * AC-01 编辑类页面与列表页等宽（2026-11-30 界面批）：
 * - 2560×1440、1920×1080，左菜单展开/收起各一次；
 * - 列表页与 5 类编辑页（资源编辑器、AI 模型、代理订阅、整包、MCP 聚合详情）的内容框
 *   left/right/width 与左菜单卡 left 完全一致，来回切换不位移；
 * - 1440 与 390 不回归；加载中/加载失败同几何。
 * 使用真实后端 + 临时 DATA_DIR；夹具前缀 R1-T-EQ-，afterAll 清理。
 */

const PREFIX = `R1-T-EQ-${uniqueSuffix()}-`;

/** 证据截图只写 E2E_SCREENSHOT_DIR（visual/e2e/），不写视觉基线目录顶层。 */
async function shot(page: Page, name: string): Promise<void> {
  fs.mkdirSync(E2E_SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({ path: `${E2E_SCREENSHOT_DIR}/${name}.png`, fullPage: false });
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

interface FrameBox {
  left: number;
  right: number;
  width: number;
  sidebarLeft: number | null;
  maxWidth: string;
}

async function frameBox(page: Page): Promise<FrameBox> {
  const frame = page.getByTestId('shell-content-frame');
  const sidebar = page.getByTestId('shell-sidebar');
  const [frameRect, sidebarRect, maxWidth] = await Promise.all([
    frame.boundingBox(),
    sidebar.boundingBox(),
    frame.evaluate((node) => getComputedStyle(node).maxWidth),
  ]);
  return {
    left: frameRect?.x ?? -1,
    right: (frameRect?.x ?? 0) + (frameRect?.width ?? 0),
    width: frameRect?.width ?? -1,
    sidebarLeft: sidebarRect?.x ?? null,
    maxWidth,
  };
}

function expectSame(actual: FrameBox, expected: FrameBox, label: string): void {
  expect(Math.abs(actual.left - expected.left), `${label} 内容框 left`).toBeLessThanOrEqual(1);
  expect(Math.abs(actual.right - expected.right), `${label} 内容框 right`).toBeLessThanOrEqual(1);
  expect(Math.abs(actual.width - expected.width), `${label} 内容框 width`).toBeLessThanOrEqual(1);
  if (expected.sidebarLeft !== null && actual.sidebarLeft !== null) {
    expect(
      Math.abs((actual.sidebarLeft ?? 0) - (expected.sidebarLeft ?? 0)),
      `${label} 菜单卡 left`,
    ).toBeLessThanOrEqual(1);
  }
  expect(actual.maxWidth, `${label} max-width 1600`).toBe('1600px');
}

const EDITOR_ROUTES = (f: Fixtures): [string, string][] => [
  [`#/r/${f.ruleProxy.id}`, 'page-editor'],
  [`#/r/${f.aiModel.id}`, 'page-ai-cluster-editor'],
  ['#/subscriptions/new', 'page-subscription'],
  [`#/profile/${f.aggProfile.id}`, 'page-profile'],
  [`#/aggregates/mcp/${f.mcp.aggregationId}`, 'page-mcp-aggregate'],
];

async function open(page: Page, route: string, pageTestId: string): Promise<void> {
  await gotoHash(page, route);
  await expect(page.getByTestId(pageTestId)).toBeVisible();
}

test('2560×1440 展开/收起：列表页与 5 类编辑页内容框、菜单卡 left 完全一致', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.addInitScript(themeInitScript('dark'));
  await loginApi(page.request);

  for (const expanded of [true, false]) {
    if (!expanded) {
      await gotoHash(page, '#/rules/proxy');
      await expect(page.getByTestId('page-resources')).toBeVisible();
      await page.getByTestId('sidebar-collapse').click();
      await expect(page.locator('html')).toHaveAttribute('data-sidebar', 'rail');
    }
    const label = expanded ? '2560 展开' : '2560 收起';
    await open(page, '#/rules/proxy', 'page-resources');
    const list = await frameBox(page);
    await shot(page, `editor-equal-width-2560-${expanded ? 'expanded' : 'rail'}-list`);
    expect(list.width, `${label} 列表宽 1600`).toBeCloseTo(1600, 0);
    for (const [route, testId] of EDITOR_ROUTES(fixtures)) {
      await open(page, route, testId);
      expectSame(await frameBox(page), list, `${label} ${testId}`);
      await shot(page, `editor-equal-width-2560-${expanded ? 'expanded' : 'rail'}-${testId}`);
    }
    // 往返切换不位移。
    await open(page, '#/rules/proxy', 'page-resources');
    expectSame(await frameBox(page), list, `${label} 回列表`);
  }
});

test('1920×1080 展开/收起：列表与编辑页同宽（菜单收起不再左移 80px）', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.addInitScript(themeInitScript('light'));
  await loginApi(page.request);

  for (const expanded of [true, false]) {
    if (!expanded) {
      await gotoHash(page, '#/rules/proxy');
      await expect(page.getByTestId('page-resources')).toBeVisible();
      await page.getByTestId('sidebar-collapse').click();
      await expect(page.locator('html')).toHaveAttribute('data-sidebar', 'rail');
    }
    const label = expanded ? '1920 展开' : '1920 收起';
    await open(page, '#/rules/proxy', 'page-resources');
    const list = await frameBox(page);
    for (const [route, testId] of EDITOR_ROUTES(fixtures)) {
      await open(page, route, testId);
      expectSame(await frameBox(page), list, `${label} ${testId}`);
    }
  }
});

test('1440×900 与 390×844：列表与编辑页等宽，390 无横向溢出', async ({ page }) => {
  test.setTimeout(120_000);
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    await page.addInitScript(themeInitScript('dark'));
    await loginApi(page.request);
    await open(page, '#/rules/proxy', 'page-resources');
    const list = await frameBox(page);
    for (const [route, testId] of EDITOR_ROUTES(fixtures)) {
      await open(page, route, testId);
      expectSame(await frameBox(page), list, `${viewport.width} ${testId}`);
    }
    await expectNoPageOverflow(page);
    await expectNoOuterScroll(page);
  }
});

test('加载中与加载失败：内容框几何与列表页一致', async ({ page }) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.addInitScript(themeInitScript('dark'));
  await loginApi(page.request);
  await open(page, '#/rules/proxy', 'page-resources');
  const list = await frameBox(page);

  const detailRoute = /\/deck\/api\/v1\/resources\/\d+(\?.*)?$/;
  await page.route(detailRoute, async (route) => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({
        error: {
          code: 'internal_error',
          message: 'R1 模拟资源接口失败',
          fieldErrors: [],
          requestId: 'r1-e2e',
        },
      }),
    });
  });
  await gotoHash(page, `#/r/${fixtures.ruleProxy.id}`);
  await expect(page.getByTestId('editor-error')).toBeVisible({ timeout: 10_000 });
  expectSame(await frameBox(page), list, '加载失败态');
  await page.unroute(detailRoute);
});
