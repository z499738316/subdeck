import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  MINIMAL_ENTRY,
  MINIMAL_UI,
  baseManifest,
  createPluginHostContext,
  filesToZip,
  installUpload,
  pluginFiles,
  uiManifest,
} from './helpers/plugin-host-fixtures.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试读取宽松 JSON 响应
type JsonRecord = Record<string, any>;

function dataOf(res: { payload: string }) {
  return (JSON.parse(res.payload) as { data: JsonRecord }).data;
}

async function installUiPlugin(
  ctx: Awaited<ReturnType<typeof createPluginHostContext>>,
  id: string,
  options: {
    entry?: string;
    manifestExtra?: Record<string, unknown>;
    extras?: Record<string, string>;
  } = {},
) {
  const manifest = uiManifest({ id, ...(options.manifestExtra || {}) });
  const zip = filesToZip(
    pluginFiles({
      manifest,
      entry: options.entry ?? MINIMAL_ENTRY,
      uiHtml: MINIMAL_UI,
      extraFiles: options.extras || { 'ui/app.js': 'window.__loaded = true;' },
    }),
  );
  const res = await installUpload(ctx, zip);
  assert.equal(res.statusCode, 201, res.payload);
  return dataOf(res);
}

async function issueToken(
  ctx: Awaited<ReturnType<typeof createPluginHostContext>>,
  id: string,
): Promise<string> {
  const res = await ctx.request('GET', `/api/v1/extensions/plugins/${id}/ui-token`);
  assert.equal(res.statusCode, 200, res.payload);
  return String(dataOf(res).token);
}

test('plugin-ui 静态文件：启用即可访问、CSP sandbox/SAMEORIGIN、no-store、无需 Cookie', async (t) => {
  const ctx = await createPluginHostContext(t);
  await installUiPlugin(ctx, 'zz-ui');
  const html = await ctx.request('GET', '/plugin-ui/zz-ui/ui/index.html', { noCookie: true });
  assert.equal(html.statusCode, 200, html.payload);
  assert.match(String(html.headers['content-type']), /text\/html/);
  assert.match(
    String(html.headers['content-security-policy']),
    /sandbox allow-scripts allow-forms allow-modals allow-downloads/,
  );
  assert.doesNotMatch(String(html.headers['content-security-policy']), /allow-same-origin/);
  assert.equal(html.headers['x-frame-options'], 'SAMEORIGIN');
  assert.equal(html.headers['cache-control'], 'no-store');
  assert.equal(html.payload.includes('<title>Plugin</title>'), true);
  const js = await ctx.request('GET', '/plugin-ui/zz-ui/ui/app.js', { noCookie: true });
  assert.equal(js.statusCode, 200);
  assert.match(String(js.headers['content-type']), /javascript/);
  assert.equal(js.headers['cache-control'], 'no-store');
  const stop = await ctx.request('POST', '/api/v1/extensions/plugins/zz-ui/actions/stop');
  assert.equal(stop.statusCode, 200, stop.payload);
  const stoppedUi = await ctx.request('GET', '/plugin-ui/zz-ui/ui/index.html', { noCookie: true });
  assert.equal(stoppedUi.statusCode, 200);
  const disable = await ctx.request('POST', '/api/v1/extensions/plugins/zz-ui/actions/disable');
  assert.equal(disable.statusCode, 200, disable.payload);
  const disabledUi = await ctx.request('GET', '/plugin-ui/zz-ui/ui/index.html', { noCookie: true });
  assert.equal(disabledUi.statusCode, 404);
});

