import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import {
  BASE_PATH,
  cleanupFixtures,
  createAggregate,
  createResource,
  expectNoFixtureResidue,
  gotoHash,
  loginApi,
  scanSecrets,
  seedFixtures,
  uniqueSuffix,
  type Fixtures,
} from './r1-helpers';

/*
 * 02 §9.5 安全 10 项。所有对象均为 R1-T- 前缀的测试自建对象；
 * 轮换只作用于测试资源；断言只输出位置，不输出密钥值。
 */

const PREFIX = `R1-T-X-${uniqueSuffix()}-`;
let api: APIRequestContext;
let fixtures: Fixtures;
let extraResourceId: number | null = null;
let aiKeyValue = '';

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await playwright.request.newContext({ baseURL });
  await loginApi(api);
  fixtures = await seedFixtures(api, PREFIX);
  aiKeyValue = `r1-test-ai-key-${uniqueSuffix()}`;
  const aiResource = await createResource(api, {
    name: `${PREFIX}AI密钥模型`,
    slug: `${PREFIX.toLowerCase()}ai-key-model`,
    kind: 'ai_model',
    ai: {
      modelType: 'chat',
      model: 'r1-key-model',
      baseUrl: 'https://api.example.com/v1',
      auth: 'bearer',
      apiKey: aiKeyValue,
      allowPrivate: true,
    },
    enabled: true,
  });
  extraResourceId = aiResource.id;
  fixtures.secrets.push(aiKeyValue);
});

test.afterAll(async () => {
  if (extraResourceId !== null) {
    const response = await api.delete(`${BASE_PATH}/api/resources/${extraResourceId}`);
    expect([200, 204, 404]).toContain(response.status());
  }
  if (fixtures) {
    const leftovers = await cleanupFixtures(api, fixtures);
    expect(leftovers, '清理失败项').toEqual([]);
    await expectNoFixtureResidue(api, PREFIX);
  }
  await api?.dispose();
});

async function expectNoLeak(page: Page, where: string): Promise<void> {
  const result = await scanSecrets(page, fixtures.secrets);
  expect(result.hits, `${where} 不应出现测试密钥`).toEqual([]);
}

async function expectResourceKeyRequired(
  page: Page,
  raw: { id: number; slug: string },
): Promise<void> {
  const token = `R1-T-res-${uniqueSuffix()}`;
  fixtures.secrets.push(token);
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await gotoHash(page, `#/r/${raw.id}`);
  await expect(page.getByTestId('editor-bar')).toBeVisible();
  await page.getByTestId('action-more').click();
  await page.getByRole('menuitem', { name: '资源设置' }).click();
  const settings = page.getByTestId('dialog-resource-settings');
  await expect(settings).toBeVisible();
  const toggle = settings.getByRole('switch', { name: '启用访问密钥' });
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(settings.getByTestId('field-access-key-enabled')).toBeChecked();

  // D-1：开关开启但既无已存密钥也未填新密钥，保存必须被阻止。
  await settings.getByRole('button', { name: '保存设置' }).click();
  await expect(settings).toBeVisible();
  await expect(settings.getByRole('alert')).toContainText('已启用访问密钥，请填写密钥或关闭开关');
  const resourcePublic = `/raw/${raw.slug}.txt`;
  expect((await api.get(resourcePublic)).status(), '未保存时资源仍保持无密钥状态').toBe(200);

  await settings.locator('input[type="password"]').fill(token);
  await settings.getByRole('button', { name: '保存设置' }).click();
  await expect(settings).toBeHidden();
  expect([401, 403, 404], '启用密钥后公开链接必须鉴权').toContain(
    (await api.get(resourcePublic)).status(),
  );
  expect((await api.get(`${resourcePublic}?token=${encodeURIComponent(token)}`)).status()).toBe(
    200,
  );
}

async function expectAggregateKeyRequired(
  page: Page,
  aggregate: { id: number; slug: string },
): Promise<void> {
  const token = `R1-T-agg-${uniqueSuffix()}`;
  fixtures.secrets.push(token);
  await gotoHash(page, '#/aggregates?kind=rules');
  await expect(page.getByTestId('page-aggregates')).toBeVisible();
  await page
    .getByTestId(`card-rules-${aggregate.id}`)
    .getByRole('button', { name: '编辑', exact: true })
    .click();
  const dialog = page.getByTestId('dialog-aggregate');
  await expect(dialog).toBeVisible();
  const aggToggle = dialog.getByRole('switch', { name: '启用访问密钥' });
  await expect(aggToggle).not.toBeChecked();
  await aggToggle.click();

  // D-1：开关开启但既无已存密钥也未填新密钥，保存必须被阻止。
  await dialog.getByRole('button', { name: '保存并发布' }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('已启用访问密钥，请填写密钥或关闭开关')).toBeVisible();
  const aggregatePublic = `/rules/proxy/${aggregate.slug}.list`;
  expect((await api.get(aggregatePublic)).status(), '未保存时聚合仍保持无密钥状态').toBe(200);

  await dialog.locator('input[type="password"]').fill(token);
  await dialog.getByRole('button', { name: '保存并发布' }).click();
  await expect(dialog).toBeHidden();
  expect([401, 403, 404], '启用密钥后公开链接必须鉴权').toContain(
    (await api.get(aggregatePublic)).status(),
  );
  expect((await api.get(`${aggregatePublic}?token=${encodeURIComponent(token)}`)).status()).toBe(
    200,
  );
}

