import {
  e2eApiContext,
  expect,
  test,
  type APIRequestContext,
  type Page,
} from '../helpers/playwright';
import {
  ADMIN_PASSWORD,
  cleanupFixtures,
  expectNoFixtureResidue,
  gotoHash,
  loginApi,
  seedFixtures,
  uniqueSuffix,
  type Fixtures,
} from '../helpers/e2e-helpers';

/*
 * 02 §9.3 路由矩阵：监控两 tab + 未知 hash。
 * 每条断言：页面渲染、导航 active、document.title、URL 规范化、刷新恢复、前进/后退。
 */

const PREFIX = `R1-T-R-${uniqueSuffix()}-`;

let api: APIRequestContext;
let fixtures: Fixtures;
let ruleId = 0;
let opmlId = 0;
let aiId = 0;
let profileId = 0;
let mcpAggregationId = 0;

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
  fixtures = await seedFixtures(api, PREFIX);
  ruleId = fixtures.ruleProxy.id;
  opmlId = fixtures.opml.id;
  aiId = fixtures.aiModel.id;
  profileId = fixtures.aggProfile.id;
  mcpAggregationId = fixtures.mcp.aggregationId;
  syncDynamicRoutes();
});

test.afterAll(async () => {
  if (fixtures) {
    const leftovers = await cleanupFixtures(api, fixtures);
    expect(leftovers, '清理失败项').toEqual([]);
    await expectNoFixtureResidue(api, PREFIX);
  }
  await api?.dispose();
});

interface RouteCase {
  name: string;
  hash: string;
  expectedHash: string;
  pageTestId: string;
  titleLabel: string;
  navKey?: string;
  reloadable?: boolean;
}

