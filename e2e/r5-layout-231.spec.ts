import crypto from 'node:crypto';
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import {
  BASE_PATH,
  createResource,
  expectNoFixtureResidue,
  expectNoPageOverflow,
  gotoHash,
  loginApi,
  themeInitScript,
  uniqueSuffix,
} from './r1-helpers';

/*
 * 2.3.1 布局修复回归（01-requirements / 02-ui §1–§3）：
 * - 资源卡片：<720 1 列 / 720–1199 2 列 / ≥1200 3 列等宽；单一标准卡；1440×900 与
 *   1440×1024 首屏 6 张完整卡；390 首屏至少 1 张完整卡；长名称/路径截断 + title。
 * - 固定页脚：≥900 单行 40px 贴底并从侧栏右侧开始；<900 56px 位于底部导航上方；
 *   层级低于底栏/侧栏/顶栏，Dialog 遮罩覆盖页脚，内容底部留白 ≥12px。
 * - 设置页：≥1024 左菜单固定、右栏独立滚动、body 不滚；<1024 单列页面滚动 + sticky 菜单。
 * 只使用临时 DATA_DIR 与 R5-T- 前缀夹具；备案号写占位文本并在 afterAll 还原。
 */

const PREFIX = `R5-T-${uniqueSuffix()}-`;
const GROUP_A = `${PREFIX}A-`;
const GROUP_B = `${PREFIX}B-`;
const GROUP_C = `${PREFIX}C-`;
const LONG_NAME = `${GROUP_A}资源 A 超长名称-${'很长的资源名称'.repeat(4)}`;
const FAKE_ICP = `R5-T-ICP-${uniqueSuffix()}`;
const FAKE_POLICE = `R5-T-POLICE-${uniqueSuffix()}`;
const CARD_SELECTOR = 'article[data-testid^="card-"]';

let api: APIRequestContext;
let resources: { id: number }[] = [];
let filingBackup: { icpNumber: string; policeNumber: string } | null = null;

async function readFiling(request: APIRequestContext) {
  const response = await request.get(`${BASE_PATH}/api/settings`);
  expect(response.status(), await response.text()).toBe(200);
  const payload = (await response.json()) as {
    settings: { icpNumber?: string; policeNumber?: string };
  };
  return {
    icpNumber: payload.settings.icpNumber ?? '',
    policeNumber: payload.settings.policeNumber ?? '',
  };
}

async function writeFiling(
  request: APIRequestContext,
  icpNumber: string,
  policeNumber: string,
): Promise<void> {
  const response = await request.put(`${BASE_PATH}/api/settings`, {
    data: { icpNumber, policeNumber },
  });
  expect(response.status(), await response.text()).toBe(200);
}

async function seedFixtures(): Promise<{ id: number }[]> {
  const created: { id: number }[] = [];
  const suffix = uniqueSuffix().replaceAll('-', '').slice(-10);
  const variants: Record<string, unknown>[] = [
    {
      kind: 'rules',
      ruleType: 'proxy',
      behavior: 'classical',
      format: 'text',
      content: 'DOMAIN-SUFFIX,r5-example.com,PROXY\n',
      accessToken: crypto.randomBytes(16).toString('hex'),
    },
    { kind: 'tvbox_json', content: '{"sites":[],"lives":[]}' },
    {
      kind: 'ai_model',
      ai: {
        modelType: 'chat',
        model: 'r5-test-model',
        baseUrl: 'https://api.example.com/v1',
        auth: 'none',
        allowPrivate: true,
      },
    },
  ];
  const groups: { prefix: string; count: number }[] = [
    { prefix: GROUP_A, count: 3 },
    { prefix: GROUP_B, count: 6 },
    { prefix: GROUP_C, count: 20 },
  ];
  let index = 0;
  for (const group of groups) {
    for (let item = 0; item < group.count; item += 1) {
      const variant =
        group.prefix === GROUP_A ? variants[item] : { kind: 'raw', content: 'R5-T raw\n' };
      const name =
        group.prefix === GROUP_A && item === 0
          ? LONG_NAME
          : `${group.prefix}资源 ${group.prefix === GROUP_A ? 'A' : group.prefix === GROUP_B ? 'B' : 'C'} ${String(item + 1).padStart(2, '0')}`;
      created.push(
        await createResource(api, {
          name,
          slug: `r5${suffix}${index}`,
          enabled: true,
          ...variant,
        }),
      );
      index += 1;
    }
  }
  return created;
}

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await playwright.request.newContext({ baseURL });
  await loginApi(api);
  filingBackup = await readFiling(api);
  await writeFiling(api, FAKE_ICP, FAKE_POLICE);
  resources = await seedFixtures();
});

