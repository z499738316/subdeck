import type { Browser, Page, Playwright } from '@playwright/test';
import {
  e2eApiContext,
  e2eRequestHeaders,
  expect,
  test,
  type APIRequestContext,
} from '../helpers/playwright';
import { ADMIN_PASSWORD, BASE_PATH, gotoHash, loginApi } from '../helpers/e2e-helpers';
import { nextTotpCode, totpCode, wrongTotpCode } from '../helpers/totp';

/*
 * 2FA 受控 e2e（W3-5 AC-12）：本地临时实例内启用、密码后挑战、TOTP/恢复码登录、
 * 关闭与状态清理。测试自生成 TOTP 码，密钥/恢复码/密码只保存在内存，
 * 本用例关闭截图/trace/video，避免一次性密钥落入产物。
 */
test.use({ screenshot: 'off', trace: 'off', video: 'off' });

type TwoFactorState = {
  enabled: boolean;
  secret: string;
  recoveryCodes: string[];
};

const state: TwoFactorState = { enabled: false, secret: '', recoveryCodes: [] };
let playwrightRef: Playwright | null = null;
let baseURLRef: string | undefined;
let api: APIRequestContext | null = null;

async function openTwoFactorPanel(page: Page): Promise<void> {
  await gotoHash(page, '#/settings?section=appearance');
  await expect(page.getByTestId('section-appearance')).toBeVisible();
  await expect(page.getByTestId('panel-two-factor')).toBeVisible();
}

async function readStatus(): Promise<{
  enabled: boolean;
  available: boolean;
  recoveryCodesRemaining: number;
}> {
  if (!api) throw new Error('api context missing');
  const response = await api.get(`${BASE_PATH}/api/v1/settings/2fa`);
  expect(response.status(), '读取 2FA 状态应返回 200').toBe(200);
  const data = (await response.json()).data as {
    enabled: boolean;
    available: boolean;
    recoveryCodesRemaining: number;
  };
  return data;
}

async function enableViaApi(page: Page): Promise<void> {
  if (!api) throw new Error('api context missing');
  await loginApi(page.request);
  const setup = await api.post(`${BASE_PATH}/api/v1/settings/2fa/setup`, { data: {} });
  expect(setup.status(), '2FA 初始化应返回 200').toBe(200);
  const secret = String(((await setup.json()).data as { secret?: unknown }).secret || '');
  expect(secret.length).toBeGreaterThanOrEqual(16);
  const valid = totpCode(secret);
  const wrong = await api.post(`${BASE_PATH}/api/v1/settings/2fa/enable`, {
    data: { code: wrongTotpCode(valid) },
  });
  expect(wrong.status(), '错误 TOTP 应返回 400').toBe(400);
  expect(((await wrong.json()).error as { code?: string }).code).toBe('invalid_code');
  const enabled = await api.post(`${BASE_PATH}/api/v1/settings/2fa/enable`, {
    data: { code: valid },
  });
  expect(enabled.status(), '启用 2FA 应返回 200').toBe(200);
  const codes = ((await enabled.json()).data as { recoveryCodes?: unknown }).recoveryCodes;
  expect(Array.isArray(codes)).toBe(true);
  state.secret = secret;
  state.recoveryCodes = (codes as string[]).map((item) => String(item));
  state.enabled = true;
  expect(state.recoveryCodes).toHaveLength(10);
  await openTwoFactorPanel(page);
  await expect(page.getByTestId('panel-two-factor')).toContainText('两步验证开启');
  await expect(page.getByTestId('panel-two-factor')).toContainText('剩余恢复码 10 个');
  const leaks = await page.evaluate(
    (items) => ({
      html: items.some((item) => document.documentElement.outerHTML.includes(item)),
      local: items.some((item) => JSON.stringify(localStorage).includes(item)),
      session: items.some((item) => JSON.stringify(sessionStorage).includes(item)),
    }),
    [secret, ...state.recoveryCodes],
  );
  expect(leaks).toEqual({ html: false, local: false, session: false });
}