const routeCases: RouteCase[] = [
  {
    name: '资源列表根',
    hash: '#/',
    expectedHash: '#/',
    pageTestId: 'page-resources',
    titleLabel: '资源',
    navKey: '资源',
  },
  {
    name: '规则列表',
    hash: '#/rules',
    expectedHash: '#/rules',
    pageTestId: 'page-resources',
    titleLabel: '规则',
    navKey: '资源',
  },
  {
    name: '代理规则列表',
    hash: '#/rules/proxy',
    expectedHash: '#/rules/proxy',
    pageTestId: 'page-resources',
    titleLabel: '代理规则',
    navKey: '资源',
  },
  {
    name: '替换规则列表',
    hash: '#/rules/replace',
    expectedHash: '#/rules/replace',
    pageTestId: 'page-resources',
    titleLabel: '书源净化',
    navKey: '资源',
  },
  {
    name: 'TOC 规则列表',
    hash: '#/rules/toc',
    expectedHash: '#/rules/toc',
    pageTestId: 'page-resources',
    titleLabel: '书源目录',
    navKey: '资源',
  },
  {
    name: 'TVBox 列表',
    hash: '#/tvbox',
    expectedHash: '#/tvbox',
    pageTestId: 'page-resources',
    titleLabel: 'TVBox',
    navKey: '资源',
  },
  {
    name: '书源列表',
    hash: '#/booksources',
    expectedHash: '#/booksources',
    pageTestId: 'page-resources',
    titleLabel: '书源',
    navKey: '资源',
  },
  {
    name: 'OPML 列表',
    hash: '#/opml',
    expectedHash: '#/opml',
    pageTestId: 'page-resources',
    titleLabel: 'OPML',
    navKey: '资源',
  },
  {
    name: 'AI 模型列表',
    hash: '#/ai-models',
    expectedHash: '#/ai-models',
    pageTestId: 'page-resources',
    titleLabel: 'AI 模型',
    navKey: '资源',
  },
  {
    name: '订阅集合',
    hash: '#/subscriptions',
    expectedHash: '#/subscriptions',
    pageTestId: 'page-resources',
    titleLabel: '代理订阅',
    navKey: '资源',
  },
  {
    name: '订阅新建页',
    hash: '#/subscriptions/new',
    expectedHash: '#/subscriptions/new',
    pageTestId: 'page-subscription',
    titleLabel: '代理订阅',
    navKey: '资源',
  },
  {
    name: '其他资源',
    hash: '#/generic',
    expectedHash: '#/generic',
    pageTestId: 'page-resources',
    titleLabel: '通用',
    navKey: '资源',
  },
  {
    name: 'MCP 服务页',
    hash: '#/mcp',
    expectedHash: '#/mcp',
    pageTestId: 'page-mcp',
    titleLabel: 'MCP 服务',
    navKey: '资源',
  },
  {
    name: '资源编辑器',
    hash: `#/r/${ruleId}`,
    expectedHash: `#/r/${ruleId}`,
    pageTestId: 'page-editor',
    titleLabel: '资源编辑器',
    navKey: '资源',
  },
  {
    name: 'OPML 编辑器',
    hash: `#/r/${opmlId}`,
    expectedHash: `#/r/${opmlId}`,
    pageTestId: 'page-opml',
    titleLabel: '资源编辑器',
    navKey: '资源',
  },
  {
    name: 'AI 模型编辑器',
    hash: `#/r/${aiId}`,
    expectedHash: `#/r/${aiId}`,
    pageTestId: 'page-ai-cluster-editor',
    titleLabel: '资源编辑器',
    navKey: '资源',
  },
  {
    name: '整包编辑器',
    hash: `#/profile/${profileId}`,
    expectedHash: `#/profile/${profileId}`,
    pageTestId: 'page-profile',
    titleLabel: '整包编辑器',
    navKey: '聚合',
  },
  {
    name: '聚合列表',
    hash: '#/aggregates',
    expectedHash: '#/aggregates',
    pageTestId: 'page-aggregates',
    titleLabel: '聚合',
    navKey: '聚合',
  },
  {
    name: '聚合列表 kind 过滤',
    hash: '#/aggregates?kind=ai',
    expectedHash: '#/aggregates?kind=ai',
    pageTestId: 'page-aggregates',
    titleLabel: '聚合',
    navKey: '聚合',
  },
  {
    name: 'MCP 聚合详情',
    hash: `#/aggregates/mcp/${mcpAggregationId}`,
    expectedHash: `#/aggregates/mcp/${mcpAggregationId}`,
    pageTestId: 'page-mcp-aggregate',
    titleLabel: 'MCP 聚合详情',
    navKey: '聚合',
  },
  {
    name: 'AI 工作台',
    hash: '#/ai',
    expectedHash: '#/ai',
    pageTestId: 'page-ai',
    titleLabel: 'AI 工作台',
    navKey: 'AI 工作台',
  },
  {
    name: '监控（默认主机）',
    hash: '#/monitor',
    expectedHash: '#/monitor/hosts',
    pageTestId: 'page-monitor',
    titleLabel: '监控',
    navKey: '监控',
  },
  {
    name: '监控主机',
    hash: '#/monitor/hosts',
    expectedHash: '#/monitor/hosts',
    pageTestId: 'page-monitor',
    titleLabel: '监控',
    navKey: '监控',
  },
  {
    name: '监控服务',
    hash: '#/monitor/services',
    expectedHash: '#/monitor/services',
    pageTestId: 'page-monitor',
    titleLabel: '监控',
    navKey: '监控',
  },
  {
    name: '日志',
    hash: '#/logs',
    expectedHash: '#/logs',
    pageTestId: 'page-logs',
    titleLabel: '统计与日志',
    navKey: '统计与日志',
  },
  {
    name: '统计',
    hash: '#/stats',
    expectedHash: '#/stats',
    pageTestId: 'page-logs',
    titleLabel: '统计与日志',
    navKey: '统计与日志',
  },
  {
    name: '设置',
    hash: '#/settings',
    expectedHash: '#/settings',
    pageTestId: 'page-settings',
    titleLabel: '设置',
    navKey: '设置',
  },
  {
    name: '插件管理',
    hash: '#/plugins',
    expectedHash: '#/plugins',
    pageTestId: 'page-plugins',
    titleLabel: '插件管理',
    navKey: '插件管理',
  },
  {
    name: '插件页面（未安装）',
    hash: '#/plugins/zz-no-such-plugin',
    expectedHash: '#/plugins/zz-no-such-plugin',
    pageTestId: 'page-plugin',
    titleLabel: '插件',
    navKey: '插件管理',
  },
];

