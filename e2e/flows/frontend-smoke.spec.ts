import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  e2eApiContext,
  expect,
  test,
  type APIRequestContext,
  type APIResponse,
} from '../helpers/playwright';
import { ADMIN_PASSWORD, E2E_SCREENSHOT_DIR } from '../helpers/e2e-helpers';

const screenshotDir = E2E_SCREENSHOT_DIR;

interface TestResource {
  id: number;
  name: string;
  slug: string;
  token: string;
  aggregateId: number;
  aggregateSlug: string;
}

let api: APIRequestContext;
let resource: TestResource;

async function waitForLogin(page: import('@playwright/test').Page) {
  await expect(page.getByRole('button', { name: '登录', exact: true })).toBeVisible();
  await page.locator('input[name="username"]').fill('admin');
  await page.locator('#login-password').fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: '登录', exact: true }).click();
}

async function expectCreated(response: APIResponse) {
  expect(response.status()).toBe(201);
  return (await response.json()).data.resource;
}

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await e2eApiContext(playwright, baseURL);
  const login = await api.post('/deck/api/v1/auth/login', {
    data: { username: 'admin', password: ADMIN_PASSWORD },
  });
  expect(login.ok()).toBeTruthy();
  const stamp = Date.now();
  const token = crypto.randomBytes(16).toString('hex');
  const response = await api.post('/deck/api/v1/resources', {
    data: {
      name: `R1-E2E-${stamp}`,
      slug: `r1-e2e-${stamp.toString(36)}`,
      kind: 'rules',
      ruleType: 'proxy',
      behavior: 'classical',
      format: 'text',
      content: 'DOMAIN-SUFFIX,example.com,PROXY\nDOMAIN,example.org,DIRECT\n',
      enabled: true,
    },
  });
  const created = await expectCreated(response);
  // 资源不再直发：公开出口由聚合承载。
  const aggregateResponse = await api.post('/deck/api/v1/aggregates', {
    data: {
      name: `R1-E2E-聚合-${stamp}`,
      kind: 'rules',
      config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
      ruleIds: [created.id],
      accessToken: token,
      enabled: true,
    },
  });
  expect(aggregateResponse.status(), await aggregateResponse.text()).toBe(201);
  const aggregate = (await aggregateResponse.json()).data.aggregate as {
    id: number;
    slug: string;
  };
  resource = {
    id: created.id,
    name: created.name,
    slug: created.slug,
    token,
    aggregateId: aggregate.id,
    aggregateSlug: aggregate.slug,
  };
  fs.mkdirSync(screenshotDir, { recursive: true });
});

test.afterAll(async () => {
  if (resource && api) {
    for (const url of [
      `/deck/api/v1/aggregates/${resource.aggregateId}`,
      `/deck/api/v1/resources/${resource.id}`,
    ]) {
      const detail = await api.get(url);
      if (detail.status() === 404) continue;
      const revision = Number(
        ((await detail.json()) as { data?: { revision?: number } }).data?.revision,
      );
      const deleted = await api.delete(url, {
        headers: {
          'If-Match': `"rev-${Number.isFinite(revision) && revision > 0 ? revision : 1}"`,
        },
      });
      expect([200, 204, 404]).toContain(deleted.status());
    }
  }
  await api?.dispose();
});

test('登录、返回地址、资源列表与聚合公开链接（真实后端）', async ({
  page,
  playwright,
  baseURL,
}) => {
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

  const anon = await e2eApiContext(playwright, baseURL);
  try {
    const directPath = `/rules/proxy/${resource.slug}.list`;
    const direct = await anon.get(directPath, { maxRedirects: 0 });
    expect(direct.status(), '资源直链应 404').toBe(404);

    const aggregatePath = `/rules/proxy/${resource.aggregateSlug}.list`;
    const denied = await anon.get(aggregatePath, { maxRedirects: 0 });
    expect(denied.status()).toBe(404);
    const allowed = await anon.get(`${aggregatePath}?token=${encodeURIComponent(resource.token)}`);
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
