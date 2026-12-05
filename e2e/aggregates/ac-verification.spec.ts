import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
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
 * 2.4.0 测试阶段补充验证（01 §5/§6 中 dev spec 未逐项覆盖的 P0 缺口）：
 * - G1/G2：3 张与 20 张在 719/720/800/1024/1199/1200 的列数、等宽、行内等高与最小高 260/280；
 * - T1/T2：80 字符名称、40+ 字符路径、4 项元信息在 390/720/800/1024/1440 的截断与 title；
 * - T3（P1）：长文本下标签/受保护/状态可见、头部标签行固定 40px（≤48px）；
 * - S1：390 骨架 6 块等宽、与真实卡同高 232；S3：深浅色几何一致、hover 不引起同排位移；
 * - M1：加载/单侧错误态 MCP 计数不显示假 0 或裸 —，其他类型保持数字；
 * - M2：MCP 类型筛选进入同一网格，管理入口到达详情，返回后仍在 kind=mcp；
 * - O3：六类型操作在 1440/390 的点击结果；O4：启停失败回滚与 Toast；
 * - K1：390 Tab 顺序、焦点环、Space 切开关；R4：运行时版本链路。
 * 全部夹具使用 R6V-T- 前缀与虚构数据，afterAll 删除并断言零残留。
 */

// 当前应用版本以根 package.json 为唯一来源，不在用例中写死。
const APP_VERSION = (
  JSON.parse(
    fs.readFileSync(path.resolve(import.meta.dirname, '..', '..', 'package.json'), 'utf8'),
  ) as {
    version: string;
  }
).version;
const PREFIX = `R6V-T-${uniqueSuffix()}-`;
const CORE = `${PREFIX}核心-`;
const BULK = `${PREFIX}批量-`;
const THREE = `${PREFIX}三张-`;
const LONG_PREFIX = `${CORE}长名-`;
const LONG_NAME = `${LONG_PREFIX}${'长'.repeat(80 - LONG_PREFIX.length)}`;
const MCP_NAME = `${PREFIX}MCP聚合`;
const CARD_SELECTOR = '[data-testid="page-aggregates"] article[data-testid^="card-"]';
const AGGREGATES_ROUTE = /\/deck\/api\/v1\/aggregates(\?.*)?$/;
const MCP_AGGREGATIONS_ROUTE = /\/deck\/api\/v1\/mcp\/aggregations(\?.*)?$/;
const TOGGLE_ROUTE = /\/deck\/api\/v1\/aggregates\/\d+\/enabled$/;

let api: APIRequestContext;
const resources: ResourceFixture[] = [];
const createdAggregates: AggregateFixture[] = [];
const core: Record<string, AggregateFixture> = {};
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
    slug: `r6v${suffix}rule-proxy`,
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
    content: 'DOMAIN-SUFFIX,r6v-example.com,PROXY\n',
    enabled: true,
  });
  const ruleReplace = await trackResource({
    name: `${CORE}净化规则`,
    slug: `r6v${suffix}rule-replace`,
    kind: 'rules',
    ruleType: 'replace',
    content:
      '[{"id":1,"name":"R6V-T-替换","pattern":"r6v-example","replacement":"r6v-replaced","isRegex":false,"enable":true}]',
    enabled: true,
  });
  const tvbox = await trackResource({
    name: `${CORE}TVBox源`,
    slug: `r6v${suffix}tvbox`,
    kind: 'tvbox_json',
    content: '{"sites":[],"lives":[]}',
    enabled: true,
  });
  const aiModel = await trackResource({
    name: `${CORE}AI模型`,
    slug: `r6v${suffix}ai-model`,
    kind: 'ai_model',
    ai: {
      modelType: 'chat',
      model: 'r6v-test-model',
      baseUrl: 'https://api.example.com/v1',
      auth: 'none',
      allowPrivate: true,
    },
    enabled: true,
  });
  return { ruleProxy, ruleReplace, tvbox, aiModel };
}

async function seedCoreRules(seeds: Record<string, ResourceFixture>): Promise<void> {
  const suffix = compactSuffix();
  core.rulesProxy = await trackAggregate({
    name: LONG_NAME,
    slug: `r6v${suffix}-long-${'a'.repeat(27)}`,
    kind: 'rules',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    ruleIds: [seeds.ruleProxy.id],
    accessToken: crypto.randomBytes(16).toString('hex'),
  });
  core.rulesReplace = await trackAggregate({
    name: `${CORE}净化聚合`,
    slug: `r6v${suffix}agg-rules-replace`,
    kind: 'rules',
    config: { ruleType: 'replace', behavior: 'classical', format: 'text' },
    ruleIds: [seeds.ruleReplace.id],
  });
}

