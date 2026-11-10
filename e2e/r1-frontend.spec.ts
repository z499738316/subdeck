import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type APIRequestContext, type APIResponse } from '@playwright/test';

const password = process.env.E2E_ADMIN_PASSWORD || 'r1-e2e-admin-password';
const screenshotDir =
  process.env.E2E_SCREENSHOT_DIR ||
  path.resolve(
    import.meta.dirname,
    '..',
    '.claude/pipeline/20261110162435-p8-r1-react-前端全量重写/e2e',
  );

interface TestResource {
  id: number;
  name: string;
  slug: string;
  token: string;
}

let api: APIRequestContext;
let resource: TestResource;

async function waitForLogin(page: import('@playwright/test').Page) {
  await expect(page.getByRole('button', { name: '登录', exact: true })).toBeVisible();
  await page.locator('input[name="username"]').fill('admin');
  await page.locator('#login-password').fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
}

async function expectCreated(response: APIResponse) {
  expect(response.status()).toBe(201);
  return (await response.json()).resource;
}

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await playwright.request.newContext({ baseURL });
  const login = await api.post('/deck/api/auth/login', {
    data: { username: 'admin', password },
  });
  expect(login.ok()).toBeTruthy();
  const stamp = Date.now();
  const token = crypto.randomBytes(16).toString('hex');
  const response = await api.post('/deck/api/resources', {
    data: {
      name: `R1-E2E-${stamp}`,
      slug: `r1-e2e-${stamp.toString(36)}`,
      kind: 'rules',
      ruleType: 'proxy',
      behavior: 'classical',
      format: 'text',
      content: 'DOMAIN-SUFFIX,example.com,PROXY\nDOMAIN,example.org,DIRECT\n',
      accessToken: token,
      enabled: true,
    },
  });
  const created = await expectCreated(response);
  resource = {
    id: created.id,
    name: created.name,
    slug: created.slug,
    token,
  };
  fs.mkdirSync(screenshotDir, { recursive: true });
});

test.afterAll(async () => {
  if (resource && api) {
    const deleted = await api.delete(`/deck/api/resources/${resource.id}`);
    expect([200, 204, 404]).toContain(deleted.status());
  }
  await api?.dispose();
});

test('登录、返回地址、资源列表与公开链接（真实后端）', async ({ page, playwright, baseURL }) => {
  await page.goto('/deck/#/settings');
  await expect(page).toHaveURL(/#\/login/);
  expect(await page.evaluate(() => sessionStorage.getItem('subdeck:return-hash'))).toBe(
    '#/settings',
  );
  await waitForLogin(page);
  await expect(page).toHaveURL(/#\/settings/);

  await page.goto('/deck/#/rules');
  await expect(page.getByText(resource.name, { exact: true }).first()).toBeVisible();
  await expect(page.locator('body')).not.toContainText(resource.token);
  await expect(page).not.toHaveURL(new RegExp(resource.token));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: path.join(screenshotDir, 'rules-1440.png'), fullPage: true });

  const anon = await playwright.request.newContext({ baseURL });
  try {
    const publicPath = `/rules/proxy/${resource.slug}.list`;
    const denied = await anon.get(publicPath);
    expect(denied.status()).toBe(404);
    const allowed = await anon.get(`${publicPath}?token=${encodeURIComponent(resource.token)}`);
    expect(allowed.status()).toBe(200);
    expect(await allowed.text()).toContain('example.com');
  } finally {
    await anon.dispose();
  }
});

test('390px 移动端无横向溢出', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/deck/#/login');
  await waitForLogin(page);
  await page.goto('/deck/#/rules');
  await expect(page.getByText(resource.name, { exact: true }).first()).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
  await page.screenshot({ path: path.join(screenshotDir, 'rules-390.png'), fullPage: true });
});
