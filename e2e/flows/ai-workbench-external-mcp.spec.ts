import type { Page } from '@playwright/test';
import { expect, test } from '../helpers/playwright';
import { gotoHash, loginApi, themeInitScript } from '../helpers/e2e-helpers';
import {
  EXTERNAL_TIMELINE_CONVERSATION_ID,
  EXTERNAL_TIMELINE_RUN_ID,
  EXTERNAL_TOOLS_LONG_DESCRIPTION,
  externalRoleFixture,
  externalTimelineConversationOptions,
  externalToolsFixture,
  installConversationRoutes,
  installExternalToolsRoutes,
  installToolCallsRoutes,
  uninstallConversationRoutes,
  uninstallExternalToolsRoutes,
  uninstallToolCallsRoutes,
  type ExternalToolItemFixture,
  type ExternalToolsDataFixture,
  type ExternalToolsRouteHandle,
  type ExternalToolsRouteOptions,
} from '../helpers/ai-workbench-fixtures';

/*
 * AI 工作台 Phase 4 批 7 前端受控 e2e（01 AC-13…AC-17 / 02-ui §8.2）：
 * - 设置页外部 MCP 工具面板（四态/9 原因/保存/预取/100 上限/失败矩阵/守卫/分页/切换角色）；
 * - 运行时间线外部 MCP 来源徽标、安全摘要、3 个新失败码与 source 缺失过渡行；
 * - 全部由 page.route 桩响应，不真实外连、不写库、不产生持久数据。
 */

const PANEL_PATH = '#/settings?section=ai-workbench&panel=external-mcp';

function server101(): ExternalToolsDataFixture['servers'] {
  return [
    {
      serverId: 101,
      name: '主服务器',
      transport: 'http',
      enabled: true,
      cacheState: 'ready',
    },
  ];
}

function makeItem(
  toolName: string,
  overrides: Partial<ExternalToolItemFixture> = {},
): ExternalToolItemFixture {
  const title = overrides.title ?? `工具 ${toolName}`;
  return {
    serverId: 101,
    toolName,
    workbenchName: `ext_101_${toolName}`,
    title,
    description: '',
    granted: false,
    available: true,
    unavailableReason: null,
    ...overrides,
  };
}

function pageData(
  items: ExternalToolItemFixture[],
  nextCursor: string | null,
  overrides: Partial<ExternalToolsDataFixture> = {},
): ExternalToolsDataFixture {
  return externalToolsFixture({
    servers: server101(),
    items,
    nextCursor,
    truncatedServers: false,
    ...overrides,
  });
}

function jsonData(data: ExternalToolsDataFixture): { json: unknown } {
  return { json: { data } };
}

async function openExternalPanel(
  page: Page,
  options: ExternalToolsRouteOptions = {},
): Promise<ExternalToolsRouteHandle> {
  await loginApi(page.request);
  const handle = await installExternalToolsRoutes(page, options);
  await gotoHash(page, PANEL_PATH);
  await expect(page.getByTestId('external-mcp-panel')).toBeVisible({ timeout: 15_000 });
  return handle;
}

async function rowByTitle(page: Page, title: string) {
  return page.locator('[data-testid="external-tool-row"]').filter({ hasText: title });
}

function checkboxByTitle(page: Page, title: string) {
  return page.getByRole('checkbox', { name: `授权 ${title}`, exact: true });
}

const EXTERNAL_REASONS = [
  ['agent_disabled', '角色停用'],
  ['server_disabled', '服务器停用'],
  ['transport_unsupported', '传输方式不支持'],
  ['tool_disabled', '工具未启用'],
  ['destructive', '声明可能破坏数据'],
  ['readonly_missing', '未声明只读'],
  ['schema_invalid', '入参结构不支持'],
  ['name_invalid', '工具名称无法映射'],
  ['name_conflict', '工作台工具名冲突'],
] as const;

function rateLimitedStub(): {
  status: number;
  headers: Record<string, string>;
  json: unknown;
} {
  return {
    status: 429,
    headers: { 'Retry-After': '30' },
    json: { error: { code: 'rate_limited', message: '请求过于频繁' } },
  };
}

