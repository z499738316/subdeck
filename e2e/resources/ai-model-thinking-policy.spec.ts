import { e2eApiContext, expect, test, type APIRequestContext } from '../helpers/playwright';
import {
  BASE_PATH,
  deleteEntity,
  expectNoPageOverflow,
  gotoHash,
  loginApi,
  themeInitScript,
  uniqueSuffix,
} from '../helpers/e2e-helpers';

/*
 * C1 A28：AI 模型资源 Thinking 策略 UI。
 * 真实后端 + 临时 DATA_DIR；数据使用 C1-T-THINK 前缀并在用例结束删除。
 */

const PREFIX = 'C1-T-THINK';

function resourceBody(suffix: string, thinkingPolicy: string) {
  return {
    name: `${PREFIX}-${suffix}`,
    slug: `${PREFIX.toLowerCase()}-${suffix}`,
    kind: 'ai_model',
    ai: {
      modelType: 'chat',
      model: 'c1-t-think-model',
      baseUrl: 'https://api.example.com/v1',
      auth: 'none',
      thinkingPolicy,
    },
    enabled: true,
  };
}

function resourceIdFromUrl(url: string): string | null {
  return url.match(/#\/r\/(\d+)$/)?.[1] ?? null;
}

test('新建默认 auto，切换策略创建后回显并保存回读', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  const suffix = uniqueSuffix();
  let createdId: string | null = null;
  try {
    await gotoHash(page, `#/ai-models?q=${PREFIX.toLowerCase()}`);
    await page.getByTestId('action-new-resource').click();
    const dialog = page.getByTestId('dialog-new-ai-cluster');
    await expect(dialog).toBeVisible();
    const select = dialog.getByTestId('field-cluster-thinkingPolicy');
    await expect(select).toHaveValue('auto');
    await expect(dialog).toContainText('仅对 Anthropic 上游生效');
    await dialog.getByTestId('field-cluster-name').fill(`${PREFIX}-${suffix}`);
    await dialog.getByTestId('field-cluster-baseUrl').fill('https://api.example.test/v1');
    await dialog.getByTestId('field-cluster-apiKey').locator('input').fill('sk-e2e-test');
    await select.selectOption('always');
    const createdResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/v1/resources') && response.request().method() === 'POST',
    );
    await dialog.getByRole('button', { name: '创建并编辑' }).click();
    expect((await createdResponse).status()).toBe(201);
    await expect(page).toHaveURL(/#\/r\/\d+$/);
    createdId = resourceIdFromUrl(page.url());
    expect(createdId).not.toBeNull();

    await page.getByTestId('tab-basic').click();
    const editorSelect = page.locator('#connection-thinking-policy');
    await expect(editorSelect).toHaveValue('always');
    await editorSelect.selectOption('never');
    const savedResponse = page.waitForResponse(
      (response) =>
        response.url().includes(`/api/v1/resources/${createdId}`) &&
        response.request().method() === 'PUT',
    );
    await page.getByTestId('action-save-cluster').click();
    expect((await savedResponse).status()).toBe(200);
    const detail = await page.request.get(`${BASE_PATH}/api/v1/resources/${createdId}`);
    expect(detail.status()).toBe(200);
    const body = (await detail.json()) as { data: { ai?: { thinkingPolicy?: string } } };
    expect(body.data.ai?.thinkingPolicy).toBe('never');
    await expect(page.getByTestId('editor-dirty')).toHaveText('clean');
    await page.reload();
    await expect(page.getByTestId('page-ai-cluster-editor')).toBeVisible();
    await page.getByTestId('tab-basic').click();
    await expect(page.locator('#connection-thinking-policy')).toHaveValue('never');
  } finally {
    if (createdId) {
      await deleteEntity(page.request, `${BASE_PATH}/api/v1/resources/${createdId}`).catch(
        () => undefined,
      );
    }
  }
});

let api: APIRequestContext;
let resourceId = 0;

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
  const suffix = `${uniqueSuffix()}-view`;
  const response = await api.post(`${BASE_PATH}/api/v1/resources`, {
    data: resourceBody(suffix, 'always'),
  });
  expect(response.status()).toBe(201);
  const payload = (await response.json()) as { data: { resource: { id: number } } };
  resourceId = payload.data.resource.id;
});

test.afterAll(async () => {
  if (resourceId) {
    await deleteEntity(api, `${BASE_PATH}/api/v1/resources/${resourceId}`);
  }
  await api?.dispose();
});

for (const theme of ['light', 'dark'] as const) {
  test(`编辑器与新建弹窗 Thinking 策略 390/900/1440 无横向溢出 · ${theme}`, async ({ page }) => {
    await page.addInitScript(themeInitScript(theme));
    await loginApi(page.request);
    for (const width of [390, 900, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await gotoHash(page, `#/r/${resourceId}?tab=basic`);
      await expect(page.getByTestId('tab-basic')).toHaveAttribute('aria-selected', 'true');
      const select = page.locator('#connection-thinking-policy');
      await expect(select).toBeVisible();
      await expect(select).toHaveValue('always');
      await expect(page.getByTestId('connection-panel')).toContainText('仅对 Anthropic 上游生效');
      await expectNoPageOverflow(page);
      const box = await select.boundingBox();
      expect(box).not.toBeNull();
      if (box) expect(box.x + box.width).toBeLessThanOrEqual(width + 1);

      await gotoHash(page, '#/ai-models');
      await page.getByTestId('action-new-resource').click();
      const dialog = page.getByTestId('dialog-new-ai-cluster');
      await expect(dialog).toBeVisible();
      await expect(dialog.getByTestId('field-cluster-thinkingPolicy')).toHaveValue('auto');
      await expectNoPageOverflow(page);
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
    }
  });
}