async function seedCoreOthers(seeds: Record<string, ResourceFixture>): Promise<void> {
  const suffix = compactSuffix();
  core.tvbox = await trackAggregate({
    name: `${CORE}TVBox聚合`,
    slug: `r6v${suffix}agg-tvbox`,
    kind: 'tvbox',
    config: { customResourceIds: [seeds.tvbox.id] },
  });
  core.ai = await trackAggregate({
    name: `${CORE}AI聚合`,
    slug: `r6v${suffix}agg-ai`,
    kind: 'ai',
    config: { modelIds: [seeds.aiModel.id] },
  });
  core.profile = await trackAggregate({
    name: `${CORE}整包配置`,
    slug: `r6v${suffix}agg-profile`,
    kind: 'profile',
    config: {
      subscriptions: [{ name: `${CORE}主订阅`, interval: 3600 }],
      rules: [{ type: 'resource', id: seeds.ruleProxy.id }],
      groups: [{ name: 'PROXY', type: 'select', members: [{ type: 'builtin', name: 'DIRECT' }] }],
      final: 'PROXY',
    },
  });
  core.bookSource = await trackAggregate({
    name: `${CORE}书源聚合`,
    slug: `r6v${suffix}agg-book`,
    kind: 'book_source',
    config: { mode: 'all' },
  });
}

async function seedList(prefix: string, count: number): Promise<void> {
  const suffix = compactSuffix();
  for (let index = 0; index < count; index += 1) {
    await trackAggregate({
      name: `${prefix}聚合 ${String(index + 1).padStart(2, '0')}`,
      slug: `r6v${suffix}list${prefix.includes('批量') ? 'b' : 't'}${index}`,
      kind: 'book_source',
      config: { mode: 'all' },
      enabled: index % 2 === 0,
    });
  }
}

