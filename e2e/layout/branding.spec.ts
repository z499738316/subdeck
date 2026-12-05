import { expect, test, type Locator, type Page } from '../helpers/playwright';
import {
  BASE_PATH,
  expectNoPageOverflow,
  gotoHash,
  loginApi,
  themeInitScript,
} from '../helpers/e2e-helpers';

/*
 * 2.6.5 品牌换标（AC-01…AC-05）：favicon/标题/meta、十个品牌面、subdeck 渐变字标、
 * 旧品牌清理、390/900/1440/2636 响应式。只读断言，不建夹具、不写数据。
 */

const BRAND_SRC = `${BASE_PATH}/favicon.svg`;
const LEGACY_NAMES = ['订阅控制台', 'SUB-DECK', 'Sub-Deck', 'Subdeck'] as const;

async function expectNoLegacyBrandText(page: Page): Promise<void> {
  for (const name of LEGACY_NAMES) {
    await expect(page.getByText(name, { exact: true }), `可见旧品牌名 ${name}`).toHaveCount(0);
  }
  const attributes = await page.evaluate(() =>
    Array.from(document.querySelectorAll('[aria-label], [title], [placeholder]')).flatMap((node) =>
      ['aria-label', 'title', 'placeholder']
        .map((name) => node.getAttribute(name))
        .filter((value): value is string => Boolean(value)),
    ),
  );
  for (const value of attributes) {
    expect(value, `可访问/占位文本含旧品牌：${value}`).not.toMatch(
      /订阅控制台|SUB-DECK|Sub-Deck|Subdeck/,
    );
  }
}

async function openShell(
  page: Page,
  viewport: { width: number; height: number },
  theme: 'dark' | 'light',
) {
  await page.setViewportSize(viewport);
  await page.addInitScript(themeInitScript(theme));
  await loginApi(page.request);
  await gotoHash(page, '#/');
  await expect(page.getByTestId('page-resources')).toBeVisible();
}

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

async function wordmarkOf(scope: Locator): Promise<Locator> {
  const wordmark = scope.getByTestId('brand-wordmark');
  await expect(wordmark).toHaveCount(1);
  return wordmark;
}

test.describe('AC-01 浏览器层：favicon / 标题 / meta', () => {
  test('favicon 为新卡片 logo：200×200、image/svg+xml，仍挂 /deck/favicon.svg', async ({
    page,
  }) => {
    const response = await page.request.get(BRAND_SRC);
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toContain('image/svg+xml');
    const svg = await response.text();
    expect(svg).toContain('viewBox="0 0 200 200"');
    expect(svg).toContain('#26D9FF');
    expect(svg).toContain('#7C5CFF');
    expect(svg).not.toContain('viewBox="0 0 48 48"');
    expect(svg.toLowerCase()).not.toContain('<script');
    expect(svg.toLowerCase()).not.toContain('<foreignobject');
  });

  test('静态 HTML：title/description/application-name/theme-color/#boot 同源', async ({ page }) => {
    const response = await page.request.get(`${BASE_PATH}/`);
    const html = await response.text();
    expect(html).toContain('<title>subdeck</title>');
    expect(html).toContain('<meta name="application-name" content="subdeck" />');
    expect(html).toContain('<meta name="theme-color" content="#0a1220" />');
    expect(html).toMatch(/<meta name="description" content="subdeck：[^"]*" \/>/);
    expect(html).toContain(`href="${BRAND_SRC}"`);
    expect(html).toContain(`src="${BRAND_SRC}"`);
    expect(html).toContain('正在启动 subdeck');
    expect(html).not.toContain('boot-mark');
    expect(html).not.toMatch(/订阅控制台|SUB-DECK|Sub-Deck/);
  });

  test('运行期标题：登录页 登录 · subdeck，路由 ${页面} · subdeck', async ({ page }) => {
    await openLogin(page, { width: 1440, height: 900 }, 'dark');
    await expect(page).toHaveTitle('登录 · subdeck');

    await loginApi(page.request);
    // 同一文档内的 hash 跳转不会重载 SPA 的 me 缓存，登录后必须整页重载再进路由。
    await page.reload();
    await gotoHash(page, '#/aggregates');
    await expect(page.getByTestId('page-aggregates')).toBeVisible();
    await expect(page).toHaveTitle('聚合 · subdeck');
    await gotoHash(page, '#/');
    await expect(page.getByTestId('page-resources')).toBeVisible();
    await expect(page).toHaveTitle('资源 · subdeck');
  });
});

