import { expect, test, type APIRequestContext } from '@playwright/test';
import { gotoHash, loginApi, uniqueSuffix } from '../helpers/e2e-helpers';

/*
 * 监控页最小 e2e：两 tab、主机卡片固定高度、接入信息脱敏、服务列表与旧路由回落。
 * 数据全部通过 API 以唯一前缀自建并在 afterAll 删除；不依赖真实外网目标。
 */
const PREFIX = `R2-T-E2E-${uniqueSuffix()}-`;
let api: APIRequestContext;
let hostId = 0;
let monitorId = 0;

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await playwright.request.newContext({ baseURL });
  await loginApi(api);
  const host = await api.post('/deck/api/hosts', {
    data: { name: `${PREFIX}host`, group: 'e2e', tags: ['lab'] },
  });
  expect(host.status(), await host.text()).toBe(201);
  hostId = (await host.json()).host.id;
  const monitor = await api.post('/deck/api/monitors', {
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
  monitorId = (await monitor.json()).monitor.id;
});

test.afterAll(async () => {
  if (monitorId) {
    await api.delete(`/deck/api/monitors/${monitorId}`, {
      data: { confirmName: `${PREFIX}mon` },
    });
  }
  if (hostId) {
    await api.delete(`/deck/api/hosts/${hostId}`, {
      data: { confirmName: `${PREFIX}host` },
    });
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
  expect(Math.round(box?.height ?? 0)).toBe(520);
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

test('390 单列主机卡高度 480 且无横向滚动', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await loginApi(page.request);
  await gotoHash(page, '#/monitor/hosts');
  const card = page.getByTestId(`host-card-${hostId}`);
  await expect(card).toBeVisible();
  const box = await card.boundingBox();
  expect(Math.round(box?.height ?? 0)).toBe(480);
  const overflow = await page.evaluate(
    () => document.scrollingElement!.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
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

test('接入信息三入口 390/900/1440：无横向溢出、按钮完整可见', async ({ page }) => {
  await loginApi(page.request);
  for (const [width, height] of [
    [390, 844],
    [900, 900],
    [1440, 900],
  ]) {
    await page.setViewportSize({ width, height });
    await gotoHash(page, '#/monitor/hosts');
    await page.getByTestId(`host-card-${hostId}`).getByTestId('host-access').click();
    const dialog = page.getByTestId('dialog-host-access');
    await expect(dialog.getByTestId('host-quick-access')).toBeVisible();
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
