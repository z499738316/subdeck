import {
  e2eApiContext,
  expect,
  test,
  type APIRequestContext,
  type Page,
} from '../helpers/playwright';
import {
  expectNoPageOverflow,
  gotoHash,
  loginApi,
  themeInitScript,
  uniqueSuffix,
} from '../helpers/e2e-helpers';

/*
 * 4.10.0 通知渠道事件 10 → 20 与「资源变更冷却」设置（AC-05/AC-06 UI 部分）。
 * 渠道通过 UI 自建并 afterAll 删除；不发真实通知；断言默认勾选、保存回显、
 * 非法天数就近报错与 390/深浅色布局。
 */
const PREFIX = `R1-T-EVENTS-${uniqueSuffix()}-`;
let api: APIRequestContext;
let channelId = 0;
const channelName = `${PREFIX}hook`;

async function openNotify(page: Page, viewport: { width: number; height: number }, theme: string) {
  await loginApi(page.request);
  await page.setViewportSize(viewport);
  await page.addInitScript(themeInitScript(theme as 'light' | 'dark'));
  await gotoHash(page, '#/settings?section=notify');
  await expect(page.getByTestId('section-notify')).toBeVisible();
}

async function removeChannel() {
  if (channelId) {
    await api.delete(`/api/v1/notification-channels/${channelId}`);
    channelId = 0;
  }
}

async function findChannelId() {
  const list = await api.get('/api/v1/notification-channels');
  const body = await list.json();
  return body.data.find((item: { name: string }) => item.name === channelName)?.id ?? 0;
}

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
});

test.afterAll(async () => {
  await removeChannel();
  await api.dispose();
});

test('1440 浅色：20 项、默认只勾 10 项、新事件保存后回显', async ({ page }) => {
  await openNotify(page, { width: 1440, height: 900 }, 'light');
  await page.getByTestId('action-add-channel').click();
  const events = page.getByTestId('field-channel-events');
  await expect(events).toBeVisible();
  await expect(events.getByRole('checkbox')).toHaveCount(20);
  await expect(page.getByTestId('notify-events-count')).toHaveText('选中 10 / 20');
  await expect(page.getByTestId('notify-events-hint')).toContainText(
    '新增的订阅节点骤降、资源内容变更、主机、证书、聚合与备份事件需手动勾选',
  );
  for (const label of [
    '订阅节点骤降',
    '主机离线',
    '主机恢复',
    '主机资源告警',
    '服务证书即将到期',
    '聚合即将到期',
    '聚合到期',
  ]) {
    await expect(events.getByRole('checkbox', { name: label })).not.toBeChecked();
  }

  await page.getByTestId('field-channel-name').fill(channelName);
  await page.getByTestId('field-channel-url').fill('https://hooks.example.test/e2e');
  await page
    .getByTestId('field-channel-events')
    .getByRole('checkbox', { name: '主机离线' })
    .scrollIntoViewIfNeeded();
  await page
    .getByTestId('field-channel-events')
    .getByRole('checkbox', { name: '主机离线' })
    .check();
  await expect(page.getByTestId('notify-events-count')).toHaveText('选中 11 / 20');
  await page.getByTestId('action-save-channel').click();
  await expect(page.getByTestId('dialog-channel')).not.toBeVisible();

  channelId = await findChannelId();
  expect(channelId).toBeGreaterThan(0);
  const row = page.getByTestId(`channel-row-${channelId}`);
  await expect(row).toContainText('主机离线');

  await page.getByTestId(`action-edit-channel-${channelId}`).click();
  await expect(
    page.getByTestId('field-channel-events').getByRole('checkbox', { name: '主机离线' }),
  ).toBeChecked();
  await expect(page.getByTestId('notify-events-count')).toHaveText('选中 11 / 20');
  await page.getByRole('button', { name: '取消' }).click();
});

test('1440 浅色：聚合到期提醒默认 7 天、非法值就近报错、合法值保存后回显', async ({ page }) => {
  await openNotify(page, { width: 1440, height: 900 }, 'light');
  const days = page.getByTestId('field-notify-aggregate-days');
  await expect(days).toHaveValue('7');
  await days.fill('61');
  await page.getByTestId('action-save-notify-policy').click();
  await expect(page.getByText('聚合到期提醒需为 1–60 的整数天')).toBeVisible();
  await days.fill('14');
  await page.getByTestId('action-save-notify-policy').click();
  await expect(page.getByRole('status')).toContainText('通知设置保存成功');
  await page.reload();
  await expect(page.getByTestId('field-notify-aggregate-days')).toHaveValue('14');
  await page.getByTestId('field-notify-aggregate-days').fill('7');
  await page.getByTestId('action-save-notify-policy').click();
  await expect(page.getByRole('status')).toContainText('通知设置保存成功');
});

test('390 深色：事件单列、无横向溢出', async ({ page }) => {
  await openNotify(page, { width: 390, height: 844 }, 'dark');
  await page.getByTestId('action-add-channel').click();
  const events = page.getByTestId('field-channel-events');
  await expect(events).toBeVisible();
  await expect(events).toHaveAttribute('data-testid', 'field-channel-events');
  await expect(events.getByRole('checkbox')).toHaveCount(20);
  await expectNoPageOverflow(page);
  await events.getByRole('checkbox', { name: '聚合到期' }).scrollIntoViewIfNeeded();
  await expect(events.getByRole('checkbox', { name: '聚合到期' })).not.toBeChecked();
  await expectNoPageOverflow(page);
  await page.getByRole('button', { name: '取消' }).click();
});
