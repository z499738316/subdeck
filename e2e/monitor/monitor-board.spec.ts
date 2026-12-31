import { e2eApiContext, expect, test, type APIRequestContext } from '../helpers/playwright';
import { gotoHash, loginApi, uniqueSuffix } from '../helpers/e2e-helpers';
import {
  installOutputRoutes,
  monitorWidgetListFixture,
  outputFixture103,
  outputFixture105,
  readingsFixture103,
  readingsFixture105,
  uninstallOutputRoutes,
  type OutputDetailFixture,
  type OutputListItemFixture,
  type OutputReadingsFixture,
} from '../helpers/ai-workbench-fixtures';

/*
 * AI 工作台 Phase 4 批 6：监控页看板区受控 e2e（01 AC-18 / 02-ui §3.5）：
 * - 仅启用 widget、id 升序、≤6、列表独立查询且不带 query、无写入口；
 * - 403 静默、区级失败不拖累主机列表、卡级失败独立、服务 tab 不请求；
 * - 主机卡固定高度不受看板影响；`/` 不展示看板；
 * - 产出列表/详情/读数全部由 page.route 桩响应，不写生产数据；唯一前缀 R2-T-WIDGET-。
 */
const PREFIX = `R2-T-WIDGET-${uniqueSuffix()}-`;
let api: APIRequestContext;
let hostId = 0;

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
  const host = await api.post('/api/v1/hosts', {
    data: { name: `${PREFIX}host`, group: 'e2e', tags: ['lab'] },
  });
  expect(host.status(), await host.text()).toBe(201);
  hostId = (await host.json()).data.id;
});

test.afterAll(async () => {
  if (hostId) {
    await api.delete(`/api/v1/hosts/${hostId}?confirmName=${encodeURIComponent(`${PREFIX}host`)}`);
  }
  await api.dispose();
});

function widgetDetail(id: number, title: string): OutputDetailFixture {
  return {
    id,
    title,
    type: 'widget',
    schedule: null,
    enabled: true,
    lastGeneratedAt: null,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    scheduleDescription: null,
    definition: {
      metrics: ['traffic.requests'],
      range: '24h',
      display: { chart: 'stat', unit: '' },
    },
    delivery: { channelIds: [], deepLink: false },
    channelNames: [],
    content: null,
    sourceEventLabel: null,
  };
}

function widgetReadings(id: number): OutputReadingsFixture {
  return { ...readingsFixture105, outputId: id };
}

async function watchOutputRequests(page: import('@playwright/test').Page): Promise<string[]> {
  const urls: string[] = [];
  page.on('request', (request) => {
    const url = request.url();
    if (request.method() === 'GET' && url.includes('/api/v1/ai-workbench/outputs')) {
      urls.push(url);
    }
  });
  return urls;
}

test('主机 tab 显示启用看板：id 升序、仅请求启用项、列表无 query 且只请求一次、无写入口', async ({
  page,
}) => {
  await installOutputRoutes(page, {
    list: monitorWidgetListFixture,
    details: { 103: outputFixture103, 105: outputFixture105 },
    readings: { 103: readingsFixture103, 105: readingsFixture105 },
  });
  const urls = await watchOutputRequests(page);
  await loginApi(page.request);
  await gotoHash(page, '#/monitor/hosts');
  await expect(page.getByTestId('monitor-widgets')).toBeVisible();
  const cards = page.getByTestId('monitor-widget');
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0)).toHaveAttribute('data-output-id', '103');
  await expect(cards.nth(1)).toHaveAttribute('data-output-id', '105');
  await expect(cards.nth(1)).toContainText('访问请求单值');
  await expect(page.getByTestId('monitor-widgets-more')).toHaveCount(0);
  await expect(page.getByRole('link', { name: '管理看板' })).toHaveAttribute('href', /\/ai$/);
  const widgets = page.getByTestId('monitor-widgets');
  await expect(widgets.locator('input, select, textarea, [role="switch"]')).toHaveCount(0);
  await expect(
    widgets.getByRole('button', { name: /采用|编辑|删除|停用|启用|保存|新建/ }),
  ).toHaveCount(0);
  await page.waitForTimeout(400);
  const listUrls = urls.filter((url) => /\/outputs(?:\?|$)/.test(url));
  expect(listUrls).toHaveLength(1);
  expect(listUrls[0]).toMatch(/\/api\/v1\/ai-workbench\/outputs$/);
  expect(urls.some((url) => /\/outputs\/106(?:\/|$)/.test(url))).toBe(false);
  expect(urls.some((url) => /\/outputs\/101(?:\/|$)/.test(url))).toBe(false);
  const detailIds = urls
    .map((url) => /\/outputs\/(\d+)(?:\/readings)?$/.exec(url)?.[1])
    .filter((value): value is string => Boolean(value))
    .map(Number);
  expect([...new Set(detailIds)].sort((a, b) => a - b)).toEqual([103, 105]);
  const hostCard = page.getByTestId(`host-card-${hostId}`);
  await expect(hostCard).toBeVisible();
  const box = await hostCard.boundingBox();
  expect(Math.round(box?.height ?? 0)).toBe(480);
});