async function seedMcpAggregation(): Promise<{ id: number; name: string; slug: string }> {
  const response = await api.post(`${BASE_PATH}/api/v1/mcp/aggregations`, {
    data: { name: MCP_NAME, slug: `r6v${compactSuffix()}mcp-agg` },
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
  await seedCoreRules(seeds);
  await seedCoreOthers(seeds);
  await seedList(BULK, 20);
  await seedList(THREE, 3);
  mcpAggregation = await seedMcpAggregation();
});

test.afterAll(async () => {
  const mcpFixture = mcpAggregation;
  if (mcpFixture) {
    const response = await api.delete(
      `${BASE_PATH}/api/v1/mcp/aggregations/${mcpFixture.id}?confirm=true`,
    );
    expect([200, 204, 404], '清理 R6V-T- 测试 MCP 聚合').toContain(response.status());
  }
  for (const aggregate of createdAggregates) {
    const response = await deleteEntity(api, `${BASE_PATH}/api/v1/aggregates/${aggregate.id}`);
    expect([200, 204, 404], '清理 R6V-T- 测试聚合').toContain(response.status);
  }
  for (const resource of resources) {
    const response = await deleteEntity(api, `${BASE_PATH}/api/v1/resources/${resource.id}`);
    expect([200, 204, 404], '清理 R6V-T- 测试资源').toContain(response.status);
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

function cardTestId(key: string): string {
  return `card-${core[key].kind}-${core[key].id}`;
}

async function expectRowsAligned(cards: CardMetrics[], label: string): Promise<void> {
  for (const row of rows(cards)) {
    expect(spread(row.map((card) => card.top)), `${label} 行内 top`).toBeLessThanOrEqual(1);
    expect(spread(row.map((card) => card.height)), `${label} 行内 height`).toBeLessThanOrEqual(1);
    expect(
      spread(row.map((card) => card.actionBottom)),
      `${label} 行内操作区底边`,
    ).toBeLessThanOrEqual(1);
  }
}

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

async function delayMcpList(page: Page, delayMs: number): Promise<void> {
  await page.route(MCP_AGGREGATIONS_ROUTE, async (route) => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    await route.continue();
  });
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

test('G1/G2 补充：3 张在 719/800/1024/1199 的列数、等宽与行内等高', async ({ page }) => {
  const matrix = [
    { width: 719, height: 900, columns: 1 },
    { width: 800, height: 900, columns: 2 },
    { width: 1024, height: 900, columns: 2 },
    { width: 1199, height: 900, columns: 2 },
  ] as const;
  for (const item of matrix) {
    await openList(page, { width: item.width, height: item.height }, THREE);
    await expect(page.locator(CARD_SELECTOR)).toHaveCount(3);
    expect(await gridColumns(page), `${item.width} 列数`).toBe(item.columns);
    const cards = await readCards(page);
    expect(spread(cards.map((card) => card.width)), `${item.width} 等宽`).toBeLessThanOrEqual(1);
    await expectRowsAligned(cards, String(item.width));
    const fixedHeight = await cardHeightToken(page);
    expect(fixedHeight, `${item.width} 最小高`).toBeCloseTo(item.width >= 720 ? 280 : 260, 1);
    for (const card of cards) {
      expect(card.height, `${item.width} 固定高度`).toBeGreaterThanOrEqual(fixedHeight - 1);
    }
    await expectNoPageOverflow(page);
  }
});

test('G1/G2 补充：20 张在 719/720/1024/1199/1200 的列数、等宽与行内等高', async ({ page }) => {
  const matrix = [
    { width: 719, height: 900, columns: 1 },
    { width: 720, height: 900, columns: 2 },
    { width: 1024, height: 900, columns: 2 },
    { width: 1199, height: 900, columns: 2 },
    { width: 1200, height: 900, columns: 3 },
  ] as const;
  for (const item of matrix) {
    await openList(page, { width: item.width, height: item.height }, BULK);
    await expect(page.locator(CARD_SELECTOR)).toHaveCount(20);
    expect(await gridColumns(page), `${item.width} 列数`).toBe(item.columns);
    const cards = await readCards(page);
    expect(spread(cards.map((card) => card.width)), `${item.width} 等宽`).toBeLessThanOrEqual(1);
    await expectRowsAligned(cards, String(item.width));
    const fixedHeight = await cardHeightToken(page);
    expect(fixedHeight, `${item.width} 最小高`).toBeCloseTo(item.width >= 720 ? 280 : 260, 1);
    for (const card of cards) {
      expect(card.height, `${item.width} 固定高度`).toBeGreaterThanOrEqual(fixedHeight - 1);
    }
    await expectNoPageOverflow(page);
  }
});

test('G4（P1）计量：1440 跨行极差，390 首张完整', async ({ page }) => {
  await openList(page, { width: 1440, height: 900 }, CORE);
  await expect(page.locator(CARD_SELECTOR)).toHaveCount(6);
  const metrics = await readCards(page);
  const rowGroups = rows(metrics);
  const heightSpread = spread(metrics.map((card) => card.height));
  const footerTop = await page
    .getByTestId('shell-footer')
    .evaluate((element) => element.getBoundingClientRect().top);
  const firstRowBottom = Math.max(...rowGroups[0].map((card) => card.bottom));
  const secondRowTop = Math.min(...rowGroups[1].map((card) => card.top));
  console.log(
    `R6V-METRIC G4-1440 firstRowBottom=${firstRowBottom.toFixed(1)} secondRowTop=${secondRowTop.toFixed(1)} footerTop=${footerTop.toFixed(1)} gapTop=${(footerTop - secondRowTop).toFixed(1)} heightSpread=${heightSpread.toFixed(1)}`,
  );
  expect(heightSpread, '6 种类型跨行高度极差 ≤48').toBeLessThanOrEqual(48);
  // 2.6.1 壳层回收了顶部会话标签栏约 40px（内容顶到顶栏下 16），1440×900 第二行顶部
  // 上移到固定页脚上方约 21px，属 01 AC-02 / 02 §2.1 预期的壳层几何，不再要求整行下移。
  // 回归口径改为：第一行完整可见 + 页面可滚动到第二行，不为凑旧断言回补页面/壳层布局。
  expect(firstRowBottom, '1440 第一行完整可见（bottom ≤ 页脚顶）').toBeLessThanOrEqual(footerTop);
  const scrollable = await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>('[data-testid="shell-content-scroll"]');
    return (scroller?.scrollHeight ?? 0) - (scroller?.clientHeight ?? 0);
  });
  expect(scrollable, '框内可滚动到第二行').toBeGreaterThan(0);

  await openList(page, { width: 390, height: 844 }, CORE);
  await expect(page.locator(CARD_SELECTOR)).toHaveCount(6);
  const small = await readCards(page);
  const smallFooterTop = await page
    .getByTestId('shell-footer')
    .evaluate((element) => element.getBoundingClientRect().top);
  console.log(
    `R6V-METRIC G4-390 firstCardBottom=${small[0].bottom.toFixed(1)} secondCardTop=${small[1].top.toFixed(1)} footerTop=${smallFooterTop.toFixed(1)} gap=${(smallFooterTop - small[1].top).toFixed(1)}`,
  );
  // 2.6.3 固定框：首屏位置不保证第一张卡完整；改为框内滚动可达且不触发外层滚动。
  const firstCard = page.locator(CARD_SELECTOR).first();
  await firstCard.scrollIntoViewIfNeeded();
  const visible = await firstCard.boundingBox();
  const scrollerBox = await page.getByTestId('shell-content-scroll').boundingBox();
  expect(visible, '390 第 1 张卡完整在框内').toBeTruthy();
  expect(
    (visible?.y ?? 0) + (visible?.height ?? 0),
    '390 第 1 张卡 bottom ≤ 框内容底',
  ).toBeLessThanOrEqual((scrollerBox?.y ?? 0) + (scrollerBox?.height ?? 0) + 1);
  expect(await page.evaluate(() => window.scrollY), '框内滚动不带动外层').toBe(0);
  await expectNoPageOverflow(page);
});

/*
 * AC-H3 P1「390 第 2 张顶部露出 ≥8px」在 2.4.0 固定 232px 卡高 + 128px 场景头下实测差 9.1px。
 * 按 01 §8 冲突处理：记录实测由 UI 调整，不压缩卡高/场景头或删操作凑首屏（会牺牲 P0）。
 * UI 复核并给出新预算后删除 fixme。
 */
test.fixme('G4（P1）已知差距：390 第 2 张顶部露出 ≥8px（2.4.0 实测 -9.1px）', async ({ page }) => {
  await openList(page, { width: 390, height: 844 }, CORE);
  await expect(page.locator(CARD_SELECTOR)).toHaveCount(6);
  const small = await readCards(page);
  const smallFooterTop = await page
    .getByTestId('shell-footer')
    .evaluate((element) => element.getBoundingClientRect().top);
  expect(smallFooterTop - small[1].top, '390 第 2 张露出 ≥8px').toBeGreaterThanOrEqual(8);
});

test('T1/T2 长文本：390/720/800/1024/1440 单行截断、title 全文、元信息 ≤2 行', async ({ page }) => {
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 720, height: 900 },
    { width: 800, height: 900 },
    { width: 1024, height: 900 },
    { width: 1440, height: 900 },
  ]) {
    await openList(page, viewport, CORE);
    await expect(page.locator(CARD_SELECTOR)).toHaveCount(6);
    const card = page.getByTestId(cardTestId('rulesProxy'));
    const heading = card.getByRole('heading', { name: LONG_NAME });
    expect(LONG_NAME.length, '名称夹具恰好 80 字符').toBe(80);
    await expect(heading).toHaveAttribute('title', LONG_NAME);
    const headingStyle = await heading.evaluate((element) => ({
      whiteSpace: getComputedStyle(element).whiteSpace,
      textOverflow: getComputedStyle(element).textOverflow,
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
    }));
    expect(headingStyle.whiteSpace, `${viewport.width} 名称不换行`).toBe('nowrap');
    expect(headingStyle.textOverflow, `${viewport.width} 名称省略号`).toBe('ellipsis');
    expect(headingStyle.scrollWidth, `${viewport.width} 名称被截断`).toBeGreaterThan(
      headingStyle.clientWidth + 1,
    );
    const path = card.locator('p.font-mono');
    const pathText = (await path.textContent()) ?? '';
    expect(pathText.length, `${viewport.width} 路径 ≥40 字符`).toBeGreaterThanOrEqual(40);
    await expect(path).toHaveAttribute('title', pathText);
    const pathStyle = await path.evaluate((element) => ({
      whiteSpace: getComputedStyle(element).whiteSpace,
      textOverflow: getComputedStyle(element).textOverflow,
    }));
    expect(pathStyle.whiteSpace, `${viewport.width} 路径不换行`).toBe('nowrap');
    expect(pathStyle.textOverflow, `${viewport.width} 路径省略号`).toBe('ellipsis');
    for (const key of ['ai', 'profile'] as const) {
      // 2026-11-30 统一骨架：描述槽固定 48px（2 行 × 24），AI 用双行网格、profile 用 line-clamp。
      const desc = page.getByTestId(cardTestId(key)).locator('[data-slot="desc"]');
      const descBox = await desc.boundingBox();
      expect(descBox?.height ?? 0, `${viewport.width} ${key} 描述槽固定 48`).toBeCloseTo(48, 0);
    }
    const geometry = await readCards(page);
    for (const item of geometry) {
      expect(item.actionBottom, `${viewport.width} 操作区不出卡`).toBeLessThanOrEqual(
        item.bottom + 0.5,
      );
    }
    await expectNoPageOverflow(page);
  }
});

