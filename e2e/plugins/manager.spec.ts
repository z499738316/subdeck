import fs from 'node:fs';
import path from 'node:path';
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

test('管理页：空态/分组、上传预览安装、侧栏菜单、iframe 主题与 token 调用、无市场入口', async ({
  page,
}) => {
  const id = pluginId('e2e-ui');
  const name = 'E2E 上传插件';
  const zip = makePluginZip({ id, name, menuLabel: 'E2E 界面菜单' });
  track(id, name);
  await openManager(page);
  const sidebar = page.getByTestId('shell-sidebar');
  await expect(sidebar.getByRole('group', { name: '扩展' })).toBeVisible();
  await expect(page.getByTestId('page-plugins')).not.toContainText('插件市场');
  await page.getByTestId('plugins-add').click();
  const dialog = page.getByTestId('dialog-plugin-add');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '上传插件包' }).click();
  await dialog.getByTestId('plugin-upload-input').setInputFiles({
    name: 'plugin.zip',
    mimeType: 'application/zip',
    buffer: zip,
  });
  await dialog.getByTestId('plugin-preview').click();
  await expect(dialog.getByTestId('plugin-preview')).toBeVisible();
  await expect(dialog).toContainText(name);
  await expect(dialog).toContainText(id);
  await expect(dialog.getByTestId('plugin-install-submit')).toBeDisabled();
  await dialog.getByTestId('plugin-ack-risk').click();
  await dialog.getByTestId('plugin-install-submit').click();
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  await expect(page.getByTestId(`plugin-card-${id}`)).toBeVisible();
  await expect(page.getByTestId(`plugin-status-${id}`)).toHaveText('运行中');
  await expect(page.getByTestId(`sidebar-plugin-${id}`)).toContainText('E2E 界面菜单');
  await page.context().setExtraHTTPHeaders({});
  await page.getByTestId(`plugin-open-${id}`).click();
  await expect(page).toHaveURL(new RegExp(`#/plugins/${id}$`));
  const frameLocator = page.locator(`iframe[data-testid="plugin-frame-${id}"]`);
  await expect(frameLocator).toBeVisible();
  await expect(frameLocator).toHaveAttribute(
    'sandbox',
    'allow-scripts allow-forms allow-modals allow-downloads',
  );
  const src = (await frameLocator.getAttribute('src')) || '';
  expect(src).toContain(`/plugin-ui/${id}/ui/index.html?`);
  expect(src).toContain('embedded=1');
  expect(src).not.toMatch(/token=/i);
  const frame = page.frameLocator(`iframe[data-testid="plugin-frame-${id}"]`);
  await expect(frame.locator('#plugin-title')).toHaveText('E2E Plugin');
  await expect(frame.locator('#plugin-api')).toHaveText('api=true');
  await expect(frame.locator('#plugin-theme')).toHaveText(/theme=(light|dark)/);
});

test('插件管理：配置密钥不回显、日志脱敏与下载、详情展示来源', async ({ page }) => {
  const id = pluginId('e2e-cfg');
  const name = 'E2E 配置插件';
  const zip = makePluginZip({ id, name, menuLabel: 'E2E 配置' });
  track(id, name);
  const installed = await installPluginApi(api, zip);
  expect(installed.status).toBe(201);
  await openManager(page);
  await expect(page.getByTestId(`plugin-card-${id}`)).toBeVisible();
  await page.getByTestId(`plugin-config-${id}`).click();
  const configDialog = page.getByTestId('dialog-plugin-config');
  await expect(configDialog).toBeVisible();
  await configDialog.getByTestId('plugin-config-secret').fill('E2E-SECRET-VALUE');
  await configDialog.getByTestId('plugin-config-save').click();
  await expect(configDialog).toBeHidden();
  await page.getByTestId(`plugin-more-${id}`).click();
  await page.getByTestId(`plugin-menu-logs-${id}`).click();
  const logsDialog = page.getByTestId('dialog-plugin-logs');
  await expect(logsDialog).toBeVisible();
  await expect(logsDialog).toContainText('e2e-plugin-activated');
  await expect(logsDialog).toContainText('e2e-config-token=[REDACTED]');
  await expect(logsDialog).not.toContainText('E2E-SECRET-VALUE');
  const downloadPromise = page.waitForEvent('download');
  await logsDialog.getByTestId('plugin-log-download').click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toContain(`${id}-logs-`);
  await page.keyboard.press('Escape');
  await expect(logsDialog).toBeHidden();
  await page.getByTestId(`plugin-more-${id}`).click();
  await page.getByTestId(`plugin-menu-detail-${id}`).click();
  const detail = page.getByTestId('dialog-plugin-detail');
  await expect(detail).toBeVisible();
  await expect(detail).toContainText(id);
  await expect(detail).toContainText('v1.0.0');
  await expect(detail).toContainText('SHA-256');
  await page.keyboard.press('Escape');
});

test('卸载：名称不匹配拒绝并保留插件；正确名称 + 删除数据后移除卡片与数据目录', async ({
  page,
}) => {
  const id = pluginId('e2e-del');
  const name = 'E2E 卸载插件';
  const zip = makePluginZip({ id, name, menuLabel: 'E2E 卸载' });
  track(id, name);
  const installed = await installPluginApi(api, zip);
  expect(installed.status).toBe(201);
  await openManager(page);
  await expect(page.getByTestId(`plugin-card-${id}`)).toBeVisible();
  await page.getByTestId(`plugin-more-${id}`).click();
  await page.getByTestId(`plugin-menu-uninstall-${id}`).click();
  const dialog = page.getByTestId('dialog-plugin-uninstall');
  await expect(dialog).toBeVisible();
  await dialog.getByTestId('plugin-uninstall-name').fill('错误名称');
  await dialog.getByRole('button', { name: '卸载插件' }).click();
  await expect(dialog).toContainText('插件名称不匹配');
  await expect(page.getByTestId(`plugin-card-${id}`)).toBeVisible();
  await dialog.getByTestId('plugin-uninstall-name').fill(name);
  await dialog.getByTestId('plugin-uninstall-delete-data').click();
  await dialog.getByRole('button', { name: '卸载并删除数据' }).click();
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  await expect(page.getByTestId(`plugin-card-${id}`)).toBeHidden();
  created.delete(id);
  if (process.env.E2E_DATA_DIR) {
    expect(fs.existsSync(path.join(process.env.E2E_DATA_DIR, 'plugins-data', id))).toBe(false);
  }
});
