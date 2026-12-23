import type { Playwright } from '@playwright/test';
import { e2eApiContext, expect, test, type APIRequestContext } from '../helpers/playwright';
import {
  BASE_PATH,
  deleteEntity,
  expectNoPageOverflow,
  gotoHash,
  loginApi,
  uniqueSuffix,
} from '../helpers/e2e-helpers';

/*
 * W3-1/M11/M10 e2e：多页夹具的真实服务端分页、搜索/筛选、末页/空态、390、校验弹窗与主机筛选。
 * 所有数据通过 API 以唯一前缀创建，afterAll 用独立限流桶清理；不访问生产/真实外链。
 */

const SUFFIX = uniqueSuffix();
const RES_TOKEN = `PG-R-${SUFFIX}`;
const AGG_TOKEN = `PG-A-${SUFFIX}`;
const HOST_TOKEN = `PGH-${SUFFIX}`;
const MCP_TOKEN = `PGM-${SUFFIX}`;
const MCP_AGG_TOKEN = `PGMA-${SUFFIX}`;
const TOKEN_TOKEN = `PGT-${SUFFIX}`;
const TOTAL = 52;
const PAGE_SIZE = 50;

type Bulk = {
  resources: number[];
  resourceToken: string;
  aggregates: number[];
  mcpAggregations: number[];
  hosts: number[];
  hostNames: string[];
  mcpServers: number[];
  tokenServerId: number;
};

const bulk: Bulk = {
  resources: [],
  resourceToken: '',
  aggregates: [],
  mcpAggregations: [],
  hosts: [],
  hostNames: [],
  mcpServers: [],
  tokenServerId: 0,
};

type Ctx = APIRequestContext;

async function makeContexts(playwright: Playwright, baseURL: string | undefined, count = 2) {
  const list: Ctx[] = [];
  for (let index = 0; index < count; index += 1) {
    const ctx = await e2eApiContext(playwright, baseURL);
    await loginApi(ctx);
    list.push(ctx);
  }
  return list;
}

function pick(contexts: Ctx[], index: number): Ctx {
  return contexts[index % contexts.length];
}

async function createOne(
  ctx: Ctx,
  path: string,
  body: Record<string, unknown>,
  expected = 201,
): Promise<Record<string, unknown>> {
  const response = await ctx.post(`${BASE_PATH}${path}`, { data: body });
  expect(response.status(), await response.text()).toBe(expected);
  const payload = (await response.json()) as { data?: Record<string, unknown> };
  return payload.data ?? {};
}

function localDate(offsetDays: number): string {
  const now = new Date();
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offsetDays);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}

async function seedResources(contexts: Ctx[]): Promise<void> {
  for (let index = 1; index <= TOTAL; index += 1) {
    const special = index <= 5 ? ' SPECIAL' : '';
    const payload = await createOne(pick(contexts, index), '/api/v1/resources', {
      name: `${RES_TOKEN} 资源 ${String(index).padStart(2, '0')}${special}`,
      slug: `pg${SUFFIX}r${String(index).padStart(2, '0')}`,
      kind: 'raw',
      content: '',
    });
    const resource = payload.resource as { id: number };
    bulk.resources.push(resource.id);
  }
  const seeded = await createOne(
    pick(contexts, 0),
    '/api/v1/resources',
    {
      name: `${RES_TOKEN} 规则来源`,
      slug: `pg${SUFFIX}rule-source`,
      kind: 'rules',
      ruleType: 'proxy',
      content: 'DOMAIN-SUFFIX,page.example.test,PROXY\n',
    },
    201,
  );
  bulk.resourceToken = String((seeded.resource as { id: number }).id);
}

async function seedAggregates(contexts: Ctx[]): Promise<void> {
  const ruleId = Number(bulk.resourceToken);
  for (let index = 1; index <= TOTAL; index += 1) {
    const payload = await createOne(pick(contexts, index), '/api/v1/aggregates', {
      name: `${AGG_TOKEN} 聚合 ${String(index).padStart(2, '0')}`,
      slug: `pg${SUFFIX}a${String(index).padStart(2, '0')}`,
      kind: 'rules',
      config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
      ruleIds: [ruleId],
    });
    bulk.aggregates.push(Number((payload.aggregate as { id: number }).id));
  }
  for (let index = 1; index <= TOTAL; index += 1) {
    const payload = await createOne(pick(contexts, index), '/api/v1/mcp/aggregations', {
      name: `${MCP_AGG_TOKEN} 聚合 ${String(index).padStart(2, '0')}`,
      slug: `pg${SUFFIX}ma${String(index).padStart(2, '0')}`,
    });
    bulk.mcpAggregations.push(Number((payload.aggregation as { id: number }).id));
  }
}

