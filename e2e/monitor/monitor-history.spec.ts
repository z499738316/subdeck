import {
  e2eApiContext,
  expect,
  test,
  type APIRequestContext,
  type Page,
} from '../helpers/playwright';
import { gotoHash, loginApi, uniqueSuffix } from '../helpers/e2e-helpers';

/*
 * 历史对话框 e2e（AC-05/06）：默认 e2e 实例 VM_ENABLED=0，
 * 入口可见、打开为未启用态；成功/错误态用 route fixture 注入（仅 UI，不代表真实数据）。
 * 不新增真实目标、不写生产数据；主机与 TCP 监控用唯一前缀自建并在 afterAll 删除。
 */
const PREFIX = `T2-HIST-${uniqueSuffix()}-`;
let api: APIRequestContext;
let hostId = 0;
let monitorId = 0;

const HOST_METRICS = {
  enabled: true,
  range: '24h',
  step: 300,
  latencyOffsetSeconds: 10,
  series: [
    {
      metric: 'subdeck_host_cpu_percent',
      points: [
        [1733300000, 12.3],
        [1733300300, 13.1],
      ],
    },
    {
      metric: 'subdeck_host_load1',
      points: [
        [1733300000, 0.4],
        [1733300300, 0.6],
      ],
    },
    {
      metric: 'subdeck_host_memory_used_bytes',
      points: [
        [1733300000, 300],
        [1733300300, 400],
      ],
    },
    {
      metric: 'subdeck_host_memory_total_bytes',
      points: [
        [1733300000, 1000],
        [1733300300, 1000],
      ],
    },
    {
      metric: 'subdeck_host_network_receive_bytes_per_second',
      points: [
        [1733300000, 1024],
        [1733300300, 2048],
      ],
    },
    {
      metric: 'subdeck_host_latency_ms',
      points: [
        [1733300000, 18],
        [1733300300, 24],
      ],
    },
    { metric: 'subdeck_host_packet_loss_percent', points: [[1733300300, 0]] },
  ],
};

const MONITOR_METRICS = {
  enabled: true,
  range: '24h',
  step: 300,
  latencyOffsetSeconds: 10,
  series: [
    { metric: 'subdeck_service_availability_percent', points: [[1733300000, 100]] },
    { metric: 'subdeck_service_latency_ms', points: [[1733300000, 20]] },
  ],
};

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
  const host = await api.post('/deck/api/v1/hosts', {
    data: { name: `${PREFIX}host`, group: 'e2e' },
  });
  expect(host.status(), await host.text()).toBe(201);
  hostId = (await host.json()).data.id;
  const monitor = await api.post('/deck/api/v1/monitors', {
    data: {
      name: `${PREFIX}mon`,
      type: 'tcp',
      target: '192.0.2.10:9',
      intervalSeconds: 300,
      timeoutSeconds: 1,
      retries: 0,
      group: 'e2e',
    },
  });
  expect(monitor.status(), await monitor.text()).toBe(201);
  monitorId = (await monitor.json()).data.id;
});

test.afterAll(async () => {
  if (monitorId) {
    await api.delete(
      `/deck/api/v1/monitors/${monitorId}?confirmName=${encodeURIComponent(`${PREFIX}mon`)}`,
    );
  }
  if (hostId) {
    await api.delete(
      `/deck/api/v1/hosts/${hostId}?confirmName=${encodeURIComponent(`${PREFIX}host`)}`,
    );
  }
  await api.dispose();
});

async function openHostHistory(page: Page) {
  await loginApi(page.request);
  await gotoHash(page, '#/monitor/hosts');
  const card = page.getByTestId(`host-card-${hostId}`);
  await expect(card).toBeVisible();
  await card.getByTestId('host-history').click();
  return card;
}

test('默认未启用：入口可见、打开显示未启用态、无范围组、卡高不变', async ({ page }) => {
  const card = await openHostHistory(page);
  const dialog = page.getByTestId('host-history-dialog');
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('history-disabled')).toBeVisible();
  await expect(page.getByTestId('history-disabled')).toContainText('长期历史未启用');
  await expect(page.getByTestId('history-range')).toHaveCount(0);
  await expect(page.getByTestId('history-retry')).toHaveCount(0);
  const box = await card.boundingBox();
  expect(Math.round(box?.height ?? 0)).toBe(480);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(card.getByTestId('host-history')).toBeFocused();
});

test('成功态：7 组、默认 24h、延迟提示 10 秒、范围切换与键盘关闭（深浅色）', async ({ page }) => {
  await page.addInitScript({
    content: "localStorage.setItem('subdeck:theme', 'auto');",
  });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.route(`**/deck/api/v1/hosts/${hostId}/metrics*`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: HOST_METRICS }),
    }),
  );
  const card = await openHostHistory(page);
  const dialog = page.getByTestId('host-history-dialog');
  await expect(dialog).toHaveAttribute('data-state', 'ready');
  await expect(page.getByTestId('history-range-24h')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('history-lag-note')).toContainText('最新点可能延迟约 10 秒');
  for (const key of ['cpu', 'load', 'memory', 'disk', 'network', 'latency', 'loss']) {
    await expect(page.getByTestId(`history-chart-${key}`)).toBeVisible();
  }
  await expect(page.getByTestId('history-summary-cpu')).toContainText('最近 13.1%');
  const darkBg = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--color-bg'),
  );
  expect(darkBg.trim().length).toBeGreaterThan(0);
  await page.getByTestId('history-range-7d').click();
  await expect(dialog).toHaveAttribute('data-range', '7d');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(card.getByTestId('host-history')).toBeFocused();
});

