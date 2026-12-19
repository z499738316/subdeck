import assert from 'node:assert/strict';
import { spawn as realSpawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';
import {
  MINIMAL_UI,
  createPluginHostContext,
  createPatToken,
  filesToZip,
  pluginFiles,
  previewUpload,
  installUpload,
  uploadUpgrade,
  baseManifest,
  type HostCtx,
} from './helpers/plugin-host-fixtures.ts';
import {
  ECHO_HTTP_ENTRY,
  assertFixedError,
  httpRequest,
  installEntryPlugin,
  jsonBody,
  listenTestServer,
  parseRawBody,
  parseRawStatus,
  publicHttpManifest,
  rawSocketRequest,
  scanDbForSentinel,
  scanDirForSentinel,
} from './helpers/plugin-host-http-fixtures.ts';

import { registerPublicHttpConnectHandler } from '../src/http/fastify/routes/plugin-host-surface-routes.js';
import { PUBLIC_HTTP_ALLOW } from '../src/modules/plugin-host/plugin-http-limits.js';
import {
  createSocketResponse,
  newPublicRequestId,
  sendPublicError,
} from '../src/modules/plugin-host/public-http-errors.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function headerOf(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const value = headers[name];
  return Array.isArray(value) ? value.join(', ') : value;
}

function assertSecurityHeaders(result: {
  headers: Record<string, string | string[] | undefined>;
}): void {
  assert.equal(headerOf(result.headers, 'cache-control'), 'no-store');
  assert.equal(headerOf(result.headers, 'x-content-type-options'), 'nosniff');
  assert.equal(headerOf(result.headers, 'referrer-policy'), 'no-referrer');
  assert.equal(headerOf(result.headers, 'x-frame-options'), 'DENY');
  assert.ok(headerOf(result.headers, 'permissions-policy'));
  assert.match(String(headerOf(result.headers, 'x-request-id')), UUID_PATTERN);
}

function assertCorsHeaders(result: {
  headers: Record<string, string | string[] | undefined>;
}): void {
  assert.equal(headerOf(result.headers, 'access-control-allow-origin'), '*');
  assert.equal(headerOf(result.headers, 'vary'), 'Origin');
  assert.ok(
    String(headerOf(result.headers, 'access-control-expose-headers')).includes('X-Request-Id'),
  );
  assert.equal(result.headers['access-control-allow-credentials'], undefined);
}

function parseRawHeaders(raw: string): Record<string, string> {
  const index = raw.indexOf('\r\n\r\n');
  const head = index < 0 ? raw : raw.slice(0, index);
  const out: Record<string, string> = {};
  for (const line of head.split('\r\n').slice(1)) {
    const pos = line.indexOf(':');
    if (pos <= 0) continue;
    out[line.slice(0, pos).trim().toLowerCase()] = line.slice(pos + 1).trim();
  }
  return out;
}

async function previewBundle(ctx: HostCtx, manifest: Record<string, unknown>) {
  const zip = filesToZip(pluginFiles({ manifest }));
  return previewUpload(ctx, zip);
}

function auditDetails(ctx: HostCtx, action: string) {
  return ctx.audit(action).map((row) => ({
    ...row,
    detail: row.detail as Record<string, unknown>,
  }));
}

async function checkOldManifestPreview(ctx: HostCtx): Promise<void> {
  const oldPreview = await previewBundle(ctx, baseManifest({ id: 'zz-old-period' }));
  assert.equal(oldPreview.statusCode, 200, oldPreview.payload);
  const oldData = JSON.parse(oldPreview.payload).data as Record<string, unknown>;
  assert.equal((oldData.permissions as Record<string, unknown>).publicHttp, false);
  assert.equal(
    (oldData.manifest as { permissions: { publicHttp: boolean } }).permissions.publicHttp,
    false,
  );
  const oldSummary = oldData.permissionSummary as Array<Record<string, unknown>>;
  assert.equal(
    oldSummary.some((item) => item.key === 'publicHttp'),
    false,
  );
}

async function checkNewManifestPreview(ctx: HostCtx): Promise<void> {
  const newPreview = await previewBundle(ctx, publicHttpManifest('zz-new-period'));
  assert.equal(newPreview.statusCode, 200, newPreview.payload);
  const newData = JSON.parse(newPreview.payload).data as Record<string, unknown>;
  assert.equal((newData.permissions as Record<string, unknown>).publicHttp, true);
  const item = (newData.permissionSummary as Array<Record<string, unknown>>).find(
    (entry) => entry.key === 'publicHttp',
  );
  assert.deepEqual(item, {
    key: 'publicHttp',
    label: '公共 HTTP 路由',
    warn: true,
    detail: '允许通过 /plugin-http/<id>/* 对外提供 HTTP 接口，请确认插件自管鉴权',
  });
  assert.ok(
    (newData.risk as { risks: string[] }).risks.includes(
      '包含公共 HTTP 路由权限，插件将对外暴露 /plugin-http/<id>/*，请确认插件自管认证与限流。',
    ),
  );
  assert.ok((newData.permissionCategories as string[]).includes('public_http'));
  assert.equal(newData.permissionCount, 2);
  assert.equal((newData.permissionAdded as Record<string, unknown>).publicHttpAdded, true);
  assert.equal((newData.permissionAdded as Record<string, unknown>).hasAdded, true);
}

async function checkInvalidPublicHttp(ctx: HostCtx): Promise<void> {
  for (const bad of ['yes', 1, null, [], {}]) {
    const manifest = baseManifest({
      id: 'zz-bad-period',
      permissions: { network: [], allowPrivateNetwork: false, hostApi: [], publicHttp: bad },
    });
    const res = await previewBundle(ctx, manifest);
    assert.equal(res.statusCode, 422, `${JSON.stringify(bad)} -> ${res.payload}`);
    const err = JSON.parse(res.payload).error as {
      code: string;
      fieldErrors: Array<{ path: string }>;
    };
    assert.equal(err.code, 'manifest_invalid');
    assert.ok(
      err.fieldErrors.some((field) => field.path === 'manifest.permissions.publicHttp'),
      JSON.stringify(err.fieldErrors),
    );
  }
  const unknown = baseManifest({
    id: 'zz-unknown-period',
    permissions: { network: [], allowPrivateNetwork: false, hostApi: [], unknownPerm: true },
  });
  assert.equal((await previewBundle(ctx, unknown)).statusCode, 422);
}

test('AC-01 publicHttp 权限：旧 manifest 兼容、摘要/风险/分类/计数、非法类型 422 字段路径', async (t) => {
  const ctx = await createPluginHostContext(t);
  await checkOldManifestPreview(ctx);
  await checkNewManifestPreview(ctx);
  await checkInvalidPublicHttp(ctx);
});

test('AC-01 权限函数与 19 动作：短标签、差异、11 token 与后端/前端一致', async () => {
  const perms = await import('../src/modules/plugin-host/permissions.js');
  const types = await import('../src/modules/plugin-host/types.js');
  assert.equal(types.HOST_API_TOKENS.length, 11);
  const base: Record<string, unknown> = {
    network: [],
    allowPrivateNetwork: false,
    hostApi: [],
    publicHttp: false,
  };
  const enabled: Record<string, unknown> = {
    network: ['example.com'],
    allowPrivateNetwork: true,
    hostApi: ['http.request'],
    publicHttp: true,
  };
  const summary = perms.permissionSummary(enabled as never);
  assert.equal(summary[0].key, 'publicHttp');
  assert.equal(summary[0].label, '公共 HTTP 路由');
  assert.equal(summary[0].warn, true);
  assert.ok(perms.shortPermissionSummary(enabled as never).includes('公共路由'));
  assert.ok(perms.permissionRisk(enabled as never).risks.includes(perms.PUBLIC_HTTP_RISK));
  assert.ok(perms.permissionCategories(enabled as never).includes('public_http'));
  assert.equal(perms.permissionCount(enabled as never), 4);
  const diff = perms.diffPermissions(base as never, enabled as never);
  assert.equal(diff.publicHttpAdded, true);
  assert.equal(diff.hasAdded, true);
  assert.equal(
    perms.diffPermissions(enabled as never, { ...enabled, publicHttp: false } as never)
      .publicHttpAdded,
    false,
  );
  assert.equal(perms.HOST_METHOD_PERMISSIONS['http.stream'], 'http.request');
  assert.equal(perms.methodAllowedByManifest(enabled as never, 'http.stream'), true);
  assert.equal(
    perms.methodAllowedByManifest({ ...enabled, network: [] } as never, 'http.stream'),
    false,
  );
});