async function seedHosts(contexts: Ctx[]): Promise<void> {
  for (let index = 1; index <= TOTAL; index += 1) {
    const name = `${HOST_TOKEN}${String(index).padStart(2, '0')}`;
    const tags = index <= 30 ? ['prod'] : ['staging'];
    const expiresAt =
      index <= 10 ? localDate(-2) : index <= 15 ? localDate(0) : index <= 20 ? localDate(7) : null;
    const payload = await createOne(pick(contexts, index), '/api/v1/hosts', {
      name,
      group: index % 2 ? 'g1' : 'g2',
      tags,
      expiresAt,
    });
    bulk.hosts.push(Number((payload as { id: number }).id));
    bulk.hostNames.push(name);
  }
}

async function seedMcp(contexts: Ctx[]): Promise<void> {
  for (let index = 1; index <= TOTAL; index += 1) {
    const payload = await createOne(pick(contexts, index), '/api/v1/mcp/servers', {
      name: `${MCP_TOKEN}-S${String(index).padStart(2, '0')}`,
      slug: `pg${SUFFIX}s${String(index).padStart(2, '0')}`,
      transport: 'http',
      url: 'http://127.0.0.1:9/mcp',
      allowPrivate: true,
      directEnabled: true,
      timeout: 2,
    });
    const server = payload as { server: { id: number } };
    bulk.mcpServers.push(Number(server.server.id));
  }
  bulk.tokenServerId = bulk.mcpServers[0];
  for (let index = 1; index <= TOTAL; index += 1) {
    await createOne(pick(contexts, index), `/api/v1/mcp/servers/${bulk.tokenServerId}/tokens`, {
      name: `${TOKEN_TOKEN}-T${String(index).padStart(2, '0')}`,
      profile: 'readonly',
      permanent: true,
    });
  }
}

async function cleanup(playwright: Playwright, baseURL: string | undefined): Promise<void> {
  const contexts = await makeContexts(playwright, baseURL, 2);
  const remove = async (path: string, index: number) => {
    const ctx = pick(contexts, index);
    const response = await ctx.delete(`${BASE_PATH}${path}`);
    expect([200, 204, 404], `${path} 清理`).toContain(response.status());
  };
  for (let index = 0; index < bulk.hosts.length; index += 1) {
    const name = bulk.hostNames[index];
    await remove(
      `/api/v1/hosts/${bulk.hosts[index]}?confirmName=${encodeURIComponent(name)}`,
      index,
    );
  }
  for (let index = 0; index < bulk.mcpServers.length; index += 1) {
    await remove(`/api/v1/mcp/servers/${bulk.mcpServers[index]}`, index);
  }
  for (let index = 0; index < bulk.mcpAggregations.length; index += 1) {
    await remove(`/api/v1/mcp/aggregations/${bulk.mcpAggregations[index]}?confirm=true`, index);
  }
  for (let index = 0; index < bulk.aggregates.length; index += 1) {
    const result = await deleteEntity(
      pick(contexts, index),
      `${BASE_PATH}/api/v1/aggregates/${bulk.aggregates[index]}`,
    );
    expect([200, 204, 404]).toContain(result.status);
  }
  for (let index = 0; index < bulk.resources.length; index += 1) {
    const result = await deleteEntity(
      pick(contexts, index),
      `${BASE_PATH}/api/v1/resources/${bulk.resources[index]}`,
    );
    expect([200, 204, 404]).toContain(result.status);
  }
  if (bulk.resourceToken) {
    const result = await deleteEntity(
      pick(contexts, 0),
      `${BASE_PATH}/api/v1/resources/${bulk.resourceToken}`,
    );
    expect([200, 204, 404]).toContain(result.status);
  }
  for (const ctx of contexts) await ctx.dispose();
}

