import crypto from 'node:crypto';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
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
  type AggregateFixture,
  type ResourceFixture,
} from './r1-helpers';

/*
 * 2.3.2 聚合页统一卡片 + MCP 标签回归（01 §5 / 02 §1–§7）：
 * - 1/2/3 列等宽、同排等高、操作区底边对齐、390 换行不溢出、按钮点击目标 ≥40px；
 * - 单一标准卡（无 compact / 无「更多」）、长文本截断 + title、类型操作齐全；
 * - MCP 标签「MCP 聚合 / 独立页」且不出现裸 —；独立页面板与入口；
 * - 状态（骨架/错误/筛选无命中）、深浅色、键盘 Tab 顺序。
 * 只使用临时 DATA_DIR 与 R6-T- 前缀虚构夹具，结束后删除自建对象。
 * 注：E2E 用 SUBSTORE_EMBEDDED=false 且无订阅引擎，substore 聚合必须用旧版
 * `collection` 入参创建以绕过 ensureAggregateCollection（这是测试夹具手段，不代表
 * 产品仍承诺该入参；界面和新流程只保存 subscriptions）。substore 用例在测试内
 * 创建并立即删除，不影响其他计数用例。
 */

const PREFIX = `R6-T-${uniqueSuffix()}-`;
const CORE = `${PREFIX}核心-`;
const BULK = `${PREFIX}批量-`;
const THREE = `${PREFIX}三张-`;
const LONG_NAME = `${CORE}${'超长聚合名称'.repeat(9)}`;
const CARD_SELECTOR = '[data-testid="page-aggregates"] article[data-testid^="card-"]';

let api: APIRequestContext;
const resources: ResourceFixture[] = [];
let core: Record<string, AggregateFixture> = {};
const createdAggregates: AggregateFixture[] = [];

interface CardMetrics {
  testId: string;
  top: number;
  bottom: number;
  width: number;
  height: number;
  actionBottom: number;
}

function compactSuffix(): string {
  return uniqueSuffix().replaceAll('-', '');
}

/** 逐个登记已创建对象：即使后续夹具创建失败，afterAll 也能清理干净。 */
async function trackResource(body: Record<string, unknown>): Promise<ResourceFixture> {
  const fixture = await createResource(api, body);
  resources.push(fixture);
  return fixture;
}

async function trackAggregate(body: Record<string, unknown>): Promise<AggregateFixture> {
  const fixture = await createAggregate(api, body);
  createdAggregates.push(fixture);
  return fixture;
}

async function seedResources(): Promise<Record<string, ResourceFixture>> {
  const suffix = compactSuffix();
  const ruleProxy = await trackResource({
    name: `${CORE}代理规则`,
    slug: `r6t${suffix}rule-proxy`,
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
    content: 'DOMAIN-SUFFIX,r6-example.com,PROXY\n',
    enabled: true,
  });
  const ruleReplace = await trackResource({
    name: `${CORE}净化规则`,
    slug: `r6t${suffix}rule-replace`,
    kind: 'rules',
    ruleType: 'replace',
    content:
      '[{"id":1,"name":"R6-T-替换","pattern":"r6-example","replacement":"r6-replaced","isRegex":false,"enable":true}]',
    enabled: true,
  });
  const tvbox = await trackResource({
    name: `${CORE}TVBox源`,
    slug: `r6t${suffix}tvbox`,
    kind: 'tvbox_json',
    content: '{"sites":[],"lives":[]}',
    enabled: true,
  });
  const aiModel = await trackResource({
    name: `${CORE}AI模型`,
    slug: `r6t${suffix}ai-model`,
    kind: 'ai_model',
    ai: {
      modelType: 'chat',
      model: 'r6-test-model',
      baseUrl: 'https://api.example.com/v1',
      auth: 'none',
      allowPrivate: true,
    },
    enabled: true,
  });
  return { ruleProxy, ruleReplace, tvbox, aiModel };
}

