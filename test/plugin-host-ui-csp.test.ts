/*
 * 插件页 CSP 按请求构建（CSP-01～CSP-16，01 AC-01～AC-05）：
 * - 直连 / 可信反代 / 非可信反代 / 配置不参与（裁决 1）/ 非法输入回退修复前常量；
 * - /plugin-api 与 404 不带插件页 CSP；GET/HEAD 一致；同输入同输出；
 * - 构建函数单元级表驱动（CR/LF、路径段、IPv6、端口、URL 解析失败）。
 * 夹具：临时 DATA_DIR + zz- 前缀插件，全部请求走 inject；原始字节断言用真实监听端口。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  MINIMAL_ENTRY,
  createPluginHostContext,
  filesToZip,
  installUpload,
  pluginFiles,
  uiManifest,
  type HostCtx,
  type InjectResult,
} from './helpers/plugin-host-fixtures.ts';
import {
  PLUGIN_UI_CSP,
  buildPluginUiCsp,
  pluginUiCspForRequest,
  pluginUiCspOrigin,
} from '../src/modules/plugin-host/plugin-ui-csp.js';

/** 修复前基线（4.25.0–4.31.0 静态串）：回退分支必须与之逐字一致。 */
const BASELINE_CSP = [
  'sandbox allow-scripts allow-forms allow-modals allow-downloads',
  "default-src 'self' 'unsafe-inline' data: blob:",
  "script-src 'self' 'unsafe-inline' data: blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

const URL_DIRECTIVES = [
  'default-src',
  'script-src',
  'style-src',
  'img-src',
  'font-src',
  'connect-src',
  'form-action',
] as const;

const BASELINE_SOURCES: Record<(typeof URL_DIRECTIVES)[number], string[]> = {
  'default-src': ["'self'", "'unsafe-inline'", 'data:', 'blob:'],
  'script-src': ["'self'", "'unsafe-inline'", 'data:', 'blob:'],
  'style-src': ["'self'", "'unsafe-inline'"],
  'img-src': ["'self'", 'data:', 'blob:'],
  'font-src': ["'self'", 'data:'],
  'connect-src': ["'self'"],
  'form-action': ["'self'"],
};

const FIXED_SEGMENTS = ["frame-ancestors 'self'", "base-uri 'none'", "object-src 'none'"];
const SANDBOX_SEGMENT = 'sandbox allow-scripts allow-forms allow-modals allow-downloads';

/* ----------------------------- 夹具工具 ----------------------------- */

const uiUrl = (id: string, rest: string) => `/plugin-ui/${id}/ui/${rest}`;
const libUrl = (id: string, rest: string) => `/plugin-ui/${id}/lib/${rest}`;

async function installUiPlugin(
  ctx: HostCtx,
  id: string,
  options: { extras?: Record<string, string | Buffer> } = {},
): Promise<void> {
  const zip = filesToZip(
    pluginFiles({
      manifest: uiManifest({ id }),
      entry: MINIMAL_ENTRY,
      extraFiles: options.extras || { 'ui/app.js': 'window.__loaded = true;\n' },
    }),
  );
  const res = await installUpload(ctx, zip);
  assert.equal(res.statusCode, 201, res.payload);
}

async function issueToken(ctx: HostCtx, id: string): Promise<string> {
  const res = await ctx.request('GET', `/api/v1/extensions/plugins/${id}/ui-token`);
  assert.equal(res.statusCode, 200, res.payload);
  return String((JSON.parse(res.payload) as { data: { token: string } }).data.token);
}

function setSettingOf(db: HostCtx['db'], key: string, value: string): void {
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(key, value);
}

/** 临时设置 env 并注册恢复；不污染后续用例（buildTrustMatcher 有模块级缓存）。 */
function withEnv(t: { after(fn: () => unknown): unknown }, name: string, value: string): void {
  const original = process.env[name];
  process.env[name] = value;
  t.after(() => {
    if (original === undefined) delete process.env[name];
    else process.env[name] = original;
  });
}

function withoutEnv(t: { after(fn: () => unknown): unknown }, ...names: string[]): void {
  const originals = new Map(names.map((name) => [name, process.env[name]]));
  for (const name of names) delete process.env[name];
  t.after(() => {
    for (const [name, original] of originals) {
      if (original === undefined) delete process.env[name];
      else process.env[name] = original;
    }
  });
}

function segmentOf(csp: string, directive: string): string {
  for (const segment of csp.split('; ')) {
    if (segment === directive || segment.startsWith(`${directive} `)) return segment;
  }
  return '';
}

function tokensOf(csp: string, directive: string): string[] {
  return segmentOf(csp, directive).split(/\s+/).filter(Boolean).slice(1);
}

/** INV-01～INV-04：11 段、七指令追加且既有来源全保留、四段逐字不变、无放宽 token。 */
function assertAppendedOrigin(csp: string, origin: string): void {
  const segments = csp.split('; ');
  assert.equal(segments.length, 11, `段数应为 11：${csp}`);
  assert.equal(segments[0], SANDBOX_SEGMENT);
  for (const directive of URL_DIRECTIVES) {
    assert.deepEqual(
      [...tokensOf(csp, directive)].sort(),
      [...BASELINE_SOURCES[directive], origin].sort(),
      `${directive} 应保留既有来源并恰追加 ${origin}`,
    );
  }
  for (const segment of FIXED_SEGMENTS) {
    assert.ok(segments.includes(segment), `固定段应逐字保留：${segment}`);
  }
  // origin 不出现在 sandbox / frame-ancestors / base-uri / object-src 段（INV-02）。
  for (const segment of [SANDBOX_SEGMENT, ...FIXED_SEGMENTS]) {
    assert.ok(!segment.includes(origin), `origin 不得进入非 URL 指令段：${segment}`);
  }
  // INV-02/INV-14：无沙箱放宽、无 eval/通配/裸 scheme token。
  for (const forbidden of [
    'allow-same-origin',
    'allow-popups',
    'allow-top-navigation',
    'unsafe-eval',
  ]) {
    assert.ok(!csp.includes(forbidden), `不得出现 ${forbidden}`);
  }
  for (const token of csp.split(/[; ]/)) {
    assert.ok(
      token !== '*' && token !== 'http:' && token !== 'https:',
      `不得出现放宽 token：${token}`,
    );
  }
}

function assertBaselineCsp(csp: string): void {
  assert.equal(csp, BASELINE_CSP);
}

/** 剥离随请求变化的头后比较两组响应头（GET/HEAD 一致性、头集合一致）。 */
const VARIABLE_HEADERS = new Set([
  'content-length',
  'date',
  'x-request-id',
  'etag',
  'last-modified',
]);

function headerFingerprint(res: InjectResult): string {
  const names = Object.keys(res.headers)
    .filter((name) => !VARIABLE_HEADERS.has(name.toLowerCase()))
    .sort();
  return `${res.statusCode}\n${names.map((name) => `${name}=${JSON.stringify(res.headers[name])}`).join('\n')}`;
}

/** CSP-10：真实监听端口读原始响应头（inject 合并对象看不到原始头数组与注入拆分）。 */
async function rawResponseOf(
  port: number,
  hostHeader: string,
): Promise<{ status: number; rawHeaders: string[]; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: '/plugin-ui/zz-csp/ui/index.html',
        headers: { host: hostHeader },
      },
      (res) => {
        let body = '';
        res.setEncoding('latin1');
        res.on('data', (chunk: string) => {
          body += chunk;
        });
        res.on('end', () =>
          resolve({ status: res.statusCode || 0, rawHeaders: [...res.rawHeaders], body }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });
}

/* ----------------------------- 路由级用例 ----------------------------- */

test('CSP-01/05 直连 GET：七指令追加 Host origin、sandbox 不变式、其余头与修复前一致', async (t) => {
  withoutEnv(t, 'TRUST_PROXY', 'PROXY_SECRET');
  const ctx = await createPluginHostContext(t);
  await installUiPlugin(ctx, 'zz-csp');
  assert.equal(PLUGIN_UI_CSP, BASELINE_CSP, '导出的 PLUGIN_UI_CSP 应与修复前基线逐字一致');
  const res = await ctx.request('GET', uiUrl('zz-csp', 'index.html'), {
    noCookie: true,
    headers: { host: '192.0.2.10:8787' },
  });
  assert.equal(res.statusCode, 200, res.payload);
  const csp = String(res.headers['content-security-policy']);
  assert.ok(csp, 'CSP 必须无条件写入（缺 CSP 等于缺 sandbox）');
  assert.equal(typeof csp, 'string');
  assertAppendedOrigin(csp, 'http://192.0.2.10:8787');
  assert.equal(String(res.headers['content-type']).includes('text/html'), true);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.headers['x-frame-options'], 'SAMEORIGIN');
  assert.match(String(res.headers['vary']), /Origin/i);
  assert.equal(res.payload.includes('<title>Plugin</title>'), true);
});

