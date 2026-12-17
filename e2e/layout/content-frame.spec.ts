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
 * 2.6.3 固定内容框几何/材质回归：
 * - 桌面框 = 内容列外缘，与菜单卡同顶底且高度固定（1440：296–1416 × 80–836；2636：654–2254 × 80–1019）；
 * - 1px 边框 + 15 内边距 = 内容内缘 16（1440：312–1400、顶 96）；移动 8 外留 + 1 + 7 = 16；
 * - 框 overflow hidden，内部唯一纵向滚动容器；短页 flex 填满、长页框内滚动，外层无滚动；
 * - sticky 页头在框内吸顶（视口 top 96）；整包保存条与内容列对齐且不被裁剪。
 * 使用真实后端 + 临时 DATA_DIR；夹具前缀 R1-T-FRAME-，afterAll 清理，不写生产数据。
 */

const PREFIX = `R1-T-FRAME-${uniqueSuffix()}-`;

let api: APIRequestContext;
let fixtures: Fixtures;

const RESOURCES_ROUTE = /\/api\/v1\/resources(\?.*)?$/;
const AGGREGATES_ROUTE = /\/api\/v1\/aggregates(\?.*)?$/;
const MCP_AGGREGATIONS_ROUTE = /\/api\/v1\/mcp\/aggregations(\?.*)?$/;
const MCP_SERVERS_ROUTE = /\/api\/v1\/mcp\/servers(\?.*)?$/;
const SUBSCRIPTION_CHECKS_ROUTE = /\/api\/v1\/subscription-checks\/overview(\?.*)?$/;
const EMPTY_PAGINATION = { page: 1, pageSize: 50, total: 0, totalPages: 1, hasMore: false };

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
  theme: 'dark' | 'light',
): Promise<void> {
  await page.setViewportSize(viewport);
  await page.addInitScript(themeInitScript(theme));
  await loginApi(page.request);
  await gotoHash(page, hash);
}

/** 空列表桩：让 390 的短页确定性短，不依赖夹具条数与内置 MCP 卡。 */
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

/** 框本身允许裁 18 圆角；壳根允许 overflow hidden；其余祖先不得裁剪（焦点环/sticky 不被裁）。 */
async function expectOnlyFrameClips(page: Page): Promise<void> {
  const hits = await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>('[data-testid="shell-content-scroll"]');
    const hits: string[] = [];
    for (let node = scroller?.parentElement ?? null; node && node !== document.documentElement;) {
      const style = getComputedStyle(node);
      const allowed =
        node.getAttribute('data-testid') === 'shell-content-frame' ||
        node.classList.contains('sd-shell-backdrop');
      if (!allowed && (style.overflow === 'hidden' || style.overflow === 'clip')) {
        hits.push(`${node.tagName.toLowerCase()}:${style.overflow}`);
      }
      node = node.parentElement;
    }
    return hits;
  });
  expect(hits, '框与壳根之外不得有裁剪祖先').toEqual([]);
}