async function seedCore(seeds: Record<string, ResourceFixture>): Promise<void> {
  const suffix = compactSuffix();
  core = {
    rulesProxy: await trackAggregate({
      name: LONG_NAME,
      slug: `r6t${suffix}agg-long-${'slugsegment'.repeat(2)}`,
      kind: 'rules',
      config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
      ruleIds: [seeds.ruleProxy.id],
      accessToken: crypto.randomBytes(16).toString('hex'),
    }),
    rulesReplace: await trackAggregate({
      name: `${CORE}净化聚合`,
      slug: `r6t${suffix}agg-rules-replace`,
      kind: 'rules',
      config: { ruleType: 'replace', behavior: 'classical', format: 'text' },
      ruleIds: [seeds.ruleReplace.id],
    }),
    tvbox: await trackAggregate({
      name: `${CORE}TVBox聚合`,
      slug: `r6t${suffix}agg-tvbox`,
      kind: 'tvbox',
      config: { customResourceIds: [seeds.tvbox.id] },
    }),
    ai: await trackAggregate({
      name: `${CORE}AI聚合`,
      slug: `r6t${suffix}agg-ai`,
      kind: 'ai',
      config: { modelIds: [seeds.aiModel.id] },
    }),
    profile: await trackAggregate({
      name: `${CORE}整包配置`,
      slug: `r6t${suffix}agg-profile`,
      kind: 'profile',
      config: {
        subscriptions: [{ name: `${CORE}主订阅`, interval: 3600 }],
        rules: [{ type: 'resource', id: seeds.ruleProxy.id }],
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
    }),
    bookSource: await trackAggregate({
      name: `${CORE}书源聚合`,
      slug: `r6t${suffix}agg-book`,
      kind: 'book_source',
      config: { mode: 'all' },
    }),
  };
}

async function seedBulk(): Promise<void> {
  const suffix = compactSuffix();
  for (let index = 0; index < 20; index += 1) {
    await trackAggregate({
      name: `${BULK}聚合 ${String(index + 1).padStart(2, '0')}`,
      slug: `r6t${suffix}bulk${index}`,
      kind: 'book_source',
      config: { mode: 'all' },
      enabled: index % 2 === 0,
    });
  }
}

async function seedThree(): Promise<void> {
  const suffix = compactSuffix();
  for (let index = 0; index < 3; index += 1) {
    await trackAggregate({
      name: `${THREE}聚合 ${index + 1}`,
      slug: `r6t${suffix}three${index}`,
      kind: 'book_source',
      config: { mode: 'all' },
    });
  }
}

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await playwright.request.newContext({ baseURL });
  await loginApi(api);
  const seeds = await seedResources();
  await seedCore(seeds);
  await seedBulk();
  await seedThree();
});

test.afterAll(async () => {
  for (const aggregate of createdAggregates) {
    const response = await api.delete(`${BASE_PATH}/api/aggregates/${aggregate.id}`);
    expect([200, 204, 404], '清理 R6-T- 测试聚合').toContain(response.status());
  }
  for (const resource of resources) {
    const response = await api.delete(`${BASE_PATH}/api/resources/${resource.id}`);
    expect([200, 204, 404], '清理 R6-T- 测试资源').toContain(response.status());
  }
  await expectNoFixtureResidue(api, PREFIX);
  await api?.dispose();
});

async function openList(
  page: Page,
  viewport: { width: number; height: number },
  query: string,
  theme: 'dark' | 'light' = 'light',
): Promise<void> {
  await loginApi(page.request);
  await page.setViewportSize(viewport);
  await page.addInitScript(themeInitScript(theme));
  await gotoHash(page, `#/aggregates?q=${encodeURIComponent(query)}`);
  await expect(page.getByTestId('page-aggregates')).toBeVisible();
}

function readCards(page: Page): Promise<CardMetrics[]> {
  return page.locator(CARD_SELECTOR).evaluateAll((elements) =>
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      const actions = element.querySelector('[data-testid^="card-actions-"]');
      return {
        testId: element.getAttribute('data-testid') ?? '',
        top: rect.top,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
        actionBottom: actions ? actions.getBoundingClientRect().bottom : 0,
      };
    }),
  );
}

function gridColumns(page: Page): Promise<number> {
  return page
    .getByTestId('aggregates-grid')
    .evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(' ').length);
}

function spread(values: number[]): number {
  return Math.max(...values) - Math.min(...values);
}

function rows(cards: CardMetrics[]): CardMetrics[][] {
  const groups = new Map<number, CardMetrics[]>();
  for (const card of cards) {
    const key = Math.round(card.top);
    groups.set(key, [...(groups.get(key) ?? []), card]);
  }
  return [...groups.values()];
}

