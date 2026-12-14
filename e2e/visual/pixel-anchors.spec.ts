import { expect, test, type Locator, type Page } from '../helpers/playwright';
import { gotoHash, loginApi, themeInitScript } from '../helpers/e2e-helpers';

/*
 * S5-4 像素锚点（视觉回归最小锚点）：2 页 × 2 视口 × 2 主题 = 8 张入库基线；
 * 另有 AI 聚合列表 4 张（ai-aggregates-anchors.spec.ts），共 12 张（02-ui §10.2）。
 *
 * 口径（01-requirements §4.1–§4.5 / docs/coding-standards.md §24.3）：
 * - viewport 截图（fullPage: false），视口严格 1280×800 / 390×844，CSS 像素（PNG 尺寸=视口）。
 * - 截图前滚到顶部（设置页 settings-pane 内部滚动容器单独回顶）、等 document.fonts.ready、
 *   等页面可解释的终态；断言 html[data-theme] 与 prefers-reduced-motion: reduce。
 * - 统一 animations: 'disabled'、caret: 'hide'；禁止 networkidle、固定 sleep 与 seed 夹具。
 * - 基线由 e2e/playwright.config.ts 的 snapshotPathTemplate 固定到 e2e/visual/snapshots/，
 *   阈值 maxDiffPixelRatio: 0.01 唯一且不可放宽；`--update-snapshots` 只用于首次生成或
 *   经人工审查的有意视觉变更。
 */

type Theme = 'light' | 'dark';

interface Viewport {
  key: string;
  width: number;
  height: number;
}

const DESKTOP: Viewport = { key: '1280x800', width: 1280, height: 800 };
const MOBILE: Viewport = { key: '390x844', width: 390, height: 844 };

/*
 * mask 清单（01 §4.2）：只允许遮动态内容的最小容器，且必须在截图前断言命中数。
 * - 登录页 footer 是唯一例外：版本号文本宽度随构建变化，居中 flex 布局会带动同排兄弟元素
 *   位移，只遮版本片段不足以稳定；页脚其余静态内容的覆盖损失已登记在 docs §24.3。
 * - 密码输入框属隐私防御：即使为空也不进入入库截图。
 * 设置页默认 service 首屏无 mask（不沿用 helpers 的 DEFAULT_MASK_SELECTORS）。
 */
const LOGIN_MASKS = [
  { selector: 'footer', reason: '版本号宽度随构建变化并带动居中兄弟元素位移' },
  { selector: 'input[type="password"]', reason: '隐私防御：密码输入框不进入入库截图' },
] as const;

// 动效不在像素锚点覆盖范围（由 motion.spec.ts 与 DESIGN 契约覆盖）：统一减弱动效后截图。
test.use({ reducedMotion: 'reduce' });

/** 断言主题/动效/字体/滚动等稳定前提，并核对视口与截图尺寸口径一致。 */
async function expectStableFrame(page: Page, theme: Theme, viewport: Viewport): Promise<void> {
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  const reducedMotion = await page.evaluate(
    () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  expect(reducedMotion, '截图必须在 prefers-reduced-motion: reduce 下进行').toBe(true);
  const fontsStatus = await page.evaluate(() =>
    document.fonts.ready.then(() => document.fonts.status),
  );
  expect(fontsStatus, 'document.fonts 已加载').toBe('loaded');
  await page.evaluate(() => window.scrollTo(0, 0));
  const frame = await page.evaluate(() => ({
    scrollY: window.scrollY,
    width: window.innerWidth,
    height: window.innerHeight,
    scrollerTop: (() => {
      const scroller = document.querySelector<HTMLElement>('[data-testid="shell-content-scroll"]');
      if (!scroller) return null;
      scroller.scrollTop = 0;
      return scroller.scrollTop;
    })(),
  }));
  expect(frame.scrollY, '页面已滚动到顶部').toBe(0);
  expect(frame.scrollerTop === null || frame.scrollerTop === 0, '框内滚动容器已回顶').toBe(true);
  expect(frame.width, '视口宽度与基线一致').toBe(viewport.width);
  expect(frame.height, '视口高度与基线一致').toBe(viewport.height);
}

/** 登录页准备：未登录终态、主题、blur 自动聚焦、字体与 mask 命中断言。 */
async function prepareLogin(page: Page, theme: Theme, viewport: Viewport): Promise<Locator[]> {
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await page.addInitScript(themeInitScript(theme));
  await gotoHash(page, '#/login');
  await expect(page.getByRole('button', { name: '登录', exact: true })).toBeVisible();
  await expectStableFrame(page, theme, viewport);
  // 桌面 pointer:fine 下账号框 autoFocus；01 §4.1 要求截图时不聚焦任何输入框，统一 blur。
  const activeTag = await page.evaluate(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement) active.blur();
    return document.activeElement?.tagName ?? '';
  });
  expect(['INPUT', 'TEXTAREA', 'SELECT'], '截图时不应聚焦输入框').not.toContain(activeTag);
  const masks: Locator[] = [];
  for (const mask of LOGIN_MASKS) {
    const locator = page.locator(mask.selector);
    // 命中 0 个视为失败：不允许 mask 选择器静默失效（01 §4.2）。
    await expect(locator, `mask ${mask.selector} 必须命中（${mask.reason}）`).toHaveCount(1);
    masks.push(locator);
  }
  return masks;
}

