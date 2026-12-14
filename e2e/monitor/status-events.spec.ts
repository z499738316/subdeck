import { e2eApiContext, expect, test, type APIRequestContext } from '../helpers/playwright';
import { gotoHash, loginApi, uniqueSuffix } from '../helpers/e2e-helpers';

/*
 * 4.10.0 服务工具栏「事件与维护」：390/900/1440 无横向溢出、创建事件与维护窗口。
 * 数据用唯一前缀自建并在 afterAll 通过 API 删除；不依赖真实外网目标。
 */
const PREFIX = `R2-T-EVENT-${uniqueSuffix()}-`;
let api: APIRequestContext;

/** datetime-local 输入值：本地时间 YYYY-MM-DDTHH:mm（表格按本地时区解释）。 */
function localDateTimeInput(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
});

test.afterAll(async () => {
  const events = await api.get('/api/v1/status-page-events?page=1&pageSize=200');
  if (events.ok()) {
    for (const event of (await events.json()).data) {
      if (String(event.title).startsWith(PREFIX)) {
        await api.delete(
          `/api/v1/status-page-events/${event.id}?confirmTitle=${encodeURIComponent(event.title)}`,
        );
      }
    }
  }
  const windows = await api.get('/api/v1/monitor-maintenance-windows');
  if (windows.ok()) {
    for (const window of (await windows.json()).data) {
      if (String(window.title).startsWith(PREFIX)) {
        await api.delete(
          `/api/v1/monitor-maintenance-windows/${window.id}?confirmTitle=${encodeURIComponent(window.title)}`,
        );
      }
    }
  }
  await api.dispose();
});

test('服务工具栏 390/900/1440：事件与维护入口可见且无横向溢出', async ({ page }) => {
  await loginApi(page.request);
  await gotoHash(page, '#/monitor/services');
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 900, height: 900 },
    { width: 1440, height: 900 },
  ]) {
    await page.setViewportSize(viewport);
    await expect(page.getByTestId('action-status-events')).toBeVisible();
    const overflow = await page.evaluate(
      () => document.scrollingElement!.scrollWidth - window.innerWidth,
    );
    expect(overflow, `${viewport.width} 横向溢出`).toBeLessThanOrEqual(0);
  }
});

test('创建事件：默认调查中，列表显示进行中', async ({ page }) => {
  await loginApi(page.request);
  await gotoHash(page, '#/monitor/services');
  await page.getByTestId('action-status-events').click();
  await expect(page.getByTestId('dialog-status-events')).toBeVisible();
  await page.getByTestId('action-create-event').click();
  await page.getByTestId('field-event-title').fill(`${PREFIX}网络中断`);
  await page.getByTestId('field-event-note').fill('正在排查');
  await page.getByTestId('action-save-event').click();
  await expect(page.getByText(`${PREFIX}网络中断`)).toBeVisible();
  await expect(page.getByText('进行中').first()).toBeVisible();

  const events = await (await api.get('/api/v1/status-page-events?page=1&pageSize=200')).json();
  const created = events.data.find(
    (event: { title: string }) => event.title === `${PREFIX}网络中断`,
  );
  expect(created.status).toBe('investigating');
  expect(created.updates[0].note).toBe('正在排查');
});

test('创建维护窗口：列表显示进行中', async ({ page }) => {
  await loginApi(page.request);
  await gotoHash(page, '#/monitor/services');
  await page.getByTestId('action-status-events').click();
  await page.getByRole('tab', { name: /维护窗口/ }).click();
  await page.getByTestId('action-create-maintenance').click();
  await page.getByTestId('field-maintenance-title').fill(`${PREFIX}NAS 升级`);
  // 显式填写过去/未来时间，避免依赖表单默认值按 5 分钟取整（当前分钟非 5 倍数时
  // 默认开始时间落在未来会变 upcoming）。
  const now = Date.now();
  await page
    .getByTestId('field-maintenance-starts')
    .fill(localDateTimeInput(new Date(now - 10 * 60_000)));
  await page
    .getByTestId('field-maintenance-ends')
    .fill(localDateTimeInput(new Date(now + 60 * 60_000)));
  await page.getByTestId('action-save-maintenance').click();
  await expect(page.getByText(`${PREFIX}NAS 升级`)).toBeVisible();
  await expect(page.getByText('进行中').first()).toBeVisible();

  const windows = await (await api.get('/api/v1/monitor-maintenance-windows')).json();
  const created = windows.data.find(
    (window: { title: string }) => window.title === `${PREFIX}NAS 升级`,
  );
  expect(created.status).toBe('active');
  expect(created.note).toBe('');
});