test('1440×900 短页（深色）：框与菜单卡同顶底、内容内缘与框内滚动容器', async ({ page }) => {
  await openApp(page, '#/logs?tab=notify', { width: 1440, height: 900 }, 'dark');
  await expect(page.getByTestId('page-logs')).toBeVisible();
  const frame = await readContentFrame(page);
  expect(frame.count, '内容框唯一').toBe(1);
  expect(frame.left).toBeCloseTo(296, 0);
  expect(frame.right).toBeCloseTo(1416, 0);
  expect(frame.top).toBeCloseTo(80, 0);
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
  expect(frame.overflow, '框裁圆角并且不滚').toBe('hidden');
  expect(frame.maxWidth, '内容最大宽 1600').toBe('1600px');
  expect(frame.boxShadow, '软阴影在').not.toBe('none');
  expect(frame.background, '深色表面玻璃（surface 档）').toBe('rgba(10, 21, 36, 0.6)');
  expect(frame.scrollerCount, '框内唯一纵向滚动容器').toBe(1);
  expect(frame.scrollerOverflowY).toBe('auto');
  expect(frame.scrollerOverflowX).toBe('hidden');
  expect(frame.scrollerScrollbarGutter).toBe('stable');
  expect(frame.scrollerScrollbarWidth, '滚动条不被隐藏').not.toBe('none');
  expect(frame.scrollerTop).toBeCloseTo(96, 0);
  expect(frame.scrollerBottom).toBeCloseTo(820, 0);
  expect(frame.scrollerClientHeight).toBeCloseTo(724, 0);
  // 短页：无内部滚动条（scrollHeight 不超过 clientHeight），内容由 flex 填满。
  expect(frame.scrollerScrollHeight ?? 0).toBeLessThanOrEqual(
    (frame.scrollerClientHeight ?? 0) + 1,
  );
  // 正文右缘 = 内容内缘 − scrollbar-gutter（Chromium 经典滚动条 10px），短页也不抖动。
  const expectedTextRight =
    (frame.scrollerLeft ?? 0) + (frame.scrollerClientWidth ?? 0) - 4; /* padding-inline 4 */
  expect(expectedTextRight).toBeGreaterThanOrEqual(1389);
  expect(expectedTextRight).toBeLessThanOrEqual(1391);
  expect(frame.sidebarTop).not.toBeNull();
  expect(Math.abs((frame.sidebarTop ?? 0) - frame.top), '框顶 = 菜单卡顶').toBeLessThanOrEqual(1);
  expect(
    Math.abs((frame.sidebarBottom ?? 0) - frame.bottom),
    '框底 = 菜单卡底',
  ).toBeLessThanOrEqual(1);
  await expectNoPageOverflow(page);
  await expectNoOuterScroll(page);
  await expectOnlyFrameClips(page);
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
  await expectNoOuterScroll(page);
});

test('2636×1083 短页（浅色）：居中 body 内框与菜单卡同顶底、高度固定', async ({ page }) => {
  await openApp(page, '#/logs?tab=notify', { width: 2636, height: 1083 }, 'light');
  await expect(page.getByTestId('page-logs')).toBeVisible();
  const frame = await readContentFrame(page);
  expect(frame.left).toBeCloseTo(654, 0);
  expect(frame.right).toBeCloseTo(2254, 0);
  expect(frame.top).toBeCloseTo(80, 0);
  expect(frame.bottom).toBeCloseTo(1019, 0);
  expect(frame.height).toBeCloseTo(939, 0);
  expect(frame.contentLeft).toBeCloseTo(670, 0);
  expect(frame.contentRight).toBeCloseTo(2238, 0);
  expect(frame.contentTop).toBeCloseTo(96, 0);
  expect(frame.maxWidth).toBe('1600px');
  expect(frame.sidebarLeft).toBeCloseTo(382, 0);
  expect(Math.abs((frame.sidebarTop ?? 0) - frame.top)).toBeLessThanOrEqual(1);
  expect(Math.abs((frame.sidebarBottom ?? 0) - frame.bottom)).toBeLessThanOrEqual(1);
  await expectNoPageOverflow(page);
  await expectNoOuterScroll(page);
});

