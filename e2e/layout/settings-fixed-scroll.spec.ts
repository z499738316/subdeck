import { expect, test, type Page } from '../helpers/playwright';
import {
  expectNoOuterScroll,
  expectNoPageOverflow,
  gotoHash,
  loginApi,
  readContentFrame,
  scrollShellTo,
  themeInitScript,
} from '../helpers/e2e-helpers';

/*
 * 2.6.3 AC-06：设置页与页内独立滚动。
 * - ≥1200：框自身不滚，只有 settings-pane 一条纵向滚动；切区 pane 回顶；
 * - <1200（1024/390）：框内唯一整页滚动，设置内容完整可达；切区回框顶；
 * - 任何宽度不同时出现两条整页级纵向滚动条。
 * 只读临时实例默认设置，不 seed 生产夹具。
 */

async function openSettings(
  page: Page,
  viewport: { width: number; height: number },
  theme = 'light',
) {
  await loginApi(page.request);
  await page.setViewportSize(viewport);
  await page.addInitScript(themeInitScript(theme as 'light' | 'dark'));
  await gotoHash(page, '#/settings');
  await expect(page.getByTestId('page-settings')).toBeVisible();
  await expect(page.getByTestId('section-service')).toBeVisible();
}

test('1440×900：框不滚，仅 settings-pane 独立滚动；切区回顶', async ({ page }) => {
  await openSettings(page, { width: 1440, height: 900 }, 'light');
  const frame = await readContentFrame(page);
  expect(frame.scrollerScrollHeight ?? 0, '设置 ≥1200 框自身不滚').toBeLessThanOrEqual(
    (frame.scrollerClientHeight ?? 0) + 1,
  );
  const pane = page.getByTestId('settings-pane');
  expect(await pane.evaluate((element) => getComputedStyle(element).overflowY)).toBe('auto');
  await pane.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  expect(await pane.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  const scrollerTop = await page.evaluate(
    () =>
      document.querySelector<HTMLElement>('[data-testid="shell-content-scroll"]')?.scrollTop ?? -1,
  );
  expect(scrollerTop, '框滚动为 0').toBe(0);

  await page.getByTestId('settings-nav').getByRole('button', { name: /通知/ }).click();
  await expect(page).toHaveURL(/section=notify/);
  expect(await pane.evaluate((element) => element.scrollTop), '切区 pane 回顶').toBe(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await expectNoOuterScroll(page);
  await expectNoPageOverflow(page);
});

test('1440 深色：双栏与 pane 滚动语义一致', async ({ page }) => {
  await openSettings(page, { width: 1440, height: 900 }, 'dark');
  const frame = await readContentFrame(page);
  expect(frame.scrollerScrollHeight ?? 0).toBeLessThanOrEqual(
    (frame.scrollerClientHeight ?? 0) + 1,
  );
  const pane = page.getByTestId('settings-pane');
  expect(await pane.evaluate((element) => getComputedStyle(element).overflowY)).toBe('auto');
  await expectNoOuterScroll(page);
});

test('1024×800：框内唯一整页滚动，pane 不自成滚动容器；切区回框顶', async ({ page }) => {
  await openSettings(page, { width: 1024, height: 800 }, 'light');
  const paneOverflow = await page
    .getByTestId('settings-pane')
    .evaluate((element) => getComputedStyle(element).overflowY);
  expect(['auto', 'scroll'], 'pane 不独立滚动').not.toContain(paneOverflow);
  const before = await readContentFrame(page);
  expect(before.scrollerScrollHeight ?? 0, '1024 框内可滚动').toBeGreaterThan(
    (before.scrollerClientHeight ?? 0) + 1,
  );
  const saved = await scrollShellTo(page, 240);
  expect(saved).toBeGreaterThan(0);
  await page.getByTestId('settings-nav').getByRole('button', { name: /通知/ }).click();
  await expect(page).toHaveURL(/section=notify/);
  await expect.poll(async () => (await readContentFrame(page)).scrollerScrollTop ?? -1).toBe(0);
  await expectNoOuterScroll(page);
  await expectNoPageOverflow(page);
});

test('390×844：框内唯一整页滚动，内容完整可达且无双重滚动条', async ({ page }) => {
  await openSettings(page, { width: 390, height: 844 }, 'light');
  const frame = await readContentFrame(page);
  expect(frame.scrollerCount).toBe(1);
  expect(frame.overflow).toBe('hidden');
  const paneOverflow = await page
    .getByTestId('settings-pane')
    .evaluate((element) => getComputedStyle(element).overflowY);
  expect(['auto', 'scroll'], '390 pane 不独立滚动').not.toContain(paneOverflow);
  const actual = await scrollShellTo(page, 'bottom');
  expect(actual).toBeGreaterThan(0);
  const footerTop = await page
    .getByTestId('shell-footer')
    .evaluate((element) => element.getBoundingClientRect().top);
  expect(frame.bottom ?? 0, '框底在页脚上方').toBeLessThanOrEqual(footerTop - 7);
  await expectNoOuterScroll(page);
  await expectNoPageOverflow(page);
});
