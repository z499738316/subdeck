import { e2eApiContext, expect, test, type APIRequestContext } from '../helpers/playwright';
import { gotoHash, loginApi } from '../helpers/e2e-helpers';
import {
  installPluginApi,
  makePluginZip,
  pluginId,
  uninstallPluginApi,
  upgradePluginApi,
} from '../helpers/plugin-package';

let api: APIRequestContext;
const created = new Map<string, string>();

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
});

test.afterAll(async () => {
  for (const id of created.keys()) await uninstallPluginApi(api, id).catch(() => undefined);
  await api?.dispose();
});

const MIGRATE_ENTRY = (id: string) => `
import fs from 'node:fs';
import path from 'node:path';
export async function activate(host) {
  await host.log.write({ level: 'info', message: 'e2e-migrated-' + fs.existsSync(path.join(process.env.PLUGIN_DATA_DIR, 'migrated.txt')) });
}
export async function migrate(host, meta) {
  fs.writeFileSync(path.join(process.env.PLUGIN_DATA_DIR, 'migrated.txt'), JSON.stringify(meta));
}
export async function handleApi(request) {
  return { status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, path: request.path, id: '${id}' }) };
}
export async function deactivate() {}
`;

async function autoRestartOf(context: APIRequestContext, id: string): Promise<boolean> {
  const response = await context.get(`/api/v1/extensions/plugins/${id}`);
  const body = (await response.json()) as { data: { autoRestart: boolean } };
  return body.data.autoRestart;
}

test('上传升级：权限差异确认、升级到新版本并回滚到上一版本；详情自动重启开关可切换', async ({
  page,
}) => {
  const id = pluginId('e2e-upg');
  const name = 'E2E 升级插件';
  const installed = await installPluginApi(api, makePluginZip({ id, name, menuLabel: '升级菜单' }));
  expect(installed.status).toBe(201);
  created.set(id, name);
  await loginApi(page.request);
  await gotoHash(page, '#/plugins');
  await expect(page.getByTestId(`plugin-card-${id}`)).toContainText('v1.0.0');
  await page.getByTestId(`plugin-more-${id}`).click();
  await page.getByTestId(`plugin-menu-upgrade-upload-${id}`).click();
  const dialog = page.getByTestId('dialog-plugin-add');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('升级插件');
  await dialog.getByRole('button', { name: '上传插件包' }).click();
  const zipV2 = makePluginZip({
    id,
    name,
    version: '1.1.0',
    menuLabel: '升级菜单',
    permissions: {
      network: ['api.example.com'],
      allowPrivateNetwork: false,
      hostApi: ['config.read', 'log.write', 'storage.kv'],
    },
  });
  await dialog.getByTestId('plugin-upload-input').setInputFiles({
    name: 'plugin-v11.zip',
    mimeType: 'application/zip',
    buffer: zipV2,
  });
  await dialog.getByTestId('plugin-preview').click();
  await expect(dialog).toContainText('当前版本 v1.0.0 → 新版本 v1.1.0');
  await expect(dialog).toContainText('新版本新增以下权限');
  await dialog.getByTestId('plugin-ack-permissions').click();
  await dialog.getByTestId('plugin-install-submit').click();
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  await expect(page.getByTestId(`plugin-card-${id}`)).toContainText('v1.1.0');
  await expect(page.getByTestId(`plugin-status-${id}`)).toHaveText('运行中');
  await page.getByTestId(`plugin-more-${id}`).click();
  await page.getByTestId(`plugin-menu-detail-${id}`).click();
  const detail = page.getByTestId('dialog-plugin-detail');
  await expect(detail).toBeVisible();
  await detail.getByTestId('plugin-detail-auto-restart').click();
  await expect.poll(() => autoRestartOf(api, id)).toBe(true);
  await page.keyboard.press('Escape');
  await page.getByTestId(`plugin-more-${id}`).click();
  await page.getByTestId(`plugin-menu-rollback-${id}`).click();
  const rollback = page.getByTestId('dialog-plugin-rollback');
  await expect(rollback).toBeVisible();
  await rollback.getByRole('button', { name: '确认回滚' }).click();
  await expect(rollback).toBeHidden({ timeout: 20_000 });
  await expect(page.getByTestId(`plugin-card-${id}`)).toContainText('v1.0.0');
});

test('dataVersion 回滚：先提示数据丢失，勾选确认后回滚并恢复旧数据版本', async ({ page }) => {
  const id = pluginId('e2e-mig');
  const name = 'E2E 迁移插件';
  const installed = await installPluginApi(api, makePluginZip({ id, name, menuLabel: '迁移菜单' }));
  expect(installed.status).toBe(201);
  created.set(id, name);
  const upgraded = await upgradePluginApi(
    api,
    id,
    makePluginZip({
      id,
      name,
      version: '2.0.0',
      menuLabel: '迁移菜单',
      dataVersion: 2,
      entry: MIGRATE_ENTRY(id),
    }),
  );
  expect(upgraded.status).toBe(200);
  await loginApi(page.request);
  await gotoHash(page, '#/plugins');
  await expect(page.getByTestId(`plugin-card-${id}`)).toContainText('v2.0.0');
  await page.getByTestId(`plugin-more-${id}`).click();
  await page.getByTestId(`plugin-menu-rollback-${id}`).click();
  const dialog = page.getByTestId('dialog-plugin-rollback');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '确认回滚' }).click();
  await expect(dialog).toContainText('升级后产生的数据将丢失');
  const confirm = dialog.getByRole('button', { name: '确认回滚并恢复数据' });
  await expect(confirm).toBeDisabled();
  await dialog.getByText('我知晓升级后的数据将丢失').click();
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  await expect(page.getByTestId(`plugin-card-${id}`)).toContainText('v1.0.0');
});
