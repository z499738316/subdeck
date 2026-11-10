import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import {
  cleanupFixtures,
  expectNoFixtureResidue,
  gotoHash,
  loginApi,
  seedFixtures,
  uniqueSuffix,
  type Fixtures,
} from './r1-helpers';

/*
 * 02 §9.3 路由矩阵：26 种形态 + 未知 hash。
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
  api = await playwright.request.newContext({ baseURL });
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
    titleLabel: '规则资源',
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
    titleLabel: '替换规则',
    navKey: '资源',
  },
  {
    name: 'TOC 规则列表',
    hash: '#/rules/toc',
    expectedHash: '#/rules/toc',
    pageTestId: 'page-resources',
    titleLabel: 'TOC 规则',
    navKey: '资源',
  },
  {
    name: 'TVBox 列表',
    hash: '#/tvbox',
    expectedHash: '#/tvbox',
    pageTestId: 'page-resources',
    titleLabel: 'TVBox 资源',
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
    titleLabel: 'OPML 订阅',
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
    titleLabel: '订阅集合',
    navKey: '资源',
  },
  {
    name: '其他资源',
    hash: '#/generic',
    expectedHash: '#/generic',
    pageTestId: 'page-resources',
    titleLabel: '其他资源',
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
    pageTestId: 'page-ai-editor',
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
    name: 'MCP 聚合列表',
    hash: '#/aggregates/mcp',
    expectedHash: '#/aggregates/mcp',
    pageTestId: 'page-mcp-aggregations',
    titleLabel: 'MCP 聚合',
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
    name: 'AI 助手',
    hash: '#/ai',
    expectedHash: '#/ai',
    pageTestId: 'page-ai',
    titleLabel: 'AI 助手',
    navKey: 'AI',
  },
  {
    name: '接入与状态（默认 family）',
    hash: '#/services',
    expectedHash: '#/services/family',
    pageTestId: 'page-services',
    titleLabel: '家庭服务',
    navKey: '接入与状态',
  },
  {
    name: '接入与状态 family',
    hash: '#/services/family',
    expectedHash: '#/services/family',
    pageTestId: 'page-services',
    titleLabel: '家庭服务',
    navKey: '接入与状态',
  },
  {
    name: '接入与状态 clients',
    hash: '#/services/clients',
    expectedHash: '#/services/clients',
    pageTestId: 'page-services',
    titleLabel: '客户端',
    navKey: '接入与状态',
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
  await expect(page).toHaveTitle(new RegExp(`${route.titleLabel} · Sub-Deck`));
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
    await page
      .locator('#login-password')
      .fill(process.env.E2E_ADMIN_PASSWORD || 'r1-e2e-admin-password');
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await expect(page).toHaveURL(/#\/settings/);
    await expect(page.getByTestId('page-settings')).toBeVisible();
    await expect(page).toHaveTitle(/Sub-Deck/);
  });

  for (const route of routeCases) {
    test(`路由 ${route.name}`, async ({ page }) => {
      await loginApi(page.request);
      await gotoHash(page, route.hash);
      await assertRouteBasics(page, route);
      await assertRouteReloadAndHistory(page, route);
    });
  }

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

  test('聚合非法 kind 静默 canonical 回默认列表', async ({ page }) => {
    await loginApi(page.request);
    await gotoHash(page, '#/aggregates?kind=r1-invalid');
    await expect(page.getByTestId('page-aggregates')).toBeVisible();
    await expect(page).toHaveURL(/#\/aggregates$/);
  });

  test('已登录访问 #/login replace 回默认页', async ({ page }) => {
    await loginApi(page.request);
    await gotoHash(page, '#/login');
    await expect(page.getByTestId('page-resources')).toBeVisible();
    await expect(page).toHaveURL(/#\/$/);
  });
});