test('超过 6 个启用组件只展示前 6 个并提示剩余数量', async ({ page }) => {
  const ids = [105, 110, 111, 112, 113, 114, 115];
  const list: OutputListItemFixture[] = [
    ...ids.map((id) => ({
      id,
      title: `看板 ${id}`,
      type: 'widget' as const,
      schedule: null,
      enabled: true,
      lastGeneratedAt: null,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
      scheduleDescription: null,
    })),
    {
      id: 116,
      title: '停用看板',
      type: 'widget',
      schedule: null,
      enabled: false,
      lastGeneratedAt: null,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
      scheduleDescription: null,
    },
    {
      id: 101,
      title: '报告',
      type: 'report',
      schedule: null,
      enabled: true,
      lastGeneratedAt: null,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
      scheduleDescription: null,
    },
  ];
  const details = Object.fromEntries(ids.map((id) => [id, widgetDetail(id, `看板 ${id}`)]));
  const readings = Object.fromEntries(ids.map((id) => [id, widgetReadings(id)]));
  await installOutputRoutes(page, { list, details, readings });
  const urls = await watchOutputRequests(page);
  await loginApi(page.request);
  await gotoHash(page, '#/monitor/hosts');
  const cards = page.getByTestId('monitor-widget');
  await expect(cards).toHaveCount(6);
  await expect(cards.nth(0)).toHaveAttribute('data-output-id', '105');
  await expect(cards.nth(5)).toHaveAttribute('data-output-id', '114');
  await expect(page.getByTestId('monitor-widgets-more')).toContainText('另有 1 个未展示');
  await page.waitForTimeout(300);
  expect(urls.some((url) => /\/outputs\/115(?:\/|$)/.test(url))).toBe(false);
  expect(urls.some((url) => /\/outputs\/116(?:\/|$)/.test(url))).toBe(false);
});

test('无启用组件时看板区不渲染且不请求详情与读数', async ({ page }) => {
  await installOutputRoutes(page, {
    list: [
      { ...monitorWidgetListFixture[1], id: 106, title: '停用看板', enabled: false },
      { ...monitorWidgetListFixture.find((item) => item.id === 101)! },
    ],
    details: { 106: outputFixture105 },
    readings: { 106: readingsFixture105 },
  });
  const urls = await watchOutputRequests(page);
  await loginApi(page.request);
  await gotoHash(page, '#/monitor/hosts');
  await expect(page.getByTestId('hosts-tab')).toBeVisible();
  await page.waitForTimeout(400);
  await expect(page.getByTestId('monitor-widgets')).toHaveCount(0);
  expect(urls.filter((url) => /\/outputs\/(\d+)/.test(url))).toHaveLength(0);
});