test.afterAll(async () => {
  if (filingBackup) {
    await writeFiling(api, filingBackup.icpNumber, filingBackup.policeNumber);
  }
  for (const resource of resources) {
    const response = await api.delete(`${BASE_PATH}/api/resources/${resource.id}`);
    expect([200, 204, 404], '清理 R5-T- 测试资源').toContain(response.status());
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

async function waitForCardsSettled(page: Page): Promise<void> {
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll<HTMLElement>('article[data-testid^="card-"]')).every(
      (element) => {
        const transform = getComputedStyle(element).transform;
        return transform === 'none' || transform === 'matrix(1, 0, 0, 1, 0, 0)';
      },
    ),
  );
}

async function openList(
  page: Page,
  viewport: { width: number; height: number },
  theme: 'dark' | 'light',
  query: string,
): Promise<void> {
  await loginApi(page.request);
  await page.setViewportSize(viewport);
  await page.addInitScript(themeInitScript(theme));
  await gotoHash(page, `#/?q=${encodeURIComponent(query)}`);
  await expect(page.getByTestId('page-resources')).toBeVisible();
}

async function expectCardCount(page: Page, count: number): Promise<void> {
  await expect(page.locator(CARD_SELECTOR)).toHaveCount(count);
  await waitForCardsSettled(page);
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

function gridColumns(page: Page): Promise<number> {
  return page
    .getByTestId('resources-grid')
    .evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(' ').length);
}

function spread(values: number[]): number {
  return Math.max(...values) - Math.min(...values);
}

function rowTops(rects: Rect[]): number[] {
  return [...new Set(rects.map((rect) => Math.round(rect.top)))].sort((a, b) => a - b);
}

async function footerRect(page: Page): Promise<Rect | null> {
  return page.getByTestId('shell-footer').evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      top: rect.top,
      bottom: rect.bottom,
      left: rect.left,
      right: rect.right,
      width: rect.width,
      height: rect.height,
    };
  });
}

// AC-01 桌面三档数量
async function expectThreeCardGrid(page: Page): Promise<void> {
  await openList(page, { width: 1440, height: 900 }, 'light', GROUP_A);
  await expectCardCount(page, 3);
  expect(await gridColumns(page), '≥1200 三列').toBe(3);
  const rects = await readCards(page);
  expect(spread(rects.map((rect) => rect.width)), '三张等宽').toBeLessThanOrEqual(1);
  expect(spread(rects.map((rect) => rect.top)), '三张同排').toBeLessThanOrEqual(1);
  const footer = await footerRect(page);
  for (const rect of rects) {
    expect(rect.height, '卡片最小高度 ≥200').toBeGreaterThanOrEqual(199.5);
    expect(rect.height, '卡片高度 ≤234').toBeLessThanOrEqual(234.5);
    expect(rect.bottom, '3 张完整卡距页脚 ≥8px').toBeLessThanOrEqual((footer?.top ?? 0) - 8);
  }

  // 单一标准卡：不同 kind 的背景/边框/圆角/内边距完全一致。
  const anatomy = await page.locator(CARD_SELECTOR).evaluateAll((elements) =>
    elements.map((element) => {
      const style = getComputedStyle(element);
      return {
        background: style.backgroundColor,
        borderColor: style.borderTopColor,
        radius: style.borderTopLeftRadius,
        padding: style.paddingTop,
        display: style.display,
      };
    }),
  );
  expect(new Set(anatomy.map((item) => JSON.stringify(item))).size, '统一标准卡').toBe(1);
  await expect(page.locator('article p.line-clamp-2')).toHaveCount(3);
  await expect(page.locator('[data-testid^="card-actions-"]')).toHaveCount(3);

  // 超长名称单行截断并保留完整 title。
  const longName = page.getByTitle(LONG_NAME).first();
  await expect(longName).toHaveAttribute('title', LONG_NAME);
  const truncation = await longName.evaluate((element) => ({
    whiteSpace: getComputedStyle(element).whiteSpace,
    scrollWidth: element.scrollWidth,
    clientWidth: element.clientWidth,
  }));
  expect(truncation.whiteSpace, '名称单行').toBe('nowrap');
  expect(truncation.scrollWidth, '长名称被截断而非撑破').toBeGreaterThan(
    truncation.clientWidth + 1,
  );
}