const AGGREGATES_ROUTE = /\/deck\/api\/aggregates(\?.*)?$/;

async function delayAggregateList(page: Page, delayMs: number): Promise<void> {
  await page.route(AGGREGATES_ROUTE, async (route) => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    await route.continue();
  });
}

async function fulfillAggregateList(page: Page, status: number, body: string): Promise<void> {
  await page.route(AGGREGATES_ROUTE, async (route) => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    await route.fulfill({ status, contentType: 'application/json', body });
  });
}

async function unrouteAggregateList(page: Page): Promise<void> {
  await page.unroute(AGGREGATES_ROUTE);
}

function cardTestId(key: string): string {
  return `card-${core[key].kind}-${core[key].id}`;
}

test('断点 1/2/3 列、同断点等宽且无页面横向溢出', async ({ page }) => {
  const matrix = [
    { width: 390, height: 844, columns: 1 },
    { width: 719, height: 900, columns: 1 },
    { width: 720, height: 900, columns: 2 },
    { width: 1199, height: 900, columns: 2 },
    { width: 1200, height: 900, columns: 3 },
    { width: 1440, height: 900, columns: 3 },
  ] as const;
  for (const item of matrix) {
    await openList(page, { width: item.width, height: item.height }, CORE);
    await expect(page.locator(CARD_SELECTOR)).toHaveCount(6);
    expect(await gridColumns(page), `${item.width} 列数`).toBe(item.columns);
    const cards = await readCards(page);
    expect(spread(cards.map((card) => card.width)), `${item.width} 等宽`).toBeLessThanOrEqual(1);
    await expectNoPageOverflow(page);
  }
});

test('3 张夹具：1/2/3 列等宽、行内等高、390 第 2 张露出', async ({ page }) => {
  for (const item of [
    { width: 390, height: 844, columns: 1 },
    { width: 720, height: 900, columns: 2 },
    { width: 1200, height: 900, columns: 3 },
    { width: 1440, height: 900, columns: 3 },
  ]) {
    await openList(page, { width: item.width, height: item.height }, THREE);
    await expect(page.locator(CARD_SELECTOR)).toHaveCount(3);
    expect(await gridColumns(page), `${item.width} 列数`).toBe(item.columns);
    const cards = await readCards(page);
    expect(spread(cards.map((card) => card.width)), `${item.width} 等宽`).toBeLessThanOrEqual(1);
    for (const row of rows(cards)) {
      expect(spread(row.map((card) => card.top)), `${item.width} 行内 top`).toBeLessThanOrEqual(1);
      expect(
        spread(row.map((card) => card.height)),
        `${item.width} 行内 height`,
      ).toBeLessThanOrEqual(1);
      expect(
        spread(row.map((card) => card.actionBottom)),
        `${item.width} 行内操作区底边`,
      ).toBeLessThanOrEqual(1);
    }
    if (item.width === 390) {
      expect(cards[1].top, '390 第 2 张顶部在第 1 张下方').toBeGreaterThan(cards[0].bottom);
    }
    await expectNoPageOverflow(page);
  }
});

test('720/800/1024/1200/1440 同排等高、操作区底边对齐且最小高 200', async ({ page }) => {
  for (const viewport of [
    { width: 720, height: 900 },
    { width: 800, height: 900 },
    { width: 1024, height: 900 },
    { width: 1200, height: 900 },
    { width: 1440, height: 900 },
  ]) {
    await openList(page, viewport, CORE);
    await expect(page.locator(CARD_SELECTOR)).toHaveCount(6);
    const cards = await readCards(page);
    for (const row of rows(cards)) {
      expect(spread(row.map((card) => card.top)), `${viewport.width} 行内 top`).toBeLessThanOrEqual(
        1,
      );
      expect(
        spread(row.map((card) => card.height)),
        `${viewport.width} 行内 height`,
      ).toBeLessThanOrEqual(1);
      expect(
        spread(row.map((card) => card.actionBottom)),
        `${viewport.width} 行内操作区底边`,
      ).toBeLessThanOrEqual(1);
    }
    for (const card of cards) {
      expect(card.height, `${viewport.width} 最小高 ≥200`).toBeGreaterThanOrEqual(199.5);
    }
    await expectNoPageOverflow(page);
  }
});

