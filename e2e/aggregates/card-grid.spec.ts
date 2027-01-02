import crypto from 'node:crypto';
import {
  e2eApiContext,
  expect,
  test,
  type APIRequestContext,
  type Locator,
  type Page,
} from '../helpers/playwright';
import {
  BASE_PATH,
  createAggregate,
  createResource,
  deleteEntity,
  expectNoFixtureResidue,
  expectNoPageOverflow,
  gotoHash,
  loginApi,
  seedSubstoreAggregate,
  themeInitScript,
  uniqueSuffix,
  type AggregateFixture,
  type ResourceFixture,
} from '../helpers/e2e-helpers';

/*
 * 2.4.0 聚合页统一卡片 + MCP 并入回归（01 §5 / 02 §1–§7）：
 * - 1/2/3 列等宽、同排等高、操作区底边对齐、390 不溢出、按钮点击目标 ≥40px；
 * - 单一标准卡（CardShell，无 compact / 无「更多」）、长文本截断 + title、类型操作齐全；
 * - 类型筛选为 role=group + aria-pressed；MCP 计数为真实 items.length、加载/失败不显示假 0；
 * - MCP 卡与普通聚合卡同网格，最小高 260/280、overflow: clip；#/aggregates?kind=mcp 只显示 MCP；
 * - 状态（骨架/错误/筛选无命中）、深浅色、键盘 Tab 顺序。
 * 只使用临时 DATA_DIR 与 R6-T- 前缀虚构夹具，结束后删除自建对象。
 * 注：E2E 用 SUBSTORE_EMBEDDED=false 且无订阅引擎，API 创建 substore 聚合会同步
 * Sub-Store 组合订阅并失败，因此 substore 夹具直接写入临时 DATA_DIR 测试库的
 * aggregates + aggregate_access_keys（带 accessToken，不写已废弃的明文旧列）；
 * 读接口与受保护徽标仍走真实服务。substore 用例在测试内创建并立即删除，不影响
 * 其他计数用例。
 */

const PREFIX = `R6-T-${uniqueSuffix()}-`;
const CORE = `${PREFIX}核心-`;
const BULK = `${PREFIX}批量-`;
const THREE = `${PREFIX}三张-`;
const MCP_NAME = `${PREFIX}MCP聚合`;
const LONG_NAME = `${CORE}${'超长聚合名称'.repeat(9)}`;
const CARD_SELECTOR = '[data-testid="page-aggregates"] article[data-testid^="card-"]';
const MCP_AGGREGATIONS_ROUTE = /\/api\/v1\/mcp\/aggregations(\?.*)?$/;
const EMPTY_PAGINATION = { page: 1, pageSize: 50, total: 0, totalPages: 1, hasMore: false };

let api: APIRequestContext;
const resources: ResourceFixture[] = [];
let core: Record<string, AggregateFixture> = {};
const createdAggregates: AggregateFixture[] = [];
let mcpAggregation: { id: number; name: string; slug: string } | null = null;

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
    content: 'DOMAIN-SUFFIX,r6.example.com,PROXY\n',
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
    },
    enabled: true,
  });
  return { ruleProxy, ruleReplace, tvbox, aiModel };
}

function aiAggregateConfig(resourceId: number) {
  return {
    mode: 'primary_backup',
    targets: [{ resourceId, model: 'r6-test-model', type: 'chat', mapping: 'r6-test-model' }],
  };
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
      config: aiAggregateConfig(seeds.aiModel.id),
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

async function seedMcpAggregation(): Promise<{ id: number; name: string; slug: string }> {
  const response = await api.post(`${BASE_PATH}/api/v1/mcp/aggregations`, {
    data: { name: MCP_NAME, slug: `r6t${compactSuffix()}mcp-agg` },
  });
  expect(response.status(), await response.text()).toBe(201);
  const payload = (await response.json()) as {
    data: { aggregation: { id: number; name: string; slug: string } };
  };
  return payload.data.aggregation;
}

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
  const seeds = await seedResources();
  await seedCore(seeds);
  await seedBulk();
  await seedThree();
  mcpAggregation = await seedMcpAggregation();
});