async function expectSixCardGrid(page: Page, footerTop: number): Promise<void> {
  // 6 张：两整行 3+3，第二行距页脚 ≥8px，短页不产生页面滚动。
  await openList(page, { width: 1440, height: 900 }, 'light', GROUP_B);
  await expectCardCount(page, 6);
  const rects = await readCards(page);
  const rows = rowTops(rects);
  expect(rows, '两整行').toHaveLength(2);
  expect(rects.filter((rect) => Math.round(rect.top) === rows[0])).toHaveLength(3);
  expect(rects.filter((rect) => Math.round(rect.top) === rows[1])).toHaveLength(3);
  expect(spread(rects.map((rect) => rect.width)), '六张等宽').toBeLessThanOrEqual(1);
  expect(spread(rects.map((rect) => rect.height)), '同型卡等高').toBeLessThanOrEqual(1);
  const secondRowBottom = Math.max(
    ...rects.filter((rect) => Math.round(rect.top) === rows[1]).map((rect) => rect.bottom),
  );
  expect(secondRowBottom, '第 2 行距页脚 ≥8px').toBeLessThanOrEqual(footerTop - 8);
  const shortPage = await page.evaluate(() => ({
    scrollHeight: document.documentElement.scrollHeight,
    innerHeight: window.innerHeight,
  }));
  expect(shortPage.scrollHeight, '6 张卡短页不产生整页滚动').toBeLessThanOrEqual(
    shortPage.innerHeight + 1,
  );
}

async function expectTwentyCardGrid(page: Page): Promise<void> {
  // 20 张：保持三列等宽，长页可滚动且无横向溢出。
  await openList(page, { width: 1440, height: 900 }, 'light', GROUP_C);
  await expectCardCount(page, 20);
  expect(await gridColumns(page), '20 张仍三列').toBe(3);
  const rects = await readCards(page);
  expect(spread(rects.map((rect) => rect.width)), '20 张等宽').toBeLessThanOrEqual(1);
  for (const rect of rects) expect(rect.height).toBeGreaterThanOrEqual(199.5);
  const tallPage = await page.evaluate(() => ({
    scrollHeight: document.documentElement.scrollHeight,
    innerHeight: window.innerHeight,
  }));
  expect(tallPage.scrollHeight, '20 张卡为长页').toBeGreaterThan(tallPage.innerHeight + 1);
  await expectNoPageOverflow(page);
}

test('1440×900：3/6/20 张卡三列等宽、标准卡结构与最小高度', async ({ page }) => {
  await expectThreeCardGrid(page);
  const footer = await footerRect(page);
  await expectSixCardGrid(page, footer?.top ?? 0);
  await expectTwentyCardGrid(page);
});

