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
      allowPrivate: true,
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
  await gotoHash(page, '#/aggregates?kind=rules');
  await expect(page.getByTestId('page-aggregates')).toBeVisible();
  await page.getByTestId(`action-edit-${aggregate.id}`).click();
  const dialog = page.getByTestId('dialog-aggregate');
  await expect(dialog).toBeVisible();
  const aggToggle = dialog.getByRole('switch', { name: '启用访问密钥' });
  await expect(aggToggle).not.toBeChecked();
  await aggToggle.click();

  // 打开开关即自动生成密钥；清空后仍按 D-1 阻止保存（无已存、无新密钥）。
  const tokenInput = dialog.locator('input[type="password"]');
  await expect(tokenInput).toHaveValue(/^sk-[A-Za-z0-9]{48}$/);
  await tokenInput.fill('');
  await dialog.getByRole('button', { name: '保存并发布' }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('访问密钥已开启，请填写密钥或关闭开关')).toBeVisible();
  const aggregatePublic = `/rules/proxy/${aggregate.slug}`;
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

function aggregateEditor(page: Page) {
  return page.getByTestId('dialog-aggregate');
}

function trackAggregateListRequests(page: Page): { urls: string[]; stop: () => void } {
  const urls: string[] = [];
  const listener = (request: Request): void => {
    if (request.method() === 'GET' && request.url().includes('/api/v1/aggregates')) {
      urls.push(request.url());
    }
  };
  page.on('request', listener);
  return { urls, stop: () => page.off('request', listener) };
}

/** 断言卡片与编辑器都识别“已存密钥”，不依赖 secretVault 是否仍有值。 */
async function expectAggregateStoredState(page: Page, aggregate: { id: number }): Promise<void> {
  const card = aggregateCard(page, aggregate);
  await expect(card).toContainText('受保护');
  await card.getByTestId(`action-edit-${aggregate.id}`).click();
  const dialog = aggregateEditor(page);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('switch', { name: '启用访问密钥' })).toBeChecked();
  await expect(dialog).toContainText('已保存的访问密钥');
  await expect(dialog.getByRole('button', { name: '轮换', exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '清除', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
}

async function expectExistingAggregateTokenVisible(
  page: Page,
  aggregate: { id: number },
): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await gotoHash(page, '#/aggregates?kind=rules');
  await expect(page.getByTestId('page-aggregates')).toBeVisible();
  const card = aggregateCard(page, aggregate);
  // N4：后端只有 profile 下发 stats.hasAccessToken，卡片仍须识别 vault 中的密钥。
  await expect(card).toContainText('受保护');
  await expectNoLeak(page, '聚合列表');

  await card.getByTestId(`action-edit-${aggregate.id}`).click();
  const dialog = aggregateEditor(page);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('switch', { name: '启用访问密钥' })).toBeChecked();
  await expect(dialog).toContainText('已保存的访问密钥');
  await expect(dialog.getByLabel('访问密钥已设置，已隐藏')).toBeVisible();
  await expect(dialog.getByRole('button', { name: '轮换', exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '清除', exact: true })).toBeVisible();
  await expectNoLeak(page, '已有密钥聚合编辑器');
}