test('AC-01 升级新增 publicHttp 需确认并写 permission_confirm，旧 manifest 不重确认', async (t) => {
  const ctx = await createPluginHostContext(t);
  const v1 = baseManifest({ id: 'zz-upgrade-period', version: '1.0.0' });
  const installed = await installUpload(
    ctx,
    filesToZip(pluginFiles({ manifest: v1 })),
    'plugin.zip',
  );
  assert.equal(installed.statusCode, 201, installed.payload);
  const v2Manifest = publicHttpManifest('zz-upgrade-period', { version: '1.1.0' });
  const v2 = filesToZip(pluginFiles({ manifest: v2Manifest, entry: ECHO_HTTP_ENTRY }));
  const confirm = await uploadUpgrade(ctx, 'zz-upgrade-period', v2);
  assert.equal(confirm.statusCode, 409, confirm.payload);
  const err = JSON.parse(confirm.payload).error as {
    code: string;
    details: Record<string, unknown>;
  };
  assert.equal(err.code, 'confirmation_required');
  assert.equal(err.details.requiresPermissionConfirm, true);
  const accepted = await uploadUpgrade(ctx, 'zz-upgrade-period', v2, 'plugin.zip', {
    acknowledgePermissions: 'true',
  });
  assert.equal(accepted.statusCode, 200, accepted.payload);
  const detail = JSON.parse(accepted.payload).data as { permissionsFull: { publicHttp: boolean } };
  assert.equal(detail.permissionsFull.publicHttp, true);
  assert.ok(auditDetails(ctx, 'plugin_host.permission_confirm').length >= 1);
});

test('AC-02 可用性矩阵：404/503 固定体、状态隔离与既有路由不冲突', async (t) => {
  const ctx = await createPluginHostContext(t);
  const port = await listenTestServer(ctx);
  await installEntryPlugin(ctx, 'zz-pub-ok', ECHO_HTTP_ENTRY);
  const noHandlerManifest = publicHttpManifest('zz-pub-nohandler');
  await (
    await import('./helpers/plugin-host-fixtures.ts')
  ).installUpload(ctx, filesToZip(pluginFiles({ manifest: noHandlerManifest })));
  await installEntryPlugin(ctx, 'zz-pub-off', ECHO_HTTP_ENTRY, {
    permissions: { publicHttp: false },
  });
  const stopManifest = publicHttpManifest('zz-pub-stopped');
  await (
    await import('./helpers/plugin-host-fixtures.ts')
  ).installUpload(ctx, filesToZip(pluginFiles({ manifest: stopManifest, entry: ECHO_HTTP_ENTRY })));
  await ctx.request('POST', '/api/v1/extensions/plugins/zz-pub-stopped/actions/stop', { body: {} });
  const ok = await httpRequest(port, 'GET', '/plugin-http/zz-pub-ok/v1/ping');
  assert.equal(ok.status, 200, ok.text);
  assert.equal(jsonBody(ok).path, '/v1/ping');
  const cases: Array<[string, number, string]> = [
    ['/plugin-http/zz-pub-nohandler/v1/ping', 404, 'not_found'],
    ['/plugin-http/zz-pub-off/v1/ping', 404, 'not_found'],
    ['/plugin-http/zz-unknown/v1/ping', 404, 'not_found'],
    ['/plugin-http/Bad_Id/v1/ping', 404, 'not_found'],
    ['/plugin-http', 404, 'not_found'],
    ['/plugin-http/', 404, 'not_found'],
    ['/plugin-http/zz-pub-stopped/v1/ping', 503, 'plugin_unavailable'],
  ];
  const bodies: string[] = [];
  for (const [url, status, code] of cases) {
    const res = await httpRequest(port, 'GET', url);
    assertFixedError(res, status, code);
    assertSecurityHeaders(res);
    assertCorsHeaders(res);
    if (status === 404) bodies.push(res.text);
  }
  assert.equal(new Set(bodies).size, 1, '404 bodies must be byte-identical');
  const restart = await ctx.request(
    'POST',
    '/api/v1/extensions/plugins/zz-pub-stopped/actions/start',
    { body: {} },
  );
  assert.equal(restart.statusCode, 200, restart.payload);
  assert.equal((await httpRequest(port, 'GET', '/plugin-http/zz-pub-stopped/v1/ping')).status, 200);
  await ctx.request('POST', '/api/v1/extensions/plugins/zz-pub-ok/actions/disable', { body: {} });
  assertFixedError(
    await httpRequest(port, 'GET', '/plugin-http/zz-pub-ok/v1/ping'),
    404,
    'not_found',
  );
  const admin = await ctx.request('GET', '/api/v1/extensions/plugins');
  assert.equal(admin.statusCode, 200, admin.payload);
  assert.equal((await httpRequest(port, 'GET', '/plugin-httpfoo')).status, 404);
  const pluginApi = await httpRequest(port, 'GET', '/plugin-api/zz-pub-ok/ping');
  assert.equal(pluginApi.status, 401, pluginApi.text);
});

test('AC-02 从未成功启动（httpCapable 未知）：固定 503 与安全头/CORS', async (t) => {
  const ctx = await createPluginHostContext(t);
  const port = await listenTestServer(ctx);
  const entry = `
export async function activate() { throw new Error('start-fail'); }
export async function handleHttp(request, response) { return response.json(200, { ok: true }); }
`;
  await installEntryPlugin(ctx, 'zz-pub-badstart', entry);
  const bad = await httpRequest(port, 'GET', '/plugin-http/zz-pub-badstart/v1/ping');
  assertFixedError(bad, 503, 'plugin_unavailable');
  assertSecurityHeaders(bad);
  assertCorsHeaders(bad);
});

const UPGRADE_REGISTRY = 'http://127.0.0.1:4873/';

function stalledNpmSpawn() {
  let releaseFn: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    releaseFn = resolve;
  });
  let spawnedFn: () => void = () => undefined;
  const spawned = new Promise<void>((resolve) => {
    spawnedFn = resolve;
  });
  const spawnImpl = (cmd: string, args: string[], options: Record<string, unknown>) => {
    if (args[1] !== 'ci') return realSpawn(cmd, args, options as never);
    spawnedFn();
    const child = new EventEmitter() as EventEmitter & Record<string, unknown>;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => true;
    void released.then(() => {
      try {
        const target = path.join(String(options.cwd), 'node_modules', 'left-pad');
        fs.mkdirSync(target, { recursive: true });
        fs.writeFileSync(path.join(target, 'index.js'), 'module.exports = 1;\n');
      } finally {
        child.emit('close', 0);
      }
    });
    return child;
  };
  return { spawnImpl, spawned, release: () => releaseFn() };
}

function upgradeZipV2(id: string): Buffer {
  const lock = {
    name: id,
    version: '1.1.0',
    lockfileVersion: 3,
    packages: {
      '': { dependencies: { 'left-pad': '1.0.0' } },
      'node_modules/left-pad': {
        version: '1.0.0',
        resolved: `${UPGRADE_REGISTRY}left-pad/-/left-pad-1.0.0.tgz`,
        integrity: 'sha512-abcdefghijklmnopqrstuv',
      },
    },
  };
  return filesToZip(
    pluginFiles({
      manifest: publicHttpManifest(id, { version: '1.1.0' }),
      entry: ECHO_HTTP_ENTRY,
      packageJson: { name: id, version: '1.1.0', dependencies: { 'left-pad': '1.0.0' } },
      lockfile: lock,
    }),
  );
}

function activeDrip(port: number, pathValue: string) {
  let markFirstChunk: () => void = () => undefined;
  const firstChunk = new Promise<void>((resolve) => {
    markFirstChunk = resolve;
  });
  const done = new Promise<{ status: number; text: string }>((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, method: 'GET', path: pathValue },
      (res) => {
        const chunks: Buffer[] = [];
        const finish = (): void =>
          resolve({ status: res.statusCode || 0, text: Buffer.concat(chunks).toString('utf8') });
        res.on('data', (chunk: Buffer) => {
          chunks.push(chunk);
          markFirstChunk();
        });
        res.on('end', finish);
        res.on('aborted', finish);
        res.on('error', finish);
      },
    );
    req.on('error', reject);
    req.end();
  });
  return { firstChunk, done };
}

