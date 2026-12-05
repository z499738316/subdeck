import { e2eApiContext, expect, test, type APIRequestContext } from '../helpers/playwright';
import { gotoHash, loginApi, uniqueSuffix } from '../helpers/e2e-helpers';

/*
 * 监控页最小 e2e：两 tab、主机卡片固定高度、接入信息脱敏、服务列表与旧路由回落。
 * 数据全部通过 API 以唯一前缀自建并在 afterAll 删除；不依赖真实外网目标。
 */
const PREFIX = `R2-T-E2E-${uniqueSuffix()}-`;
let api: APIRequestContext;
let hostId = 0;
let monitorId = 0;
let upgradeHostId = 0;

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
  const host = await api.post('/deck/api/v1/hosts', {
    data: { name: `${PREFIX}host`, group: 'e2e', tags: ['lab'] },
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
  if (upgradeHostId) {
    await api.delete(
      `/deck/api/v1/hosts/${upgradeHostId}?confirmName=${encodeURIComponent(`${PREFIX}upgrade`)}`,
    );
  }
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

test('导航与两 tab：/monitor 规范化到主机，切服务更新 URL 且历史可后退', async ({ page }) => {
  await loginApi(page.request);
  await gotoHash(page, '#/monitor');
  await expect(page).toHaveURL(/#\/monitor\/hosts/);
  await expect(page.getByTestId('page-monitor')).toBeVisible();
  await expect(page.getByRole('tab', { name: '主机' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: '服务' }).click();
  await expect(page).toHaveURL(/#\/monitor\/services/);
  await expect(page.getByTestId('services-summary-strip')).toBeVisible();
  await page.getByRole('tab', { name: '主机' }).click();
  await expect(page).toHaveURL(/#\/monitor\/hosts/);
  await expect(page.getByTestId(`host-card-${hostId}`)).toBeVisible();
});

test('主机卡固定高度、接入信息默认脱敏且页面无完整 token', async ({ page }) => {
  await loginApi(page.request);
  await gotoHash(page, '#/monitor/hosts');
  const card = page.getByTestId(`host-card-${hostId}`);
  await expect(card).toBeVisible();
  const box = await card.boundingBox();
  expect(Math.round(box?.height ?? 0)).toBe(480);
  for (const [slot, height] of [
    ['head', 40],
    ['system', 44],
    ['metrics', 108],
    ['network', 68],
    ['optional', 64],
    ['footer', 66],
  ] as const) {
    const slotBox = await card.locator(`[data-slot="${slot}"]`).boundingBox();
    expect(Math.round(slotBox?.height ?? 0), slot).toBe(height);
  }
  const copyBox = await card.getByTestId('host-copy-short').boundingBox();
  const accessBox = await card.getByTestId('host-access').boundingBox();
  const historyBox = await card.getByTestId('host-history').boundingBox();
  const menuBox = await card.getByTestId('host-menu').boundingBox();
  for (const actionBox of [copyBox, accessBox, historyBox, menuBox]) {
    expect(Math.round(actionBox?.width ?? 0)).toBe(32);
    expect(Math.round(actionBox?.height ?? 0)).toBe(32);
  }
  await expect(card.getByTestId('host-agent-version')).toContainText('agent —');
  await expect(page.getByTestId('host-net-chart')).toHaveCount(0);
  await expect(card.getByTestId('host-net-up')).toBeVisible();
  await expect(card.getByTestId('host-net-out')).toBeVisible();
  await card.getByTestId('host-access').click();
  const dialog = page.getByTestId('dialog-host-access');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('host-quick-access')).toBeVisible();
  for (const testId of ['host-short-action', 'host-script-action', 'host-bundle-action']) {
    await expect(dialog.getByTestId(testId)).toBeDisabled();
  }
  await expect(dialog.getByTestId('host-quick-http-note')).toBeVisible();
  const html = await page.content();
  expect(html).not.toMatch(/hk_[A-Za-z0-9]{32,}/);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

test('非 HTTPS：卡片复制图标禁用且不生成，更多菜单提供完整命令', async ({ page }) => {
  await loginApi(page.request);
  await gotoHash(page, '#/monitor/hosts');
  const card = page.getByTestId(`host-card-${hostId}`);
  await expect(card).toBeVisible();
  const requests: string[] = [];
  const record = (request: { method(): string; url(): string }) => {
    if (/\/(install-link|install-command)$/.test(request.url())) {
      requests.push(`${request.method()} ${request.url()}`);
    }
  };
  page.on('request', record);
  const copy = card.getByTestId('host-copy-short');
  await expect(copy).toBeDisabled();
  await expect(copy).toHaveAttribute('title', '短命令需要 HTTPS');
  await expect(copy).toHaveAttribute('data-state', 'https');
  await expect(copy).toHaveAttribute('data-disabled-reason', 'https');
  const describedBy = await copy.getAttribute('aria-describedby');
  await expect(page.locator(`#${describedBy}`)).toContainText('短命令需要 HTTPS');

  await card.getByTestId('host-menu').click();
  await expect(page.getByRole('menuitem')).toHaveText([
    '复制完整命令',
    '编辑',
    '轮换 token',
    '删除主机',
  ]);
  await page.getByTestId('host-menu-copy-full').click();
  await expect(page.getByTestId('dialog-host-http-confirm')).toBeVisible();
  await page.getByRole('button', { name: '取消' }).click();
  await expect(page.getByTestId('dialog-host-http-confirm')).toBeHidden();
  expect(requests).toEqual([]);
  page.off('request', record);
});

test('响应式 390/900/1440：卡高 440/480/480、按钮 40/32/32 且无横向滚动', async ({ page }) => {
  await loginApi(page.request);
  const viewports = [
    { width: 390, height: 844, card: 440, button: 40 },
    { width: 900, height: 900, card: 480, button: 32 },
    { width: 1440, height: 900, card: 480, button: 32 },
  ];
  for (const viewport of viewports) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await gotoHash(page, '#/monitor/hosts');
    const card = page.getByTestId(`host-card-${hostId}`);
    await expect(card).toBeVisible();
    const box = await card.boundingBox();
    expect(Math.round(box?.height ?? 0), `${viewport.width} 卡高`).toBe(viewport.card);
    if (viewport.width === 390) {
      const systemBox = await card.locator('[data-slot="system"]').boundingBox();
      expect(Math.round(systemBox?.height ?? 0)).toBe(42);
    }
    for (const testId of ['host-copy-short', 'host-access', 'host-menu']) {
      const actionBox = await card.getByTestId(testId).boundingBox();
      expect(Math.round(actionBox?.width ?? 0), `${viewport.width} ${testId}`).toBe(
        viewport.button,
      );
      expect(Math.round(actionBox?.height ?? 0), `${viewport.width} ${testId}`).toBe(
        viewport.button,
      );
    }
    const overflow = await page.evaluate(
      () => document.scrollingElement!.scrollWidth - window.innerWidth,
    );
    expect(overflow, `${viewport.width} 横向溢出`).toBeLessThanOrEqual(0);
  }
});

// 构造严格低于 latest 的上一版本（三段数字，避免出现负数/高于 latest 的版本）：
// patch>0 → x.y.(patch-1)；patch=0 且 minor>0 → x.(minor-1).9；
// patch=0 且 minor=0 → (major-1).9.9；major=0 时退化为 0.0.0（当前采集器版本 ≥1，不会触发）。
function previousVersion(latest: string): string {
  const [major, minor, patch] = latest.split('.').map(Number);
  if (patch > 0) return `${major}.${minor}.${patch - 1}`;
  if (minor > 0) return `${major}.${minor - 1}.9`;
  if (major > 0) return `${major - 1}.9.9`;
  return '0.0.0';
}

async function createReportableHost(): Promise<{ id: number; token: string; latest: string }> {
  const created = await api.post('/deck/api/v1/hosts', {
    data: { name: `${PREFIX}upgrade`, group: 'e2e' },
  });
  expect(created.status(), await created.text()).toBe(201);
  const host = (await created.json()).data;
  upgradeHostId = host.id;
  const tokenResponse = await api.post(`/deck/api/v1/hosts/${host.id}/secrets/token/reveal`, {
    data: {},
  });
  const { token } = (await tokenResponse.json()).data;
  const latestResponse = await api.get('/deck/api/v1/hosts');
  const latest: string = (await latestResponse.json()).meta.agentLatestVersion;
  return { id: host.id, token, latest };
}

function reportPayload(agentVersion: string) {
  return {
    ts: Math.floor(Date.now() / 1000),
    cpu_pct: 10,
    load1: 0.1,
    load5: 0.2,
    load15: 0.3,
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
    ip: '192.0.2.21',
    agent_version: agentVersion,
    cpu_cores: 4,
    virt: 'kvm',
    latency_ms: 12,
    packet_loss_pct: 0,
  };
}

function reportVersion(token: string, agentVersion: string) {
  return api.post('/deck/api/host/report', {
    headers: { authorization: `Bearer ${token}` },
    data: reportPayload(agentVersion),
  });
}

test('低版本上报：卡片显示可升级，接入信息出现升级提示', async ({ page }) => {
  await loginApi(page.request);
  const { id, token, latest } = await createReportableHost();
  try {
    const lower = previousVersion(latest);
    const reported = await reportVersion(token, lower);
    expect(reported.status(), await reported.text()).toBe(200);

    await gotoHash(page, '#/monitor/hosts');
    const card = page.getByTestId(`host-card-${id}`);
    await expect(card).toBeVisible();
    await expect(card.getByTestId('host-agent-version')).toContainText(
      `agent ${lower} · 可升级 ${latest}`,
    );
    await expect(card.getByTestId('host-agent-upgrade')).toBeVisible();
    await card.getByTestId('host-access').click();
    const dialog = page.getByTestId('dialog-host-access');
    const notice = dialog.getByTestId('host-upgrade-notice');
    await expect(notice).toBeVisible();
    await expect(notice).toHaveAttribute('data-current-version', lower);
    await expect(notice).toHaveAttribute('data-latest-version', latest);
    await expect(notice).toContainText(`可升级 ${latest}（当前 ${lower}）`);
    await expect(notice).toContainText('重新执行安装命令即升级；可在「自动升级」中开启');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  } finally {
    await api.delete(
      `/deck/api/v1/hosts/${id}?confirmName=${encodeURIComponent(`${PREFIX}upgrade`)}`,
    );
    upgradeHostId = 0;
  }
});

test('服务列表行与旧路由回落：/services、/hosts 落到资源首页', async ({ page }) => {
  await loginApi(page.request);
  await gotoHash(page, '#/monitor/services');
  await expect(page.getByTestId(`monitor-row-${monitorId}`)).toBeVisible();
  for (const hash of ['#/services', '#/services/family', '#/services/clients', '#/hosts']) {
    await gotoHash(page, hash);
    await expect(page).toHaveURL(/#\/$/);
    await expect(page.getByTestId('page-resources')).toBeVisible();
  }
});

test('接入信息三入口 390/900/1440：无横向溢出、按钮完整可见、高级可展开', async ({ page }) => {
  await loginApi(page.request);
  for (const [width, height] of [
    [390, 844],
    [900, 900],
    [1440, 900],
  ]) {
    await page.setViewportSize({ width, height });
    await gotoHash(page, '#/monitor/hosts');
    const card = page.getByTestId(`host-card-${hostId}`);
    await expect(card).toBeVisible();
    const cardBox = await card.boundingBox();
    expect(Math.round(cardBox?.height ?? 0), `${width} card height`).toBe(width < 720 ? 440 : 480);
    await card.getByTestId('host-access').click();
    const dialog = page.getByTestId('dialog-host-access');
    await expect(dialog.getByTestId('host-quick-access')).toBeVisible();
    await expect(dialog.getByTestId('host-quick-short')).toContainText('仅能成功打开一次');
    await expect(dialog.getByTestId('host-quick-short')).toContainText(
      '勿在聊天或浏览器预览（打开即消耗）',
    );
    await expect(dialog.getByTestId('host-quick-short')).toContainText(
      '执行报 404 或安装失败时再重新生成',
    );
    await expect(dialog.getByTestId('host-token-panel')).toBeVisible();
    await expect(dialog.getByTestId('host-advanced')).toHaveAttribute('aria-expanded', 'false');
    await dialog.getByTestId('host-advanced').click();
    await expect(dialog.getByTestId('host-advanced-content')).toBeVisible();
    await expect(dialog.getByTestId('host-install-troubleshoot')).toContainText('noexec');
    await expect(dialog.getByTestId('host-install-troubleshoot')).toContainText('TMPDIR');
    const overflow = await page.evaluate(
      () => document.scrollingElement!.scrollWidth - window.innerWidth,
    );
    expect(overflow, `${width} overflow`).toBeLessThanOrEqual(0);
    for (const testId of ['host-short-action', 'host-script-action', 'host-bundle-action']) {
      const box = await dialog.getByTestId(testId).boundingBox();
      expect(box, `${width} ${testId}`).not.toBeNull();
      expect(box!.width, `${width} ${testId} width`).toBeGreaterThan(0);
      expect(box!.x, `${width} ${testId} x`).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width, `${width} ${testId} right`).toBeLessThanOrEqual(width + 1);
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  }
});

test('接入信息高级与 token 行：排查文案可见、轮换确认可取消', async ({ page }) => {
  await loginApi(page.request);
  await gotoHash(page, '#/monitor/hosts');
  const card = page.getByTestId(`host-card-${hostId}`);
  await expect(card).toBeVisible();
  await card.getByTestId('host-access').click();
  const dialog = page.getByTestId('dialog-host-access');
  await expect(dialog.getByTestId('host-advanced-content')).toBeHidden();
  await dialog.getByTestId('host-advanced').click();
  await dialog.getByTestId('host-install-details').click();
  await expect(dialog.getByTestId('host-install-nosudo')).toContainText('需要 root 或 sudo');
  await expect(dialog.getByTestId('host-install-noexec')).toContainText('临时目录不可执行');
  const rotateRequests: string[] = [];
  const record = (request: { method(): string; url(): string }) => {
    if (/\/rotate$/.test(request.url()))
      rotateRequests.push(`${request.method()} ${request.url()}`);
  };
  page.on('request', record);
  await dialog.getByTestId('host-token-rotate').click();
  const rotate = page.getByTestId('dialog-host-rotate');
  await expect(rotate).toBeVisible();
  await expect(rotate).toContainText('旧 token');
  await rotate.getByRole('button', { name: '取消' }).click();
  await expect(rotate).toBeHidden();
  expect(rotateRequests).toEqual([]);
  page.off('request', record);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});