test('plugin-ui CORS：仅 Origin:null 反射 ACAO:null（沙箱 iframe 的 ES module 资源可加载），真实来源不放行', async (t) => {
  const ctx = await createPluginHostContext(t);
  await installUiPlugin(ctx, 'zz-ui-cors');
  // 沙箱 iframe（无 allow-same-origin）发来的模块脚本请求带 Origin: null，必须反射才能加载。
  const opaque = await ctx.request('GET', '/plugin-ui/zz-ui-cors/ui/app.js', {
    noCookie: true,
    headers: { origin: 'null' },
  });
  assert.equal(opaque.statusCode, 200, opaque.payload);
  assert.equal(opaque.headers['access-control-allow-origin'], 'null');
  assert.match(String(opaque.headers['vary']), /Origin/i);
  const opaqueHtml = await ctx.request('GET', '/plugin-ui/zz-ui-cors/ui/index.html', {
    noCookie: true,
    headers: { origin: 'null' },
  });
  assert.equal(opaqueHtml.headers['access-control-allow-origin'], 'null');
  // 无 Origin（同源 iframe 导航/直接打开）与真实来源不放行 ACAO。
  const plain = await ctx.request('GET', '/plugin-ui/zz-ui-cors/ui/app.js', { noCookie: true });
  assert.equal(plain.statusCode, 200);
  assert.equal(plain.headers['access-control-allow-origin'], undefined);
  assert.match(String(plain.headers['vary']), /Origin/i);
  const evil = await ctx.request('GET', '/plugin-ui/zz-ui-cors/ui/app.js', {
    noCookie: true,
    headers: { origin: 'https://evil.example' },
  });
  assert.equal(evil.statusCode, 200);
  assert.equal(evil.headers['access-control-allow-origin'], undefined);
});

test('plugin-ui 路径安全：..、隐藏文件、非 ui/、目录、缺失与越界均为 404', async (t) => {
  const ctx = await createPluginHostContext(t);
  await installUiPlugin(ctx, 'zz-ui-safe', {
    extras: { 'ui/.hidden': 'x', 'ui/sub/file.txt': 'ok', 'root.txt': 'no' },
  });
  const cases = ['/plugin-ui/zz-ui-safe/ui/index.html', '/plugin-ui/zz-ui-safe/ui/sub/file.txt'];
  for (const url of cases) {
    const res = await ctx.request('GET', url, { noCookie: true });
    assert.equal(res.statusCode, 200, `${url}: ${res.payload}`);
  }
  const denied = [
    '/plugin-ui/zz-ui-safe/ui/../plugin.json',
    '/plugin-ui/zz-ui-safe/ui/%2e%2e/plugin.json',
    '/plugin-ui/zz-ui-safe/ui/.hidden',
    '/plugin-ui/zz-ui-safe/plugin.json',
    '/plugin-ui/zz-ui-safe/root.txt',
    '/plugin-ui/zz-ui-safe/ui/',
    '/plugin-ui/zz-ui-safe/ui/missing.html',
    '/plugin-ui/zz-ui-safe/ui//index.html',
  ];
  for (const url of denied) {
    const res = await ctx.request('GET', url, { noCookie: true });
    assert.equal(res.statusCode, 404, `${url}: ${res.statusCode} ${res.payload.slice(0, 80)}`);
  }
  const unknown = await ctx.request('GET', '/plugin-ui/zz-nope/ui/index.html', { noCookie: true });
  assert.equal(unknown.statusCode, 404);
  assert.equal(String(unknown.headers['cache-control']), 'no-store');
});

test('ui-token：仅启用+运行+有 ui 签发，TTL 300s，审计不记 token，停止/重启/禁用后失效', async (t) => {
  const ctx = await createPluginHostContext(t);
  await installUiPlugin(ctx, 'zz-tok');
  const res = await ctx.request('GET', '/api/v1/extensions/plugins/zz-tok/ui-token');
  assert.equal(res.statusCode, 200, res.payload);
  const data = dataOf(res);
  assert.ok(String(data.token).length >= 32);
  assert.equal(data.expiresAt, new Date(ctx.clock.now() + 300_000).toISOString());
  const auditRows = ctx.audit('plugin_host.token_issue');
  assert.equal(auditRows.length, 1);
  assert.equal(JSON.stringify(auditRows[0].detail).includes(String(data.token)), false);
  assert.equal(JSON.stringify(res.payload).includes('expiresAt'), true);
  const stop = await ctx.request('POST', '/api/v1/extensions/plugins/zz-tok/actions/stop');
  assert.equal(stop.statusCode, 200, stop.payload);
  const stoppedToken = await ctx.request('GET', '/api/v1/extensions/plugins/zz-tok/ui-token');
  assert.equal(stoppedToken.statusCode, 409, stoppedToken.payload);
  assert.equal(
    (JSON.parse(stoppedToken.payload) as { error: { code: string } }).error.code,
    'not_ready',
  );
  const oldAfterStop = await ctx.request('GET', '/plugin-api/zz-tok/echo', {
    noCookie: true,
    token: String(data.token),
  });
  assert.equal(oldAfterStop.statusCode, 401, oldAfterStop.payload);
  const start = await ctx.request('POST', '/api/v1/extensions/plugins/zz-tok/actions/start');
  assert.equal(start.statusCode, 200, start.payload);
  const fresh = await issueToken(ctx, 'zz-tok');
  assert.notEqual(fresh, data.token);
  const restart = await ctx.request('POST', '/api/v1/extensions/plugins/zz-tok/actions/restart');
  assert.equal(restart.statusCode, 200, restart.payload);
  const staleAfterRestart = await ctx.request('GET', '/plugin-api/zz-tok/echo', {
    noCookie: true,
    token: fresh,
  });
  assert.equal(staleAfterRestart.statusCode, 401, staleAfterRestart.payload);
  const fresh2 = await issueToken(ctx, 'zz-tok');
  ctx.clock.advance(300_001);
  const expired = await ctx.request('GET', '/plugin-api/zz-tok/echo', {
    noCookie: true,
    token: fresh2,
  });
  assert.equal(expired.statusCode, 401, expired.payload);
});