test('AC-02 upgrading 窗口：下载/暂存阶段公共路由 503 且活跃流中止，完成后恢复', async (t) => {
  const deps = stalledNpmSpawn();
  const ctx = await createPluginHostContext(t, {
    npmRegistry: UPGRADE_REGISTRY,
    spawnImpl: deps.spawnImpl,
  });
  const port = await listenTestServer(ctx);
  await installEntryPlugin(ctx, 'zz-upd-pub', ECHO_HTTP_ENTRY, { version: '1.0.0' });
  const active = activeDrip(port, '/plugin-http/zz-upd-pub/drip?ms=5000');
  await active.firstChunk;
  const upgradePromise = uploadUpgrade(ctx, 'zz-upd-pub', upgradeZipV2('zz-upd-pub'), 'v2.zip');
  await deps.spawned;
  const activeResult = await active.done;
  assert.equal(activeResult.status, 200);
  assert.equal(activeResult.text.includes('first'), true);
  assert.equal(activeResult.text.includes('second'), false);
  const during = await httpRequest(port, 'GET', '/plugin-http/zz-upd-pub/v1/ping');
  assertFixedError(during, 503, 'plugin_unavailable');
  deps.release();
  const upgraded = await upgradePromise;
  assert.equal(upgraded.statusCode, 200, upgraded.payload);
  const after = await httpRequest(port, 'GET', '/plugin-http/zz-upd-pub/v1/ping');
  assert.equal(after.status, 200, after.text);
});

async function checkEchoWhitelist(port: number): Promise<{
  echoed: Awaited<ReturnType<typeof httpRequest>>;
  cookieSentinel: string;
}> {
  const cookieSentinel = 'SENTINEL-COOKIE-VALUE';
  const headers: Record<string, string> = {
    cookie: `cd_session=${cookieSentinel}`,
    'x-csrf-token': 'SENTINEL-CSRF',
    authorization: 'Bearer wbk_test_key_123',
    'x-api-key': 'wk_test_alternate',
    'x-forwarded-for': '203.0.113.99',
    'x-subdeck-proxy-token': 'SENTINEL-PROXY',
    referer: 'https://evil.example/',
    origin: 'https://evil.example',
    'x-request-id': 'client-supplied-id',
    'user-agent': 'U'.repeat(400),
    accept: 'application/json',
  };
  const echoed = await httpRequest(port, 'GET', '/plugin-http/zz-auth/auth', { headers });
  assert.equal(echoed.status, 200, echoed.text);
  const body = jsonBody(echoed) as {
    authorization: string | null;
    apiKey: string | null;
    headers: Record<string, string>;
  };
  assert.equal(body.authorization, 'Bearer wbk_test_key_123');
  assert.equal(body.apiKey, 'wk_test_alternate');
  for (const stripped of [
    'cookie',
    'referer',
    'origin',
    'x-forwarded-for',
    'x-subdeck-proxy-token',
    'x-csrf-token',
  ]) {
    assert.equal(body.headers[stripped], undefined, stripped);
  }
  assert.equal(body.headers['x-request-id'], headerOf(echoed.headers, 'x-request-id'));
  assert.notEqual(body.headers['x-request-id'], 'client-supplied-id');
  assert.match(body.headers['x-request-id'], UUID_PATTERN);
  assert.equal(body.headers['user-agent'].length, 300);
  assertSecurityHeaders(echoed);
  assertCorsHeaders(echoed);
  assert.equal(echoed.headers['set-cookie'], undefined);
  return { echoed, cookieSentinel };
}

async function checkPatIsolation(ctx: HostCtx, port: number): Promise<string> {
  const pat = await createPatToken(ctx, 'readwrite');
  for (const value of [`Bearer ${pat}`, `bEaReR ${pat}`, `Bearer   ${pat}`]) {
    const denied = await httpRequest(port, 'GET', '/plugin-http/zz-auth/pat-hit', {
      headers: { authorization: value },
    });
    assertFixedError(denied, 401, 'invalid_credential');
    assert.equal(denied.text.includes(pat), false);
    assert.equal(headerOf(denied.headers, 'www-authenticate'), 'Bearer');
    assertCorsHeaders(denied);
  }
  const patKey = await httpRequest(port, 'GET', '/plugin-http/zz-auth/pat-hit', {
    headers: { 'x-api-key': pat },
  });
  assertFixedError(patKey, 401, 'invalid_credential');
  assert.equal(patKey.text.includes(pat), false);
  const patHitFile = path.join(ctx.dataDir, 'plugins-data', 'zz-auth', 'pat-hit.txt');
  assert.equal(fs.existsSync(patHitFile), false, 'PAT must not reach plugin');
  const okHit = await httpRequest(port, 'GET', '/plugin-http/zz-auth/pat-hit', {
    headers: { authorization: 'Bearer wbk_test_key_123' },
  });
  assert.equal(okHit.status, 200, okHit.text);
  assert.equal(fs.existsSync(patHitFile), true);
  return pat;
}

function installUiPublicPlugin(ctx: HostCtx, id: string) {
  const manifest = publicHttpManifest(id, {
    ui: { entry: 'ui/index.html' },
    menu: { label: '公共令牌插件', icon: 'puzzle' },
  });
  const zip = filesToZip(pluginFiles({ manifest, entry: ECHO_HTTP_ENTRY, uiHtml: MINIMAL_UI }));
  return installUpload(ctx, zip);
}