test.afterAll(async () => {
  const mcpFixture = mcpAggregation;
  if (mcpFixture) {
    const response = await api.delete(
      `${BASE_PATH}/api/v1/mcp/aggregations/${mcpFixture.id}?confirm=true`,
    );
    expect([200, 204, 404], '清理 R6-T- 测试 MCP 聚合').toContain(response.status());
  }
  for (const aggregate of createdAggregates) {
    const response = await deleteEntity(api, `${BASE_PATH}/api/v1/aggregates/${aggregate.id}`);
    expect([200, 204, 404], '清理 R6-T- 测试聚合').toContain(response.status);
  }
  for (const resource of resources) {
    const response = await deleteEntity(api, `${BASE_PATH}/api/v1/resources/${resource.id}`);
    expect([200, 204, 404], '清理 R6-T- 测试资源').toContain(response.status);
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

const AGGREGATES_ROUTE = /\/api\/v1\/aggregates(\?.*)?$/;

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

async function fulfillMcpList(page: Page, status: number, body: string): Promise<void> {
  await page.route(MCP_AGGREGATIONS_ROUTE, async (route) => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    await route.fulfill({ status, contentType: 'application/json', body });
  });
}

async function unrouteMcpList(page: Page): Promise<void> {
  await page.unroute(MCP_AGGREGATIONS_ROUTE);
}

/** 2.6.0 卡片自动高度，最小高来自 `--sd-card-min-h`：≥720 280、<720 260。 */
function cardHeightToken(page: Page): Promise<number> {
  return page.evaluate(() =>
    Number.parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue('--sd-card-min-h'),
    ),
  );
}

function cardTestId(key: string): string {
  return `card-${core[key].kind}-${core[key].id}`;
}

test('断点 1/2/3 列、同断点等宽且无页面横向溢出', async ({ page }) => {
  const matrix = [
    { width: 390, height: 844, columns: 1 },
    { width: 719, height: 900, columns: 1 },
    { width: 720, height: 900, columns: 2 },
    { width: 800, height: 900, columns: 2 },
    { width: 1024, height: 900, columns: 2 },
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

test('720/800/1024/1200/1440 同排等高、操作区底边对齐且不小于最小高 280', async ({ page }) => {
  for (const viewport of [
    { width: 720, height: 900 },
    { width: 800, height: 900 },
    { width: 1024, height: 900 },
    { width: 1200, height: 900 },
    { width: 1440, height: 900 },
  ]) {
    await openList(page, viewport, CORE);
    await expect(page.locator(CARD_SELECTOR)).toHaveCount(6);
    const fixedHeight = await cardHeightToken(page);
    expect(fixedHeight, `${viewport.width} 最小高`).toBeCloseTo(280, 1);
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
      expect(card.height, `${viewport.width} 不小于最小高`).toBeGreaterThanOrEqual(fixedHeight - 1);
    }
    await expectNoPageOverflow(page);
  }
});

test('1440 单一标准卡：无「更多」、类名一致、固定高度且 overflow: clip', async ({ page }) => {
  await openList(page, { width: 1440, height: 900 }, CORE);
  await expect(page.locator(CARD_SELECTOR)).toHaveCount(6);
  const classes = await page
    .locator(CARD_SELECTOR)
    .evaluateAll((elements) => elements.map((element) => element.getAttribute('class') ?? ''));
  expect(new Set(classes).size, '五类 + 两种规则子类型同一标准卡').toBe(1);
  for (const value of classes) {
    expect(value).toContain('sd-card');
    expect(value).not.toContain('col-span');
    expect(value).not.toContain('min-h-[180px]');
    expect(value).not.toContain('md:min-h-[200px]');
  }
  await expect(page.locator('[data-testid^="action-more-aggregate-"]')).toHaveCount(0);
  const firstCard = page.locator(CARD_SELECTOR).first();
  const overflow = await firstCard.evaluate((element) => getComputedStyle(element).overflow);
  expect(overflow, '卡片溢出由 overflow: clip 裁切').toBe('clip');
  const fixedHeight = await cardHeightToken(page);
  expect(fixedHeight, '≥720 最小高 280').toBeCloseTo(280, 1);
  const metrics = await readCards(page);
  for (const card of metrics) {
    expect(card.height, '卡片不小于最小高').toBeGreaterThanOrEqual(fixedHeight - 1);
  }
  const rightActions = await firstCard
    .locator('.sd-card-actions-right [data-testid]')
    .evaluateAll((elements) =>
      elements.map((element) => element.getAttribute('data-testid') ?? ''),
    );
  expect(rightActions, '右槽只有删除 + 编辑').toHaveLength(2);
  expect(rightActions[0]).toMatch(/^action-delete-/);
  expect(rightActions[1], '编辑在最右').toMatch(/^action-edit-/);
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

test('390 操作区不换行不溢出、最小高 260、按钮点击目标 ≥40px', async ({ page }) => {
  await openList(page, { width: 390, height: 844 }, CORE);
  await expect(page.locator(CARD_SELECTOR)).toHaveCount(6);
  const fixedHeight = await cardHeightToken(page);
  expect(fixedHeight, '<720 最小高 260').toBeCloseTo(260, 1);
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
        actionFlexWrap: getComputedStyle(actions).flexWrap,
        controlHeights,
      };
    }),
  );
  for (const card of cards) {
    expect(card.height, '390 固定高度').toBeGreaterThanOrEqual(fixedHeight - 1);
    expect(card.actionFlexWrap, '390 操作区不换行').toBe('nowrap');
    expect(card.scrollWidth, '卡片不横向溢出').toBeLessThanOrEqual(card.clientWidth + 1);
    expect(card.actionScrollWidth, '操作区不横向溢出').toBeLessThanOrEqual(
      card.actionClientWidth + 1,
    );
    expect(card.actionBottom, '操作区在卡片内').toBeLessThanOrEqual(card.bottom + 0.5);
    for (const height of card.controlHeights) {
      expect(height, '390 点击目标 ≥40px').toBeGreaterThanOrEqual(39.5);
    }
  }
  const switchHeights = await page
    .locator(`${CARD_SELECTOR} [role="switch"]`)
    .evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().height));
  expect(switchHeights, '6 张卡都有启停开关').toHaveLength(cards.length);
  for (const height of switchHeights) {
    expect(height, '390 启停开关命中区 ≥40px').toBeGreaterThanOrEqual(39.5);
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
    { key: 'ai', action: /接入信息/ },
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
      if (item.key === 'ai') {
        // AI 卡按 02 §3.4 不再有通用「接入」；接入信息为 AI 专属入口。
        await expect(card.getByTestId(`action-connect-${fixture.id}`)).toHaveCount(0);
        await expect(card.getByTestId(`action-access-ai-${fixture.id}`)).toBeVisible();
      }
      await expect(card.getByTestId(`action-connect-${fixture.id}`)).toHaveCount(0);
      await expect(card.getByRole('button', { name: `删除聚合 ${fixture.name}` })).toBeVisible();
      await expect(card.getByRole('button', { name: `编辑聚合 ${fixture.name}` })).toBeVisible();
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
  const fixture = await seedSubstoreAggregate(api, {
    name: `${PREFIX}订阅-格式聚合`,
    slug: `r6t${suffix}agg-substore`,
    accessToken: crypto.randomBytes(16).toString('hex'),
  });
  createdAggregates.push(fixture);
  try {
    await openList(page, { width: 390, height: 844 }, `${PREFIX}订阅-`);
    const card = page.getByTestId(`card-substore-${fixture.id}`);
    await expect(card).toBeVisible();
    await expect(card.getByText('受保护', { exact: true })).toBeVisible();
    const className = (await card.getAttribute('class')) ?? '';
    expect(className).toContain('sd-card');
    expect(className).not.toContain('min-h-[180px]');
    expect(className).not.toContain('md:min-h-[200px]');
    expect(className).not.toContain('col-span');
    const fixedHeight = await cardHeightToken(page);
    expect(fixedHeight, '<720 最小高 260').toBeCloseTo(260, 1);
    expect(
      (await card.boundingBox())?.height ?? 0,
      'substore 卡不小于最小高',
    ).toBeGreaterThanOrEqual(fixedHeight - 1);
    const controlHeights = await card
      .locator('[data-testid^="card-actions-"] button, [data-testid^="card-actions-"] a')
      .evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().height));
    for (const height of controlHeights) {
      expect(height, 'substore 卡 390 点击目标 ≥40px').toBeGreaterThanOrEqual(39.5);
    }
    await card.getByRole('button', { name: `查看聚合格式 ${fixture.name}` }).click();
    const dialog = page.getByRole('dialog', { name: '订阅链接' });
    await expect(dialog).toBeVisible();
    const cacheSection = dialog.locator('section[aria-labelledby="aggregate-content-cache-title"]');
    await expect(cacheSection.getByText('暂无内容快照')).toBeVisible();
    const clearButton = cacheSection.getByRole('button', { name: '清除内容快照' });
    await expect(clearButton).toHaveAttribute('aria-disabled', 'true');
    expect(
      (await clearButton.boundingBox())?.height ?? 0,
      '390 清除按钮 ≥40px',
    ).toBeGreaterThanOrEqual(39.5);
    expect(
      await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
      '390 对话框无横向溢出',
    ).toBe(true);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expectNoPageOverflow(page);
  } finally {
    const response = await deleteEntity(api, `${BASE_PATH}/api/v1/aggregates/${fixture.id}`);
    expect([200, 204, 404], '清理 substore 夹具').toContain(response.status);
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
  await expect(card).toContainText('停用');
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
  await page.route(/\/api\/v1\/aggregates\/\d+\/enabled$/, async (route) => {
    if (route.request().method() !== 'PUT') {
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
  await expect(card).toContainText('停用');
  await page.unroute(/\/api\/v1\/aggregates\/\d+\/enabled$/);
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
  const meta = card.locator('.sd-card-desc');
  const metaText = (await meta.textContent()) ?? '';
  await expect(meta).toHaveAttribute('title', metaText);
  const lineClamp = await meta.evaluate((element) => getComputedStyle(element).webkitLineClamp);
  expect(lineClamp).toBe('2');
});

async function assertMcpCardStandardChrome(page: Page, fixture: { id: number }): Promise<Locator> {
  // 2.4.0 后 MCP 聚合只在 kind=mcp 独立网格展示，仍是同一标准卡外框与固定高度。
  await gotoHash(page, '#/aggregates?kind=mcp');
  const mcpCard = page.getByTestId(`card-mcp-${fixture.id}`);
  await expect(
    page.getByTestId('aggregates-grid').getByTestId(`card-mcp-${fixture.id}`),
  ).toBeVisible();
  const classes = await page
    .locator(CARD_SELECTOR)
    .evaluateAll((elements) => elements.map((element) => element.getAttribute('class') ?? ''));
  expect(classes.length, 'MCP 筛选下只渲染 MCP 卡').toBeGreaterThan(0);
  expect(new Set(classes).size, 'MCP 卡片使用同一标准卡').toBe(1);
  for (const value of classes) expect(value).toContain('sd-card');
  const fixedHeight = await cardHeightToken(page);
  expect(fixedHeight, '≥720 最小高 280').toBeCloseTo(280, 1);
  expect((await mcpCard.boundingBox())?.height ?? 0, 'MCP 卡不小于最小高').toBeGreaterThanOrEqual(
    fixedHeight - 1,
  );
  expect(
    await mcpCard.evaluate((element) => getComputedStyle(element).overflow),
    'MCP 卡 overflow: clip',
  ).toBe('clip');
  const rightActions = await mcpCard
    .locator('.sd-card-actions-right [data-testid]')
    .evaluateAll((elements) =>
      elements.map((element) => element.getAttribute('data-testid') ?? ''),
    );
  expect(rightActions, 'MCP 卡右槽删除在左、编辑在右').toEqual([
    `action-delete-${fixture.id}`,
    `action-edit-${fixture.id}`,
  ]);
  await expect(mcpCard.getByTestId(`action-toggle-${fixture.id}`)).toBeVisible();
  return mcpCard;
}

async function assertMcpCardPhoneGeometry(page: Page, fixture: { id: number }): Promise<void> {
  // 390：同一 MCP 卡固定 232，操作区不换行、点击目标 ≥40px。
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  const mcpCard = page.getByTestId(`card-mcp-${fixture.id}`);
  const phoneHeight = await cardHeightToken(page);
  expect(phoneHeight, '<720 最小高 260').toBeCloseTo(260, 1);
  await expect(page.getByTestId('page-aggregates')).toBeVisible();
  await expect(mcpCard).toBeVisible();
  expect(
    (await mcpCard.boundingBox())?.height ?? 0,
    '390 MCP 卡不小于最小高',
  ).toBeGreaterThanOrEqual(phoneHeight - 1);
  const actions = mcpCard.getByTestId(`card-actions-${fixture.id}`);
  await expect(actions).toBeVisible();
  expect(await actions.evaluate((element) => getComputedStyle(element).flexWrap)).toBe('nowrap');
  const controlHeights = await actions
    .locator('button, a')
    .evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().height));
  for (const height of controlHeights) {
    expect(height, 'MCP 卡 390 点击目标 ≥40px').toBeGreaterThanOrEqual(39.5);
  }
  const switchHeight = await mcpCard
    .getByRole('switch')
    .evaluate((element) => element.getBoundingClientRect().height);
  expect(switchHeight, 'MCP 卡 390 启停开关命中区 ≥40px').toBeGreaterThanOrEqual(39.5);
  await expectNoPageOverflow(page);
}

