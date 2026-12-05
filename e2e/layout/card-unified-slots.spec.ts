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
  expectNoPageOverflow,
  gotoHash,
  loginApi,
  seedFixtures,
  themeInitScript,
  uniqueSuffix,
  type Fixtures,
} from '../helpers/e2e-helpers';

/*
 * AC-05 + AC-08 统一卡片骨架（2026-11-30 界面批）：
 * - 所有资源/订阅/MCP/聚合卡共用 CardShell 与 6 个固定槽位；
 * - 槽位顺序 head → identity → desc → facts → meta → actions；
 * - 描述槽固定 48px（0/1/2 行内容同高）；同行卡片等高，各槽位上下对齐；
 * - 图标 40；390 无横向溢出。
 * 使用真实后端 + 临时 DATA_DIR；夹具前缀 R1-T-CARD-，afterAll 清理。
 */

const PREFIX = `R1-T-CARD-${uniqueSuffix()}-`;
const SLOT_ORDER = ['head', 'identity', 'desc', 'facts', 'meta', 'actions'];
const CARD_SELECTOR = 'article.sd-card';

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

interface SlotBox {
  top: number;
  height: number;
}

interface CardMeasure {
  testId: string;
  kind: string;
  top: number;
  height: number;
  classes: string;
  order: (string | null)[];
  slots: Record<string, SlotBox | null>;
  iconWidth: number | null;
}

async function measureCards(page: Page): Promise<CardMeasure[]> {
  return page.locator(CARD_SELECTOR).evaluateAll((els, order) => {
    return els.map((el) => {
      const rect = el.getBoundingClientRect();
      const slotBox = (name: string) => {
        const node = el.querySelector(`[data-slot="${name}"]`);
        if (!node) return null;
        const box = node.getBoundingClientRect();
        return { top: box.top, height: box.height };
      };
      const identity = el.querySelector('[data-slot="identity"]');
      const iconNode = identity?.firstElementChild;
      return {
        testId: el.getAttribute('data-testid') ?? '',
        kind: el.getAttribute('data-kind') ?? '',
        top: rect.top,
        height: rect.height,
        classes: el.className,
        order: Array.from(el.children).map((child) => child.getAttribute('data-slot')),
        slots: Object.fromEntries(
          (order as string[]).map((name) => [name, slotBox(name)]),
        ) as Record<string, { top: number; height: number } | null>,
        iconWidth: iconNode ? iconNode.getBoundingClientRect().width : null,
      };
    });
  }, SLOT_ORDER);
}

function range(values: number[]): number {
  return Math.max(...values) - Math.min(...values);
}

function expectAligned(cards: CardMeasure[], label: string): void {
  expect(cards.length, `${label} 至少有一张卡`).toBeGreaterThan(0);
  const rows = new Map<number, CardMeasure[]>();
  for (const card of cards) {
    const key = Math.round(card.top);
    rows.set(key, [...(rows.get(key) ?? []), card]);
  }
  for (const [rowTop, row] of rows) {
    expect(range(row.map((card) => card.height)), `${label} 行 ${rowTop} 卡高`).toBeLessThanOrEqual(
      1,
    );
    for (const slot of SLOT_ORDER) {
      const boxes = row.map((card) => card.slots[slot]).filter(Boolean) as SlotBox[];
      if (!boxes.length) continue;
      expect(
        range(boxes.map((box) => box.top)),
        `${label} 行 ${rowTop} ${slot} top`,
      ).toBeLessThanOrEqual(1);
      expect(
        range(boxes.map((box) => box.height)),
        `${label} 行 ${rowTop} ${slot} 高`,
      ).toBeLessThanOrEqual(1);
    }
  }
}

function expectCardContract(cards: CardMeasure[], label: string): void {
  for (const card of cards) {
    expect(card.order, `${label} ${card.testId} 槽位顺序`).toEqual(SLOT_ORDER);
    expect(card.classes, `${card.testId} 外框`).toContain('sd-card');
    expect(card.classes).toContain('sd-card-paper');
    expect(card.classes).toContain('@container');
    expect(card.slots.desc?.height, `${card.testId} 描述槽 48`).toBeCloseTo(48, 0);
    expect(card.slots.facts?.height, `${card.testId} 数据槽 56`).toBeCloseTo(56, 0);
    expect(card.slots.meta?.height, `${card.testId} 状态槽 28`).toBeCloseTo(28, 0);
    expect(card.slots.actions?.height, `${card.testId} 操作槽 48`).toBeCloseTo(48, 0);
    expect(card.iconWidth, `${card.testId} 图标 40`).toBeCloseTo(40, 0);
  }
  expectAligned(cards, label);
}

test('「全部」页：资源卡、AI 模型卡、MCP 卡共用 6 槽位且同行对齐', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(themeInitScript('dark'));
  await loginApi(page.request);
  await gotoHash(page, '#/');
  await expect(page.getByTestId(`card-rules-${fixtures.ruleProxy.id}`)).toBeVisible();
  // 「全部」页 AI 模型卡必须用专属组件。
  await expect(page.getByTestId(`ai-cluster-card-${fixtures.aiModel.id}`)).toBeVisible();
  await expect(page.locator(`[data-testid="card-ai_model-${fixtures.aiModel.id}"]`)).toHaveCount(0);
  const cards = await measureCards(page);
  expectCardContract(cards, '全部页');
});

test('类型页与聚合页：各卡 6 槽位、描述 48、同行对齐', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(themeInitScript('dark'));
  await loginApi(page.request);
  for (const route of [
    '#/rules/proxy',
    '#/tvbox',
    '#/booksources',
    '#/opml',
    '#/generic',
    '#/ai-models',
    '#/mcp',
    '#/aggregates?kind=rules',
    '#/aggregates?kind=tvbox',
    '#/aggregates?kind=book_source',
    '#/aggregates?kind=ai',
    '#/aggregates?kind=profile',
    '#/aggregates?kind=file',
    '#/aggregates?kind=substore',
    '#/aggregates?kind=mcp',
  ]) {
    await gotoHash(page, route);
    await expect(page.getByTestId('shell-content')).toBeVisible();
    // 该类型没有夹具数据时没有卡片（如 file/substore），跳过；契约由其他类型覆盖。
    if ((await page.locator(CARD_SELECTOR).count()) === 0) continue;
    const cards = await measureCards(page);
    expectCardContract(cards, route);
  }
});

test('AI 模型卡在「全部」页与 AI 页是同一组件（class 集合一致）', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(themeInitScript('light'));
  await loginApi(page.request);
  const readClasses = async (route: string) => {
    await gotoHash(page, route);
    const card = page.getByTestId(`ai-cluster-card-${fixtures.aiModel.id}`);
    await expect(card).toBeVisible();
    return (await card.getAttribute('class')) ?? '';
  };
  const allPage = await readClasses('#/');
  const aiPage = await readClasses('#/ai-models');
  expect(allPage.split(/\s+/).sort()).toEqual(aiPage.split(/\s+/).sort());
});

test('390：卡片 6 槽位、描述 48、图标 40、无横向溢出', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(themeInitScript('dark'));
  await loginApi(page.request);
  await gotoHash(page, '#/');
  await expect(page.getByTestId(`card-rules-${fixtures.ruleProxy.id}`)).toBeVisible();
  const cards = await measureCards(page);
  expectCardContract(cards, '390 全部页');
  await expectNoPageOverflow(page);
});