async function checkPageTokenOnPublicRoute(ctx: HostCtx, port: number): Promise<void> {
  const installed = await installUiPublicPlugin(ctx, 'zz-ptoken');
  assert.equal(installed.statusCode, 201, String(installed.payload));
  const tokenRes = await ctx.request('GET', '/api/v1/extensions/plugins/zz-ptoken/ui-token');
  assert.equal(tokenRes.statusCode, 200, tokenRes.payload);
  const token = String(
    ((JSON.parse(tokenRes.payload) as { data: { token: string } }).data || {}).token,
  );
  assert.ok(token.length >= 32);
  const echoed = await httpRequest(port, 'GET', '/plugin-http/zz-ptoken/auth', {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(echoed.status, 200, echoed.text);
  assert.equal((jsonBody(echoed) as { authorization: string }).authorization, `Bearer ${token}`);
  const admin = await ctx.request('GET', '/api/v1/extensions/plugins', {
    token,
    noCookie: true,
  });
  assert.equal(admin.statusCode, 401, admin.payload);
  assert.equal(scanDbForSentinel(ctx.db, token).length, 0);
  assert.equal(scanDirForSentinel(ctx.dataDir, token).length, 0);
}

test('AC-03 鉴权隔离：Cookie/PAT/白名单头/安全响应头/无会话污染与 sentinel 0 命中', async (t) => {
  const ctx = await createPluginHostContext(t);
  const port = await listenTestServer(ctx);
  await installEntryPlugin(ctx, 'zz-auth', ECHO_HTTP_ENTRY);
  const { cookieSentinel } = await checkEchoWhitelist(port);
  const pat = await checkPatIsolation(ctx, port);
  await checkPageTokenOnPublicRoute(ctx, port);
  const badHeader = await httpRequest(port, 'GET', '/plugin-http/zz-auth/bad-header');
  assertFixedError(badHeader, 500, 'plugin_error');
  assert.equal(badHeader.headers['set-cookie'], undefined);
  assert.equal(badHeader.headers['access-control-allow-credentials'], undefined);
  const admin = await ctx.request('GET', '/api/v1/extensions/plugins');
  assert.equal(admin.statusCode, 200);
  assert.equal(scanDbForSentinel(ctx.db, cookieSentinel).length, 0);
  assert.equal(scanDbForSentinel(ctx.db, pat).length, 0);
  assert.equal(scanDirForSentinel(ctx.dataDir, pat).length, 0);
  assert.equal(scanDirForSentinel(ctx.dataDir, cookieSentinel).length, 0);
  assert.equal(scanDirForSentinel(ctx.dataDir, 'SENTINEL-CSRF').length, 0);
});

async function checkPathMappings(port: number): Promise<void> {
  const valid = await httpRequest(
    port,
    'POST',
    '/plugin-http/zz-route/echo/v1/chat/completions?model=a&x=1&x=2',
    {
      headers: { 'content-type': 'application/json' },
      body: '{"a":1}',
    },
  );
  assert.equal(valid.status, 200, valid.text);
  const validBody = jsonBody(valid) as {
    path: string;
    query: Record<string, unknown>;
    method: string;
  };
  assert.equal(validBody.path, '/echo/v1/chat/completions');
  assert.deepEqual(validBody.query, { model: 'a', x: ['1', '2'] });
  assert.equal(validBody.method, 'POST');
  assert.equal(jsonBody(await httpRequest(port, 'GET', '/plugin-http/zz-route')).path, '/');
  assert.equal(
    jsonBody(await httpRequest(port, 'GET', '/plugin-http/zz-route/echo/EcHo/')).path,
    '/echo/EcHo/',
  );
  for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
    const res = await httpRequest(port, method, '/plugin-http/zz-route/echo/m');
    assert.equal(res.status, 200, `${method} ${res.text}`);
    assert.equal(jsonBody(res).method, method);
  }
  const head = await httpRequest(port, 'HEAD', '/plugin-http/zz-route/stream-head');
  assert.equal(head.status, 200);
  assert.equal(head.body.length, 0);
  const options = await httpRequest(port, 'OPTIONS', '/plugin-http/zz-route/echo/m', {
    headers: { origin: 'https://app.example', 'access-control-request-method': 'POST' },
  });
  assert.equal(options.status, 204);
  assert.equal(options.body.length, 0);
  assert.equal(
    headerOf(options.headers, 'access-control-allow-methods'),
    'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
  );
  assert.ok(
    String(headerOf(options.headers, 'access-control-allow-headers')).includes('X-API-Key'),
  );
  assert.equal(headerOf(options.headers, 'access-control-max-age'), '600');
  assertCorsHeaders(options);
}

async function checkMaliciousPaths(port: number): Promise<void> {
  const paths = [
    '/plugin-http/zz-route/../api/v1/x',
    '/plugin-http/zz-route/%2e%2e/api/v1/x',
    '/plugin-http/zz-route/%2E%2E/api',
    '/plugin-http/zz-route/a/./b',
    '/plugin-http/zz-route/%2e/x',
    '/plugin-http/zz-route/a%2fb',
    '/plugin-http/zz-route/a%5cb',
    '/plugin-http/zz-route/a%00b',
    '/plugin-http/zz-route/a//b',
    '/plugin-http/zz-route/a%25b',
    '/plugin-http/zz-route/a%0ab',
    '/plugin-http/zz-route/%zz',
    `/plugin-http/zz-route/${'a'.repeat(3000)}`,
    `/plugin-http/zz-route/${'a'.repeat(9000)}`,
    '/plugin-http/zz-route/echo/x#frag',
  ];
  for (const target of paths) {
    const res = await httpRequest(port, 'GET', target);
    assert.equal(
      res.status,
      400,
      `${target.slice(0, 80)} -> ${res.status} ${res.text.slice(0, 120)}`,
    );
    assertFixedError(res, 400, 'invalid_path');
  }
}

async function checkBadQueriesAndMethods(port: number): Promise<void> {
  const badQueries = [
    '/plugin-http/zz-route/echo?__proto__=1',
    '/plugin-http/zz-route/echo?constructor=1',
    '/plugin-http/zz-route/echo?prototype=1',
    `/plugin-http/zz-route/echo?${new URLSearchParams(Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`k${i}`, 'v']))).toString()}`,
    `/plugin-http/zz-route/echo?${'k'.repeat(101)}=1`,
    `/plugin-http/zz-route/echo?k=${'v'.repeat(2049)}`,
    '/plugin-http/zz-route/echo?k=%zz',
    '/plugin-http/zz-route/echo?k=%0a',
    `/plugin-http/zz-route/echo?q=${'x'.repeat(8200)}`,
  ];
  for (const target of badQueries) {
    assertFixedError(await httpRequest(port, 'GET', target), 400, 'invalid_query');
  }
  assertFixedError(
    await httpRequest(port, 'GET', '/plugin-http/zz-route/echo/x', {
      headers: { 'content-length': '1' },
      body: 'a',
    }),
    400,
    'invalid_body',
  );
  assertFixedError(
    await httpRequest(port, 'POST', '/plugin-http/zz-route/echo/x', {
      headers: { 'content-encoding': 'gzip', 'content-type': 'text/plain' },
      body: 'data',
    }),
    415,
    'unsupported_encoding',
  );
  for (const method of ['TRACE', 'PROPFIND']) {
    const res = await httpRequest(port, method, '/plugin-http/zz-route/echo/x');
    assertFixedError(res, 405, 'method_not_allowed');
    assert.equal(headerOf(res.headers, 'allow'), 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS');
    assertCorsHeaders(res);
  }
}

test('AC-04 路径/query 映射、方法矩阵、穿越与编码校验（400/405/415）', async (t) => {
  const ctx = await createPluginHostContext(t);
  const port = await listenTestServer(ctx);
  await installEntryPlugin(ctx, 'zz-route', ECHO_HTTP_ENTRY);
  await checkPathMappings(port);
  await checkMaliciousPaths(port);
  await checkBadQueriesAndMethods(port);
});

function assertRawPublic405(raw: string): void {
  const status = parseRawStatus(raw);
  assert.equal(status, 405, raw.slice(0, 200));
  const headers = parseRawHeaders(raw);
  assert.equal(headers.allow, 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS');
  assert.equal(headers['access-control-allow-origin'], '*');
  assert.equal(headers.vary, 'Origin');
  assert.ok(String(headers['access-control-expose-headers']).includes('X-Request-Id'));
  assert.equal(headers['access-control-allow-credentials'], undefined);
  assert.equal(headers['cache-control'], 'no-store');
  assert.equal(headers['x-content-type-options'], 'nosniff');
  assert.equal(headers['referrer-policy'], 'no-referrer');
  assert.equal(headers['x-frame-options'], 'DENY');
  assert.match(String(headers['x-request-id']), UUID_PATTERN);
  assertFixedError({ status, text: parseRawBody(raw) }, 405, 'method_not_allowed');
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${label} timeout after ${timeoutMs}ms`)),
      timeoutMs,
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

async function serverConnections(app: unknown): Promise<number> {
  const server = (
    app as { server: { getConnections(cb: (err: unknown, count: number) => void): void } }
  ).server;
  return await new Promise((resolve, reject) => {
    server.getConnections((err, count) => (err ? reject(err) : resolve(count)));
  });
}

async function waitForServerConnections(
  app: unknown,
  expected: number,
  timeoutMs = 1500,
): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  let last = await serverConnections(app);
  while (last !== expected && Date.now() < deadline) {
    await delay(20);
    last = await serverConnections(app);
  }
  return last;
}

interface HalfOpenClient {
  socket: net.Socket;
  chunks: Buffer[];
  text(): string;
  resume(): void;
  waitClosed(timeoutMs?: number): Promise<void>;
  destroy(): void;
}

function openHalfOpenConnect(
  port: number,
  rawRequest: string,
  options: { pause?: boolean } = {},
): HalfOpenClient {
  const socket = net.connect({ host: '127.0.0.1', port, allowHalfOpen: true });
  const chunks: Buffer[] = [];
  let resolveEnd: (() => void) | null = null;
  const endPromise = new Promise<void>((resolve) => {
    resolveEnd = resolve;
  });
  const signalEnd = () => {
    resolveEnd?.();
    resolveEnd = null;
  };
  socket.on('connect', () => {
    socket.write(rawRequest);
    if (options.pause) socket.pause();
  });
  socket.on('data', (chunk: Buffer) => chunks.push(chunk));
  socket.on('end', signalEnd);
  socket.on('close', signalEnd);
  socket.on('error', signalEnd);
  return {
    socket,
    chunks,
    text: () => Buffer.concat(chunks).toString('utf8'),
    resume: () => socket.resume(),
    waitClosed: (timeoutMs = 2000) => withTimeout(endPromise, timeoutMs, 'half-open CONNECT close'),
    destroy: () => socket.destroy(),
  };
}

test('AC-04/AC-11 CONNECT 与不支持方法：405 固定体/Allow/CORS/安全头、审计节流与不触达插件', async (t) => {
  const ctx = await createPluginHostContext(t, {
    timings: { publicHttp: { rateGlobalIp: 100, ratePluginIp: 100, ratePlugin: 100 } },
  });
  const port = await listenTestServer(ctx);
  await installEntryPlugin(ctx, 'zz-method', ECHO_HTTP_ENTRY);
  for (const method of ['TRACE', 'PROPFIND']) {
    const res = await httpRequest(port, method, '/plugin-http/zz-method/v1/ping');
    assertFixedError(res, 405, 'method_not_allowed');
    assert.equal(headerOf(res.headers, 'allow'), 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS');
    assertSecurityHeaders(res);
    assertCorsHeaders(res);
  }
  const connectRaw = await rawSocketRequest(
    port,
    'CONNECT /plugin-http/zz-method/pat-hit HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n',
  );
  assertRawPublic405(connectRaw);
  const hitFile = path.join(ctx.dataDir, 'plugins-data', 'zz-method', 'pat-hit.txt');
  assert.equal(fs.existsSync(hitFile), false, 'CONNECT must not reach plugin');
  const denied = auditDetails(ctx, 'plugin_host.api_denied').filter(
    (row) => row.detail.method === 'plugin-http' && row.detail.reason === 'method_not_allowed',
  );
  assert.equal(denied.length, 1, JSON.stringify(denied));
  assert.equal(denied[0].detail.pluginId, 'zz-method');
  const keys = Object.keys(denied[0].detail).sort();
  assert.ok(
    keys.every((key) => ['pluginId', 'reason', 'result', 'method', 'version'].includes(key)),
  );
  const ping = await httpRequest(port, 'GET', '/plugin-http/zz-method/v1/ping');
  assert.equal(ping.status, 200, ping.text);
  assert.equal((jsonBody(ping) as { count: number }).count, 1);
  const unknown = await httpRequest(port, 'TRACE', '/plugin-http/zz-method-unknown/v1/ping');
  assertFixedError(unknown, 405, 'method_not_allowed');
  assert.equal(headerOf(unknown.headers, 'allow'), 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS');
  assertCorsHeaders(unknown);
  assert.equal(
    ctx.audit().some((row) => String(row.target_name || '').includes('zz-method-unknown')),
    false,
  );
  const closed = await rawSocketRequest(
    port,
    'CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n',
  );
  assert.equal(closed, '');
  const apiClosed = await rawSocketRequest(
    port,
    'CONNECT /api/v1/extensions/plugins HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n',
  );
  assert.equal(apiClosed, '');
});

const publicConnectRaw = (id: string): string =>
  `CONNECT /plugin-http/${id}/pat-hit HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n`;
const NON_PUBLIC_CONNECT_RAW = 'CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n';
const malformedConnectRaw = (id: string): string =>
  `CONNECT /plugin-http/${id}/../api/v1/x HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n`;

async function checkHalfOpenPublicConnect(
  port: number,
  ctx: HostCtx,
  hitFile: string,
): Promise<void> {
  const client = openHalfOpenConnect(port, publicConnectRaw('zz-conn-lc'));
  try {
    await client.waitClosed(2000);
    assertRawPublic405(client.text());
    assert.equal(parseRawHeaders(client.text()).connection, 'close');
    assert.equal(
      await waitForServerConnections(ctx.app, 0),
      0,
      'half-open public CONNECT must release server connection',
    );
    assert.equal(fs.existsSync(hitFile), false, 'CONNECT must not reach plugin');
  } finally {
    client.destroy();
  }
}

async function checkHalfOpenNonPublicConnect(port: number, ctx: HostCtx): Promise<void> {
  const client = openHalfOpenConnect(port, NON_PUBLIC_CONNECT_RAW);
  try {
    await client.waitClosed(1500);
    assert.equal(client.text(), '');
    assert.equal(
      await waitForServerConnections(ctx.app, 0),
      0,
      'half-open non-public CONNECT must release server connection',
    );
  } finally {
    client.destroy();
  }
}

async function checkMalformedConnect(port: number, ctx: HostCtx): Promise<void> {
  const client = openHalfOpenConnect(port, malformedConnectRaw('zz-conn-lc'));
  try {
    await client.waitClosed(1500);
    const raw = client.text();
    assertFixedError({ status: parseRawStatus(raw), text: parseRawBody(raw) }, 400, 'invalid_path');
    const headers = parseRawHeaders(raw);
    assert.equal(headers.connection, 'close');
    assertSecurityHeaders({ headers });
    assert.equal(
      await waitForServerConnections(ctx.app, 0),
      0,
      'malformed CONNECT must release server connection',
    );
  } finally {
    client.destroy();
  }
}

async function runRstConnectLoop(port: number): Promise<void> {
  const requests = [
    publicConnectRaw('zz-conn-lc'),
    NON_PUBLIC_CONNECT_RAW,
    malformedConnectRaw('zz-conn-lc'),
  ];
  for (let index = 0; index < 30; index += 1) {
    await new Promise<void>((resolve) => {
      const socket = net.connect({ host: '127.0.0.1', port });
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(done, 1000);
      socket.once('connect', () => {
        socket.write(requests[index % requests.length], () => {
          if (index % 2 === 0) socket.resetAndDestroy();
          else socket.destroy();
        });
      });
      socket.once('error', done);
      socket.once('close', done);
    });
  }
}

test('AC-04/AC-08 CONNECT 半开/畸形/RST：完整 405 响应、服务端连接短时回收且错误安全', async (t) => {
  const ctx = await createPluginHostContext(t, {
    timings: {
      publicHttp: {
        rateGlobalIp: 1000,
        ratePluginIp: 1000,
        ratePlugin: 1000,
        connectCloseMs: 120,
      },
    },
  });
  const pluginHost = (
    ctx.app.services as unknown as {
      pluginHost: { publicHttpConnectCloseMs?: () => number };
    }
  ).pluginHost;
  assert.equal(pluginHost.publicHttpConnectCloseMs?.(), 120, 'connectCloseMs must be injectable');
  const port = await listenTestServer(ctx);
  await installEntryPlugin(ctx, 'zz-conn-lc', ECHO_HTTP_ENTRY);
  const hitFile = path.join(ctx.dataDir, 'plugins-data', 'zz-conn-lc', 'pat-hit.txt');
  assert.equal(await serverConnections(ctx.app), 0);
  await checkHalfOpenPublicConnect(port, ctx, hitFile);
  await checkHalfOpenNonPublicConnect(port, ctx);
  await checkMalformedConnect(port, ctx);
  await runRstConnectLoop(port);
  await delay(200);
  assert.equal(
    await waitForServerConnections(ctx.app, 0, 1500),
    0,
    'RST/early-destroy CONNECT must not leak connections',
  );
  const ping = await httpRequest(port, 'GET', '/plugin-http/zz-conn-lc/v1/ping');
  assert.equal(ping.status, 200, ping.text);
  assert.equal((jsonBody(ping) as { count: number }).count, 1);
  assert.equal(fs.existsSync(hitFile), false, 'CONNECT must never reach plugin');
});

interface FakeConnectSocketState {
  written: string;
  destroyed: number;
  errorListeners: number;
  endCalls: number;
  flush: (() => void) | null;
}

function makeFakeConnectSocket(autoFlush: boolean) {
  const state: FakeConnectSocketState = {
    written: '',
    destroyed: 0,
    errorListeners: 0,
    endCalls: 0,
    flush: null,
  };
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const socket = {
    destroyed: false,
    write(chunk: string) {
      state.written += chunk;
      return true;
    },
    end(data?: unknown, callback?: (...args: unknown[]) => void) {
      state.endCalls += 1;
      state.written += typeof data === 'string' ? data : '';
      state.flush = typeof callback === 'function' ? () => callback() : null;
      if (autoFlush) state.flush?.();
      return socket;
    },
    destroy() {
      state.destroyed += 1;
      socket.destroyed = true;
      return socket;
    },
    on(event: string, listener: (...args: unknown[]) => void) {
      if (event === 'error') state.errorListeners += 1;
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
      return socket;
    },
    once(event: string, listener: (...args: unknown[]) => void) {
      if (event === 'error') state.errorListeners += 1;
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
      return socket;
    },
  };
  const emit = (event: string, ...args: unknown[]) => {
    for (const listener of listeners.get(event) ?? []) listener(...args);
  };
  return { socket, state, emit };
}

function assertSocketResponseFlush(): void {
  const fake = makeFakeConnectSocket(false);
  const res = createSocketResponse(fake.socket, { closeTimeoutMs: 500 });
  sendPublicError(
    res,
    {
      method: 'CONNECT',
      url: '/plugin-http/zz-socket/v1/ping',
      headers: { host: '127.0.0.1' },
    } as never,
    405,
    'method_not_allowed',
    newPublicRequestId(),
    { allow: PUBLIC_HTTP_ALLOW },
  );
  assert.equal(fake.state.endCalls, 1);
  assert.match(fake.state.written, /^HTTP\/1\.1 405 Method Not Allowed\r\n/);
  assert.ok(fake.state.written.includes('"code":"method_not_allowed"'));
  assert.equal(fake.state.destroyed, 0, 'must not destroy before response flush callback');
  fake.state.flush?.();
  assert.equal(fake.state.destroyed, 1);
}

function assertSocketResponseErrorSafety(): void {
  const fake = makeFakeConnectSocket(false);
  const res = createSocketResponse(fake.socket, { closeTimeoutMs: 500 });
  res.writeHead(405, {});
  res.end('x');
  assert.ok(fake.state.errorListeners >= 1);
  fake.emit('error', new Error('reset'));
  assert.equal(fake.state.destroyed, 1);
}

async function assertSocketResponseTimeoutFallback(): Promise<void> {
  const fake = makeFakeConnectSocket(false);
  const res = createSocketResponse(fake.socket, { closeTimeoutMs: 40 });
  res.writeHead(405, {});
  res.end('x');
  assert.equal(fake.state.destroyed, 0);
  await delay(150);
  assert.equal(fake.state.destroyed, 1, 'close timeout must force destroy');
}

function assertNonPublicConnectHandlerSafety(): void {
  const server = new EventEmitter();
  const fake = makeFakeConnectSocket(false);
  const dispose = registerPublicHttpConnectHandler(server as never, () => null);
  server.emit('connect', { method: 'CONNECT', url: 'example.com:443', headers: {} }, fake.socket);
  assert.equal(fake.state.destroyed, 1, 'non-public CONNECT destroys immediately');
  assert.ok(fake.state.errorListeners >= 1, 'non-public branch keeps error listener');
  assert.doesNotThrow(() => fake.emit('error', new Error('reset')));
  dispose();
}

test('AC-04/AC-08 CONNECT 原始 socket：写完成回调后 destroy、error 安全与超时兜底', async () => {
  assertSocketResponseFlush();
  assertSocketResponseErrorSafety();
  await assertSocketResponseTimeoutFallback();
  assertNonPublicConnectHandlerSafety();
});

function assertConnectResponseByIndex(client: HalfOpenClient, isPublic: boolean): void {
  if (isPublic) assertRawPublic405(client.text());
  else assert.equal(client.text(), '');
}

async function assertConcurrentHalfOpenReleases(
  ctx: HostCtx,
  clients: HalfOpenClient[],
): Promise<void> {
  await Promise.all(clients.slice(0, 15).map((client) => client.waitClosed(2500)));
  for (let index = 0; index < 15; index += 1) {
    assertConnectResponseByIndex(clients[index], index % 2 === 0);
  }
  assert.equal(
    await waitForServerConnections(ctx.app, 0, 2000),
    0,
    'concurrent half-open/slow-read CONNECT must release server connections',
  );
  for (const client of clients.slice(15)) client.resume();
  await Promise.all(clients.slice(15).map((client) => client.waitClosed(2000)));
  for (let index = 15; index < 20; index += 1) {
    assertConnectResponseByIndex(clients[index], index % 2 === 0);
  }
  assert.equal(await waitForServerConnections(ctx.app, 0, 1500), 0);
}

function openFdCount(): number | null {
  try {
    return fs.readdirSync('/proc/self/fd').length;
  } catch {
    return null;
  }
}

async function assertFdReturnedToBaseline(fdBaseline: number | null): Promise<void> {
  if (fdBaseline === null) return;
  let fdAfter = openFdCount();
  const deadline = Date.now() + 1000;
  while (fdAfter !== null && fdAfter > fdBaseline + 2 && Date.now() < deadline) {
    await delay(20);
    fdAfter = openFdCount();
  }
  assert.ok(
    fdAfter !== null && fdAfter <= fdBaseline + 2,
    `fd leak after CONNECT: before=${fdBaseline} after=${fdAfter}`,
  );
}

async function runConcurrentConnectClients(port: number): Promise<HalfOpenClient[]> {
  const clients: HalfOpenClient[] = [];
  for (let index = 0; index < 20; index += 1) {
    const raw = index % 2 === 0 ? publicConnectRaw('zz-conn-many') : NON_PUBLIC_CONNECT_RAW;
    clients.push(openHalfOpenConnect(port, raw, { pause: index >= 15 }));
  }
  return clients;
}

test('AC-08 CONNECT 并发半开与慢读：连接/fd 回收且 app.close 不被阻塞', async (t) => {
  const ctx = await createPluginHostContext(t, {
    timings: {
      publicHttp: {
        rateGlobalIp: 1000,
        ratePluginIp: 1000,
        ratePlugin: 1000,
        connectCloseMs: 120,
      },
    },
  });
  const port = await listenTestServer(ctx);
  await installEntryPlugin(ctx, 'zz-conn-many', ECHO_HTTP_ENTRY);
  const hitFile = path.join(ctx.dataDir, 'plugins-data', 'zz-conn-many', 'pat-hit.txt');
  const fdBaseline = openFdCount();
  const clients: HalfOpenClient[] = [];
  let closed = false;
  try {
    clients.push(...(await runConcurrentConnectClients(port)));
    await assertConcurrentHalfOpenReleases(ctx, clients);
    assert.equal(fs.existsSync(hitFile), false);
    const closeStarted = Date.now();
    await (ctx.app as unknown as { close(): Promise<void> }).close();
    closed = true;
    const closeMs = Date.now() - closeStarted;
    assert.ok(closeMs < 1500, `app.close() must not block on half-open CONNECT (${closeMs}ms)`);
    (ctx.app as unknown as { close: () => Promise<void> }).close = async () => undefined;
    for (const client of clients) client.destroy();
    await assertFdReturnedToBaseline(fdBaseline);
  } finally {
    for (const client of clients) client.destroy();
    if (!closed) {
      try {
        await (ctx.app as unknown as { close(): Promise<void> }).close();
      } catch {
        /* 已关闭 */
      }
      (ctx.app as unknown as { close: () => Promise<void> }).close = async () => undefined;
    }
  }
});

test('AC-05/AC-11 405 计入全局 IP 与插件限流并写 api_denied', async (t) => {
  const globalCtx = await createPluginHostContext(t, {
    timings: { publicHttp: { rateGlobalIp: 2, ratePluginIp: 100, ratePlugin: 100 } },
  });
  const globalPort = await listenTestServer(globalCtx);
  await installEntryPlugin(globalCtx, 'zz-m405-g', ECHO_HTTP_ENTRY);
  assertFixedError(
    await httpRequest(globalPort, 'TRACE', '/plugin-http/zz-m405-g/v1/ping'),
    405,
    'method_not_allowed',
  );
  assertFixedError(
    await httpRequest(globalPort, 'PROPFIND', '/plugin-http/zz-m405-g/v1/ping'),
    405,
    'method_not_allowed',
  );
  assertFixedError(
    await httpRequest(globalPort, 'GET', '/plugin-http/zz-m405-g/v1/ping'),
    429,
    'rate_limited',
  );
  assert.ok(
    auditDetails(globalCtx, 'plugin_host.api_denied').some(
      (row) => row.detail.method === 'plugin-http' && row.detail.reason === 'rate_limited',
    ),
  );
  const pluginCtx = await createPluginHostContext(t, {
    timings: { publicHttp: { rateGlobalIp: 100, ratePluginIp: 1, ratePlugin: 100 } },
  });
  const pluginPort = await listenTestServer(pluginCtx);
  await installEntryPlugin(pluginCtx, 'zz-m405-p', ECHO_HTTP_ENTRY);
  assert.equal(
    (await httpRequest(pluginPort, 'GET', '/plugin-http/zz-m405-p/v1/ping')).status,
    200,
  );
  assertFixedError(
    await httpRequest(pluginPort, 'TRACE', '/plugin-http/zz-m405-p/v1/ping'),
    429,
    'rate_limited',
  );
  assert.ok(
    auditDetails(pluginCtx, 'plugin_host.api_denied').some(
      (row) => row.detail.method === 'plugin-http' && row.detail.reason === 'rate_limited',
    ),
  );
});

test('AC-04/AC-11 http-stream-open 组合超过 32 KiB：分发前 400 invalid_headers 且不触达插件', async (t) => {
  const ctx = await createPluginHostContext(t);
  const port = await listenTestServer(ctx);
  await installEntryPlugin(ctx, 'zz-frame', ECHO_HTTP_ENTRY);
  const subpath = `/${'"'.repeat(2047)}`;
  const remaining = 8192 - '/plugin-http/'.length - 'zz-frame'.length - subpath.length - 1;
  const third = remaining - 8 - 2 * Math.floor((remaining - 8) / 3);
  const query = `?a=${'"'.repeat(Math.floor((remaining - 8) / 3))}&b=${'"'.repeat(Math.floor((remaining - 8) / 3))}&c=${'"'.repeat(third)}`;
  const target = `/plugin-http/zz-frame${subpath}${query}`;
  assert.equal(Buffer.byteLength(target, 'utf8'), 8192);
  assert.equal(Buffer.byteLength(subpath, 'utf8'), 2048);
  assert.equal(Buffer.byteLength(query.slice(1), 'utf8'), 6122);
  const res = await httpRequest(port, 'GET', target, {
    headers: {
      accept: '"'.repeat(4060),
      'x-api-key': '"'.repeat(4060),
    },
  });
  assertFixedError(res, 400, 'invalid_headers');
  assertSecurityHeaders(res);
  assertCorsHeaders(res);
  assert.equal(
    auditDetails(ctx, 'plugin_host.http_request').length,
    0,
    'oversized open frame must not dispatch',
  );
  const denied = auditDetails(ctx, 'plugin_host.api_denied').filter(
    (row) => row.detail.method === 'plugin-http' && row.detail.reason === 'invalid_headers',
  );
  assert.ok(denied.length >= 1);
});

async function checkContractProbe(ctx: HostCtx, port: number): Promise<void> {
  const contract = await httpRequest(port, 'GET', '/plugin-http/zz-writer/contract-file');
  assert.equal(contract.status, 200, contract.text);
  assert.equal(contract.text, 'hello');
  assert.equal(headerOf(contract.headers, 'content-type'), 'text/plain; charset=utf-8');
  const contractFile = path.join(ctx.dataDir, 'plugins-data', 'zz-writer', 'contract.json');
  await ctx.waitFor(() => fs.existsSync(contractFile));
  const probe = JSON.parse(fs.readFileSync(contractFile, 'utf8')) as Record<string, unknown>;
  assert.equal(probe.status199, 'invalid_response');
  assert.equal(probe.setCookie, 'invalid_response');
  assert.equal(probe.badContentType, 'invalid_response');
  assert.equal(probe.bigChunk, 'invalid_response');
  assert.equal(probe.cyclic, 'invalid_response');
  assert.equal(probe.bigAfterHead, 'invalid_response');
  assert.equal(probe.statusAfterHead, 'invalid_response');
  assert.equal(probe.writeAfterEnd, 'closed');
  assert.equal(probe.writableEnded, true);
  assert.equal(probe.signalSame, true);
}

test('AC-06 handleHttp 契约：JSON/文本/二进制/默认头/204/304/错误语义与 writer 文件探针', async (t) => {
  const ctx = await createPluginHostContext(t);
  const port = await listenTestServer(ctx);
  await installEntryPlugin(ctx, 'zz-writer', ECHO_HTTP_ENTRY);
  const text = await httpRequest(port, 'GET', '/plugin-http/zz-writer/text');
  assert.equal(text.status, 200);
  assert.equal(headerOf(text.headers, 'content-type'), 'text/plain; charset=utf-8');
  assert.equal(text.text, '你好'.repeat(10000));
  const binary = await httpRequest(port, 'GET', '/plugin-http/zz-writer/binary');
  assert.deepEqual([...binary.body], [0, 1, 2, 255, 254]);
  const defaultCt = await httpRequest(port, 'GET', '/plugin-http/zz-writer/default-ct');
  assert.equal(headerOf(defaultCt.headers, 'content-type'), 'application/octet-stream');
  assert.equal(defaultCt.text, 'abc');
  const bigJson = await httpRequest(port, 'GET', '/plugin-http/zz-writer/json-big');
  assert.equal(bigJson.status, 200);
  assert.equal((JSON.parse(bigJson.text) as { data: string }).data.length, 40000);
  const empty204 = await httpRequest(port, 'GET', '/plugin-http/zz-writer/status/204');
  assert.equal(empty204.status, 204);
  assert.equal(empty204.body.length, 0);
  assert.equal(empty204.headers['content-type'], undefined);
  const empty304 = await httpRequest(port, 'GET', '/plugin-http/zz-writer/status/304');
  assert.equal(empty304.status, 304);
  assert.equal(empty304.body.length, 0);
  const implicit = await httpRequest(port, 'GET', '/plugin-http/zz-writer/implicit');
  assert.equal(implicit.status, 200);
  assert.equal(implicit.body.length, 0);
  const ping = await httpRequest(port, 'GET', '/plugin-http/zz-writer/v1/ping');
  const pingBody = jsonBody(ping) as { frozen: boolean; requestId: string };
  assert.equal(pingBody.frozen, true);
  assert.equal(pingBody.requestId, headerOf(ping.headers, 'x-request-id'));
  await checkContractProbe(ctx, port);
  for (const route of [
    '/bad-header',
    '/bad-status',
    '/oversize-write',
    '/throw',
    '/nonlatin1-header',
  ]) {
    const res = await httpRequest(port, 'GET', `/plugin-http/zz-writer${route}`);
    assertFixedError(res, 500, 'plugin_error');
    assert.equal(res.text.includes('SENTINEL_PLUGIN_ERROR'), false);
    assert.equal(res.text.includes('中文'), false);
    assert.equal(res.text.includes('stack'), false);
    assertSecurityHeaders(res);
  }
  const latin1 = await httpRequest(port, 'GET', '/plugin-http/zz-writer/latin1-header');
  assert.equal(latin1.status, 200, latin1.text);
  assert.ok(String(headerOf(latin1.headers, 'content-disposition')).includes('caf'));
  const longLatin = await httpRequest(port, 'GET', '/plugin-http/zz-writer/long-latin1-header');
  assert.equal(longLatin.status, 200, longLatin.text);
  assert.equal((jsonBody(longLatin) as { code?: string }).code, 'invalid_response');
  const headersMod = await import('../src/modules/plugin-host/public-http-headers.js');
  assert.equal(headersMod.isValidResponseHeaderValue('content-disposition', '中文'), false);
  assert.equal(headersMod.isValidResponseHeaderValue('content-disposition', 'café'), true);
  const afterHead = await httpRequest(port, 'GET', '/plugin-http/zz-writer/throw-after');
  assert.equal(afterHead.status, 200);
  assert.equal(afterHead.text === '' || afterHead.text.startsWith('partial'), true);
  assert.equal(afterHead.text.includes('plugin_http_error'), false);
});

test('AC-12 CORS/OPTIONS/安全头/允许响应头与插件错误透传', async (t) => {
  const ctx = await createPluginHostContext(t);
  const port = await listenTestServer(ctx);
  await installEntryPlugin(ctx, 'zz-cors', ECHO_HTTP_ENTRY);
  const preflight = await httpRequest(port, 'OPTIONS', '/plugin-http/zz-cors/echo/x', {
    headers: {
      origin: 'https://browser.example',
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'authorization,content-type,x-api-key',
    },
  });
  assert.equal(preflight.status, 204);
  assertCorsHeaders(preflight);
  assert.equal(
    headerOf(preflight.headers, 'access-control-allow-methods'),
    'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
  );
  assert.equal(headerOf(preflight.headers, 'access-control-max-age'), '600');
  const actual = await httpRequest(port, 'GET', '/plugin-http/zz-cors/auth', {
    headers: { origin: 'https://browser.example', authorization: 'Bearer wbk_test' },
  });
  assert.equal(actual.status, 200);
  assertCorsHeaders(actual);
  assertSecurityHeaders(actual);
  const headersRoute = await httpRequest(port, 'GET', '/plugin-http/zz-cors/headers');
  assert.equal(headersRoute.status, 201);
  assert.equal(headersRoute.headers['retry-after'], '2');
  assert.equal(headersRoute.headers['www-authenticate'], 'Bearer');
  assert.equal(headersRoute.headers['x-ratelimit-limit'], '10');
  assert.equal(headersRoute.headers['openai-processing-ms'], '12');
  assert.equal(headersRoute.headers['content-disposition'], 'inline');
  assertSecurityHeaders(headersRoute);
  assertCorsHeaders(headersRoute);
  const pluginErr = await httpRequest(port, 'GET', '/plugin-http/zz-cors/status/429');
  assert.equal(pluginErr.status, 429);
  assert.deepEqual(JSON.parse(pluginErr.text), { plugin: true, code: 429 });
  assert.equal(JSON.parse(pluginErr.text).error, undefined);
  assertCorsHeaders(pluginErr);
  assertSecurityHeaders(pluginErr);
  const err404 = await httpRequest(port, 'GET', '/plugin-http/zz-missing/x');
  assertFixedError(err404, 404, 'not_found');
  assertCorsHeaders(err404);
  assertSecurityHeaders(err404);
});

async function runAuditSentinelRequests(ctx: HostCtx, port: number): Promise<void> {
  const sentinel = 'SENTINEL-HTTP-AUDIT-7f3c9a';
  const cookieSentinel = 'SENTINEL-COOKIE-7f3c9a';
  const res = await httpRequest(
    port,
    'POST',
    `/plugin-http/zz-audit-ok/large?size=100&q=${sentinel}`,
    {
      headers: {
        cookie: `cd_session=${cookieSentinel}`,
        'x-api-key': sentinel,
        'x-custom-sentinel': sentinel,
        accept: `application/json; ${sentinel}`,
      },
      body: sentinel,
    },
  );
  assert.equal(res.status, 200, res.text);
  assert.equal(res.text.includes(sentinel), false);
  assert.equal(res.text.includes(cookieSentinel), false);
  const pat = await httpRequest(port, 'GET', '/plugin-http/zz-audit-ok/v1/ping', {
    headers: { authorization: `Bearer pat_${sentinel.replace(/[^A-Za-z0-9]/g, '')}` },
  });
  assertFixedError(pat, 401, 'invalid_credential');
  const auth = await httpRequest(port, 'GET', '/plugin-http/zz-audit-ok/v1/ping', {
    headers: { authorization: `Bearer wbk_${sentinel.replace(/[^A-Za-z0-9]/g, '')}` },
  });
  assert.equal(auth.status, 200);
  for (let i = 0; i < 3; i += 1) {
    await httpRequest(port, 'GET', '/plugin-http/zz-audit-ok/v1/ping');
  }
  assert.equal(scanDbForSentinel(ctx.db, sentinel).length, 0);
  assert.equal(scanDbForSentinel(ctx.db, cookieSentinel).length, 0);
  assert.equal(scanDirForSentinel(ctx.dataDir, sentinel).length, 0);
  const rows = ctx.audit();
  assert.equal(JSON.stringify(rows).includes(sentinel), false);
  assert.equal(JSON.stringify(rows).includes(cookieSentinel), false);
}

function assertAuditWhitelistAndThrottle(ctx: HostCtx, port: number): Promise<void> {
  const httpRows = auditDetails(ctx, 'plugin_host.http_request');
  assert.ok(httpRows.length >= 2);
  for (const row of httpRows) {
    const keys = Object.keys(row.detail).sort();
    assert.ok(
      keys.every((key) =>
        [
          'durationMs',
          'errorCategory',
          'method',
          'pluginId',
          'requestBytes',
          'responseBytes',
          'result',
          'status',
          'streamed',
          'version',
        ].includes(key),
      ),
      JSON.stringify(keys),
    );
    assert.equal(typeof row.detail.status, 'number');
    assert.equal(typeof row.detail.streamed, 'boolean');
  }
  const getRows = () =>
    auditDetails(ctx, 'plugin_host.http_request').filter(
      (row) => row.detail.method === 'GET' && row.detail.result === 'ok',
    );
  assert.equal(getRows().length, 1);
  ctx.clock.advance(60_001);
  return httpRequest(port, 'GET', '/plugin-http/zz-audit-ok/v1/ping').then(async () => {
    assert.equal(getRows().length, 2);
    for (let i = 0; i < 2; i += 1) await httpRequest(port, 'GET', '/plugin-http/zz-audit-ok/a%2fb');
    assert.equal(
      auditDetails(ctx, 'plugin_host.api_denied').filter(
        (row) => row.detail.method === 'plugin-http' && row.detail.reason === 'invalid_path',
      ).length,
      1,
    );
    await httpRequest(port, 'GET', '/plugin-http/zz-unknown-audit/v1/ping');
    assert.equal(
      ctx.audit().some((row) => String(row.target_name || '').includes('unknown-audit')),
      false,
    );
  });
}

test('AC-11 审计脱敏与节流：sentinel 全链路 0 命中、detail 白名单、未知插件不写插件审计', async (t) => {
  const ctx = await createPluginHostContext(t);
  const port = await listenTestServer(ctx);
  await installEntryPlugin(ctx, 'zz-audit-ok', ECHO_HTTP_ENTRY);
  await runAuditSentinelRequests(ctx, port);
  await assertAuditWhitelistAndThrottle(ctx, port);
});

test('AC-11 审计写入失败不影响公共路由响应与流式清理', async (t) => {
  const ctx = await createPluginHostContext(t);
  const port = await listenTestServer(ctx);
  await installEntryPlugin(ctx, 'zz-audit-fail', ECHO_HTTP_ENTRY);
  const { createPluginHostAuditLogger } = await import('../src/modules/plugin-host/audit.js');
  const logger = createPluginHostAuditLogger({
    auditWriter: {
      write: () => {
        throw new Error('audit sink down');
      },
    },
    logger: { warn: () => undefined },
    clock: ctx.clock.now,
  });
  assert.doesNotThrow(() =>
    logger.write('plugin_host.http_request', 'zz-audit-fail', {
      pluginId: 'zz-audit-fail',
      version: '1.0.0',
      method: 'GET',
      status: 200,
      result: 'ok',
      errorCategory: 'none',
      durationMs: 1,
      requestBytes: 0,
      responseBytes: 2,
      streamed: true,
    }),
  );
  assert.doesNotThrow(() =>
    logger.write('plugin_host.http_stream', 'zz-audit-fail', {
      pluginId: 'zz-audit-fail',
      version: '1.0.0',
      method: 'http.stream',
      status: 200,
      result: 'ok',
      errorCategory: 'none',
      durationMs: 1,
      requestBytes: 0,
      responseBytes: 2,
      streamed: true,
    }),
  );
  assert.equal((await httpRequest(port, 'GET', '/plugin-http/zz-audit-fail/v1/ping')).status, 200);
  ctx.db.exec(
    "CREATE TRIGGER zz_audit_down BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(ABORT, 'audit sink down'); END;",
  );
  try {
    const ok = await httpRequest(port, 'GET', '/plugin-http/zz-audit-fail/v1/ping');
    assert.equal(ok.status, 200, ok.text);
    const trace = await httpRequest(port, 'TRACE', '/plugin-http/zz-audit-fail/v1/ping');
    assertFixedError(trace, 405, 'method_not_allowed');
  } finally {
    ctx.db.exec('DROP TRIGGER IF EXISTS zz_audit_down');
  }
});

function fakeRawRequest(method: string, url: string) {
  return {
    method,
    url,
    headers: { host: '127.0.0.1' },
    socket: { remoteAddress: '127.0.0.1' },
    on: () => undefined,
    removeListener: () => undefined,
  } as never;
}

function fakeRawResponse() {
  const out = { status: 0, headers: {} as Record<string, string>, body: '' };
  const response = {
    headersSent: false,
    writableEnded: false,
    writeHead(status: number, headers: Record<string, string>) {
      out.status = status;
      out.headers = { ...headers };
      response.headersSent = true;
      return response;
    },
    write() {
      return true;
    },
    end(payload?: unknown) {
      out.body = payload === undefined ? '' : String(payload);
      response.writableEnded = true;
      return response;
    },
    destroy() {
      return response;
    },
    on() {
      return response;
    },
    once() {
      return response;
    },
    flushHeaders() {
      return response;
    },
  };
  return { out, raw: response as never };
}

test('AC-11 503 会话注册失败写 api_denied（固定 reason/节流）且响应固定体', async () => {
  const { createPublicHttpController } =
    await import('../src/modules/plugin-host/public-http-controller.js');
  const { DEFAULT_PUBLIC_HTTP_TIMINGS } =
    await import('../src/modules/plugin-host/plugin-http-limits.js');
  const audits: Array<{ action: string; pluginId: string; detail: Record<string, unknown> }> = [];
  const controller = createPublicHttpController({
    clock: () => 1_700_000_000_000,
    audit: {
      write: (action, pluginId, detail) => audits.push({ action, pluginId, detail }),
    },
    timings: DEFAULT_PUBLIC_HTTP_TIMINGS,
    resolvePlugin: (id) =>
      id === 'zz-reg'
        ? {
            id,
            version: '1.0.0',
            enabled: true,
            publicHttp: true,
            status: 'running',
            httpCapable: true,
            channel: {
              register: () => false,
              unregister: () => undefined,
              send: () => true,
              isAlive: () => true,
            },
          }
        : null,
  });
  const { out, raw } = fakeRawResponse();
  await controller.handle(fakeRawRequest('GET', '/plugin-http/zz-reg/v1/ping'), raw);
  assertFixedError({ status: out.status, text: out.body }, 503, 'plugin_unavailable');
  const denied = audits.filter((row) => row.action === 'plugin_host.api_denied');
  assert.equal(denied.length, 1);
  assert.equal(denied[0].detail.method, 'plugin-http');
  assert.equal(denied[0].detail.reason, 'plugin_unavailable');
  assert.equal(denied[0].detail.result, 'denied');
  assert.equal(
    audits.some((row) => row.action === 'plugin_host.http_request'),
    false,
  );
});