test.beforeAll(async ({ playwright, baseURL }) => {
  test.setTimeout(240_000);
  const contexts = await makeContexts(playwright, baseURL, 2);
  try {
    await seedResources(contexts);
    await seedAggregates(contexts);
    await seedHosts(contexts);
    await seedMcp(contexts);
  } finally {
    for (const ctx of contexts) await ctx.dispose();
  }
});

test.afterAll(async ({ playwright, baseURL }) => {
  test.setTimeout(240_000);
  await cleanup(playwright, baseURL);
});

function queryHash(path: string, params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === '') continue;
    search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `#${path}?${text}` : `#${path}`;
}

test('资源列表：52 条服务端分页、跨页搜索、末页/空结果与 390', async ({ page }) => {
  await loginApi(page.request);
  await gotoHash(page, queryHash('/generic', { q: RES_TOKEN }));
  await expect(page.getByTestId('resources-result-count')).toHaveText(`匹配 ${TOTAL} 个结果`);
  const pagination = page.getByTestId('list-pagination');
  await expect(pagination).toContainText(`共 ${TOTAL} 个 · 第 1/2 页 · 每页 ${PAGE_SIZE} 个`);
  await expect(page.locator('[data-testid^="card-raw-"]')).toHaveCount(PAGE_SIZE);

  await page.getByTestId('list-pagination-next').click();
  await expect(page).toHaveURL(/page=2/);
  await expect(page.locator('[data-testid^="card-raw-"]')).toHaveCount(TOTAL - PAGE_SIZE);
  await expect(pagination).toContainText(`第 2/2 页`);
  await expect(page.getByTestId('list-pagination-next')).toBeDisabled();
  await expect(page.getByTestId('list-pagination-prev')).toBeEnabled();

  await page.getByLabel('搜索资源').fill('SPECIAL');
  await expect(page).not.toHaveURL(/page=2/);
  await expect(page.getByTestId('resources-result-count')).toHaveText('匹配 5 个结果');
  await expect(page.locator('[data-testid^="card-raw-"]')).toHaveCount(5);

  await page.getByLabel('搜索资源').fill(`${RES_TOKEN}-no-match`);
  await expect(page.getByTestId('state-empty')).toContainText('没有匹配的结果。');
  await expect(page.getByTestId('list-pagination')).toHaveCount(0);
  await page.getByRole('button', { name: '清除筛选' }).click();
  await expect(page).not.toHaveURL(/no-match/);

  // 校验问题横幅 → 查看全部问题弹窗分页（52 个 raw 资源内容为空）。
  await gotoHash(page, queryHash('/generic', { q: RES_TOKEN }));
  await page.getByTestId('action-view-all-validation').click();
  const dialog = page.getByTestId('dialog-validation-findings');
  await expect(dialog).toBeVisible();
  const dialogPager = dialog.getByTestId('list-pagination');
  await expect(dialogPager).toContainText(`共 ${TOTAL} 个 · 第 1/2 页 · 每页 ${PAGE_SIZE} 个`);
  await expect(dialog.getByTestId('validation-finding-item')).toHaveCount(PAGE_SIZE);
  await dialogPager.getByTestId('list-pagination-next').click();
  await expect(dialog.getByTestId('validation-finding-item')).toHaveCount(TOTAL - PAGE_SIZE);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  await page.setViewportSize({ width: 390, height: 844 });
  await gotoHash(page, queryHash('/generic', { q: RES_TOKEN }));
  await expect(page.getByTestId('list-pagination-next')).toBeVisible();
  const nextBox = await page.getByTestId('list-pagination-next').boundingBox();
  expect(nextBox?.height ?? 0).toBeGreaterThanOrEqual(39.5);
  await expectNoPageOverflow(page);
});