test('SEC-01 已存密钥不出现在 DOM / 属性 / aria / title', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await gotoHash(page, `#/r/${fixtures.ruleProxy.id}`);
  await expect(page.getByTestId('editor-bar')).toBeVisible();
  await page.getByTestId('action-more').click();
  await page.getByRole('menuitem', { name: '资源设置' }).click();
  await expect(page.getByTestId('dialog-resource-settings')).toBeVisible();
  await expect(page.getByLabel('访问密钥已设置，已隐藏')).toBeVisible();
  await expectNoLeak(page, '资源设置弹窗');

  await page.keyboard.press('Escape');
  await gotoHash(page, '#/aggregates?kind=ai');
  await expect(page.getByTestId('page-aggregates')).toBeVisible();
  await page
    .getByTestId(`card-ai-${fixtures.aggAi.id}`)
    .getByRole('button', { name: '网关信息' })
    .click();
  const gateway = page.getByRole('dialog').filter({ hasText: '网关 Base URL' });
  await expect(gateway).toBeVisible();
  await expect(gateway).toContainText('网关 Base URL');
  await expectNoLeak(page, 'AI 网关弹窗');

  await page.keyboard.press('Escape');
  await gotoHash(page, `#/r/${extraResourceId}`);
  await expect(page.getByTestId('page-ai-editor')).toBeVisible();
  await page.getByRole('button', { name: /预算与密钥/ }).click();
  await expect(page.getByTestId('upstream-keys-panel')).toBeVisible();
  await expectNoLeak(page, 'AI 模型编辑器的上游密钥面板');
});

test('SEC-02 localStorage / sessionStorage / URL 无密钥', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  for (const route of ['#/', '#/aggregates', '#/mcp', '#/settings', '#/logs']) {
    await gotoHash(page, route);
    await expect(page.getByTestId(/^page-/).first()).toBeVisible();
  }
  await expectNoLeak(page, '管理端地址');
  const href = await page.evaluate(() => location.href);
  expect(href).not.toContain('token=');
  const storage = await page.evaluate(() => {
    const dump: Record<string, string> = {};
    for (const store of [localStorage, sessionStorage]) {
      for (let index = 0; index < store.length; index += 1) {
        const key = store.key(index) ?? '';
        dump[key] = store.getItem(key) ?? '';
      }
    }
    return dump;
  });
  for (const [key, value] of Object.entries(storage)) {
    for (const secret of fixtures.secrets) {
      expect(value, `storage:${key} 不应包含测试密钥`).not.toContain(secret);
    }
  }
});

test('SEC-03 console 无明文密钥', async ({ page }) => {
  const messages: string[] = [];
  page.on('console', (message) => messages.push(message.text()));
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await gotoHash(page, `#/r/${fixtures.ruleProxy.id}`);
  await expect(page.getByTestId('editor-bar')).toBeVisible();
  await gotoHash(page, '#/aggregates');
  await expect(page.getByTestId('page-aggregates')).toBeVisible();
  await gotoHash(page, '#/mcp');
  await expect(page.getByTestId('page-mcp')).toBeVisible();
  const combined = messages.join('\n');
  for (const secret of fixtures.secrets) {
    expect(combined, 'console 不应输出测试密钥').not.toContain(secret);
  }
});

test('SEC-04 轮换后旧 token 立即失效', async ({ page }) => {
  await loginApi(page.request);
  const current = await api.get(`/deck/api/resources/${fixtures.ruleProxy.id}`);
  const payload = (await current.json()) as { resource: { revision: number } };
  const newToken = `R1-T-rotated-${uniqueSuffix()}`;
  fixtures.secrets.push(newToken);
  const updated = await api.put(`/deck/api/resources/${fixtures.ruleProxy.id}`, {
    data: { revision: payload.resource.revision, accessToken: newToken },
  });
  expect(updated.status(), await updated.text()).toBe(200);

  const publicPath = `/rules/proxy/${fixtures.ruleProxy.slug}.list`;
  const oldAccess = await api.get(
    `${publicPath}?token=${encodeURIComponent(fixtures.ruleProxy.accessToken)}`,
  );
  expect([401, 403, 404], '旧 token 应失效').toContain(oldAccess.status());
  const newAccess = await api.get(`${publicPath}?token=${encodeURIComponent(newToken)}`);
  expect(newAccess.status(), '新 token 应可访问').toBe(200);
  await page.goto(publicPath);
  await expect(page.locator('body')).toBeVisible();
});