test('1440×1024：首屏 6 张完整卡且页脚贴底', async ({ page }) => {
  await openList(page, { width: 1440, height: 1024 }, 'light', GROUP_B);
  await expectCardCount(page, 6);
  const rects = await readCards(page);
  const footer = await footerRect(page);
  expect(footer?.bottom ?? 0, '页脚贴视口底').toBeCloseTo(1024, 0);
  for (const rect of rects) {
    expect(rect.bottom, '6 张完整卡距页脚 ≥8px').toBeLessThanOrEqual((footer?.top ?? 0) - 8);
    expect(rect.height).toBeGreaterThanOrEqual(199.5);
  }
});

// AC-01 响应式列数与 390 首屏
test('1024/800/390：2/2/1 列等宽、最小高度与 390 首屏完整卡', async ({ page }) => {
  await openList(page, { width: 1024, height: 768 }, 'light', GROUP_B);
  await expectCardCount(page, 6);
  expect(await gridColumns(page), '1024 两列').toBe(2);
  let rects = await readCards(page);
  expect(spread(rects.map((rect) => rect.width)), '1024 两列等宽').toBeLessThanOrEqual(1);
  expect(rowTops(rects), '1024 三行').toHaveLength(3);
  for (const rect of rects) expect(rect.height).toBeGreaterThanOrEqual(199.5);
  await expectNoPageOverflow(page);

  await openList(page, { width: 800, height: 900 }, 'light', GROUP_A);
  await expectCardCount(page, 3);
  expect(await gridColumns(page), '800 两列').toBe(2);
  rects = await readCards(page);
  expect(spread(rects.map((rect) => rect.width)), '800 两列等宽').toBeLessThanOrEqual(1);
  expect(rowTops(rects), '800 两行（2+1）').toHaveLength(2);
  for (const rect of rects) expect(rect.height).toBeGreaterThanOrEqual(199.5);
  await expectNoPageOverflow(page);

  await openList(page, { width: 390, height: 844 }, 'light', GROUP_A);
  await expectCardCount(page, 3);
  expect(await gridColumns(page), '390 单列').toBe(1);
  rects = await readCards(page);
  expect(spread(rects.map((rect) => rect.width)), '390 单列等宽').toBeLessThanOrEqual(1);
  for (const rect of rects) expect(rect.height).toBeGreaterThanOrEqual(179.5);
  const footer = await footerRect(page);
  const fullyVisible = rects.filter((rect) => rect.bottom <= (footer?.top ?? 0) - 8);
  expect(fullyVisible.length, '390 首屏 1 张完整卡').toBe(1);
  await expectNoPageOverflow(page);
});

// AC-02 桌面固定页脚
test('1440 固定页脚：40px 单行贴底、从侧栏右侧开始、六项可见', async ({ page }) => {
  await openList(page, { width: 1440, height: 900 }, 'light', GROUP_A);
  const footer = await footerRect(page);
  expect(footer?.height ?? 0, '≥900 页脚单行 40px').toBeCloseTo(40, 0);
  expect(footer?.bottom ?? 0, '页脚贴视口底').toBeCloseTo(900, 0);
  expect(footer?.right ?? 0, '页脚延伸到右边缘').toBeCloseTo(1440, 0);

  const aside = await page.locator('aside').first().boundingBox();
  expect(footer?.left ?? 0, '页脚从侧栏右侧开始').toBeCloseTo(
    (aside?.x ?? 0) + (aside?.width ?? -1),
    0,
  );
  expect(aside?.height ?? 0, '侧栏全高').toBeGreaterThanOrEqual(900 - 1);

  const layers = await page.evaluate(() => {
    const footerElement = document.querySelector('[data-testid="shell-footer"]');
    const asideElement = document.querySelector('aside');
    const topbar = document.querySelector('.sticky.top-0');
    return {
      footer: Number(getComputedStyle(footerElement as Element).zIndex),
      aside: Number(getComputedStyle(asideElement as Element).zIndex),
      topbar: topbar ? Number(getComputedStyle(topbar).zIndex) : Number.NaN,
    };
  });
  expect(layers.footer, '页脚 z=15').toBe(15);
  expect(layers.footer, '页脚低于侧栏').toBeLessThan(layers.aside);
  expect(layers.aside, '侧栏低于顶栏').toBeLessThan(layers.topbar);

  await expectFooterItemsInside(page, 1440, [
    '订阅控制台',
    'Sub-Deck',
    'v2.3.1',
    FAKE_ICP,
    FAKE_POLICE,
    '本地部署 · 数据仅在服务器留存',
  ]);
  const innerHeight = await page
    .getByTestId('shell-footer')
    .evaluate(
      (element) => (element.firstElementChild as HTMLElement).getBoundingClientRect().height,
    );
  expect(innerHeight, '单行页脚内层高度 ≤44').toBeLessThanOrEqual(44);

  const shortPage = await page.evaluate(() => ({
    scrollHeight: document.documentElement.scrollHeight,
    innerHeight: window.innerHeight,
  }));
  expect(shortPage.scrollHeight, '短页不产生整页滚动').toBeLessThanOrEqual(
    shortPage.innerHeight + 1,
  );
});

