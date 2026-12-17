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
  readContentFrame,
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
  footerTop: number | null;
  footerBottom: number | null;
  mainOverflowY: string;
  scrollerScrollTop: number | null;
  scrollerScrollHeight: number | null;
  scrollerClientHeight: number | null;
  windowScrollY: number;
}

async function readMetrics(page: Page): Promise<ShellMetrics> {
  return page.evaluate(() => {
    const sidebar = document.querySelector('aside');
    const footer = document.querySelector('footer');
    const footerRect = footer?.getBoundingClientRect();
    const main = document.querySelector('main');
    const scroller = document.querySelector<HTMLElement>('[data-testid="shell-content-scroll"]');
    return {
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      scrollHeight: document.documentElement.scrollHeight,
      innerHeight: window.innerHeight,
      sidebarBottom: sidebar ? sidebar.getBoundingClientRect().bottom : null,
      sidebarHeight: sidebar ? sidebar.getBoundingClientRect().height : null,
      footerTop: footerRect?.top ?? null,
      footerBottom: footerRect?.bottom ?? null,
      mainOverflowY: main ? getComputedStyle(main).overflowY : 'missing',
      scrollerScrollTop: scroller?.scrollTop ?? null,
      scrollerScrollHeight: scroller?.scrollHeight ?? null,
      scrollerClientHeight: scroller?.clientHeight ?? null,
      windowScrollY: window.scrollY,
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
  await expect(page.getByText('subdeck · 安全登录')).toBeVisible();
  await expect(page.getByText('© 2026 subdeck')).toBeVisible();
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

test('已存 neon：首帧回落自动跟随系统，不改写存储且不白屏', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.addInitScript(() => {
    localStorage.setItem('subdeck:theme', 'neon');
  });
  await gotoHash(page, '#/login');
  await expect(page.getByRole('button', { name: '登录', exact: true })).toBeVisible();
  const html = page.locator('html');
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await expect(html).toHaveAttribute('data-theme-mode', 'auto');
  // 3.0 只接受 light/dark；未知旧值按 auto 解释但不改写存储。
  expect(await page.evaluate(() => localStorage.getItem('subdeck:theme'))).toBe('neon');
  const scheme = await html.evaluate((element) => getComputedStyle(element).colorScheme);
  expect(scheme).toContain('dark');
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#0a1220');
  const background = await page
    .locator('body')
    .evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(background).toBe('rgb(10, 18, 32)');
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
  await page.route('**/api/v1/auth/me', async (route) => {
    meCalls += 1;
    // 保留真实 csrfToken/_csrf cookie，只改写 initialized 以覆盖初始化→409 流程。
    const response = await route.fetch();
    const json = await response.json();
    json.data.initialized = meCalls > 1;
    return route.fulfill({ response, json });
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
  await expect(page.getByRole('status')).toContainText('管理员账号存在，请直接登录');
  await expect(page.getByRole('button', { name: '登录', exact: true })).toBeVisible();
  await expect(page.getByLabel('账号')).toBeVisible();
  await expect(page.getByText('已有管理员？返回登录')).toHaveCount(0);
  await expect(page.getByText('首次部署？初始化管理员')).toHaveCount(0);
});

// AC-R2-03/04 壳高度、页脚与 sticky（2.6.3 固定壳：外层不滚动、页脚为壳底层）
for (const viewport of [
  { width: 1440, height: 900 },
  { width: 1366, height: 768 },
] as const) {
  test(`桌面 ${viewport.width}x${viewport.height} 短页面页脚贴底、外层无滚动`, async ({ page }) => {
    await openShortPage(page, viewport);
    const metrics = await readMetrics(page);
    // 2.6.3：无论内容长短，documentElement 不产生纵向滚动。
    expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.innerHeight + 1);
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
    expect(metrics.windowScrollY).toBe(0);
    // 壳层：卡 top 80、bottom = 视口 − 页脚 48 − 16，高 = 视口 − 144。
    expect(metrics.sidebarBottom ?? 0).toBeCloseTo(metrics.innerHeight - 64, 0);
    expect(metrics.sidebarHeight ?? 0).toBeCloseTo(metrics.innerHeight - 144, 0);
    expect(
      Math.abs((metrics.footerBottom ?? 0) - metrics.innerHeight),
      '桌面页脚底边贴视口底边',
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs((metrics.footerTop ?? 0) - (metrics.innerHeight - 48)),
      '页脚为壳层 48 末行',
    ).toBeLessThanOrEqual(1);
    expect(metrics.mainOverflowY).not.toBe('auto');
    expect(metrics.mainOverflowY).not.toBe('scroll');
  });
}

test('390x844 短页面：外层无滚动，页脚常驻底栏上方且不压内容', async ({ page }) => {
  await openShortPage(page, { width: 390, height: 844 });
  const metrics = await readMetrics(page);
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
  expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.innerHeight + 1);
  expect(metrics.windowScrollY).toBe(0);
  const footer = await page.getByTestId('shell-footer').evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      position: getComputedStyle(element).position,
      height: rect.height,
      bottom: rect.bottom,
    };
  });
  expect(footer.position).toBe('static');
  expect(footer.height, '390 页脚 56–72').toBeGreaterThanOrEqual(55);
  expect(footer.height).toBeLessThanOrEqual(72);
  const nav = await page.getByRole('navigation', { name: '移动主导航' }).boundingBox();
  expect(nav, '底部导航可见').toBeTruthy();
  expect(footer.bottom, '页脚常驻底栏上方').toBeLessThanOrEqual((nav?.y ?? 0) + 1);
  const frame = await readContentFrame(page);
  expect(frame.bottom, '框底 = 页脚顶 − 8').toBeCloseTo((metrics.footerTop ?? 0) - 8, 0);
});