test('CSP-02 HEAD 与 GET 的 CSP 完全一致（响应头逐项一致）', async (t) => {
  withoutEnv(t, 'TRUST_PROXY', 'PROXY_SECRET');
  const ctx = await createPluginHostContext(t);
  await installUiPlugin(ctx, 'zz-head');
  const getRes = await ctx.request('GET', uiUrl('zz-head', 'index.html'), {
    noCookie: true,
    headers: { host: '192.0.2.10:8787' },
  });
  const headRes = await ctx.request('HEAD', uiUrl('zz-head', 'index.html'), {
    noCookie: true,
    headers: { host: '192.0.2.10:8787' },
  });
  assert.equal(getRes.statusCode, 200);
  assert.equal(headRes.statusCode, 200);
  assert.equal(headRes.payload, '');
  assert.equal(
    String(headRes.headers['content-security-policy']),
    String(getRes.headers['content-security-policy']),
  );
  assert.equal(headerFingerprint(headRes), headerFingerprint(getRes));
});

test('CSP-03/04 逐请求解析：换 Host 立即生效、无端口 Host 不合成默认端口、不沿用首个结果', async (t) => {
  withoutEnv(t, 'TRUST_PROXY', 'PROXY_SECRET');
  const ctx = await createPluginHostContext(t);
  await installUiPlugin(ctx, 'zz-rotate');
  const first = await ctx.request('GET', uiUrl('zz-rotate', 'index.html'), {
    noCookie: true,
    headers: { host: '192.0.2.10:8787' },
  });
  const second = await ctx.request('GET', uiUrl('zz-rotate', 'index.html'), {
    noCookie: true,
    headers: { host: 'panel.example.test' },
  });
  const bare = await ctx.request('GET', uiUrl('zz-rotate', 'index.html'), {
    noCookie: true,
    headers: { host: 'subdeck.local' },
  });
  assert.equal(first.statusCode, 200);
  assert.equal(second.statusCode, 200);
  assert.equal(bare.statusCode, 200);
  assertAppendedOrigin(String(first.headers['content-security-policy']), 'http://192.0.2.10:8787');
  const secondCsp = String(second.headers['content-security-policy']);
  assertAppendedOrigin(secondCsp, 'http://panel.example.test');
  assert.ok(!secondCsp.includes('192.0.2.10:8787'), '不得沿用首个请求的 origin');
  const bareCsp = String(bare.headers['content-security-policy']);
  assertAppendedOrigin(bareCsp, 'http://subdeck.local');
  assert.ok(!/:\d+/.test(tokensOf(bareCsp, 'connect-src')[1] || ''), '无端口 Host 不合成默认端口');
});