async function expectFooterRows(page: Page, labels: string[]): Promise<void> {
  const tops: number[] = [];
  for (const label of labels) {
    const box = await page
      .getByTestId('shell-footer')
      .getByText(label, { exact: true })
      .boundingBox();
    tops.push(box?.y ?? 0);
  }
  for (let index = 1; index < 4; index += 1) {
    expect(Math.abs(tops[index] - tops[0]), `${labels[index]} 在第一行`).toBeLessThan(8);
  }
  expect(tops[4] - tops[0], '备案链接在第二行').toBeGreaterThanOrEqual(7);
  expect(Math.abs(tops[5] - tops[4]), '两条备案链接同排').toBeLessThan(8);
}

async function expectFooterItemsInside(page: Page, width: number, labels: string[]): Promise<void> {
  const footerBox = await page.getByTestId('shell-footer').boundingBox();
  for (const label of labels) {
    const item = page.getByTestId('shell-footer').getByText(label, { exact: true });
    await expect(item, `${width} 页脚项 ${label} 可见`).toBeVisible();
    const box = await item.boundingBox();
    expect(box?.y ?? 0, `${width} ${label} 在页脚内`).toBeGreaterThanOrEqual(
      (footerBox?.y ?? 0) - 0.5,
    );
    expect((box?.y ?? 0) + (box?.height ?? 0), `${width} ${label} 不越界`).toBeLessThanOrEqual(
      (footerBox?.y ?? 0) + (footerBox?.height ?? 0) + 0.5,
    );
  }
}

// AC-02 移动固定页脚
test('390/800 固定页脚：两行 56px 位于底部导航上方、六项不越界', async ({ page }) => {
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 800, height: 900 },
  ]) {
    await openList(page, viewport, 'light', GROUP_A);
    const footer = await footerRect(page);
    const nav = await page.getByRole('navigation', { name: '移动主导航' }).boundingBox();
    expect(nav, '底部导航可见').toBeTruthy();
    expect(footer?.bottom ?? 0, `${viewport.width} 页脚位于底栏上方`).toBeCloseTo(
      viewport.height - 60,
      0,
    );
    expect(footer?.height ?? 0, `${viewport.width} 页脚高度 52–72`).toBeGreaterThanOrEqual(52);
    expect(footer?.height ?? 0, `${viewport.width} 页脚高度 ≤72`).toBeLessThanOrEqual(72);
    expect(nav?.y ?? 0, '页脚不压底栏（重叠 0）').toBeGreaterThanOrEqual((footer?.bottom ?? 0) - 1);
    expect(footer?.left ?? 0, '移动页脚占满宽度').toBeCloseTo(0, 0);
    expect(footer?.right ?? 0).toBeCloseTo(viewport.width, 0);

    await expectFooterItemsInside(page, viewport.width, [
      '订阅控制台',
      'Sub-Deck',
      'v2.3.1',
      FAKE_ICP,
      FAKE_POLICE,
      '本地部署 · 数据仅在服务器留存',
    ]);
    await expectFooterRows(page, [
      '订阅控制台',
      'Sub-Deck',
      'v2.3.1',
      '本地部署 · 数据仅在服务器留存',
      FAKE_ICP,
      FAKE_POLICE,
    ]);
    const layers = await page.evaluate(() => ({
      footer: Number(
        getComputedStyle(document.querySelector('[data-testid="shell-footer"]') as Element).zIndex,
      ),
      nav: Number(
        getComputedStyle(document.querySelector('nav[aria-label="移动主导航"]') as Element).zIndex,
      ),
    }));
    expect(layers.footer, '页脚低于底栏').toBeLessThan(layers.nav);
    await expectNoPageOverflow(page);
  }
});