async function assertHtmlRowAndReasons(page: Page): Promise<void> {
  const htmlRow = await rowByTitle(page, '<b>读取状态</b>');
  await expect(htmlRow).toBeVisible();
  expect(await htmlRow.locator('b, img, script, a').count()).toBe(0);
  await expect(htmlRow.getByText('上游只读')).toBeVisible();
  await expect(htmlRow.getByTestId('external-tool-description')).toContainText(
    '<a href="#">点我</a>',
  );
  const toggle = htmlRow.getByTestId('external-tool-desc-toggle');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const descId = await htmlRow.getByTestId('external-tool-description').getAttribute('id');
  expect(descId).toBeTruthy();
  await expect(toggle).toHaveAttribute('aria-controls', descId ?? '');
  for (const [, label] of EXTERNAL_REASONS) {
    const row = await rowByTitle(page, `不可授权原因：${label}`);
    await expect(row.getByTestId('external-tool-reason')).toHaveText(label);
    const checkbox = row.getByRole('checkbox');
    await expect(checkbox).toBeDisabled();
    const describedBy = await checkbox.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    await expect(row.locator(`#${describedBy}`)).toHaveText(label);
  }
}

function updatedPagesByGrants(
  pages: ExternalToolsDataFixture[],
  body: { agentId: number; grants: Array<{ serverId: number; toolName: string }> },
): ExternalToolsDataFixture[] {
  const selected = new Set(body.grants.map((grant) => `${grant.serverId}:${grant.toolName}`));
  return pages.map((page) => ({
    ...page,
    items: page.items.map((tool) => ({
      ...tool,
      granted: selected.has(`${tool.serverId}:${tool.toolName}`),
    })),
  }));
}

async function roleCountOf(
  handle: Awaited<ReturnType<typeof installExternalToolsRoutes>>,
): Promise<number> {
  return handle.requests.filter(
    (request) => request.method === 'GET' && request.url.pathname.endsWith('/roles'),
  ).length;
}

async function openPrefetchCase(
  page: Page,
  page1: ExternalToolsDataFixture,
  cursorStub: () => unknown,
): Promise<void> {
  await uninstallExternalToolsRoutes(page);
  await installExternalToolsRoutes(page, {
    list: (request) => {
      const cursor = request.url.searchParams.get('cursor');
      return cursor !== null ? cursorStub() : jsonData(page1);
    },
    grantsUpdate: () => ({
      status: 500,
      json: { error: { code: 'internal_error', message: '不应到达 PUT' } },
    }),
  });
  await page.reload();
  await expect(page.getByTestId('external-mcp-groups')).toBeVisible();
  await checkboxByTitle(page, '工具甲').check();
  await page.getByTestId('external-mcp-save').click();
}

async function assertDisabledOnlyNoList(page: Page): Promise<void> {
  await uninstallExternalToolsRoutes(page);
  let unexpectedListCalls = 0;
  await installExternalToolsRoutes(page, {
    roles: () => ({ json: { data: { roles: [externalRoleFixture(3, '停用角色', false)] } } }),
    list: () => {
      unexpectedListCalls += 1;
      return jsonData(pageData([], null));
    },
  });
  await page.reload();
  await expect(page.getByTestId('external-mcp-no-roles')).toHaveText('停用角色不可授权');
  await expect(page.locator('[data-testid="external-tool-row"]')).toHaveCount(0);
  expect(unexpectedListCalls).toBe(0);
}

function failureResponseOf(mode: string): Record<string, unknown> {
  if (mode === 'agent_disabled') {
    return {
      status: 422,
      json: { error: { code: 'agent_disabled', message: '角色已停用，请先启用后再授权' } },
    };
  }
  if (mode === 'not_eligible') {
    return {
      status: 422,
      json: { error: { code: 'external_tool_not_eligible', message: '所选外部工具不可授权' } },
    };
  }
  if (mode === 'not_found') {
    return { status: 404, json: { error: { code: 'not_found', message: '角色不存在' } } };
  }
  if (mode === '429') return rateLimitedStub();
  if (mode === 'abort') return { abort: true };
  return { json: { data: { agentId: 1, count: 1, added: 1, removed: 0 } } };
}