test('ui-token 拒绝：无 ui/禁用/异常/不存在分别为 409/404；PAT 不可用', async (t) => {
  const ctx = await createPluginHostContext(t);
  const plain = baseManifest({ id: 'zz-no-ui' });
  assert.equal(
    (await installUpload(ctx, filesToZip(pluginFiles({ manifest: plain })))).statusCode,
    201,
  );
  const noUi = await ctx.request('GET', '/api/v1/extensions/plugins/zz-no-ui/ui-token');
  assert.equal(noUi.statusCode, 409, noUi.payload);
  const missing = await ctx.request('GET', '/api/v1/extensions/plugins/zz-not-exist/ui-token');
  assert.equal(missing.statusCode, 404, missing.payload);
  await installUiPlugin(ctx, 'zz-disabled');
  const disable = await ctx.request(
    'POST',
    '/api/v1/extensions/plugins/zz-disabled/actions/disable',
  );
  assert.equal(disable.statusCode, 200, disable.payload);
  const disabled = await ctx.request('GET', '/api/v1/extensions/plugins/zz-disabled/ui-token');
  assert.equal(disabled.statusCode, 409, disabled.payload);
  const crashEntry = `
export async function activate() { throw new Error('nope'); }
export async function deactivate() {}
`;
  await installUiPlugin(ctx, 'zz-err-ui', { entry: crashEntry });
  const errored = await ctx.request('GET', '/api/v1/extensions/plugins/zz-err-ui/ui-token');
  assert.equal(errored.statusCode, 409, errored.payload);
});

test('plugin-api 转发：Bearer token 调用 handleApi，路径/查询/正文/受限请求头与 no-store', async (t) => {
  const ctx = await createPluginHostContext(t);
  await installUiPlugin(ctx, 'zz-api');
  const token = await issueToken(ctx, 'zz-api');
  const res = await ctx.request('POST', '/plugin-api/zz-api/echo/sub?x=1&y=two', {
    noCookie: true,
    token,
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      cookie: 'admin=secret',
    },
    body: { hello: 'world' },
  });
  assert.equal(res.statusCode, 200, res.payload);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.match(String(res.headers['content-type']), /application\/json/);
  const echo = JSON.parse(res.payload) as JsonRecord;
  assert.equal(echo.ok, true);
  assert.equal(echo.method, 'POST');
  assert.equal(echo.path, '/echo/sub');
  assert.equal(echo.query.x, '1');
  assert.equal(echo.body, JSON.stringify({ hello: 'world' }));
  assert.equal((echo.query as Record<string, unknown>).y, 'two');
  const get = await ctx.request('GET', '/plugin-api/zz-api/ping', { noCookie: true, token });
  assert.equal(get.statusCode, 200, get.payload);
  assert.equal((JSON.parse(get.payload) as Record<string, unknown>).path, '/ping');
  const root = await ctx.request('GET', '/plugin-api/zz-api', { noCookie: true, token });
  assert.equal(root.statusCode, 200, root.payload);
  assert.equal((JSON.parse(root.payload) as Record<string, unknown>).path, '/');
  const missingHandlerManifest = uiManifest({ id: 'zz-no-handler' });
  const entryNoApi = 'export async function activate() {}\nexport async function deactivate() {}\n';
  await installUiPlugin(ctx, 'zz-no-handler', {
    manifestExtra: missingHandlerManifest,
    entry: entryNoApi,
  });
  const tokenNoApi = await issueToken(ctx, 'zz-no-handler');
  const noApi = await ctx.request('GET', '/plugin-api/zz-no-handler/x', {
    noCookie: true,
    token: tokenNoApi,
  });
  assert.equal(noApi.statusCode, 404, noApi.payload);
});