test('T3（P1）长文本下标签/受保护/状态可见，头部标签行固定 44px', async ({ page }) => {
  await openList(page, { width: 390, height: 844 }, CORE);
  const card = page.getByTestId(cardTestId('rulesProxy'));
  await expect(card.getByText('规则', { exact: true })).toBeVisible();
  await expect(card.getByText('受保护', { exact: true })).toBeVisible();
  // 状态行不再有缓存文案，启用聚合只显示「更新于 …」。
  await expect(card.locator('.sd-card-meta')).toContainText('更新于');
  const tagRow = card.locator(':scope > div').first();
  const tagHeight = await tagRow.evaluate((element) => element.getBoundingClientRect().height);
  console.log(`R6V-METRIC T3-390 tagRowHeight=${tagHeight.toFixed(1)}`);
  expect(tagHeight, 'CardHead 固定 44px').toBeCloseTo(44, 0);
  expect(tagHeight, '标签行 ≤48px').toBeLessThanOrEqual(48);
  await expectNoPageOverflow(page);
});

test('S1 390 骨架：6 块、等宽、与真实卡同高 260、无横向溢出', async ({ page }) => {
  await loginApi(page.request);
  await page.setViewportSize({ width: 390, height: 844 });
  await delayAggregateList(page, 1500);
  await gotoHash(page, `#/aggregates?q=${encodeURIComponent(CORE)}`);
  const loading = page.getByTestId('state-loading');
  await expect(loading).toBeVisible();
  await expect(loading.locator(':scope > div')).toHaveCount(6);
  const fixedHeight = await cardHeightToken(page);
  expect(fixedHeight, '<720 最小高 260').toBeCloseTo(260, 1);
  const metrics = await loading.locator(':scope > div').evaluateAll((elements) =>
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return { width: rect.width, height: rect.height };
    }),
  );
  expect(spread(metrics.map((item) => item.width)), '390 骨架等宽').toBeLessThanOrEqual(1);
  for (const item of metrics) {
    expect(item.height, '390 骨架与真实卡同高').toBeGreaterThanOrEqual(fixedHeight - 1);
  }
  await expectNoPageOverflow(page);
  await expect(page.locator(CARD_SELECTOR)).toHaveCount(6);
  await page.unroute(AGGREGATES_ROUTE);
});

