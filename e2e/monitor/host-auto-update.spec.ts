import {
  e2eApiContext,
  expect,
  test,
  type APIRequestContext,
  type Page,
} from '../helpers/playwright';
import { gotoHash, loginApi, uniqueSuffix } from '../helpers/e2e-helpers';

/*
 * 主机自动升级（2.9.0 / AC-01、AC-02、AC-03、AC-08、AC-11、AC-12）。
 * 两个主机全部通过 API 自建（唯一前缀），afterAll 删除；不连接真实外网，
 * 不真实触发采集器升级（宿主环境无产物/签名），只验证管理端交互与状态。
 */
const PREFIX = `R2-T-AU-${uniqueSuffix()}-`;
let api: APIRequestContext;
let hostA = { id: 0, name: '' };
let hostB = { id: 0, name: '' };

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
    arch: 'x86_64',
    ip: '192.0.2.31',
    agent_version: agentVersion,
    cpu_cores: 4,
    virt: 'kvm',
    latency_ms: 12,
    packet_loss_pct: 0,
  };
}

async function createHost(suffix: string) {
  const name = `${PREFIX}${suffix}`;
  const created = await api.post('/deck/api/v1/hosts', { data: { name, group: 'e2e' } });
  expect(created.status(), await created.text()).toBe(201);
  const host = (await created.json()).data;
  const tokenResponse = await api.post(`/deck/api/v1/hosts/${host.id}/secrets/token/reveal`, {
    data: {},
  });
  const { token } = (await tokenResponse.json()).data;
  const reported = await api.post('/deck/api/host/report', {
    headers: { authorization: `Bearer ${token}` },
    data: reportPayload('2.8.9'),
  });
  expect(reported.status(), await reported.text()).toBe(200);
  return { id: host.id as number, name };
}

async function openAccess(page: Page, id: number) {
  await page.getByTestId(`host-card-${id}`).getByTestId('host-access').click();
  const dialog = page.getByTestId('dialog-host-access');
  await expect(dialog).toBeVisible();
  return dialog;
}

async function openEdit(page: Page, id: number) {
  await page.getByTestId(`host-card-${id}`).getByTestId('host-menu').click();
  await page.getByTestId('host-menu-edit').click();
  const dialog = page.getByTestId('dialog-host-form');
  await expect(dialog).toBeVisible();
  return dialog;
}

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
  hostA = await createHost('a');
  hostB = await createHost('b');
});

test.afterAll(async () => {
  for (const host of [hostA, hostB]) {
    if (host.id) {
      await api.delete(
        `/deck/api/v1/hosts/${host.id}?confirmName=${encodeURIComponent(host.name)}`,
      );
    }
  }
  await api.dispose();
});

test('默认关闭：卡片/接入信息/编辑三处为关，创建态无开关，旧采集器与非 HTTPS 提示可见', async ({
  page,
}) => {
  await loginApi(page.request);
  await gotoHash(page, '#/monitor/hosts');

  const card = page.getByTestId(`host-card-${hostA.id}`);
  const mark = card.getByTestId('host-auto-update');
  await expect(mark).toHaveAttribute('data-state', 'off');
  await expect(mark).toHaveText('自动升级 关');

  const access = await openAccess(page, hostA.id);
  const panel = access.getByTestId('host-auto-update-section');
  await expect(panel).toHaveAttribute('data-state', 'off');
  await expect(panel.getByTestId('host-auto-update-state')).toHaveText('自动升级 关');
  await expect(panel.getByTestId('host-auto-update-last')).toHaveText('最近：暂无升级记录');
  await expect(panel.getByTestId('host-auto-update-support-hint')).toContainText(
    '当前采集器不支持自动升级',
  );
  await expect(panel.getByTestId('host-auto-update-https-hint')).toContainText(
    '自动升级要求主机以 HTTPS 访问 Subdeck',
  );
  await expect(panel.getByTestId('host-auto-update-switch')).toHaveAttribute(
    'aria-checked',
    'false',
  );
  await page.keyboard.press('Escape');
  await expect(access).toBeHidden();

  const edit = await openEdit(page, hostA.id);
  await expect(edit.getByTestId('host-form-auto-update')).toBeVisible();
  await expect(edit.getByTestId('field-host-auto-update')).toHaveAttribute('aria-checked', 'false');
  await page.keyboard.press('Escape');
  await expect(edit).toBeHidden();

  await page.getByRole('button', { name: '新增主机' }).click();
  const create = page.getByTestId('dialog-host-form');
  await expect(create).toBeVisible();
  await expect(create.getByTestId('host-form-auto-update')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(create).toBeHidden();
});

test('开启确认与按主机独立：取消不发请求，确认只发一次 PUT，B 不受影响', async ({ page }) => {
  await loginApi(page.request);
  await gotoHash(page, '#/monitor/hosts');
  const requests: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'PUT' && request.url().includes(`/api/v1/hosts/${hostA.id}`)) {
      requests.push(request.postData() || '');
    }
  });

  const access = await openAccess(page, hostA.id);
  const panel = access.getByTestId('host-auto-update-section');
  await panel.getByTestId('host-auto-update-switch').click();
  const confirm = page.getByTestId('dialog-host-auto-update');
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText('以 root 权限运行');
  await expect(confirm).toContainText('HTTPS 同源');
  await expect(confirm).toContainText('SHA-256');
  await expect(confirm).toContainText('Ed25519');
  await expect(confirm).toContainText('失败保留旧版本');
  await expect(confirm).toContainText('不提供远程命令');
  await expect(confirm.getByTestId('host-auto-update-cancel')).toBeFocused();

  await confirm.getByTestId('host-auto-update-cancel').click();
  await expect(confirm).toBeHidden();
  await expect(panel.getByTestId('host-auto-update-state')).toHaveText('自动升级 关');
  await page.waitForTimeout(300);
  expect(requests).toHaveLength(0);

  await panel.getByTestId('host-auto-update-switch').click();
  const [response] = await Promise.all([
    page.waitForResponse(
      (item) =>
        item.request().method() === 'PUT' && item.url().includes(`/api/v1/hosts/${hostA.id}`),
    ),
    page.getByTestId('host-auto-update-confirm').click(),
  ]);
  expect(response.status()).toBe(200);
  expect(JSON.parse(requests.at(-1) || '{}')).toEqual({ autoUpdate: true });
  await expect(page.getByTestId('dialog-host-auto-update')).toBeHidden();
  await expect(panel.getByTestId('host-auto-update-state')).toHaveText('自动升级 开');
  await page.keyboard.press('Escape');

  const cardA = page.getByTestId(`host-card-${hostA.id}`);
  await expect(cardA.getByTestId('host-auto-update')).toHaveAttribute('data-state', 'on');
  await expect(cardA.getByTestId('host-auto-update')).toHaveText('自动升级 开');
  await expect(
    page.getByTestId(`host-card-${hostB.id}`).getByTestId('host-auto-update'),
  ).toHaveText('自动升级 关');
});

