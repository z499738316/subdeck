import { e2eApiContext, expect, test, type APIRequestContext } from '../helpers/playwright';
import { gotoHash, loginApi, uniqueSuffix } from '../helpers/e2e-helpers';

/*
 * 真实 VictoriaMetrics 端到端（AC-04/05，可选）：
 * 仅在显式设置 E2E_VM_URL 且 E2E_VM_ENABLED=1 时运行；默认 e2e 跳过。
 * server 由 playwright webServer 以同一 E2E_VM_URL 启动；本文件通过真实上报写入
 * 一条主机样本，等 API 可见后打开历史对话框，验证 24h/7d/30d 不再显示空态。
 * 不连接生产 VM；主机使用唯一前缀并在 afterAll 删除。
 */
const PREFIX = `T2-RVM-${uniqueSuffix()}-`;
const REAL_VM = Boolean(process.env.E2E_VM_URL) && process.env.E2E_VM_ENABLED === '1';
const HOST_NAME = `${PREFIX}host`;

function reportPayload() {
  return {
    ts: Math.floor(Date.now() / 1000) - 120,
    cpu_pct: 47.5,
    load1: 0.4,
    load5: 0.5,
    load15: 0.6,
    mem_total_bytes: 8_000_000_000,
    mem_used_bytes: 3_200_000_000,
    disk_total_bytes: 100_000_000_000,
    disk_used_bytes: 25_000_000_000,
    net_rx_total_bytes: 100_000,
    net_tx_total_bytes: 200_000,
    uptime_seconds: 3600,
    os: 'Debian',
    os_version: '13',
    arch: 'amd64',
    ip: '192.0.2.31',
    agent_version: '9.9.9',
    cpu_cores: 4,
    virt: 'kvm',
    latency_ms: 12,
    packet_loss_pct: 0,
  };
}

async function createHostAndReport(api: APIRequestContext): Promise<number> {
  const created = await api.post('/deck/api/v1/hosts', {
    data: { name: HOST_NAME, group: 't2-real-vm' },
  });
  expect(created.status(), await created.text()).toBe(201);
  const hostId: number = (await created.json()).data.id;
  const tokenResponse = await api.post(`/deck/api/v1/hosts/${hostId}/secrets/token/reveal`, {
    data: {},
  });
  const { token } = (await tokenResponse.json()).data;
  const reported = await api.post('/deck/api/host/report', {
    headers: { authorization: `Bearer ${token}` },
    data: reportPayload(),
  });
  expect(reported.status(), await reported.text()).toBe(200);
  return hostId;
}

async function waitMetricsVisible(api: APIRequestContext, hostId: number) {
  // 真实 VM 写入到可查询有延迟（flush + latency offset），轮询 1h API 至可见。
  await expect
    .poll(
      async () => {
        const response = await api.get(`/deck/api/v1/hosts/${hostId}/metrics?range=1h`);
        if (response.status() !== 200) return 0;
        const body = await response.json();
        return Array.isArray(body.data?.series) ? body.data.series.length : 0;
      },
      { timeout: 45_000, intervals: [500, 1000, 2000] },
    )
    .toBeGreaterThan(0);
}

test.describe('真实 VictoriaMetrics 历史对话框', () => {
  test.skip(!REAL_VM, '未设置 E2E_VM_URL/E2E_VM_ENABLED=1，跳过真实 VM 用例');

  let api: APIRequestContext;
  let hostId = 0;

  test.beforeAll(async ({ playwright, baseURL }) => {
    api = await e2eApiContext(playwright, baseURL);
    await loginApi(api);
    hostId = await createHostAndReport(api);
    await waitMetricsVisible(api, hostId);
  });

  test.afterAll(async () => {
    if (hostId) {
      await api.delete(`/deck/api/v1/hosts/${hostId}?confirmName=${encodeURIComponent(HOST_NAME)}`);
    }
    await api.dispose();
  });

  test('真实样本：默认 24h 与 7d/30d 均显示图表而不是空态', async ({ page }) => {
    await loginApi(page.request);
    await gotoHash(page, '#/monitor/hosts');
    const card = page.getByTestId(`host-card-${hostId}`);
    await expect(card).toBeVisible();
    await card.getByTestId('host-history').click();
    const dialog = page.getByTestId('host-history-dialog');
    await expect(dialog).toHaveAttribute('data-state', 'ready');
    await expect(dialog).not.toContainText('暂无历史数据');
    await expect(page.getByTestId('history-chart-cpu')).toBeVisible();
    await expect(page.getByTestId('history-summary-cpu')).toContainText('47.5');

    for (const range of ['7d', '30d'] as const) {
      await page.getByTestId(`history-range-${range}`).click();
      await expect(dialog).toHaveAttribute('data-range', range);
      await expect(dialog).toHaveAttribute('data-state', 'ready');
      await expect(dialog).not.toContainText('暂无历史数据');
      await expect(page.getByTestId('history-chart-cpu')).toBeVisible();
      await expect(page.getByTestId('history-summary-cpu')).toContainText('47.5');
    }
  });
});
