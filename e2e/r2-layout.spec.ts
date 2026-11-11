import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import {
  cleanupFixtures,
  expectNoFixtureResidue,
  gotoHash,
  loginApi,
  seedFixtures,
  themeInitScript,
  uniqueSuffix,
  type Fixtures,
} from './r1-helpers';

/*
 * P8-R2 AC-R2-01/02/03/04：登录单列结构、壳高度对齐、sticky 与路由滚动。
 * 使用真实后端 + 临时 DATA_DIR；只创建/清理 R2-T-L- 前缀对象。
 */

const PREFIX = `R2-T-L-${uniqueSuffix()}-`;

let api: APIRequestContext;
let fixtures: Fixtures;

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await playwright.request.newContext({ baseURL });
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

async function openLogin(
  page: Page,
  viewport: { width: number; height: number },
  theme: 'dark' | 'light' | 'neon',
) {
  await page.setViewportSize(viewport);
  await page.addInitScript(themeInitScript(theme));
  await gotoHash(page, '#/login');
  await expect(page.getByRole('button', { name: '登录', exact: true })).toBeVisible();
}

async function openShortPage(page: Page, viewport: { width: number; height: number }) {
  await page.setViewportSize(viewport);
  await loginApi(page.request);
  await gotoHash(page, '#/logs?tab=notify');
  await expect(page.getByTestId('page-logs')).toBeVisible();
}

interface ShellMetrics {
  scrollWidth: number;
  clientWidth: number;
  scrollHeight: number;
  innerHeight: number;
  sidebarBottom: number | null;
  sidebarHeight: number | null;
  footerBottom: number | null;
  mainOverflowY: string;
}

async function readMetrics(page: Page): Promise<ShellMetrics> {
  return page.evaluate(() => {
    const sidebar = document.querySelector('aside');
    const footer = document.querySelector('footer');
    const main = document.querySelector('main');
    return {
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      scrollHeight: document.documentElement.scrollHeight,
      innerHeight: window.innerHeight,
      sidebarBottom: sidebar ? sidebar.getBoundingClientRect().bottom : null,
      sidebarHeight: sidebar ? sidebar.getBoundingClientRect().height : null,
      footerBottom: footer ? footer.getBoundingClientRect().bottom : null,
      mainOverflowY: main ? getComputedStyle(main).overflowY : 'missing',
    };
  });
}

// AC-R2-01 登录单列居中结构
test('AC-R2-01 1440x900 深色：卡片 392px、信息顺序、无双栏', async ({ page }) => {
  await openLogin(page, { width: 1440, height: 900 }, 'dark');
  const cards = page.locator('main > section');
  await expect(cards).toHaveCount(1);
  const box = await cards.first().boundingBox();
  expect(box, '登录卡片可见').toBeTruthy();
  expect(Math.abs((box?.width ?? 0) - 392)).toBeLessThanOrEqual(8);

  const heading = page.getByRole('heading', { name: 'Sub-Deck', exact: true });
  const subtitle = page.getByText('登录以管理你的发布配置');
  const username = page.getByLabel('账号');
  const password = page.locator('#login-password');
  const submit = page.getByRole('button', { name: '登录', exact: true });
  for (const locator of [heading, subtitle, username, password, submit]) {
    await expect(locator).toBeVisible();
  }
  const order = await Promise.all(
    [heading, subtitle, username, password, submit].map(
      async (locator) => (await locator.boundingBox())?.y,
    ),
  );
  for (let index = 1; index < order.length; index += 1) {
    expect(order[index] ?? 0, '信息顺序自上而下').toBeGreaterThan(order[index - 1] ?? 0);
  }
  await expect(page.getByText('Sub-Deck · 安全登录')).toBeVisible();
  await expect(page.getByText('© 2026 Sub-Deck')).toBeVisible();
});

test('390x844：无横向滚动、输入 16px、主按钮 >=44', async ({ page }) => {
  await openLogin(page, { width: 390, height: 844 }, 'light');
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
  const card = await page.locator('main > section').first().boundingBox();
  expect(card?.width ?? 999).toBeLessThanOrEqual(390 - 32 + 1);
  const fontSize = await page
    .locator('#login-password')
    .evaluate((element) => getComputedStyle(element).fontSize);
  expect(fontSize).toBe('16px');
  const button = await page.getByRole('button', { name: '登录', exact: true }).boundingBox();
  expect(button?.height ?? 0).toBeGreaterThanOrEqual(44);
  const eye = await page.getByRole('button', { name: '显示密码' }).boundingBox();
  expect(eye?.width ?? 0).toBeGreaterThanOrEqual(44);
  expect(eye?.height ?? 0).toBeGreaterThanOrEqual(44);
});

