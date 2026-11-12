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
 * 2.3.2 测试阶段补充验证（01 §5/§6 中 dev spec 未逐项覆盖的 P0 缺口）：
 * - G1/G2：3 张与 20 张在 719/720/800/1024/1199/1200 的列数、等宽与行内等高；
 * - T1/T2：80 字符名称、40+ 字符路径、4 项元信息在 390/720/800/1024/1440 的截断与 title；
 * - T3（P1）：长文本下标签/受保护/状态可见、标签行 ≤48px；
 * - S1：390 骨架 6 块等宽、最小高 180；S3：深浅色几何一致、hover 不引起同排位移；
 * - M1：加载/错误态 MCP 标签仍无裸 —；M2：面板入口实际到达 /aggregates/mcp；
 * - O3：六类型操作在 1440/390 的点击结果；O4：启停失败回滚与 Toast；
 * - K1：390 Tab 顺序、焦点环、Space 切开关；R4：运行时版本链路。
 * 全部夹具使用 R6V-T- 前缀与虚构数据，afterAll 删除并断言零残留。
 */

const PREFIX = `R6V-T-${uniqueSuffix()}-`;
const CORE = `${PREFIX}核心-`;
const BULK = `${PREFIX}批量-`;
const THREE = `${PREFIX}三张-`;
const LONG_PREFIX = `${CORE}长名-`;
const LONG_NAME = `${LONG_PREFIX}${'长'.repeat(80 - LONG_PREFIX.length)}`;
const CARD_SELECTOR = '[data-testid="page-aggregates"] article[data-testid^="card-"]';
const AGGREGATES_ROUTE = /\/deck\/api\/aggregates(\?.*)?$/;
const TOGGLE_ROUTE = /\/deck\/api\/aggregates\/\d+\/enabled$/;

let api: APIRequestContext;
const resources: ResourceFixture[] = [];
const createdAggregates: AggregateFixture[] = [];
const core: Record<string, AggregateFixture> = {};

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

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await playwright.request.newContext({ baseURL });
  await loginApi(api);
  const seeds = await seedResources();
  await seedCoreRules(seeds);
  await seedCoreOthers(seeds);
  await seedList(BULK, 20);
  await seedList(THREE, 3);
});