test('1440 长页滚到底：页脚仍固定、内容底部留白 ≥12px、点击不被遮挡', async ({ page }) => {
  await openList(page, { width: 1440, height: 900 }, 'light', GROUP_C);
  await expectCardCount(page, 20);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect
    .poll(() => page.evaluate(() => window.scrollY), { timeout: 5_000 })
    .toBeGreaterThan(0);
  const footer = await footerRect(page);
  expect(footer?.bottom ?? 0, '滚到底页脚仍贴视口底').toBeCloseTo(900, 0);
  const lastCard = await page.locator(CARD_SELECTOR).last().boundingBox();
  expect(
    (lastCard?.y ?? 0) + (lastCard?.height ?? 0),
    '最后一张卡距页脚上沿 ≥12px',
  ).toBeLessThanOrEqual((footer?.top ?? 0) - 12 + 0.5);
  const hit = await page.evaluate(() => {
    const footerElement = document.querySelector('[data-testid="shell-footer"]') as HTMLElement;
    const rect = footerElement.getBoundingClientRect();
    const element = document.elementFromPoint(rect.left + rect.width / 2, rect.top + 4);
    return Boolean(element && footerElement.contains(element));
  });
  expect(hit, '页脚区域可命中自身').toBe(true);
});

// AC-02 层级与对话框
test('390 通知渠道 Dialog：遮罩覆盖页脚、锁定背景滚动、Esc 关闭', async ({ page }) => {
  await loginApi(page.request);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(themeInitScript('light'));
  await gotoHash(page, '#/settings?section=notify');
  await expect(page.getByTestId('settings-pane')).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 220));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);

  await page.getByTestId('action-add-channel').click();
  await expect(page.getByTestId('dialog-channel')).toBeVisible();

  const layers = await page.evaluate(() => {
    const footer = document.querySelector('[data-testid="shell-footer"]') as HTMLElement;
    const overlay = document.querySelector('.sd-dialog-overlay') as HTMLElement;
    const footerRect = footer.getBoundingClientRect();
    const hit = document.elementFromPoint(
      footerRect.left + footerRect.width / 2,
      footerRect.top + 4,
    );
    return {
      footerZ: Number(getComputedStyle(footer).zIndex),
      overlayZ: Number(getComputedStyle(overlay).zIndex),
      // 窄屏 Dialog 内容全屏显示，页脚位置可能命中内容而非遮罩；两者都在遮罩层级之上。
      overlayCoversFooter: Boolean(
        hit?.closest('.sd-dialog-overlay, [data-testid="dialog-channel"]'),
      ),
    };
  });
  expect(layers.overlayZ, '遮罩 z=40').toBe(40);
  expect(layers.footerZ, '页脚 z=15 低于遮罩').toBeLessThan(layers.overlayZ);
  expect(layers.overlayCoversFooter, 'Dialog 遮罩覆盖页脚').toBe(true);

  const before = await page.evaluate(() => window.scrollY);
  await page.mouse.move(195, 400);
  await page.mouse.wheel(0, 300);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(before);

  await page.keyboard.press('Escape');
  await expect(page.getByTestId('dialog-channel')).toBeHidden();
});

