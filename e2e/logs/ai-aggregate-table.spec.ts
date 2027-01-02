import {
  e2eApiContext,
  expect,
  test,
  type APIRequestContext,
  type Browser,
  type Page,
} from '../helpers/playwright';
import {
  BASE_PATH,
  browserVersion,
  captureShot,
  createAggregate,
  createResource,
  deleteEntity,
  gotoHash,
  loginApi,
  themeInitScript,
  uniqueSuffix,
  type AggregateFixture,
  type ResourceFixture,
} from '../helpers/e2e-helpers';

/*
 * AI 消耗页「聚合明细」表端到端（AC-01/06/07，06-decision 裁决 1）。
 *
 * 数据走真实网关写路径，不 mock 上游、不直写共享 SQLite：
 * - GET /ai/<slug>/v1/models 由网关本地应答（聚合配置派生，不触上游），
 *   落 kind='ai' 行并带完整 target 三列；
 * - 停用聚合后的请求回 404，行 target_id 空、slug 命中 → 合并进该聚合行
 *   （06-decision 裁决 1 的可观测断言）；
 * - 不存在聚合的 slug 回 404，行计入未归属数。
 * 夹具 agv- 前缀、本文件自建并在 afterAll 清理；统计 TTL 缓存 10s 用
 * expect.poll 轮询越过。
 */

const PREFIX = `agv-e-${uniqueSuffix()}-`;
let api: APIRequestContext;
let modelResource: ResourceFixture;
let aggregate: AggregateFixture;

/* 自建夹具：AI 模型资源 + 引用它的 AI 聚合（agv- 前缀，afterAll 清理）。 */
async function createGatewayFixtures(request: APIRequestContext) {
  const resource = await createResource(request, {
    name: `${PREFIX}模型`,
    slug: `${PREFIX}model`,
    kind: 'ai_model',
    ai: {
      modelType: 'chat',
      model: 'mock-agg-model',
      baseUrl: 'https://api.example.com/v1',
      auth: 'none',
    },
    enabled: true,
  });
  const created = await createAggregate(request, {
    name: `${PREFIX}聚合`,
    slug: `${PREFIX}agg`,
    kind: 'ai',
    config: {
      mode: 'primary_backup',
      targets: [
        {
          resourceId: resource.id,
          model: 'mock-agg-model',
          type: 'chat',
          mapping: 'mock-agg-model',
        },
      ],
    },
    accessToken: `agv-e-${uniqueSuffix()}`,
  });
  return { resource, aggregate: created };
}

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
  ({ resource: modelResource, aggregate } = await createGatewayFixtures(api));
});

test.afterAll(async () => {
  if (aggregate) {
    const response = await deleteEntity(api, `${BASE_PATH}/api/v1/aggregates/${aggregate.id}`);
    expect([200, 204, 404], `清理 AI 聚合 #${aggregate.id}`).toContain(response.status);
  }
  if (modelResource) {
    const response = await deleteEntity(api, `${BASE_PATH}/api/v1/resources/${modelResource.id}`);
    expect([200, 204, 404], `清理 AI 模型 #${modelResource.id}`).toContain(response.status);
  }
  await api?.dispose();
});

async function gatewayModels(slug: string, token: string) {
  // 网关是公开根路径 /ai/<slug>（不在工作台 /deck 前缀下），鉴权走聚合访问密钥。
  return api.get(`/ai/${slug}/v1/models`, {
    headers: { 'x-access-token': token },
  });
}

async function fetchStats(): Promise<{
  ai: { aggregates: Record<string, unknown>[]; unattributedAggregateRequests: number };
}> {
  const response = await api.get(`${BASE_PATH}/api/v1/stats/traffic?range=24h`);
  expect(response.status()).toBe(200);
  return (
    (await response.json()) as {
      data: {
        ai: { aggregates: Record<string, unknown>[]; unattributedAggregateRequests: number };
      };
    }
  ).data;
}

/* 走真实网关写路径：2 次有效请求 + 停用聚合 404 + 不存在 slug 404。 */
async function writeGatewayRows(token: string) {
  for (let request = 0; request < 2; request += 1) {
    const ok = await gatewayModels(aggregate.slug, token);
    expect(ok.status(), '有效聚合的模型列表请求应成功').toBe(200);
  }
  // 停用聚合 → 404 行 target_id 空、slug 命中当前聚合 → 合并进 id 行（裁决 1）。
  const detail = await api.get(`${BASE_PATH}/api/v1/aggregates/${aggregate.id}`);
  expect(detail.status()).toBe(200);
  const current = (await detail.json()) as { data: { revision: number } };
  const disabled = await api.put(`${BASE_PATH}/api/v1/aggregates/${aggregate.id}/enabled`, {
    headers: { 'If-Match': `"rev-${current.data.revision}"` },
    data: { enabled: false },
  });
  expect(disabled.status(), '停用聚合应成功').toBe(200);
  const blocked = await gatewayModels(aggregate.slug, token);
  expect(blocked.status(), '停用聚合的网关请求应回 404').toBe(404);
  const missing = await gatewayModels(`${PREFIX}no-such`, token);
  expect(missing.status(), '不存在聚合的请求应回 404').toBe(404);
}