test.afterAll(async () => {
  for (const aggregate of createdAggregates) {
    const response = await api.delete(`${BASE_PATH}/api/aggregates/${aggregate.id}`);
    expect([200, 204, 404], '清理 R6V-T- 测试聚合').toContain(response.status());
  }
  for (const resource of resources) {
    const response = await api.delete(`${BASE_PATH}/api/resources/${resource.id}`);
    expect([200, 204, 404], '清理 R6V-T- 测试资源').toContain(response.status());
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
    for (const card of cards) {
      expect(card.height, `${item.width} 最小高`).toBeGreaterThanOrEqual(
        item.width >= 720 ? 199.5 : 179.5,
      );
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
    for (const card of cards) {
      expect(card.height, `${item.width} 最小高`).toBeGreaterThanOrEqual(
        item.width >= 720 ? 199.5 : 179.5,
      );
    }
    await expectNoPageOverflow(page);
  }
});

test('G4（P1）计量：1440 跨行极差/首屏，390 第 2 张露出', async ({ page }) => {
  await openList(page, { width: 1440, height: 900 }, CORE);
  await expect(page.locator(CARD_SELECTOR)).toHaveCount(6);
  const metrics = await readCards(page);
  const rowGroups = rows(metrics);
  const heightSpread = spread(metrics.map((card) => card.height));
  const footerTop = await page
    .getByTestId('shell-footer')
    .evaluate((element) => element.getBoundingClientRect().top);
  const secondRowBottom = Math.max(...rowGroups[1].map((card) => card.bottom));
  console.log(
    `R6V-METRIC G4-1440 secondRowBottom=${secondRowBottom.toFixed(1)} footerTop=${footerTop.toFixed(1)} gap=${(footerTop - secondRowBottom).toFixed(1)} heightSpread=${heightSpread.toFixed(1)}`,
  );
  expect(heightSpread, '6 种类型跨行高度极差 ≤48').toBeLessThanOrEqual(48);

  await openList(page, { width: 390, height: 844 }, CORE);
  await expect(page.locator(CARD_SELECTOR)).toHaveCount(6);
  const small = await readCards(page);
  const smallFooterTop = await page
    .getByTestId('shell-footer')
    .evaluate((element) => element.getBoundingClientRect().top);
  console.log(
    `R6V-METRIC G4-390 firstCardBottom=${small[0].bottom.toFixed(1)} secondCardTop=${small[1].top.toFixed(1)} footerTop=${smallFooterTop.toFixed(1)}`,
  );
  expect(small[0].bottom, '390 第 1 张完整可见').toBeLessThanOrEqual(smallFooterTop);
  expect(smallFooterTop - small[1].top, '390 第 2 张露出 ≥8px').toBeGreaterThanOrEqual(8);
  await expectNoPageOverflow(page);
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
      const meta = page.getByTestId(cardTestId(key)).locator('p.line-clamp-2');
      const metaText = (await meta.textContent()) ?? '';
      await expect(meta).toHaveAttribute('title', metaText);
      expect(
        await meta.evaluate((element) => getComputedStyle(element).webkitLineClamp),
        `${viewport.width} ${key} 元信息 ≤2 行`,
      ).toBe('2');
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

test('T3（P1）长文本下标签/受保护/状态可见，标签行 ≤48px', async ({ page }) => {
  await openList(page, { width: 390, height: 844 }, CORE);
  const card = page.getByTestId(cardTestId('rulesProxy'));
  await expect(card.getByText('规则', { exact: true })).toBeVisible();
  await expect(card.getByText('受保护', { exact: true })).toBeVisible();
  await expect(card.getByText('代理规则', { exact: true })).toBeVisible();
  await expect(card.getByText('暂无缓存', { exact: true })).toBeVisible();
  const tagRow = card.locator('div.max-h-12').first();
  const tagHeight = await tagRow.evaluate((element) => element.getBoundingClientRect().height);
  console.log(`R6V-METRIC T3-390 tagRowHeight=${tagHeight.toFixed(1)}`);
  expect(tagHeight, '标签行 ≤48px（最多两行）').toBeLessThanOrEqual(48);
  await expectNoPageOverflow(page);
});

test('S1 390 骨架：6 块、等宽、最小高 180、无横向溢出', async ({ page }) => {
  await loginApi(page.request);
  await page.setViewportSize({ width: 390, height: 844 });
  await delayAggregateList(page, 1500);
  await gotoHash(page, `#/aggregates?q=${encodeURIComponent(CORE)}`);
  const loading = page.getByTestId('state-loading');
  await expect(loading).toBeVisible();
  await expect(loading.locator(':scope > div')).toHaveCount(6);
  const metrics = await loading.locator(':scope > div').evaluateAll((elements) =>
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return { width: rect.width, height: rect.height };
    }),
  );
  expect(spread(metrics.map((item) => item.width)), '390 骨架等宽').toBeLessThanOrEqual(1);
  for (const item of metrics) {
    expect(item.height, '390 骨架最小高 ≥180').toBeGreaterThanOrEqual(179.5);
  }
  await expectNoPageOverflow(page);
  await expect(page.locator(CARD_SELECTOR)).toHaveCount(6);
  await page.unroute(AGGREGATES_ROUTE);
});

test('M1 加载/错误态 MCP 标签均无裸 —，其他类型保持数字', async ({ page }) => {
  await loginApi(page.request);
  await page.setViewportSize({ width: 1440, height: 900 });
  await delayAggregateList(page, 1500);
  await gotoHash(page, `#/aggregates?q=${encodeURIComponent(CORE)}`);
  const chip = page.getByTestId('filter-mcp');
  await expect(chip).toBeVisible();
  await expect(chip).not.toHaveText(/—/);
  await expect(chip).toContainText('独立页');
  await expect(page.getByTestId('page-aggregates')).not.toContainText('MCP —');
  await expect(page.locator(CARD_SELECTOR)).toHaveCount(6);
  await page.unroute(AGGREGATES_ROUTE);

  await page.route(AGGREGATES_ROUTE, async (route) => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'R6V-T 模拟聚合接口失败' }),
    });
  });
  await page.reload();
  await expect(page.getByTestId('state-error')).toBeVisible();
  await expect(chip).not.toHaveText(/—/);
  await expect(chip).toHaveAttribute('title', /MCP 聚合在独立页面管理/);
  await expect(chip).toHaveAttribute('aria-label', /独立页/);
  await expect(page.getByTestId('page-aggregates')).not.toContainText('MCP —');
  const tabTexts = await page
    .getByRole('tablist', { name: '聚合类型' })
    .getByRole('tab')
    .allTextContents();
  for (const text of tabTexts) {
    if (!text.includes('MCP')) expect(text, `类型标签保持数字：${text}`).toMatch(/\d+$/);
  }
  await page.unroute(AGGREGATES_ROUTE);
});