async function challengeLoginViaUi(
  browser: Browser,
  baseURL: string | undefined,
  secret: string,
): Promise<void> {
  const context = await browser.newContext({ baseURL, extraHTTPHeaders: e2eRequestHeaders() });
  const page = await context.newPage();
  try {
    await gotoHash(page, '#/settings');
    await expect(page).toHaveURL(/#\/login/);
    await page.locator('input[name="username"]').fill('admin');
    await page.locator('#login-password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    const codeInput = page.getByTestId('field-login-mfa-code');
    await expect(codeInput).toBeVisible();
    await expect(codeInput).toHaveAttribute('inputmode', 'text');
    await expect(codeInput).toHaveAttribute('maxlength', '20');
    const valid = nextTotpCode(secret);
    await codeInput.fill(wrongTotpCode(valid));
    await page.getByRole('button', { name: '验证并登录' }).click();
    await expect(page.getByRole('alert')).toContainText(/验证码不正确/);
    await expect(codeInput).toBeFocused();
    const selection = await codeInput.evaluate((input) => {
      const field = input as HTMLInputElement;
      return { start: field.selectionStart, end: field.selectionEnd, length: field.value.length };
    });
    expect(selection).toEqual({ start: 0, end: 6, length: 6 });
    await codeInput.fill(nextTotpCode(secret));
    await page.getByRole('button', { name: '验证并登录' }).click();
    await expect(page).toHaveURL(/#\/settings/);
    await expect(page.getByTestId('page-settings')).toBeVisible();
  } finally {
    await context.close();
  }
}

async function recoveryLoginViaApi(
  pw: Playwright,
  baseURL: string | undefined,
  recoveryCode: string,
): Promise<APIRequestContext> {
  const client = await e2eApiContext(pw, baseURL);
  const login = await client.post(`${BASE_PATH}/api/v1/auth/login`, {
    data: { username: 'admin', password: ADMIN_PASSWORD },
  });
  expect(login.status(), '2FA 登录第一步应返回 200').toBe(200);
  const challengePayload = (await login.json()).data as {
    mfaRequired?: boolean;
    challenge?: string;
  };
  expect(challengePayload.mfaRequired).toBe(true);
  expect(login.headers()['set-cookie']).toBeUndefined();
  expect(typeof challengePayload.challenge).toBe('string');
  const verify = await client.post(`${BASE_PATH}/api/v1/auth/login/2fa`, {
    data: { challenge: challengePayload.challenge, code: recoveryCode },
  });
  expect(verify.status(), '2FA 验证应返回 200').toBe(200);
  const user = (await verify.json()).data.user as { username?: string };
  expect(user.username).toBe('admin');
  const probe = await client.get(`${BASE_PATH}/api/v1/settings`);
  expect(probe.status()).toBe(200);
  return client;
}

async function disableViaUi(page: Page): Promise<void> {
  await openTwoFactorPanel(page);
  await page.getByTestId('action-open-disable-two-factor').click();
  await page.getByTestId('field-two-factor-password').fill(ADMIN_PASSWORD);
  await page.getByTestId('field-two-factor-disable-code').fill(nextTotpCode(state.secret));
  await page.getByTestId('action-disable-two-factor').click();
  await expect(page.getByTestId('action-setup-two-factor')).toBeVisible();
  state.enabled = false;
}

async function cleanupTwoFactor(): Promise<void> {
  if (!state.enabled || !state.secret || !playwrightRef) return;
  try {
    const client = await e2eApiContext(playwrightRef, baseURLRef);
    try {
      const login = await client.post(`${BASE_PATH}/api/v1/auth/login`, {
        data: { username: 'admin', password: ADMIN_PASSWORD },
      });
      if (!login.ok()) return;
      const challenge = ((await login.json()).data as { challenge?: string }).challenge || '';
      const auth = async (code: string) =>
        client.post(`${BASE_PATH}/api/v1/auth/login/2fa`, { data: { challenge, code } });
      let verify = await auth(nextTotpCode(state.secret));
      if (!verify.ok()) {
        for (const code of [...state.recoveryCodes].reverse().slice(0, 3)) {
          const attempt = await auth(code);
          if (attempt.ok()) {
            verify = attempt;
            break;
          }
        }
      }
      if (!verify.ok()) return;
      const disable = await client.post(`${BASE_PATH}/api/v1/settings/2fa/disable`, {
        data: { password: ADMIN_PASSWORD, code: nextTotpCode(state.secret) },
      });
      if (disable.ok()) state.enabled = false;
    } finally {
      await client.dispose();
    }
  } catch {
    console.warn('[2fa-e2e] 清理阶段未能关闭两步验证（临时 DATA_DIR 结束仍会删除）');
  }
}

test.beforeAll(async ({ playwright, baseURL }) => {
  playwrightRef = playwright;
  baseURLRef = baseURL;
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
  const status = await readStatus();
  expect(status.available).toBe(true);
  expect(status.enabled).toBe(false);
});

test.afterAll(async () => {
  await cleanupTwoFactor();
  await api?.dispose();
  api = null;
  state.secret = '';
  state.recoveryCodes = [];
});

test('2FA-E2E-01 启用→挑战→TOTP/恢复码登录→关闭', async ({ page, browser, baseURL }) => {
  await enableViaApi(page);
  const statusAfterEnable = await readStatus();
  expect(statusAfterEnable.enabled).toBe(true);
  expect(statusAfterEnable.recoveryCodesRemaining).toBe(10);
  await challengeLoginViaUi(browser, baseURL, state.secret);
  const recoveryClient = await recoveryLoginViaApi(
    playwrightRef as Playwright,
    baseURL,
    state.recoveryCodes[0],
  );
  try {
    const statusAfterRecovery = await readStatus();
    expect(statusAfterRecovery.recoveryCodesRemaining).toBe(9);
  } finally {
    await recoveryClient.dispose();
  }
  await disableViaUi(page);
  await expect(page.getByTestId('panel-two-factor')).toContainText('未开启两步验证');
  expect((await readStatus()).enabled).toBe(false);
  const fresh = await e2eApiContext(playwrightRef as Playwright, baseURL);
  try {
    const login = await fresh.post(`${BASE_PATH}/api/v1/auth/login`, {
      data: { username: 'admin', password: ADMIN_PASSWORD },
    });
    expect(login.status(), '2FA 登录第一步应返回 200').toBe(200);
    const payload = (await login.json()).data as {
      mfaRequired?: boolean;
      user?: { username?: string };
    };
    expect(payload.mfaRequired).toBeUndefined();
    expect(payload.user?.username).toBe('admin');
  } finally {
    await fresh.dispose();
  }
});
