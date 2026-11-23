import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import {
  BASE_PATH,
  createAggregate,
  createResource,
  expectNoFixtureResidue,
  expectNoPageOverflow,
  gotoHash,
  loginApi,
  themeInitScript,
  uniqueSuffix,
} from '../helpers/e2e-helpers';

/*
 * 2.3.1 布局修复回归（01-requirements / 02-ui §1–§3）：
 * - 资源卡片：<720 1 列 / 720–1199 2 列 / ≥1200 3 列等宽；单一标准卡；1440×900 与
 *   1440×1024 首屏 6 张完整卡；390 首屏至少 1 张完整卡；长名称/路径截断 + title。
 * - 固定页脚：≥900 单行 40px 贴底并从侧栏右侧开始；<900 56px 位于底部导航上方；
 *   层级低于底栏/侧栏/顶栏，Dialog 遮罩覆盖页脚，内容底部留白 ≥12px。
 * - 设置页：≥1024 左菜单固定、右栏独立滚动、body 不滚；<1024 单列页面滚动 + sticky 菜单。
 * 只使用临时 DATA_DIR 与 R5-T- 前缀夹具；备案号写占位文本并在 afterAll 还原。
 */

// 当前应用版本以根 package.json 为唯一来源，不在用例中写死。
const APP_VERSION = (
  JSON.parse(
    fs.readFileSync(path.resolve(import.meta.dirname, '..', '..', 'package.json'), 'utf8'),
  ) as {
    version: string;
  }
).version;
const PREFIX = `R5-T-${uniqueSuffix()}-`;
const GROUP_A = `${PREFIX}A-`;
const GROUP_B = `${PREFIX}B-`;
const GROUP_C = `${PREFIX}C-`;
const LONG_NAME = `${GROUP_A}资源 A 超长名称-${'很长的资源名称'.repeat(4)}`;
const FAKE_ICP = `R5-T-ICP-${uniqueSuffix()}`;
const FAKE_POLICE = `R5-T-POLICE-${uniqueSuffix()}`;
const CARD_SELECTOR = 'article[data-testid^="card-"]';

/*
 * 页脚备案号两态夹具（全部虚构，含 R5-T- 唯一前缀）：
 * - regular：≤24 字符、中文/全角 ≤8，合计渲染宽 ≤340px（当前生产形态），必须完整显示。
 * - mixed24：ICP 恰好 24 字符的混合值，仍属常规值，必须完整显示。
 * - cjk64 / ascii64：服务端上限 64 字符，必须每条单行省略且 title/aria-label 保留全文。
 */
const REGULAR_FILING = {
  icp: 'R5-T-渝ICP备00000000号-1',
  police: 'R5-T-渝公网安备00000000',
};
const MIXED24_FILING = {
  icp: 'R5-T-渝ICP备00000000000号-1',
  police: 'R5-T-渝公网安备0000000000',
};
const CJK64_FILING = { icp: '备'.repeat(64), police: '备'.repeat(64) };
const ASCII64_FILING = { icp: 'A'.repeat(64), police: 'A'.repeat(64) };
const FILING_MATRIX = [
  { key: 'regular', ...REGULAR_FILING, truncated: false },
  { key: 'mixed24', ...MIXED24_FILING, truncated: false },
  { key: 'cjk64', ...CJK64_FILING, truncated: true },
  { key: 'ascii64', ...ASCII64_FILING, truncated: true },
] as const;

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

/** 2.4.0 卡片固定高度来自 `--sd-card-h`：≥720 240、<720 232。 */
async function cardHeightToken(page: Page): Promise<number> {
  return page.evaluate(() => {
    const value = getComputedStyle(document.documentElement).getPropertyValue('--sd-card-h');
    return Number.parseFloat(value);
  });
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

/** 写入备案号用例后恢复为文件级占位值，保证后续用例继续使用 FAKE_ICP/FAKE_POLICE。 */
async function restoreFiling(): Promise<void> {
  await writeFiling(api, FAKE_ICP, FAKE_POLICE);
}

/**
 * 每次带唯一查询参数导航，强制整页加载。
 * 只改 hash 属于同文档导航，不会重新拉取 `/api/auth/me`（备案号/版本会读到旧值）。
 */
async function gotoFresh(page: Page, hash: string, nonce: string): Promise<void> {
  const normalized = hash.startsWith('#') ? hash : `#${hash}`;
  await page.goto(`${BASE_PATH}/?e2e=${encodeURIComponent(nonce)}${normalized}`);
}

interface FilingLinkMetrics {
  text: string;
  title: string;
  ariaLabel: string;
  target: string;
  rel: string;
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
  scrollWidth: number;
  clientWidth: number;
  whiteSpace: string;
  textOverflow: string;
  overflow: string;
  hit: boolean;
}

function readFilingLink(page: Page, testId: string): Promise<FilingLinkMetrics> {
  return page.getByTestId(testId).evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const center = document.elementFromPoint(
      rect.left + rect.width / 2,
      rect.top + rect.height / 2,
    );
    return {
      text: element.textContent ?? '',
      title: element.getAttribute('title') ?? '',
      ariaLabel: element.getAttribute('aria-label') ?? '',
      target: element.getAttribute('target') ?? '',
      rel: element.getAttribute('rel') ?? '',
      top: rect.top,
      bottom: rect.bottom,
      left: rect.left,
      right: rect.right,
      width: rect.width,
      height: rect.height,
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
      whiteSpace: style.whiteSpace,
      textOverflow: style.textOverflow,
      overflow: style.overflow,
      hit: Boolean(center && (center === element || element.contains(center))),
    };
  });
}

