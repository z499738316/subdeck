import { expect, test } from '../helpers/playwright';
import { expectNoPageOverflow, gotoHash, loginApi, themeInitScript } from '../helpers/e2e-helpers';

/*
 * AC-03 菜单说明去除（2026-11-30 界面批）：
 * - 左侧主菜单桌面展开：每项只有名称 + 计数，无第二行说明；5 个分组标题保留；
 * - 收起 rail：tooltip 只含「名称 · 计数」，无说明；
 * - 移动端底栏：短名，无说明；
 * - 设置页二级菜单：每项只有名称（4.26.0 起 7 分区；批次 4 起新增 AI 工作台共 8 分区）。
 * 使用临时 DATA_DIR + 真实后端；只读，不创建数据。
 */

const NAV_LABELS: [string, string][] = [
  ['resources', '资源'],
  ['aggregates', '聚合'],
  ['ai', 'AI 工作台'],
  ['monitor', '监控'],
  ['logs', '统计与日志'],
  ['plugins', '插件管理'],
  ['settings', '设置'],
];

const GROUP_LABELS = ['资源与聚合', 'AI', '运行', '扩展', '系统'];

// 4.26.0 起设置页「插件」（L1）分区移除；批次 4 起新增「AI 工作台」分区（8 项）；侧栏「插件管理」属 L2 扩展入口（见 NAV_LABELS）。
const SETTINGS_LABELS = [
  '服务与集成',
  '通知',
  'AI 计费',
  'AI 预算',
  'AI 工作台',
  '访问令牌',
  '外观与安全',
  '关于',
];

test('1440 展开：7 项每项只有名称，5 个分组标题保留，无 .sd-nav-desc', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(themeInitScript('dark'));
  await loginApi(page.request);
  await gotoHash(page, '#/');
  const sidebar = page.getByTestId('shell-sidebar');
  await expect(sidebar).toBeVisible();
  await expect(sidebar.locator('.sd-nav-desc')).toHaveCount(0);
  for (const [key, label] of NAV_LABELS) {
    const item = page.getByTestId(`sidebar-${key}`);
    await expect(item).toContainText(label);
    const text = (await item.textContent()) ?? '';
    expect(text.trim().startsWith(label), `${key} 以名称开头：${text}`).toBe(true);
  }
  for (const group of GROUP_LABELS) {
    await expect(sidebar.getByRole('group', { name: group })).toBeVisible();
  }
  // 说明小字不得以任何形式回流到文本节点。
  for (const description of [
    '规则、TVBox、书源、AI 模型',
    '公开链接与接入',
    '对话与工具',
    '家庭服务与客户端',
    '流量、用量与审计',
    '服务、通知与外观',
    '管理扩展插件',
  ]) {
    await expect(sidebar).not.toContainText(description);
  }
});

test('1440 收起 rail：tooltip 只含名称 · 计数，无说明', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(themeInitScript('light'));
  await loginApi(page.request);
  await gotoHash(page, '#/');
  await page.getByTestId('sidebar-collapse').click();
  await expect(page.locator('html')).toHaveAttribute('data-sidebar', 'rail');
  const item = page.getByTestId('sidebar-resources');
  await item.hover();
  const tooltip = page.getByRole('tooltip');
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toContainText('资源');
  await expect(tooltip).not.toContainText('规则、TVBox、书源、AI 模型');
  await expect(item).toHaveAttribute('aria-label', '资源');
});

test('390 移动底栏：6 个短名，无说明', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(themeInitScript('dark'));
  await loginApi(page.request);
  await gotoHash(page, '#/');
  const nav = page.getByRole('navigation', { name: '移动主导航' });
  await expect(nav).toBeVisible();
  const shortLabels = ['资源', '聚合', 'AI', '监控', '日志', '设置'];
  const links = nav.getByRole('link');
  await expect(links).toHaveCount(shortLabels.length);
  const texts = (await links.allTextContents()).map((text) => text.trim());
  expect(texts.sort()).toEqual([...shortLabels].sort());
  await expectNoPageOverflow(page);
});

test('设置页二级菜单：每项只有名称', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(themeInitScript('dark'));
  await loginApi(page.request);
  await gotoHash(page, '#/settings');
  const nav = page.getByTestId('settings-nav');
  await expect(nav).toBeVisible();
  const texts = (await nav.getByRole('button').allTextContents()).map((text) => text.trim());
  expect(texts.sort()).toEqual([...SETTINGS_LABELS].sort());
  for (const button of await nav.getByRole('button').all()) {
    await expect(button).toHaveAccessibleName((await button.textContent())?.trim() ?? '');
  }
});