test('SEC-05 复制受保护链接需二次确认', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await gotoHash(page, `#/r/${fixtures.ruleProxy.id}`);
  await expect(page.getByTestId('editor-bar')).toBeVisible();
  await page.getByTestId('action-more').click();
  await page.getByRole('menuitem', { name: '资源设置' }).click();
  const dialog = page.getByTestId('dialog-resource-settings');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '复制受保护链接' }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toContainText('复制受保护的链接？');
  await expect(confirm).toContainText('链接包含访问密钥，请勿公开分享。');
  await expectNoLeak(page, '复制确认弹窗');
  await page.keyboard.press('Escape');
  await expect(confirm).toBeHidden();
});

test('SEC-06 AI 网关默认掩码且关闭即清空', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await gotoHash(page, '#/aggregates?kind=ai');
  await expect(page.getByTestId('page-aggregates')).toBeVisible();
  await page
    .getByTestId(`card-ai-${fixtures.aggAi.id}`)
    .getByRole('button', { name: '网关信息' })
    .click();
  const gateway = page.getByRole('dialog').filter({ hasText: '网关 Base URL' });
  await expect(gateway).toBeVisible();
  await expect(gateway).not.toContainText(fixtures.aggAi.accessToken);
  await expectNoLeak(page, 'AI 网关弹窗');
  await page.keyboard.press('Escape');
  await expect(gateway).toBeHidden();
  await expectNoLeak(page, '关闭 AI 网关弹窗后');
});

test('SEC-07 MCP Token 明文只显示一次', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await gotoHash(page, '#/mcp');
  await expect(page.getByTestId('page-mcp')).toBeVisible();
  await page
    .getByTestId(`mcp-server-card-${fixtures.mcp.serverId}`)
    .getByRole('button', { name: 'Token', exact: true })
    .click();
  const dialog = page.getByTestId('dialog-mcp-token');
  await expect(dialog).toBeVisible();
  const htmlBefore = await dialog.evaluate((element) => element.outerHTML);
  for (const secret of fixtures.secrets) {
    expect(htmlBefore, 'Token 列表不应出现明文').not.toContain(secret);
  }

  await dialog.getByRole('button', { name: '新建 Token' }).click();
  const create = page.getByTestId('dialog-mcp-token-create');
  await expect(create).toBeVisible();
  await create.locator('input').first().fill(`${PREFIX}ui-token`);
  await create.getByRole('button', { name: '创建 Token' }).click();
  const oneTimeInput = dialog.locator('input[readonly]').first();
  await expect(oneTimeInput).toBeVisible();
  const oneTime = await oneTimeInput.inputValue();
  expect(oneTime.length).toBeGreaterThan(20);
  expect(oneTime.startsWith('R1-T-'), '新 Token 应为测试对象').toBe(false);

  await dialog.getByRole('button', { name: '完成' }).click();
  const closeConfirm = page.getByRole('alertdialog');
  await expect(closeConfirm).toBeVisible();
  await closeConfirm.getByRole('button', { name: '仍然关闭' }).click();
  await expect(oneTimeInput).toBeHidden();
  const htmlAfter = await dialog.evaluate((element) => element.outerHTML);
  expect(htmlAfter, '关闭一次性面板后明文应清空').not.toContain(oneTime);
  await expectNoLeak(page, 'Token 弹窗');
});

test('SEC-08 MCP 明文导出强确认且不持久化', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await gotoHash(page, '#/mcp');
  await expect(page.getByTestId('page-mcp')).toBeVisible();
  await page
    .getByTestId(`mcp-server-card-${fixtures.mcp.serverId}`)
    .getByRole('button', { name: '导出' })
    .click();
  const exportDialog = page.getByTestId('dialog-mcp-export');
  await expect(exportDialog).toBeVisible();
  await expect(exportDialog).toContainText('占位符');
  const placeholderHtml = await exportDialog.evaluate((element) => element.outerHTML);
  expect(placeholderHtml, '默认导出不应包含 env 值').not.toContain('r1-test-env-value');
  expect(placeholderHtml, '默认导出不应包含 header 值').not.toContain('r1-test-header-value');

  await exportDialog.getByRole('radio', { name: /明文/ }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText('导出明文配置？');
  const confirmButton = confirm.getByRole('button', { name: '确认明文导出' });
  await expect(confirmButton).toBeDisabled();
  expect(await page.evaluate(() => location.href)).not.toMatch(/plaintext=1/);
  await page.keyboard.press('Escape');
  await expect(confirm).toBeHidden();
  const storage = await page.evaluate(() => {
    const dump: Record<string, string> = {};
    for (const store of [localStorage, sessionStorage]) {
      for (let index = 0; index < store.length; index += 1) {
        const key = store.key(index) ?? '';
        dump[key] = store.getItem(key) ?? '';
      }
    }
    return dump;
  });
  for (const [key, value] of Object.entries(storage)) {
    expect(value, `storage:${key} 不应持久化导出内容`).not.toContain('r1-test-env-value');
    expect(value, `storage:${key} 不应持久化导出内容`).not.toContain('r1-test-header-value');
  }
});