/** 路由 id 在 beforeAll 才生成，必须在 import 后回填 hash。 */
function syncDynamicRoutes(): void {
  const set = (name: string, hash: string): void => {
    const item = routeCases.find((route) => route.name === name);
    if (!item) throw new Error(`缺少路由用例：${name}`);
    item.hash = hash;
    item.expectedHash = hash;
  };
  set('资源编辑器', `#/r/${ruleId}`);
  set('OPML 编辑器', `#/r/${opmlId}`);
  set('AI 模型编辑器', `#/r/${aiId}`);
  set('整包编辑器', `#/profile/${profileId}`);
  set('MCP 聚合详情', `#/aggregates/mcp/${mcpAggregationId}`);
}

async function assertRouteBasics(page: Page, route: RouteCase): Promise<void> {
  await expect(page.getByTestId(route.pageTestId)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(route.expectedHash.replace(/[?]/g, '\\?')));
  await expect(page).toHaveTitle(new RegExp(`${route.titleLabel} · subdeck`));
  const h1Count = await page.locator('main h1, h1').count();
  expect(h1Count, '每页恰好一个 h1').toBe(1);
  if (route.navKey) {
    const active = page.locator(`nav[aria-label="主导航"] a[aria-current="page"]`);
    await expect(active).toHaveCount(1);
    await expect(active).toContainText(route.navKey);
  }
}

async function assertRouteReloadAndHistory(page: Page, route: RouteCase): Promise<void> {
  // 刷新可恢复
  await page.reload();
  await expect(page.getByTestId(route.pageTestId)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(route.expectedHash.replace(/[?]/g, '\\?')));

  // 前进/后退可用
  if (route.expectedHash !== '#/settings') {
    await gotoHash(page, '#/settings');
    await expect(page.getByTestId('page-settings')).toBeVisible();
    await page.goBack();
    await expect(page.getByTestId(route.pageTestId)).toBeVisible();
    await expect(page).toHaveURL(new RegExp(route.expectedHash.replace(/[?]/g, '\\?')));
    await page.goForward();
    await expect(page.getByTestId('page-settings')).toBeVisible();
  }
}