test('1440 单一标准卡：无「更多」、类名一致、卡片不裁切焦点环', async ({ page }) => {
  await openList(page, { width: 1440, height: 900 }, CORE);
  await expect(page.locator(CARD_SELECTOR)).toHaveCount(6);
  const classes = await page
    .locator(CARD_SELECTOR)
    .evaluateAll((elements) => elements.map((element) => element.getAttribute('class') ?? ''));
  expect(new Set(classes).size, '五类 + 两种规则子类型同一标准卡').toBe(1);
  for (const value of classes) {
    expect(value).toContain('min-h-[180px]');
    expect(value).toContain('md:min-h-[200px]');
    expect(value).toContain('p-4');
    expect(value).not.toContain('col-span');
  }
  await expect(page.locator('[data-testid^="action-more-aggregate-"]')).toHaveCount(0);
  const overflow = await page
    .locator(CARD_SELECTOR)
    .first()
    .evaluate((element) => getComputedStyle(element).overflow);
  expect(overflow, '卡片不裁切 focus 轮廓').toBe('visible');
  const metrics = await readCards(page);
  const footerTop = await page
    .getByTestId('shell-footer')
    .evaluate((element) => element.getBoundingClientRect().top);
  const rowGroups = rows(metrics);
  console.log(
    `R6-METRIC G4-1440 secondRowBottom=${Math.max(...rowGroups[1].map((card) => card.bottom)).toFixed(1)} footerTop=${footerTop.toFixed(1)} heightSpread=${spread(metrics.map((card) => card.height)).toFixed(1)}`,
  );
});

test('hover 与 focus-visible 只改样式，不改变卡片宽高', async ({ page }) => {
  await openList(page, { width: 1440, height: 900 }, CORE);
  const card = page.locator(CARD_SELECTOR).first();
  const before = await card.boundingBox();
  await card.hover();
  const afterHover = await card.boundingBox();
  expect(Math.abs((afterHover?.width ?? 0) - (before?.width ?? 0))).toBeLessThanOrEqual(1);
  expect(Math.abs((afterHover?.height ?? 0) - (before?.height ?? 0))).toBeLessThanOrEqual(1);
  await page.mouse.move(0, 0);
  const copy = card.locator('[data-testid^="card-actions-"] button').first();
  await copy.focus();
  const afterFocus = await card.boundingBox();
  expect(Math.abs((afterFocus?.width ?? 0) - (before?.width ?? 0))).toBeLessThanOrEqual(1);
  expect(Math.abs((afterFocus?.height ?? 0) - (before?.height ?? 0))).toBeLessThanOrEqual(1);
  await expectNoPageOverflow(page);
});

test('390 操作区换行不溢出、按钮点击目标 ≥40px', async ({ page }) => {
  await openList(page, { width: 390, height: 844 }, CORE);
  await expect(page.locator(CARD_SELECTOR)).toHaveCount(6);
  const cards = await page.locator(CARD_SELECTOR).evaluateAll((elements) =>
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      const actions = element.querySelector('[data-testid^="card-actions-"]') as HTMLElement;
      const controlHeights = [...actions.querySelectorAll<HTMLElement>('button, a')].map(
        (control) => control.getBoundingClientRect().height,
      );
      return {
        top: rect.top,
        bottom: rect.bottom,
        height: rect.height,
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
        actionBottom: actions.getBoundingClientRect().bottom,
        actionScrollWidth: actions.scrollWidth,
        actionClientWidth: actions.clientWidth,
        controlHeights,
      };
    }),
  );
  for (const card of cards) {
    expect(card.height, '390 最小高 ≥180').toBeGreaterThanOrEqual(179.5);
    expect(card.scrollWidth, '卡片不横向溢出').toBeLessThanOrEqual(card.clientWidth + 1);
    expect(card.actionScrollWidth, '操作区不横向溢出').toBeLessThanOrEqual(
      card.actionClientWidth + 1,
    );
    expect(card.actionBottom, '操作区在卡片内').toBeLessThanOrEqual(card.bottom + 0.5);
    for (const height of card.controlHeights) {
      expect(height, '390 点击目标 ≥40px').toBeGreaterThanOrEqual(39.5);
    }
  }
  const footerTop = await page
    .getByTestId('shell-footer')
    .evaluate((element) => element.getBoundingClientRect().top);
  console.log(
    `R6-METRIC G4-390 firstCardBottom=${cards[0].bottom.toFixed(1)} secondCardTop=${cards[1].top.toFixed(1)} footerTop=${footerTop.toFixed(1)}`,
  );
  expect(cards[1].top, '第 2 张卡在第 1 张下方').toBeGreaterThan(cards[0].bottom);
  await expectNoPageOverflow(page);
});