test('面板四态与 429（骨架/失败重试/429/空态）', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  let listCalls = 0;
  await loginApi(page.request);
  await installExternalToolsRoutes(page, {
    list: () => {
      listCalls += 1;
      if (listCalls === 1) {
        return {
          delayMs: 600,
          json: { data: pageData([makeItem('tool_a', { granted: true })], null) },
        };
      }
      if (listCalls === 2) {
        return { status: 500, json: { error: { code: 'internal_error', message: '服务异常' } } };
      }
      return jsonData(pageData([makeItem('tool_a', { granted: true })], null));
    },
  });
  await gotoHash(page, PANEL_PATH);
  await expect(page.getByTestId('external-mcp-loading')).toBeVisible();
  await expect(page.getByTestId('external-mcp-loading')).toContainText('加载中…');
  await expect(page.locator('[aria-busy="true"]')).not.toHaveCount(0);
  await expect(page.getByTestId('external-mcp-groups')).toBeVisible();
  // 500 → 429 → 成功 → 空态
  const handle = await installExternalToolsRoutes(page, {
    list: () => {
      listCalls += 1;
      if (listCalls === 2) {
        return { status: 500, json: { error: { code: 'internal_error', message: '服务异常' } } };
      }
      if (listCalls === 3) {
        return {
          status: 429,
          headers: { 'Retry-After': '30' },
          json: { error: { code: 'rate_limited', message: '请求过于频繁' } },
        };
      }
      return jsonData(pageData([makeItem('tool_a', { granted: true })], null));
    },
  });
  await page.reload();
  await expect(page.getByTestId('external-mcp-load-error')).toContainText('加载失败，请重试');
  await page.getByTestId('external-mcp-load-error').getByRole('button', { name: '重试' }).click();
  await expect(page.getByTestId('external-mcp-load-error')).toContainText(
    '加载过于频繁，请 30 秒后再试',
  );
  await page.getByTestId('external-mcp-load-error').getByRole('button', { name: '重试' }).click();
  await expect(page.getByTestId('external-mcp-groups')).toBeVisible();
  handle.setList(() => jsonData(pageData([], null, { servers: [] })));
  await page.reload();
  await expect(page.getByTestId('external-mcp-empty')).toBeVisible();
  await expect(page.getByTestId('external-mcp-empty')).toContainText(
    '尚未配置外部 MCP 服务器；请先到 MCP 页面添加并检查工具',
  );
  await expect(page.getByTestId('external-mcp-go-mcp')).toHaveAttribute('href', '#/mcp');
  await uninstallExternalToolsRoutes(page);
});

test('行字段与 a11y：纯文本、9 原因、徽标、折叠、无缓存与截断', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const items: ExternalToolItemFixture[] = [
    makeItem('get_status', {
      title: '<b>读取状态</b><img src=x onerror=alert(1)>',
      description: `${EXTERNAL_TOOLS_LONG_DESCRIPTION}<a href="#">点我</a>`,
      granted: true,
    }),
    ...EXTERNAL_REASONS.map(([reason, label]) =>
      makeItem(`blocked_${reason}`, {
        title: `不可授权原因：${label}`,
        workbenchName: null,
        available: false,
        unavailableReason: reason,
      }),
    ),
  ];
  await openExternalPanel(page, {
    list: () =>
      jsonData(
        pageData(items, 'cursor-2', {
          servers: [
            ...server101(),
            {
              serverId: 102,
              name: '停用 stdio 服务器',
              transport: 'stdio',
              enabled: false,
              cacheState: 'missing',
            },
          ],
          truncatedServers: true,
        }),
      ),
  });
  await expect(page.getByTestId('external-mcp-groups')).toBeVisible();
  await assertHtmlRowAndReasons(page);
  await expect(page.getByTestId('external-server-cache-note')).toContainText(
    '尚未发现工具；请到 MCP 页面检查刷新',
  );
  await page.getByTestId('external-mcp-panel').getByText('传输方式不支持').first().waitFor();
  await expect(page.getByTestId('external-mcp-truncated')).toContainText(
    '外部服务器数量超过 100 个，仅显示前 100 个；保存将仅保留已显示服务器的授权',
  );
  await expect(page.getByTestId('external-mcp-load-more')).toBeVisible();
  const text = await page.getByTestId('external-mcp-panel').innerText();
  expect(text).not.toContain('ext_101_get_status');
  expect(text).not.toContain('ext_101_blocked');
  await uninstallExternalToolsRoutes(page);
});