function textFitsInside(page: Page, label: string): Promise<boolean> {
  return page
    .getByTestId('shell-footer')
    .getByText(label, { exact: true })
    .evaluate((element) => element.scrollWidth <= element.clientWidth + 1);
}

interface SaveBarSample {
  t: number;
  top: number;
  bottom: number;
  footerTop: number | null;
  footerBottom: number | null;
  navTop: number | null;
  /** 按钮中心命中保存条（含按钮本身）——证明未被页脚/底栏遮挡。 */
  hit: boolean | null;
  /** 按钮中心精确命中按钮本身；仅按钮启用时有意义（禁用态 pointer-events: none）。 */
  hitButton: boolean | null;
  disabled: boolean;
  zIndex: string;
  innerHeight: number;
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 两个矩形（视口坐标）的相交面积。 */
function overlapArea(a: Box, b: Box): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return Math.max(0, width) * Math.max(0, height);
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
  const fixedHeight = await cardHeightToken(page);
  expect(fixedHeight, '≥720 卡片固定高度 240').toBeCloseTo(240, 1);
  for (const rect of rects) {
    expect(rect.height, '卡片固定高度 = --sd-card-h').toBeCloseTo(fixedHeight, 1);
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
  await expect(page.locator('article .sd-card-desc')).toHaveCount(3);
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
  // 6 张固定 240：两整行 3+3；首行完整可见，第二行顶部露出 ≥8px（AC-H3 P1），
  // 第二行底部可延伸到页脚下方，页面纵向滚动不算失败。
  await openList(page, { width: 1440, height: 900 }, 'light', GROUP_B);
  await expectCardCount(page, 6);
  const rects = await readCards(page);
  const rows = rowTops(rects);
  expect(rows, '两整行').toHaveLength(2);
  expect(rects.filter((rect) => Math.round(rect.top) === rows[0])).toHaveLength(3);
  expect(rects.filter((rect) => Math.round(rect.top) === rows[1])).toHaveLength(3);
  expect(spread(rects.map((rect) => rect.width)), '六张等宽').toBeLessThanOrEqual(1);
  expect(spread(rects.map((rect) => rect.height)), '同型卡等高').toBeLessThanOrEqual(1);
  const fixedHeight = await cardHeightToken(page);
  for (const rect of rects)
    expect(rect.height, '固定高度 = --sd-card-h').toBeCloseTo(fixedHeight, 1);
  const firstRowBottom = Math.max(
    ...rects.filter((rect) => Math.round(rect.top) === rows[0]).map((rect) => rect.bottom),
  );
  expect(firstRowBottom, '首行 3 张完整可见').toBeLessThanOrEqual(footerTop - 8);
  const secondRowTop = Math.min(
    ...rects.filter((rect) => Math.round(rect.top) === rows[1]).map((rect) => rect.top),
  );
  expect(footerTop - secondRowTop, '第 2 行顶部露出 ≥8px').toBeGreaterThanOrEqual(8);
  await expectNoPageOverflow(page);
}

async function expectTwentyCardGrid(page: Page): Promise<void> {
  // 20 张：保持三列等宽，长页可滚动且无横向溢出。
  await openList(page, { width: 1440, height: 900 }, 'light', GROUP_C);
  await expectCardCount(page, 20);
  expect(await gridColumns(page), '20 张仍三列').toBe(3);
  const rects = await readCards(page);
  expect(spread(rects.map((rect) => rect.width)), '20 张等宽').toBeLessThanOrEqual(1);
  const fixedHeight = await cardHeightToken(page);
  for (const rect of rects) expect(rect.height, '20 张固定高度').toBeCloseTo(fixedHeight, 1);
  const tallPage = await page.evaluate(() => ({
    scrollHeight: document.documentElement.scrollHeight,
    innerHeight: window.innerHeight,
  }));
  expect(tallPage.scrollHeight, '20 张卡为长页').toBeGreaterThan(tallPage.innerHeight + 1);
  await expectNoPageOverflow(page);
}

test('1440×900：3/6/20 张卡三列等宽、标准卡结构与固定高度', async ({ page }) => {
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
  const fixedHeight = await cardHeightToken(page);
  for (const rect of rects) {
    expect(rect.bottom, '6 张完整卡距页脚 ≥8px').toBeLessThanOrEqual((footer?.top ?? 0) - 8);
    expect(rect.height, '固定高度 240').toBeCloseTo(fixedHeight, 1);
  }
});

// AC-01 响应式列数与 390 首屏
test('1024/800/390：2/2/1 列等宽、固定高度与 390 首屏完整卡', async ({ page }) => {
  await openList(page, { width: 1024, height: 768 }, 'light', GROUP_B);
  await expectCardCount(page, 6);
  expect(await gridColumns(page), '1024 两列').toBe(2);
  let rects = await readCards(page);
  expect(spread(rects.map((rect) => rect.width)), '1024 两列等宽').toBeLessThanOrEqual(1);
  expect(rowTops(rects), '1024 三行').toHaveLength(3);
  let fixedHeight = await cardHeightToken(page);
  expect(fixedHeight, '1024 --sd-card-h=240').toBeCloseTo(240, 1);
  for (const rect of rects) expect(rect.height, '1024 固定高度 240').toBeCloseTo(fixedHeight, 1);
  await expectNoPageOverflow(page);

  await openList(page, { width: 800, height: 900 }, 'light', GROUP_A);
  await expectCardCount(page, 3);
  expect(await gridColumns(page), '800 两列').toBe(2);
  rects = await readCards(page);
  expect(spread(rects.map((rect) => rect.width)), '800 两列等宽').toBeLessThanOrEqual(1);
  expect(rowTops(rects), '800 两行（2+1）').toHaveLength(2);
  fixedHeight = await cardHeightToken(page);
  expect(fixedHeight, '800 --sd-card-h=240').toBeCloseTo(240, 1);
  for (const rect of rects) expect(rect.height, '800 固定高度 240').toBeCloseTo(fixedHeight, 1);
  await expectNoPageOverflow(page);

  await openList(page, { width: 390, height: 844 }, 'light', GROUP_A);
  await expectCardCount(page, 3);
  expect(await gridColumns(page), '390 单列').toBe(1);
  rects = await readCards(page);
  expect(spread(rects.map((rect) => rect.width)), '390 单列等宽').toBeLessThanOrEqual(1);
  fixedHeight = await cardHeightToken(page);
  expect(fixedHeight, '390 --sd-card-h=232').toBeCloseTo(232, 1);
  for (const rect of rects) expect(rect.height, '390 固定高度 232').toBeCloseTo(fixedHeight, 1);
  const footer = await footerRect(page);
  const fullyVisible = rects.filter((rect) => rect.bottom <= (footer?.top ?? 0) - 8);
  expect(fullyVisible.length, '390 首屏 1 张完整卡').toBe(1);

  // AC-A4：390 卡片可点目标高度 ≥40px，覆盖启停开关与资源卡编辑链接。
  const editHeights = await page
    .locator('[data-testid^="action-edit-resource-"]')
    .evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().height));
  expect(editHeights, '390 三张资源卡的编辑链接').toHaveLength(3);
  for (const height of editHeights) {
    expect(height, '390 资源编辑链接点击目标 ≥40px').toBeGreaterThanOrEqual(39.5);
  }
  const switchHeights = await page
    .locator(`${CARD_SELECTOR} [role="switch"]`)
    .evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().height));
  expect(switchHeights, '390 三张资源卡的启停开关').toHaveLength(3);
  for (const height of switchHeights) {
    expect(height, '390 资源卡启停开关命中区 ≥40px').toBeGreaterThanOrEqual(39.5);
  }
  const actionHeights = await page
    .locator('[data-testid^="card-actions-"] button, [data-testid^="card-actions-"] a')
    .evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().height));
  for (const height of actionHeights) {
    expect(height, '390 资源卡操作按钮点击目标 ≥40px').toBeGreaterThanOrEqual(39.5);
  }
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
    `v${APP_VERSION}`,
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
    expect(footer?.height ?? 0, `${viewport.width} 页脚高度 56`).toBeGreaterThanOrEqual(55);
    expect(footer?.height ?? 0, `${viewport.width} 页脚高度 ≤56`).toBeLessThanOrEqual(57);
    expect(nav?.y ?? 0, '页脚不压底栏（重叠 0）').toBeGreaterThanOrEqual((footer?.bottom ?? 0) - 1);
    expect(footer?.left ?? 0, '移动页脚占满宽度').toBeCloseTo(0, 0);
    expect(footer?.right ?? 0).toBeCloseTo(viewport.width, 0);

    await expectFooterItemsInside(page, viewport.width, [
      '订阅控制台',
      'Sub-Deck',
      `v${APP_VERSION}`,
      FAKE_ICP,
      FAKE_POLICE,
      '本地部署 · 数据仅在服务器留存',
    ]);
    await expectFooterRows(page, [
      '订阅控制台',
      'Sub-Deck',
      `v${APP_VERSION}`,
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
  const paneRectBefore = await pane.boundingBox();
  // S2（01 修订口径）：菜单 rect 顶边与右栏内容区顶边对齐（允许 ±2px 记录），不再断言 52px。
  expect(
    Math.abs((navRectBefore?.y ?? 0) - (paneRectBefore?.y ?? 0)),
    `${viewport.width} 菜单与右栏顶对齐`,
  ).toBeLessThanOrEqual(2);
  await expect(nav.getByRole('button'), `${viewport.width} 6 个分区项`).toHaveCount(6);
  const box = await pane.boundingBox();
  await page.mouse.move((box?.x ?? 0) + (box?.width ?? 0) / 2, (box?.y ?? 0) + 200);
  await page.mouse.wheel(0, 500);
  await expect.poll(() => pane.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.scrollY), '滚轮只滚右栏').toBe(0);
  const navRectAfter = await nav.boundingBox();
  for (const key of ['x', 'y', 'width', 'height'] as const) {
    expect(
      Math.abs((navRectAfter?.[key] ?? -1) - (navRectBefore?.[key] ?? -2)),
      `${viewport.width} 菜单 ${key} 滚动前后 ≤1px`,
    ).toBeLessThanOrEqual(1);
  }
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
  ).toBeLessThanOrEqual((footer?.top ?? 0) - 8);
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