test('2636×1083 整包编辑器（深色）：与列表页同宽、框高固定、保存条对齐且不压页脚', async ({
  page,
}) => {
  await openApp(page, `#/profile/${fixtures.aggProfile.id}`, { width: 2636, height: 1083 }, 'dark');
  await expect(page.getByTestId('page-profile')).toBeVisible();
  await expect(page.locator('html')).not.toHaveAttribute('data-shell-editor', 'true');
  const frame = await readContentFrame(page);
  expect(frame.left).toBeCloseTo(654, 0);
  expect(frame.right).toBeCloseTo(2254, 0);
  expect(frame.top).toBeCloseTo(80, 0);
  expect(frame.bottom).toBeCloseTo(1019, 0);
  expect(frame.maxWidth, '内容上限 1600').toBe('1600px');
  expect(frame.borderLeft).toBeCloseTo(1, 1);
  expect(frame.paddingLeft).toBeCloseTo(15, 1);
  expect(frame.marginBottom).toBeCloseTo(16, 1);
  expect(frame.contentLeft).toBeCloseTo(670, 0);
  expect(frame.contentRight).toBeCloseTo(2238, 0);
  expect(frame.contentTop).toBeCloseTo(96, 0);
  expect(frame.overflow).toBe('hidden');

  const footerTop = await page
    .getByTestId('shell-footer')
    .evaluate((element) => element.getBoundingClientRect().top);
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
  expect((barBox?.y ?? 0) + (barBox?.height ?? 0), '保存条底不压页脚').toBeLessThanOrEqual(
    footerTop + 1,
  );
  expect(barBox?.height ?? 0, '保存条高度不被裁').toBeGreaterThanOrEqual(63.5);
  await expectNoPageOverflow(page);
  await expectNoOuterScroll(page);
});

test('900×800 rail（深色）：框顶=菜单卡顶、框底=菜单卡底且在页脚之上', async ({ page }) => {
  await openApp(page, '#/logs?tab=notify', { width: 900, height: 800 }, 'dark');
  await expect(page.getByTestId('page-logs')).toBeVisible();
  const frame = await readContentFrame(page);
  expect(frame.left).toBeCloseTo(104, 0);
  expect(frame.right).toBeCloseTo(884, 0);
  expect(frame.top).toBeCloseTo(80, 0);
  expect(frame.bottom).toBeCloseTo(736, 0);
  expect(frame.height).toBeCloseTo(656, 0);
  expect(frame.contentLeft).toBeCloseTo(120, 0);
  expect(frame.contentRight).toBeCloseTo(868, 0);
  expect(frame.contentTop).toBeCloseTo(96, 0);
  expect(frame.sidebarLeft).toBeCloseTo(16, 0);
  expect(Math.abs((frame.mainBottom ?? 0) - frame.bottom - 16), '框底留 16').toBeLessThanOrEqual(1);
  expect(frame.bottom, '框底不进入页脚（页脚顶 752）').toBeLessThanOrEqual(752 - 1);
  expect(Math.abs((frame.sidebarBottom ?? 0) - frame.bottom)).toBeLessThanOrEqual(1);
  await expectNoOuterScroll(page);
});

test('390×844（浅色）：框 8 外留 + 7 内边距，固定高度、页脚常驻', async ({ page }) => {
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
  expect(frame.overflow).toBe('hidden');
  expect(frame.sidebarTop, '390 无菜单卡').toBeNull();
  const footer = await page.getByTestId('shell-footer').evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { top: rect.top, bottom: rect.bottom, position: getComputedStyle(element).position };
  });
  expect(footer.position).toBe('static');
  expect(frame.bottom, '框底 = 页脚顶 − 8').toBeCloseTo(footer.top - 8, 0);
  expect(
    Math.abs(frame.mainBottom - frame.bottom - frame.marginBottom),
    '框底与 main 底相距一个 margin',
  ).toBeLessThanOrEqual(1);
  await expectNoPageOverflow(page);
  await expectNoOuterScroll(page);
});

test('390×844 短页填满框（空列表桩），无内部滚动条', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(themeInitScript('dark'));
  await stubEmptyLists(page);
  await loginApi(page.request);
  // AI 聚合空态在 390 短于一屏，用于验证 flex 填满。
  await gotoHash(page, '#/aggregates?kind=ai');
  await expect(page.getByTestId('page-aggregates')).toBeVisible();
  await expect(page.getByText('还没有 AI 聚合。')).toBeVisible();
  const frame = await readContentFrame(page);
  expect(frame.contentLeft).toBeCloseTo(16, 0);
  expect(frame.contentRight).toBeCloseTo(374, 0);
  expect(frame.height, '框高固定 636').toBeCloseTo(636, 0);
  expect(frame.scrollerScrollHeight ?? 0).toBeLessThanOrEqual(
    (frame.scrollerClientHeight ?? 0) + 1,
  );
  await expectNoOuterScroll(page);
});

