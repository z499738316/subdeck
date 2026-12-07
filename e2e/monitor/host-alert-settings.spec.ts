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
 * 4.5.0 主机「资源告警」配置（AC-03 UI 部分）：
 * 默认关闭、关闭禁用并保留值、合法值保存回显、非法值就近报错、390/900/1440 与深浅色。
 * 主机通过 API 自建（唯一前缀），afterAll 删除；不发通知、不依赖后台判定。
 */
const PREFIX = `R1-T-ALERT-${uniqueSuffix()}-`;
let api: APIRequestContext;
let host = { id: 0, name: '' };

async function createHost(suffix: string) {
  const name = `${PREFIX}${suffix}`;
  const created = await api.post('/api/v1/hosts', { data: { name, group: 'e2e' } });
  expect(created.status(), await created.text()).toBe(201);
  const createdHost = (await created.json()).data;
  return { id: createdHost.id as number, name };
}

async function openEdit(page: Page) {
  await page.getByTestId(`host-card-${host.id}`).getByTestId('host-menu').click();
  await page.getByTestId('host-menu-edit').click();
  const dialog = page.getByTestId('dialog-host-form');
  await expect(dialog).toBeVisible();
  return dialog;
}

async function openPage(page: Page, viewport: { width: number; height: number }, theme: string) {
  await loginApi(page.request);
  await page.setViewportSize(viewport);
  await page.addInitScript(themeInitScript(theme as 'light' | 'dark'));
  await gotoHash(page, '#/monitor/hosts');
  await expect(page.getByTestId(`host-card-${host.id}`)).toBeVisible();
}

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
  host = await createHost('a');
});

test.afterAll(async () => {
  if (host.id) {
    await api.delete(`/api/v1/hosts/${host.id}?confirmName=${encodeURIComponent(host.name)}`);
  }
  await api.dispose();
});

test('1440 浅色：默认关闭、关闭禁用、开启保存并回显', async ({ page }) => {
  await openPage(page, { width: 1440, height: 900 }, 'light');
  await openEdit(page);
  const section = page.getByTestId('host-form-alert');
  await expect(section).toBeVisible();
  await expect(section).toHaveAttribute('data-state', 'off');
  await expect(page.getByTestId('field-host-alert-enabled')).toHaveAttribute(
    'aria-checked',
    'false',
  );
  await expect(page.getByTestId('field-host-alert-cpu')).toBeDisabled();
  await expect(page.getByTestId('field-host-alert-cpu')).toHaveValue('90');
  await expect(page.getByTestId('field-host-alert-load')).toHaveValue('2.0');

  await page.getByTestId('field-host-alert-enabled').click();
  await expect(section).toHaveAttribute('data-state', 'on');
  await page.getByTestId('field-host-alert-cpu').fill('80');
  await page.getByTestId('field-host-alert-memory').fill('85');
  await page.getByTestId('field-host-alert-disk').fill('95');
  await page.getByTestId('field-host-alert-load').fill('3.5');
  await page.getByTestId('field-host-alert-duration').fill('10');
  await expectNoPageOverflow(page);
  await page.getByRole('button', { name: '保存修改' }).click();
  await expect(page.getByTestId('dialog-host-form')).not.toBeVisible();

  await openEdit(page);
  await expect(page.getByTestId('host-form-alert')).toHaveAttribute('data-state', 'on');
  await expect(page.getByTestId('field-host-alert-cpu')).toHaveValue('80');
  await expect(page.getByTestId('field-host-alert-memory')).toHaveValue('85');
  await expect(page.getByTestId('field-host-alert-disk')).toHaveValue('95');
  await expect(page.getByTestId('field-host-alert-load')).toHaveValue('3.5');
  await expect(page.getByTestId('field-host-alert-duration')).toHaveValue('10');
  await page.getByRole('button', { name: '取消' }).click();
});

test('390 深色：单列无横向溢出，关闭后保留值', async ({ page }) => {
  await openPage(page, { width: 390, height: 844 }, 'dark');
  await openEdit(page);
  await expect(page.getByTestId('host-form-alert')).toBeVisible();
  await expectNoPageOverflow(page);

  // 先确保开关为开，再关闭：输入禁用但值保留，保存后仍保留。
  const toggle = page.getByTestId('field-host-alert-enabled');
  if ((await toggle.getAttribute('aria-checked')) !== 'true') await toggle.click();
  await expect(page.getByTestId('field-host-alert-cpu')).toBeEnabled();
  await toggle.click();
  await expect(page.getByTestId('field-host-alert-cpu')).toBeDisabled();
  await expect(page.getByTestId('field-host-alert-cpu')).toHaveValue('80');
  await page.getByRole('button', { name: '保存修改' }).click();
  await expect(page.getByTestId('dialog-host-form')).not.toBeVisible();
  await openEdit(page);
  await expect(page.getByTestId('host-form-alert')).toHaveAttribute('data-state', 'off');
  await expect(page.getByTestId('field-host-alert-cpu')).toHaveValue('80');
  await page.getByRole('button', { name: '取消' }).click();
});

test('900 浅色：非法值就近报错且不关闭对话框', async ({ page }) => {
  await openPage(page, { width: 900, height: 900 }, 'light');
  await openEdit(page);
  await page.getByTestId('field-host-alert-enabled').click();
  await page.getByTestId('field-host-alert-cpu').fill('0');
  await page.getByTestId('field-host-alert-load').fill('2.25');
  await page.getByRole('button', { name: '保存修改' }).click();
  await expect(page.getByTestId('dialog-host-form')).toBeVisible();
  await expect(page.getByText('CPU 使用率需为 1–100 的整数')).toBeVisible();
  await expect(page.getByText('每核负载需为 0.1–100.0，最多 1 位小数')).toBeVisible();
  await expectNoPageOverflow(page);
  await page.getByRole('button', { name: '取消' }).click();
});