/*
 * 整包固定保存条探针（01 AC-F3 · 02-ui §2）：
 * 从文档开始逐帧采样 portal 保存条，覆盖 `.sd-page-enter` 入场动画期间（前 ~100ms）与结束后的位置，
 * 并用 elementFromPoint 验证按钮中心始终可命中（不被页脚/底栏覆盖）。
 */
const SAVE_BAR_PROBE = `
(() => {
  const samples = [];
  window.__saveBarSamples = samples;
  const started = performance.now();
  let firstSeen = null;
  function sample() {
    const now = performance.now();
    const bar = document.querySelector('[data-testid="profile-save-bar"]');
    if (bar) {
      if (firstSeen === null) firstSeen = now;
      const rect = bar.getBoundingClientRect();
      const button = Array.from(bar.querySelectorAll('button')).find((element) =>
        (element.textContent || '').includes('保存整包配置'),
      );
      const buttonRect = button ? button.getBoundingClientRect() : null;
      const footer = document.querySelector('[data-testid="shell-footer"]');
      const footerRect = footer ? footer.getBoundingClientRect() : null;
      const nav = document.querySelector('nav[aria-label="移动主导航"]');
      const navShown = nav ? getComputedStyle(nav).display !== 'none' : false;
      let hit = null;
      let hitButton = null;
      if (buttonRect && buttonRect.width > 0) {
        const target = document.elementFromPoint(
          buttonRect.left + buttonRect.width / 2,
          buttonRect.top + buttonRect.height / 2,
        );
        hit = Boolean(target && (target === bar || bar.contains(target)));
        hitButton = Boolean(target && (target === button || button.contains(target)));
      }
      samples.push({
        t: now - firstSeen,
        top: rect.top,
        bottom: rect.bottom,
        footerTop: footerRect ? footerRect.top : null,
        footerBottom: footerRect ? footerRect.bottom : null,
        navTop: navShown ? nav.getBoundingClientRect().top : null,
        hit,
        hitButton,
        disabled: button ? button.disabled : true,
        zIndex: getComputedStyle(bar).zIndex,
        innerHeight: window.innerHeight,
      });
      if (now - firstSeen > 600) return;
    }
    if (now - started < 15000) requestAnimationFrame(sample);
  }
  requestAnimationFrame(sample);
})();
`;