test('类型操作齐全、可访问名含聚合名称、profile 编辑器入口正确', async ({ page }) => {
  const cases = [
    { key: 'rulesProxy', action: '规则格式' },
    { key: 'rulesReplace', action: null },
    { key: 'tvbox', action: '体检' },
    { key: 'ai', action: '网关信息' },
    { key: 'profile', action: null },
    { key: 'bookSource', action: null },
  ] as const;
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await openList(page, viewport, CORE);
    for (const item of cases) {
      const fixture = core[item.key];
      const card = page.getByTestId(cardTestId(item.key));
      await expect(card, `${item.key} 卡片可见`).toBeVisible();
      await expect(card.getByRole('button', { name: '接入' })).toBeVisible();
      await expect(card.getByRole('button', { name: `删除聚合 ${fixture.name}` })).toBeVisible();
      await expect(card.getByRole('button', { name: '编辑', exact: true })).toBeVisible();
      await expect(card.getByRole('switch', { name: fixture.name })).toBeVisible();
      const copyAria = await card
        .locator('[data-testid^="card-actions-"] button')
        .first()
        .getAttribute('aria-label');
      expect(copyAria, `${item.key} 复制按钮可访问名`).toContain(fixture.name);
      if (item.action) {
        await expect(card.getByRole('button', { name: item.action })).toBeVisible();
      }
      if (item.action === null) {
        await expect(card.getByRole('button', { name: '规则格式' })).toHaveCount(0);
      }
      if (item.key === 'profile') {
        await expect(card.getByRole('link', { name: '编辑器' })).toHaveAttribute(
          'href',
          `#/profile/${fixture.id}`,
        );
      }
    }
  }
});

test('substore：collection 夹具下为同一标准卡，格式操作打开订阅链接对话框', async ({ page }) => {
  const suffix = compactSuffix();
  const fixture = await trackAggregate({
    name: `${PREFIX}订阅-格式聚合`,
    slug: `r6t${suffix}agg-substore`,
    kind: 'substore',
    collection: `${PREFIX}虚构组合`,
    accessToken: crypto.randomBytes(16).toString('hex'),
  });
  try {
    await openList(page, { width: 390, height: 844 }, `${PREFIX}订阅-`);
    const card = page.getByTestId(`card-substore-${fixture.id}`);
    await expect(card).toBeVisible();
    await expect(card.getByText('受保护', { exact: true })).toBeVisible();
    const className = (await card.getAttribute('class')) ?? '';
    expect(className).toContain('min-h-[180px]');
    expect(className).toContain('md:min-h-[200px]');
    expect(className).not.toContain('col-span');
    const controlHeights = await card
      .locator('[data-testid^="card-actions-"] button, [data-testid^="card-actions-"] a')
      .evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().height));
    for (const height of controlHeights) {
      expect(height, 'substore 卡 390 点击目标 ≥40px').toBeGreaterThanOrEqual(39.5);
    }
    await card.getByRole('button', { name: '格式', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '订阅链接' });
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expectNoPageOverflow(page);
  } finally {
    const response = await api.delete(`${BASE_PATH}/api/aggregates/${fixture.id}`);
    expect([200, 204, 404], '清理 substore 夹具').toContain(response.status());
    const index = createdAggregates.findIndex((item) => item.id === fixture.id);
    if (index >= 0) createdAggregates.splice(index, 1);
  }
});