test('聚合列表：52 条服务端分页、「全部」不含 MCP、MCP 独立分页', async ({ page }) => {
  await loginApi(page.request);
  await gotoHash(page, queryHash('/aggregates', { q: AGG_TOKEN }));
  await expect(page.getByText(`匹配 ${TOTAL} 个结果`)).toBeVisible();
  await expect(page.getByTestId('list-pagination')).toContainText(
    `共 ${TOTAL} 个 · 第 1/2 页 · 每页 ${PAGE_SIZE} 个`,
  );
  await expect(page.locator('[data-testid^="card-rules-"]')).toHaveCount(PAGE_SIZE);
  await expect(page.locator('[data-testid^="card-mcp-"]')).toHaveCount(0);
  await page.getByTestId('list-pagination-next').click();
  await expect(page).toHaveURL(/page=2/);
  await expect(page.locator('[data-testid^="card-rules-"]')).toHaveCount(TOTAL - PAGE_SIZE);
  await expect(page.getByTestId('list-pagination-next')).toBeDisabled();

  await gotoHash(page, queryHash('/aggregates', { kind: 'mcp', q: MCP_AGG_TOKEN }));
  await expect(page.getByText(`匹配 ${TOTAL} 个结果`)).toBeVisible();
  await expect(page.locator('[data-testid^="card-mcp-"]')).toHaveCount(PAGE_SIZE);
  await page.getByTestId('list-pagination-next').click();
  await expect(page.locator('[data-testid^="card-mcp-"]')).toHaveCount(TOTAL - PAGE_SIZE);
  await page.locator('#aggregate-search').fill(`${MCP_AGG_TOKEN} 聚合 01`);
  await expect(page).not.toHaveURL(/page=2/);
  await expect(page.getByText('匹配 1 个结果')).toBeVisible();
});

test('主机列表：搜索含标签、标签/到期筛选、清除筛选、服务端分页与 390', async ({ page }) => {
  await loginApi(page.request);
  await gotoHash(page, queryHash('/monitor/hosts', { q: HOST_TOKEN }));
  await expect(page.getByTestId('hosts-result-count')).toHaveText(
    `匹配 ${TOTAL} 台（全部 ${TOTAL} 台）`,
  );
  await expect(page.getByTestId('hosts-pagination')).toContainText(
    `共 ${TOTAL} 台 · 第 1/2 页 · 每页 ${PAGE_SIZE} 台`,
  );
  await expect(page.locator('[data-testid^="host-card-"]')).toHaveCount(PAGE_SIZE);
  await page.getByTestId('hosts-pagination-next').click();
  await expect(page).toHaveURL(/page=2/);
  await expect(page.locator('[data-testid^="host-card-"]')).toHaveCount(TOTAL - PAGE_SIZE);

  // 搜索含标签：staging 仅 22 台，且筛选变化回到第 1 页。
  await page.getByLabel('搜索主机').fill('staging');
  await expect(page).not.toHaveURL(/page=2/);
  await expect(page.getByTestId('hosts-result-count')).toHaveText(`匹配 22 台（全部 ${TOTAL} 台）`);
  await expect(page.locator('[data-testid^="host-card-"]')).toHaveCount(22);
  await page.getByTestId('hosts-clear-filters').click();
  await expect(page.getByTestId('hosts-result-count')).toHaveText(`共 ${TOTAL} 台`);

  // 标签精确筛选 prod = 30 台。
  await page.getByTestId('hosts-filter-tag').click();
  await page.getByRole('option', { name: 'prod' }).click();
  await expect(page).toHaveURL(/tag=prod/);
  await expect(page.getByTestId('hosts-result-count')).toHaveText(`匹配 30 台（全部 ${TOTAL} 台）`);

  // 到期筛选 过期 = 10 台；与 tag=prod 组合仍 10 台。
  await page.getByTestId('hosts-filter-expiry').click();
  await page.getByRole('option', { name: '过期' }).click();
  await expect(page).toHaveURL(/expiry=expired/);
  await expect(page.getByTestId('hosts-result-count')).toHaveText(`匹配 10 台（全部 ${TOTAL} 台）`);
  await page.getByTestId('hosts-clear-filters').click();
  await expect(page.getByTestId('hosts-result-count')).toHaveText(`共 ${TOTAL} 台`);

  // 到期 7 天内 = 10 台（11–20，含今天）；未设置 = 32 台。
  await page.getByTestId('hosts-filter-expiry').click();
  const within7 = page.getByRole('option', { name: '7 天内到期' });
  await expect(within7).toBeVisible();
  await page.waitForTimeout(150);
  await within7.click();
  await expect(page).toHaveURL(/expiry=within7d/);
  await expect(page.getByTestId('hosts-result-count')).toHaveText(`匹配 10 台（全部 ${TOTAL} 台）`);
  await page.getByTestId('hosts-filter-expiry').click();
  const unsetOption = page.getByRole('option', { name: '未设置' });
  await expect(unsetOption).toBeVisible();
  await page.waitForTimeout(150);
  await unsetOption.click();
  await expect(page).toHaveURL(/expiry=unset/);
  await expect(page.getByTestId('hosts-result-count')).toHaveText(`匹配 32 台（全部 ${TOTAL} 台）`);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId('hosts-clear-filters').click();
  await expect(page.getByTestId('hosts-filter-tag')).toBeVisible();
  await expect(page.getByTestId('hosts-pagination')).toBeVisible();
  await expectNoPageOverflow(page);
});