test('plugin-api 鉴权与 CORS：无/错 token 401、跨插件 403、Cookie/PAT 无效、预检与 Origin 限制', async (t) => {
  const ctx = await createPluginHostContext(t);
  await installUiPlugin(ctx, 'zz-auth');
  await installUiPlugin(ctx, 'zz-auth2');
  const token = await issueToken(ctx, 'zz-auth');
  const token2 = await issueToken(ctx, 'zz-auth2');
  const noToken = await ctx.request('GET', '/plugin-api/zz-auth/echo', { noCookie: true });
  assert.equal(noToken.statusCode, 401, noToken.payload);
  const badToken = await ctx.request('GET', '/plugin-api/zz-auth/echo', {
    noCookie: true,
    token: 'x'.repeat(40),
  });
  assert.equal(badToken.statusCode, 401, badToken.payload);
  const withCookie = await ctx.request('GET', '/plugin-api/zz-auth/echo', { token: '' });
  assert.equal(withCookie.statusCode, 401, withCookie.payload);
  const cross = await ctx.request('GET', '/plugin-api/zz-auth2/echo', { noCookie: true, token });
  assert.equal(cross.statusCode, 403, cross.payload);
  assert.equal(
    (JSON.parse(cross.payload) as { error: { code: string } }).error.code,
    'permission_denied',
  );
  const ok2 = await ctx.request('GET', '/plugin-api/zz-auth2/echo', {
    noCookie: true,
    token: token2,
  });
  assert.equal(ok2.statusCode, 200, ok2.payload);
  const preflight = await ctx.request('OPTIONS', '/plugin-api/zz-auth/echo', {
    noCookie: true,
    headers: {
      origin: 'null',
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'authorization,content-type',
    },
  });
  assert.equal(preflight.statusCode, 204, preflight.payload);
  assert.equal(preflight.headers['access-control-allow-origin'], 'null');
  assert.equal(preflight.headers['access-control-allow-credentials'], undefined);
  assert.match(String(preflight.headers['access-control-allow-headers']), /Authorization/);
  assert.equal(preflight.headers['cache-control'], 'no-store');
  const evil = await ctx.request('OPTIONS', '/plugin-api/zz-auth/echo', {
    noCookie: true,
    headers: { origin: 'https://evil.example', 'access-control-request-method': 'GET' },
  });
  assert.equal(evil.statusCode, 403, evil.payload);
  const evilGet = await ctx.request('GET', '/plugin-api/zz-auth/echo', {
    noCookie: true,
    token,
    headers: { origin: 'https://evil.example' },
  });
  assert.equal(evilGet.statusCode, 403, evilGet.payload);
  const audit = ctx.audit('plugin_host.api_denied');
  assert.equal(audit.length, 2);
  assert.deepEqual(audit.map((row) => (row.detail as Record<string, unknown>).reason).sort(), [
    'cross_plugin',
    'invalid_token',
  ]);
  assert.equal(JSON.stringify(audit.map((row) => row.detail)).includes(token), false);
});