test('启停开关调用真实接口，请求前后卡片几何不变', async ({ page }) => {
  await openList(page, { width: 1440, height: 900 }, CORE);
  const card = page.getByTestId(cardTestId('ai'));
  const toggle = card.getByRole('switch');
  const before = await card.boundingBox();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await expect(card).toContainText('已停用');
  const after = await card.boundingBox();
  expect(
    Math.abs((after?.width ?? 0) - (before?.width ?? 0)),
    '启停后宽度不变',
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs((after?.height ?? 0) - (before?.height ?? 0)),
    '启停后高度不变',
  ).toBeLessThanOrEqual(1);
  await toggle.focus();
  await page.keyboard.press('Space');
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
});

test('启停请求中：开关禁用可见、文案与卡片几何不变，成功后更新', async ({ page }) => {
  await openList(page, { width: 1440, height: 900 }, CORE);
  const card = page.getByTestId(cardTestId('tvbox'));
  const toggle = card.getByRole('switch');
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  const before = await card.boundingBox();
  await page.route(/\/deck\/api\/aggregates\/\d+\/enabled$/, async (route) => {
    if (route.request().method() !== 'PATCH') {
      await route.continue();
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 1200));
    await route.continue();
  });
  await toggle.click();
  await expect(toggle).toBeDisabled();
  await expect(toggle).toBeVisible();
  await expect(card).toContainText('已发布');
  const during = await card.boundingBox();
  expect(
    Math.abs((during?.width ?? 0) - (before?.width ?? 0)),
    '启停中宽度不变',
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs((during?.height ?? 0) - (before?.height ?? 0)),
    '启停中高度不变',
  ).toBeLessThanOrEqual(1);
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await expect(card).toContainText('已停用');
  await page.unroute(/\/deck\/api\/aggregates\/\d+\/enabled$/);
  await toggle.focus();
  await page.keyboard.press('Space');
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
});

test('长名称/路径单行截断、元信息最多两行且 title 为全文', async ({ page }) => {
  await openList(page, { width: 390, height: 844 }, CORE);
  const fixture = core.rulesProxy;
  const card = page.getByTestId(cardTestId('rulesProxy'));
  const heading = card.getByRole('heading', { name: LONG_NAME });
  await expect(heading).toHaveAttribute('title', LONG_NAME);
  const headingStyle = await heading.evaluate((element) => ({
    whiteSpace: getComputedStyle(element).whiteSpace,
    textOverflow: getComputedStyle(element).textOverflow,
    scrollWidth: element.scrollWidth,
    clientWidth: element.clientWidth,
  }));
  expect(headingStyle.whiteSpace).toBe('nowrap');
  expect(headingStyle.textOverflow).toBe('ellipsis');
  expect(headingStyle.scrollWidth, '长名称被截断而非撑破').toBeGreaterThan(
    headingStyle.clientWidth + 1,
  );
  const path = card.locator('p.font-mono');
  const pathText = (await path.textContent()) ?? '';
  expect(pathText).toContain(fixture.slug);
  await expect(path).toHaveAttribute('title', pathText);
  const pathStyle = await path.evaluate((element) => ({
    whiteSpace: getComputedStyle(element).whiteSpace,
    textOverflow: getComputedStyle(element).textOverflow,
  }));
  expect(pathStyle.whiteSpace).toBe('nowrap');
  expect(pathStyle.textOverflow).toBe('ellipsis');
  const meta = card.locator('p.line-clamp-2');
  const metaText = (await meta.textContent()) ?? '';
  await expect(meta).toHaveAttribute('title', metaText);
  const lineClamp = await meta.evaluate((element) => getComputedStyle(element).webkitLineClamp);
  expect(lineClamp).toBe('2');
});

