/*
 * AC-06：采样默认关闭、配置校验、保存即生效、重启保留、Cookie-only 与审计。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createPatContext, patAuth } from './helpers/pat-app.ts';

const VALID = { enabled: true, ratioPercent: 25, maxPerHour: 50, retentionHours: 12 };

type InjectedPatApp = Awaited<ReturnType<typeof createPatContext>>['app'] & {
  inject: (options: {
    method: string;
    url: string;
    headers?: Record<string, string>;
    payload?: string;
  }) => Promise<{ statusCode: number; body: string }>;
};

function samplingSettings(db: Awaited<ReturnType<typeof createPatContext>>['db']) {
  return db
    .prepare("SELECT key, value FROM settings WHERE key LIKE 'ai_sampling_%' ORDER BY key")
    .all();
}

test('默认关闭：off/10/100/24，maxTotal 20000；关闭零样本', async (t) => {
  const ctx = await createPatContext(t);
  const res = await ctx.request('GET', '/api/v1/ai/sampling/config');
  assert.equal(res.statusCode, 200, res.body);
  assert.deepEqual(JSON.parse(res.body).data, {
    enabled: false,
    ratioPercent: 10,
    maxPerHour: 100,
    retentionHours: 24,
    maxTotal: 20_000,
  });
  assert.equal(Number(ctx.db.prepare('SELECT COUNT(*) AS n FROM ai_request_samples').get().n), 0);
});

test('非法值 422 + 字段错误，不保存、不写审计', async (t) => {
  const ctx = await createPatContext(t);
  const cases = [
    [{ ...VALID, ratioPercent: 0 }, 'body.ratioPercent'],
    [{ ...VALID, ratioPercent: 101 }, 'body.ratioPercent'],
    [{ ...VALID, ratioPercent: 1.5 }, 'body.ratioPercent'],
    [{ ...VALID, maxPerHour: 0 }, 'body.maxPerHour'],
    [{ ...VALID, maxPerHour: 1001 }, 'body.maxPerHour'],
    [{ ...VALID, retentionHours: 0 }, 'body.retentionHours'],
    [{ ...VALID, retentionHours: 73 }, 'body.retentionHours'],
    [{ ...VALID, enabled: 'yes' }, 'body.enabled'],
    [{ ...VALID, extra: 1 }, 'body.extra'],
  ];
  for (const [body, path] of cases) {
    const res = await ctx.request('PUT', '/api/v1/ai/sampling/config', { body });
    assert.equal(res.statusCode, 422, JSON.stringify(body));
    const payload = JSON.parse(res.body);
    assert.ok(
      payload.error.fieldErrors.some((item: { path: string }) => item.path === path),
      `${JSON.stringify(body)} → ${res.body}`,
    );
  }
  const missing = await ctx.request('PUT', '/api/v1/ai/sampling/config', {
    body: { enabled: true },
  });
  assert.equal(missing.statusCode, 422);
  assert.deepEqual(samplingSettings(ctx.db), []);
  assert.equal(
    Number(
      ctx.db
        .prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'ai_sampling.update'")
        .get().n,
    ),
    0,
  );
});

test('保存合法配置：即时生效、四键落库、审计只含四个值、重启保留', async (t) => {
  const ctx = await createPatContext(t);
  const res = await ctx.request('PUT', '/api/v1/ai/sampling/config', { body: VALID });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(JSON.parse(res.body).data.ratioPercent, 25);
  const rows = samplingSettings(ctx.db);
  assert.deepEqual(
    rows.map((row) => row.key),
    [
      'ai_sampling_enabled',
      'ai_sampling_max_per_hour',
      'ai_sampling_ratio_percent',
      'ai_sampling_retention_hours',
    ],
  );
  const audit = ctx.db
    .prepare(
      "SELECT detail FROM audit_logs WHERE action = 'ai_sampling.update' ORDER BY id DESC LIMIT 1",
    )
    .get();
  const detail = JSON.parse(audit.detail as string);
  assert.deepEqual(detail, {
    enabled: true,
    ratioPercent: 25,
    maxPerHour: 50,
    retentionHours: 12,
  });
  assert.equal(JSON.stringify(detail).includes('prompt'), false);

  await ctx.restart();
  const after = await ctx.request('GET', '/api/v1/ai/sampling/config');
  assert.equal(after.statusCode, 200);
  assert.deepEqual(JSON.parse(after.body).data, {
    enabled: true,
    ratioPercent: 25,
    maxPerHour: 50,
    retentionHours: 12,
    maxTotal: 20_000,
  });
});

test('读坏配置 fail-closed：开关只认 1，数值越界回落默认', async (t) => {
  const ctx = await createPatContext(t);
  const write = ctx.db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  );
  write.run('ai_sampling_enabled', 'true');
  write.run('ai_sampling_ratio_percent', '999');
  write.run('ai_sampling_max_per_hour', '-1');
  write.run('ai_sampling_retention_hours', 'abc');
  await ctx.restart();
  const res = await ctx.request('GET', '/api/v1/ai/sampling/config');
  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.body).data, {
    enabled: false,
    ratioPercent: 10,
    maxPerHour: 100,
    retentionHours: 24,
    maxTotal: 20_000,
  });
});

test('Cookie-only：只读/读写 PAT 全部 403；匿名 401；通用 settings 不可旁路', async (t) => {
  const ctx = await createPatContext(t);
  const readonly = await ctx.createToken({ name: 'R-sampling', permission: 'readonly' });
  const readwrite = await ctx.createToken({ name: 'W-sampling', permission: 'readwrite' });
  const urls = [
    ['GET', '/api/v1/ai/sampling/config'],
    ['PUT', '/api/v1/ai/sampling/config'],
    ['GET', '/api/v1/ai/sampling/samples'],
    ['GET', '/api/v1/ai/sampling/samples/1'],
    ['POST', '/api/v1/ai/sampling/clear'],
  ];
  for (const token of [readonly, readwrite]) {
    for (const [method, url] of urls) {
      const res = await ctx.inject(method, url, {
        headers: patAuth(token.token),
        body: method === 'GET' ? undefined : {},
      });
      assert.equal(res.statusCode, 403, `${method} ${url} → ${res.statusCode}`);
    }
  }
  for (const [method, url] of urls) {
    const res = await ctx.inject(method, url, { body: method === 'GET' ? undefined : {} });
    assert.equal(res.statusCode, 401, `${method} ${url} → ${res.statusCode}`);
  }
  const denied = ctx.db
    .prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'pat.write_denied'")
    .get().n;
  assert.ok(Number(denied) >= 10);
});

test('通用 settings 不可旁路采样键；GET settings 不返回采样键；Cookie 写需 CSRF', async (t) => {
  const ctx = await createPatContext(t);
  const readonly = await ctx.createToken({ name: 'R-settings', permission: 'readonly' });
  const readwrite = await ctx.createToken({ name: 'W-settings', permission: 'readwrite' });
  // 通用 PUT /api/v1/settings：采样键不在白名单，422 且 DB 不变。
  for (const field of ['aiSamplingEnabled', 'ai_sampling_enabled', 'samplingEnabled']) {
    const res = await ctx.inject('PUT', '/api/v1/settings', {
      headers: patAuth(readwrite.token),
      body: { [field]: true },
    });
    assert.equal(res.statusCode, 422, `${field} → ${res.body}`);
    assert.equal(JSON.parse(res.body).error.code, 'validation_failed');
  }
  assert.deepEqual(samplingSettings(ctx.db), []);

  const view = await ctx.inject('GET', '/api/v1/settings', {
    headers: patAuth(readonly.token),
  });
  assert.equal(view.statusCode, 200);
  assert.equal(view.body.includes('aiSampling'), false);
  assert.equal(view.body.includes('ai_sampling'), false);

  const noCsrf = await (ctx.app as InjectedPatApp).inject({
    method: 'PUT',
    url: '/api/v1/ai/sampling/config',
    headers: {
      cookie: ctx.cookie,
      host: 'example.test',
      origin: 'http://example.test',
      'content-type': 'application/json',
    },
    payload: JSON.stringify(VALID),
  });
  assert.equal(noCsrf.statusCode, 403, 'Cookie 写操作必须带 CSRF');

  const crossOrigin = await (ctx.app as InjectedPatApp).inject({
    method: 'POST',
    url: '/api/v1/ai/sampling/clear',
    headers: {
      cookie: ctx.cookie,
      host: 'example.test',
      origin: 'https://evil.test',
      'content-type': 'application/json',
    },
    payload: '{}',
  });
  assert.equal(crossOrigin.statusCode, 403);
  assert.equal(JSON.parse(crossOrigin.body).error.code, 'csrf_origin_mismatch');
});