async function expectNormalAggregateFailureInline(
  page: Page,
  chip: Locator,
  mcpTotal: number,
): Promise<void> {
  await page.route(AGGREGATES_ROUTE, async (route) => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({
        error: {
          code: 'internal_error',
          message: 'R6V-T 模拟普通聚合接口失败',
          fieldErrors: [],
          requestId: 'r1-e2e',
        },
      }),
    });
  });
  await page.reload();
  await expect(page.getByTestId('error-normal-inline')).toBeVisible();
  await expect(page.getByTestId('state-error')).toHaveCount(0);
  await expect(chip.locator('span.num')).toHaveText(String(mcpTotal));
  await page.unroute(AGGREGATES_ROUTE);
}

async function expectMcpAggregateFailureInline(page: Page, chip: Locator): Promise<void> {
  await fulfillMcpList(
    page,
    500,
    JSON.stringify({
      error: {
        code: 'internal_error',
        message: 'R6V-T 模拟 MCP 聚合接口失败',
        fieldErrors: [],
        requestId: 'r1-e2e',
      },
    }),
  );
  await page.reload();
  await expect(page.getByTestId('error-mcp-inline')).toBeVisible();
  await expect(chip).toBeVisible();
  await expect(chip).not.toHaveText(/—/);
  await expect(chip.locator('span.num'), 'MCP 失败不显示假 0').toHaveCount(0);
  await expect(chip).toHaveAttribute('title', 'MCP 聚合不可用');
  for (const key of ['all', 'rules', 'ai', 'tvbox', 'profile', 'book_source', 'substore']) {
    await expect(
      page.getByTestId(`filter-${key}`).locator('span.num'),
      `${key} 类型保持数字计数`,
    ).toHaveText(/^\d+$/);
  }
  await expect(page.locator(CARD_SELECTOR)).toHaveCount(6);
  await unrouteMcpList(page);
}