test.describe('AC-02/AC-03 桌面与移动品牌面', () => {
  test('1440 桌面顶栏：subdeck 首页 + 28 logo + 15 单行字标，胶囊 44/左缘 24', async ({ page }) => {
    await openShell(page, { width: 1440, height: 900 }, 'dark');
    const topbar = page.getByTestId('shell-topbar');
    const brand = topbar.getByRole('link', { name: 'subdeck 首页' });
    await expect(brand).toBeVisible();
    const logo = brand.getByTestId('brand-logo');
    await expect(logo).toHaveAttribute('width', '28');
    await expect(logo).toHaveAttribute('height', '28');
    await expect(logo).toHaveAttribute('src', BRAND_SRC);
    const wordmark = await wordmarkOf(brand);
    await expect(wordmark).toHaveAttribute('data-size', 'md');
    expect(await wordmark.evaluate((node) => getComputedStyle(node).fontSize)).toBe('15px');
    expect(await wordmark.evaluate((node) => getComputedStyle(node).whiteSpace)).toBe('nowrap');
    expect(await wordmark.textContent()).toBe('subdeck');
    expect(await wordmark.evaluate((node) => node.childNodes.length), '字标无空白文本节点').toBe(2);

    const box = await brand.boundingBox();
    expect(box?.height ?? 0, '品牌胶囊高 44').toBeCloseTo(44, 0);
    expect(box?.x ?? -1, '品牌胶囊左缘 24').toBeCloseTo(24, 0);
    // 单行：logo 与字标垂直中心差不超过 2px。
    const logoBox = await logo.boundingBox();
    expect(
      Math.abs((logoBox?.y ?? 0) + (logoBox?.height ?? 0) / 2 - ((box?.y ?? 0) + 44 / 2)),
    ).toBeLessThanOrEqual(2);
    await expectNoLegacyBrandText(page);
  });

  test('390 移动顶栏：28 logo + 当前页名，无字标，40 命中区、无横向溢出', async ({ page }) => {
    await openShell(page, { width: 390, height: 844 }, 'dark');
    const mobile = page.getByTestId('mobile-topbar');
    const brand = mobile.getByRole('link', { name: 'subdeck 首页' });
    await expect(brand).toBeVisible();
    await expect(brand.getByTestId('brand-logo')).toHaveAttribute('width', '28');
    await expect(mobile.getByTestId('brand-wordmark')).toHaveCount(0);
    await expect(mobile).toContainText('资源');
    const box = await brand.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(40);
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(40);
    await expectNoPageOverflow(page);
    await expectNoLegacyBrandText(page);
  });
});

test.describe('AC-02/AC-03 登录品牌面', () => {
  test('登录 1440：40 logo + 30 字标（dark tone）；390：32 + 18；渐变可辨', async ({ page }) => {
    await openLogin(page, { width: 1440, height: 900 }, 'light');
    const panel = page.getByTestId('login-brand-panel');
    await expect(panel).toBeVisible();
    await expect(panel).toHaveAttribute('data-tone', 'dark');
    await expect(panel.getByTestId('brand-logo')).toHaveAttribute('width', '40');
    const panelWordmark = await wordmarkOf(panel);
    await expect(panelWordmark).toHaveAttribute('data-size', '2xl');
    expect(await panelWordmark.evaluate((node) => getComputedStyle(node).fontSize)).toBe('30px');
    await expectNoLegacyBrandText(page);

    await page.setViewportSize({ width: 390, height: 844 });
    const bar = page.locator('header[data-tone="dark"]');
    await expect(bar).toBeVisible();
    await expect(bar.getByTestId('brand-logo')).toHaveAttribute('width', '32');
    const barWordmark = await wordmarkOf(bar);
    await expect(barWordmark).toHaveAttribute('data-size', 'lg');
    expect(await barWordmark.evaluate((node) => getComputedStyle(node).fontSize)).toBe('18px');
    await expectNoPageOverflow(page);
    await expectNoLegacyBrandText(page);
  });
});

