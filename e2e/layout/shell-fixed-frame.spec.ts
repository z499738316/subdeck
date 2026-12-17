import fs from 'node:fs';
import {
  e2eApiContext,
  expect,
  test,
  type APIRequestContext,
  type Page,
} from '../helpers/playwright';
import {
  E2E_SCREENSHOT_DIR,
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
 * 2.6.3 AC-01/02/03：固定壳 + 固定内容框 + 框内唯一滚动。
 * - 外层 documentElement/body 无纵向滚动，window.scrollY 恒 0；
 * - 框与菜单卡同顶底、高度不随内容长短变化；展开/收起只改左右；
 * - 长页在框内出现唯一纵向滚动条（原生、不隐藏），短页由 flex 填满。
 * 临时 DATA_DIR + R1-T-FIXED- 前缀夹具；只读页面，afterAll 清理。
 */

const PREFIX = `R1-T-FIXED-${uniqueSuffix()}-`;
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

const RESOURCES_ROUTE = /\/api\/v1\/resources(\?.*)?$/;
const AGGREGATES_ROUTE = /\/api\/v1\/aggregates(\?.*)?$/;
const MCP_AGGREGATIONS_ROUTE = /\/api\/v1\/mcp\/aggregations(\?.*)?$/;
const MCP_SERVERS_ROUTE = /\/api\/v1\/mcp\/servers(\?.*)?$/;
const SUBSCRIPTION_CHECKS_ROUTE = /\/api\/v1\/subscription-checks\/overview(\?.*)?$/;
const EMPTY_PAGINATION = { page: 1, pageSize: 50, total: 0, totalPages: 1, hasMore: false };

async function openApp(
  page: Page,
  hash: string,
  viewport: { width: number; height: number },
  theme: 'dark' | 'light' = 'dark',
): Promise<void> {
  await loginApi(page.request);
  await page.setViewportSize(viewport);
  await page.addInitScript(themeInitScript(theme));
  await gotoHash(page, hash);
}

const EMPTY_RESOURCE_META = {
  stats: {
    total: 0,
    enabled: 0,
    disabled: 0,
    thirdParty: 0,
    kinds: { rules: 0, tvbox_json: 0, legado_book_source: 0, opml: 0, raw: 0, ai_model: 0 },
    ruleTypes: { proxy: 0, replace: 0, toc: 0 },
    aiTypes: {
      chat: 0,
      embedding: 0,
      rerank: 0,
      tts: 0,
      asr: 0,
      image: 0,
      video: 0,
      moderation: 0,
    },
    aiEnabled: { all: 0, on: 0, off: 0 },
  },
};
const EMPTY_AGGREGATE_META = {
  formats: [],
  stats: {
    total: 0,
    enabled: 0,
    protected: 0,
    expired: 0,
    kinds: { substore: 0, rules: 0, tvbox: 0, ai: 0, book_source: 0, profile: 0, file: 0 },
  },
};
const EMPTY_MCP_AGG_META = {
  baseUrl: '',
  urlSource: 'relative',
  publicUrlAvailable: false,
  warning: null,
  configuredInvalid: false,
  aggregationCount: 0,
  stats: { total: 0, enabled: 0, expired: 0, protected: 0 },
};
const EMPTY_MCP_SERVERS_META = {
  builtin: null,
  builtinCount: 0,
  serverCount: 0,
  stats: { total: 0, enabled: 0, builtin: 0, tools: 0 },
};
const EMPTY_CHECKS_META = { engineReady: true, summary: { total: 0 }, activeRun: false };
const EMPTY_LIST_STUBS: ReadonlyArray<readonly [RegExp, unknown]> = [
  [RESOURCES_ROUTE, { data: [], pagination: EMPTY_PAGINATION, meta: EMPTY_RESOURCE_META }],
  [AGGREGATES_ROUTE, { data: [], pagination: EMPTY_PAGINATION, meta: EMPTY_AGGREGATE_META }],
  [MCP_AGGREGATIONS_ROUTE, { data: [], pagination: EMPTY_PAGINATION, meta: EMPTY_MCP_AGG_META }],
  [MCP_SERVERS_ROUTE, { data: [], pagination: EMPTY_PAGINATION, meta: EMPTY_MCP_SERVERS_META }],
  [SUBSCRIPTION_CHECKS_ROUTE, { data: [], pagination: EMPTY_PAGINATION, meta: EMPTY_CHECKS_META }],
];

async function stubEmptyLists(page: Page): Promise<void> {
  for (const [pattern, body] of EMPTY_LIST_STUBS) {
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

interface ChromeRects {
  topbar: Rect | null;
  mobileTopbar: Rect | null;
  sidebar: Rect | null;
  frame: Rect | null;
  footer: Rect | null;
  nav: Rect | null;
}

interface Rect {
  top: number;
  bottom: number;
  left: number;
  right: number;
  height: number;
}

async function readChrome(page: Page): Promise<ChromeRects> {
  return page.evaluate(() => {
    const read = (selector: string): Rect | null => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return null;
      return {
        top: rect.top,
        bottom: rect.bottom,
        left: rect.left,
        right: rect.right,
        height: rect.height,
      };
    };
    return {
      topbar: read('[data-testid="shell-topbar"]'),
      mobileTopbar: read('[data-testid="mobile-topbar"]'),
      sidebar: read('[data-testid="shell-sidebar"]'),
      frame: read('[data-testid="shell-content-frame"]'),
      footer: read('[data-testid="shell-footer"]'),
      nav: read('nav[aria-label="移动主导航"]'),
    };
  });
}

function expectRectStable(after: Rect | null, before: Rect | null, label: string): void {
  expect(after, `${label} 存在`).not.toBeNull();
  expect(before, `${label} 基准存在`).not.toBeNull();
  if (!after || !before) return;
  expect(Math.abs(after.top - before.top), `${label} top 不动`).toBeLessThanOrEqual(1);
  expect(Math.abs(after.bottom - before.bottom), `${label} bottom 不动`).toBeLessThanOrEqual(1);
  expect(Math.abs(after.left - before.left), `${label} left 不动`).toBeLessThanOrEqual(1);
  expect(Math.abs(after.right - before.right), `${label} right 不动`).toBeLessThanOrEqual(1);
}

test('AC-01 1440×900 长列表：滚轮只移动框内，壳层六件套几何不动', async ({ page }) => {
  await openApp(page, '#/', { width: 1440, height: 900 });
  await expect(page.getByTestId('page-resources')).toBeVisible();
  const before = await readChrome(page);
  const frameBefore = await readContentFrame(page);
  expect(frameBefore.scrollerScrollHeight ?? 0).toBeGreaterThan(
    (frameBefore.scrollerClientHeight ?? 0) + 1,
  );
  const box = await page.getByTestId('shell-content-scroll').boundingBox();
  await page.mouse.move((box?.x ?? 0) + (box?.width ?? 0) / 2, (box?.y ?? 0) + 140);
  await page.mouse.wheel(0, 700);
  await expect
    .poll(async () => (await readContentFrame(page)).scrollerScrollTop ?? 0)
    .toBeGreaterThan(0);
  const after = await readChrome(page);
  expectRectStable(after.topbar, before.topbar, '顶栏');
  expectRectStable(after.sidebar, before.sidebar, '菜单卡');
  expectRectStable(after.frame, before.frame, '内容框');
  expectRectStable(after.footer, before.footer, '页脚');
  await expectNoOuterScroll(page);
});

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 900, height: 800 },
  { width: 390, height: 844 },
] as const) {
  test(`AC-01/03 ${viewport.width}×${viewport.height} 长页外层无滚动、框内唯一滚动`, async ({
    page,
  }) => {
    await openApp(page, '#/', viewport, viewport.width === 390 ? 'light' : 'dark');
    await expect(page.getByTestId('page-resources')).toBeVisible();
    const frame = await readContentFrame(page);
    expect(frame.scrollerCount, '框内唯一纵向滚动容器').toBe(1);
    expect(frame.scrollerOverflowY).toBe('auto');
    expect(frame.scrollerScrollbarWidth, '滚动条不隐藏').not.toBe('none');
    expect(frame.scrollerScrollHeight ?? 0).toBeGreaterThan((frame.scrollerClientHeight ?? 0) + 1);
    await expectNoPageOverflow(page);
    await expectNoOuterScroll(page);
    const actual = await scrollShellTo(page, 'bottom');
    expect(actual).toBeGreaterThan(0);
    const after = await readContentFrame(page);
    expect(after.scrollerScrollTop).toBeGreaterThan(0);
    expect(after.top).toBeCloseTo(frame.top, 0);
    expect(after.bottom).toBeCloseTo(frame.bottom, 0);
    expect(after.height).toBeCloseTo(frame.height, 0);
    await expectNoOuterScroll(page);
  });
}