test('M1 加载/错误态 MCP 计数不显示假 0 或裸 —，其他类型保持数字', async ({ page }) => {
  const listResponse = await api.get(`${BASE_PATH}/api/v1/mcp/aggregations`);
  expect(listResponse.status()).toBe(200);
  const mcpTotal = ((await listResponse.json()) as { data: unknown[] }).data.length;
  expect(mcpTotal, 'R6V-T- MCP 夹具').toBeGreaterThanOrEqual(1);
  await loginApi(page.request);
  await page.setViewportSize({ width: 1440, height: 900 });
  await delayAggregateList(page, 3000);
  await delayMcpList(page, 3000);
  await gotoHash(page, `#/aggregates?q=${encodeURIComponent(CORE)}`);
  const chip = page.getByTestId('filter-mcp');
  await expect(chip).toBeVisible();
  await expect(page.getByRole('radiogroup', { name: '聚合类型' })).toHaveCount(0);
  await expect(chip).not.toHaveText(/—/);
  await expect(chip.locator('span.num'), '加载中不显示数字').toHaveCount(0);
  await expect(chip).toHaveAttribute('title', 'MCP 聚合加载中');
  await expect(chip).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator(CARD_SELECTOR)).toHaveCount(6);
  await expect(chip.locator('span.num'), '加载完成后显示真实计数').toHaveText(String(mcpTotal));
  expect(await chip.getAttribute('title'), '就绪后无不可用提示').toBeNull();
  await page.unroute(AGGREGATES_ROUTE);
  await unrouteMcpList(page);

  await expectNormalAggregateFailureInline(page, chip, mcpTotal);
  await expectMcpAggregateFailureInline(page, chip);
});

test('M2 MCP 类型筛选进入同一网格，管理入口到达详情并可返回筛选列表', async ({ page }) => {
  expect(mcpAggregation, 'MCP 聚合夹具已创建').not.toBeNull();
  const fixture = mcpAggregation!;
  // 不带 q 打开，避免搜索词继续过滤 MCP 卡；MCP 筛选应与全部聚合共用同一网格。
  await loginApi(page.request);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoHash(page, '#/aggregates');
  await expect(page.getByTestId('page-aggregates')).toBeVisible();
  const chip = page.getByTestId('filter-mcp');
  await expect(chip).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('aggregates-grid')).toBeVisible();
  await chip.click();
  await expect(page).toHaveURL(/kind=mcp/);
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  const card = page.getByTestId(`card-mcp-${fixture.id}`);
  await expect(
    page.getByTestId('aggregates-grid').getByTestId(`card-mcp-${fixture.id}`),
  ).toBeVisible();
  await expect(page.locator('[data-testid^="card-rules-"]')).toHaveCount(0);
  await card.getByTestId(`action-manage-${fixture.id}`).click();
  await expect(page).toHaveURL(new RegExp(`#/aggregates/mcp/${fixture.id}$`));
  await expect(page.getByTestId('page-mcp-aggregate')).toBeVisible();
  await page.getByRole('link', { name: '返回聚合' }).click();
  await expect(page).toHaveURL(/#\/aggregates\?kind=mcp/);
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  await expect(card).toBeVisible();
  await expectNoPageOverflow(page);
});

async function checkTypeDialogs(page: Page): Promise<void> {
  const rules = page.getByTestId(cardTestId('rulesProxy'));
  await rules.getByRole('button', { name: '规则格式' }).click();
  await expect(page.getByRole('dialog', { name: '规则格式预览' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: '规则格式预览' })).toBeHidden();

  const tvbox = page.getByTestId(cardTestId('tvbox'));
  await tvbox.getByRole('button', { name: '体检' }).click();
  await expect(page.getByTestId('dialog-tvbox-check')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('dialog-tvbox-check')).toBeHidden();

  const ai = page.getByTestId(cardTestId('ai'));
  await ai.getByRole('button', { name: /接入信息/ }).click();
  await expect(page.getByRole('dialog', { name: 'AI 聚合接入' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'AI 聚合接入' })).toBeHidden();
}