test.describe('AC-02/AC-04 关于、页脚与错误态', () => {
  test('关于 24+20 与页脚 20+13，版本文案为 v{version}', async ({ page }) => {
    const health = await page.request.get('/health');
    const { version } = (await health.json()) as { version: string };
    await openShell(page, { width: 1440, height: 900 }, 'dark');
    const footer = page.getByTestId('shell-footer');
    await expect(footer.getByTestId('brand-logo')).toHaveAttribute('width', '20');
    await expect(footer.getByTestId('brand-wordmark')).toHaveAttribute('data-size', 'xs');
    await expect(footer.getByTestId('shell-footer-version')).toHaveText(`v${version}`);

    await gotoHash(page, '#/settings?section=about');
    const about = page.getByTestId('panel-about');
    await expect(about).toBeVisible();
    const heading = about.getByRole('heading', { level: 2 });
    await expect(heading).toHaveAccessibleName('subdeck');
    await expect(heading.getByTestId('brand-logo')).toHaveAttribute('width', '24');
    await expect(heading.getByTestId('brand-wordmark')).toHaveAttribute('data-size', 'xl');
    await expect(about.getByTestId('about-version')).toHaveText(`v${version}`);
    await expectNoLegacyBrandText(page);
  });

  test('登录不可用：拦截 /api/auth/me 500 → 品牌行 + 无法连接 subdeck + 重试', async ({ page }) => {
    await page.route('**/deck/api/v1/auth/me', (route) =>
      route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({
          error: {
            code: 'internal_error',
            message: 'fixture failure',
            fieldErrors: [],
            requestId: 'fixture',
          },
        }),
      }),
    );
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(themeInitScript('dark'));
    await gotoHash(page, '#/login');
    await expect(page.getByRole('heading', { name: '无法连接 subdeck' })).toBeVisible();
    await expect(page.getByText('请确认 subdeck 已启动，然后重试。')).toBeVisible();
    await expect(page.getByTestId('brand-logo')).toHaveCount(1);
    await expect(page.getByTestId('brand-wordmark')).toHaveText('subdeck');
    await expect(page.getByRole('button', { name: '重试' })).toBeVisible();
    await expectNoLegacyBrandText(page);
  });
});