test('AC-01/03 1440 短页：无内部滚动条，外层仍无滚动', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(themeInitScript('dark'));
  await stubEmptyLists(page);
  await loginApi(page.request);
  await gotoHash(page, '#/logs?tab=notify');
  await expect(page.getByTestId('page-logs')).toBeVisible();
  const frame = await readContentFrame(page);
  expect(frame.scrollerScrollHeight ?? 0).toBeLessThanOrEqual(
    (frame.scrollerClientHeight ?? 0) + 1,
  );
  await expectNoOuterScroll(page);
  await expectNoPageOverflow(page);
});

test('AC-03 框图内键盘滚动：聚焦内容后 PageDown 改变 scrollTop', async ({ page }) => {
  await openApp(page, '#/', { width: 1440, height: 900 });
  const card = page.locator('article[data-testid^="card-"] a').first();
  await card.focus();
  await page.keyboard.press('PageDown');
  await expect
    .poll(async () => (await readContentFrame(page)).scrollerScrollTop ?? 0)
    .toBeGreaterThan(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

test('AC-02 1440/1366/900：框与菜单卡同顶底，高度固定', async ({ page }) => {
  for (const item of [
    { viewport: { width: 1440, height: 900 }, top: 80, bottom: 836, frameHeight: 756, left: 296 },
    { viewport: { width: 1366, height: 768 }, top: 80, bottom: 704, frameHeight: 624, left: 296 },
    { viewport: { width: 900, height: 800 }, top: 80, bottom: 736, frameHeight: 656, left: 104 },
  ] as const) {
    const label = `${item.viewport.width}×${item.viewport.height}`;
    await openApp(page, '#/logs?tab=notify', item.viewport);
    await expect(page.getByTestId('page-logs')).toBeVisible();
    const frame = await readContentFrame(page);
    expect(frame.top, `${label} top`).toBeCloseTo(item.top, 0);
    expect(frame.bottom, `${label} bottom`).toBeCloseTo(item.bottom, 0);
    expect(frame.height, `${label} height`).toBeCloseTo(item.frameHeight, 0);
    expect(frame.left, `${label} left`).toBeCloseTo(item.left, 0);
    expect(frame.sidebarTop, `${label} 菜单卡 top`).not.toBeNull();
    expect(Math.abs((frame.sidebarTop ?? 0) - frame.top)).toBeLessThanOrEqual(1);
    expect(Math.abs((frame.sidebarBottom ?? 0) - frame.bottom)).toBeLessThanOrEqual(1);
  }
});

test('AC-02 2636×1083：宽屏几何与内容 1600 上限', async ({ page }) => {
  await openApp(page, '#/logs?tab=notify', { width: 2636, height: 1083 }, 'light');
  await expect(page.getByTestId('page-logs')).toBeVisible();
  const frame = await readContentFrame(page);
  expect(frame.left).toBeCloseTo(654, 0);
  expect(frame.right).toBeCloseTo(2254, 0);
  expect(frame.top).toBeCloseTo(80, 0);
  expect(frame.bottom).toBeCloseTo(1019, 0);
  expect(Math.abs((frame.sidebarTop ?? 0) - frame.top)).toBeLessThanOrEqual(1);
  expect(Math.abs((frame.sidebarBottom ?? 0) - frame.bottom)).toBeLessThanOrEqual(1);
  await expectNoOuterScroll(page);
});

test('AC-02 展开/收起只改左右，不改上下', async ({ page }) => {
  await openApp(page, '#/', { width: 1440, height: 900 });
  await expect(page.getByTestId('page-resources')).toBeVisible();
  const expanded = await readContentFrame(page);
  await page.getByTestId('sidebar-collapse').click();
  await expect.poll(async () => (await readContentFrame(page)).left).toBeCloseTo(112, 0);
  const collapsed = await readContentFrame(page);
  expect(collapsed.top).toBeCloseTo(expanded.top, 0);
  expect(collapsed.bottom).toBeCloseTo(expanded.bottom, 0);
  expect(collapsed.height).toBeCloseTo(expanded.height, 0);
});

test('AC-02 同一路由长短内容框高不变', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await stubEmptyLists(page);
  await loginApi(page.request);
  await gotoHash(page, '#/logs?tab=notify');
  await expect(page.getByTestId('page-logs')).toBeVisible();
  const short = await readContentFrame(page);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await gotoHash(page, '#/');
  await expect(page.getByTestId('page-resources')).toBeVisible();
  const long = await readContentFrame(page);
  expect(short.height).toBeCloseTo(756, 0);
  expect(long.height).toBeCloseTo(756, 0);
  expect(Math.abs(short.height - long.height)).toBeLessThanOrEqual(1);
});

test('AC-03 滚动条可见证据截图（1440 长列表，深色）', async ({ page }) => {
  await openApp(page, '#/', { width: 1440, height: 900 });
  await expect(page.getByTestId('page-resources')).toBeVisible();
  await scrollShellTo(page, 400);
  // 证据截图写 E2E_SCREENSHOT_DIR（默认 visual/e2e/），不进视觉基线 manifest。
  fs.mkdirSync(E2E_SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({
    path: `${E2E_SCREENSHOT_DIR}/fixed-frame-scroll-1440x900-dark.png`,
    fullPage: false,
  });
});
