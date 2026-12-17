import { expect, test, type APIRequestContext, type Page } from '../helpers/playwright';
import {
  BASE_PATH,
  createResource,
  deleteEntity,
  expectNoPageOverflow,
  gotoHash,
  loginApi,
  themeInitScript,
  uniqueSuffix,
} from '../helpers/e2e-helpers';

/*
 * AC-09：AI 集群编辑器保存冲突复用通用冲突弹窗。
 * 真实后端 + 临时 DATA_DIR；外部 PUT 变更 revision 触发真实 409/412；
 * 覆盖保存使用最新 If-Match，再次冲突刷新摘要并需再次确认。
 */

const PREFIX = 'R1-T-AICONFLICT';

function resourceBody(suffix: string, name: string) {
  return {
    name,
    slug: `${PREFIX.toLowerCase()}-${suffix}`,
    kind: 'ai_model',
    ai: {
      modelType: 'chat',
      model: 'r1-t-ai-conflict-model',
      baseUrl: 'https://api.example.test/v1',
      auth: 'none',
    },
    enabled: true,
  };
}

async function detailOf(request: APIRequestContext, id: number | string) {
  const response = await request.get(`${BASE_PATH}/api/v1/resources/${id}`);
  expect(response.status(), await response.text()).toBe(200);
  const etag = response.headers()['etag'];
  expect(etag).toBeTruthy();
  const body = (await response.json()) as {
    data: { revision: number; name: string; ai?: { baseUrl?: string } };
  };
  return { etag, resource: body.data };
}

async function externalUpdate(request: APIRequestContext, id: number | string, name: string) {
  const current = await detailOf(request, id);
  const response = await request.put(`${BASE_PATH}/api/v1/resources/${id}`, {
    headers: { 'if-match': current.etag },
    data: { name, description: '外部更新' },
  });
  expect(response.status(), await response.text()).toBe(200);
  const next = await detailOf(request, id);
  expect(next.resource.revision).toBe(current.resource.revision + 1);
  return next.resource;
}

async function openEditor(page: Page, id: number | string): Promise<void> {
  await gotoHash(page, `#/r/${id}`);
  await expect(page.getByTestId('editor-dirty')).toHaveText('clean');
  await page.getByTestId('tab-basic').click();
  await page.locator('[data-connection-field="baseUrl"]').fill('https://api.example.test/v2');
  await expect(page.getByTestId('editor-dirty')).toHaveText('dirty');
}

async function deleteResource(page: Page, id: number | string): Promise<void> {
  await deleteEntity(page.request, `${BASE_PATH}/api/v1/resources/${id}`).catch(() => undefined);
}

test('1440 深色：409 冲突弹窗取消保留草稿、重新加载丢弃草稿并重置服务端最新', async ({ page }) => {
  const suffix = uniqueSuffix();
  const name = `${PREFIX}-${suffix}`;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(themeInitScript('dark'));
  await loginApi(page.request);
  const created = await createResource(page.request, resourceBody(suffix, name));
  try {
    await openEditor(page, created.id);
    const serverName = `${name}-服务端`;
    const updated = await externalUpdate(page.request, created.id, serverName);
    await page.getByTestId('action-save-cluster').click();
    const dialog = page.getByTestId('editor-conflict');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('资源在其他地方被修改');
    await expect(page.getByTestId('conflict-server-revision')).toHaveText(String(updated.revision));
    await expect(page.getByTestId('conflict-server-name')).toHaveText(serverName);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page.locator('[data-connection-field="baseUrl"]')).toHaveValue(
      'https://api.example.test/v2',
    );
    await expect(page.getByTestId('editor-dirty')).toHaveText('dirty');

    await page.getByTestId('action-save-cluster').click();
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId('conflict-server-revision')).toHaveText(String(updated.revision));
    const beforeReload = await detailOf(page.request, created.id);
    await dialog.getByRole('button', { name: '重新加载' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('editor-dirty')).toHaveText('clean');
    await expect(page.locator('[data-connection-field="baseUrl"]')).toHaveValue(
      'https://api.example.test/v1',
    );
    await expect(page.getByTestId('cluster-name')).toContainText(serverName);
    const afterReload = await detailOf(page.request, created.id);
    expect(afterReload.resource.revision).toBe(beforeReload.resource.revision);
    await expectNoPageOverflow(page);
  } finally {
    await deleteResource(page, created.id);
  }
});

test('390 浅色：再次冲突刷新摘要并聚焦提示，确认最新版本后才覆盖，按钮纵向全宽', async ({
  page,
}) => {
  const suffix = uniqueSuffix();
  const name = `${PREFIX}-m-${suffix}`;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(themeInitScript('light'));
  await loginApi(page.request);
  const created = await createResource(page.request, resourceBody(suffix, name));
  try {
    await openEditor(page, created.id);
    const firstExternal = await externalUpdate(page.request, created.id, `${name}-外部1`);
    await page.getByTestId('action-save-cluster').click();
    const dialog = page.getByTestId('editor-conflict');
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId('conflict-server-revision')).toHaveText(
      String(firstExternal.revision),
    );

    const secondExternal = await externalUpdate(page.request, created.id, `${name}-外部2`);
    await dialog.getByRole('button', { name: '覆盖保存' }).click();
    const alert = dialog.getByRole('alert');
    await expect(alert).toContainText(
      `服务端在你确认期间再次更新（修订号 ${firstExternal.revision} → ${secondExternal.revision}），尚未覆盖。请确认最新版本后重试。`,
    );
    await expect(alert).toBeFocused();
    await expect(page.getByTestId('conflict-server-revision')).toHaveText(
      String(secondExternal.revision),
    );
    await expect(page.getByTestId('conflict-server-name')).toHaveText(`${name}-外部2`);
    await expect(dialog.getByRole('button', { name: '覆盖保存' })).toBeEnabled();
    // 再次冲突未确认前不得自动重试覆盖：服务端仍为外部2。
    const unchanged = await detailOf(page.request, created.id);
    expect(unchanged.resource.revision).toBe(secondExternal.revision);
    const buttons = dialog.getByTestId('conflict-dialog-footer').getByRole('button');
    await expect(buttons).toHaveCount(3);
    for (const index of [0, 1, 2]) {
      await expect(buttons.nth(index)).toHaveClass(/max-md:w-full/);
    }
    await dialog.getByRole('button', { name: '覆盖保存' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('editor-dirty')).toHaveText('clean');
    const final = await detailOf(page.request, created.id);
    expect(final.resource.revision).toBe(secondExternal.revision + 1);
    expect(final.resource.ai?.baseUrl).toBe('https://api.example.test/v2');
    expect(final.resource.name).toBe(name);
    await expectNoPageOverflow(page);
  } finally {
    await deleteResource(page, created.id);
  }
});