test('MCP 聚合独立筛选：计数来自接口、「全部」不混排、kind=mcp 只显示 MCP 卡', async ({ page }) => {
  expect(mcpAggregation, 'MCP 聚合夹具已创建').not.toBeNull();
  const fixture = mcpAggregation!;
  await openList(page, { width: 1440, height: 900 }, CORE);
  const group = page.getByRole('group', { name: '聚合类型筛选' });
  await expect(group).toBeVisible();
  await expect(page.getByRole('radiogroup', { name: '聚合类型' })).toHaveCount(0);
  const chip = page.getByTestId('filter-mcp');
  await expect(chip).toHaveAttribute('aria-pressed', 'false');
  await expect(chip).not.toHaveText(/—/);
  const listResponse = await api.get(`${BASE_PATH}/api/v1/mcp/aggregations`);
  expect(listResponse.status()).toBe(200);
  const mcpTotal = ((await listResponse.json()) as { pagination: { total: number } }).pagination
    .total;
  expect(mcpTotal, 'MCP 计数来自真实接口').toBeGreaterThanOrEqual(1);
  await expect(chip).toContainText(String(mcpTotal));
  await expect(page.getByTestId('filter-all')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId(`card-mcp-${fixture.id}`)).toHaveCount(0);
  await expect(page.getByTestId(cardTestId('rulesProxy'))).toBeVisible();

  // MCP 筛选：URL kind=mcp，只显示 MCP 卡，chip 的 aria-pressed 跟随。
  await chip.click();
  await expect(page).toHaveURL(/kind=mcp/);
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('filter-all')).toHaveAttribute('aria-pressed', 'false');
  const mcpCard = await assertMcpCardStandardChrome(page, fixture);
  await expect(page.locator('[data-testid^="card-mcp-"]')).toHaveCount(mcpTotal);
  await expect(
    page.locator(
      '[data-testid^="card-rules-"], [data-testid^="card-ai-"], [data-testid^="card-tvbox-"], [data-testid^="card-profile-"], [data-testid^="card-book_source-"], [data-testid^="card-substore-"]',
    ),
  ).toHaveCount(0);
  await expect(mcpCard).toBeVisible();
  await expectNoPageOverflow(page);

  await assertMcpCardPhoneGeometry(page, fixture);

  await page.getByTestId('filter-all').click();
  await expect(page).not.toHaveURL(/kind=mcp/);
  await expect(page.getByTestId('aggregates-grid')).toBeVisible();
});