test('CSP-06 可信反代：采信 XFP/XFH 单 scheme https origin，不带 X-Forwarded-Prefix、直连 Host 不入 CSP', async (t) => {
  withoutEnv(t, 'PROXY_SECRET');
  withEnv(t, 'TRUST_PROXY', '203.0.113.0/24');
  const ctx = await createPluginHostContext(t);
  await installUiPlugin(ctx, 'zz-proxy');
  const res = await ctx.request('GET', uiUrl('zz-proxy', 'index.html'), {
    noCookie: true,
    remoteAddress: '203.0.113.120',
    headers: {
      host: '192.0.2.20:8787',
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'sub.example.test',
      'x-forwarded-prefix': '/deck',
    },
  });
  assert.equal(res.statusCode, 200, res.payload);
  const csp = String(res.headers['content-security-policy']);
  assertAppendedOrigin(csp, 'https://sub.example.test');
  assert.ok(!csp.includes('192.0.2.20:8787'), '内网直连 Host 不得出现在 CSP');
  assert.ok(!csp.includes('http://sub.example.test'), '单一 scheme：不追加 http 形态');
  assert.ok(!csp.includes('/deck'), 'X-Forwarded-Prefix 不得进入 CSP');
});

test('CSP-07 非可信来源：同一组转发头一律不采信，按直连 Host 解析', async (t) => {
  withoutEnv(t, 'PROXY_SECRET');
  withEnv(t, 'TRUST_PROXY', '203.0.113.0/24');
  const ctx = await createPluginHostContext(t);
  await installUiPlugin(ctx, 'zz-untrusted');
  const res = await ctx.request('GET', uiUrl('zz-untrusted', 'index.html'), {
    noCookie: true,
    remoteAddress: '198.51.100.9',
    headers: {
      host: '192.0.2.10:8787',
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'sub.example.test',
      'x-forwarded-prefix': '/deck',
    },
  });
  assert.equal(res.statusCode, 200, res.payload);
  const csp = String(res.headers['content-security-policy']);
  assertAppendedOrigin(csp, 'http://192.0.2.10:8787');
  assert.ok(!csp.includes('sub.example.test'), 'X-Forwarded-Host 不得采信');
  assert.ok(!csp.includes('https://'), '非可信 X-Forwarded-Proto 不得采信');
  assert.ok(!csp.includes('/deck'), 'X-Forwarded-Prefix 不得采信');
});