test('勾选 + 保存 + 幂等 + 焦点 + 列表不重置', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  let pages: ExternalToolsDataFixture[] = [
    pageData(
      [
        makeItem('tool_a', { title: '工具甲', granted: false }),
        makeItem('tool_b', { title: '工具乙', granted: true }),
      ],
      'cursor-2',
    ),
    pageData([makeItem('tool_c', { title: '工具丙', granted: false })], null),
  ];
  const handle = await openExternalPanel(page, {
    list: (request) =>
      jsonData(request.url.searchParams.get('cursor') === 'cursor-2' ? pages[1] : pages[0]),
    grantsUpdate: (request) => {
      const body = request.body as {
        agentId: number;
        grants: Array<{ serverId: number; toolName: string }>;
      };
      pages = updatedPagesByGrants(pages, body);
      return {
        json: { data: { agentId: body.agentId, count: body.grants.length, added: 1, removed: 0 } },
      };
    },
  });
  await expect(page.getByTestId('external-mcp-groups')).toBeVisible();
  await page.getByTestId('external-mcp-load-more').click();
  await expect(page.locator('[data-testid="external-tool-row"]')).toHaveCount(3);
  const rolesBefore = await roleCountOf(handle);
  await checkboxByTitle(page, '工具甲').check();
  await expect(page.getByTestId('external-mcp-save')).toBeEnabled();
  await page.getByTestId('external-mcp-save').click();
  await expect(page.getByTestId('external-mcp-save-status')).toHaveText('授权保存成功');
  await expect(page.getByTestId('external-mcp-save-status')).toBeFocused();
  await expect(page.getByTestId('external-mcp-save')).toBeDisabled();
  await expect(page.locator('[data-testid="external-tool-row"]')).toHaveCount(3);
  await expect(page.getByTestId('external-mcp-loading')).toHaveCount(0);
  const grants = handle.grantRequests();
  expect(grants).toHaveLength(1);
  const body = grants[0].body as Record<string, unknown>;
  expect(Object.keys(body).sort()).toEqual(['agentId', 'grants']);
  expect(body.agentId).toBe(1);
  expect(body.grants).toEqual([
    { serverId: 101, toolName: 'tool_a' },
    { serverId: 101, toolName: 'tool_b' },
  ]);
  expect(await roleCountOf(handle)).toBe(rolesBefore);
  await page.reload();
  await expect(page.getByTestId('external-mcp-groups')).toBeVisible();
  await expect(checkboxByTitle(page, '工具甲')).toBeChecked();
  await uninstallExternalToolsRoutes(page);
});

test('失效授权 granted=false 未勾选但可勾选保存', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const handle = await openExternalPanel(page, {
    list: () => jsonData(pageData([makeItem('tool_a', { title: '工具甲', granted: false })], null)),
  });
  await expect(page.getByTestId('external-mcp-groups')).toBeVisible();
  await expect(checkboxByTitle(page, '工具甲')).not.toBeChecked();
  await expect((await rowByTitle(page, '工具甲')).getByText('上游只读')).toBeVisible();
  await checkboxByTitle(page, '工具甲').check();
  await page.getByTestId('external-mcp-save').click();
  await expect(page.getByTestId('external-mcp-save-status')).toBeVisible();
  expect(handle.grantRequests()).toHaveLength(1);
  expect((handle.grantRequests()[0].body as { grants: unknown[] }).grants).toEqual([
    { serverId: 101, toolName: 'tool_a' },
  ]);
  await uninstallExternalToolsRoutes(page);
});

