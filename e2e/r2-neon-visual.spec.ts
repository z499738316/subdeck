import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import {
  browserVersion,
  captureShot,
  cleanupFixtures,
  ensureVisualDir,
  expectNoFixtureResidue,
  gotoHash,
  loginApi,
  seedFixtures,
  themeInitScript,
  uniqueSuffix,
  type Fixtures,
} from './r1-helpers';

/*
 * P8-R2 02 §5.2 霓虹专项矩阵：N01–N14 × 3 视口 = 42 张。
 * 全部在 prefers-reduced-motion: reduce 下拍摄，冻结循环动画；静态渐变/光晕/描边仍可见。
 * 不复用浅/深色全量矩阵，避免基线规模翻倍。
 */

const PREFIX = `R2-T-N-${uniqueSuffix()}-`;
const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 900, height: 900 },
  { width: 1440, height: 900 },
] as const;

test.use({ reducedMotion: 'reduce' });

let api: APIRequestContext;
let fixtures: Fixtures;
let version = 'unknown';

test.beforeAll(async ({ playwright, baseURL, browser }) => {
  api = await playwright.request.newContext({ baseURL });
  await loginApi(api);
  fixtures = await seedFixtures(api, PREFIX);
  version = await browserVersion(browser);
  ensureVisualDir();
});

test.afterAll(async () => {
  if (fixtures) {
    const leftovers = await cleanupFixtures(api, fixtures);
    expect(leftovers, '清理失败项').toEqual([]);
    await expectNoFixtureResidue(api, PREFIX);
  }
  await api?.dispose();
});

async function neonPage(page: Page, viewport: { width: number; height: number }): Promise<void> {
  await page.setViewportSize(viewport);
  await page.addInitScript(themeInitScript('neon'));
}

async function captureNeon(
  page: Page,
  group: string,
  viewport: { width: number; height: number },
  route: string,
  fixture: string,
  name: string,
): Promise<void> {
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'neon');
  await captureShot(
    page,
    {
      group,
      theme: 'neon',
      viewport,
      route,
      fixture,
      browserVersion: version,
      note: 'reduced-motion',
    },
    name,
  );
}

const NEON_GROUPS = [
  { group: 'N01', fixture: '登录', route: () => '#/login', login: false },
  { group: 'N02', fixture: '初始化', route: () => '#/login', login: false, setup: true },
  { group: 'N03', fixture: '登录错误', route: () => '#/login', login: false, loginError: true },
  { group: 'N04', fixture: '资源列表', route: () => '#/', testId: 'page-resources' },
  { group: 'N05', fixture: '聚合列表', route: () => '#/aggregates', testId: 'page-aggregates' },
  { group: 'N06', fixture: 'AI 助手', route: () => '#/ai', testId: 'page-ai' },
  {
    group: 'N07',
    fixture: '接入与状态',
    route: () => '#/services/clients',
    testId: 'page-services',
  },
  { group: 'N08', fixture: '统计与日志', route: () => '#/logs?tab=access', testId: 'page-logs' },
  {
    group: 'N09',
    fixture: '设置',
    route: () => '#/settings?section=about',
    testId: 'page-settings',
  },
] as const;

for (const viewport of VIEWPORTS) {
  for (const group of NEON_GROUPS) {
    test(`${group.group} ${group.fixture} neon ${viewport.width}`, async ({ page }) => {
      await neonPage(page, viewport);
      if (group.login === false) {
        if ('setup' in group && group.setup) {
          await page.route('**/deck/api/auth/me', (route) =>
            route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({
                authenticated: false,
                initialized: false,
                version: 'fixture',
                icpNumber: '',
                policeNumber: '',
                username: '',
              }),
            }),
          );
        } else if ('loginError' in group && group.loginError) {
          await page.route('**/deck/api/auth/login', (route) =>
            route.fulfill({
              status: 401,
              contentType: 'application/json',
              body: JSON.stringify({ error: { message: '账号或密码错误' } }),
            }),
          );
        }
      } else {
        await loginApi(page.request);
      }
      const route = group.route();
      await gotoHash(page, route);
      if ('loginError' in group && group.loginError) {
        await expect(page.getByRole('button', { name: '登录', exact: true })).toBeVisible();
        await page.locator('input[name="username"]').fill('fixture-admin');
        await page.locator('#login-password').fill('fixture-password');
        await page.getByRole('button', { name: '登录', exact: true }).click();
        await expect(page.getByRole('alert')).toBeVisible();
      } else if ('setup' in group && group.setup) {
        await expect(page.getByLabel('管理员账号')).toBeVisible();
      } else if ('testId' in group) {
        await expect(page.getByTestId(group.testId)).toBeVisible();
      } else {
        await expect(page.getByRole('button', { name: '登录', exact: true })).toBeVisible();
      }
      await captureNeon(
        page,
        group.group,
        viewport,
        route,
        group.fixture,
        `${group.group.toLowerCase()}-neon-${viewport.width}`,
      );
    });
  }
}