test('关闭立即生效：不弹确认、只发 PUT autoUpdate:false，卡片回到关', async ({ page }) => {
  await loginApi(page.request);
  await gotoHash(page, '#/monitor/hosts');
  const access = await openAccess(page, hostA.id);
  const panel = access.getByTestId('host-auto-update-section');
  await expect(panel.getByTestId('host-auto-update-state')).toHaveText('自动升级 开');

  const [response] = await Promise.all([
    page.waitForResponse(
      (item) =>
        item.request().method() === 'PUT' && item.url().includes(`/api/v1/hosts/${hostA.id}`),
    ),
    panel.getByTestId('host-auto-update-switch').click(),
  ]);
  expect(response.status()).toBe(200);
  expect(JSON.parse(response.request().postData() || '{}')).toEqual({ autoUpdate: false });
  await expect(page.getByTestId('dialog-host-auto-update')).toHaveCount(0);
  await expect(panel.getByTestId('host-auto-update-state')).toHaveText('自动升级 关');
  await page.keyboard.press('Escape');
  await expect(
    page.getByTestId(`host-card-${hostA.id}`).getByTestId('host-auto-update'),
  ).toHaveText('自动升级 关');
});

test('编辑保存 gate：off→on 取消不提交且开关回退，确认后同次提交 autoUpdate', async ({ page }) => {
  await loginApi(page.request);
  await gotoHash(page, '#/monitor/hosts');
  const requests: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'PUT' && request.url().includes(`/api/v1/hosts/${hostA.id}`)) {
      requests.push(request.postData() || '');
    }
  });

  const edit = await openEdit(page, hostA.id);
  const toggle = edit.getByTestId('field-host-auto-update');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await edit.getByRole('button', { name: '保存修改' }).click();
  const confirm = page.getByTestId('dialog-host-auto-update');
  await expect(confirm).toBeVisible();
  await confirm.getByTestId('host-auto-update-cancel').click();
  await expect(confirm).toBeHidden();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await page.waitForTimeout(300);
  expect(requests).toHaveLength(0);

  await toggle.click();
  await edit.getByRole('button', { name: '保存修改' }).click();
  const [response] = await Promise.all([
    page.waitForResponse(
      (item) =>
        item.request().method() === 'PUT' && item.url().includes(`/api/v1/hosts/${hostA.id}`),
    ),
    page.getByTestId('host-auto-update-confirm').click(),
  ]);
  expect(response.status()).toBe(200);
  const body = JSON.parse(requests.at(-1) || '{}');
  expect(body.autoUpdate).toBe(true);
  expect(body.name).toBe(hostA.name);
  await expect(page.getByTestId('dialog-host-form')).toBeHidden();
});

test('390px：卡片高 440、无横向溢出，面板与确认框可读', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  await loginApi(page.request);
  await gotoHash(page, '#/monitor/hosts');

  const card = page.getByTestId(`host-card-${hostA.id}`);
  await expect(card).toBeVisible();
  const box = await card.boundingBox();
  expect(Math.round(box?.height ?? 0)).toBe(440);
  expect(
    await page.evaluate(() => document.scrollingElement?.scrollWidth === window.innerWidth),
  ).toBe(true);
  await expect(card.getByTestId('host-auto-update')).toBeVisible();

  const access = await openAccess(page, hostA.id);
  await expect(access.getByTestId('host-auto-update-section')).toBeVisible();
  expect(
    await page.evaluate(() => document.scrollingElement?.scrollWidth === window.innerWidth),
  ).toBe(true);
  await page.keyboard.press('Escape');
  expect(consoleErrors).toEqual([]);
});