test('未加载页预取：合并两页授权并在失败/429 时中止', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const page1 = pageData([makeItem('tool_a', { title: '工具甲', granted: false })], 'cursor-2');
  const page2 = pageData([makeItem('tool_b', { title: '工具乙', granted: true })], null);
  const handle = await openExternalPanel(page, {
    list: (request) => jsonData(request.url.searchParams.get('cursor') !== null ? page2 : page1),
  });
  await expect(page.getByTestId('external-mcp-groups')).toBeVisible();
  await checkboxByTitle(page, '工具甲').check();
  await page.getByTestId('external-mcp-save').click();
  await expect(page.getByTestId('external-mcp-save-status')).toHaveText('授权保存成功');
  expect(
    handle.listRequests().some((request) => request.url.searchParams.get('cursor') === 'cursor-2'),
  ).toBe(true);
  const body = handle.grantRequests()[0].body as {
    grants: Array<{ serverId: number; toolName: string }>;
  };
  expect(body.grants).toEqual([
    { serverId: 101, toolName: 'tool_a' },
    { serverId: 101, toolName: 'tool_b' },
  ]);
  await openPrefetchCase(page, page1, () => rateLimitedStub());
  await expect(page.getByTestId('external-mcp-save-error')).toContainText(
    '保存过于频繁，请 30 秒后再试',
  );
  await expect(checkboxByTitle(page, '工具甲')).toBeChecked();
  await openPrefetchCase(page, page1, () => ({
    status: 500,
    json: { error: { code: 'internal_error', message: '服务异常' } },
  }));
  await expect(page.getByTestId('external-mcp-save-error')).toContainText('保存失败，请重试');
  await uninstallExternalToolsRoutes(page);
});

test('100 上限：已选禁选、初始超限禁保存、预取合并超限中止', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const makeMany = (prefix: string, count: number, granted: boolean): ExternalToolItemFixture[] =>
    Array.from({ length: count }, (_, index) =>
      makeItem(`${prefix}_${index}`, {
        title: `${prefix}-${index}`,
        granted,
        workbenchName: `ext_101_${prefix}_${index}`,
      }),
    );
  const page1Items = [...makeMany('sel', 60, true), ...makeMany('fresh', 1, false)];
  const page1 = pageData(page1Items, 'cursor-2');
  const page2 = pageData([...makeMany('more', 45, true)], null);
  await openExternalPanel(page, {
    list: (request) => {
      const cursor = request.url.searchParams.get('cursor');
      return jsonData(cursor === 'cursor-2' ? page2 : page1);
    },
  });
  await expect(page.getByTestId('external-mcp-groups')).toBeVisible();
  await page.getByTestId('external-mcp-load-more').click();
  await expect(page.locator('[data-testid="external-tool-row"]')).toHaveCount(106);
  await expect(page.getByTestId('external-mcp-save-hint')).toHaveText(
    '每个角色最多授权 100 个外部工具',
  );
  await expect(page.getByTestId('external-mcp-save')).toBeDisabled();
  // 取消 6 个已选 → 回 99，恢复可保存
  for (let index = 0; index < 6; index += 1) {
    await checkboxByTitle(page, `sel-${index}`).uncheck();
  }
  await expect(page.getByTestId('external-mcp-save-hint')).toHaveText('保存将全量替换该角色授权');
  await expect(page.getByTestId('external-mcp-save')).toBeEnabled();
  // 预取合并 >100：已加载 99 选中 + 勾选 1 = 100，预取页再带 1 个已授权
  await uninstallExternalToolsRoutes(page);
  const prefetchPage1 = pageData(
    [...makeMany('sel', 99, true), ...makeMany('extra', 1, false)],
    'cursor-2',
  );
  const prefetchPage2 = pageData([...makeMany('far', 1, true)], null);
  const prefetchHandle = await installExternalToolsRoutes(page, {
    list: (request) => {
      const cursor = request.url.searchParams.get('cursor');
      return jsonData(cursor === 'cursor-2' ? prefetchPage2 : prefetchPage1);
    },
    grantsUpdate: () => ({
      status: 500,
      json: { error: { code: 'internal_error', message: '不应到达 PUT' } },
    }),
  });
  await page.reload();
  await expect(page.getByTestId('external-mcp-groups')).toBeVisible();
  await checkboxByTitle(page, 'extra-0').check();
  await page.getByTestId('external-mcp-save').click();
  await expect(page.getByTestId('external-mcp-save-error')).toContainText(
    '每个角色最多授权 100 个外部工具',
  );
  expect(prefetchHandle.grantRequests()).toHaveLength(0);
  await uninstallExternalToolsRoutes(page);
});