test('390×844 长列表：框高不变，只在框内滚动', async ({ page }) => {
  await openApp(page, '#/', { width: 390, height: 844 }, 'dark');
  await expect(page.getByTestId('page-resources')).toBeVisible();
  const before = await readContentFrame(page);
  expect(before.overflow).toBe('hidden');
  expect(before.height).toBeCloseTo(636, 0);
  expect(before.scrollerScrollHeight ?? 0).toBeGreaterThan((before.scrollerClientHeight ?? 0) + 1);
  const box = await page.getByTestId('shell-content-scroll').boundingBox();
  await page.mouse.move((box?.x ?? 0) + (box?.width ?? 0) / 2, (box?.y ?? 0) + 120);
  await page.mouse.wheel(0, 500);
  await expect
    .poll(async () => (await readContentFrame(page)).scrollerScrollTop ?? 0)
    .toBeGreaterThan(0);
  const after = await readContentFrame(page);
  expect(after.top, '滚动后框顶不动').toBeCloseTo(before.top, 0);
  expect(after.bottom, '滚动后框底不动').toBeCloseTo(before.bottom, 0);
  expect(after.height).toBeCloseTo(before.height, 0);
  await expectNoOuterScroll(page);
  await expectNoPageOverflow(page);
});

test('1440×900 长编辑器：框高固定，sticky 页头在框内吸顶 96', async ({ page }) => {
  await openApp(page, `#/r/${fixtures.ruleProxy.id}`, { width: 1440, height: 900 }, 'dark');
  const header = page.getByTestId('resource-editor-header');
  await expect(header).toBeVisible();
  const frame = await readContentFrame(page);
  expect(frame.overflow).toBe('hidden');
  expect(frame.height, '长内容框高仍 756').toBeCloseTo(756, 0);
  expect(frame.scrollerScrollHeight ?? 0).toBeGreaterThan((frame.scrollerClientHeight ?? 0) + 1);
  const headerClass = (await header.getAttribute('class')) ?? '';
  expect(headerClass).toContain('sticky');
  expect(headerClass).toMatch(/\btop-0\b/);
  const actual = await scrollShellTo(page, 600);
  expect(actual).toBeGreaterThanOrEqual(100);
  await expect
    .poll(() => header.evaluate((element) => Math.round(element.getBoundingClientRect().top)))
    .toBeGreaterThanOrEqual(95);
  const metrics = await page.evaluate(() => {
    const headerNode = document.querySelector('[data-testid="resource-editor-header"]');
    return {
      headerTop: headerNode?.getBoundingClientRect().top ?? -1,
      scrollY: window.scrollY,
    };
  });
  expect(metrics.headerTop, 'sticky 页头贴框内容顶 96').toBeCloseTo(96, 0);
  expect(metrics.scrollY).toBe(0);
  await expectNoOuterScroll(page);
  await expectOnlyFrameClips(page);
});

test('同一路由长短内容下框高不变（1440：短页 vs 长编辑器）', async ({ page }) => {
  await openApp(page, '#/logs?tab=notify', { width: 1440, height: 900 }, 'dark');
  await expect(page.getByTestId('page-logs')).toBeVisible();
  const short = await readContentFrame(page);
  await gotoHash(page, `#/r/${fixtures.ruleProxy.id}`);
  await expect(page.getByTestId('resource-editor-header')).toBeVisible();
  const long = await readContentFrame(page);
  expect(short.height).toBeCloseTo(756, 0);
  expect(long.height).toBeCloseTo(756, 0);
  expect(Math.abs(short.height - long.height)).toBeLessThanOrEqual(1);
});