async function expectBlankTokenBlockedThenRotate(
  page: Page,
  aggregate: { id: number },
  publicPath: string,
  existingToken: string,
  rotatedToken: string,
): Promise<void> {
  const card = aggregateCard(page, aggregate);
  const dialog = aggregateEditor(page);
  // N1 浏览器腿：已有密钥 + 纯空白新密钥 → 阻止保存，旧 token 仍有效。
  await dialog.getByRole('button', { name: '轮换', exact: true }).click();
  const rotateConfirm = page.getByRole('alertdialog');
  await expect(rotateConfirm).toContainText('轮换访问密钥？');
  await rotateConfirm.getByRole('button', { name: '轮换密钥' }).click();
  await expect(rotateConfirm).toBeHidden();
  await dialog.locator('input[type="password"]').fill('      ');
  await dialog.getByRole('button', { name: '保存并发布' }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('访问密钥已开启，请填写密钥或关闭开关')).toBeVisible();
  expect((await api.get(publicPath)).status(), '空白新密钥不应清除旧 token').not.toBe(200);
  expect(
    (await api.get(`${publicPath}?token=${encodeURIComponent(existingToken)}`)).status(),
    '保存失败后旧 token 必须仍有效',
  ).toBe(200);

  // 轮换为新密钥：旧 token 失效，新 token 可用。
  await dialog.locator('input[type="password"]').fill(rotatedToken);
  await dialog.getByRole('button', { name: '保存并发布' }).click();
  await expect(dialog).toBeHidden();
  expect([401, 403, 404], '轮换后旧 token 应失效').toContain(
    (await api.get(`${publicPath}?token=${encodeURIComponent(existingToken)}`)).status(),
  );
  expect((await api.get(`${publicPath}?token=${encodeURIComponent(rotatedToken)}`)).status()).toBe(
    200,
  );
  await expect(card).toContainText('受保护');
  await expectNoLeak(page, '轮换保存后');
}

async function expectClearTokenRestoresPublic(
  page: Page,
  aggregate: { id: number },
  publicPath: string,
): Promise<void> {
  const card = aggregateCard(page, aggregate);
  const dialog = aggregateEditor(page);
  // 清除密钥：公开链接恢复无密钥访问，卡片不再显示受保护（vault 旧值已删除）。
  await card.getByTestId(`action-edit-${aggregate.id}`).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('switch', { name: '启用访问密钥' })).toBeChecked();
  await dialog.getByRole('button', { name: '清除', exact: true }).click();
  const clearConfirm = page.getByRole('alertdialog');
  await expect(clearConfirm).toContainText('清除访问密钥？');
  await clearConfirm.getByRole('button', { name: '清除密钥' }).click();
  await expect(clearConfirm).toBeHidden();
  await expect(dialog).toContainText('保存后清除访问密钥');
  await dialog.getByRole('button', { name: '保存并发布' }).click();
  await expect(dialog).toBeHidden();
  expect((await api.get(publicPath)).status(), '清除后公开链接不再鉴权').toBe(200);
  await expect(card).not.toContainText('受保护');
  await expectNoLeak(page, '清除密钥后');
}

test('SEC-12 非 profile 聚合已有密钥可被识别，轮换/清除后状态与链接同步', async ({ page }) => {
  const postfix = uniqueSuffix();
  const existingToken = `R1-T-agg-existing-${postfix}`;
  const rotatedToken = `R1-T-agg-rotated-${postfix}`;
  fixtures.secrets.push(existingToken, rotatedToken);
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
  try {
    // 后端确实已保护：无 token 拒绝，旧 token 可访问。
    expect([401, 403, 404], '已有密钥的聚合公开链接必须鉴权').toContain(
      (await api.get(publicPath)).status(),
    );
    expect(
      (await api.get(`${publicPath}?token=${encodeURIComponent(existingToken)}`)).status(),
    ).toBe(200);

    await expectExistingAggregateTokenVisible(page, aggregate);
    await expectBlankTokenBlockedThenRotate(
      page,
      aggregate,
      publicPath,
      existingToken,
      rotatedToken,
    );
    await expectClearTokenRestoresPublic(page, aggregate, publicPath);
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

    // SPA 切到资源页会触发 RouteEffects 清空 secretVault；15s 内返回聚合页命中缓存。
    const nav = page.locator('nav[aria-label="主导航"]');
    await nav.getByRole('link', { name: /资源/ }).click();
    await expect(page.getByTestId('page-resources')).toBeVisible();
    await nav.getByRole('link', { name: /聚合/ }).click();
    await expect(page.getByTestId('page-aggregates')).toBeVisible();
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
