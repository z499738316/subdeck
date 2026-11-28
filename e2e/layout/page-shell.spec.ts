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
} from '../helpers/e2e-helpers';

/*
 * P8-R2 AC-R2-01/02/03/04（2.6.0 视觉 v2）：登录双栏结构、壳高度对齐、sticky 与路由滚动。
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
  theme: 'dark' | 'light',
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

/*
 * 登录卡带入场动画（桌面 220ms / 移动端 180ms 的 sd-auth-enter[_mobile]）。动画进行中卡片
 * 的 translateY 是非整像素值，Chromium 对带 transform 的元素做 getBoundingClientRect() 时
 * 走浮点矩阵换算，44px 会返回 43.999969（44 − 1/32768，float32 舍入）。等动画结束（卡片
 * transform 为精确单位矩阵）后再测量，避免把亚像素舍入误判成布局回归。
 */
async function waitForLoginEnter(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const card = document.querySelector('main > section');
      if (!card) return false;
      const style = getComputedStyle(card);
      // prefers-reduced-motion 下 .sd-auth-card 的 animation 为 none。
      if (style.animationName === 'none') return true;
      return style.transform === 'none' || style.transform === 'matrix(1, 0, 0, 1, 0, 0)';
    },
    undefined,
    { timeout: 5_000 },
  );
}

/*
 * 触控目标仍要求真实的 >= 目标 CSS px；这里只容忍 Chromium 矩阵换算带来的 0.01px 级
 * 浮点误差，不是放宽产品尺寸标准（真实回归到 43px/40px 仍会失败）。
 */
function expectAtLeastCssPx(actual: number | undefined, minimum: number, label: string): void {
  expect(
    actual ?? 0,
    `${label} 至少 ${minimum} CSS px（允许 0.01px 浮点舍入）`,
  ).toBeGreaterThanOrEqual(minimum - 0.01);
}

// AC-R2-01 登录双栏结构（02-ui §4.12）
test('AC-R2-01 1440x900 深色：表单卡 440px、品牌面板、信息顺序', async ({ page }) => {
  await openLogin(page, { width: 1440, height: 900 }, 'dark');
  const cards = page.locator('main > section');
  await expect(cards).toHaveCount(1);
  const box = await cards.first().boundingBox();
  expect(box, '登录卡片可见').toBeTruthy();
  expect(Math.abs((box?.width ?? 0) - 440)).toBeLessThanOrEqual(8);

  const heading = page.getByRole('heading', { name: '登录', exact: true });
  const subtitle = page.getByText('使用管理员账号登录。');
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
  await expect(page.getByText('订阅控制台 · 安全登录')).toBeVisible();
  await expect(page.getByText('© 2026 订阅控制台')).toBeVisible();
  await expect(page.getByTestId('login-brand-panel')).toBeVisible();
  await expect(page.getByText('自托管订阅聚合与 AI 聚合管理台。')).toBeVisible();
  await expect(page.getByText('本地部署')).toBeVisible();
});

test('390x844：无横向滚动、输入 16px、主按钮 >=44', async ({ page }) => {
  await openLogin(page, { width: 390, height: 844 }, 'light');
  await waitForLoginEnter(page);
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
  expectAtLeastCssPx(button?.height, 44, '主登录按钮高度');
  const eye = await page.getByRole('button', { name: '显示密码' }).boundingBox();
  expectAtLeastCssPx(eye?.width, 44, '密码显隐按钮宽度');
  expectAtLeastCssPx(eye?.height, 44, '密码显隐按钮高度');
});