for (const viewport of VIEWPORTS) {
  test(`N10 资源编辑器 neon ${viewport.width}`, async ({ page }) => {
    await neonPage(page, viewport);
    await loginApi(page.request);
    const route = `#/r/${fixtures.ruleProxy.id}`;
    await gotoHash(page, route);
    await expect(page.getByTestId('page-editor')).toBeVisible();
    await expect(page.getByTestId('editor-codemirror')).toBeVisible();
    await captureNeon(page, 'N10', viewport, route, '资源编辑器', `n10-neon-${viewport.width}`);
  });

  test(`N11 AI 网关弹窗 neon ${viewport.width}`, async ({ page }) => {
    await neonPage(page, viewport);
    await loginApi(page.request);
    const route = '#/aggregates?kind=ai';
    await gotoHash(page, route);
    await expect(page.getByTestId('page-aggregates')).toBeVisible();
    const card = page.getByTestId(`card-ai-${fixtures.aggAi.id}`);
    await card.getByRole('button', { name: '网关信息' }).click();
    const dialog = page.getByRole('dialog').filter({ hasText: '网关 Base URL' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: '轮换', exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: '复制受保护链接' })).toBeVisible();
    await captureNeon(page, 'N11', viewport, route, 'AI 网关弹窗', `n11-neon-${viewport.width}`);
  });

  test(`N12 一次性密钥面板 neon ${viewport.width}`, async ({ page }) => {
    await neonPage(page, viewport);
    await loginApi(page.request);
    const route = '#/aggregates?kind=ai';
    await gotoHash(page, route);
    await expect(page.getByTestId('page-aggregates')).toBeVisible();
    const card = page.getByTestId(`card-ai-${fixtures.aggAi.id}`);
    await card.getByRole('button', { name: '网关信息' }).click();
    const dialog = page.getByRole('dialog').filter({ hasText: '网关 Base URL' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: '轮换', exact: true }).click();
    const confirm = page.getByRole('alertdialog').filter({ hasText: '轮换网关密钥？' });
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: '轮换密钥' }).click();
    await expect(dialog.getByText('新网关密钥（仅显示一次）')).toBeVisible();
    await captureNeon(page, 'N12', viewport, route, '一次性密钥面板', `n12-neon-${viewport.width}`);
  });

  test(`N13 聚合编辑器密钥区 neon ${viewport.width}`, async ({ page }) => {
    await neonPage(page, viewport);
    await loginApi(page.request);
    const route = '#/aggregates';
    await gotoHash(page, route);
    await expect(page.getByTestId('page-aggregates')).toBeVisible();
    const card = page.getByTestId(`card-ai-${fixtures.aggAi.id}`);
    await card.getByRole('button', { name: '编辑', exact: true }).click();
    const dialog = page.getByTestId('dialog-aggregate');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('已保存的访问密钥');
    await captureNeon(
      page,
      'N13',
      viewport,
      route,
      '聚合编辑器密钥区',
      `n13-neon-${viewport.width}`,
    );
  });

  test(`N14 外观设置霓虹选中 neon ${viewport.width}`, async ({ page }) => {
    await neonPage(page, viewport);
    await loginApi(page.request);
    const route = '#/settings?section=appearance';
    await gotoHash(page, route);
    await expect(page.getByTestId('page-settings')).toBeVisible();
    await page.getByTestId('action-theme-neon').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'neon');
    await captureNeon(page, 'N14', viewport, route, '外观设置', `n14-neon-${viewport.width}`);
  });
}
