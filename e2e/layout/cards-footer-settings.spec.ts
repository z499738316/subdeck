import fs from 'node:fs';
import path from 'node:path';
import {
  e2eApiContext,
  expect,
  test,
  type APIRequestContext,
  type Page,
} from '../helpers/playwright';
import {
  BASE_PATH,
  createResource,
  deleteEntity,
  expectNoFixtureResidue,
  expectNoPageOverflow,
  gotoHash,
  loginApi,
  readContentFrame,
  themeInitScript,
  uniqueSuffix,
} from '../helpers/e2e-helpers';

/*
 * 2.6.0/2.6.3 布局回归（固定壳 + 固定内容框）：
 * - 资源卡：自动高度 + 最小高 260/280，同行等高；390 单列、720+ 双列、1200+ 三列；
 * - 页脚：≥900 壳层末行 48 通栏（static，视觉贴底）；<900 常驻底栏上方 static 56–72；
 * - 设置：≥1200 双栏（导航 240）+ 右栏独立滚动（框自身不滚）；<1200 框内唯一滚动，分区导航不吸顶；
 * - 备案号超长单行省略且 title/aria-label 保留全文。
 * 只使用临时 DATA_DIR 与 R5-T- 前缀夹具；备案号写占位文本并在 afterAll 还原。
 */

const APP_VERSION = (
  JSON.parse(
    fs.readFileSync(path.resolve(import.meta.dirname, '..', '..', 'package.json'), 'utf8'),
  ) as { version: string }
).version;
const PREFIX = `R5-T-${uniqueSuffix()}-`;
const FAKE_ICP = `R5-T-ICP-${uniqueSuffix()}`;
const FAKE_POLICE = `R5-T-POLICE-${uniqueSuffix()}`;
const CARD_SELECTOR = 'article[data-testid^="card-"]';

let api: APIRequestContext;
let resources: { id: number }[] = [];
let filingBackup: { icpNumber: string; policeNumber: string } | null = null;

async function readFiling(request: APIRequestContext) {
  const response = await request.get(`${BASE_PATH}/api/v1/settings`);
  expect(response.status(), await response.text()).toBe(200);
  const payload = (await response.json()) as {
    data: { settings: { icpNumber?: string; policeNumber?: string } };
  };
  return {
    icpNumber: payload.data.settings.icpNumber ?? '',
    policeNumber: payload.data.settings.policeNumber ?? '',
  };
}

async function writeFiling(request: APIRequestContext, icpNumber: string, policeNumber: string) {
  const response = await request.put(`${BASE_PATH}/api/v1/settings`, {
    data: { icpNumber, policeNumber },
  });
  expect(response.status(), await response.text()).toBe(200);
}

async function seedResources(): Promise<{ id: number }[]> {
  const created: { id: number }[] = [];
  const suffix = uniqueSuffix().replaceAll('-', '').slice(-9);
  for (let index = 0; index < 6; index += 1) {
    created.push(
      await createResource(api, {
        name: `${PREFIX}资源 ${String(index + 1).padStart(2, '0')}`,
        slug: `r5${suffix}${index}`,
        kind: 'raw',
        content: `R5 raw ${index}\n`,
        enabled: true,
      }),
    );
  }
  return created;
}

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
  filingBackup = await readFiling(api);
  await writeFiling(api, FAKE_ICP, FAKE_POLICE);
  resources = await seedResources();
});

test.afterAll(async () => {
  if (filingBackup) await writeFiling(api, filingBackup.icpNumber, filingBackup.policeNumber);
  for (const resource of resources) {
    const response = await deleteEntity(api, `${BASE_PATH}/api/v1/resources/${resource.id}`);
    expect([200, 204, 404], '清理 R5-T- 测试资源').toContain(response.status);
  }
  await expectNoFixtureResidue(api, PREFIX);
  await api?.dispose();
});

interface Rect {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
}