test.describe('路由矩阵', () => {
  test('登录页深链：未登录先登录并在登录后回到原 hash', async ({ page }) => {
    await gotoHash(page, '#/settings');
    await expect(page).toHaveURL(/#\/login/);
    const returnHash = await page.evaluate(() => sessionStorage.getItem('subdeck:return-hash'));
    expect(returnHash).toBe('#/settings');
    await expect(page.getByRole('button', { name: '登录', exact: true })).toBeVisible();
    await page.locator('input[name="username"]').fill('admin');
    await page.locator('#login-password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await expect(page).toHaveURL(/#\/settings/);
    await expect(page.getByTestId('page-settings')).toBeVisible();
    await expect(page).toHaveTitle(/subdeck/);
  });

  for (const route of routeCases) {
    test(`路由 ${route.name}`, async ({ page }) => {
      await loginApi(page.request);
      await gotoHash(page, route.hash);
      await assertRouteBasics(page, route);
      await assertRouteReloadAndHistory(page, route);
    });
  }
});

test.describe('资源新建入口', () => {
  test('「全部」先选类型（8 项）；类型页直接打开本类型创建（无类型选择器）', async ({ page }) => {
    await loginApi(page.request);
    await gotoHash(page, '#/');
    await expect(page.getByTestId('page-resources')).toBeVisible();
    const create = page.getByTestId('action-new-resource');
    await expect(create).toHaveCount(1);
    await create.click();
    const picker = page.getByTestId('dialog-type-picker');
    await expect(picker).toBeVisible();
    await expect(picker.getByTestId(/^type-option-/)).toHaveCount(8);
    await expect(picker.getByRole('link', { name: 'AI 生成' })).toHaveCount(0);
    await picker.getByTestId('type-option-tvbox_json').click();
    const dialog = page.getByTestId('dialog-new-resource');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('新建 TVBox');
    await expect(dialog.getByTestId('field-kind')).toHaveCount(0);

    await page.keyboard.press('Escape');
    await gotoHash(page, '#/tvbox');
    await expect(page.getByTestId('page-resources')).toBeVisible();
    await page.getByTestId('action-new-resource').click();
    await expect(page.getByTestId('dialog-new-resource')).toContainText('新建 TVBox');
    await expect(page.getByTestId('dialog-type-picker')).toHaveCount(0);
  });
});

test.describe('路由矩阵 · 回落与 canonical', () => {
  test('未知 hash replace 回 #/ 且不新增历史', async ({ page }) => {
    await loginApi(page.request);
    await gotoHash(page, '#/settings');
    await expect(page.getByTestId('page-settings')).toBeVisible();
    const historyBefore = await page.evaluate(() => history.length);
    await page.evaluate(() => {
      location.hash = '#/r1-no-such-route';
    });
    await expect(page.getByTestId('page-resources')).toBeVisible();
    expect(await page.evaluate(() => location.hash)).toBe('#/');
    const historyAfter = await page.evaluate(() => history.length);
    expect(historyAfter).toBeLessThanOrEqual(historyBefore + 1);
  });

  test('已移除的 MCP 聚合列表深链回落到资源首页', async ({ page }) => {
    await loginApi(page.request);
    await gotoHash(page, '#/aggregates/mcp');
    // 2.4.0 起 MCP 聚合并入 #/aggregates?kind=mcp，旧列表路由按未知路由处理。
    await expect(page.getByTestId('page-resources')).toBeVisible();
    expect(await page.evaluate(() => location.hash)).toBe('#/');
    await expect(page).toHaveTitle(/资源 · subdeck/);
  });

  test('聚合非法 kind 静默 canonical 回默认列表', async ({ page }) => {
    await loginApi(page.request);
    await gotoHash(page, '#/aggregates?kind=r1-invalid');
    await expect(page.getByTestId('page-aggregates')).toBeVisible();
    await expect(page).toHaveURL(/#\/aggregates$/);
  });

  test('AI 编辑器旧 Tab 深链回退模型 Tab，新 Tab 直达', async ({ page }) => {
    await loginApi(page.request);
    for (const legacy of ['connection', 'billing', 'unknown']) {
      await gotoHash(page, `#/r/${aiId}?tab=${legacy}`);
      await expect(page.getByTestId('page-ai-cluster-editor')).toBeVisible();
      await expect(page.getByTestId('model-card-grid')).toBeVisible();
      await expect(page).not.toHaveURL(/tab=/);
    }
    await gotoHash(page, `#/r/${aiId}?tab=mappings`);
    await expect(page.getByTestId('mapping-tab')).toBeVisible();
    await gotoHash(page, `#/r/${aiId}?tab=test`);
    await expect(page.getByTestId('model-card-grid')).toBeVisible();
    await expect(page).not.toHaveURL(/tab=/);
  });

  test('已登录访问 #/login replace 回默认页', async ({ page }) => {
    await loginApi(page.request);
    await gotoHash(page, '#/login');
    await expect(page.getByTestId('page-resources')).toBeVisible();
    await expect(page).toHaveURL(/#\/$/);
  });
});

async function assertMcpSubviewBasics(page: Page): Promise<void> {
  await loginApi(page.request);
  await gotoHash(page, '#/mcp');
  await expect(page.getByTestId('page-mcp')).toBeVisible();
  await expect(page.getByTestId('page-resources')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'MCP 服务', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: '返回资源' })).toHaveCount(0);
  await expect(page.getByRole('group', { name: '资源类型筛选' })).toHaveCount(1);
  const mcpChip = page.locator('button:has([data-testid="filter-mcp"])');
  await expect(mcpChip).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('button:has([data-testid="filter-all"])')).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  // MCP 与其他类型共用类型标签：数据加载后 9 个 chip 均有计数。
  await expect(mcpChip).toContainText(/MCP\d+/);
  await expect(page.getByRole('button', { name: '新建 MCP 服务', exact: true })).toHaveAttribute(
    'data-testid',
    'action-new-resource',
  );
  await expect(page.getByTestId('action-new-mcp')).toHaveCount(0);

  await page.locator('button:has([data-testid="filter-rules"])').click();
  await expect(page).toHaveURL(/#\/rules$/);
  await expect(page.getByTestId('page-resources')).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId('page-mcp')).toBeVisible();
  await expect(page).toHaveURL(/#\/mcp$/);
  await page.reload();
  await expect(page.getByTestId('page-mcp')).toBeVisible();
  await expect(page).toHaveURL(/#\/mcp$/);
}

async function openMcpSubviewFromAiModels(page: Page): Promise<void> {
  await loginApi(page.request);
  await gotoHash(page, '#/ai-models');
  await expect(page.getByTestId('page-resources')).toBeVisible();
  // 1b 反馈：AI 页的类型导航也显示全部类型计数，不因切到 AI 而消失。
  // 批2 AC-04：「全部」chip 加 sr-only 悬停提示（不含代理订阅与 MCP），innerText 不再「标签+数字」相邻；
  // 改为标签与计数元素（span.num）分别断言，意图不变。
  const allChip = page.locator('button:has([data-testid="filter-all"])');
  await expect(allChip).toContainText(/全部/);
  await expect(allChip.locator('span.num')).toHaveText(/\d/);
  await expect(page.locator('button:has([data-testid="filter-rules"])')).toContainText(/规则\d+/);
  await expect(page.locator('button:has([data-testid="filter-mcp"])')).toContainText(/MCP\d+/);
  await expect(page.locator('.sd-scene-pill')).toHaveCount(0);
  await page.locator('button:has([data-testid="filter-mcp"])').click();
  await expect(page.getByTestId('page-mcp')).toBeVisible();
  await expect(page.locator('button:has([data-testid="filter-mcp"])')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.getByRole('heading', { name: 'MCP 服务', exact: true })).toBeVisible();
}

test.describe('MCP 资源子视图', () => {
  test('筛选条高亮、共享页头与前进后退', async ({ page }) => {
    await assertMcpSubviewBasics(page);
  });

  test('从资源列表进入、后退恢复原筛选并跳转不带 q', async ({ page }) => {
    await openMcpSubviewFromAiModels(page);
    await page.goBack();
    await expect(page).toHaveURL(/#\/ai-models$/);
    await expect(page.getByTestId('page-resources')).toBeVisible();
    await expect(page.locator('button:has([data-testid="filter-ai_model"])')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.goForward();
    await expect(page.getByTestId('page-mcp')).toBeVisible();

    // MCP 的搜索词不带入其他资源列表。
    await gotoHash(page, '#/mcp?q=foo');
    await page.locator('button:has([data-testid="filter-rules"])').click();
    await expect(page).toHaveURL(/#\/rules$/);
  });

  test('加载失败仍保留页头与筛选条', async ({ page }) => {
    await loginApi(page.request);
    await page.route(/\/api\/v1\/mcp\/servers(\?.*)?$/, (route) =>
      route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({
          error: {
            code: 'internal_error',
            message: 'R1 模拟 MCP 接口失败',
            fieldErrors: [],
            requestId: 'r1-e2e',
          },
        }),
      }),
    );
    await gotoHash(page, '#/mcp');
    await expect(page.getByRole('heading', { name: 'MCP 服务', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: '返回资源' })).toHaveCount(0);
    await expect(page.getByRole('group', { name: '资源类型筛选' })).toBeVisible();
    await expect(page.getByText('重试')).toBeVisible();
  });
});
