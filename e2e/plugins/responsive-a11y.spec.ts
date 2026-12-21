import type { Browser, Page } from '../helpers/playwright';
import { e2eApiContext, expect, test, type APIRequestContext } from '../helpers/playwright';
import { gotoHash, loginApi, themeInitScript } from '../helpers/e2e-helpers';
import {
  installPluginApi,
  makePluginZip,
  pluginId,
  uninstallPluginApi,
} from '../helpers/plugin-package';
import {
  HEADING_TARGETS,
  OVERFLOW_CONTAINERS,
  OVERLAP_TARGETS,
  TOUCH_TARGETS,
  helperSource,
  scanOverflow,
  scanOverlap,
  scanTouch,
  scanVertical,
  type RawHit,
} from '../ui-check/scans';

let api: APIRequestContext;
let pluginIdValue = '';
let pluginName = '';

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
  pluginIdValue = pluginId('e2e-resp');
  pluginName = 'E2E 响应式插件';
  const installed = await installPluginApi(
    api,
    makePluginZip({ id: pluginIdValue, name: pluginName, menuLabel: '响应式菜单' }),
  );
  expect(installed.status).toBe(201);
});

test.afterAll(async () => {
  if (pluginIdValue) await uninstallPluginApi(api, pluginIdValue).catch(() => undefined);
  await api?.dispose();
});

async function scanPluginPage(page: Page, width: number): Promise<RawHit[]> {
  await page.evaluate(helperSource());
  const exemptions: never[] = [];
  const hits = await page.evaluate(scanOverflow, { exemptions, containers: OVERFLOW_CONTAINERS });
  if (width === 390) {
    hits.push(...(await page.evaluate(scanTouch, { exemptions, targets: TOUCH_TARGETS })));
    hits.push(
      ...(await page.evaluate(scanOverlap, {
        exemptions,
        targets: OVERLAP_TARGETS,
        rowNeighbor: 40,
      })),
    );
  }
  hits.push(...(await page.evaluate(scanVertical, { exemptions, targets: HEADING_TARGETS })));
  return hits;
}

async function runCombo(browser: Browser, theme: 'light' | 'dark'): Promise<string[]> {
  const context = await browser.newContext({
    baseURL: process.env.E2E_BASE_URL,
    viewport: { width: 390, height: 844 },
    reducedMotion: 'reduce',
    locale: 'zh-CN',
  });
  const problems: string[] = [];
  try {
    await context.addInitScript(themeInitScript(theme));
    await loginApi(context.request);
    const page = await context.newPage();
    for (const width of [390, 900, 1440]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await gotoHash(page, '#/plugins');
      await expect(page.getByTestId('page-plugins')).toBeVisible();
      await expect(page.getByTestId(`plugin-card-${pluginIdValue}`)).toBeVisible();
      if (width >= 900) {
        await expect(page.getByTestId(`sidebar-plugin-${pluginIdValue}`)).toBeVisible();
      }
      await page.waitForTimeout(150);
      const hits = await scanPluginPage(page, width);
      for (const hit of hits) {
        problems.push(`${theme} ${width}: ${hit.type} ${hit.selector} ${hit.size}`);
      }
      // 编辑显示名对话框打开态：同样扫描溢出/触控/重叠/竖排。
      await page.getByTestId(`plugin-display-name-${pluginIdValue}`).click();
      const dialog = page.getByTestId('dialog-plugin-display-name');
      await expect(dialog).toBeVisible();
      await page.waitForTimeout(120);
      const dialogHits = await scanPluginPage(page, width);
      for (const hit of dialogHits) {
        problems.push(`${theme} ${width} dialog: ${hit.type} ${hit.selector} ${hit.size}`);
      }
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
    }
  } finally {
    await context.close();
  }
  return problems;
}

test('插件管理页 390/900/1440 × 浅/深：无溢出/触控/重叠/竖排违规', async ({ browser }) => {
  test.setTimeout(150_000);
  const light = await runCombo(browser, 'light');
  expect(light, light.join('\n')).toEqual([]);
  const dark = await runCombo(browser, 'dark');
  expect(dark, dark.join('\n')).toEqual([]);
});

test('390 移动端：顶栏插件管理入口可达，插件页 iframe 不产生页面横向溢出', async ({ page }) => {
  await loginApi(page.request);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(themeInitScript('light'));
  await gotoHash(page, '#/');
  const entry = page.getByTestId('mobile-plugin-entry');
  await expect(entry).toBeVisible();
  await entry.click();
  await expect(page).toHaveURL(/#\/plugins$/);
  await expect(page.getByTestId('page-plugins')).toBeVisible();
  const mobileNav = page.locator('nav[aria-label="移动主导航"]');
  await expect(mobileNav.getByRole('link')).toHaveCount(6);
  await page.context().setExtraHTTPHeaders({});
  await gotoHash(page, `#/plugins/${pluginIdValue}`);
  const iframe = page.locator(`iframe[data-testid="plugin-frame-${pluginIdValue}"]`);
  await expect(iframe).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
});