test('已选 100 时其余未勾可选复选框禁用', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const makeMany = (prefix: string, count: number, granted: boolean): ExternalToolItemFixture[] =>
    Array.from({ length: count }, (_, index) =>
      makeItem(`${prefix}_${index}`, {
        title: `${prefix}-${index}`,
        granted,
        workbenchName: `ext_101_${prefix}_${index}`,
      }),
    );
  const page1 = pageData(
    [...makeMany('sel', 99, true), makeItem('fresh_1', { title: 'fresh-1', granted: false })],
    'cursor-2',
  );
  const page2 = pageData(
    [
      makeItem('fresh_2', { title: 'fresh-2', granted: false }),
      makeItem('fresh_3', { title: 'fresh-3', granted: false }),
    ],
    null,
  );
  await openExternalPanel(page, {
    list: (request) => {
      const cursor = request.url.searchParams.get('cursor');
      return jsonData(cursor === 'cursor-2' ? page2 : page1);
    },
  });
  await expect(page.getByTestId('external-mcp-groups')).toBeVisible();
  await page.getByTestId('external-mcp-load-more').click();
  await expect(page.locator('[data-testid="external-tool-row"]')).toHaveCount(102);
  await expect(checkboxByTitle(page, 'fresh-1')).toBeEnabled();
  await checkboxByTitle(page, 'fresh-1').check();
  await expect(checkboxByTitle(page, 'fresh-2')).toBeDisabled();
  await expect(checkboxByTitle(page, 'fresh-3')).toBeDisabled();
  await expect(page.getByTestId('external-mcp-save-hint')).toHaveText('保存将全量替换该角色授权');
  await uninstallExternalToolsRoutes(page);
});

test('保存失败矩阵（一）：422 disabled/not_eligible 与刷新', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const listData = pageData([makeItem('tool_a', { title: '工具甲', granted: false })], null);
  let mode = 'agent_disabled';
  const handle = await openExternalPanel(page, {
    list: () => jsonData(listData),
    grantsUpdate: () => failureResponseOf(mode) as never,
  });
  await expect(page.getByTestId('external-mcp-groups')).toBeVisible();
  await checkboxByTitle(page, '工具甲').check();
  await page.getByTestId('external-mcp-save').click();
  await expect(page.getByTestId('external-mcp-save-error')).toContainText(
    '角色已停用，请先启用后再授权',
  );
  await expect(page.getByTestId('external-mcp-save-refresh')).toBeVisible();
  mode = 'not_eligible';
  await page.getByTestId('external-mcp-save').click();
  await expect(page.getByTestId('external-mcp-save-error')).toContainText(
    '所选外部工具不可授权，请刷新后重试',
  );
  const rolesBefore = await roleCountOf(handle);
  await page.getByTestId('external-mcp-save-refresh').click();
  await expect(page.getByTestId('external-mcp-save-error')).toHaveCount(0);
  await expect(page.getByTestId('external-mcp-groups')).toBeVisible();
  await expect(checkboxByTitle(page, '工具甲')).not.toBeChecked();
  expect(await roleCountOf(handle)).toBeGreaterThan(rolesBefore);
  await uninstallExternalToolsRoutes(page);
});

test('保存失败矩阵（二）：404/429/网络失败与重试成功', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const listData = pageData([makeItem('tool_a', { title: '工具甲', granted: false })], null);
  let mode = 'not_found';
  await openExternalPanel(page, {
    list: () => jsonData(listData),
    grantsUpdate: () => failureResponseOf(mode) as never,
  });
  await expect(page.getByTestId('external-mcp-groups')).toBeVisible();
  await checkboxByTitle(page, '工具甲').check();
  await page.getByTestId('external-mcp-save').click();
  await expect(page.getByTestId('external-mcp-save-error')).toContainText('角色不存在');
  mode = '429';
  await page.getByTestId('external-mcp-save').click();
  await expect(page.getByTestId('external-mcp-save-error')).toContainText(
    '保存过于频繁，请 30 秒后再试',
  );
  await expect(page.getByTestId('external-mcp-save-refresh')).toHaveCount(0);
  mode = 'abort';
  await page.getByTestId('external-mcp-save').click();
  await expect(page.getByTestId('external-mcp-save-error')).toContainText('保存失败，请重试');
  await expect(checkboxByTitle(page, '工具甲')).toBeChecked();
  mode = 'ok';
  await page.getByTestId('external-mcp-save').click();
  await expect(page.getByTestId('external-mcp-save-status')).toHaveText('授权保存成功');
  await uninstallExternalToolsRoutes(page);
});