interface FooterMetrics {
  height: number;
  bottom: number;
  scrollWidth: number;
  clientWidth: number;
  docScrollWidth: number;
  docClientWidth: number;
}

async function expectFooterBoxMetrics(
  page: Page,
  label: string,
  viewport: { height: number; footerHeight: number },
): Promise<void> {
  const metrics = await page.getByTestId('shell-footer').evaluate((element): FooterMetrics => {
    const rect = element.getBoundingClientRect();
    return {
      height: rect.height,
      bottom: rect.bottom,
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
      docScrollWidth: document.documentElement.scrollWidth,
      docClientWidth: document.documentElement.clientWidth,
    };
  });
  expect(metrics.height, `${label} 页脚固定高度`).toBeGreaterThanOrEqual(viewport.footerHeight - 1);
  expect(metrics.height, `${label} 页脚固定高度`).toBeLessThanOrEqual(viewport.footerHeight + 1);
  if (viewport.footerHeight === 56) {
    expect(metrics.height, `${label} 硬上限 72`).toBeLessThanOrEqual(72);
  }
  expect(metrics.bottom, `${label} 页脚底边`).toBeCloseTo(
    viewport.height - (viewport.footerHeight === 56 ? 60 : 0),
    0,
  );
  expect(metrics.scrollWidth, `${label} 页脚无横向溢出`).toBeLessThanOrEqual(
    metrics.clientWidth + 1,
  );
  expect(metrics.docScrollWidth, `${label} 页面无横向溢出`).toBeLessThanOrEqual(
    metrics.docClientWidth + 1,
  );
}

async function expectFilingLinks(
  page: Page,
  label: string,
  filing: { icp: string; police: string; truncated: boolean },
): Promise<void> {
  for (const [testId, value] of [
    ['shell-footer-icp', filing.icp],
    ['shell-footer-police', filing.police],
  ] as const) {
    const link = await readFilingLink(page, testId);
    expect(link.text, `${label} ${testId} 全文渲染`).toBe(value);
    expect(link.title, `${label} ${testId} title 全文`).toBe(value);
    expect(link.ariaLabel, `${label} ${testId} aria-label 全文`).toBe(value);
    expect(link.target, `${label} ${testId} target`).toBe('_blank');
    expect(link.rel, `${label} ${testId} rel noreferrer`).toContain('noreferrer');
    expect(link.rel, `${label} ${testId} rel noopener`).toContain('noopener');
    expect(link.whiteSpace, `${label} ${testId} 单行`).toBe('nowrap');
    expect(link.textOverflow, `${label} ${testId} ellipsis`).toBe('ellipsis');
    expect(link.overflow, `${label} ${testId} 内容不撑出`).toBe('hidden');
    expect(link.hit, `${label} ${testId} 可见可点`).toBe(true);
    if (filing.truncated) {
      expect(link.scrollWidth, `${label} ${testId} 超长值单行省略`).toBeGreaterThan(
        link.clientWidth + 1,
      );
    } else {
      expect(link.scrollWidth, `${label} ${testId} 常规值完整显示`).toBeLessThanOrEqual(
        link.clientWidth + 1,
      );
    }
  }
}