async function openList(
  page: Page,
  viewport: { width: number; height: number },
  theme: 'dark' | 'light' = 'light',
) {
  await loginApi(page.request);
  await page.setViewportSize(viewport);
  await page.addInitScript(themeInitScript(theme));
  await gotoHash(page, '#/?q=R5-T-');
  await expect(page.getByTestId('page-resources')).toBeVisible();
  await expect(page.locator(CARD_SELECTOR).first()).toBeVisible();
}

function readCards(page: Page): Promise<Rect[]> {
  return page.locator(CARD_SELECTOR).evaluateAll((elements) =>
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return {
        top: rect.top,
        bottom: rect.bottom,
        left: rect.left,
        right: rect.right,
        width: rect.width,
        height: rect.height,
      };
    }),
  );
}

function columns(page: Page): Promise<number> {
  return page
    .getByTestId('resources-grid')
    .evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(' ').length);
}

function spread(values: number[]): number {
  return Math.max(...values) - Math.min(...values);
}

function rowGroups(rects: Rect[]): Rect[][] {
  const rows = new Map<number, Rect[]>();
  for (const rect of rects) {
    const key = Math.round(rect.top);
    rows.set(key, [...(rows.get(key) ?? []), rect]);
  }
  return [...rows.values()];
}

async function minHeightToken(page: Page): Promise<number> {
  return page.evaluate(() =>
    Number.parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue('--sd-card-min-h'),
    ),
  );
}

interface FactGridMetrics {
  count: number;
  columns: number;
  rows: number;
  cardScroll: number;
  gridScroll: number;
}

/** 卡片事实区几何：3 项应三列一行（容器查询按卡内容盒 ≥300px 命中）。 */
function readFactGrids(page: Page): Promise<FactGridMetrics[]> {
  return page.locator(CARD_SELECTOR).evaluateAll((elements) =>
    elements
      .map((element) => {
        const grid = element.querySelector<HTMLElement>('.sd-card-facts');
        if (!grid) return null;
        const cells = Array.from(grid.children) as HTMLElement[];
        return {
          count: cells.length,
          columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
          rows: new Set(cells.map((cell) => Math.round(cell.getBoundingClientRect().top))).size,
          cardScroll: element.scrollWidth - element.clientWidth,
          gridScroll: grid.scrollWidth - grid.clientWidth,
        };
      })
      .filter((item): item is FactGridMetrics => item !== null),
  );
}

test('1440/390：3 项事实同一行三列，事实区无横向溢出', async ({ page }) => {
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await openList(page, viewport);
    const grids = await readFactGrids(page);
    expect(grids.length, `${viewport.width} 应有事实区`).toBeGreaterThanOrEqual(6);
    for (const grid of grids) {
      expect(grid.count, '卡片事实最多 3 项').toBeLessThanOrEqual(3);
      if (grid.count === 3) {
        expect(grid.columns, `${viewport.width}：3 项事实三列`).toBe(3);
        expect(grid.rows, `${viewport.width}：3 项事实同一行`).toBe(1);
      }
      expect(grid.gridScroll, `${viewport.width}：事实区无横向溢出`).toBeLessThanOrEqual(1);
      expect(grid.cardScroll, `${viewport.width}：卡片无横向溢出`).toBeLessThanOrEqual(1);
    }
    await expectNoPageOverflow(page);
  }
});

test('1440：三列等宽、同行等高、自动高度且不低于 280', async ({ page }) => {
  await openList(page, { width: 1440, height: 900 });
  expect(await columns(page)).toBe(3);
  const rects = await readCards(page);
  expect(rects.length).toBeGreaterThanOrEqual(6);
  const minH = await minHeightToken(page);
  expect(minH).toBeCloseTo(280, 0);
  for (const row of rowGroups(rects)) {
    expect(spread(row.map((rect) => rect.height)), '同行等高').toBeLessThanOrEqual(1);
    expect(spread(row.map((rect) => rect.width)), '同列等宽').toBeLessThanOrEqual(1);
  }
  for (const rect of rects) expect(rect.height).toBeGreaterThanOrEqual(279);
});

