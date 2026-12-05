import {
  e2eApiContext,
  expect,
  test,
  type APIRequestContext,
  type Page,
} from '../helpers/playwright';
import {
  BASE_PATH,
  expectNoFixtureResidue,
  gotoHash,
  loginApi,
  uniqueSuffix,
} from '../helpers/e2e-helpers';

/*
 * R6 MCP 治理（2.5.0，历史版本）e2e：只创建临时外部 MCP 服务器，
 * 工具/Token/检查/试调用全部用 page.route mock，不依赖不可达上游、不真实外发。
 * 覆盖：外部 Token 工具范围 payload、非只读试调用二次确认与结果 XSS、检查 diff 反馈。
 */

const PREFIX = `E2E-MCP-GOV-${uniqueSuffix()}`;
const SERVER_NAME = `${PREFIX} 服务`;
const SERVER_SLUG = `mcp-gov-${uniqueSuffix()}`;
const EMPTY_PAGINATION = { page: 1, pageSize: 200, total: 0, totalPages: 1, hasMore: false };

let api: APIRequestContext;
let serverId = 0;

function tool(overrides: Record<string, unknown>) {
  return {
    name: '',
    title: '',
    label: '',
    description: '',
    category: 'other',
    permission: 'read',
    risk: 'low',
    riskKind: 'read',
    riskNotes: '',
    scopes: [],
    mcpExposed: true,
    defaultEnabled: true,
    enabled: true,
    available: true,
    dependencyAvailable: true,
    unavailableReason: '',
    lastUsedAt: '',
    settingsHash: '',
    ...overrides,
  };
}

const TOOLS = [
  tool({ name: 'get_user', annotations: { readOnlyHint: true } }),
  tool({ name: 'list_items', annotations: { readOnlyHint: true } }),
  tool({ name: 'write_item', annotations: { readOnlyHint: false } }),
  tool({ name: 'disabled_tool', enabled: false, annotations: { readOnlyHint: true } }),
];

async function mockToolsApi(page: Page) {
  await page.route(/\/deck\/api\/v1\/mcp\/servers\/[^/]+\/tools(\?.*)?$/, async (route) => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: { tools: TOOLS, server: { enabled: true } } }),
    });
  });
}

async function mockTokenApi(page: Page, created: Record<string, unknown>[]) {
  await page.route(/\/deck\/api\/v1\/mcp\/servers\/[^/]+\/tokens(\?.*)?$/, async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [],
          pagination: EMPTY_PAGINATION,
          meta: {
            summary: { active: 0, expired: 0, revoked: 0 },
            endpointType: 'resource',
            endpointId: serverId,
            profiles: [],
          },
        }),
      });
      return;
    }
    if (route.request().method() !== 'POST') {
      await route.continue();
      return;
    }
    created.push(route.request().postDataJSON() as Record<string, unknown>);
    await route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({
        data: {
          plaintext: 'E2E-MCP-GOV-mock-token',
          item: { id: 999, name: 'E2E 范围 Token' },
        },
      }),
    });
  });
}