async function expectFilingRowsAndBrand(page: Page, label: string, rows: number): Promise<void> {
  const brandTop =
    (await page.getByTestId('shell-footer').getByText('订阅控制台', { exact: true }).boundingBox())
      ?.y ?? 0;
  const icpTop = (await page.getByTestId('shell-footer-icp').boundingBox())?.y ?? 0;
  if (rows === 2) {
    expect(icpTop - brandTop, `${label} 两行（品牌行 + 备案组行）`).toBeGreaterThanOrEqual(7);
  } else {
    expect(Math.abs(icpTop - brandTop), `${label} 单行`).toBeLessThan(8);
  }
  for (const brandLabel of [
    '订阅控制台',
    'Sub-Deck',
    `v${APP_VERSION}`,
    '本地部署 · 数据仅在服务器留存',
  ]) {
    expect(await textFitsInside(page, brandLabel), `${label} ${brandLabel} 不被挤压`).toBe(true);
  }
}

async function expectFilingFocusOrder(page: Page, label: string): Promise<void> {
  await page.getByTestId('shell-footer-police').focus();
  await page.keyboard.press('Shift+Tab');
  expect(
    await page.evaluate(() => document.activeElement?.getAttribute('data-testid')),
    `${label} Tab 到 ICP`,
  ).toBe('shell-footer-icp');
  expect(
    await page.getByTestId('shell-footer-icp').evaluate((element) => {
      const style = getComputedStyle(element);
      return `${style.outlineStyle} ${style.outlineWidth}`;
    }),
    `${label} focus-visible 轮廓`,
  ).not.toBe('none 0px');
  await page.keyboard.press('Tab');
  expect(
    await page.evaluate(() => document.activeElement?.getAttribute('data-testid')),
    `${label} Tab 到公安`,
  ).toBe('shell-footer-police');
}

async function expectLastCardActionsClearFooter(page: Page, label: string): Promise<void> {
  await page.waitForFunction(
    () => document.querySelectorAll('article[data-testid^="card-"]').length === 20,
    undefined,
    { timeout: 15_000 },
  );
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  const footerBox = await page.getByTestId('shell-footer').boundingBox();
  const actions = await page.locator('[data-testid^="card-actions-"]').last().boundingBox();
  expect(
    (actions?.y ?? 0) + (actions?.height ?? 0),
    `${label} 390 末卡操作区距页脚 ≥8px`,
  ).toBeLessThanOrEqual((footerBox?.y ?? 0) - 8 + 0.5);
}

// AC-F5/F7 页脚备案号两态矩阵
test('页脚备案号两态：390/800/1440 × 常规/24 字符/64 CJK/64 ASCII', async ({ page }) => {
  test.setTimeout(180_000);
  await loginApi(page.request);
  await page.addInitScript(themeInitScript('light'));
  const viewports = [
    { width: 390, height: 844, footerHeight: 56, rows: 2, query: GROUP_C },
    { width: 800, height: 900, footerHeight: 56, rows: 2, query: GROUP_A },
    { width: 1440, height: 900, footerHeight: 40, rows: 1, query: GROUP_A },
  ] as const;
  try {
    for (const viewport of viewports) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      for (const filing of FILING_MATRIX) {
        const label = `${viewport.width}/${filing.key}`;
        await writeFiling(api, filing.icp, filing.police);
        await gotoFresh(
          page,
          `#/?q=${encodeURIComponent(viewport.query)}`,
          `${viewport.width}-${filing.key}`,
        );
        await expect(page.getByTestId('page-resources')).toBeVisible();
        await expect(page.getByTestId('shell-footer')).toBeVisible();
        await expectFooterBoxMetrics(page, label, viewport);
        await expectFilingLinks(page, label, filing);
        await expectFilingRowsAndBrand(page, label, viewport.rows);
        await expectFilingFocusOrder(page, label);
        if (viewport.width === 390) {
          await expectLastCardActionsClearFooter(page, label);
        }
      }
    }
  } finally {
    await restoreFiling();
  }
});

