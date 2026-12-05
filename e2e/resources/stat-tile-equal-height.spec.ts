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
  seedFixtures,
  themeInitScript,
  uniqueSuffix,
  type Fixtures,
} from '../helpers/e2e-helpers';

/*
 * 2026-11-29 用户反馈返工：资源页顶部统计卡在不同类型标签下高度不一致
 * （「全部」带 40px IconPod、「代理订阅」节点卡带 hint「数据不足」，规则/TVBox 等无图标无 hint）。
 * 断言同一视口下 9 个类型标签的 .sd-stat-tile 行高一致（≤1px）、hint 可见且不裁剪，
 * 并回归其它 StatStrip 页面（聚合/AI 概览/服务/日志/MCP 聚合详情/关于 plain）。
 * 只创建/清理 R1-T-STAT- 前缀对象；临时 DATA_DIR 由 Playwright 配置提供。
 */

const PREFIX = `R1-T-STAT-${uniqueSuffix()}-`;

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

type Theme = 'light' | 'dark';

interface Viewport {
  key: string;
  width: number;
  height: number;
}

const VIEWPORTS: Viewport[] = [
  { key: '1440x900', width: 1440, height: 900 },
  { key: '900x800', width: 900, height: 800 },
  { key: '390x844', width: 390, height: 844 },
];

const THEMES: Theme[] = ['dark', 'light'];

/** 资源类型标签（与 ResourceTypeNav 一致）：hash、是否应有常驻 hint。 */
const TABS: Array<{ name: string; hash: string; hint?: string }> = [
  { name: '全部', hash: '#/' },
  { name: '规则', hash: '#/rules' },
  { name: 'TVBox', hash: '#/tvbox' },
  { name: '书源', hash: '#/booksources' },
  { name: 'OPML', hash: '#/opml' },
  { name: 'AI 模型', hash: '#/ai-models' },
  { name: '代理订阅', hash: '#/subscriptions', hint: '数据不足' },
  { name: '通用', hash: '#/generic' },
  { name: 'MCP', hash: '#/mcp' },
];

interface TileMetric {
  testid: string;
  top: number;
  left: number;
  height: number;
  scrollHeight: number;
  clientHeight: number;
  minHeight: string;
  label: string;
  labelBottom: number;
  valueBottom: number;
  hint: string;
  hintBottom: number | null;
  innerBottom: number;
}

async function measureTiles(page: Page): Promise<{
  tiles: TileMetric[];
  outerScroll: { scrollHeight: number; clientHeight: number; scrollY: number };
}> {
  return page.evaluate(() => {
    const bottomOf = (el: Element | null, fallback: number) =>
      el ? el.getBoundingClientRect().bottom : fallback;
    const tiles = Array.from(document.querySelectorAll<HTMLElement>('.sd-stat-tile')).map(
      (tile) => {
        const r = tile.getBoundingClientRect();
        const dt = tile.querySelector('dt');
        const dds = Array.from(tile.querySelectorAll('dd'));
        const hint = dds[1] ?? null;
        const cs = getComputedStyle(tile);
        const inset = Number.parseFloat(cs.paddingBottom) + Number.parseFloat(cs.borderBottomWidth);
        return {
          testid: tile.getAttribute('data-testid') ?? '',
          top: r.top,
          left: r.left,
          height: r.height,
          scrollHeight: tile.scrollHeight,
          clientHeight: tile.clientHeight,
          minHeight: cs.minHeight,
          label: dt?.textContent?.trim() ?? '',
          labelBottom: bottomOf(dt, r.top),
          valueBottom: bottomOf(dds[0] ?? null, r.top),
          hint: hint?.textContent?.trim() ?? '',
          hintBottom: hint ? bottomOf(hint, r.top) : null,
          innerBottom: r.bottom - inset,
        };
      },
    );
    return {
      tiles,
      outerScroll: {
        scrollHeight: document.documentElement.scrollHeight,
        clientHeight: document.documentElement.clientHeight,
        scrollY: window.scrollY,
      },
    };
  });
}

function expectHeightRange(label: string, heights: number[]): void {
  const min = Math.min(...heights);
  const max = Math.max(...heights);
  expect(max - min, `${label} 高度差 ${max.toFixed(2)}-${min.toFixed(2)}`).toBeLessThanOrEqual(1);
}

function expectEqualHeights(label: string, tiles: TileMetric[]): void {
  const detail = tiles.map((tile) => `${tile.testid}=${tile.height.toFixed(2)}`).join(', ');
  expectHeightRange(
    `${label}（${detail}）`,
    tiles.map((tile) => tile.height),
  );
}

/** 只兜底不裁剪：内容不溢出 tile，label/数值/hint 的底边都在内容盒内。 */
function expectNoClipping(label: string, tiles: TileMetric[]): void {
  for (const tile of tiles) {
    expect(
      tile.scrollHeight - tile.clientHeight,
      `${label} ${tile.testid} 纵向溢出`,
    ).toBeLessThanOrEqual(1);
    expect(tile.label, `${label} ${tile.testid} label 缺失`).not.toBe('');
    expect(tile.labelBottom, `${label} ${tile.testid} label 被裁`).toBeLessThanOrEqual(
      tile.innerBottom + 1,
    );
    expect(tile.valueBottom, `${label} ${tile.testid} 数值被裁`).toBeLessThanOrEqual(
      tile.innerBottom + 1,
    );
    if (tile.hint) {
      expect(tile.hintBottom, `${label} ${tile.testid} hint 被裁`).toBeLessThanOrEqual(
        tile.innerBottom + 1,
      );
    }
  }
}