async function mockLegacyEmptyScopeTokenApi(page: Page): Promise<string[]> {
  const writes: string[] = [];
  await page.route(/\/deck\/api\/v1\/mcp\/servers\/[^/]+\/tokens(\?.*)?$/, async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [
            {
              id: 1001,
              name: 'E2E 旧范围 Token',
              tokenPrefix: 'e2eold',
              profile: '',
              endpointType: 'resource',
              endpointId: serverId,
              status: 'active',
              createdAt: '2026-01-01T00:00:00.000Z',
              permanent: true,
              toolScope: [],
            },
          ],
          pagination: { ...EMPTY_PAGINATION, total: 1 },
          meta: {
            summary: { active: 1, expired: 0, revoked: 0 },
            endpointType: 'resource',
            endpointId: serverId,
            profiles: [],
          },
        }),
      });
      return;
    }
    writes.push(route.request().method());
    await route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({
        error: {
          code: 'internal_error',
          message: 'unexpected write',
          fieldErrors: [],
          requestId: 'r1-e2e',
        },
      }),
    });
  });
  return writes;
}

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
  const response = await api.post(`${BASE_PATH}/api/v1/mcp/servers`, {
    data: {
      name: SERVER_NAME,
      slug: SERVER_SLUG,
      transport: 'http',
      url: 'http://127.0.0.1:9/mcp',
      allowPrivate: true,
      directEnabled: true,
      timeout: 2,
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  const payload = (await response.json()) as { data: { server: { id: number } } };
  serverId = payload.data.server.id;
});

test.afterAll(async () => {
  if (api) {
    if (serverId) await api.delete(`${BASE_PATH}/api/v1/mcp/servers/${serverId}`);
    await expectNoFixtureResidue(api, PREFIX);
    await api.dispose();
  }
});

test('外部 Token：无 Profile 控件，自定义 2 个工具提交 toolScope 且不含 profile', async ({
  page,
}) => {
  await loginApi(page.request);
  await mockToolsApi(page);
  const created: Record<string, unknown>[] = [];
  await mockTokenApi(page, created);

  await gotoHash(page, '#/mcp');
  const card = page.getByTestId(`mcp-server-card-${serverId}`);
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: 'Token', exact: true }).click();

  const tokenDialog = page.getByTestId('dialog-mcp-token');
  await expect(tokenDialog).toBeVisible();
  await tokenDialog.getByRole('button', { name: '新建 Token' }).click();

  const createDialog = page.getByTestId('dialog-mcp-token-create');
  await expect(createDialog).toBeVisible();
  await expect(
    createDialog.getByText('外部端点不使用 Profile：Token 可调用的工具由「工具范围」决定。'),
  ).toBeVisible();
  await expect(createDialog.locator('input[name="mcp-token-profile"]')).toHaveCount(0);
  await expect(createDialog.locator('[aria-label="Token Profile"]')).toHaveCount(0);

  const allRadio = createDialog.locator('input[name="mcp-token-scope"][value="all"]');
  const customRadio = createDialog.locator('input[name="mcp-token-scope"][value="custom"]');
  await expect(allRadio).toBeChecked();

  await customRadio.check();
  await createDialog.getByRole('checkbox', { name: '选择工具 get_user' }).check();
  await createDialog.getByRole('checkbox', { name: '选择工具 list_items' }).check();
  await createDialog.getByPlaceholder('例如：Claude Code').fill('E2E 范围 Token');
  await createDialog.getByRole('button', { name: '创建 Token' }).click();

  await expect.poll(() => created.length).toBe(1);
  expect(created[0].toolScope).toEqual(['get_user', 'list_items']);
  expect(Object.prototype.hasOwnProperty.call(created[0], 'profile')).toBe(false);
  await expect(tokenDialog.getByRole('textbox', { name: 'E2E 范围 Token 的新 Token' })).toHaveValue(
    'E2E-MCP-GOV-mock-token',
  );
});

test('非只读试调用：确认前 0 次请求，确认后 1 次；结果 HTML 仅作文本渲染', async ({ page }) => {
  await loginApi(page.request);
  await mockToolsApi(page);
  let calls = 0;
  const payloads: Record<string, unknown>[] = [];
  await page.route('**/deck/api/v1/mcp/servers/*/actions/test-call', async (route) => {
    calls += 1;
    payloads.push(route.request().postDataJSON() as Record<string, unknown>);
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        data: {
          ok: true,
          tool: { name: 'write_item', originalName: 'write_item' },
          durationMs: 5,
          result: {
            content: [
              {
                type: 'text',
                text: '<img src=x onerror="window.__xss=1"><script>window.__xss=2</script>',
              },
            ],
          },
          resultChars: 82,
          truncated: false,
        },
      }),
    });
  });

  await gotoHash(page, '#/mcp');
  const card = page.getByTestId(`mcp-server-card-${serverId}`);
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: '工具', exact: true }).click();

  const toolsDialog = page.getByTestId('dialog-mcp-tools');
  await expect(toolsDialog).toBeVisible();
  await toolsDialog.getByRole('button', { name: '试调用 write_item' }).click();

  const callDialog = page.getByTestId('dialog-mcp-test-call');
  await expect(callDialog).toBeVisible();
  await callDialog.getByRole('button', { name: '执行调用' }).click();

  await expect(page.getByText('确认执行写操作工具？')).toBeVisible();
  expect(calls, '确认前不得发起试调用请求').toBe(0);
  await page.getByRole('button', { name: '确认执行' }).click();

  await expect.poll(() => calls).toBe(1);
  expect(payloads[0].confirm).toBe(true);
  expect(payloads[0].tool).toBe('write_item');

  const resultPanel = page.getByTestId('test-call-result');
  await expect(resultPanel).toBeVisible();
  await expect(resultPanel.locator('pre[aria-label="调用结果"]')).toContainText('onerror');
  await expect(resultPanel.locator('pre[aria-label="调用结果"]')).toContainText('<script>');
  await expect(resultPanel.locator('img')).toHaveCount(0);
  await expect(resultPanel.locator('script')).toHaveCount(0);
  expect(await page.evaluate(() => (window as { __xss?: number }).__xss)).toBeUndefined();
});