// AC-F2 899/900 断点
test('899/900 边界：页脚高度/位置与底部导航切换', async ({ page }) => {
  await loginApi(page.request);
  await page.addInitScript(themeInitScript('light'));
  try {
    await writeFiling(api, REGULAR_FILING.icp, REGULAR_FILING.police);
    const cases = [
      { width: 899, height: 900, footerBottom: 840, footerHeight: 56, navShown: true },
      { width: 900, height: 900, footerBottom: 900, footerHeight: 40, navShown: false },
    ] as const;
    for (const item of cases) {
      await page.setViewportSize({ width: item.width, height: item.height });
      await gotoFresh(page, '#/', `${item.width}`);
      await expect(page.getByTestId('page-resources')).toBeVisible();
      const footer = await footerRect(page);
      expect(footer?.bottom ?? 0, `${item.width} 页脚底边`).toBeCloseTo(item.footerBottom, 0);
      expect(footer?.height ?? 0, `${item.width} 页脚高度`).toBeGreaterThanOrEqual(
        item.footerHeight - 1,
      );
      expect(footer?.height ?? 0, `${item.width} 页脚高度`).toBeLessThanOrEqual(
        item.footerHeight + 1,
      );
      const navDisplay = await page.evaluate(() => {
        const nav = document.querySelector('nav[aria-label="移动主导航"]');
        return nav ? getComputedStyle(nav).display : 'missing';
      });
      if (item.navShown) {
        expect(navDisplay, `${item.width} 底栏可见`).not.toBe('none');
      } else {
        expect(navDisplay, `${item.width} 底栏 display:none`).toBe('none');
        const aside = await page.locator('aside').first().boundingBox();
        expect(footer?.left ?? 0, '900 页脚从 rail 右侧开始').toBeCloseTo(
          (aside?.x ?? 0) + (aside?.width ?? -1),
          0,
        );
      }
      await expectNoPageOverflow(page);
    }
  } finally {
    await restoreFiling();
  }
});

function expectSaveBarSamples(
  samples: SaveBarSample[],
  label: string,
  viewport: { height: number; footerHeight: number; navHeight: number },
): void {
  expect(samples.length, `${label} 采样数量`).toBeGreaterThan(0);
  const entry = samples.filter((sample) => sample.t <= 120);
  expect(entry.length, `${label} 入场动画期间有采样`).toBeGreaterThan(0);
  const expectedBottom = viewport.height - viewport.navHeight - viewport.footerHeight;
  for (const sample of samples) {
    expect(Math.abs(sample.bottom - expectedBottom), `${label} 保存条底边`).toBeLessThanOrEqual(1);
    if (sample.footerTop !== null && sample.footerBottom !== null) {
      const overlap = Math.max(
        0,
        Math.min(sample.bottom, sample.footerBottom) - Math.max(sample.top, sample.footerTop),
      );
      expect(overlap, `${label} 与页脚重叠 0`).toBeLessThanOrEqual(0.5);
    }
    if (viewport.navHeight > 0 && sample.navTop !== null) {
      expect(sample.bottom, `${label} 与底栏重叠 0`).toBeLessThanOrEqual(sample.navTop + 0.5);
    }
    expect(sample.zIndex, `${label} 层级仍为 --z-sticky(10)`).toBe('10');
  }
  // 初始为干净态，按钮按设计禁用（disabled:pointer-events-none），因此逐帧只要求
  // “按钮中心落在保存条内、未被页脚/底栏遮挡”；启用后再验证精确命中按钮本身。
  expect(samples.filter((sample) => sample.hit === false).length, `${label} 无被遮挡帧`).toBe(0);
  expect(
    samples.filter((sample) => sample.disabled === false && sample.hitButton === false).length,
    `${label} 启用帧精确命中按钮`,
  ).toBe(0);
  expect(
    samples.some((sample) => sample.t <= 120 && sample.hit === true),
    `${label} 入场动画期间保存条可命中`,
  ).toBe(true);
  expect(samples[samples.length - 1]?.hit, `${label} 稳定后保存条可命中`).toBe(true);
}

async function expectSaveBarGeometry(
  page: Page,
  label: string,
  expectedBottom: number,
  navHeight: number,
): Promise<void> {
  const barBox = (await page.getByTestId('profile-save-bar').boundingBox()) as Box;
  const footerBox = (await page.getByTestId('shell-footer').boundingBox()) as Box;
  expect(barBox, `${label} 保存条可量测`).toBeTruthy();
  expect(footerBox, `${label} 页脚可量测`).toBeTruthy();
  expect(
    Math.abs(barBox.y + barBox.height - expectedBottom),
    `${label} 最终底边贴页脚上方`,
  ).toBeLessThanOrEqual(1);
  expect(overlapArea(barBox, footerBox), `${label} 与页脚重叠面积 0`).toBeLessThanOrEqual(0.5);
  if (navHeight > 0) {
    const navBox = (await page
      .getByRole('navigation', { name: '移动主导航' })
      .boundingBox()) as Box;
    expect(overlapArea(barBox, navBox), `${label} 与底栏重叠面积 0`).toBeLessThanOrEqual(0.5);
  }
}

async function expectSaveButtonHitAfterEdit(
  page: Page,
  label: string,
  name: string,
): Promise<void> {
  await page.locator('#profile-name').fill(name);
  const saveButton = page.getByRole('button', { name: '保存整包配置' });
  await expect(saveButton).toBeEnabled();
  expect(
    await saveButton.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const target = document.elementFromPoint(
        rect.left + rect.width / 2,
        rect.top + rect.height / 2,
      );
      return Boolean(target && (target === element || element.contains(target)));
    }),
    `${label} 按钮中心命中按钮本身`,
  ).toBe(true);
}

