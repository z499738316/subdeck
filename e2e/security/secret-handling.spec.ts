import {
  e2eApiContext,
  expect,
  test,
  type APIRequestContext,
  type Page,
  type Request,
} from '../helpers/playwright';
import {
  BASE_PATH,
  cleanupFixtures,
  createAggregate,
  createResource,
  deleteEntity,
  expectNoFixtureResidue,
  gotoHash,
  loginApi,
  scanSecrets,
  seedFixtures,
  uniqueSuffix,
  type Fixtures,
} from '../helpers/e2e-helpers';

/*
 * 02 §9.5 安全项（SEC-01…SEC-12）。所有对象均为 R1-T- 前缀的测试自建对象；
 * 轮换只作用于测试资源；断言只输出位置，不输出密钥值。
 */

const PREFIX = `R1-T-X-${uniqueSuffix()}-`;
let api: APIRequestContext;
let fixtures: Fixtures;
let extraResourceId: number | null = null;
let aiKeyValue = '';

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await e2eApiContext(playwright, baseURL);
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
    },
    enabled: true,
  });
  extraResourceId = aiResource.id;
  fixtures.secrets.push(aiKeyValue);
});

test.afterAll(async () => {
  if (extraResourceId !== null) {
    const response = await deleteEntity(api, `${BASE_PATH}/api/v1/resources/${extraResourceId}`);
    expect([200, 204, 404]).toContain(response.status);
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

async function expectResourcePublishRemoved(
  page: Page,
  raw: { id: number; slug: string },
): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await gotoHash(page, `#/r/${raw.id}`);
  await expect(page.getByTestId('resource-editor-header')).toBeVisible();
  await expect(page.getByTestId('action-copy-public-link')).toHaveCount(0);
  await expect(page.getByTestId('action-editor-aggregate')).toBeVisible();
  await page.getByTestId('action-more').click();
  await page.getByRole('menuitem', { name: '资源设置' }).click();
  const settings = page.getByTestId('dialog-resource-settings');
  await expect(settings).toBeVisible();
  await expect(settings.getByRole('switch', { name: '启用访问密钥' })).toHaveCount(0);
  await expect(settings.getByTestId('field-access-token')).toHaveCount(0);
  await expect(settings.getByTestId('field-public-address')).toHaveCount(0);
  await expect(settings).toContainText('公开链接与访问密钥请在聚合页创建');
  await settings.getByRole('button', { name: '取消' }).click();
  await expect(settings).toBeHidden();

  // 资源直链已停用：旧路径统一 404、不可缓存，不泄露资源是否存在。
  const resourcePublic = `/raw/${raw.slug}.txt`;
  const direct = await api.get(resourcePublic, { maxRedirects: 0 });
  expect(direct.status(), '资源直链应 404').toBe(404);
  expect(direct.headers()['cache-control']).toBe('no-store');
  expect((await direct.text()).trim()).toBe('Not Found');
}

async function expectAggregateKeyRequired(
  page: Page,
  aggregate: { id: number; slug: string },
): Promise<void> {
  const token = `R1-T-agg-${uniqueSuffix()}`;
  fixtures.secrets.push(token);
  // 4.6.0：聚合密钥在独立管理接口与面板创建；编辑保存不再提交 accessToken。
  const created = await api.post(`/api/v1/aggregates/${aggregate.id}/keys`, {
    data: { name: 'SEC 密钥', value: token },
  });
  expect(created.status(), await created.text()).toBe(201);
  const createdBody = (await created.json()) as { data: { key: { name: string } } };
  expect(createdBody.data.key.name).toBe('SEC 密钥');

  await gotoHash(page, '#/aggregates?kind=rules');
  await expect(page.getByTestId('page-aggregates')).toBeVisible();
  await page.getByTestId(`action-keys-${aggregate.id}`).click();
  const keysDialog = page.getByTestId('dialog-aggregate-keys');
  await expect(keysDialog).toBeVisible();
  await expect(keysDialog).toContainText('SEC 密钥');
  await expect(keysDialog).not.toContainText(token);
  await page.keyboard.press('Escape');

  const aggregatePublic = `/rules/proxy/${aggregate.slug}`;
  expect((await api.get(aggregatePublic)).status(), '启用密钥后公开链接必须鉴权').toBe(404);
  expect((await api.get(`${aggregatePublic}?token=${encodeURIComponent(token)}`)).status()).toBe(
    200,
  );
}

test('SEC-01 已存密钥不出现在 DOM / 属性 / aria / title', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await gotoHash(page, `#/r/${fixtures.ruleProxy.id}`);
  await expect(page.getByTestId('resource-editor-header')).toBeVisible();
  await page.getByTestId('action-more').click();
  await page.getByRole('menuitem', { name: '资源设置' }).click();
  await expect(page.getByTestId('dialog-resource-settings')).toBeVisible();
  await expect(page.getByTestId('field-access-token')).toHaveCount(0);
  await expect(page.getByTestId('field-public-address')).toHaveCount(0);
  await expectNoLeak(page, '资源设置弹窗');

  await page.keyboard.press('Escape');
  await gotoHash(page, '#/aggregates?kind=ai');
  await expect(page.getByTestId('page-aggregates')).toBeVisible();
  await page
    .getByTestId(`card-ai-${fixtures.aggAi.id}`)
    .getByRole('button', { name: /接入信息/ })
    .click();
  const gateway = page.getByRole('dialog').filter({ hasText: 'Base URL' });
  await expect(gateway).toBeVisible();
  await expect(gateway).toContainText('Base URL');
  await expectNoLeak(page, 'AI 聚合接入弹窗');

  await page.keyboard.press('Escape');
  await gotoHash(page, `#/r/${extraResourceId}`);
  await expect(page.getByTestId('page-ai-cluster-editor')).toBeVisible();
  await page.getByTestId('tab-basic').click();
  await expect(page.getByTestId('key-panel')).toBeVisible();
  await expectNoLeak(page, 'AI 集群编辑器的上游密钥面板');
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
  await expect(page.getByTestId('resource-editor-header')).toBeVisible();
  await gotoHash(page, '#/aggregates');
  await expect(page.getByTestId('page-aggregates')).toBeVisible();
  await gotoHash(page, '#/mcp');
  await expect(page.getByTestId('page-mcp')).toBeVisible();
  const combined = messages.join('\n');
  for (const secret of fixtures.secrets) {
    expect(combined, 'console 不应输出测试密钥').not.toContain(secret);
  }
});

test('SEC-04 聚合轮换后旧 token 立即失效', async ({ page }) => {
  await loginApi(page.request);
  const current = await api.get(`/api/v1/aggregates/${fixtures.aggRules.id}`);
  const payload = (await current.json()) as {
    data: { revision: number; name: string; config: unknown };
  };
  const newToken = `R1-T-rotated-${uniqueSuffix()}`;
  fixtures.secrets.push(newToken);
  const updated = await api.put(`/api/v1/aggregates/${fixtures.aggRules.id}`, {
    headers: { 'If-Match': `"rev-${payload.data.revision}"` },
    data: { name: payload.data.name, config: payload.data.config, accessToken: newToken },
  });
  expect(updated.status(), await updated.text()).toBe(200);

  const publicPath = `/rules/proxy/${fixtures.aggRules.slug}`;
  const oldAccess = await api.get(
    `${publicPath}?token=${encodeURIComponent(fixtures.aggRules.accessToken)}`,
  );
  expect(oldAccess.status(), '旧 token 应失效').toBe(404);
  const newAccess = await api.get(`${publicPath}?token=${encodeURIComponent(newToken)}`);
  expect(newAccess.status(), '新 token 应可访问').toBe(200);
});

test('SEC-05 资源不再提供复制公开/受保护链接入口', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await gotoHash(page, `#/r/${fixtures.ruleProxy.id}`);
  await expect(page.getByTestId('resource-editor-header')).toBeVisible();
  await expect(page.getByTestId('action-copy-public-link')).toHaveCount(0);
  await page.getByTestId('action-more').click();
  await page.getByRole('menuitem', { name: '资源设置' }).click();
  const dialog = page.getByTestId('dialog-resource-settings');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: '复制受保护链接' })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: '复制公开地址' })).toHaveCount(0);
  await expect(dialog.getByTestId('action-copy-public-address')).toHaveCount(0);
  await expectNoLeak(page, '资源设置弹窗');
});