test('1440 卡片菜单不被页脚裁切，390 底栏链接可键盘进入设置', async ({ page }) => {
  await openList(page, { width: 1440, height: 900 }, 'light', GROUP_A);
  const first = resources[0];
  await page.getByTestId(`action-more-resource-${first.id}`).click();
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  const menuBox = await menu.boundingBox();
  expect(menuBox, '菜单可量测').toBeTruthy();
  expect((menuBox?.y ?? 0) + (menuBox?.height ?? 0), '菜单不被裁切').toBeLessThanOrEqual(901);
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();

  await page.setViewportSize({ width: 390, height: 844 });
  const settingsLink = page
    .getByRole('navigation', { name: '移动主导航' })
    .getByRole('link', { name: '设置' });
  await settingsLink.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('page-settings')).toBeVisible();
  await expect(page).toHaveURL(/\/settings/);
});

// AC-03 设置页 ≥1024 双栏滚动
async function openDesktopSettings(
  page: Page,
  viewport: { width: number; height: number },
): Promise<Locator> {
  await loginApi(page.request);
  await page.setViewportSize(viewport);
  await page.addInitScript(themeInitScript('light'));
  await gotoHash(page, '#/settings');
  const pane = page.getByTestId('settings-pane');
  await expect(pane).toBeVisible();
  return pane;
}

async function expectDesktopPaneScroll(
  page: Page,
  pane: Locator,
  viewport: { width: number; height: number },
): Promise<void> {
  const pageMetrics = await page.evaluate(() => ({
    scrollHeight: document.documentElement.scrollHeight,
    innerHeight: window.innerHeight,
    scrollY: window.scrollY,
  }));
  expect(pageMetrics.scrollHeight, `${viewport.width} body 不产生整页滚动`).toBeLessThanOrEqual(
    pageMetrics.innerHeight + 1,
  );
  expect(pageMetrics.scrollY, `${viewport.width} 初始窗口位置`).toBe(0);

  const paneMetrics = await pane.evaluate((element) => ({
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
    overflowY: getComputedStyle(element).overflowY,
    gutter: getComputedStyle(element).scrollbarGutter,
    overscroll: getComputedStyle(element).overscrollBehaviorY,
  }));
  expect(paneMetrics.scrollHeight, `${viewport.width} 服务分区可滚动`).toBeGreaterThan(
    paneMetrics.clientHeight + 1,
  );
  expect(paneMetrics.overflowY, `${viewport.width} 右栏独立滚动`).toBe('auto');
  expect(paneMetrics.overscroll, `${viewport.width} 滚动不传递给页面`).toBe('contain');
  expect(paneMetrics.gutter, `${viewport.width} 滚动条槽位稳定`).toBe('stable');

  const nav = page.getByTestId('settings-nav');
  const navRectBefore = await nav.boundingBox();
  const box = await pane.boundingBox();
  await page.mouse.move((box?.x ?? 0) + (box?.width ?? 0) / 2, (box?.y ?? 0) + 200);
  await page.mouse.wheel(0, 500);
  await expect.poll(() => pane.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.scrollY), '滚轮只滚右栏').toBe(0);
  const navRectAfter = await nav.boundingBox();
  expect(navRectAfter?.y ?? -1, '左菜单位置不动').toBeCloseTo(navRectBefore?.y ?? -2, 0);
}