test('浅色/深色：对话框背景使用 token 且两种主题不同', async ({ page }) => {
  await page.addInitScript({
    content: "localStorage.setItem('subdeck:theme', 'auto');",
  });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.route(`**/deck/api/v1/hosts/${hostId}/metrics*`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: HOST_METRICS }),
    }),
  );
  await openHostHistory(page);
  await expect(page.getByTestId('history-chart-cpu')).toBeVisible();
  const dark = await page.evaluate(() => {
    const dialog = document.querySelector('[data-testid="host-history-dialog"]');
    return dialog ? getComputedStyle(dialog).backgroundColor : '';
  });
  expect(dark).not.toBe('rgba(0, 0, 0, 0)');
  await page.keyboard.press('Escape');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.reload();
  await openHostHistory(page);
  await expect(page.getByTestId('history-chart-cpu')).toBeVisible();
  const light = await page.evaluate(() => {
    const dialog = document.querySelector('[data-testid="host-history-dialog"]');
    return dialog ? getComputedStyle(dialog).backgroundColor : '';
  });
  expect(light).not.toBe('rgba(0, 0, 0, 0)');
  expect(light).not.toBe(dark);
});

test('900/1440 两列布局：无横向溢出、网络组通栏', async ({ page }) => {
  await page.route(`**/deck/api/v1/hosts/${hostId}/metrics*`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: HOST_METRICS }),
    }),
  );
  for (const width of [900, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await openHostHistory(page);
    await expect(page.getByTestId('history-chart-cpu')).toBeVisible();
    const layout = await page.evaluate(() => {
      const grid = document.querySelector('[data-testid="history-grid"]');
      const network = document.querySelector('[data-testid="history-chart-network"]');
      const cpu = document.querySelector('[data-testid="history-chart-cpu"]');
      const columns = grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').length : 0;
      return {
        columns,
        networkWidth: Math.round(network?.getBoundingClientRect().width ?? 0),
        cpuWidth: Math.round(cpu?.getBoundingClientRect().width ?? 0),
        doc: document.documentElement.scrollWidth,
        win: window.innerWidth,
      };
    });
    expect(layout.columns, `${width}px 应为两列`).toBe(2);
    expect(layout.doc).toBeLessThanOrEqual(layout.win);
    expect(layout.networkWidth).toBeGreaterThan(layout.cpuWidth * 1.5);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('host-history-dialog')).toBeHidden();
  }
});

test('错误态：固定文案 + 重试；不遮挡主机卡', async ({ page }) => {
  await page.route(`**/deck/api/v1/hosts/${hostId}/metrics*`, (route) =>
    route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({
        error: {
          code: 'vm_unavailable',
          message: '长期历史暂不可用',
          fieldErrors: [],
          requestId: 'r1-e2e',
        },
      }),
    }),
  );
  const card = await openHostHistory(page);
  const error = page.getByTestId('history-error');
  await expect(error).toBeVisible();
  await expect(error).toContainText('长期历史暂不可用');
  await expect(page.getByTestId('history-retry')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('host-history-dialog')).toBeHidden();
  await expect(card).toBeVisible();
});

test('390 全屏：单列图表、无横向滚动、范围组不撑破视口', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route(`**/deck/api/v1/hosts/${hostId}/metrics*`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: HOST_METRICS }),
    }),
  );
  await openHostHistory(page);
  await expect(page.getByTestId('history-chart-cpu')).toBeVisible();
  const overflow = await page.evaluate(() => ({
    doc: document.documentElement.scrollWidth,
    win: window.innerWidth,
  }));
  expect(overflow.doc).toBeLessThanOrEqual(overflow.win);
  const dialog = page.getByTestId('host-history-dialog');
  const box = await dialog.boundingBox();
  expect(Math.round(box?.width ?? 0)).toBe(390);
});

test('服务详情历史入口：首个操作按钮；TCP 只有可用率/响应时间组', async ({ page }) => {
  await page.route(`**/deck/api/v1/monitors/${monitorId}/metrics*`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: MONITOR_METRICS }),
    }),
  );
  await loginApi(page.request);
  await gotoHash(page, '#/monitor/services');
  await page.getByTestId(`monitor-expand-${monitorId}`).click();
  const detail = page.getByTestId(`monitor-detail-${monitorId}`);
  await expect(detail).toBeVisible();
  const history = detail.getByTestId('monitor-history');
  await expect(history).toHaveAttribute('aria-label', `历史：${PREFIX}mon`);
  await history.click();
  const dialog = page.getByTestId('monitor-history-dialog');
  await expect(dialog).toHaveAttribute('data-state', 'ready');
  await expect(page.getByTestId('history-chart-availability')).toBeVisible();
  await expect(page.getByTestId('history-chart-latency')).toBeVisible();
  await expect(page.getByTestId('history-chart-http')).toHaveCount(0);
  await expect(page.getByTestId('history-chart-cert')).toHaveCount(0);

  // Esc 只关闭历史对话框：父级详情保持展开，焦点回到历史按钮（AC-06 / 01 §7.5）。
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(detail).toBeVisible();
  await expect(page.getByTestId(`monitor-expand-${monitorId}`)).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  await expect(history).toBeFocused();
});
