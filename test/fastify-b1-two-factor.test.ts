/*
 * 两步验证 HTTP 全流程（真实 buildApp + 临时 DATA_DIR + secret.key）。
 * 覆盖启用、密码后挑战、TOTP/恢复码登录、重放拒绝与关闭；不访问外网。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { totpCode } from '../src/modules/auth/core/totp.js';
import { closeB3a, createB3aApp, inject, sessionCookie, setupAdmin } from './helpers/b3a-app.ts';

type B3aContext = Awaited<ReturnType<typeof createB3aApp>>;
type InjectOptions = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: string | Buffer;
};
type JsonBody = {
  data: {
    available?: boolean;
    enabled?: boolean;
    secret?: string;
    recoveryCodes?: string[];
    challenge?: string;
    mfaRequired?: boolean;
    user?: { username?: string };
  };
  error: { code: string };
};
type InjectResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string>;
  json: () => JsonBody;
};
type AppWithInject = B3aContext['app'] & {
  inject: (options: InjectOptions) => Promise<InjectResult>;
};
type TwoFactorContext = B3aContext & { app: AppWithInject };
type TwoFactorState = {
  app: AppWithInject;
  db: B3aContext['db'];
  dir: string;
  cookie: string;
  secret: string;
  recoveryCodes: string[];
  challenge: string;
  password: string;
};

let state: TwoFactorState;

test.before(async () => {
  const ctx = (await createB3aApp()) as TwoFactorContext;
  state = {
    app: ctx.app,
    db: ctx.db,
    dir: ctx.dir,
    cookie: '',
    secret: '',
    recoveryCodes: [],
    challenge: '',
    password: 'admin-pass-123',
  };
  const admin = await setupAdmin(state.app, { password: state.password });
  state.cookie = admin.cookie;
  const request = inject(state.app, state.cookie);
  const status = await request('GET', '/api/v1/settings/2fa');
  assert.equal(status.statusCode, 200, status.payload);
  assert.equal(status.json().data.available, true);
  assert.equal(status.json().data.enabled, false);

  const setup = await request('POST', '/api/v1/settings/2fa/setup');
  assert.equal(setup.statusCode, 200, setup.payload);
  assert.equal(setup.headers['cache-control'], 'no-store');
  const secret = setup.json().data.secret;
  if (secret === undefined) throw new Error('2FA setup 响应缺少 secret');
  state.secret = secret;
  assert.match(state.secret, /^[A-Z2-7]{32}$/);

  const enabled = await request('POST', '/api/v1/settings/2fa/enable', {
    code: totpCode(state.secret),
  });
  assert.equal(enabled.statusCode, 200, enabled.payload);
  const recoveryCodes = enabled.json().data.recoveryCodes;
  if (recoveryCodes === undefined) throw new Error('2FA 启用响应缺少 recoveryCodes');
  state.recoveryCodes = recoveryCodes;
  assert.equal(state.recoveryCodes.length, 10);
  assert.equal(enabled.headers['cache-control'], 'no-store');
});

test.after(async () => {
  await closeB3a({ app: state.app, db: state.db, dir: state.dir });
});

test('启用后：密码登录只返回挑战，不设置会话 Cookie', async () => {
  const res = await state.app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ username: 'admin', password: state.password }),
  });
  assert.equal(res.statusCode, 200, res.payload);
  const data = res.json().data;
  assert.equal(data.mfaRequired, true);
  assert.match(data.challenge, /^[^.]+\./);
  assert.equal(data.user, undefined);
  assert.equal(res.headers['set-cookie'], undefined);
  state.challenge = data.challenge;
});

test('TOTP 登录成功；同一挑战重放返回 401 invalid_code', async () => {
  const ok = await state.app.inject({
    method: 'POST',
    url: '/api/v1/auth/login/2fa',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({
      challenge: state.challenge,
      code: totpCode(state.secret, { timestamp: Date.now() + 30_000 }),
    }),
  });
  assert.equal(ok.statusCode, 200, ok.payload);
  assert.equal(ok.json().data.user.username, 'admin');
  const cookie = sessionCookie(ok);
  assert.match(cookie, /^cd_session=/);
  state.cookie = cookie;

  const replay = await state.app.inject({
    method: 'POST',
    url: '/api/v1/auth/login/2fa',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({
      challenge: state.challenge,
      code: totpCode(state.secret, { timestamp: Date.now() + 30_000 }),
    }),
  });
  assert.equal(replay.statusCode, 401, replay.payload);
  assert.equal(replay.json().error.code, 'invalid_code');
});

test('恢复码可登录一次，重复使用返回 401', async () => {
  const login = await state.app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ username: 'admin', password: state.password }),
  });
  const challenge = login.json().data.challenge;
  const first = await state.app.inject({
    method: 'POST',
    url: '/api/v1/auth/login/2fa',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ challenge, code: state.recoveryCodes[0] }),
  });
  assert.equal(first.statusCode, 200, first.payload);
  assert.equal(sessionCookie(first).startsWith('cd_session='), true);

  const again = await state.app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ username: 'admin', password: state.password }),
  });
  const reuse = await state.app.inject({
    method: 'POST',
    url: '/api/v1/auth/login/2fa',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({
      challenge: again.json().data.challenge,
      code: state.recoveryCodes[0],
    }),
  });
  assert.equal(reuse.statusCode, 401, reuse.payload);
});

test('关闭两步验证：密码或验证码错误拒绝，成功后登录不再要求挑战', async () => {
  const request = inject(state.app, state.cookie);
  const wrongPassword = await request('POST', '/api/v1/settings/2fa/disable', {
    password: 'wrong-password',
    code: totpCode(state.secret, { timestamp: Date.now() + 30_000 }),
  });
  assert.equal(wrongPassword.statusCode, 400, wrongPassword.payload);
  assert.equal(wrongPassword.json().error.code, 'invalid_current_password');

  const wrongCode = await request('POST', '/api/v1/settings/2fa/disable', {
    password: state.password,
    code: '000000',
  });
  assert.equal(wrongCode.statusCode, 400, wrongCode.payload);
  assert.equal(wrongCode.json().error.code, 'invalid_code');

  const disabled = await request('POST', '/api/v1/settings/2fa/disable', {
    password: state.password,
    code: totpCode(state.secret, { timestamp: Date.now() + 30_000 }),
  });
  assert.equal(disabled.statusCode, 200, disabled.payload);
  assert.equal(disabled.json().data.enabled, false);

  const login = await state.app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ username: 'admin', password: state.password }),
  });
  assert.equal(login.statusCode, 200, login.payload);
  assert.equal(login.json().data.user.username, 'admin');
  assert.equal(sessionCookie(login).startsWith('cd_session='), true);
});

test('已开启但 secret 密文损坏：密码登录 fail closed，不建会话', async () => {
  const ctx = (await createB3aApp()) as TwoFactorContext;
  try {
    const admin = await setupAdmin(ctx.app, { password: 'admin-pass-456' });
    const request = inject(ctx.app, admin.cookie);
    const setup = await request('POST', '/api/v1/settings/2fa/setup');
    const secret = setup.json().data.secret;
    const enabled = await request('POST', '/api/v1/settings/2fa/enable', {
      code: totpCode(secret),
    });
    assert.equal(enabled.statusCode, 200, enabled.payload);
    ctx.db
      .prepare("UPDATE settings SET value = 'v1.bad.bad.bad' WHERE key = 'auth_2fa_secret_cipher'")
      .run();

    const login = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ username: 'admin', password: 'admin-pass-456' }),
    });
    assert.equal(login.statusCode, 503, login.payload);
    assert.equal(login.json().error.code, 'two_factor_unavailable');
    assert.equal(login.headers['set-cookie'], undefined);
  } finally {
    await closeB3a(ctx);
  }
});

test('2FA 失败使用独立计数桶：密码成功不清零，连续错误后 429', async () => {
  const ctx = (await createB3aApp()) as TwoFactorContext;
  try {
    const admin = await setupAdmin(ctx.app, { password: 'admin-pass-789' });
    const request = inject(ctx.app, admin.cookie);
    const setup = await request('POST', '/api/v1/settings/2fa/setup');
    const secret = setup.json().data.secret;
    const enabled = await request('POST', '/api/v1/settings/2fa/enable', {
      code: totpCode(secret),
    });
    assert.equal(enabled.statusCode, 200, enabled.payload);

    const login = () =>
      ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify({ username: 'admin', password: 'admin-pass-789' }),
      });
    const verify = (challenge: string) =>
      ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/login/2fa',
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify({ challenge, code: '000000' }),
      });

    for (let attempt = 0; attempt < 6; attempt += 1) {
      const password = await login();
      assert.equal(password.statusCode, 200, password.payload);
      const wrong = await verify(password.json().data.challenge);
      assert.equal(wrong.statusCode, 401, wrong.payload);
    }
    const password = await login();
    assert.equal(password.statusCode, 200, password.payload);
    const limited = await verify(password.json().data.challenge);
    assert.equal(limited.statusCode, 429, limited.payload);
    assert.equal(limited.json().error.code, 'rate_limited');
  } finally {
    await closeB3a(ctx);
  }
});