test('MCP 服务与 Token：服务端分页/搜索、内置固定首位、Token 弹窗分页与搜索', async ({ page }) => {
  await loginApi(page.request);
  await gotoHash(page, '#/mcp');
  await expect(page.getByText(new RegExp(`共 ${TOTAL + 1} 个 MCP（含内置）`))).toBeVisible();
  const grid = page.getByTestId('mcp-servers-grid');
  await expect(grid.getByTestId('mcp-builtin-card')).toBeVisible();
  await expect(grid.locator('[data-testid^="mcp-server-card-"]')).toHaveCount(PAGE_SIZE);
  const pager = page.getByTestId('mcp-servers-pagination');
  await expect(pager).toContainText(`共 ${TOTAL} 个 · 第 1/2 页 · 每页 ${PAGE_SIZE} 个`);
  await page.getByTestId('mcp-servers-pagination-next').click();
  await expect(page).toHaveURL(/page=2/);
  await expect(grid.locator('[data-testid^="mcp-server-card-"]')).toHaveCount(TOTAL - PAGE_SIZE);
  await expect(grid.getByTestId('mcp-builtin-card')).toBeVisible();

  await page.getByLabel('搜索 MCP').fill(`${MCP_TOKEN}-S07`);
  await expect(page).not.toHaveURL(/page=2/);
  await expect(page.getByText(new RegExp(`匹配 1 个`))).toBeVisible();
  await expect(grid.locator('[data-testid^="mcp-server-card-"]')).toHaveCount(1);

  await page.getByLabel('搜索 MCP').fill(`${MCP_TOKEN}-none`);
  await expect(page.getByText('没有匹配的 MCP')).toBeVisible();
  await page.getByTestId('mcp-servers-grid').getByRole('button', { name: '清除搜索' }).click();
  await expect(page.getByText(new RegExp(`共 ${TOTAL + 1} 个 MCP`))).toBeVisible();

  // 打开第一台外部服务的 Token 弹窗：52 个 Token 服务端分页 + 搜索。
  const firstCard = page.locator('[data-testid^="mcp-server-card-"]').first();
  const name = await firstCard.getAttribute('data-testid');
  expect(name).toContain(`mcp-server-card-${bulk.tokenServerId}`);
  await firstCard.getByRole('button', { name: new RegExp('Token') }).click();
  const dialog = page.getByTestId('dialog-mcp-token');
  await expect(dialog).toBeVisible();
  const tokenPager = dialog.getByTestId('mcp-tokens-pagination');
  await expect(tokenPager).toContainText(`共 ${TOTAL} 个 · 第 1/2 页 · 每页 ${PAGE_SIZE} 个`);
  await expect(dialog.locator('[data-testid="mcp-token-table"] tbody tr')).toHaveCount(PAGE_SIZE);
  await tokenPager.getByTestId('mcp-tokens-pagination-next').click();
  await expect(dialog.locator('[data-testid="mcp-token-table"] tbody tr')).toHaveCount(
    TOTAL - PAGE_SIZE,
  );
  await dialog.getByLabel('搜索 Token').fill(`${TOKEN_TOKEN}-T05`);
  await expect(dialog).not.toContainText('第 2/2 页');
  await expect(dialog.locator('[data-testid="mcp-token-table"] tbody tr')).toHaveCount(1);
  await page.keyboard.press('Escape');
});