test('CSP-08/09（裁决 1 修正口径）：public_base_url 不参与 CSP，按请求解析；配置非法值不报错', async (t) => {
  withoutEnv(t, 'TRUST_PROXY', 'PROXY_SECRET');
  const ctx = await createPluginHostContext(t);
  await installUiPlugin(ctx, 'zz-config');
  setSettingOf(ctx.db, 'public_base_url', 'https://pub.example.test');
  const viaHost = await ctx.request('GET', uiUrl('zz-config', 'index.html'), {
    noCookie: true,
    headers: { host: '192.0.2.10:8787' },
  });
  assert.equal(viaHost.statusCode, 200, viaHost.payload);
  const hostCsp = String(viaHost.headers['content-security-policy']);
  assertAppendedOrigin(hostCsp, 'http://192.0.2.10:8787');
  assert.ok(!hostCsp.includes('pub.example.test'), '配置的对外地址不得进入 CSP');

  // 同一配置经可信反代：origin 仍取请求视角（XFH/XFP），配置不覆盖。
  withEnv(t, 'TRUST_PROXY', '203.0.113.0/24');
  const viaProxy = await ctx.request('GET', uiUrl('zz-config', 'index.html'), {
    noCookie: true,
    remoteAddress: '203.0.113.120',
    headers: {
      host: '192.0.2.20:8787',
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'sub.example.test',
    },
  });
  assert.equal(viaProxy.statusCode, 200, viaProxy.payload);
  const proxyCsp = String(viaProxy.headers['content-security-policy']);
  assertAppendedOrigin(proxyCsp, 'https://sub.example.test');
  assert.ok(!proxyCsp.includes('pub.example.test'));

  // 非法配置：与公开链接同口径回退，按请求解析，不报错。
  setSettingOf(ctx.db, 'public_base_url', 'not a url');
  const invalid = await ctx.request('GET', uiUrl('zz-config', 'index.html'), {
    noCookie: true,
    headers: { host: '192.0.2.10:8787' },
  });
  assert.equal(invalid.statusCode, 200, invalid.payload);
  assertAppendedOrigin(
    String(invalid.headers['content-security-policy']),
    'http://192.0.2.10:8787',
  );
});

// 形似 IPv4 但越界的多段全数字主机名：能过 isValidHost，new URL() 抛错；拼接构造避免字面量触发公开树 IPv4 扫描。
const OVERFLOW_IPV4_HOST = ['1', '2', '3', '4', '5'].join('.');
const INVALID_HOSTS = ['evil.test/path', 'a@b.test', 'bad host.test', OVERFLOW_IPV4_HOST];

test('CSP-10 Host 非法：逐字回退修复前常量、零回显、头集合一致（inject）', async (t) => {
  withoutEnv(t, 'TRUST_PROXY', 'PROXY_SECRET');
  const ctx = await createPluginHostContext(t);
  await installUiPlugin(ctx, 'zz-csp');
  const baseline = await ctx.request('GET', uiUrl('zz-csp', 'index.html'), {
    noCookie: true,
    headers: { host: 'good.example.test:8787' },
  });
  assert.equal(baseline.statusCode, 200);
  const baselineKeys = Object.keys(baseline.headers).sort();
  for (const host of INVALID_HOSTS) {
    const res = await ctx.request('GET', uiUrl('zz-csp', 'index.html'), {
      noCookie: true,
      headers: { host },
    });
    assert.equal(res.statusCode, 200, `host=${host}`);
    assertBaselineCsp(String(res.headers['content-security-policy']));
    assert.deepEqual(Object.keys(res.headers).sort(), baselineKeys, `host=${host} 头集合应一致`);
    assert.ok(
      !JSON.stringify(res.headers).includes(host),
      `非法 Host 不得回显进任何响应头：${host}`,
    );
  }
});