test('M9：warning 对象不崩溃、卡片无 [object Object]、相对地址禁用复制', async ({ page }) => {
  expect(mcpAggregation, 'MCP 聚合夹具已创建').not.toBeNull();
  const fixture = mcpAggregation!;
  const warning = {
    code: 'public_url_unavailable',
    message: '无法生成绝对地址，请使用相对路径或配置对外地址',
  };
  const listResponse = await api.get(`${BASE_PATH}/api/v1/mcp/aggregations`);
  expect(listResponse.status()).toBe(200);
  const payload = (await listResponse.json()) as {
    data: Array<Record<string, unknown>>;
    pagination: Record<string, unknown>;
    meta: Record<string, unknown>;
  };
  const body = JSON.stringify({
    data: payload.data.map((item) => ({
      ...item,
      warning,
      publicUrlAvailable: false,
      urlSource: 'relative',
      url: item.path,
    })),
    pagination: payload.pagination,
    meta: { ...payload.meta, warning, publicUrlAvailable: false, urlSource: 'relative' },
  });
  await fulfillMcpList(page, 200, body);
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(themeInitScript('light'));
    await loginApi(page.request);
    await gotoHash(page, '#/aggregates?kind=mcp');
    await expect(page.getByTestId('page-aggregates')).toBeVisible();
    await expect(page.getByTestId('page-aggregates')).not.toContainText('遇到问题');

    const banners = page.getByTestId('mcp-warning');
    await expect(banners).toHaveCount(1);
    await expect(banners).toContainText(warning.message);

    await expect(page.getByTestId('aggregates-grid')).not.toContainText('[object Object]');
    const card = page.getByTestId(`card-mcp-${fixture.id}`);
    await expect(card).toBeVisible();
    await expect(card).not.toContainText(warning.message);
    await expect(card).toContainText(`/mcp/g/${fixture.slug}`);
    const copy = card.getByTestId(`action-copy-${fixture.id}`);
    await expect(copy).toBeDisabled();
    await expect(copy).toHaveAttribute('title', '对外地址未配置');
    await expectNoPageOverflow(page);
  } finally {
    await unrouteMcpList(page);
  }
});