test('角色切换守卫与仅启用角色下拉', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const roles = [
    externalRoleFixture(1, '值班诊断员', true),
    externalRoleFixture(2, '巡检助手', true),
    externalRoleFixture(3, '停用角色', false),
  ];
  const handle = await openExternalPanel(page, {
    roles: () => ({ json: { data: { roles } } }),
    list: (request) => {
      const agentId = Number(request.url.searchParams.get('agentId'));
      return jsonData(
        pageData(
          [makeItem(`tool_${agentId}`, { title: `工具 ${agentId}`, granted: false })],
          null,
          {
            agent: {
              id: agentId,
              name: agentId === 1 ? '值班诊断员' : '巡检助手',
              enabled: true,
            },
          },
        ),
      );
    },
  });
  const select = page.getByTestId('external-mcp-role');
  await expect(select.locator('option')).toHaveCount(2);
  await expect(page.getByTestId('external-mcp-role-hint')).toHaveText('停用角色不可授权');
  await checkboxByTitle(page, '工具 1').check();
  await select.selectOption('2');
  const dialog = page.getByRole('dialog', { name: '有未保存的修改' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '继续编辑' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(select).toHaveValue('1');
  await expect(checkboxByTitle(page, '工具 1')).toBeChecked();
  await select.selectOption('2');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '放弃修改' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(select).toHaveValue('2');
  await expect(checkboxByTitle(page, '工具 2')).toBeVisible();
  expect(handle.listRequests().some((r) => r.url.searchParams.get('agentId') === '2')).toBe(true);
  // 无启用角色：说明显示且零 external-tools 请求
  await assertDisabledOnlyNoList(page);
  await uninstallExternalToolsRoutes(page);
});

test('分页：加载更多追加、失败重试与末页隐藏', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const page1 = pageData([makeItem('tool_a', { title: '工具甲' })], 'cursor-2');
  const page2 = pageData([makeItem('tool_b', { title: '工具乙' })], null);
  let failSecond = true;
  const handle = await openExternalPanel(page, {
    list: (request) => {
      const cursor = request.url.searchParams.get('cursor');
      if (cursor === 'cursor-2') {
        if (failSecond) {
          return { status: 500, json: { error: { code: 'internal_error', message: '服务异常' } } };
        }
        return { delayMs: 300, json: { data: page2 } };
      }
      return jsonData(page1);
    },
  });
  await expect(page.getByTestId('external-mcp-load-more')).toBeVisible();
  await page.getByTestId('external-mcp-load-more').click();
  await expect(page.getByTestId('external-mcp-load-more-error')).toContainText('加载失败，请重试');
  failSecond = false;
  await page
    .getByTestId('external-mcp-load-more-error')
    .getByRole('button', { name: '重试' })
    .click();
  await expect(page.getByTestId('external-tool-row')).toHaveCount(2);
  await expect(page.getByTestId('external-mcp-load-more')).toHaveCount(0);
  expect(
    handle.listRequests().filter((r) => r.url.searchParams.get('cursor') === 'cursor-2'),
  ).toHaveLength(2);
  await uninstallExternalToolsRoutes(page);
});

test('时间线外部来源：徽标、安全摘要、3 新失败码、过渡行与刷新一致', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await installConversationRoutes(page, externalTimelineConversationOptions());
  await installToolCallsRoutes(page, { runId: EXTERNAL_TIMELINE_RUN_ID });
  await gotoHash(page, `#/ai?conversation=${EXTERNAL_TIMELINE_CONVERSATION_ID}`);
  await expect(page.getByTestId('page-ai')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('run-tools-toggle')).toBeVisible();
  await page.getByTestId('run-tools-toggle').click();
  await expect(page.getByTestId('tool-call-list')).toBeVisible();
  await expect(page.getByTestId('tool-call-external-badge')).toHaveCount(5);
  const list = page.getByTestId('tool-call-list');
  const builtin = list.locator('li').filter({ hasText: 'list_resources' });
  await expect(builtin).toHaveCount(1);
  await expect(builtin.getByTestId('tool-call-external-badge')).toHaveCount(0);
  await expect(builtin.getByTestId('tool-call-result')).toContainText('共 3 个资源');
  await expect(list).toContainText('对象 · 键 status、items、token、extra 等 9 键 · 列表 2 项');
  await expect(list).toContainText('外部 MCP 工具当前不可用');
  await expect(list).toContainText('该外部 MCP 工具未声明为只读，不能调用');
  await expect(list).toContainText('外部 MCP 工具调用过于频繁，请稍后再试');
  await expect(list).toContainText('对象 · 键 legacy · 列表 1 项');
  const text = await page.locator('body').innerText();
  expect(text).not.toContain('https://evil.example.test/path');
  expect(text).not.toContain('198.51.100.7');
  expect(text).not.toContain('sk-fixture-token');
  expect(text).not.toContain('__proto__');
  expect(text).not.toContain('过渡期摘要不应上屏');
  // 刷新后一致
  await page.reload();
  await expect(page.getByTestId('page-ai')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('run-tools-toggle').click();
  await expect(page.getByTestId('tool-call-external-badge')).toHaveCount(5);
  await expect(page.getByTestId('tool-call-list')).toContainText(
    '对象 · 键 status、items、token、extra 等 9 键 · 列表 2 项',
  );
  await uninstallToolCallsRoutes(page);
  await uninstallConversationRoutes(page);
});