test('SEC-06 AI 聚合默认掩码且关闭即清空', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await gotoHash(page, '#/aggregates?kind=ai');
  await expect(page.getByTestId('page-aggregates')).toBeVisible();
  await page
    .getByTestId(`card-ai-${fixtures.aggAi.id}`)
    .getByRole('button', { name: /接入信息/ })
    .click();
  const gateway = page.getByRole('dialog').filter({ hasText: 'Base URL' });
  await expect(gateway).toBeVisible();
  await expect(gateway).not.toContainText(fixtures.aggAi.accessToken);
  await expectNoLeak(page, 'AI 聚合接入弹窗');
  await page.keyboard.press('Escape');
  await expect(gateway).toBeHidden();
  await expectNoLeak(page, '关闭 AI 聚合接入弹窗后');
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
  expect(oneTime, 'Token 统一为 sk- 格式').toMatch(/^sk-[A-Za-z0-9]{48}$/);
  expect(oneTime.startsWith('sk-')).toBe(true);
  expect(oneTime.length).toBe(51);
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
  const serverResponse = await api.post(`${BASE_PATH}/api/v1/mcp/servers`, {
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
  const serverId = ((await serverResponse.json()) as { data: { server: { id: number } } }).data
    .server.id;
  try {
    const tokenResponse = await api.post(`${BASE_PATH}/api/v1/mcp/servers/${serverId}/tokens`, {
      data: { name: `${PREFIX}唯一个Token`, profile: 'readonly' },
    });
    expect(tokenResponse.status(), await tokenResponse.text()).toBe(201);

    await page.setViewportSize({ width: 1440, height: 900 });
    await loginApi(page.request);
    await gotoHash(page, '#/mcp');
    await expect(page.getByTestId('page-mcp')).toBeVisible();
    const card = page.getByTestId(`mcp-server-card-${serverId}`);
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
    const removed = await api.delete(`${BASE_PATH}/api/v1/mcp/servers/${serverId}`);
    expect([200, 204, 404]).toContain(removed.status());
  }
});

test('SEC-10 管理端地址与页面无 token 参数', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  for (const route of [
    `#/r/${fixtures.ruleProxy.id}`,
    '#/aggregates',
    '#/aggregates?kind=mcp',
    '#/monitor/hosts',
    '#/settings?section=appearance',
  ]) {
    await gotoHash(page, route);
    await expect(page.getByTestId(/^page-/).first()).toBeVisible();
    const href = await page.evaluate(() => location.href);
    expect(href, '管理端 URL 不应包含 token').not.toMatch(/[?&](token|access_token)=/i);
    await expectNoLeak(page, `路由 ${route}`);
  }
});