test('MCP 标签显示「MCP 聚合 / 独立页」，不出现裸 —，入口到达独立页', async ({ page }) => {
  await openList(page, { width: 1440, height: 900 }, CORE);
  const chip = page.getByTestId('filter-mcp');
  await expect(chip).toContainText('MCP 聚合');
  await expect(chip).toContainText('独立页');
  await expect(chip).not.toHaveText(/—/);
  await expect(chip).toHaveAttribute('title', /MCP 聚合在独立页面管理/);
  await expect(chip).toHaveAttribute('aria-label', /MCP 聚合/);
  await expect(chip).toHaveAttribute('aria-label', /独立页/);
  await expect(page.getByTestId('page-aggregates')).not.toContainText('MCP —');
  const tablist = page.getByRole('tablist', { name: '聚合类型' });
  await expect(tablist).not.toContainText('—');
  const tabTexts = await tablist.getByRole('tab').allTextContents();
  for (const text of tabTexts) {
    if (!text.includes('MCP')) expect(text, `类型标签保持数字计数：${text}`).toMatch(/\d+$/);
  }
  await chip.click();
  await expect(page).toHaveURL(/kind=mcp/);
  await expect(chip).toHaveAttribute('aria-selected', 'true');
  const panel = page.getByTestId('state-mcp-panel');
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('MCP 聚合在独立页面管理');
  await expect(panel).toContainText('MCP 聚合不在本页计数');
  await expect(panel.getByRole('link', { name: '打开 MCP 聚合' })).toHaveAttribute(
    'href',
    '#/aggregates/mcp',
  );
  await expectNoPageOverflow(page);
  await page.getByRole('tab', { name: /^全部/ }).click();
  await expect(page.getByTestId('aggregates-grid')).toBeVisible();
  await expect(page).not.toHaveURL(/kind=mcp/);
});

test('状态：骨架与真实网格同列、错误态可重试', async ({ page }) => {
  await loginApi(page.request);
  await page.setViewportSize({ width: 1440, height: 900 });
  await delayAggregateList(page, 1500);
  await gotoHash(page, `#/aggregates?q=${encodeURIComponent(CORE)}`);
  const loading = page.getByTestId('state-loading');
  await expect(loading).toBeVisible();
  expect(
    await loading.evaluate(
      (element) => getComputedStyle(element).gridTemplateColumns.split(' ').length,
    ),
    '骨架与真实网格同为三列',
  ).toBe(3);
  const skeletons = loading.locator(':scope > div');
  await expect(skeletons).toHaveCount(6);
  const skeletonMetrics = await skeletons.evaluateAll((elements) =>
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return { width: rect.width, height: rect.height };
    }),
  );
  expect(spread(skeletonMetrics.map((item) => item.width)), '骨架等宽').toBeLessThanOrEqual(1);
  for (const skeleton of skeletonMetrics) {
    expect(skeleton.height, '骨架最小高 ≥200').toBeGreaterThanOrEqual(199.5);
  }
  await expect(page.locator(CARD_SELECTOR)).toHaveCount(6);

  await unrouteAggregateList(page);
  await fulfillAggregateList(page, 500, JSON.stringify({ error: 'R6-T 模拟聚合接口失败' }));
  await page.reload();
  await expect(page.getByTestId('state-error')).toBeVisible();
  await expect(page.getByRole('button', { name: '重试' })).toBeVisible();
  await expectNoPageOverflow(page);
  await unrouteAggregateList(page);
});

test('状态：筛选无命中与页面空态', async ({ page }) => {
  await loginApi(page.request);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoHash(page, `#/aggregates?q=${encodeURIComponent(`${CORE}no-match-xyz`)}`);
  // 之前一次请求可能被 React Query 缓存；整页重载后重新取数，才进入筛选无命中态。
  await page.reload();
  await expect(page.getByTestId('state-filtered-empty')).toBeVisible();
  await expect(page.getByRole('link', { name: '查看全部聚合' })).toHaveAttribute(
    'href',
    '#/aggregates',
  );
  await expectNoPageOverflow(page);

  await fulfillAggregateList(page, 200, JSON.stringify({ items: [], formats: [] }));
  await gotoHash(page, '#/aggregates');
  await page.reload();
  await expect(page.getByTestId('state-empty')).toBeVisible();
  await expect(page.getByTestId('state-empty')).toContainText('还没有聚合配置');
  await expect(
    page.getByTestId('state-empty').getByRole('button', { name: '新建聚合' }),
  ).toBeVisible();
  await expectNoPageOverflow(page);
  await unrouteAggregateList(page);
});