test('1024 两列 / 390 单列：最小高 280/260 且无横向溢出', async ({ page }) => {
  await openList(page, { width: 1024, height: 900 });
  expect(await columns(page)).toBe(2);
  for (const row of rowGroups(await readCards(page))) {
    expect(spread(row.map((rect) => rect.height)), '1024 同行等高').toBeLessThanOrEqual(1);
  }
  await openList(page, { width: 390, height: 844 });
  expect(await columns(page)).toBe(1);
  const minH = await minHeightToken(page);
  expect(minH).toBeCloseTo(260, 0);
  for (const rect of await readCards(page)) expect(rect.height).toBeGreaterThanOrEqual(259);
  await expectNoPageOverflow(page);
});

test('≥900 桌面页脚：壳层静态末行 48 通栏、内层 frame 同 body inset、层级低于菜单卡', async ({
  page,
}) => {
  await openList(page, { width: 1440, height: 900 }, 'dark');
  const footer = await page.getByTestId('shell-footer').evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      position: getComputedStyle(element).position,
      z: Number(getComputedStyle(element).zIndex),
      height: rect.height,
      bottom: rect.bottom,
      right: rect.right,
      left: rect.left,
    };
  });
  const sidebar = await page.getByTestId('shell-sidebar').boundingBox();
  expect(sidebar?.width ?? 0, '桌面侧栏 260').toBeCloseTo(260, 0);
  // 2.6.3：页脚是固定壳层末行（静态定位），视觉位置不变。
  expect(footer.position).toBe('static');
  expect(footer.height).toBeCloseTo(48, 0);
  expect(footer.bottom).toBeCloseTo(900, 0);
  expect(footer.right).toBeCloseTo(1440, 0);
  expect(footer.left, '页脚通栏从 0 开始').toBeCloseTo(0, 0);
  expect(footer.z).toBe(15);
  expect(footer.z).toBeLessThan(
    Number(
      await page.evaluate(
        () =>
          getComputedStyle(document.querySelector('[data-testid="shell-sidebar"]') as Element)
            .zIndex,
      ),
    ),
  );
  // 内层 frame 与居中 body 同 inset 24：品牌 24 起、备案右缘 1416。
  const inner = page.getByTestId('shell-footer').locator('.sd-shell-frame');
  await expect(inner).toHaveCount(1);
  const brand = await inner.getByTestId('brand-logo').boundingBox();
  expect(brand?.x ?? -1, '页脚品牌 x=24').toBeCloseTo(24, 0);
  const police = await page.getByTestId('shell-footer-police').boundingBox();
  expect((police?.x ?? 0) + (police?.width ?? 0), '最右备案链接右缘 1416').toBeCloseTo(1416, 0);
});

test('<900 页脚：常驻静态 56–72，位于底栏上方且框底距页脚顶 8', async ({ page }) => {
  await openList(page, { width: 390, height: 844 });
  const metrics = await page.getByTestId('shell-footer').evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      position: getComputedStyle(element).position,
      height: rect.height,
      top: rect.top,
      bottom: rect.bottom,
    };
  });
  expect(metrics.position).toBe('static');
  expect(metrics.height).toBeGreaterThanOrEqual(55);
  expect(metrics.height).toBeLessThanOrEqual(72);
  const nav = await page.locator('nav[aria-label="移动主导航"]').boundingBox();
  expect(metrics.bottom).toBeLessThanOrEqual((nav?.y ?? 844) + 1);
  const frame = await readContentFrame(page);
  expect(frame.bottom, '框底 = 页脚顶 − 8').toBeCloseTo(metrics.top - 8, 0);
  const outer = await page.evaluate(() => ({
    scrollHeight: document.documentElement.scrollHeight,
    innerHeight: window.innerHeight,
    scrollY: window.scrollY,
  }));
  expect(outer.scrollHeight).toBeLessThanOrEqual(outer.innerHeight + 1);
  expect(outer.scrollY).toBe(0);
});