test('SEC-11 资源发布控件移除；聚合访问密钥仍按 D-1 校验', async ({ page }) => {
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
    await expectResourcePublishRemoved(page, raw);
    await expectAggregateKeyRequired(page, aggregate);
  } finally {
    const removedAgg = await deleteEntity(api, `${BASE_PATH}/api/v1/aggregates/${aggregate.id}`);
    expect([200, 204, 404]).toContain(removedAgg.status);
    const removedRaw = await deleteEntity(api, `${BASE_PATH}/api/v1/resources/${raw.id}`);
    expect([200, 204, 404]).toContain(removedRaw.status);
  }
});

function aggregateCard(page: Page, aggregate: { id: number }) {
  return page.getByTestId(`card-rules-${aggregate.id}`);
}

function trackAggregateListRequests(page: Page): { urls: string[]; stop: () => void } {
  const urls: string[] = [];
  const listener = (request: Request): void => {
    if (request.method() !== 'GET') return;
    const url = new URL(request.url());
    if (url.pathname === '/api/v1/aggregates') urls.push(request.url());
  };
  page.on('request', listener);
  return { urls, stop: () => page.off('request', listener) };
}

/** 断言卡片与访问密钥面板都识别“已存密钥”，不依赖 secretVault 是否仍有值。 */
async function expectAggregateStoredState(page: Page, aggregate: { id: number }): Promise<void> {
  const card = aggregateCard(page, aggregate);
  await expect(card).toContainText('受保护');
  await card.getByTestId(`action-keys-${aggregate.id}`).click();
  const dialog = page.getByTestId('dialog-aggregate-keys');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('默认密钥');
  await expect(dialog.getByRole('button', { name: '轮换密钥「默认密钥」' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
}

async function openKeysDialog(page: Page, aggregate: { id: number }) {
  await page.getByTestId(`action-keys-${aggregate.id}`).click();
  const dialog = page.getByTestId('dialog-aggregate-keys');
  await expect(dialog).toBeVisible();
  return dialog;
}

/** SEC-12 前置：新建带既有密钥的非 profile 聚合，并断言其公开链接必须鉴权。 */
async function createProtectedAggregate(existingToken: string): Promise<{
  aggregate: Awaited<ReturnType<typeof createAggregate>>;
  publicPath: string;
}> {
  const postfix = uniqueSuffix();
  const aggregate = await createAggregate(api, {
    name: `${PREFIX}已有密钥聚合-${postfix}`,
    slug: `${PREFIX.toLowerCase()}existing-agg-${postfix}`,
    kind: 'rules',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    ruleIds: [fixtures.ruleProxy.id],
    accessToken: existingToken,
    enabled: true,
  });
  const publicPath = `/rules/proxy/${aggregate.slug}`;
  expect([401, 403, 404], '已有密钥的聚合公开链接必须鉴权').toContain(
    (await api.get(publicPath)).status(),
  );
  expect((await api.get(`${publicPath}?token=${encodeURIComponent(existingToken)}`)).status()).toBe(
    200,
  );
  return { aggregate, publicPath };
}

/** SEC-12 后置：轮换首枚普通密钥，登记新 secret，并断言旧 token 失效、新 secret 生效。 */
async function rotateFirstKeyAndAssert(
  aggregateId: number,
  publicPath: string,
  existingToken: string,
): Promise<void> {
  // 4.33.1 起新建聚合首枚密钥写普通行（isLegacy=false），不再复用旧令牌迁移语义
  const keys = (await (await api.get(`/api/v1/aggregates/${aggregateId}/keys`)).json()) as {
    data: Array<{ id: number; isLegacy: boolean }>;
  };
  const initial = keys.data.find((item) => !item.isLegacy);
  expect(initial?.id, '创建时提交的 accessToken 应写为首枚普通密钥').toBeGreaterThan(0);
  expect(
    keys.data.some((item) => item.isLegacy),
    '新建聚合不应产生旧密钥',
  ).toBe(false);
  const keyId = initial?.id;
  const rotated = await api.post(`/api/v1/aggregates/${aggregateId}/keys/${keyId}/rotate`, {
    data: {},
  });
  expect(rotated.status(), await rotated.text()).toBe(200);
  const newSecret = ((await rotated.json()) as { data: { secret: string } }).data.secret;
  // 拿到新 secret 立即登记（与原顺序一致），保证后续断言失败时清理仍能覆盖。
  fixtures.secrets.push(newSecret);
  expect([401, 403, 404], '轮换后旧 token 应失效').toContain(
    (await api.get(`${publicPath}?token=${encodeURIComponent(existingToken)}`)).status(),
  );
  expect((await api.get(`${publicPath}?token=${encodeURIComponent(newSecret)}`)).status()).toBe(
    200,
  );
}

test('SEC-12 非 profile 聚合已有密钥可被识别，轮换后链接同步', async ({ page }) => {
  const existingToken = `R1-T-agg-existing-${uniqueSuffix()}`;
  fixtures.secrets.push(existingToken);
  const { aggregate, publicPath } = await createProtectedAggregate(existingToken);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginApi(page.request);
    await gotoHash(page, '#/aggregates?kind=rules');
    await expect(page.getByTestId('page-aggregates')).toBeVisible();
    const card = aggregateCard(page, aggregate);
    await expect(card).toContainText('受保护');
    const dialog = await openKeysDialog(page, aggregate);
    await expect(dialog).toContainText('默认密钥');
    await expect(dialog).not.toContainText(existingToken);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expectNoLeak(page, '已有密钥聚合');

    await rotateFirstKeyAndAssert(aggregate.id, publicPath, existingToken);
  } finally {
    const removedAgg = await deleteEntity(api, `${BASE_PATH}/api/v1/aggregates/${aggregate.id}`);
    expect([200, 204, 404]).toContain(removedAgg.status);
  }
});

test('SEC-12b 删除最后一枚密钥：普通聚合恢复匿名、卡片不再受保护', async ({ page }) => {
  const postfix = uniqueSuffix();
  const token = `R1-T-agg-clear-${postfix}`;
  fixtures.secrets.push(token);
  const aggregate = await createAggregate(api, {
    name: `${PREFIX}清除密钥聚合-${postfix}`,
    slug: `${PREFIX.toLowerCase()}clear-agg-${postfix}`,
    kind: 'rules',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    ruleIds: [fixtures.ruleProxy.id],
    accessToken: token,
    enabled: true,
  });
  const publicPath = `/rules/proxy/${aggregate.slug}`;
  try {
    const keys = (await (await api.get(`/api/v1/aggregates/${aggregate.id}/keys`)).json()) as {
      data: Array<{ id: number }>;
    };
    expect(keys.data.length).toBe(1);
    const removedKey = await api.delete(
      `/api/v1/aggregates/${aggregate.id}/keys/${keys.data[0].id}`,
    );
    expect([200, 204]).toContain(removedKey.status());
    expect((await api.get(publicPath)).status(), '删除最后一枚后匿名可读').toBe(200);
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginApi(page.request);
    await gotoHash(page, '#/aggregates?kind=rules');
    await expect(page.getByTestId('page-aggregates')).toBeVisible();
    await expect(aggregateCard(page, aggregate)).not.toContainText('受保护');
    await expectNoLeak(page, '删除密钥后');
  } finally {
    const removedAgg = await deleteEntity(api, `${BASE_PATH}/api/v1/aggregates/${aggregate.id}`);
    expect([200, 204, 404]).toContain(removedAgg.status);
  }
});

test('SEC-13 受保护聚合路由往返/刷新后仍识别已存密钥（N4-f）', async ({ page }) => {
  const postfix = uniqueSuffix();
  const token = `R1-T-agg-roundtrip-${postfix}`;
  fixtures.secrets.push(token);
  const aggregate = await createAggregate(api, {
    name: `${PREFIX}往返聚合-${postfix}`,
    slug: `${PREFIX.toLowerCase()}roundtrip-agg-${postfix}`,
    kind: 'rules',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    ruleIds: [fixtures.ruleProxy.id],
    accessToken: token,
    enabled: true,
  });
  // 统计列表请求次数：15s 内切走再返回应命中 Query 缓存，而不是重新取数。
  const tracker = trackAggregateListRequests(page);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginApi(page.request);
    await gotoHash(page, '#/aggregates?kind=rules');
    await expect(page.getByTestId('page-aggregates')).toBeVisible();
    await expectAggregateStoredState(page, aggregate);
    expect(tracker.urls.length, '初次加载应请求聚合列表').toBeGreaterThan(0);
    const initialRequests = tracker.urls.length;

    // SPA 切到资源页会清空页面级密钥缓存；服务端筛选后主导航「聚合」指向
    // `#/aggregates`（kind=all），与当前 `#/aggregates?kind=rules` 是不同查询键。
    // 通过浏览器后退（SPA history back）返回同一查询键，15 秒内应命中 Query 缓存。
    const nav = page.locator('nav[aria-label="主导航"]');
    await nav.getByRole('link', { name: /资源/ }).click();
    await expect(page.getByTestId('page-resources')).toBeVisible();
    await page.goBack();
    await expect(page.getByTestId('page-aggregates')).toBeVisible();
    expect(page.url(), '后退应回到同一聚合查询').toContain('#/aggregates?kind=rules');
    // 缓存对象里有非敏感布尔，vault 清空后仍应显示开关开、已存态与轮换/清除入口。
    await expectAggregateStoredState(page, aggregate);
    await page.waitForTimeout(400);
    expect(tracker.urls.length, '15 秒内返回聚合页应命中 Query 缓存，不应重新请求列表').toBe(
      initialRequests,
    );
    await expectNoLeak(page, '路由往返后的聚合列表');

    // 硬刷新：vault 与 Query 缓存都会重建，重新请求列表后仍识别受保护。
    await page.reload();
    await expect(page.getByTestId('page-aggregates')).toBeVisible();
    await expectAggregateStoredState(page, aggregate);
    expect(tracker.urls.length, '硬刷新应重新请求聚合列表').toBeGreaterThan(initialRequests);
    await page.waitForTimeout(400);
    await expectNoLeak(page, '刷新后的聚合页');
  } finally {
    tracker.stop();
    const removedAgg = await deleteEntity(api, `${BASE_PATH}/api/v1/aggregates/${aggregate.id}`);
    expect([200, 204, 404]).toContain(removedAgg.status);
  }
});