/** 设置页准备：默认 service 分区终态、侧栏计数落定、路由进度条消失、内部滚动回顶。 */
async function prepareSettings(page: Page, theme: Theme, viewport: Viewport): Promise<void> {
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await page.addInitScript(themeInitScript(theme));
  await loginApi(page.request);
  await gotoHash(page, '#/settings');
  await expect(page.getByTestId('page-settings')).toBeVisible();
  await expect(page.getByTestId('settings-pane')).toBeVisible();
  // section-service 出现即代表设置数据已加载，此时才允许截图。
  await expect(page.getByTestId('section-service')).toBeVisible();
  // 订阅引擎终态：无 pending/检查中，且“重新检查”可用。
  await expect(page.getByTestId('panel-engine')).not.toContainText('检查中');
  await expect(page.getByTestId('action-recheck-engine')).toBeEnabled();
  // 侧栏资源/聚合计数来自独立查询；加载前是 “—”，等它落定（与默认端口/临时库数据一致）。
  await expect(page.locator('nav[aria-label="主导航"]')).not.toContainText('—');
  // RouteEffects 导航后约 400ms 显示顶部进度条；等它移除，避免截图随机包含/遗漏。
  await expect(page.locator('.sd-route-progress')).toHaveCount(0);
  await expectStableFrame(page, theme, viewport);
  // ≥1200 时 settings-pane 是内部滚动容器，单独回顶并断言。
  await page.evaluate(() => {
    const pane = document.querySelector('[data-testid="settings-pane"]');
    if (pane instanceof HTMLElement) pane.scrollTop = 0;
  });
  const paneScrollTop = await page.evaluate(
    () => document.querySelector('[data-testid="settings-pane"]')?.scrollTop ?? 0,
  );
  expect(paneScrollTop, 'settings-pane 已滚动到顶部').toBe(0);
}

test('像素锚点 登录页 1280x800 light', async ({ page }) => {
  const masks = await prepareLogin(page, 'light', DESKTOP);
  await expect(page).toHaveScreenshot('login-1280x800-light.png', {
    fullPage: false,
    animations: 'disabled',
    caret: 'hide',
    scale: 'css',
    mask: masks,
  });
});

test('像素锚点 登录页 1280x800 dark', async ({ page }) => {
  const masks = await prepareLogin(page, 'dark', DESKTOP);
  await expect(page).toHaveScreenshot('login-1280x800-dark.png', {
    fullPage: false,
    animations: 'disabled',
    caret: 'hide',
    scale: 'css',
    mask: masks,
  });
});

test('像素锚点 登录页 390x844 light', async ({ page }) => {
  const masks = await prepareLogin(page, 'light', MOBILE);
  await expect(page).toHaveScreenshot('login-390x844-light.png', {
    fullPage: false,
    animations: 'disabled',
    caret: 'hide',
    scale: 'css',
    mask: masks,
  });
});

test('像素锚点 登录页 390x844 dark', async ({ page }) => {
  const masks = await prepareLogin(page, 'dark', MOBILE);
  await expect(page).toHaveScreenshot('login-390x844-dark.png', {
    fullPage: false,
    animations: 'disabled',
    caret: 'hide',
    scale: 'css',
    mask: masks,
  });
});

test('像素锚点 设置页服务 1280x800 light', async ({ page }) => {
  await prepareSettings(page, 'light', DESKTOP);
  // 设置页默认 service 首屏无 mask（01 §4.2）。
  await expect(page).toHaveScreenshot('settings-service-1280x800-light.png', {
    fullPage: false,
    animations: 'disabled',
    caret: 'hide',
    scale: 'css',
  });
});

test('像素锚点 设置页服务 1280x800 dark', async ({ page }) => {
  await prepareSettings(page, 'dark', DESKTOP);
  await expect(page).toHaveScreenshot('settings-service-1280x800-dark.png', {
    fullPage: false,
    animations: 'disabled',
    caret: 'hide',
    scale: 'css',
  });
});

test('像素锚点 设置页服务 390x844 light', async ({ page }) => {
  await prepareSettings(page, 'light', MOBILE);
  await expect(page).toHaveScreenshot('settings-service-390x844-light.png', {
    fullPage: false,
    animations: 'disabled',
    caret: 'hide',
    scale: 'css',
  });
});

test('像素锚点 设置页服务 390x844 dark', async ({ page }) => {
  await prepareSettings(page, 'dark', MOBILE);
  await expect(page).toHaveScreenshot('settings-service-390x844-dark.png', {
    fullPage: false,
    animations: 'disabled',
    caret: 'hide',
    scale: 'css',
  });
});