async function createSaveBarFixture() {
  const suffix = uniqueSuffix().replaceAll('-', '').slice(-8);
  const aggregate = await createAggregate(api, {
    name: `${PREFIX}整包 ${suffix}`,
    slug: `r5p${suffix}`,
    kind: 'profile',
    config: {
      subscriptions: [{ name: `${PREFIX}主订阅`, interval: 3600 }],
      rules: [{ type: 'resource', id: resources[0].id }],
      groups: [
        {
          name: 'PROXY',
          type: 'select',
          members: [
            { type: 'group', name: 'AUTO' },
            { type: 'builtin', name: 'DIRECT' },
          ],
        },
        { name: 'AUTO', type: 'url-test', members: [{ type: 'builtin', name: 'DIRECT' }] },
      ],
      final: 'PROXY',
    },
    accessToken: crypto.randomBytes(16).toString('hex'),
  });
  return { suffix, aggregate };
}

async function waitForSaveBarSamples(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const state = window as unknown as { __saveBarSamples?: SaveBarSample[] };
      const samples = state.__saveBarSamples ?? [];
      const last = samples[samples.length - 1];
      return samples.length > 5 && Boolean(last) && last.t > 400;
    },
    undefined,
    { timeout: 15_000 },
  );
}

// AC-F3 整包固定保存条（B-2）
test('整包固定保存条：390/800/1440 贴页脚上方、重叠 0、入场动画期间可命中', async ({ page }) => {
  test.setTimeout(180_000);
  const { suffix, aggregate } = await createSaveBarFixture();
  try {
    await loginApi(page.request);
    await page.addInitScript(themeInitScript('light'));
    await page.addInitScript(SAVE_BAR_PROBE);
    const viewports = [
      { width: 390, height: 844, footerHeight: 56, navHeight: 60 },
      { width: 800, height: 900, footerHeight: 56, navHeight: 60 },
      { width: 1440, height: 900, footerHeight: 40, navHeight: 0 },
    ] as const;
    for (const viewport of viewports) {
      const label = `${viewport.width}`;
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await gotoFresh(page, `#/profile/${aggregate.id}`, `${viewport.width}`);
      await expect(page.getByTestId('page-profile')).toBeVisible();
      await waitForSaveBarSamples(page);
      const samples = await page.evaluate(
        () => (window as unknown as { __saveBarSamples?: SaveBarSample[] }).__saveBarSamples ?? [],
      );
      expectSaveBarSamples(samples, label, viewport);
      const expectedBottom = viewport.height - viewport.navHeight - viewport.footerHeight;
      await expectSaveBarGeometry(page, label, expectedBottom, viewport.navHeight);
      await expectSaveButtonHitAfterEdit(page, label, `R5-T-整包改名-${suffix}`);
    }
  } finally {
    const response = await api.delete(`${BASE_PATH}/api/aggregates/${aggregate.id}`);
    expect([200, 204, 404], '清理整包保存条夹具').toContain(response.status());
  }
});

interface TableLoadingMetrics {
  headerX: number[];
  headerWidth: number[];
  headerHeight: number;
  firstRowHeight: number;
  tableWidth: number;
  regionClientWidth: number;
  regionScrollWidth: number;
  mobileSkeletonCount: number;
  mobileCardHeight: number;
  mobileGrid: string;
  mobileGap: string;
  mobilePadding: string;
}

function readTableMetrics(root: HTMLElement): TableLoadingMetrics {
  const table = root.querySelector('table');
  const headers = table ? [...table.querySelectorAll<HTMLElement>('thead th')] : [];
  const firstRow = table?.querySelector<HTMLElement>('tbody tr') ?? null;
  const region = root.querySelector<HTMLElement>('[role="region"]');
  const firstCard =
    root.querySelector<HTMLElement>('[data-testid="mobile-skeleton-card"]') ??
    root.querySelector<HTMLElement>('[data-testid="mobile-card"]');
  const dl = firstCard?.querySelector<HTMLElement>('dl');
  const style = dl ? getComputedStyle(dl) : null;
  return {
    headerX: headers.map((header) => header.getBoundingClientRect().x),
    headerWidth: headers.map((header) => header.getBoundingClientRect().width),
    headerHeight: headers[0]?.getBoundingClientRect().height ?? 0,
    firstRowHeight: firstRow?.getBoundingClientRect().height ?? 0,
    tableWidth: table?.getBoundingClientRect().width ?? 0,
    regionClientWidth: region?.clientWidth ?? 0,
    regionScrollWidth: region?.scrollWidth ?? 0,
    mobileSkeletonCount: root.querySelectorAll('[data-testid="mobile-skeleton-card"]').length,
    mobileCardHeight: firstCard?.getBoundingClientRect().height ?? 0,
    mobileGrid: style?.gridTemplateColumns ?? '',
    mobileGap: style ? `${style.rowGap}/${style.columnGap}` : '',
    mobilePadding: firstCard ? getComputedStyle(firstCard).padding : '',
  };
}

async function prepareDelayedTable(page: Page): Promise<void> {
  await loginApi(page.request);
  await page.addInitScript(themeInitScript('light'));
  await page.addInitScript(() => {
    (window as unknown as { __sdCLS: number }).__sdCLS = 0;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const shift = entry as PerformanceEntry & { value?: number; hadRecentInput?: boolean };
        if (!shift.hadRecentInput && typeof shift.value === 'number') {
          (window as unknown as { __sdCLS: number }).__sdCLS += shift.value;
        }
      }
    }).observe({ type: 'layout-shift', buffered: true });
  });
  await page.route(/\/deck\/api\/resources(\?.*)?$/, async (route) => {
    if (route.request().method() === 'GET') {
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
    await route.continue();
  });
}