async function checkOtherActions(page: Page): Promise<void> {
  const book = page.getByTestId(cardTestId('bookSource'));
  await expect(book.getByTestId(`action-connect-${core.bookSource.id}`)).toHaveCount(0);

  await book.getByRole('button', { name: `编辑聚合 ${core.bookSource.name}` }).click();
  await expect(page.getByTestId('dialog-aggregate')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('dialog-aggregate')).toBeHidden();

  await book.getByRole('button', { name: `删除聚合 ${core.bookSource.name}` }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toContainText(`删除聚合「${core.bookSource.name}」？`);
  await confirm.getByRole('button', { name: '取消', exact: true }).click();
  await expect(confirm).toBeHidden();

  const profile = page.getByTestId(cardTestId('profile'));
  await profile.getByRole('link', { name: '编辑器' }).click();
  await expect(page).toHaveURL(new RegExp(`#/profile/${core.profile.id}`));
  await gotoHash(page, `#/aggregates?q=${encodeURIComponent(CORE)}`);
  await expect(page.locator(CARD_SELECTOR)).toHaveCount(6);
}

async function checkCopyActions(page: Page): Promise<void> {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const protectedCard = page.getByTestId(cardTestId('rulesProxy'));
  await protectedCard
    .getByRole('button', { name: `复制受保护链接：${core.rulesProxy.name}` })
    .click();
  const copyConfirm = page.getByRole('alertdialog');
  await expect(copyConfirm).toContainText('复制受保护的链接？');
  await copyConfirm.getByRole('button', { name: '取消', exact: true }).click();
  await expect(copyConfirm).toBeHidden();

  const publicCard = page.getByTestId(cardTestId('bookSource'));
  const copyButton = publicCard.getByRole('button', { name: `复制链接：${core.bookSource.name}` });
  await copyButton.click();
  await expect(page.getByText('已复制', { exact: true })).toBeVisible();
}

test('O3 点击行为 1440：规则格式/体检/接入信息/编辑/删除/编辑器/复制', async ({ page }) => {
  await openList(page, { width: 1440, height: 900 }, CORE);
  await checkTypeDialogs(page);
  await checkOtherActions(page);
  await checkCopyActions(page);
  await expectNoPageOverflow(page);
});

test('O3 点击行为 390：同一组操作均可达且不溢出', async ({ page }) => {
  await openList(page, { width: 390, height: 844 }, CORE);
  await checkTypeDialogs(page);
  await checkOtherActions(page);
  await checkCopyActions(page);
  await expectNoPageOverflow(page);
});

test('O3 substore 格式：1440 打开「订阅链接」对话框（390 由 r6 spec 覆盖）', async ({ page }) => {
  const suffix = compactSuffix();
  const fixture = seedSubstoreAggregate({
    name: `${PREFIX}订阅-格式`,
    slug: `r6v${suffix}agg-substore`,
    accessToken: crypto.randomBytes(16).toString('hex'),
  });
  createdAggregates.push(fixture);
  try {
    await openList(page, { width: 1440, height: 900 }, `${PREFIX}订阅-格式`);
    const card = page.getByTestId(`card-substore-${fixture.id}`);
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: `查看聚合格式 ${fixture.name}` }).click();
    const dialog = page.getByRole('dialog', { name: '订阅链接' });
    await expect(dialog).toBeVisible();
    const section = dialog.locator('section[aria-labelledby="aggregate-content-cache-title"]');
    await expect(section).toBeVisible();
    await expect(section.getByRole('heading', { name: '内容快照', exact: true })).toBeVisible();
    await expect(section.getByText('暂无内容快照')).toBeVisible();
    await expect(section.getByRole('button', { name: '清除内容快照' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(
      await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
      '1440 对话框无横向溢出',
    ).toBe(true);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  } finally {
    const response = await deleteEntity(api, `${BASE_PATH}/api/v1/aggregates/${fixture.id}`);
    expect([200, 204, 404], '清理 substore 夹具').toContain(response.status);
    const index = createdAggregates.findIndex((item) => item.id === fixture.id);
    if (index >= 0) createdAggregates.splice(index, 1);
  }
});

test('O4 启停失败：Toast 提示、开关回退且卡片几何不变', async ({ page }) => {
  await openList(page, { width: 1440, height: 900 }, CORE);
  const card = page.getByTestId(cardTestId('tvbox'));
  const toggle = card.getByRole('switch');
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  const before = await card.boundingBox();
  await page.route(TOGGLE_ROUTE, (route) =>
    route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({
        error: {
          code: 'internal_error',
          message: 'R6V-T 模拟启停失败',
          fieldErrors: [],
          requestId: 'r1-e2e',
        },
      }),
    }),
  );
  await toggle.click();
  await expect(page.getByText('切换失败', { exact: true })).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await expect(card).toBeVisible();
  await expect(card.getByRole('button', { name: `删除聚合 ${core.tvbox.name}` })).toBeVisible();
  const after = await card.boundingBox();
  expect(Math.abs((after?.width ?? 0) - (before?.width ?? 0))).toBeLessThanOrEqual(1);
  expect(Math.abs((after?.height ?? 0) - (before?.height ?? 0))).toBeLessThanOrEqual(1);
  await page.unroute(TOGGLE_ROUTE);
});