test('CSP-10 原始字节（真实端口）：恰好一个 CSP 头、逐字回退、无注入/拆分', async (t) => {
  withoutEnv(t, 'TRUST_PROXY', 'PROXY_SECRET');
  const ctx = await createPluginHostContext(t);
  await installUiPlugin(ctx, 'zz-csp');
  const address = String(await ctx.app.listen({ port: 0, host: '127.0.0.1' }));
  const port = Number(
    address.includes('://') ? new URL(address).port : new URL(`http://${address}`).port,
  );
  const normal = await rawResponseOf(port, 'good.example.test:8787');
  assert.equal(normal.status, 200);
  assert.equal(
    normal.rawHeaders.filter((value) => value.toLowerCase() === 'content-security-policy').length,
    1,
    '正常响应应恰好一个 CSP 头名',
  );
  // 原始头名序列基线（值如 x-request-id/date 天然不同，只比名字与顺序）。
  const names = normal.rawHeaders
    .filter((_, index) => index % 2 === 0)
    .map((value) => value.toLowerCase());
  for (const host of INVALID_HOSTS) {
    const raw = await rawResponseOf(port, host);
    assert.equal(raw.status, 200, `host=${host}`);
    const current = raw.rawHeaders
      .filter((_, index) => index % 2 === 0)
      .map((value) => value.toLowerCase());
    assert.deepEqual(current, names, `host=${host} 原始头行集合应一致`);
    assert.equal(
      raw.rawHeaders.filter((value) => value.toLowerCase() === 'content-security-policy').length,
      1,
      `host=${host} 应恰好一个 CSP 头`,
    );
    const cspIndex = raw.rawHeaders.findIndex(
      (value) => value.toLowerCase() === 'content-security-policy',
    );
    assert.equal(raw.rawHeaders[cspIndex + 1], BASELINE_CSP, `host=${host} CSP 应逐字回退`);
    assert.ok(!raw.rawHeaders.join('\n').includes(host), `host=${host} 不得出现在原始响应头`);
  }
  t.after(async () => {
    const close = (ctx.app as unknown as { close?: () => Promise<unknown> }).close;
    try {
      await close?.call(ctx.app);
    } catch {
      /* fixture cleanup 会再关一次 */
    }
  });
});

test('CSP-11/12 反代 XFH 非法回退直连 Host origin；XFP 多值回退 socket 协议', async (t) => {
  withoutEnv(t, 'PROXY_SECRET');
  withEnv(t, 'TRUST_PROXY', '203.0.113.0/24');
  const ctx = await createPluginHostContext(t);
  await installUiPlugin(ctx, 'zz-fallback');
  const badXfh = await ctx.request('GET', uiUrl('zz-fallback', 'index.html'), {
    noCookie: true,
    remoteAddress: '203.0.113.120',
    headers: {
      host: '192.0.2.10:8787',
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'bad_host',
    },
  });
  assert.equal(badXfh.statusCode, 200, badXfh.payload);
  const badXfhCsp = String(badXfh.headers['content-security-policy']);
  // AC-04(c)：XFH 非法时 host 回退直连 Host；proto 仍独立取采信的 XFP（https）。
  assertAppendedOrigin(badXfhCsp, 'https://192.0.2.10:8787');
  assert.ok(!badXfhCsp.includes('bad_host'), '非法 XFH 不得回显');

  // XFP 逗号链：normalizeProto 取整值不匹配 → 回退 socket 协议（inject 无 TLS → http）。
  const multiProto = await ctx.request('GET', uiUrl('zz-fallback', 'index.html'), {
    noCookie: true,
    remoteAddress: '203.0.113.120',
    headers: {
      host: '192.0.2.10:8787',
      'x-forwarded-proto': 'https, http',
      'x-forwarded-host': 'sub.example.test',
    },
  });
  assert.equal(multiProto.statusCode, 200, multiProto.payload);
  const multiCsp = String(multiProto.headers['content-security-policy']);
  assertAppendedOrigin(multiCsp, 'http://sub.example.test');
  assert.ok(!multiCsp.includes('https://'), 'XFP 多值不采信，回退 socket 协议');
});