test('SEC-09 撤销最后一个 Token 需强确认', async ({ page }) => {
  const serverResponse = await api.post(`${BASE_PATH}/api/mcp/servers`, {
    data: {
      name: `${PREFIX}末尾Token服务`,
      slug: `${PREFIX.toLowerCase()}last-token`,
      transport: 'http',
      url: 'http://127.0.0.1:9/mcp',
      allowPrivate: true,
      timeout: 2,
    },
  });
  expect(serverResponse.status(), await serverResponse.text()).toBe(201);
  const server = (await serverResponse.json()) as { server: { id: number } };
  try {
    const tokenResponse = await api.post(
      `${BASE_PATH}/api/mcp/servers/${server.server.id}/tokens`,
      { data: { name: `${PREFIX}唯一个Token`, profile: 'readonly' } },
    );
    expect(tokenResponse.status(), await tokenResponse.text()).toBe(201);

    await page.setViewportSize({ width: 1440, height: 900 });
    await loginApi(page.request);
    await gotoHash(page, '#/mcp');
    await expect(page.getByTestId('page-mcp')).toBeVisible();
    const card = page.getByTestId(`mcp-server-card-${server.server.id}`);
    await card.getByRole('button', { name: 'Token', exact: true }).click();
    const dialog = page.getByTestId('dialog-mcp-token');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: '撤销 Token' }).click();
    const confirm = page.getByRole('alertdialog');
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText('这是该端点最后一个有效 Token');
    await expect(confirm.getByText('我了解端点将无可用 Token')).toBeVisible();
    const confirmButton = confirm.getByRole('button', { name: '撤销 Token' });
    await expect(confirmButton).toBeDisabled();
    await confirm.getByRole('checkbox').check();
    await expect(confirmButton).toBeEnabled();
    await confirm.getByRole('button', { name: '取消' }).click();
    await expect(confirm).toBeHidden();
  } finally {
    const removed = await api.delete(`${BASE_PATH}/api/mcp/servers/${server.server.id}`);
    expect([200, 204, 404]).toContain(removed.status());
  }
});

test('SEC-10 管理端地址与页面无 token 参数', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  for (const route of [
    `#/r/${fixtures.ruleProxy.id}`,
    '#/aggregates',
    '#/aggregates/mcp',
    '#/services/family',
    '#/settings?section=appearance',
  ]) {
    await gotoHash(page, route);
    await expect(page.getByTestId(/^page-/).first()).toBeVisible();
    const href = await page.evaluate(() => location.href);
    expect(href, '管理端 URL 不应包含 token').not.toMatch(/[?&](token|access_token)=/i);
    await expectNoLeak(page, `路由 ${route}`);
  }
});

test('SEC-11 D-1：启用访问密钥但未填密钥时阻止保存，填写后可正常保护链接', async ({ page }) => {
  const postfix = uniqueSuffix();
  const raw = await createResource(api, {
    name: `${PREFIX}无密钥资源-${postfix}`,
    slug: `${PREFIX.toLowerCase()}nokey-${postfix}`,
    kind: 'raw',
    content: 'R1-T no-key resource\n',
    enabled: true,
  });
  const aggregate = await createAggregate(api, {
    name: `${PREFIX}无密钥聚合-${postfix}`,
    slug: `${PREFIX.toLowerCase()}nokey-agg-${postfix}`,
    kind: 'rules',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    ruleIds: [fixtures.ruleProxy.id],
    enabled: true,
  });
  try {
    await expectResourceKeyRequired(page, raw);
    await expectAggregateKeyRequired(page, aggregate);
  } finally {
    const removedAgg = await api.delete(`${BASE_PATH}/api/aggregates/${aggregate.id}`);
    expect([200, 204, 404]).toContain(removedAgg.status());
    const removedRaw = await api.delete(`${BASE_PATH}/api/resources/${raw.id}`);
    expect([200, 204, 404]).toContain(removedRaw.status());
  }
});