test('K1 390 键盘：Tab 顺序、焦点环 ≥2px、Space 切开关', async ({ page }) => {
  await openList(page, { width: 390, height: 844 }, CORE);
  const card = page.getByTestId(cardTestId('rulesProxy'));
  const toggle = card.getByRole('switch');
  await toggle.focus();
  const sequence: string[] = [];
  for (let step = 0; step < 4; step += 1) {
    await page.keyboard.press('Tab');
    sequence.push(
      await page.evaluate(() => {
        const active = document.activeElement as HTMLElement | null;
        return active?.getAttribute('aria-label') || active?.textContent?.trim() || '';
      }),
    );
  }
  expect(sequence[0]).toContain(`复制受保护链接：${core.rulesProxy.name}`);
  expect(sequence[1]).toContain('规则格式');
  expect(sequence[2]).toContain(`删除聚合 ${core.rulesProxy.name}`);
  expect(sequence[3]).toContain('编辑');
  const outline = await page.evaluate(() => {
    const style = getComputedStyle(document.activeElement as Element);
    return { width: style.outlineWidth, style: style.outlineStyle };
  });
  expect(outline.style, '焦点环可见').not.toBe('none');
  expect(Number.parseFloat(outline.width), '焦点环 ≥2px').toBeGreaterThanOrEqual(2);

  await toggle.focus();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Space');
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await expect(toggle, '请求完成后开关恢复可用').toBeEnabled();
  await toggle.focus();
  await page.keyboard.press('Space');
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await expectNoPageOverflow(page);
});

test('S3 深浅色几何一致，hover 不引起同排卡片位移', async ({ page }) => {
  await openList(page, { width: 1440, height: 900 }, CORE, 'light');
  await expect(page.locator(CARD_SELECTOR)).toHaveCount(6);
  const light = await readCards(page);
  await openList(page, { width: 1440, height: 900 }, CORE, 'dark');
  await expect(page.locator(CARD_SELECTOR)).toHaveCount(6);
  const dark = await readCards(page);
  for (const [index, item] of light.entries()) {
    expect(
      Math.abs(dark[index].width - item.width),
      `深色第 ${index + 1} 张宽度`,
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs(dark[index].height - item.height),
      `深色第 ${index + 1} 张高度`,
    ).toBeLessThanOrEqual(1);
  }
  // 视觉 v2 卡片更大：先把第二张滚入视口，再用鼠标坐标触发 hover，避免 Playwright
  // hover() 的自动滚动让所有卡片坐标一起变化（测的是 hover 是否推挤同排，不是滚动）。
  const target = page.locator(CARD_SELECTOR).nth(1);
  await target.scrollIntoViewIfNeeded();
  await page.mouse.move(0, 0);
  const siblingBefore = await readCards(page);
  const box = await target.boundingBox();
  if (box) await page.mouse.move(box.x + box.width / 2, box.y + 24);
  await page.waitForTimeout(220);
  const siblingAfter = await readCards(page);
  expect(siblingAfter[2].top, 'hover 不推挤同排下一张 top').toBeCloseTo(siblingBefore[2].top, 0);
  expect(
    Math.abs(siblingAfter[2].height - siblingBefore[2].height),
    'hover 不改变同排高度',
  ).toBeLessThanOrEqual(1);
  await expectNoPageOverflow(page);
});

test('R4 版本链路运行时：/health、/api/auth/me、页脚、侧栏与关于页为 package.json 当前版本', async ({
  page,
}) => {
  const health = await page.request.get('/health');
  expect(health.status()).toBe(200);
  expect((await health.json()).version, '/health 版本').toBe(APP_VERSION);
  const me = await page.request.get(`${BASE_PATH}/api/v1/auth/me`);
  expect(me.status()).toBe(200);
  expect((await me.json()).data.version, '/api/v1/auth/me 版本').toBe(APP_VERSION);

  await openList(page, { width: 1440, height: 900 }, CORE);
  await expect(page.getByTestId('shell-footer-version')).toHaveText(`v${APP_VERSION}`);
  const versionLabels = page.getByText(`v${APP_VERSION}`, { exact: true });
  expect(await versionLabels.count(), '顶栏/侧栏/页脚版本标签').toBeGreaterThanOrEqual(2);

  await gotoHash(page, '#/settings?section=about');
  const about = page.getByTestId('panel-about');
  await expect(about).toBeVisible();
  await expect(about).toContainText(`v${APP_VERSION}`);
});