test('服务 tab 不请求也不渲染看板；回到主机 tab 才加载', async ({ page }) => {
  await installOutputRoutes(page, {
    list: monitorWidgetListFixture,
    details: { 103: outputFixture103, 105: outputFixture105 },
    readings: { 103: readingsFixture103, 105: readingsFixture105 },
  });
  const urls = await watchOutputRequests(page);
  await loginApi(page.request);
  await gotoHash(page, '#/monitor/services');
  await expect(page.getByTestId('services-summary-strip')).toBeVisible();
  await page.waitForTimeout(400);
  expect(urls).toHaveLength(0);
  await expect(page.getByTestId('monitor-widgets')).toHaveCount(0);
  await page.getByRole('tab', { name: '主机' }).click();
  await expect(page.getByTestId('monitor-widget')).toHaveCount(2);
  expect(urls.filter((url) => /\/outputs$/.test(url))).toHaveLength(1);
});

test('403 静默不渲染；区级 500 显示错误且重试可恢复、不拖累主机列表', async ({ page }) => {
  await installOutputRoutes(page, {
    list: { status: 403, json: { error: { code: 'forbidden', message: '无权限' } } },
  });
  const urls = await watchOutputRequests(page);
  await loginApi(page.request);
  await gotoHash(page, '#/monitor/hosts');
  await expect(page.getByTestId('hosts-tab')).toBeVisible();
  await page.waitForTimeout(400);
  await expect(page.getByTestId('monitor-widgets')).toHaveCount(0);
  await expect(page.getByTestId('monitor-widgets-error')).toHaveCount(0);
  expect(urls.filter((url) => /\/outputs\/\d+/.test(url))).toHaveLength(0);
});

test('区级 500 显示错误且重试可恢复、不拖累主机列表', async ({ page }) => {
  let attempt = 0;
  await installOutputRoutes(page, {
    list: () => {
      attempt += 1;
      return attempt === 1
        ? { status: 500, json: { error: { code: 'internal', message: '内部错误' } } }
        : monitorWidgetListFixture;
    },
    details: { 103: outputFixture103, 105: outputFixture105 },
    readings: { 103: readingsFixture103, 105: readingsFixture105 },
  });
  await loginApi(page.request);
  await gotoHash(page, '#/monitor/hosts');
  await expect(page.getByTestId('monitor-widgets-error')).toBeVisible();
  await expect(page.getByTestId('hosts-tab')).toBeVisible();
  await expect(page.getByTestId(`host-card-${hostId}`)).toBeVisible();
  await page.getByTestId('monitor-widgets').getByRole('button', { name: '重试' }).click();
  await expect(page.getByTestId('monitor-widget')).toHaveCount(2);
  await expect(page.getByTestId('monitor-widgets-error')).toHaveCount(0);
});

test('卡级详情失败只影响该卡，其他卡读数正常', async ({ page }) => {
  await installOutputRoutes(page, {
    list: monitorWidgetListFixture,
    details: {
      103: outputFixture103,
      105: { status: 500, json: { error: { code: 'internal', message: '内部错误' } } },
    },
    readings: { 103: readingsFixture103, 105: readingsFixture105 },
  });
  await loginApi(page.request);
  await gotoHash(page, '#/monitor/hosts');
  const cards = page.getByTestId('monitor-widget');
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0).getByTestId('monitor-widget-error')).toHaveCount(0);
  await expect(cards.nth(0).getByTestId('output-readings')).toBeVisible();
  await expect(cards.nth(1).getByTestId('monitor-widget-error')).toBeVisible();
  await expect(cards.nth(1)).toContainText('读数读取失败');
  await expect(page.getByTestId('monitor-widgets-error')).toHaveCount(0);
});

test('仪表盘 / 不展示看板也不请求产出列表', async ({ page }) => {
  await installOutputRoutes(page, { list: monitorWidgetListFixture });
  const urls = await watchOutputRequests(page);
  await loginApi(page.request);
  await gotoHash(page, '#/');
  await page.waitForTimeout(400);
  await expect(page.getByTestId('monitor-widgets')).toHaveCount(0);
  expect(urls).toHaveLength(0);
  await uninstallOutputRoutes(page);
});