test('刷新时保留现有卡片、不闪骨架，卡片几何不变', async ({ page }) => {
  await openList(page, { width: 1440, height: 900 }, CORE);
  await expect(page.locator(CARD_SELECTOR)).toHaveCount(6);
  const before = await readCards(page);
  await delayAggregateList(page, 1200);
  const refresh = page.getByRole('button', { name: '刷新' });
  await refresh.click();
  await expect(refresh, '刷新中按钮 loading').toHaveAttribute('aria-busy', 'true');
  await expect(page.getByTestId('state-loading'), '刷新不闪骨架').toHaveCount(0);
  await expect(page.locator(CARD_SELECTOR)).toHaveCount(6);
  const during = await readCards(page);
  for (const [index, card] of during.entries()) {
    expect(
      Math.abs(card.width - before[index].width),
      `刷新中第 ${index + 1} 张宽度不变`,
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs(card.height - before[index].height),
      `刷新中第 ${index + 1} 张高度不变`,
    ).toBeLessThanOrEqual(1);
  }
  await expect(refresh).not.toHaveAttribute('aria-busy', 'true');
  await expect(refresh).toBeEnabled();
  await unrouteAggregateList(page);
  await expectNoPageOverflow(page);
});

test('键盘：Tab 顺序为开关 → 复制 → 接入 → 类型操作 → 删除 → 编辑，焦点环可见', async ({
  page,
}) => {
  await openList(page, { width: 1440, height: 900 }, CORE);
  const card = page.getByTestId(cardTestId('rulesProxy'));
  await card.getByRole('switch').focus();
  const sequence: string[] = [];
  for (let step = 0; step < 6; step += 1) {
    await page.keyboard.press('Tab');
    sequence.push(
      await page.evaluate(() => {
        const active = document.activeElement as HTMLElement | null;
        return (
          active?.getAttribute('aria-label') || active?.textContent?.trim() || active?.tagName || ''
        );
      }),
    );
  }
  expect(sequence[0]).toContain('复制受保护链接');
  expect(sequence[1]).toContain('接入');
  expect(sequence[2]).toContain('规则格式');
  expect(sequence[3]).toContain('删除');
  expect(sequence[4]).toContain('编辑');
  const outline = await page.evaluate(() => {
    const style = getComputedStyle(document.activeElement as Element);
    return { width: style.outlineWidth, style: style.outlineStyle };
  });
  expect(outline.style, '焦点环可见').not.toBe('none');
  expect(Number.parseFloat(outline.width), '焦点环 ≥2px').toBeGreaterThanOrEqual(2);
});

test('深色主题下 1440/390 列数、等宽与无横向溢出不变', async ({ page }) => {
  for (const item of [
    { width: 1440, height: 900, columns: 3 },
    { width: 390, height: 844, columns: 1 },
  ]) {
    await openList(page, item, CORE, 'dark');
    await expect(page.locator(CARD_SELECTOR)).toHaveCount(6);
    expect(await gridColumns(page), `深色 ${item.width} 列数`).toBe(item.columns);
    const cards = await readCards(page);
    expect(spread(cards.map((card) => card.width)), `深色 ${item.width} 等宽`).toBeLessThanOrEqual(
      1,
    );
    await expectNoPageOverflow(page);
  }
});

test('20 张卡（含旧 compact 索引）保持同一标准卡与三列等宽', async ({ page }) => {
  await openList(page, { width: 1440, height: 900 }, BULK);
  await expect(page.locator(CARD_SELECTOR)).toHaveCount(20);
  expect(await gridColumns(page), '20 张三列').toBe(3);
  const cards = await readCards(page);
  expect(spread(cards.map((card) => card.width)), '20 张等宽').toBeLessThanOrEqual(1);
  for (const row of rows(cards)) {
    expect(spread(row.map((card) => card.top)), '20 张行内 top').toBeLessThanOrEqual(1);
    expect(spread(row.map((card) => card.height)), '20 张行内 height').toBeLessThanOrEqual(1);
    expect(spread(row.map((card) => card.actionBottom)), '20 张行内操作区底边').toBeLessThanOrEqual(
      1,
    );
  }
  for (const card of cards) {
    expect(card.height, '20 张最小高 ≥200').toBeGreaterThanOrEqual(199.5);
  }
  const classes = await page
    .locator(CARD_SELECTOR)
    .evaluateAll((elements) => elements.map((element) => element.getAttribute('class') ?? ''));
  expect(new Set(classes).size, '20 张同一卡形态').toBe(1);
  for (const index of [2, 3, 8, 9]) {
    expect(classes[index], `第 ${index + 1} 张与首张同形态`).toBe(classes[0]);
  }
  await expectNoPageOverflow(page);
});