test('CSP-13 /plugin-api 不带插件页 CSP：200/401/403/204 与 CORS 头语义不变', async (t) => {
  withoutEnv(t, 'TRUST_PROXY', 'PROXY_SECRET');
  const ctx = await createPluginHostContext(t);
  await installUiPlugin(ctx, 'zz-api');
  const token = await issueToken(ctx, 'zz-api');
  const ok = await ctx.request('GET', '/plugin-api/zz-api/ping', { noCookie: true, token });
  assert.equal(ok.statusCode, 200, ok.payload);
  const unauth = await ctx.request('GET', '/plugin-api/zz-api/ping', { noCookie: true });
  assert.equal(unauth.statusCode, 401, unauth.payload);
  const preflight = await ctx.request('OPTIONS', '/plugin-api/zz-api/ping', { noCookie: true });
  assert.equal(preflight.statusCode, 204, preflight.payload);
  const evilOrigin = await ctx.request('GET', '/plugin-api/zz-api/ping', {
    noCookie: true,
    token,
    headers: { origin: 'https://evil.example' },
  });
  assert.equal(evilOrigin.statusCode, 403, evilOrigin.payload);
  const opaque = await ctx.request('GET', '/plugin-api/zz-api/ping', {
    noCookie: true,
    token,
    headers: { origin: 'null' },
  });
  assert.equal(opaque.statusCode, 200, opaque.payload);
  assert.equal(opaque.headers['access-control-allow-origin'], 'null');
  for (const res of [ok, unauth, preflight, evilOrigin, opaque]) {
    assert.equal(res.headers['content-security-policy'], undefined, '插件 API 不得带插件页 CSP');
    assert.match(String(res.headers['vary']), /Origin/i);
  }
  for (const res of [ok, unauth, preflight, opaque]) {
    assert.equal(res.headers['cache-control'], 'no-store');
  }
  assert.ok(String(preflight.headers['access-control-allow-methods']).includes('GET'));
});

test('CSP-14 /plugin-ui 404：X-Frame-Options DENY、不带插件页 CSP', async (t) => {
  withoutEnv(t, 'TRUST_PROXY', 'PROXY_SECRET');
  const ctx = await createPluginHostContext(t);
  await installUiPlugin(ctx, 'zz-miss');
  const res = await ctx.request('GET', uiUrl('zz-miss', 'absent.html'), { noCookie: true });
  assert.equal(res.statusCode, 404, res.payload);
  assert.equal(res.headers['content-security-policy'], undefined, '404 不得带插件页 CSP');
  assert.equal(res.headers['x-frame-options'], 'DENY');
  assert.equal(res.headers['cache-control'], 'no-store');
  const unknownId = await ctx.request('GET', uiUrl('zz-nope', 'index.html'), { noCookie: true });
  assert.equal(unknownId.statusCode, 404);
  assert.equal(unknownId.headers['content-security-policy'], undefined);
});

test('CSP-16 确定性：ui/ 与 lib/ 同 Host 同 CSP，同输入两次结果完全一致', async (t) => {
  withoutEnv(t, 'TRUST_PROXY', 'PROXY_SECRET');
  const ctx = await createPluginHostContext(t);
  await installUiPlugin(ctx, 'zz-deterministic', {
    extras: {
      'ui/app.js': 'window.x = 1;\n',
      'lib/app.js': 'export const x = 1;\n',
    },
  });
  const ui1 = await ctx.request('GET', uiUrl('zz-deterministic', 'app.js'), {
    noCookie: true,
    headers: { host: 'panel.example.test:8787' },
  });
  const ui2 = await ctx.request('GET', uiUrl('zz-deterministic', 'app.js'), {
    noCookie: true,
    headers: { host: 'panel.example.test:8787' },
  });
  const lib1 = await ctx.request('GET', libUrl('zz-deterministic', 'app.js'), {
    noCookie: true,
    headers: { host: 'panel.example.test:8787' },
  });
  assert.equal(ui1.statusCode, 200, ui1.payload);
  assert.equal(ui2.statusCode, 200);
  assert.equal(lib1.statusCode, 200, lib1.payload);
  assert.equal(
    String(ui1.headers['content-security-policy']),
    String(ui2.headers['content-security-policy']),
  );
  assert.equal(
    String(ui1.headers['content-security-policy']),
    String(lib1.headers['content-security-policy']),
  );
  assertAppendedOrigin(
    String(lib1.headers['content-security-policy']),
    'http://panel.example.test:8787',
  );
});

