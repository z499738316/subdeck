/*
 * B3a-AC-03：AI Key reveal（有/无/未登录）、no-store、审计 request_id、
 * 旧 GET 在新应用 404、错误/日志/审计无明文 key。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { closeB3a, createB3aApp, inject, setupAdmin } from './helpers/b3a-app.ts';

const SENTINEL = 'sk-b3a-reveal-sentinel-abcdef123456';

type InjectOptions = {
  method: string;
  url: string;
  headers?: Record<string, string>;
};
type InjectResponse = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type B3aContext = Awaited<ReturnType<typeof createB3aApp>>;
type B3aContextWithInject = Omit<B3aContext, 'app'> & {
  app: B3aContext['app'] & {
    inject: (options: InjectOptions) => Promise<InjectResponse>;
  };
};

test('reveal 精确值/空值/未登录/旧路径 404/审计对齐', async (t) => {
  const context = (await createB3aApp()) as B3aContextWithInject;
  t.after(() => closeB3a(context));
  const { app, db } = context;
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);

  const empty = await request('POST', '/api/v1/settings/secrets/ai-key/reveal');
  assert.equal(empty.statusCode, 200);
  assert.equal(empty.headers['cache-control'], 'no-store');
  assert.deepEqual(JSON.parse(empty.payload), { data: { apiKey: '' } });

  await request('PUT', '/api/v1/settings', { aiApiKey: SENTINEL });
  const reveal = await request('POST', '/api/v1/settings/secrets/ai-key/reveal');
  assert.equal(reveal.statusCode, 200);
  assert.equal(reveal.headers['cache-control'], 'no-store');
  assert.equal(reveal.headers['set-cookie'], undefined);
  assert.deepEqual(JSON.parse(reveal.payload), { data: { apiKey: SENTINEL } });
  assert.equal(reveal.payload.includes('v1.'), false);

  const unauth = await app.inject({
    method: 'POST',
    url: '/api/v1/settings/secrets/ai-key/reveal',
  });
  assert.equal(unauth.statusCode, 401);

  for (const url of ['/api/settings/ai-key', '/api/v1/settings/secrets/ai-key']) {
    const res = await app.inject({ method: 'GET', url, headers: { cookie } });
    assert.equal(res.statusCode, 404, url);
    assert.equal(JSON.parse(res.payload).error.code, 'not_found');
  }
  // 旧 /deck 前缀 404 纯文本（不落 3.0 JSON）。
  const legacy = await app.inject({
    method: 'GET',
    url: '/deck/api/settings/ai-key',
    headers: { cookie },
  });
  assert.equal(legacy.statusCode, 404);
  assert.equal(legacy.payload, 'Not Found');

  const rows = db
    .prepare("SELECT action, request_id, detail FROM audit_logs WHERE action = 'ai.key_reveal'")
    .all();
  assert.equal(rows.length, 2);
  const requestIds = new Set([empty, reveal].map((response) => response.headers['x-request-id']));
  assert.deepEqual(new Set(rows.map((row) => row.request_id)), requestIds);
  for (const row of rows) {
    assert.ok(!String(row.detail).includes(SENTINEL));
    assert.ok(!String(row.detail).includes('v1.'));
  }

  const accessRows = db.prepare('SELECT * FROM access_logs').all();
  assert.equal(accessRows.length, 0);
  const columnNames = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'settings'")
    .all();
  assert.equal(columnNames.length, 1);
});
