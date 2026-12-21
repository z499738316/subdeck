import {
  e2eApiContext,
  expect,
  test,
  type APIRequestContext,
  type Page,
} from '../helpers/playwright';
import { gotoHash, loginApi } from '../helpers/e2e-helpers';
import {
  installPluginApi,
  makePluginZip,
  pluginId,
  uninstallPluginApi,
} from '../helpers/plugin-package';

let api: APIRequestContext;
const created = new Map<string, string>();

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
});

test.afterAll(async () => {
  for (const id of created.keys()) {
    await uninstallPluginApi(api, id).catch(() => undefined);
  }
  await api?.dispose();
});

function track(id: string, name: string): void {
  created.set(id, name);
}

async function openManager(page: Page): Promise<void> {
  await loginApi(page.request);
  await gotoHash(page, '#/plugins');
  await expect(page.getByTestId('page-plugins')).toBeVisible();
  await expect(page.getByTestId('sidebar-plugins')).toBeVisible();
}

async function installTracked(id: string, name: string, menuLabel: string): Promise<void> {
  track(id, name);
  const installed = await installPluginApi(api, makePluginZip({ id, name, menuLabel }));
  expect(installed.status).toBe(201);
}

async function fillDisplayName(page: Page, id: string, next: string, expectLabel?: string) {
  await page.getByTestId(`plugin-display-name-${id}`).click();
  const dialog = page.getByTestId('dialog-plugin-display-name');
  await expect(dialog).toBeVisible();
  const input = dialog.getByTestId('plugin-display-name-input');
  await input.fill(next);
  const submit = dialog.getByTestId('plugin-display-name-submit');
  if (expectLabel) await expect(submit).toHaveText(expectLabel);
  await submit.click();
  await expect(dialog).toBeHidden();
}

async function renameViaCard(page: Page, id: string, name: string, custom: string) {
  const pencil = page.getByTestId(`plugin-display-name-${id}`);
  await expect(pencil).toBeVisible();
  await expect(pencil).toHaveAttribute('aria-label', `编辑显示名 ${name}`);
  await pencil.click();
  const dialog = page.getByTestId('dialog-plugin-display-name');
  await expect(dialog).toBeVisible();
  const input = dialog.getByTestId('plugin-display-name-input');
  await expect(input).toHaveAttribute('placeholder', name);
  await expect(dialog.getByTestId('plugin-display-name-submit')).toBeDisabled();
  await input.fill(custom);
  await dialog.getByTestId('plugin-display-name-submit').click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId(`plugin-card-${id}`)).toContainText(custom);
  await expect(page.getByTestId(`sidebar-plugin-${id}`)).toContainText(custom);
  await expect(page.getByTestId(`plugin-uninstall-${id}`)).toHaveAttribute(
    'aria-label',
    `卸载插件 ${custom}`,
  );
  await expect(page.getByTestId(`plugin-display-name-${id}`)).toHaveAttribute(
    'aria-label',
    `编辑显示名 ${custom}`,
  );
}

async function assertFollowsEverywhere(page: Page, id: string, name: string, custom: string) {
  await page.getByTestId(`plugin-detail-${id}`).click();
  const detail = page.getByTestId('dialog-plugin-detail');
  await expect(detail).toContainText(custom);
  const displayRow = detail.getByTestId('plugin-detail-display-name');
  await expect(displayRow).toContainText(custom);
  await expect(displayRow).toContainText(`原名 ${name}`);
  await detail.getByTestId('plugin-detail-display-name-edit').click();
  const editDialog = page.getByTestId('dialog-plugin-display-name');
  await expect(editDialog).toBeVisible();
  await editDialog.getByTestId('plugin-display-name-cancel').click();
  await expect(editDialog).toBeHidden();
  await expect(page.getByTestId('dialog-plugin-detail')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByTestId(`sidebar-plugin-${id}`).click();
  await expect(page).toHaveURL(new RegExp(`#/plugins/${id}$`));
  await expect(page.getByTestId('shell-breadcrumb')).toContainText(custom);
  await expect(page).toHaveTitle(`${custom} · subdeck`);
  await expect(page.locator(`iframe[data-testid="plugin-frame-${id}"]`)).toHaveAttribute(
    'title',
    `${custom} 页面`,
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId('mobile-topbar')).toContainText(custom);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoHash(page, '#/plugins');
  await expect(page.getByTestId(`plugin-card-${id}`)).toBeVisible();
}

async function restoreAndUninstall(page: Page, id: string, name: string, custom: string) {
  await page.getByTestId(`plugin-display-name-${id}`).click();
  await page.getByTestId('plugin-display-name-input').fill('');
  const restore = page.getByTestId('plugin-display-name-submit');
  await expect(restore).toHaveText('恢复默认');
  await restore.click();
  await expect(page.getByTestId('dialog-plugin-display-name')).toBeHidden();
  await expect(page.getByTestId(`plugin-card-${id}`)).toContainText(name);
  await expect(page.getByTestId(`sidebar-plugin-${id}`)).toContainText('E2E 显示名菜单');
  await fillDisplayName(page, id, custom);
  await page.getByTestId(`plugin-uninstall-${id}`).click();
  const uninstall = page.getByTestId('dialog-plugin-uninstall');
  await expect(uninstall).toBeVisible();
  await expect(uninstall).toContainText(`请输入 ${custom}`);
  await uninstall.getByTestId('plugin-uninstall-name').fill(name);
  await uninstall.getByRole('button', { name: '卸载插件' }).click();
  await expect(uninstall).toContainText('插件名称不匹配');
  await uninstall.getByTestId('plugin-uninstall-name').fill(custom);
  await uninstall.getByRole('button', { name: '卸载插件' }).click();
  await expect(uninstall).toBeHidden({ timeout: 20_000 });
  await expect(page.getByTestId(`plugin-card-${id}`)).toBeHidden();
  created.delete(id);
}

test('自定义显示名：卡片铅笔改名 → 处处跟随 → 清空恢复 → 卸载确认用当前显示名', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const id = pluginId('e2e-dispname');
  const name = 'E2E 显示名插件';
  const custom = 'E2E 改名插件';
  await installTracked(id, name, 'E2E 显示名菜单');
  await page.setViewportSize({ width: 1440, height: 900 });
  await openManager(page);
  await expect(page.getByTestId(`plugin-card-${id}`)).toBeVisible();
  await expect(page.getByTestId(`sidebar-plugin-${id}`)).toContainText('E2E 显示名菜单');
  await renameViaCard(page, id, name, custom);
  await assertFollowsEverywhere(page, id, name, custom);
  await restoreAndUninstall(page, id, name, custom);
});

test('自定义显示名 390：卡片铅笔可点、编辑对话框全屏不横向溢出', async ({ page }) => {
  test.setTimeout(120_000);
  const id = pluginId('e2e-dispname-m');
  const name = 'E2E 移动显示名插件';
  await installTracked(id, name, 'E2E 移动菜单');
  await page.setViewportSize({ width: 390, height: 844 });
  await loginApi(page.request);
  await gotoHash(page, '#/plugins');
  await expect(page.getByTestId('page-plugins')).toBeVisible();
  const pencil = page.getByTestId(`plugin-display-name-${id}`);
  await expect(pencil).toBeVisible();
  const box = await pencil.boundingBox();
  expect(box && box.width >= 40 && box.height >= 40).toBe(true);
  await pencil.click();
  const dialog = page.getByTestId('dialog-plugin-display-name');
  await expect(dialog).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  await dialog.getByTestId('plugin-display-name-cancel').click();
  await expect(dialog).toBeHidden();
});
