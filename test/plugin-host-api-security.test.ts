import assert from 'node:assert/strict';
import test from 'node:test';
import {
  baseManifest,
  buildMultipart,
  createPatToken,
  createPluginHostContext,
  filesToZip,
  installUpload,
  pluginFiles,
} from './helpers/plugin-host-fixtures.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试读取宽松 JSON 响应
type JsonRecord = Record<string, any>;

function errorOf(res: { payload: string }) {
  return (JSON.parse(res.payload) as { error: JsonRecord }).error;
}

test('管理 API 鉴权：无会话 401、所有 PAT 403 并写 pat.write_denied、跨站写 403 CSRF', async (t) => {
  const ctx = await createPluginHostContext(t);
  const manifest = baseManifest({ id: 'zz-sec' });
  assert.equal((await installUpload(ctx, filesToZip(pluginFiles({ manifest })))).statusCode, 201);
  const noSession = await ctx.request('GET', '/api/v1/extensions/plugins', { noCookie: true });
  assert.equal(noSession.statusCode, 401, noSession.payload);
  assert.equal(noSession.headers['cache-control'], 'no-store');
  assert.equal(errorOf(noSession).code, 'unauthorized');
  const pat = await createPatToken(ctx, 'readwrite');
  const endpoints: Array<[string, string, unknown?]> = [
    ['GET', '/api/v1/extensions/plugins'],
    ['GET', '/api/v1/extensions/plugins/zz-sec'],
    [
      'POST',
      '/api/v1/extensions/plugins/preview',
      { sourceKind: 'git', repoUrl: 'https://github.com/example/repo' },
    ],
    ['POST', '/api/v1/extensions/plugins/zz-sec/actions/start'],
    ['PUT', '/api/v1/extensions/plugins/zz-sec/config', { values: {} }],
    ['DELETE', '/api/v1/extensions/plugins/zz-sec', { confirmName: '测试插件' }],
    ['GET', '/api/v1/extensions/plugins/zz-sec/ui-token'],
  ];
  for (const [method, url, body] of endpoints) {
    const res = await ctx.request(method, url, {
      token: pat,
      noCookie: true,
      remoteAddress: '198.51.100.11',
      ...(body !== undefined ? { body } : {}),
    });
    assert.equal(res.statusCode, 403, `${method} ${url}: ${res.payload}`);
    assert.equal(res.headers['cache-control'], 'no-store');
    const err = errorOf(res);
    assert.equal(err.code, 'forbidden');
    assert.equal(Array.isArray(err.fieldErrors), true);
    assert.ok(err.requestId);
  }
  const denied = ctx.audit('pat.write_denied');
  assert.ok(denied.length >= 1);
  assert.equal(JSON.stringify(denied.map((row) => row.detail)).includes(pat), false);
  assert.ok(denied.some((row) => (row.detail as Record<string, unknown>).reason === 'cookie_only'));
  const csrf = await ctx.request('POST', '/api/v1/extensions/plugins/zz-sec/actions/restart', {
    headers: { origin: 'https://evil.example.test', 'sec-fetch-site': 'cross-site' },
    remoteAddress: '198.51.100.12',
  });
  assert.equal(csrf.statusCode, 403, csrf.payload);
  assert.equal(csrf.headers['cache-control'], 'no-store');
  assert.equal(errorOf(csrf).code, 'csrf_origin_mismatch');
  const detail = await ctx.request('GET', '/api/v1/extensions/plugins/zz-sec', {
    remoteAddress: '198.51.100.13',
  });
  assert.equal(detail.statusCode, 200, detail.payload);
  assert.equal(detail.headers['cache-control'], 'no-store');
  assert.equal(errorOf(detail), undefined);
});

test('管理 API 错误与边界：统一错误体/未知 id 404/非法 JSON 400/超大包 413 且不落盘', async (t) => {
  const ctx = await createPluginHostContext(t);
  const missing = await ctx.request('GET', '/api/v1/extensions/plugins/zz-unknown', {
    remoteAddress: '198.51.100.21',
  });
  assert.equal(missing.statusCode, 404, missing.payload);
  assert.equal(missing.headers['cache-control'], 'no-store');
  const err = errorOf(missing);
  assert.equal(err.code, 'not_found');
  assert.equal(Array.isArray(err.fieldErrors), true);
  assert.equal(err.requestId, missing.headers['x-request-id']);
  assert.equal(JSON.stringify(err).includes('stack'), false);
  assert.equal(JSON.stringify(err).includes('/data/'), false);
  const badJson = await ctx.request('POST', '/api/v1/extensions/plugins/check-updates', {
    headers: { 'content-type': 'application/json' },
    rawPayload: '{"bad":',
    remoteAddress: '198.51.100.22',
  });
  assert.equal(badJson.statusCode, 400, badJson.payload);
  assert.equal(badJson.headers['cache-control'], 'no-store');
  assert.equal(errorOf(badJson).code, 'invalid_json');
  const badPathId = await ctx.request('GET', '/api/v1/extensions/plugins/BAD_ID', {
    remoteAddress: '198.51.100.23',
  });
  assert.equal(badPathId.statusCode, 422, badPathId.payload);
  const bigForm = buildMultipart(
    { sourceKind: 'upload' },
    {
      name: 'package',
      filename: 'huge.zip',
      data: Buffer.alloc(20 * 1024 * 1024 + 1024, 0x61),
    },
  );
  const tooBig = await ctx.request('POST', '/api/v1/extensions/plugins/preview', {
    rawPayload: bigForm.payload,
    headers: { 'content-type': bigForm.contentType },
    remoteAddress: '198.51.100.24',
  });
  assert.equal(tooBig.statusCode, 413, tooBig.payload.slice(0, 200));
  assert.equal(tooBig.headers['cache-control'], 'no-store');
  assert.ok(['payload_too_large', 'rate_limited'].includes(errorOf(tooBig).code));
  const count = ctx.db.prepare('SELECT COUNT(*) AS n FROM host_plugins').get() as { n: number };
  assert.equal(Number(count.n), 0);
});

test('管理 API 响应头：所有读写/错误路径 Cache-Control: no-store 与 x-request-id', async (t) => {
  const ctx = await createPluginHostContext(t);
  const manifest = baseManifest({ id: 'zz-hdr' });
  assert.equal((await installUpload(ctx, filesToZip(pluginFiles({ manifest })))).statusCode, 201);
  const calls: Array<[string, string, unknown?]> = [
    ['GET', '/api/v1/extensions/plugins'],
    ['GET', '/api/v1/extensions/plugins/zz-hdr'],
    ['GET', '/api/v1/extensions/plugins/zz-hdr/config'],
    ['PUT', '/api/v1/extensions/plugins/zz-hdr/config', { values: {} }],
    ['PUT', '/api/v1/extensions/plugins/zz-hdr/settings', { autoRestart: false }],
    ['GET', '/api/v1/extensions/plugins/zz-hdr/logs'],
    ['GET', '/api/v1/extensions/plugins/zz-hdr/logs/download'],
    ['POST', '/api/v1/extensions/plugins/zz-hdr/actions/restart'],
  ];
  for (const [method, url, body] of calls) {
    const res = await ctx.request(method, url, {
      remoteAddress: '198.51.100.31',
      ...(body !== undefined ? { body } : {}),
    });
    assert.ok(
      res.statusCode < 400,
      `${method} ${url}: ${res.statusCode} ${res.payload.slice(0, 100)}`,
    );
    assert.equal(res.headers['cache-control'], 'no-store', `${method} ${url}`);
    assert.ok(res.headers['x-request-id'], `${method} ${url}`);
  }
});