test('霓虹首帧：data-theme/color-scheme/meta 同步', async ({ page }) => {
  await openLogin(page, { width: 1440, height: 900 }, 'neon');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'neon');
  await expect(page.locator('html')).toHaveAttribute('data-theme-mode', 'neon');
  const scheme = await page
    .locator('html')
    .evaluate((element) => getComputedStyle(element).colorScheme);
  expect(scheme).toContain('dark');
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#05060b');
  const bg = await page
    .locator('body')
    .evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(bg).toBe('rgb(5, 6, 11)');
});

test('密码显隐只作用于当前输入并在失焦后复位', async ({ page }) => {
  await openLogin(page, { width: 1440, height: 900 }, 'dark');
  const password = page.locator('#login-password');
  await password.fill('secret-value');
  await page.getByRole('button', { name: '显示密码' }).click();
  await expect(password).toHaveAttribute('type', 'text');
  await page.getByLabel('账号').focus();
  await expect(password).toHaveAttribute('type', 'password');
});

test('初始化：确认密码就地报错；409 切回登录并显示 info notice', async ({ page }) => {
  let meCalls = 0;
  await page.route('**/deck/api/auth/me', (route) => {
    meCalls += 1;
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        authenticated: false,
        initialized: meCalls > 1,
        version: 'fixture',
        icpNumber: '',
        policeNumber: '',
        username: '',
      }),
    });
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(themeInitScript('dark'));
  await gotoHash(page, '#/login');
  await expect(page.getByLabel('管理员账号')).toBeVisible();
  await page.getByLabel('管理员账号').fill('fixture-admin');
  await page.locator('#setup-password').fill('fixture-password');
  await page.locator('#setup-confirm').fill('fixture-other');
  await page.getByRole('button', { name: '初始化并进入' }).click();
  await expect(page.getByText('两次输入的密码不一致')).toBeVisible();

  await page.locator('#setup-confirm').fill('fixture-password');
  await page.getByRole('button', { name: '初始化并进入' }).click();
  await expect(page.getByRole('status')).toContainText('管理员已存在，请直接登录');
  await expect(page.getByRole('button', { name: '登录', exact: true })).toBeVisible();
  await expect(page.getByLabel('账号')).toBeVisible();
});

// AC-R2-03/04 壳高度、页脚与 sticky
for (const viewport of [
  { width: 1440, height: 900 },
  { width: 1366, height: 768 },
] as const) {
  test(`桌面 ${viewport.width}x${viewport.height} 短页面整页不超出视口`, async ({ page }) => {
    await openShortPage(page, viewport);
    const metrics = await readMetrics(page);
    expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.innerHeight + 1);
    expect(metrics.sidebarBottom ?? 0).toBeGreaterThanOrEqual(metrics.innerHeight - 1);
    expect(metrics.sidebarBottom ?? 0).toBeLessThanOrEqual(metrics.innerHeight + 1);
    expect(metrics.footerBottom ?? 0).toBeLessThanOrEqual(metrics.innerHeight + 1);
    expect(metrics.mainOverflowY).not.toBe('auto');
    expect(metrics.mainOverflowY).not.toBe('scroll');
  });
}

test('390x844 短页面：无横向滚动，页脚在底栏上方', async ({ page }) => {
  await openShortPage(page, { width: 390, height: 844 });
  const metrics = await readMetrics(page);
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
  expect(metrics.footerBottom ?? 0).toBeLessThanOrEqual(metrics.innerHeight - 60 + 1);
});

test('长编辑器：窗口滚动、侧栏全高、sticky bar 顶边 52', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await gotoHash(page, `#/r/${fixtures.ruleProxy.id}`);
  await expect(page.getByTestId('editor-bar')).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 600));
  await expect(page.getByTestId('editor-bar')).toBeVisible();
  const metrics = await page.evaluate(() => {
    const sidebar = document.querySelector('aside');
    const bar = document.querySelector('[data-testid="editor-bar"]');
    const main = document.querySelector('main');
    return {
      sidebarHeight: sidebar?.getBoundingClientRect().height ?? 0,
      sidebarBottom: sidebar?.getBoundingClientRect().bottom ?? 0,
      barTop: bar?.getBoundingClientRect().top ?? -1,
      mainOverflowY: main ? getComputedStyle(main).overflowY : 'missing',
      innerHeight: window.innerHeight,
    };
  });
  expect(metrics.sidebarHeight).toBeGreaterThanOrEqual(metrics.innerHeight - 1);
  expect(metrics.sidebarBottom).toBeLessThanOrEqual(metrics.innerHeight + 1);
  expect(Math.abs(metrics.barTop - 52)).toBeLessThanOrEqual(1);
  expect(metrics.mainOverflowY).not.toBe('auto');
  expect(metrics.mainOverflowY).not.toBe('scroll');
});

test('移动长页面滚到底：页脚不被底栏遮挡', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await loginApi(page.request);
  await gotoHash(page, `#/r/${fixtures.ruleProxy.id}`);
  await expect(page.getByTestId('page-editor')).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const metrics = await readMetrics(page);
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
  expect(metrics.footerBottom ?? 0).toBeLessThanOrEqual(metrics.innerHeight - 60 + 1);
});