test('已存 neon：首帧回落深色、改写存储且不白屏', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    localStorage.setItem('subdeck:theme', 'neon');
  });
  await gotoHash(page, '#/login');
  await expect(page.getByRole('button', { name: '登录', exact: true })).toBeVisible();
  const html = page.locator('html');
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await expect(html).toHaveAttribute('data-theme-mode', 'dark');
  expect(await page.evaluate(() => localStorage.getItem('subdeck:theme'))).toBe('dark');
  const scheme = await html.evaluate((element) => getComputedStyle(element).colorScheme);
  expect(scheme).toContain('dark');
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#050913');
  const background = await page
    .locator('body')
    .evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(background).toBe('rgb(5, 9, 19)');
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
  test(`桌面 ${viewport.width}x${viewport.height} 短页面页脚贴底、无横向溢出`, async ({ page }) => {
    await openShortPage(page, viewport);
    const metrics = await readMetrics(page);
    // 视觉 v2 页头/统计/筛选卡更高：1366×768 允许纵向滚动，1440×900 仍要求整页可见。
    if (viewport.height >= 900) {
      expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.innerHeight + 1);
    }
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
    // 壳层 v3：浮动卡 top 120、bottom 64（距视口底），高度 = 视口 − 184。
    expect(metrics.sidebarBottom ?? 0).toBeCloseTo(metrics.innerHeight - 64, 0);
    expect(metrics.sidebarHeight ?? 0).toBeCloseTo(metrics.innerHeight - 184, 0);
    expect(
      Math.abs((metrics.footerBottom ?? 0) - metrics.innerHeight),
      '桌面页脚底边贴视口底边',
    ).toBeLessThanOrEqual(1);
    expect(metrics.mainOverflowY).not.toBe('auto');
    expect(metrics.mainOverflowY).not.toBe('scroll');
  });
}

test('390x844 短页面：无横向滚动，页脚为内容末尾静态块（不固定）', async ({ page }) => {
  await openShortPage(page, { width: 390, height: 844 });
  const metrics = await readMetrics(page);
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const footer = await page.getByTestId('shell-footer').evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      position: getComputedStyle(element).position,
      height: rect.height,
      bottom: rect.bottom,
    };
  });
  expect(footer.position).toBe('static');
  expect(footer.height, '390 静态页脚最小高 56').toBeGreaterThanOrEqual(55);
  expect(footer.height).toBeLessThanOrEqual(72);
  const nav = await page.getByRole('navigation', { name: '移动主导航' }).boundingBox();
  expect(nav, '底部导航可见').toBeTruthy();
  expect(footer.bottom, '页脚不压底部导航').toBeLessThanOrEqual((nav?.y ?? 0) + 1);
});

test('长编辑器：窗口滚动、浮动卡高度、sticky header 顶边 104', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await gotoHash(page, `#/r/${fixtures.ruleProxy.id}`);
  const header = page.getByTestId('resource-editor-header');
  await expect(header).toBeVisible();
  const headerClass = (await header.getAttribute('class')) ?? '';
  expect(headerClass).toContain('top-[calc(var(--layout-appbar)+var(--layout-tabbar))]');
  expect(headerClass).not.toMatch(/\btop-0\b/);
  await page.evaluate(() => window.scrollTo(0, 600));
  await expect(header).toBeVisible();
  const metrics = await page.evaluate(() => {
    const sidebar = document.querySelector('aside');
    const header = document.querySelector('[data-testid="resource-editor-header"]');
    const main = document.querySelector('main');
    return {
      sidebarHeight: sidebar?.getBoundingClientRect().height ?? 0,
      sidebarBottom: sidebar?.getBoundingClientRect().bottom ?? 0,
      headerTop: header?.getBoundingClientRect().top ?? -1,
      mainOverflowY: main ? getComputedStyle(main).overflowY : 'missing',
      innerHeight: window.innerHeight,
    };
  });
  expect(metrics.sidebarHeight).toBeCloseTo(metrics.innerHeight - 184, 0);
  expect(metrics.sidebarBottom).toBeCloseTo(metrics.innerHeight - 64, 0);
  expect(Math.abs(metrics.headerTop - 104)).toBeLessThanOrEqual(1);
  expect(metrics.mainOverflowY).not.toBe('auto');
  expect(metrics.mainOverflowY).not.toBe('scroll');
});

test('移动长页面滚到底：静态页脚位于内容末尾且不被底栏遮挡', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await loginApi(page.request);
  await gotoHash(page, `#/r/${fixtures.ruleProxy.id}`);
  await expect(page.getByTestId('page-editor')).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const metrics = await readMetrics(page);
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
  const footer = page.getByTestId('shell-footer');
  await expect(footer).toBeVisible();
  const footerBox = await footer.boundingBox();
  const navBox = await page.getByRole('navigation', { name: '移动主导航' }).boundingBox();
  expect((footerBox?.y ?? 0) + (footerBox?.height ?? 0)).toBeLessThanOrEqual((navBox?.y ?? 0) + 1);
});