test.describe('AC-03 渐变与主题', () => {
  test('深/浅主题下 sub/deck 都是非 none 的 linear-gradient 且两段不同', async ({ page }) => {
    const readGradients = () =>
      page.evaluate(() => {
        const sub = document.querySelector('[data-testid="shell-topbar"] .sd-wordmark-sub');
        const deck = document.querySelector('[data-testid="shell-topbar"] .sd-wordmark-deck');
        return {
          sub: sub ? getComputedStyle(sub).backgroundImage : '',
          deck: deck ? getComputedStyle(deck).backgroundImage : '',
        };
      });

    await openShell(page, { width: 1440, height: 900 }, 'dark');
    const dark = await readGradients();
    expect(dark.sub).toContain('linear-gradient');
    expect(dark.deck).toContain('linear-gradient');
    expect(dark.sub).not.toBe(dark.deck);

    await page.getByRole('button', { name: /切换主题/ }).click();
    await page.getByRole('menuitemradio', { name: '浅色' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    const light = await readGradients();
    expect(light.sub).toContain('linear-gradient');
    expect(light.deck).toContain('linear-gradient');
    expect(light.sub).not.toBe(light.deck);
    expect(light.sub, '浅色不使用深色亮青端点').not.toBe(dark.sub);
  });

  test('深色 theme-color/body 为 #0a1220，浅色为 #dbe8f2（地址栏无接缝）', async ({ page }) => {
    const readTheme = async () => ({
      meta: await page.locator('meta[name="theme-color"]').getAttribute('content'),
      body: await page
        .locator('body')
        .evaluate((element) => getComputedStyle(element).backgroundColor),
    });

    await openShell(page, { width: 1440, height: 900 }, 'dark');
    expect(await readTheme()).toEqual({ meta: '#0a1220', body: 'rgb(10, 18, 32)' });

    await page.getByRole('button', { name: /切换主题/ }).click();
    await page.getByRole('menuitemradio', { name: '浅色' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    expect(await readTheme()).toEqual({ meta: '#dbe8f2', body: 'rgb(219, 232, 242)' });
  });
});

const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 900, height: 800 },
  { width: 1440, height: 900 },
  { width: 2636, height: 1440 },
] as const;

/** 壳几何：顶栏 64、页脚 48（<900 静态 ≥56）、胶囊 44 与 24/16 左缘（≥1920 含居中留白）。 */
async function expectShellChrome(
  page: Page,
  viewport: { width: number; height: number },
): Promise<void> {
  const topbar =
    viewport.width >= 900 ? page.getByTestId('shell-topbar') : page.getByTestId('mobile-topbar');
  expect((await topbar.boundingBox())?.height ?? 0, '顶栏 64').toBeCloseTo(64, 0);
  const footerBox = await page.getByTestId('shell-footer').boundingBox();
  if (viewport.width >= 900) {
    expect(footerBox?.height ?? 0, '桌面页脚 48').toBeCloseTo(48, 0);
    const brand = page.getByTestId('shell-topbar').getByRole('link', { name: 'subdeck 首页' });
    const box = await brand.boundingBox();
    expect(box?.height ?? 0, '品牌胶囊高 44').toBeCloseTo(44, 0);
    const centered = Math.max(0, (viewport.width - 1920) / 2);
    const inset = viewport.width >= 1200 ? 24 : 16;
    expect(box?.x ?? -1, `胶囊左缘 ${inset}（居中留白 ${centered}）`).toBeCloseTo(
      centered + inset,
      0,
    );
  } else {
    expect(footerBox?.height ?? 0, '移动页脚 ≥56').toBeGreaterThanOrEqual(56);
    const mobileBrand = page.getByTestId('mobile-topbar').getByRole('link', {
      name: 'subdeck 首页',
    });
    await expect(mobileBrand).toBeVisible();
    const box = await mobileBrand.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(40);
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(40);
  }
}

test.describe('AC-05 响应式矩阵', () => {
  for (const theme of ['dark', 'light'] as const) {
    for (const viewport of VIEWPORTS) {
      test(`${theme} ${viewport.width}x${viewport.height}：壳与登录无横向溢出`, async ({
        page,
      }) => {
        await openShell(page, viewport, theme);
        await expectNoPageOverflow(page);
        await expectShellChrome(page, viewport);

        // 退出会话后单独验证登录页：两种品牌面（桌面面板 / 移动条）都在 DOM，可见其一。
        // 清 Cookie 后需整页重载，避免 SPA 的 me 查询缓存仍判已登录。
        await page.context().clearCookies();
        await page.reload();
        await gotoHash(page, '#/login');
        await expect(page.getByRole('button', { name: '登录', exact: true })).toBeVisible();
        await expectNoPageOverflow(page);
        if (viewport.width >= 900) {
          await expect(page.getByTestId('login-brand-panel')).toBeVisible();
          await expect(
            page.getByTestId('login-brand-panel').getByTestId('brand-logo'),
          ).toHaveAttribute('width', '40');
        } else {
          await expect(
            page.locator('header[data-tone="dark"]').getByTestId('brand-logo'),
          ).toHaveAttribute('width', '32');
        }
      });
    }
  }
});