test('长编辑器：窗口不滚动、框内滚动、子页 header 吸顶 96', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await gotoHash(page, `#/r/${fixtures.ruleProxy.id}`);
  const header = page.getByTestId('resource-editor-header');
  await expect(header).toBeVisible();
  const headerClass = (await header.getAttribute('class')) ?? '';
  expect(headerClass).toContain('sticky');
  expect(headerClass).toMatch(/\btop-0\b/);
  expect(headerClass).not.toContain('layout-sticky-top');
  const frame = await readContentFrame(page);
  expect(frame.overflow).toBe('hidden');
  expect(frame.mainOverflowY).not.toBe('auto');
  expect(frame.mainOverflowY).not.toBe('scroll');
  expect(frame.contentLeft).toBeCloseTo(312, 0);
  expect(frame.contentRight).toBeCloseTo(1400, 0);
  expect(frame.height, '长内容框高仍为 756').toBeCloseTo(756, 0);
  await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>('[data-testid="shell-content-scroll"]');
    if (scroller) scroller.scrollTop = 600;
  });
  await expect(header).toBeVisible();
  const metrics = await page.evaluate(() => {
    const sidebar = document.querySelector('aside');
    const header = document.querySelector('[data-testid="resource-editor-header"]');
    const scroller = document.querySelector<HTMLElement>('[data-testid="shell-content-scroll"]');
    return {
      sidebarHeight: sidebar?.getBoundingClientRect().height ?? 0,
      sidebarBottom: sidebar?.getBoundingClientRect().bottom ?? 0,
      headerTop: header?.getBoundingClientRect().top ?? -1,
      scrollerScrollTop: scroller?.scrollTop ?? 0,
      windowScrollY: window.scrollY,
      innerHeight: window.innerHeight,
    };
  });
  expect(metrics.scrollerScrollTop).toBeGreaterThanOrEqual(100);
  expect(metrics.windowScrollY).toBe(0);
  expect(metrics.sidebarHeight).toBeCloseTo(metrics.innerHeight - 144, 0);
  expect(metrics.sidebarBottom).toBeCloseTo(metrics.innerHeight - 64, 0);
  expect(Math.abs(metrics.headerTop - 96)).toBeLessThanOrEqual(1);
});

/*
 * 2.6.3 AC-01/02：编辑器页头 page 变体与内容卡片同宽对齐。
 * 2.6.6：页面 16px 内边距由壳层内容框（border 1 + padding 15）承担，页头与卡片仍在框内缘
 * （x 相同）；三档视口均无横向滚动，滚动后页头仍吸在顶栏 64 下且可见。
 */
interface EditorAlignRect {
  x: number;
  right: number;
  width: number;
  top: number;
}

interface EditorAlignMetrics {
  header: EditorAlignRect;
  panel: EditorAlignRect;
  scrollWidth: number;
  clientWidth: number;
  scrollerScrollTop: number;
  windowScrollY: number;
  scrollHeight: number;
  innerHeight: number;
  headerPosition: string;
  headerStickyTop: string;
}

async function readEditorAlign(page: Page): Promise<EditorAlignMetrics> {
  return page.evaluate(() => {
    const root = document.querySelector('[data-testid="page-ai-cluster-editor"]');
    const header = root?.querySelector('[data-editor-header="page"]');
    const panel = root?.querySelector('.sd-panel');
    if (!header || !panel) throw new Error('编辑器页头或内容卡片缺失');
    const read = (element: Element): EditorAlignRect => {
      const rect = element.getBoundingClientRect();
      return { x: rect.x, right: rect.right, width: rect.width, top: rect.top };
    };
    const headerStyle = getComputedStyle(header);
    const scroller = document.querySelector<HTMLElement>('[data-testid="shell-content-scroll"]');
    return {
      header: read(header),
      panel: read(panel),
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      scrollerScrollTop: scroller?.scrollTop ?? 0,
      windowScrollY: window.scrollY,
      scrollHeight: document.documentElement.scrollHeight,
      innerHeight: window.innerHeight,
      headerPosition: headerStyle.position,
      headerStickyTop: headerStyle.top,
    };
  });
}