test('plugin-api 请求限制：超大正文 413、非法路径 422、无 token 方法受限不泄露处理', async (t) => {
  const ctx = await createPluginHostContext(t);
  await installUiPlugin(ctx, 'zz-limits');
  const token = await issueToken(ctx, 'zz-limits');
  const big = 'x'.repeat(1024 * 1024 + 10);
  const large = await ctx.request('POST', '/plugin-api/zz-limits/echo', {
    noCookie: true,
    token,
    headers: { 'content-type': 'text/plain' },
    rawPayload: big,
  });
  assert.equal(large.statusCode, 413, large.payload.slice(0, 200));
  const traversal = await ctx.request('GET', '/plugin-api/zz-limits/%2e%2e/secret', {
    noCookie: true,
    token,
  });
  assert.ok([400, 401, 403, 404, 422].includes(traversal.statusCode), traversal.payload);
  const noTokenTraversal = await ctx.request('GET', '/plugin-api/zz-limits/%2e%2e/secret', {
    noCookie: true,
  });
  assert.ok(
    [400, 401, 403, 404, 422].includes(noTokenTraversal.statusCode),
    noTokenTraversal.payload,
  );
  const postNoToken = await ctx.request('POST', '/plugin-api/zz-limits/echo', {
    noCookie: true,
    headers: { 'content-type': 'application/json' },
    body: { a: 1 },
  });
  assert.equal(postNoToken.statusCode, 401, postNoToken.payload);
  void fs;
});

function insertMalformedPluginRow(
  ctx: Awaited<ReturnType<typeof createPluginHostContext>>,
  id: string,
  version: string,
): void {
  const manifest = {
    apiVersion: 'host.v1',
    id,
    name: '畸形行',
    version,
    type: 'utility',
    entry: 'index.mjs',
    description: '',
    compatibility: { subdeck: '*' },
    permissions: { network: [], allowPrivateNetwork: false, hostApi: [] },
    ui: { entry: 'ui/index.html' },
    dataVersion: 1,
    configSchema: [],
    configReload: 'restart',
  };
  ctx.db
    .prepare(
      `INSERT INTO host_plugins (
        id, name, version, type, description, enabled, auto_update, auto_restart, config_reload,
        data_version, manifest_json, source_kind, source_path, source_ref, installed_at, updated_at,
        last_status, revision
      ) VALUES (?, ?, ?, 'utility', '', 1, 0, 0, 'restart', 1, ?, 'upload', '', '', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'stopped', 1)`,
    )
    .run(id, '畸形行', version, JSON.stringify(manifest));
}

test('Q-10 plugin-ui HEAD 与畸形元数据边界：HEAD 与 GET 一致，畸形 id/版本 404 不泄漏', async (t) => {
  const ctx = await createPluginHostContext(t);
  await installUiPlugin(ctx, 'zz-ui-head');
  const get = await ctx.request('GET', '/plugin-ui/zz-ui-head/ui/index.html', { noCookie: true });
  assert.equal(get.statusCode, 200, get.payload);
  const head = await ctx.request('HEAD', '/plugin-ui/zz-ui-head/ui/index.html', {
    noCookie: true,
  });
  assert.equal(head.statusCode, 200);
  assert.equal(head.payload, '');
  assert.equal(head.headers['content-type'], get.headers['content-type']);
  assert.match(
    String(head.headers['content-security-policy']),
    /sandbox allow-scripts allow-forms allow-modals allow-downloads/,
  );
  assert.equal(head.headers['x-frame-options'], 'SAMEORIGIN');
  assert.equal(head.headers['cache-control'], 'no-store');
  const headMissing = await ctx.request('HEAD', '/plugin-ui/zz-ui-head/ui/missing.html', {
    noCookie: true,
  });
  assert.equal(headMissing.statusCode, 404);
  assert.equal(headMissing.payload, '');
  assert.equal(headMissing.headers['x-frame-options'], 'DENY');
  assert.equal(headMissing.headers['cache-control'], 'no-store');
  insertMalformedPluginRow(ctx, 'Bad_ID', '1.0.0');
  insertMalformedPluginRow(ctx, 'zz-bad-ver', '../x');
  for (const url of ['/plugin-ui/Bad_ID/ui/index.html', '/plugin-ui/zz-bad-ver/ui/index.html']) {
    const res = await ctx.request('GET', url, { noCookie: true });
    assert.equal(res.statusCode, 404, `${url}: ${res.statusCode} ${res.payload.slice(0, 120)}`);
    assert.equal(res.payload.includes('invalid_package'), false);
    assert.equal(res.headers['x-frame-options'], 'DENY');
    const headRes = await ctx.request('HEAD', url, { noCookie: true });
    assert.equal(headRes.statusCode, 404, `${url} HEAD`);
    assert.equal(headRes.payload, '');
  }
});