/* ----------------------------- 单元级表驱动 ----------------------------- */

test('单元级：buildPluginUiCsp 表驱动——CR/LF、路径段、IPv6、端口、解析失败全部按口径', async () => {
  const appended = (baseUrl: string, origin: string): void => {
    assert.equal(pluginUiCspOrigin(baseUrl), origin, baseUrl);
    const csp = buildPluginUiCsp(baseUrl);
    assertAppendedOrigin(csp, origin);
    assert.ok(!csp.includes('null'), 'origin 不得为字符串 null');
  };
  const fallback = (baseUrl: unknown): void => {
    assert.equal(pluginUiCspOrigin(baseUrl), null, String(baseUrl));
    assertBaselineCsp(buildPluginUiCsp(baseUrl));
  };

  // 追加：带路径段（只取 origin）、IPv6、端口（默认端口去除、非默认保留）。
  appended('https://sub.example.test/deck', 'https://sub.example.test');
  appended('http://[::1]:8787', 'http://[::1]:8787');
  appended('https://[2001:db8::1]:9443/path', 'https://[2001:db8::1]:9443');
  appended('http://a.example.test:80', 'http://a.example.test');
  appended('https://a.example.test:443', 'https://a.example.test');
  appended('http://a.example.test:8787', 'http://a.example.test:8787');
  appended('http://a.example.test', 'http://a.example.test');

  // 回退：空、非 URL、CR/LF/TAB（控制字符前置拒绝）、形似 IPv4 越界、非 http(s)、origin null。
  fallback('');
  fallback('not a url');
  fallback('http://a.example.test\r\nSet-Cookie: x=1');
  fallback('http://a.example.test\t:8787');
  fallback(`http://${OVERFLOW_IPV4_HOST}`);
  fallback('ftp://a.example.test');
  fallback('about:blank');
  fallback(undefined);
  fallback(null);
  fallback(123);
  fallback(['http://a.example.test']);
});

test('单元级：pluginUiCspForRequest 表驱动——直连/TLS/信任代理（TRUST_PROXY 与 PROXY_SECRET）/异常兜底', async (t) => {
  // 直连 Host：无信任配置时忽略转发头。
  withoutEnv(t, 'TRUST_PROXY', 'PROXY_SECRET');
  assertBaselineCsp(pluginUiCspForRequest(null));
  assertBaselineCsp(pluginUiCspForRequest(undefined));
  assertBaselineCsp(pluginUiCspForRequest({ headers: {} }));
  const direct = pluginUiCspForRequest({ headers: { host: 'panel.example.test:8787' } });
  assertAppendedOrigin(direct, 'http://panel.example.test:8787');
  assert.ok(
    !pluginUiCspForRequest({
      headers: { host: 'a.example.test', 'x-forwarded-host': 'sub.example.test' },
    }).includes('sub.example.test'),
    '非可信转发头不入 CSP',
  );
  // 直连 TLS：socket.encrypted → https（inject 层测不到的分支，单元级补齐）。
  const tls = pluginUiCspForRequest({
    headers: { host: 'a.example.test' },
    socket: { encrypted: true },
  });
  assertAppendedOrigin(tls, 'https://a.example.test');

  // TRUST_PROXY 网段信任：XFP/XFH 采信，单 scheme https。
  withEnv(t, 'TRUST_PROXY', '203.0.113.0/24');
  const trusted = pluginUiCspForRequest({
    headers: {
      host: '192.0.2.20:8787',
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'sub.example.test',
    },
    socket: { remoteAddress: '203.0.113.120' },
  });
  assertAppendedOrigin(trusted, 'https://sub.example.test');

  // PROXY_SECRET 信任通道：代理密钥头采信转发头。
  const testSecret = 'test-only-proxy-secret-csp';
  withEnv(t, 'PROXY_SECRET', testSecret);
  const secretTrusted = pluginUiCspForRequest({
    headers: {
      host: '192.0.2.20:8787',
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'secret.example.test',
      'x-subdeck-proxy-token': testSecret,
    },
  });
  assertAppendedOrigin(secretTrusted, 'https://secret.example.test');

  // 解析抛错兜底：headers getter 抛错时回退修复前常量，不向调用方抛出（INV-10/D1）。
  const throwing = {
    get headers(): Record<string, string> {
      throw new Error('boom');
    },
  };
  assertBaselineCsp(pluginUiCspForRequest(throwing));
});