async function expectDesktopPaneSectionSwitch(
  page: Page,
  pane: Locator,
  viewport: { width: number; height: number },
): Promise<void> {
  const nav = page.getByTestId('settings-nav');
  await nav.getByRole('button', { name: /06 关于/ }).click();
  await expect(page.getByTestId('section-about')).toBeVisible();
  await expect.poll(() => pane.evaluate((element) => element.scrollTop)).toBe(0);
  expect(await page.evaluate(() => window.scrollY), '切换分区窗口位置不变').toBe(0);
  await expect(nav.getByRole('button', { name: /06 关于/ })).toHaveAttribute(
    'aria-current',
    'page',
  );

  // 保存按钮在右栏滚到底时不被固定页脚遮挡。
  await nav.getByRole('button', { name: /01 服务与集成/ }).click();
  await expect(page.getByTestId('action-save-retention')).toBeVisible();
  await pane.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  const saveButton = await page.getByTestId('action-save-retention').boundingBox();
  const footer = await footerRect(page);
  expect(
    (saveButton?.y ?? 0) + (saveButton?.height ?? 0),
    `${viewport.width} 保存按钮不被页脚遮挡`,
  ).toBeLessThanOrEqual((footer?.top ?? 0) - 4);
  await expectNoPageOverflow(page);
}

test('设置页 1024/1440：body 不滚、左菜单固定、右栏独立滚动并切换回顶', async ({ page }) => {
  for (const viewport of [
    { width: 1024, height: 768 },
    { width: 1440, height: 900 },
  ]) {
    const pane = await openDesktopSettings(page, viewport);
    await expectDesktopPaneScroll(page, pane, viewport);
    await expectDesktopPaneSectionSwitch(page, pane, viewport);
  }
});

// AC-03 设置页 <1024 单列滚动
test('设置页 800/390：单列页面滚动、菜单 sticky、无横向溢出', async ({ page }) => {
  for (const viewport of [
    { width: 800, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await loginApi(page.request);
    await page.setViewportSize(viewport);
    await page.addInitScript(themeInitScript('light'));
    await gotoHash(page, '#/settings');
    const pane = page.getByTestId('settings-pane');
    await expect(pane).toBeVisible();

    const paneOverflow = await pane.evaluate((element) => getComputedStyle(element).overflowY);
    expect(paneOverflow, `${viewport.width} 窄屏右栏不独立滚动`).not.toBe('auto');

    const scrollable = await page.evaluate(() => ({
      scrollHeight: document.documentElement.scrollHeight,
      innerHeight: window.innerHeight,
    }));
    expect(scrollable.scrollHeight, `${viewport.width} 整页可滚动`).toBeGreaterThan(
      scrollable.innerHeight + 1,
    );
    await page.evaluate(() => window.scrollTo(0, 260));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(200);
    const nav = await page.getByTestId('settings-nav').boundingBox();
    expect(nav?.y ?? -1, `${viewport.width} 菜单 sticky 在顶栏下方`).toBeCloseTo(52, 0);
    expect(await page.evaluate(() => window.scrollY), 'sticky 不劫持窗口滚动').toBeGreaterThan(200);

    const footer = await footerRect(page);
    expect(footer?.bottom ?? 0, `${viewport.width} 页脚固定`).toBeCloseTo(viewport.height - 60, 0);
    await expectNoPageOverflow(page);
  }
});

// 深色 token 与键盘可达
test('深色 1440：布局 token 深色值不变、卡片无硬编码颜色、键盘可进入编辑器', async ({ page }) => {
  await openList(page, { width: 1440, height: 900 }, 'dark', GROUP_A);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  const tokens = await page.evaluate(() => {
    const style = getComputedStyle(document.documentElement);
    return {
      bg: style.getPropertyValue('--color-bg').trim(),
      surface: style.getPropertyValue('--color-surface').trim(),
      footerZ: style.getPropertyValue('--z-footer').trim(),
      cardBg: getComputedStyle(document.querySelector('article[data-testid^="card-"]') as Element)
        .backgroundColor,
    };
  });
  expect(tokens.bg, '深色 --color-bg 不变').toBe('#0e1013');
  expect(tokens.surface, '深色 --color-surface 不变').toBe('#15181c');
  expect(tokens.footerZ, '页脚层级 token').toBe('15');
  expect(tokens.cardBg, '卡片背景来自 surface token').toBe('rgb(21, 24, 28)');
  await expectNoPageOverflow(page);

  const first = resources[0];
  await page.getByTestId(`action-edit-resource-${first.id}`).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('page-editor')).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`#/r/${first.id}$`));
});
