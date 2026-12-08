import {
  e2eApiContext,
  expect,
  test,
  type APIRequestContext,
  type Page,
} from '../helpers/playwright';
import {
  BASE_PATH,
  expectNoPageOverflow,
  gotoHash,
  loginApi,
  uniqueSuffix,
} from '../helpers/e2e-helpers';

/*
 * 设置页「访问令牌」（4.7.0）：入口、创建、一次性明文、关闭清除、PAT 调管理 API、
 * 吊销即时 401、390 无横向溢出、DOM/存储无明文。
 * 明文只在测试内存中使用，不写日志/截图；E2E 数据目录结束后整体删除。
 */

const PREFIX = `R1-T-PAT-${uniqueSuffix()}-`;
const TOKEN_NAME = `${PREFIX}端到端`;
const TOKEN_PATTERN = /^pat_[A-Za-z0-9]{48}$/;

let api: APIRequestContext;

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
});

test.afterAll(async () => {
  await api?.dispose();
});

async function openAccessTokens(page: Page): Promise<void> {
  await gotoHash(page, '#/settings?section=access-tokens');
  await expect(page.getByTestId('page-settings')).toBeVisible();
  await expect(page.getByTestId('section-access-tokens')).toBeVisible();
  await expect(
    page.getByTestId('settings-nav').getByRole('button', { name: /访问令牌/ }),
  ).toBeVisible();
}

async function scanStorage(page: Page, token: string): Promise<void> {
  const dump = await page.evaluate(() => ({
    html: document.documentElement.outerHTML,
    local: JSON.stringify(localStorage),
    session: JSON.stringify(sessionStorage),
    inputs: Array.from(document.querySelectorAll('input')).map((input) => input.value),
  }));
  expect(dump.html).not.toContain(token);
  expect(dump.local).not.toContain(token);
  expect(dump.session).not.toContain(token);
  expect(dump.inputs.join('\n')).not.toContain(token);
}

test('PAT-E2E-01 创建→一次性明文→关闭清除→PAT 调用→吊销 401', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await openAccessTokens(page);

  await page.getByTestId('action-create-access-token').click();
  const createDialog = page.getByTestId('dialog-access-token-create');
  await expect(createDialog).toBeVisible();
  await createDialog.getByLabel(/名称/).fill(TOKEN_NAME);
  await expect(createDialog.getByText('只读')).toBeVisible();
  await createDialog.getByRole('button', { name: '创建令牌' }).click();

  const secretDialog = page.getByTestId('dialog-access-token-secret');
  await expect(secretDialog).toBeVisible();
  await expect(secretDialog).toContainText('令牌只显示一次');
  const token = await secretDialog.getByLabel('新访问令牌').inputValue();
  expect(token).toMatch(TOKEN_PATTERN);

  const authed = await api.get(`${BASE_PATH}/api/v1/settings`, {
    headers: { authorization: `Bearer ${token}` },
  });
  expect(authed.status()).toBe(200);
  expect(authed.headers()['set-cookie']).toBeUndefined();

  await secretDialog.getByRole('button', { name: '完成' }).click();
  const confirm = page.getByRole('alertdialog').filter({ hasText: '尚未复制令牌' });
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: '仍然关闭' }).click();
  await expect(secretDialog).toBeHidden();

  const list = page.getByTestId('access-token-list');
  await expect(list).toContainText(TOKEN_NAME);
  await expect(list).toContainText('pat_****');
  await expect(list).toContainText('有效');
  await expect(list).toContainText('从未使用');
  await scanStorage(page, token);

  const row = page
    .getByTestId('access-token-list')
    .getByRole('listitem')
    .filter({ hasText: TOKEN_NAME });
  await row.getByRole('button', { name: `吊销令牌「${TOKEN_NAME}」` }).click();
  const revokeDialog = page.getByRole('alertdialog').filter({ hasText: '吊销访问令牌' });
  await expect(revokeDialog).toContainText(TOKEN_NAME);
  await revokeDialog.getByRole('button', { name: '吊销令牌' }).click();
  await expect(page.getByTestId('access-token-list')).toContainText('已吊销');

  const revoked = await api.get(`${BASE_PATH}/api/v1/settings`, {
    headers: { authorization: `Bearer ${token}` },
  });
  expect(revoked.status()).toBe(401);
  await scanStorage(page, token);
});

test('PAT-E2E-02 900px 面板与创建弹窗无横向溢出、可操作', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  await loginApi(page.request);
  await openAccessTokens(page);
  await expectNoPageOverflow(page);
  await page.getByTestId('action-create-access-token').click();
  const dialog = page.getByTestId('dialog-access-token-create');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('radiogroup', { name: '权限' })).toBeVisible();
  await expectNoPageOverflow(page);
  await dialog.getByRole('button', { name: '取消' }).click();
  await expect(dialog).toBeHidden();
});

test('PAT-E2E-03 390px 面板与创建弹窗无横向溢出、可操作', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await loginApi(page.request);
  await openAccessTokens(page);
  await expectNoPageOverflow(page);
  await page.getByTestId('action-create-access-token').click();
  const dialog = page.getByTestId('dialog-access-token-create');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('radiogroup', { name: '权限' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '创建令牌' })).toBeVisible();
  await expectNoPageOverflow(page);
  await dialog.getByRole('button', { name: '取消' }).click();
  await expect(dialog).toBeHidden();
});
