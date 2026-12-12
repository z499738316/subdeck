/*
 * PAT 认证（AC-05/06/10）：Bearer-only、无 Cookie 回落、不碰会话、CSRF/Origin、
 * 公开端点不识别、数据库故障 fail-closed、错误不泄露存在性。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createPatContext, patAuth } from './helpers/pat-app.js';

type PatContext = Awaited<ReturnType<typeof createPatContext>>;
type InjectedApp = PatContext['app'] & {
  inject: (options: {
    method: string;
    url: string;
    headers?: Record<string, string>;
    payload?: string;
  }) => Promise<{ statusCode: number }>;
};

function json(response: { body: string }) {
  return JSON.parse(response.body);
}

function sessionsSnapshot(ctx: PatContext) {
  return ctx.db.prepare('SELECT id, token_hash, last_seen_at FROM auth_sessions ORDER BY id').all();
}

test('有效 PAT：GET 通过，无 Set-Cookie，不新增/刷新会话', async (t) => {
  const ctx = await createPatContext(t);
  const created = await ctx.createToken();
  const before = sessionsSnapshot(ctx);
  const response = await ctx.inject('GET', '/api/v1/settings', {
    headers: patAuth(created.token),
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['set-cookie'], undefined);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.deepEqual(sessionsSnapshot(ctx), before);
});

test('无效/过期/吊销/格式错/非 Bearer：统一 401，不回落 Cookie，不设 Cookie', async (t) => {
  const ctx = await createPatContext(t);
  const valid = await ctx.createToken({ name: 'valid' });
  const revoked = await ctx.createToken({ name: 'revoked' });
  await ctx.request('DELETE', `/api/v1/settings/access-tokens/${revoked.item.id}`);
  const expiring = await ctx.createToken({ name: 'expiring', expiresInDays: 1 });
  ctx.clock.set(Date.parse(expiring.item.expiresAt) + 1000);

  const cases = [
    ['unknown', 'Bearer pat_' + 'A'.repeat(48)],
    ['format', 'Bearer pat_short'],
    ['basic', 'Basic YWRtaW46c2VjcmV0'],
    ['bare', `pat_${'A'.repeat(48)}`],
    ['empty', 'Bearer '],
    ['revoked', `Bearer ${revoked.token}`],
    ['expired', `Bearer ${expiring.token}`],
    ['multi', `Bearer ${valid.token}, Bearer ${valid.token}`],
  ];
  const bodies = new Set();
  for (const [label, authorization] of cases) {
    const response = await ctx.inject('GET', '/api/v1/settings', {
      headers: { authorization, cookie: ctx.cookie },
    });
    assert.equal(response.statusCode, 401, `${label} 应 401`);
    assert.equal(response.headers['set-cookie'], undefined, `${label} 不得 Set-Cookie`);
    assert.equal(response.headers['cache-control'], 'no-store');
    const error = json(response).error;
    assert.equal(error.code, 'unauthorized');
    bodies.add(error.message);
  }
  assert.equal(bodies.size, 1, '401 文案必须一致，不泄露生命周期');
  assert.equal(sessionsSnapshot(ctx).length, 1);
});

test('只接受 Authorization Bearer：query/X-API-Key/普通 Cookie 不作为 PAT', async (t) => {
  const ctx = await createPatContext(t);
  const created = await ctx.createToken();
  const lowerScheme = await ctx.inject('GET', '/api/v1/settings', {
    headers: { authorization: `bearer ${created.token}` },
  });
  assert.equal(lowerScheme.statusCode, 200, 'Bearer scheme 大小写不敏感');
  const viaQuery = await ctx.inject(
    'GET',
    `/api/v1/settings?token=${encodeURIComponent(created.token)}`,
  );
  assert.equal(viaQuery.statusCode, 401);
  const viaApiKey = await ctx.inject('GET', '/api/v1/settings', {
    headers: { 'x-api-key': created.token },
  });
  assert.equal(viaApiKey.statusCode, 401);
});

test('有效 PAT + Cookie：PAT 优先，Cookie 被忽略，会话不刷新', async (t) => {
  const ctx = await createPatContext(t);
  const created = await ctx.createToken();
  const before = sessionsSnapshot(ctx);
  const response = await ctx.inject('GET', '/api/v1/settings', {
    headers: { ...patAuth(created.token), cookie: ctx.cookie },
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['set-cookie'], undefined);
  assert.deepEqual(sessionsSnapshot(ctx), before);
});

test('PAT 写：跳过 CSRF token 但保留 Origin/Sec-Fetch-Site 校验', async (t) => {
  const ctx = await createPatContext(t);
  const created = await ctx.createToken({ permission: 'readwrite' });
  const headers = patAuth(created.token);
  const noOrigin = await ctx.inject('PUT', '/api/v1/settings', {
    headers,
    body: { notificationDedupeMinutes: 11 },
  });
  assert.equal(noOrigin.statusCode, 200);
  const sameOrigin = await ctx.inject('PUT', '/api/v1/settings', {
    headers: { ...headers, origin: 'http://127.0.0.1:9999', host: '127.0.0.1:9999' },
    body: { notificationDedupeMinutes: 12 },
  });
  assert.equal(sameOrigin.statusCode, 200);
  for (const origin of ['https://evil.example', 'null', 'http://127.0.0.1:9999,http://x']) {
    const response = await ctx.inject('PUT', '/api/v1/settings', {
      headers: { ...headers, origin },
      body: { notificationDedupeMinutes: 13 },
    });
    assert.equal(response.statusCode, 403, `Origin=${origin}`);
    assert.equal(json(response).error.code, 'csrf_origin_mismatch');
  }
  const sfs = await ctx.inject('PUT', '/api/v1/settings', {
    headers: { ...headers, 'sec-fetch-site': 'cross-site' },
    body: {},
  });
  assert.equal(sfs.statusCode, 403);
});

test('Cookie 写 CSRF 行为不变（无 token 403、跨域 403）', async (t) => {
  const ctx = await createPatContext(t);
  const noToken = await ctx.request('PUT', '/api/v1/settings', {
    headers: { origin: 'http://127.0.0.1:9999', host: '127.0.0.1:9999' },
    body: {},
  });
  assert.equal(noToken.statusCode, 403);
  assert.equal(noToken.headers['cache-control'], 'no-store');
  const cross = await ctx.request('PUT', '/api/v1/settings', {
    headers: { origin: 'https://evil.example' },
    body: {},
  });
  assert.equal(cross.statusCode, 403);
});

test('公开端点不识别 PAT：auth/me 仍按 Cookie、主机上报仍按 hk_', async (t) => {
  const ctx = await createPatContext(t);
  const created = await ctx.createToken();
  const me = await ctx.inject('GET', '/api/v1/auth/me', { headers: patAuth(created.token) });
  assert.equal(me.statusCode, 200);
  assert.equal(json(me).data.authenticated, false);
  const report = await ctx.inject('POST', '/api/v1/host/report', {
    headers: { ...patAuth(created.token), 'content-type': 'application/json' },
    body: { ts: 1 },
  });
  assert.equal(JSON.parse(report.body).error.message, '主机凭据无效');
});

test('数据库认证查询故障：500 internal_error，不降级 401/匿名', async (t) => {
  const ctx = await createPatContext(t);
  const created = await ctx.createToken();
  ctx.db.exec('ALTER TABLE pat_tokens RENAME TO pat_tokens_bak');
  try {
    const response = await ctx.inject('GET', '/api/v1/settings', {
      headers: patAuth(created.token),
    });
    assert.equal(response.statusCode, 500);
    assert.equal(json(response).error.code, 'internal_error');
    assert.equal(response.body.includes(created.token), false);
  } finally {
    ctx.db.exec('ALTER TABLE pat_tokens_bak RENAME TO pat_tokens');
  }
  const recovered = await ctx.inject('GET', '/api/v1/settings', {
    headers: patAuth(created.token),
  });
  assert.equal(recovered.statusCode, 200);
  const cookieStillWorks = await ctx.request('GET', '/api/v1/settings');
  assert.equal(cookieStillWorks.statusCode, 200);
});

test('401/403 在 body 解析前返回：畸形 JSON 不改变状态', async (t) => {
  const ctx = await createPatContext(t);
  const invalid = await ctx.inject('POST', '/api/v1/settings/access-tokens', {
    headers: { authorization: 'Bearer nope', 'content-type': 'application/json' },
    body: undefined,
  });
  assert.equal(invalid.statusCode, 401);
  const badJson = await (ctx.app as InjectedApp).inject({
    method: 'PUT',
    url: '/api/v1/settings',
    headers: {
      authorization: 'Bearer nope',
      'content-type': 'application/json',
      host: '127.0.0.1:9999',
    },
    payload: '{not json',
  });
  assert.equal(badJson.statusCode, 401);
});