test('旧 Token 空范围：展示全部启用与 Profile 不适用，无 Profile 列', async ({ page }) => {
  await loginApi(page.request);
  const writes = await mockLegacyEmptyScopeTokenApi(page);

  await gotoHash(page, '#/mcp');
  const card = page.getByTestId(`mcp-server-card-${serverId}`);
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: 'Token', exact: true }).click();

  const tokenDialog = page.getByTestId('dialog-mcp-token');
  await expect(tokenDialog).toBeVisible();
  // 桌面表格与移动卡片列表同时在 DOM 中（移动列表 lg:hidden），文本断言限定到表格，
  // 避免同一单元格文本在隐藏的移动卡片里重复命中。
  const tokenTable = tokenDialog.getByRole('table');
  await expect(tokenTable.getByText('E2E 旧范围 Token', { exact: true })).toBeVisible();

  await expect(tokenTable.getByText('全部启用', { exact: true })).toBeVisible();
  await expect(tokenTable.getByText('可调用全部启用的工具', { exact: true })).toBeVisible();
  await expect(
    tokenTable.getByText('该 Token 可调用全部启用的工具；Profile 不适用于外部端点。', {
      exact: true,
    }),
  ).toBeVisible();
  await expect(tokenDialog.getByText('只读 Token')).toHaveCount(0);

  await expect(tokenDialog.getByRole('columnheader', { name: 'Profile' })).toHaveCount(0);
  await expect(tokenDialog.getByRole('columnheader', { name: '工具范围' })).toBeVisible();
  expect(writes, '旧范围展示不得发起创建 Token 请求').toEqual([]);
});

test('手动检查 diff：卡片显示新增/删除，关闭后面板消失', async ({ page }) => {
  await loginApi(page.request);
  await page.route('**/deck/api/v1/mcp/servers/*/actions/check', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        data: {
          result: {
            status: 'on',
            toolCount: 3,
            diff: { added: ['get_user'], removed: ['old_tool'], toolCount: 3 },
          },
        },
      }),
    });
  });

  await gotoHash(page, '#/mcp');
  const card = page.getByTestId(`mcp-server-card-${serverId}`);
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: '检查', exact: true }).click();

  const panel = page.getByTestId(`check-feedback-resource:${serverId}`);
  await expect(panel).toBeVisible();
  await expect(panel.getByText('工具已更新')).toBeVisible();
  await expect(panel.getByText('新增 1 个工具，默认关闭')).toBeVisible();
  await expect(panel.getByText('删除 1 个工具，开关已清理')).toBeVisible();
  await expect(panel.getByText('get_user', { exact: true })).toBeVisible();
  await expect(panel.getByText('old_tool', { exact: true })).toBeVisible();
  await expect(panel.getByText('当前工具总数 3')).toBeVisible();

  await panel.getByRole('button', { name: '关闭检查结果' }).click();
  await expect(panel).toHaveCount(0);
});

test('「全部」资源列表包含 MCP 卡：内置 + 外部同栅格、同卡高、计数包含 MCP', async ({ page }) => {
  await loginApi(page.request);
  await gotoHash(page, '#/');
  await expect(page.getByTestId('page-resources')).toBeVisible();

  const grid = page.getByTestId('resources-grid');
  const builtinCard = grid.getByTestId('mcp-builtin-card');
  const externalCard = grid.getByTestId(`mcp-server-card-${serverId}`);
  await expect(builtinCard).toBeVisible();
  await expect(externalCard).toBeVisible();

  const fixedHeight = await page.evaluate(() =>
    Number.parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue('--sd-card-min-h') || '0',
    ),
  );
  const builtinBox = await builtinCard.boundingBox();
  const externalBox = await externalCard.boundingBox();
  expect(builtinBox, '内置 MCP 卡可量测').toBeTruthy();
  expect(externalBox, '外部 MCP 卡可量测').toBeTruthy();
  expect(Math.abs((builtinBox?.height ?? 0) - (externalBox?.height ?? 0))).toBeLessThanOrEqual(1);
  expect(Math.abs((builtinBox?.width ?? 0) - (externalBox?.width ?? 0))).toBeLessThanOrEqual(1);
  expect(builtinBox?.height ?? 0, '与资源卡同最小高').toBeGreaterThanOrEqual(fixedHeight - 1);

  // 计数与结果数包含 MCP；页头不再显示摘要胶囊。
  await expect(page.locator('button:has([data-testid="filter-all"])')).toContainText(/全部\d+/);
  await expect(page.locator('button:has([data-testid="filter-mcp"])')).toContainText(/MCP\d+/);
  await expect(page.getByText(/\d+ 个结果/)).toBeVisible();
  await expect(page.locator('.sd-scene-pill')).toHaveCount(0);
});