function expectEditorAligned(metrics: EditorAlignMetrics, label: string): void {
  expect(Math.abs(metrics.header.x - metrics.panel.x), `${label} 左缘对齐`).toBeLessThanOrEqual(1);
  expect(
    Math.abs(metrics.header.right - metrics.panel.right),
    `${label} 右缘对齐`,
  ).toBeLessThanOrEqual(1);
  expect(Math.abs(metrics.header.width - metrics.panel.width), `${label} 等宽`).toBeLessThanOrEqual(
    1,
  );
}

for (const { viewport, theme } of [
  { viewport: { width: 2636, height: 1083 }, theme: 'light' },
  { viewport: { width: 1440, height: 900 }, theme: 'dark' },
  { viewport: { width: 390, height: 844 }, theme: 'light' },
] as const) {
  test(`编辑器页头与内容卡片等宽对齐 ${viewport.width}x${viewport.height}（${theme}）`, async ({
    page,
  }) => {
    const label = `${viewport.width}x${viewport.height}`;
    await page.setViewportSize(viewport);
    await page.addInitScript(themeInitScript(theme));
    await loginApi(page.request);
    await gotoHash(page, `#/r/${fixtures.aiModel.id}`);
    const header = page.locator(
      '[data-testid="page-ai-cluster-editor"] [data-editor-header="page"]',
    );
    const panel = page.locator('[data-testid="page-ai-cluster-editor"] .sd-panel').first();
    await expect(header).toBeVisible();
    await expect(panel).toBeVisible();

    const before = await readEditorAlign(page);
    expectEditorAligned(before, label);
    const frame = await readContentFrame(page);
    expect(frame.overflow, `${label} 框裁圆角但允许框内 sticky`).toBe('hidden');
    expect(
      Math.abs(frame.contentLeft - before.header.x),
      `${label} 框内缘 = 页头左缘`,
    ).toBeLessThanOrEqual(1);
    expect(before.scrollWidth, `${label} 初始无横向滚动`).toBeLessThanOrEqual(
      before.clientWidth + 1,
    );
    expect(before.windowScrollY, `${label} 外层不滚动`).toBe(0);
    expect(before.headerPosition, `${label} 页头 sticky`).toBe('sticky');
    expect(before.headerStickyTop, `${label} sticky 相对滚动容器 top 0`).toBe('0px');

    await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>('[data-testid="shell-content-scroll"]');
      if (scroller) scroller.scrollTop = 600;
    });
    const after = await readEditorAlign(page);
    await expect(header).toBeVisible();
    if (after.scrollerScrollTop >= 100) {
      expect(Math.abs(after.header.top - 96), `${label} 滚动后页头贴框顶 96`).toBeLessThanOrEqual(
        1,
      );
    } else {
      // 2636/1440 下基础信息页不足一屏、scrollTop 被夹到 0：页头仍在框内容顶 96。
      expect(after.header.top, `${label} 页头在框内容顶`).toBeGreaterThanOrEqual(95);
      expect(after.header.top).toBeLessThanOrEqual(97);
    }
    expect(after.windowScrollY, `${label} 滚动后外层仍不滚`).toBe(0);
    expectEditorAligned(after, `${label} 滚动后`);
    expect(after.scrollWidth, `${label} 滚动后无横向滚动`).toBeLessThanOrEqual(
      after.clientWidth + 1,
    );
  });
}

test('移动长页面：页脚常驻底栏上方，框内滚动不改外层', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await loginApi(page.request);
  await gotoHash(page, `#/r/${fixtures.ruleProxy.id}`);
  await expect(page.getByTestId('page-editor')).toBeVisible();
  const metrics = await readMetrics(page);
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
  expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.innerHeight + 1);
  const footer = page.getByTestId('shell-footer');
  await expect(footer).toBeVisible();
  const footerBox = await footer.boundingBox();
  const navBox = await page.getByRole('navigation', { name: '移动主导航' }).boundingBox();
  expect((footerBox?.y ?? 0) + (footerBox?.height ?? 0)).toBeLessThanOrEqual((navBox?.y ?? 0) + 1);
  expect((metrics.scrollerScrollHeight ?? 0) > (metrics.scrollerClientHeight ?? 0) + 1).toBe(true);
  await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>('[data-testid="shell-content-scroll"]');
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  });
  const after = await readMetrics(page);
  expect(after.windowScrollY).toBe(0);
  expect(after.scrollHeight).toBeLessThanOrEqual(after.innerHeight + 1);
});