async function openDelayedTable(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 900 });
  // 同一 hash 的导航不会重建 React 树，也不清 React Query 缓存；先离开文档再进入，保证每档都是冷启动。
  await page.goto('about:blank');
  await gotoHash(page, '#/?view=table');
  await expect(page.getByTestId('page-resources')).toBeVisible();
}

async function readTableSkeleton(page: Page, width: number): Promise<TableLoadingMetrics> {
  const skeleton = page.getByTestId('resources-table-skeleton');
  await expect(skeleton).toBeVisible();
  await expect(skeleton).toHaveAttribute('role', 'status');
  await expect(skeleton).toHaveAttribute('aria-busy', 'true');
  await expect(skeleton).toHaveAttribute('aria-label', '正在加载资源');
  await expect(page.getByTestId('state-loading')).toHaveCount(0);
  await expect(page.getByTestId('resources-grid')).toHaveCount(0);
  await expect(page.locator('.sd-card')).toHaveCount(0);
  await expect(page.locator('[data-testid="resource-table"] table')).toHaveCount(1);

  const loading = await skeleton.evaluate(readTableMetrics);
  if (width >= 900) {
    expect(loading.headerX, `${width} loading 7 列`).toHaveLength(7);
    expect(loading.headerHeight).toBeGreaterThan(0);
    expect(loading.firstRowHeight).toBeGreaterThan(0);
    await expect(page.locator('table thead th')).toHaveCount(7);
  } else {
    expect(loading.mobileSkeletonCount, `${width} 移动骨架 3 张`).toBe(3);
  }
  return loading;
}

function expectTableNotShifted(
  loading: TableLoadingMetrics,
  loaded: TableLoadingMetrics,
  width: number,
): void {
  if (width >= 900) {
    expect(loaded.headerX, `${width} 表头 x 不跳版`).toHaveLength(7);
    for (let index = 0; index < 7; index += 1) {
      expect(Math.abs(loaded.headerX[index] - loading.headerX[index])).toBeLessThanOrEqual(1);
      expect(Math.abs(loaded.headerWidth[index] - loading.headerWidth[index])).toBeLessThanOrEqual(
        1,
      );
    }
    expect(Math.abs(loaded.headerHeight - loading.headerHeight)).toBeLessThanOrEqual(1);
    expect(Math.abs(loaded.firstRowHeight - loading.firstRowHeight)).toBeLessThanOrEqual(1);
    expect(Math.abs(loaded.tableWidth - loading.tableWidth)).toBeLessThanOrEqual(1);
    expect(Math.abs(loaded.regionScrollWidth - loading.regionScrollWidth)).toBeLessThanOrEqual(1);
    expect(Math.abs(loaded.regionClientWidth - loading.regionClientWidth)).toBeLessThanOrEqual(1);
    return;
  }
  expect(loading.mobileGrid).toBe(loaded.mobileGrid);
  expect(loading.mobileGap).toBe(loaded.mobileGap);
  expect(loading.mobilePadding).toBe(loaded.mobilePadding);
  expect(Math.abs(loaded.mobileCardHeight - loading.mobileCardHeight)).toBeLessThanOrEqual(1);
}

/*
 * CSS P1-4 / AC-03、AC-04、AC-18：
 * view=table 的 loading 必须是表格骨架（不是网格骨架），数据到达后表头/列位/行高不跳版。
 * API 延迟 3000ms；390/900/1440 三档；只读量测，不写业务数据。
 */
test('表格视图 loading：表格骨架、无网格、列位与行高不跳版', async ({ page }) => {
  test.slow();
  await prepareDelayedTable(page);

  for (const width of [390, 900, 1440]) {
    await openDelayedTable(page, width);
    const loading = await readTableSkeleton(page, width);

    await expect(page.getByTestId('resources-table-skeleton')).toHaveCount(0, { timeout: 10_000 });
    const tableRoot = page.getByTestId('resource-table');
    await expect(page.locator('table thead th')).toHaveCount(7);
    if (width >= 900) {
      await expect(tableRoot.locator('tbody tr').first()).toBeVisible();
    } else {
      await expect(page.locator('[data-testid="mobile-card"]').first()).toBeVisible();
    }
    const loaded = await tableRoot.evaluate(readTableMetrics);
    expectTableNotShifted(loading, loaded, width);

    const pageOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(pageOverflow, `${width} 页面无横向溢出`).toBeLessThanOrEqual(1);
    const cls = await page.evaluate(() => (window as unknown as { __sdCLS: number }).__sdCLS);
    expect(cls, `${width} CLS`).toBeLessThanOrEqual(0.05);
  }

  // view=grid 仍渲染网格骨架，不得渲染表格骨架。
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('about:blank');
  await gotoHash(page, '#/?view=grid');
  await expect(page.getByTestId('page-resources')).toBeVisible();
  await expect(page.getByTestId('state-loading')).toBeVisible();
  await expect(page.getByTestId('state-loading')).toHaveAttribute('role', 'status');
  await expect(page.getByTestId('state-loading')).toHaveAttribute('aria-busy', 'true');
  await expect(page.getByTestId('resources-table-skeleton')).toHaveCount(0);
  await expect(page.locator('[data-testid="resource-table"]')).toHaveCount(0);
});
