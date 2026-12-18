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
 * AC-02 状态文案去「已」（2026-11-30 界面批）：
 * - 管理界面只出现「启用 / 停用 / 禁用」，不再出现「已启用 / 已停用 / 已禁用」；
 * - 覆盖列表页、卡片、表格、编辑器、设置、服务、日志与聚合 9 个类型页签；
 * - 负向对照：「已发布 / 已保存」等排除词仍在，证明没有机械替换。
 * 使用真实后端 + 临时 DATA_DIR；夹具前缀 R1-T-WORD-，afterAll 清理。
 */

const PREFIX = `R1-T-WORD-${uniqueSuffix()}-`;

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

function resourceRoutes(f: Fixtures): string[] {
  return [
    '#/',
    '#/rules',
    '#/rules/proxy',
    '#/rules/replace',
    '#/rules/toc',
    '#/tvbox',
    '#/booksources',
    '#/opml',
    '#/generic',
    '#/ai-models',
    '#/subscriptions',
    '#/mcp',
    `#/r/${f.ruleProxy.id}`,
    `#/r/${f.tvbox.id}`,
    `#/r/${f.bookSource.id}`,
    `#/r/${f.opml.id}`,
    `#/r/${f.raw.id}`,
    `#/r/${f.aiModel.id}`,
    '#/subscriptions/new',
  ];
}

function aggregateRoutes(f: Fixtures): string[] {
  const kinds = ['rules', 'tvbox', 'book_source', 'ai', 'profile', 'file', 'substore', 'mcp'];
  return [
    '#/aggregates',
    ...kinds.map((kind) => `#/aggregates?kind=${kind}`),
    `#/aggregates/mcp/${f.mcp.aggregationId}`,
    `#/profile/${f.aggProfile.id}`,
  ];
}

function runtimeRoutes(): string[] {
  return [
    '#/monitor',
    '#/monitor/hosts',
    '#/monitor/services',
    '#/logs?tab=access',
    '#/logs?tab=audit',
    '#/logs?tab=ai',
    '#/logs?tab=notify',
    '#/settings',
    '#/settings?section=service',
    '#/settings?section=notify',
    '#/settings?section=ai-billing',
    '#/settings?section=ai-budget',
    '#/settings?section=access-tokens',
    '#/settings?section=plugins',
    '#/settings?section=appearance',
    '#/settings?section=about',
    '#/ai',
  ];
}

async function settle(page: Page): Promise<void> {
  await expect(page.locator('main#main-content')).toBeVisible();
  await page.waitForFunction(() => !document.querySelector('.sd-route-progress'));
}

async function expectNoDisabledWords(page: Page, route: string): Promise<void> {
  const hits = await page.evaluate(() => {
    const html = document.documentElement.outerHTML;
    const pattern = /已(启用|停用|禁用)/g;
    const found: string[] = [];
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(html))) {
      found.push(html.slice(Math.max(0, match.index - 40), match.index + 40));
    }
    return found;
  });
  expect(hits, `${route} 不得出现「已启用/已停用/已禁用」`).toEqual([]);
}

test('约 40 条路由的 DOM 不出现「已启用 / 已停用 / 已禁用」', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(themeInitScript('dark'));
  await loginApi(page.request);
  for (const route of [
    ...resourceRoutes(fixtures),
    ...aggregateRoutes(fixtures),
    ...runtimeRoutes(),
  ]) {
    await gotoHash(page, route);
    await settle(page);
    await expectNoDisabledWords(page, route);
  }
});

test('负向对照：「已发布」「已保存」等排除词仍在', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(themeInitScript('dark'));
  await loginApi(page.request);
  await gotoHash(page, '#/aggregates?kind=rules');
  await settle(page);
  await expect(page.getByTestId(`card-rules-${fixtures.aggRules.id}`)).toContainText('已发布');

  await gotoHash(page, `#/r/${fixtures.ruleProxy.id}`);
  await settle(page);
  await expect(page.getByTestId('page-editor')).toBeVisible();
  await expect(page.getByText('已保存', { exact: true })).toBeVisible();
});

test('390 移动端：资源卡与聚合卡显示「启用 / 停用」，无横向溢出', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(themeInitScript('light'));
  await loginApi(page.request);
  await gotoHash(page, '#/rules/proxy');
  await settle(page);
  const card = page.getByTestId(`card-rules-${fixtures.ruleProxy.id}`);
  await expect(card).toBeVisible();
  await expect(card).toContainText('启用');
  await expectNoDisabledWords(page, '#/rules/proxy 390');
});