/** 打开资源页标签并等到统计终态（无 加载中/不可用，订阅等「数据不足」出现）。 */
async function openTab(page: Page, tab: (typeof TABS)[number]): Promise<void> {
  await gotoHash(page, tab.hash);
  const grid = page.getByTestId('stat-grid');
  await expect(grid).toBeVisible();
  await expect(grid.locator('.sd-stat-tile')).toHaveCount(4);
  await expect(grid).not.toContainText('加载中');
  await expect(grid).not.toContainText('不可用');
  if (tab.hint) await expect(grid).toContainText(tab.hint);
  await page.evaluate(() => document.fonts.ready.then(() => true));
}

for (const viewport of VIEWPORTS) {
  for (const theme of THEMES) {
    test(`资源页 9 类标签统计卡等高 · ${viewport.key} · ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.addInitScript(themeInitScript(theme));
      await loginApi(page.request);
      const expectedMinHeight = viewport.width >= 720 ? '103px' : '87px';
      const allHeights: number[] = [];
      const hintHeights: number[] = [];
      const plainHeights: number[] = [];

      for (const tab of TABS) {
        await openTab(page, tab);
        const { tiles, outerScroll } = await measureTiles(page);
        expectEqualHeights(tab.name, tiles);
        expectNoClipping(tab.name, tiles);
        for (const tile of tiles) {
          expect(tile.minHeight, `${tab.name} ${tile.testid} min-height 生效`).toBe(
            expectedMinHeight,
          );
          allHeights.push(tile.height);
          (tile.hint ? hintHeights : plainHeights).push(tile.height);
        }
        // 网格形态保持不变：≥900 一行 4 列，<900 两行 2×2。
        const tops = new Set(tiles.map((tile) => Math.round(tile.top)));
        const lefts = new Set(tiles.map((tile) => Math.round(tile.left)));
        if (viewport.width >= 900) {
          expect(tops.size, `${tab.name} 应为 4 列`).toBe(1);
          expect(lefts.size, `${tab.name} 应有 4 个列位`).toBe(4);
        } else {
          expect(tops.size, `${tab.name} 应为 2×2`).toBe(2);
          expect(lefts.size, `${tab.name} 应有 2 个列位`).toBe(2);
        }
        // 统计卡不制造外层滚动。
        expect(outerScroll.scrollHeight, `${tab.name} 外层纵向溢出`).toBeLessThanOrEqual(
          outerScroll.clientHeight + 1,
        );
        expect(outerScroll.scrollY, `${tab.name} 外层滚动`).toBe(0);
      }

      // 跨标签（含图标/无图标、含 hint/无 hint）同一视口高度差 ≤1px。
      expectHeightRange('跨 9 类标签', allHeights);
      expect(hintHeights.length, '应至少有一张 hint 卡（代理订阅-节点）').toBeGreaterThan(0);
      expect(
        Math.max(...hintHeights) - Math.min(...plainHeights),
        'hint 卡与普通卡高度差',
      ).toBeLessThanOrEqual(1);
      expectHeightRange('无 hint 普通卡', plainHeights);
    });
  }
}

/** 其它 StatStrip 页面：等高、不裁剪；plain 变体只断言存在且不溢出。 */
const OTHER_PAGES: Array<{ name: string; hash: () => string; plain?: boolean }> = [
  { name: '聚合列表', hash: () => '#/aggregates' },
  { name: 'AI 聚合概览', hash: () => '#/aggregates?kind=ai' },
  { name: '日志流量', hash: () => '#/logs?tab=traffic' },
  { name: 'MCP 聚合详情', hash: () => `#/aggregates/mcp/${fixtures.mcp.aggregationId}` },
  { name: '设置-关于', hash: () => '#/settings?section=about', plain: true },
];

async function checkOtherPages(page: Page): Promise<void> {
  for (const entry of OTHER_PAGES) {
    await gotoHash(page, entry.hash());
    const grid = page.getByTestId('stat-grid');
    await expect(grid).toBeVisible();
    if (entry.plain) {
      await expect(grid.locator('.sd-stat-tile')).toHaveCount(0);
      await expect(grid).toContainText('版本');
      continue;
    }
    await expect(grid.locator('.sd-stat-tile')).toHaveCount(4);
    await expect(grid).not.toContainText('加载中');
    const { tiles } = await measureTiles(page);
    expectEqualHeights(entry.name, tiles);
    expectNoClipping(entry.name, tiles);
  }
}

for (const theme of THEMES) {
  test(`StatStrip 其它页面不裁剪 · 1440 · ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(themeInitScript(theme));
    await loginApi(page.request);
    await checkOtherPages(page);
  });
}

test('StatStrip 其它页面不裁剪 · 390 · dark', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(themeInitScript('dark'));
  await loginApi(page.request);
  await checkOtherPages(page);
});

test('资源页错误态：资源不可用 hint 可见、统计卡等高不裁剪 · 1440 · dark', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(themeInitScript('dark'));
  await loginApi(page.request);
  await page.route(/\/deck\/api\/v1\/resources(\?.*)?$/, (route) =>
    route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({
        error: {
          code: 'internal_error',
          message: 'R7 模拟资源接口失败',
          fieldErrors: [],
          requestId: 'r1-e2e',
        },
      }),
    }),
  );
  await gotoHash(page, '#/rules');
  const grid = page.getByTestId('stat-grid');
  await expect(grid).toBeVisible();
  await expect(grid.locator('.sd-stat-tile')).toHaveCount(4);
  await expect(grid).toContainText('资源不可用');
  const { tiles } = await measureTiles(page);
  expectEqualHeights('错误态', tiles);
  expectNoClipping('错误态', tiles);
});