test('文案「已」例外：面板说明与 agent_disabled 告警，其余自有文案不含「已」', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const fail = true;
  await openExternalPanel(page, {
    list: () =>
      jsonData(
        pageData(
          [
            makeItem('tool_a', { title: '工具甲', granted: false }),
            makeItem('blocked', {
              title: '不可授权工具',
              workbenchName: null,
              available: false,
              unavailableReason: 'destructive',
            }),
          ],
          null,
        ),
      ),
    grantsUpdate: () =>
      fail
        ? {
            status: 422,
            json: { error: { code: 'agent_disabled', message: '角色已停用，请先启用后再授权' } },
          }
        : { json: { data: { agentId: 1, count: 1, added: 1, removed: 0 } } },
  });
  const panel = page.getByTestId('external-mcp-panel');
  await expect(panel).toContainText(
    '按角色授权调用已配置的外部 MCP 只读工具；未授权角色不可见、不可调用。外部工具返回内容视为不可信数据。',
  );
  const ownText = (await panel.innerText()).replace(
    '按角色授权调用已配置的外部 MCP 只读工具；未授权角色不可见、不可调用。外部工具返回内容视为不可信数据。',
    '',
  );
  expect(ownText).not.toContain('已');
  await checkboxByTitle(page, '工具甲').check();
  await page.getByTestId('external-mcp-save').click();
  await expect(page.getByTestId('external-mcp-save-error')).toContainText(
    '角色已停用，请先启用后再授权',
  );
  const errorText = await page.getByTestId('external-mcp-save-error').innerText();
  expect(errorText).toContain('角色已停用，请先启用后再授权');
  await uninstallExternalToolsRoutes(page);
});

test('390 键盘与响应式：Space 勾选、Enter 展开、Esc 关守卫、无横向溢出', async ({ page }) => {
  test.setTimeout(120_000);
  const roles = [
    externalRoleFixture(1, '值班诊断员', true),
    externalRoleFixture(2, '巡检助手', true),
  ];
  await loginApi(page.request);
  await installExternalToolsRoutes(page, {
    roles: () => ({ json: { data: { roles } } }),
    list: (request) => {
      const agentId = Number(request.url.searchParams.get('agentId'));
      return jsonData(
        pageData(
          [
            makeItem(`tool_${agentId}`, {
              title: '工具甲',
              description: EXTERNAL_TOOLS_LONG_DESCRIPTION,
              granted: false,
            }),
          ],
          null,
          { agent: { id: agentId, name: '值班诊断员', enabled: true } },
        ),
      );
    },
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoHash(page, PANEL_PATH);
  await expect(page.getByTestId('external-mcp-groups')).toBeVisible();
  await page.addInitScript(themeInitScript('dark'));
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByTestId('external-mcp-groups')).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
  const checkbox = checkboxByTitle(page, '工具甲');
  await checkbox.focus();
  await page.keyboard.press('Space');
  await expect(checkbox).toBeChecked();
  const toggle = page.getByTestId('external-tool-desc-toggle');
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await page.getByTestId('external-mcp-role').selectOption('2');
  const dialog = page.getByRole('dialog', { name: '有未保存的修改' });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('external-mcp-role')).toBeFocused();
  await uninstallExternalToolsRoutes(page);
});