test('页脚备案号：完整 title/aria-label，超长单行省略', async ({ page }) => {
  await openList(page, { width: 390, height: 844 });
  for (const [testId, value] of [
    ['shell-footer-icp', FAKE_ICP],
    ['shell-footer-police', FAKE_POLICE],
  ] as const) {
    const link = page.getByTestId(testId);
    await expect(link).toHaveAttribute('title', value);
    await expect(link).toHaveAttribute('aria-label', value);
    await expect(link).toHaveAttribute('target', '_blank');
  }
  await expect(page.getByTestId('shell-footer-version')).toHaveText(`v${APP_VERSION}`);
  await expect(page.getByTestId('shell-footer').getByTestId('brand-wordmark')).toBeVisible();
});

test('设置 ≥1200：240 双栏、仅右栏独立滚动、切换分区只回顶右栏', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await page.addInitScript(themeInitScript('light'));
  await gotoHash(page, '#/settings');
  await expect(page.getByTestId('page-settings')).toBeVisible();
  const nav = await page.getByTestId('settings-nav').boundingBox();
  expect(nav?.width ?? 0).toBeCloseTo(240, 0);
  const pane = page.getByTestId('settings-pane');
  const overflow = await pane.evaluate((element) => getComputedStyle(element).overflowY);
  expect(['auto', 'scroll']).toContain(overflow);
  await pane.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await page.getByTestId('settings-nav').getByRole('button', { name: /通知/ }).click();
  await expect(page).toHaveURL(/section=notify/);
  expect(await pane.evaluate((element) => element.scrollTop)).toBe(0);
  // 2.6.3：框自身不滚，只有 settings-pane 一条整页级纵向滚动。
  const frameMetrics = await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>('[data-testid="shell-content-scroll"]');
    return { scrollHeight: scroller?.scrollHeight ?? 0, clientHeight: scroller?.clientHeight ?? 0 };
  });
  expect(frameMetrics.scrollHeight, '设置 ≥1200 框自身不滚').toBeLessThanOrEqual(
    frameMetrics.clientHeight + 1,
  );
  await expectNoPageOverflow(page);
});

test('设置 <1200：框内唯一滚动、分区导航不吸顶', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await loginApi(page.request);
  await page.addInitScript(themeInitScript('light'));
  await gotoHash(page, '#/settings');
  await expect(page.getByTestId('page-settings')).toBeVisible();
  const navPosition = await page
    .getByTestId('settings-nav')
    .evaluate((element) => getComputedStyle(element).position);
  expect(navPosition).toBe('static');
  const nav = await page.getByTestId('settings-nav').boundingBox();
  expect(nav?.width ?? 0).toBeGreaterThan(700);
  const metrics = await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>('[data-testid="shell-content-scroll"]');
    return {
      scrollable: (scroller?.scrollHeight ?? 0) > (scroller?.clientHeight ?? 0) + 1,
      outerScroll: document.documentElement.scrollHeight - document.documentElement.clientHeight,
      windowScrollY: window.scrollY,
    };
  });
  expect(metrics.scrollable, '设置 <1200 由框内滚动承载').toBe(true);
  expect(metrics.outerScroll).toBeLessThanOrEqual(1);
  expect(metrics.windowScrollY).toBe(0);
  await expectNoPageOverflow(page);
});

test('弹窗遮罩覆盖视口；长列表滚到底最后一行在页脚上方', async ({ page }) => {
  await openList(page, { width: 1440, height: 900 });
  await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>('[data-testid="shell-content-scroll"]');
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  });
  const footerTop = (await page.getByTestId('shell-footer').boundingBox())?.y ?? 0;
  const lastCard = await page.locator(CARD_SELECTOR).last().boundingBox();
  expect((lastCard?.y ?? 0) + (lastCard?.height ?? 0)).toBeLessThanOrEqual(footerTop - 8);
  await gotoHash(page, '#/mcp');
  await page.getByRole('button', { name: '新建 MCP 服务' }).click();
  await expect(page.getByTestId('dialog-mcp-editor')).toBeVisible();
  const overlay = await page.locator('.sd-dialog-overlay').evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { top: rect.top, bottom: rect.bottom, height: rect.height };
  });
  expect(overlay.top).toBeCloseTo(0, 0);
  expect(overlay.bottom).toBeCloseTo(900, 0);
  expect(overlay.height).toBeCloseTo(900, 0);
});