test('M9 详情：warning 对象不崩溃、相对地址复制禁用', async ({ page }) => {
  expect(mcpAggregation, 'MCP 聚合夹具已创建').not.toBeNull();
  const fixture = mcpAggregation!;
  const detailResponse = await api.get(`${BASE_PATH}/api/v1/mcp/aggregations/${fixture.id}`);
  expect(detailResponse.status()).toBe(200);
  const detail = (await detailResponse.json()) as {
    data: { aggregation: Record<string, unknown> };
  };
  const warning = {
    code: 'public_url_unavailable',
    message: '无法生成绝对地址，请使用相对路径或配置对外地址',
  };
  const body = JSON.stringify({
    data: {
      aggregation: {
        ...detail.data.aggregation,
        warning,
        publicUrlAvailable: false,
        urlSource: 'relative',
        url: detail.data.aggregation.path,
      },
    },
  });
  const detailRoute = new RegExp(`/api/v1/mcp/aggregations/${fixture.id}$`);
  await page.route(detailRoute, async (route) => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body });
  });
  try {
    await loginApi(page.request);
    await gotoHash(page, `#/aggregates/mcp/${fixture.id}`);
    const detailPage = page.getByTestId('page-mcp-aggregate');
    await expect(detailPage).toBeVisible();
    await expect(detailPage).toContainText(warning.message);
    await expect(detailPage).not.toContainText('[object Object]');
    await expect(detailPage).not.toContainText('遇到问题');
    const copies = page.getByRole('button', { name: /复制聚合地址/ });
    const copyCount = await copies.count();
    expect(copyCount).toBeGreaterThan(0);
    for (let index = 0; index < copyCount; index += 1) {
      await expect(copies.nth(index)).toBeDisabled();
      await expect(copies.nth(index)).toHaveAttribute('title', '对外地址未配置');
    }
  } finally {
    await page.unroute(detailRoute);
  }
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
  const fixedHeight = await cardHeightToken(page);
  expect(fixedHeight, '≥720 骨架最小高 280').toBeCloseTo(280, 1);
  const skeletonMetrics = await skeletons.evaluateAll((elements) =>
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return { width: rect.width, height: rect.height };
    }),
  );
  expect(spread(skeletonMetrics.map((item) => item.width)), '骨架等宽').toBeLessThanOrEqual(1);
  for (const skeleton of skeletonMetrics) {
    expect(skeleton.height, '骨架不小于最小高').toBeGreaterThanOrEqual(fixedHeight - 1);
  }
  await expect(page.locator(CARD_SELECTOR)).toHaveCount(6);

  await unrouteAggregateList(page);
  await fulfillAggregateList(
    page,
    500,
    JSON.stringify({
      error: {
        code: 'internal_error',
        message: 'R6-T 模拟聚合接口失败',
        fieldErrors: [],
        requestId: 'r1-e2e',
      },
    }),
  );
  await page.reload();
  // 「全部」只列普通聚合：普通失败显示页面级错误态与重试。
  await expect(page.getByTestId('state-error')).toBeVisible();
  await expect(page.getByTestId('error-normal-inline')).toHaveCount(0);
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

  await fulfillAggregateList(
    page,
    200,
    JSON.stringify({
      data: [],
      pagination: EMPTY_PAGINATION,
      meta: {
        formats: [],
        stats: {
          total: 0,
          enabled: 0,
          protected: 0,
          expired: 0,
          kinds: { substore: 0, rules: 0, tvbox: 0, ai: 0, book_source: 0, profile: 0, file: 0 },
        },
      },
    }),
  );
  await fulfillMcpList(
    page,
    200,
    JSON.stringify({
      data: [],
      pagination: EMPTY_PAGINATION,
      meta: {
        baseUrl: '',
        urlSource: 'relative',
        publicUrlAvailable: false,
        warning: null,
        configuredInvalid: false,
        aggregationCount: 0,
        stats: { total: 0, enabled: 0, expired: 0, protected: 0 },
      },
    }),
  );
  await gotoHash(page, '#/aggregates');
  await page.reload();
  await expect(page.getByTestId('state-empty')).toBeVisible();
  await expect(page.getByTestId('state-empty')).toContainText('还没有聚合。');
  await expect(
    page.getByTestId('state-empty').getByRole('button', { name: '新建聚合' }),
  ).toHaveCount(0);
  await expect(page.getByTestId('state-empty')).toContainText('点击右上角 +，先选择类型再创建。');
  await expectNoPageOverflow(page);
  await unrouteMcpList(page);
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

test('键盘：Tab 顺序为开关 → 复制 → 访问密钥 → 类型操作 → 版本历史 → 删除 → 编辑，焦点环可见', async ({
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
  expect(sequence[1]).toContain('管理访问密钥');
  expect(sequence[2]).toContain('规则格式');
  expect(sequence[3]).toContain('版本历史');
  expect(sequence[4]).toContain('删除');
  expect(sequence[5]).toContain('编辑');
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
  const fixedHeight = await cardHeightToken(page);
  expect(fixedHeight, '≥720 最小高 280').toBeCloseTo(280, 1);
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
    expect(card.height, '20 张不小于最小高').toBeGreaterThanOrEqual(fixedHeight - 1);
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
