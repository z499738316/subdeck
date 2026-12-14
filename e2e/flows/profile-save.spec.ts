import { e2eApiContext, expect, test, type APIRequestContext } from '../helpers/playwright';
import {
  BASE_PATH,
  cleanupFixtures,
  expectNoFixtureResidue,
  gotoHash,
  loginApi,
  seedFixtures,
  uniqueSuffix,
  type Fixtures,
} from '../helpers/e2e-helpers';

/* 整包配置编辑器真实链路：保存成功、字段错误定位、412 冲突确认覆盖。 */

const PREFIX = `R1-T-PRF-${uniqueSuffix()}-`;
let api: APIRequestContext;
let fixtures: Fixtures;

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
  fixtures = await seedFixtures(api, PREFIX);
});

test.afterAll(async () => {
  await cleanupFixtures(api, fixtures);
  await expectNoFixtureResidue(api, PREFIX);
});

async function openProfile(page: import('@playwright/test').Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginApi(page.request);
  await gotoHash(page, `#/profile/${fixtures.aggProfile.id}`);
  await expect(page.getByTestId('page-profile')).toBeVisible();
  await expect(page.locator('#profile-name')).toBeVisible();
}

function saveButton(page: import('@playwright/test').Page) {
  return page.getByTestId('profile-save-bar').getByRole('button', { name: '保存整包配置' });
}

test('整包编辑：改名称保存成功并显示已保存', async ({ page }) => {
  await openProfile(page);
  await page.locator('#profile-name').fill(`${PREFIX}整包保存`);
  await saveButton(page).click();
  await expect(page.getByText('所有修改已保存')).toBeVisible({ timeout: 10_000 });
});

test('整包编辑：清空名称保存时显示字段错误且不落库', async ({ page }) => {
  await openProfile(page);
  await page.locator('#profile-name').fill('');
  await saveButton(page).click();
  await expect(page.getByText('名称不能为空')).toBeVisible();
  const detail = await api.get(`${BASE_PATH}/api/v1/aggregates/${fixtures.aggProfile.id}`);
  const payload = (await detail.json()) as { data: { name: string } };
  expect(payload.data.name).not.toBe('');
});

test('整包编辑：服务端 revision 变化后保存出现冲突，确认覆盖后保存成功', async ({ page }) => {
  await openProfile(page);
  const detail = await api.get(`${BASE_PATH}/api/v1/aggregates/${fixtures.aggProfile.id}`);
  const payload = (await detail.json()) as {
    data: { name: string; revision: number; config: unknown };
  };
  const current = payload.data;
  const updated = await api.put(`${BASE_PATH}/api/v1/aggregates/${fixtures.aggProfile.id}`, {
    headers: { 'If-Match': `"rev-${current.revision}"` },
    data: { name: `${PREFIX}服务端改`, config: current.config },
  });
  expect(updated.status(), await updated.text()).toBe(200);

  await page.locator('#profile-name').fill(`${PREFIX}页面改`);
  await saveButton(page).click();
  await expect(page.getByText('继续保存会覆盖其他人的修改')).toBeVisible({ timeout: 10_000 });
  await page.getByRole('button', { name: '覆盖并保存' }).click();
  await expect(page.getByText('所有修改已保存')).toBeVisible({ timeout: 10_000 });
});