test('M2 面板「打开 MCP 聚合」实际到达 /aggregates/mcp 并可返回列表', async ({ page }) => {
  await openList(page, { width: 1440, height: 900 }, CORE);
  await page.getByTestId('filter-mcp').click();
  await expect(page).toHaveURL(/kind=mcp/);
  const panel = page.getByTestId('state-mcp-panel');
  await expect(panel).toBeVisible();
  await panel.getByRole('link', { name: '打开 MCP 聚合' }).click();
  await expect(page).toHaveURL(/#\/aggregates\/mcp/);
  await expect(page.getByTestId('page-mcp-aggregations')).toBeVisible();
  await gotoHash(page, `#/aggregates?q=${encodeURIComponent(CORE)}`);
  await expect(page.getByTestId('aggregates-grid')).toBeVisible();
  await expect(page).not.toHaveURL(/kind=mcp/);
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
  await ai.getByRole('button', { name: '网关信息' }).click();
  await expect(page.getByRole('dialog', { name: core.ai.name })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: core.ai.name })).toBeHidden();
}

async function checkOtherActions(page: Page): Promise<void> {
  const book = page.getByTestId(cardTestId('bookSource'));
  await book.getByRole('button', { name: '接入' }).click();
  await expect(page.getByTestId('dialog-access-wizard')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('dialog-access-wizard')).toBeHidden();

  await book.getByRole('button', { name: '编辑', exact: true }).click();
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

test('O3 点击行为 1440：规则格式/体检/网关信息/接入/编辑/删除/编辑器/复制', async ({ page }) => {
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
  const fixture = await trackAggregate({
    name: `${PREFIX}订阅-格式`,
    slug: `r6v${suffix}agg-substore`,
    kind: 'substore',
    collection: `${PREFIX}虚构组合`,
    accessToken: crypto.randomBytes(16).toString('hex'),
  });
  try {
    await openList(page, { width: 1440, height: 900 }, `${PREFIX}订阅-格式`);
    const card = page.getByTestId(`card-substore-${fixture.id}`);
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: '格式', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '订阅链接' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: '订阅链接' })).toBeHidden();
  } finally {
    const response = await api.delete(`${BASE_PATH}/api/aggregates/${fixture.id}`);
    expect([200, 204, 404], '清理 substore 夹具').toContain(response.status());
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
      body: JSON.stringify({ error: 'R6V-T 模拟启停失败' }),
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
  for (let step = 0; step < 5; step += 1) {
    await page.keyboard.press('Tab');
    sequence.push(
      await page.evaluate(() => {
        const active = document.activeElement as HTMLElement | null;
        return active?.getAttribute('aria-label') || active?.textContent?.trim() || '';
      }),
    );
  }
  expect(sequence[0]).toContain(`复制受保护链接：${core.rulesProxy.name}`);
  expect(sequence[1]).toContain('接入');
  expect(sequence[2]).toContain('规则格式');
  expect(sequence[3]).toContain(`删除聚合 ${core.rulesProxy.name}`);
  expect(sequence[4]).toContain('编辑');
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
  await page.mouse.move(0, 0);
  const siblingBefore = await readCards(page);
  await page.locator(CARD_SELECTOR).nth(1).hover();
  const siblingAfter = await readCards(page);
  expect(siblingAfter[2].top, 'hover 不推挤同排下一张 top').toBeCloseTo(siblingBefore[2].top, 0);
  expect(
    Math.abs(siblingAfter[2].height - siblingBefore[2].height),
    'hover 不改变同排高度',
  ).toBeLessThanOrEqual(1);
  await expectNoPageOverflow(page);
});

test('R4 版本链路运行时：/health、/api/auth/me、页脚、侧栏与关于页为 2.3.2', async ({ page }) => {
  const health = await page.request.get('/health');
  expect(health.status()).toBe(200);
  expect((await health.json()).version, '/health 版本').toBe('2.3.2');
  const me = await page.request.get(`${BASE_PATH}/api/auth/me`);
  expect(me.status()).toBe(200);
  expect((await me.json()).version, '/api/auth/me 版本').toBe('2.3.2');

  await openList(page, { width: 1440, height: 900 }, CORE);
  await expect(page.getByTestId('shell-footer-version')).toHaveText('v2.3.2');
  const versionLabels = page.getByText('v2.3.2', { exact: true });
  expect(await versionLabels.count(), '顶栏/侧栏/页脚版本标签').toBeGreaterThanOrEqual(2);

  await gotoHash(page, '#/settings?section=about');
  const about = page.getByTestId('panel-about');
  await expect(about).toBeVisible();
  await expect(about).toContainText('Sub-Deck v2.3.2');
});