/* 行字段与 01 §4.5 清单一致（名称与顺序）+ 数值口径。 */
function expectAggregateRowShape(row: Record<string, unknown>, id: number) {
  expect(Object.keys(row)).toEqual([
    'aggregateKey',
    'aggregate',
    'aggregateId',
    'requests',
    'errors',
    'totalTokens',
    'estimatedCost',
    'costStatus',
    'costPartial',
    'costEvaluatedRequests',
    'costUnknownRequests',
    'lastAt',
  ]);
  expect(row.aggregate).toBe(`${PREFIX}聚合`);
  expect(row.aggregateId).toBe(id);
  expect(row.requests).toBe(3);
  expect(row.errors).toBe(1);
  expect(row.totalTokens).toBe(0);
  expect(row.costStatus).toBe('none');
  expect(row.estimatedCost).toBeNull();
  expect(typeof row.lastAt).toBe('string');
}

test('网关真实写路径：聚合行、停用 404 合并与 API shape（AC-06）', async () => {
  await writeGatewayRows(aggregate.accessToken);

  // 统计有 10s TTL 缓存：轮询直到统计反映新行。
  await expect
    .poll(
      async () => {
        const stats = await fetchStats();
        const row = stats.ai.aggregates.find((item) => item.aggregateKey === `id:${aggregate.id}`);
        return row ? row.requests : -1;
      },
      { timeout: 15_000 },
    )
    .toBe(3);

  const stats = await fetchStats();
  const row = stats.ai.aggregates.find((item) => item.aggregateKey === `id:${aggregate.id}`);
  expect(row, '本聚合必须出现在聚合明细中').toBeTruthy();
  if (!row) throw new Error('聚合明细行缺失');
  expectAggregateRowShape(row, aggregate.id);
  // 不存在聚合的 404 行只计数：未归属数至少 1。
  expect(stats.ai.unattributedAggregateRequests).toBeGreaterThanOrEqual(1);
});

async function openAiUsage(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await loginApi(page.request);
  await gotoHash(page, '#/logs?tab=ai');
  const table = page.getByTestId('ai-aggregates-table');
  await expect(table).toBeVisible({ timeout: 15_000 });
  return table;
}

test('AI 消耗页渲染聚合明细表：7 列头、行数据与页脚（AC-01/07）', async ({ page }) => {
  const table = await openAiUsage(page, 1440, 900);
  await expect(page.getByRole('heading', { name: '聚合明细' })).toBeVisible();
  const headers = table.getByRole('columnheader');
  await expect(headers).toHaveCount(7);
  for (const name of ['聚合名', '请求', '失败', 'Token 合计', '预估费用', '费用状态', '最近调用']) {
    await expect(table.getByRole('columnheader', { name })).toBeVisible();
  }
  const row = table.getByRole('row').filter({ hasText: `${PREFIX}聚合` });
  await expect(row).toBeVisible();
  await expect(row.getByText('3', { exact: true })).toBeVisible();
  await expect(row.getByText('1', { exact: true })).toBeVisible();
  await expect(row.getByText('未计费')).toBeVisible();
  // 未归属数 > 0：表级页脚显示带数字的对账句。
  await expect(page.getByText(/另有 \d+ 次请求无法归属到聚合/)).toBeVisible();
  // 插入位置：聚合明细位于渠道与模型明细之前（02 §2.1）。
  const following = await page.evaluate(() => {
    const aggregateTable = document.querySelector('[data-testid="ai-aggregates-table"]');
    const channelTable = document.querySelector('[data-testid="ai-channels-table"]');
    if (!aggregateTable || !channelTable) return false;
    return (
      (aggregateTable.compareDocumentPosition(channelTable) & Node.DOCUMENT_POSITION_FOLLOWING) !==
      0
    );
  });
  expect(following, '聚合明细在渠道与模型明细之前').toBe(true);
});

test('390 视口：聚合明细移动卡片化且页面无横向溢出（AC-01）', async ({ page }) => {
  const table = await openAiUsage(page, 390, 844);
  const card = table.getByTestId('mobile-card').filter({ hasText: `${PREFIX}聚合` });
  await expect(card).toBeVisible();
  // 费用状态列按 02 §5 在移动端隐藏；其余列保留。
  await expect(card.getByText('费用状态')).toHaveCount(0);
  await expect(card.getByText('预估费用')).toBeVisible();
  const overflow = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    inner: window.innerWidth,
  }));
  expect(overflow.scroll, '390 视口页面无横向溢出').toBeLessThanOrEqual(overflow.inner + 1);
});

/* 规范 §23 证据截图（只作证据、不做断言、不入库）：390/900/1440 × 深/浅色。 */
async function shootAiTab(page: Page, browser: Browser, theme: 'dark' | 'light') {
  const version = await browserVersion(browser);
  for (const width of [390, 900, 1440]) {
    const height = width === 390 ? 844 : 900;
    await page.setViewportSize({ width, height });
    await loginApi(page.request);
    await gotoHash(page, '#/logs?tab=ai');
    await expect(page.getByTestId('ai-aggregates-table')).toBeVisible({ timeout: 15_000 });
    await captureShot(
      page,
      {
        group: 'AGV',
        theme,
        viewport: { width, height },
        route: '#/logs?tab=ai',
        fixture: 'AI 消耗聚合明细',
        browserVersion: version,
      },
      `agv-ai-aggregates-${theme}-${width}`,
    );
  }
}

test('证据截图（深色）：390/900/1440', async ({ page, browser }) => {
  await page.addInitScript(themeInitScript('dark'));
  await shootAiTab(page, browser, 'dark');
});

test('证据截图（浅色）：390/900/1440', async ({ page, browser }) => {
  await page.addInitScript(themeInitScript('light'));
  await shootAiTab(page, browser, 'light');
});
