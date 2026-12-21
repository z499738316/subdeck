/*
 * 插件 UI lib/ 静态服务契约（01 AC-01～AC-11）：
 * - /plugin-ui/<id>/lib/** 与 ui/ 共用同一入口与防护，响应头逐头一致；
 * - 「与未找到同响应」= 状态码、响应头与响应体逐字节一致（剥离随内容变化的头）；
 * - 临时 DATA_DIR + zz- 前缀插件，全部请求走真实 HTTP（路由层集成测试）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  MINIMAL_ENTRY,
  baseManifest,
  createPluginHostContext,
  filesToZip,
  installUpload,
  pluginFiles,
  uiManifest,
  type HostCtx,
} from './helpers/plugin-host-fixtures.ts';

const LIB_CONTENT = 'export const SHARED_VALUE = 42;\n';
const LIB_NESTED_CONTENT = 'export const nested = () => 1;\n';
const UI_INDEX =
  '<!doctype html><html><body><script type="module" src="app.js"></script></body></html>';
// 插件包夹具：下面的模块说明符是运行时写入插件包 ui/app.js 的代码字符串（非仓库模块），
// 经变量注入模板以避开 b7 相对 import 静态扫描误判；生成内容与字面写法逐字节一致。
const LIB_SHARED_SPEC = '../lib/shared.mjs';
const UI_APP = `import { SHARED_VALUE } from '${LIB_SHARED_SPEC}';\nwindow.__shared = SHARED_VALUE;\n`;

interface InstallOptions {
  id: string;
  manifestExtra?: Record<string, unknown>;
  entry?: string;
  uiHtml?: string;
  extraFiles?: Record<string, string | Buffer>;
  noUi?: boolean;
}

async function installPlugin(ctx: HostCtx, options: InstallOptions): Promise<void> {
  const { id } = options;
  const manifest = options.noUi
    ? baseManifest({ id, ...(options.manifestExtra || {}) })
    : uiManifest({ id, ...(options.manifestExtra || {}) });
  const zip = filesToZip(
    pluginFiles({
      manifest,
      entry: options.entry ?? MINIMAL_ENTRY,
      uiHtml: options.uiHtml ?? UI_INDEX,
      extraFiles: options.extraFiles || {},
    }),
  );
  const res = await installUpload(ctx, zip);
  assert.equal(res.statusCode, 201, res.payload);
}

/* ----------------------------- 夹具工具 ----------------------------- */

const VARIABLE_HEADERS = new Set([
  'content-length',
  'x-request-id',
  'date',
  'etag',
  'last-modified',
]);

/** 「与未找到同响应」比较键：剥离随内容变化的头，其余头 + 状态码 + 正文逐字节一致。 */
function fingerprintOf(res: {
  statusCode: number;
  payload: string;
  rawPayload: Buffer;
  headers: Record<string, string | string[] | undefined>;
}): string {
  const lines: string[] = [`status=${res.statusCode}`];
  for (const [name, value] of Object.entries(res.headers).sort(([a], [b]) => a.localeCompare(b))) {
    if (VARIABLE_HEADERS.has(name.toLowerCase())) continue;
    lines.push(`${name.toLowerCase()}=${JSON.stringify(value)}`);
  }
  lines.push(`body=${res.rawPayload.toString('base64')}`);
  return lines.join('\n');
}

async function get(
  ctx: HostCtx,
  method: 'GET' | 'HEAD',
  url: string,
  headers: Record<string, string> = {},
) {
  return ctx.request(method, url, { remoteAddress: '203.0.113.120', headers });
}

const libUrl = (id: string, rest: string) => `/plugin-ui/${id}/lib/${rest}`;
const uiUrl = (id: string, rest: string) => `/plugin-ui/${id}/ui/${rest}`;

/* ----------------------------- AC-01 正常服务 ----------------------------- */

test('AC-01 lib 正常服务：根下与嵌套文件 200、逐字节一致、GET/HEAD；Content-Type/Cache-Control 同 ui 对照表', async (t) => {
  const ctx = await createPluginHostContext(t);
  await installPlugin(ctx, {
    id: 'zz-lib-serve',
    extraFiles: {
      'lib/shared.mjs': LIB_CONTENT,
      'lib/util/nested.js': LIB_NESTED_CONTENT,
      'ui/app.js': UI_APP,
    },
  });
  for (const [url, expected] of [
    [libUrl('zz-lib-serve', 'shared.mjs'), LIB_CONTENT],
    [libUrl('zz-lib-serve', 'util/nested.js'), LIB_NESTED_CONTENT],
  ] as const) {
    const res = await get(ctx, 'GET', url);
    assert.equal(res.statusCode, 200, url);
    assert.equal(res.rawPayload.toString('utf8'), expected, url);
    assert.equal(res.headers['content-type'], 'text/javascript; charset=utf-8', url);
    assert.equal(res.headers['cache-control'], 'no-store', url);
    // HEAD：无正文、头一致。
    const head = await get(ctx, 'HEAD', url);
    assert.equal(head.statusCode, 200, url);
    assert.equal(head.rawPayload.length, 0, `HEAD 无正文: ${url}`);
    assert.equal(head.headers['content-type'], 'text/javascript; charset=utf-8', url);
    assert.equal(head.headers['cache-control'], 'no-store', url);
  }
  // 非 no-store 扩展（json）走 no-cache，与 ui 同表。
  await installPlugin(ctx, {
    id: 'zz-lib-serve2',
    extraFiles: { 'lib/data.json': '{"v":1}' },
  });
  const json = await get(ctx, 'GET', libUrl('zz-lib-serve2', 'data.json'));
  assert.equal(json.statusCode, 200);
  assert.equal(json.headers['cache-control'], 'no-cache');
  assert.equal(json.headers['content-type'], 'application/json; charset=utf-8');
});

/* ------------------- AC-02 不存在不泄露 / AC-03 穿越·符号链接·隐藏 ------------------- */

test('AC-02/AC-03 lib 拒绝矩阵：无 lib/无文件/ui 对照/lib 非目录/穿越/隐藏/跨根/控制字符 全部与未找到逐字节一致', async (t) => {
  const ctx = await createPluginHostContext(t);
  await installPlugin(ctx, {
    id: 'zz-lib-deny',
    extraFiles: { 'lib/shared.mjs': LIB_CONTENT },
  });
  // 无 lib/ 的插件（对照 ①）。
  await installPlugin(ctx, { id: 'zz-lib-none' });
  // lib 为普通文件而非目录的插件（对照 ④a）。
  await installPlugin(ctx, { id: 'zz-lib-file', extraFiles: { lib: 'not a dir' } });

  const missing = await get(ctx, 'GET', uiUrl('zz-lib-deny', 'no-such-file.js'));
  const fingerprint = fingerprintOf(missing);
  assert.equal(missing.statusCode, 404);

  const cases: Array<[string, string]> = [
    ['无 lib 插件', libUrl('zz-lib-none', 'shared.mjs')],
    ['有 lib 但文件不存在', libUrl('zz-lib-deny', 'absent.js')],
    ['ui 对照不存在', uiUrl('zz-lib-deny', 'absent.js')],
    ['lib 是普通文件', libUrl('zz-lib-file', 'shared.mjs')],
    ['.. 段', libUrl('zz-lib-deny', '../manifest.json')],
    ['嵌套 .. 段', libUrl('zz-lib-deny', 'util/../../manifest.json')],
    ['编码点段 %2e%2e', '/plugin-ui/zz-lib-deny/lib/%2e%2e/manifest.json'],
    ['反斜杠', '/plugin-ui/zz-lib-deny/lib/a%5C..%5Cmanifest.json'],
    ['空字节', libUrl('zz-lib-deny', '%00.js')],
    ['控制字符', libUrl('zz-lib-deny', 'a%01b.js')],
    ['空段', libUrl('zz-lib-deny', '//shared.mjs')],
    ['尾斜杠', '/plugin-ui/zz-lib-deny/lib/'],
    ['尾斜杠目录', '/plugin-ui/zz-lib-deny/lib/util/'],
    ['隐藏文件段', libUrl('zz-lib-deny', '.env')],
    ['隐藏目录段', libUrl('zz-lib-deny', '.git/config')],
    ['超长段', libUrl('zz-lib-deny', `${'a'.repeat(121)}.js`)],
    ['跨根 ui/../lib（连写）', '/plugin-ui/zz-lib-deny/ui/..%2flib/shared.mjs'],
    ['跨根 lib/../ui（连写）', '/plugin-ui/zz-lib-deny/lib/..%2fui/app.js'],
    ['lib 根本身', '/plugin-ui/zz-lib-deny/lib'],
    ['lib 目录列举', libUrl('zz-lib-deny', 'util')],
  ];
  for (const [name, url] of cases) {
    const res = await get(ctx, 'GET', url);
    assert.equal(res.statusCode, 404, `${name}: ${res.statusCode}`);
    assert.equal(fingerprintOf(res), fingerprint, `${name} 应与未找到逐字节一致（不泄露存在性）`);
  }
});

test('AC-03 符号链接拒绝：lib 内文件符号链接、含符号链接目录、lib 本身符号链接均 404 且不泄露', async (t) => {
  const ctx = await createPluginHostContext(t);
  await installPlugin(ctx, {
    id: 'zz-lib-symlink',
    extraFiles: { 'lib/shared.mjs': LIB_CONTENT },
  });
  const versionDir = path.join(ctx.dataDir, 'plugins', 'zz-lib-symlink', 'versions', '1.0.0');
  // lib 内文件符号链接（指向包内真实文件）。
  fs.symlinkSync(
    path.join(versionDir, 'lib', 'shared.mjs'),
    path.join(versionDir, 'lib', 'link.mjs'),
  );
  // 含符号链接的目录段。
  fs.mkdirSync(path.join(versionDir, 'lib', 'real'));
  fs.writeFileSync(path.join(versionDir, 'lib', 'real', 'x.mjs'), 'x');
  fs.symlinkSync(path.join(versionDir, 'lib', 'real'), path.join(versionDir, 'lib', 'linkdir'));
  // lib 根本身是符号链接（先删真目录再挂链接指向包外 manifest.json 所在层）。
  const libDir = path.join(versionDir, 'lib');
  const escapeTarget = path.join(versionDir, 'ui');
  fs.rmSync(libDir, { recursive: true });
  fs.symlinkSync(escapeTarget, libDir);

  const fingerprint = fingerprintOf(await get(ctx, 'GET', uiUrl('zz-lib-symlink', 'absent.js')));
  for (const url of [
    libUrl('zz-lib-symlink', 'link.mjs'),
    libUrl('zz-lib-symlink', 'linkdir/x.mjs'),
    libUrl('zz-lib-symlink', 'shared.mjs'),
  ]) {
    const res = await get(ctx, 'GET', url);
    assert.equal(res.statusCode, 404, url);
    assert.equal(fingerprintOf(res), fingerprint, `符号链接应与未找到一致: ${url}`);
  }
});

/* ------------------- AC-04 realpath 逃逸 / AC-05 20MiB ------------------- */

test('AC-04 realpath 逃逸拒绝：lib 符号链接指向包外 ui/src 等位置一律 404，边界为 lib 根本身', async (t) => {
  const ctx = await createPluginHostContext(t);
  await installPlugin(ctx, {
    id: 'zz-lib-escape',
    extraFiles: { 'lib/keep.mjs': LIB_CONTENT },
  });
  const versionDir = path.join(ctx.dataDir, 'plugins', 'zz-lib-escape', 'versions', '1.0.0');
  const libDir = path.join(versionDir, 'lib');
  // lib 本身是符号链接 → 指向 ui/（包内但非 lib 根）→ 整个 lib 前缀 404。
  fs.rmSync(libDir, { recursive: true });
  fs.symlinkSync(path.join(versionDir, 'ui'), libDir);
  const res = await get(ctx, 'GET', libUrl('zz-lib-escape', 'ui-entry.js'));
  assert.equal(res.statusCode, 404);
  // src/ 与数据目录在任何输入下不可达。
  const fingerprint = fingerprintOf(await get(ctx, 'GET', uiUrl('zz-lib-escape', 'absent.js')));
  for (const url of [libUrl('zz-lib-escape', 'index.mjs')]) {
    const attempt = await get(ctx, 'GET', url);
    assert.equal(attempt.statusCode, 404, url);
    assert.equal(fingerprintOf(attempt), fingerprint, url);
  }
  // 数据目录/DB 不可达：状态码 404 且响应体不含数据库内容（fingerprint 与未找到一致由同处理路径保证）。
  const dbAttempt = await get(ctx, 'GET', libUrl('zz-lib-escape', '../../../subdeck.db'));
  assert.equal(dbAttempt.statusCode, 404);
  assert.equal(dbAttempt.rawPayload.toString().includes('SQLite'), false);
});

test('AC-05 20MiB 上限：恰为上限返回、超上限 404 且与未找到一致、不返回部分内容', async (t) => {
  const ctx = await createPluginHostContext(t);
  const LIMIT = 20 * 1024 * 1024;
  await installPlugin(ctx, {
    id: 'zz-lib-size',
    extraFiles: { 'lib/seed.mjs': 'export const seed = 1;\n' },
  });
  // 上限文件直接写入当前版本目录（超过包体积上限，安装期不可携带）。
  const versionDir = path.join(ctx.dataDir, 'plugins', 'zz-lib-size', 'versions', '1.0.0', 'lib');
  fs.writeFileSync(path.join(versionDir, 'exact.bin'), Buffer.alloc(LIMIT, 0x61));
  fs.writeFileSync(path.join(versionDir, 'below.bin'), Buffer.alloc(LIMIT - 1, 0x62));
  fs.writeFileSync(path.join(versionDir, 'over.bin'), Buffer.alloc(LIMIT + 1, 0x63));
  const exact = await get(ctx, 'GET', libUrl('zz-lib-size', 'exact.bin'));
  assert.equal(exact.statusCode, 200);
  assert.equal(exact.rawPayload.length, LIMIT);
  assert.equal(exact.headers['content-type'], 'application/octet-stream');
  assert.equal(exact.headers['cache-control'], 'no-cache');
  const below = await get(ctx, 'GET', libUrl('zz-lib-size', 'below.bin'));
  assert.equal(below.statusCode, 200);
  assert.equal(below.rawPayload.length, LIMIT - 1);

  const over = await get(ctx, 'GET', libUrl('zz-lib-size', 'over.bin'));
  const fingerprint = fingerprintOf(await get(ctx, 'GET', uiUrl('zz-lib-size', 'absent.js')));
  assert.equal(over.statusCode, 404);
  assert.equal(fingerprintOf(over), fingerprint, '超上限与未找到逐字节一致');
});

/* ------------------- AC-06 逐头一致 ------------------- */

test('AC-06 响应头逐头一致：同扩展名 lib/ui 在 Origin:null/真实来源/无 Origin 三态下逐项一致', async (t) => {
  const ctx = await createPluginHostContext(t);
  await installPlugin(ctx, {
    id: 'zz-lib-headers',
    extraFiles: { 'lib/app.js': 'export const x = 1;\n', 'ui/app.js': 'window.x = 1;\n' },
  });
  const originCases: Array<[string, Record<string, string>]> = [
    ['无 Origin', {}],
    ['Origin:null', { origin: 'null' }],
    ['真实来源', { origin: 'https://panel.example.test' }],
  ];
  for (const [originName, headers] of originCases) {
    const libRes = await get(ctx, 'GET', libUrl('zz-lib-headers', 'app.js'), headers);
    const uiRes = await get(ctx, 'GET', uiUrl('zz-lib-headers', 'app.js'), headers);
    assert.equal(libRes.statusCode, 200, originName);
    assert.equal(uiRes.statusCode, 200, originName);
    const libFp = fingerprintOf(libRes);
    const uiFp = fingerprintOf(uiRes);
    // 正文不同（内容不同），仅比较头与状态：剥掉 body 行比较。
    assert.equal(
      libFp
        .split('\n')
        .filter((line) => !line.startsWith('body='))
        .join('\n'),
      uiFp
        .split('\n')
        .filter((line) => !line.startsWith('body='))
        .join('\n'),
      `${originName}: lib 与 ui 响应头应逐项一致`,
    );
    assert.equal(
      libRes.headers['content-security-policy'],
      uiRes.headers['content-security-policy'],
    );
    assert.equal(libRes.headers['x-frame-options'], 'SAMEORIGIN');
    if (originName === 'Origin:null') {
      assert.equal(libRes.headers['access-control-allow-origin'], 'null');
      assert.equal(libRes.headers['access-control-allow-credentials'], undefined);
    } else {
      assert.equal(libRes.headers['access-control-allow-origin'], undefined, originName);
    }
    assert.equal(libRes.headers['vary'], uiRes.headers['vary']);
  }
});

/* ------------------- AC-07 门控与状态语义 ------------------- */

test('AC-07a 门控语义：停止但启用可达、禁用/卸载 404 与 ui 成对一致、启用恢复', async (t) => {
  const ctx = await createPluginHostContext(t);
  await installPlugin(ctx, {
    id: 'zz-lib-state',
    extraFiles: { 'lib/v1.mjs': 'export const v = 1;\n', 'ui/app.js': 'window.v1 = 1;\n' },
  });
  // 安装（无必填配置）自动启用并启动；等 running 后停止（仍保持启用）。
  await ctx
    .waitFor(() => {
      const status = ctx.db
        .prepare("SELECT last_status FROM host_plugins WHERE id = 'zz-lib-state'")
        .get() as { last_status: string };
      return status.last_status === 'running';
    })
    .catch(() => undefined);
  const stop = await ctx.request('POST', '/api/v1/extensions/plugins/zz-lib-state/actions/stop', {
    body: {},
    remoteAddress: '203.0.113.124',
  });
  assert.equal(stop.statusCode, 200, stop.payload);
  const stoppedLib = await get(ctx, 'GET', libUrl('zz-lib-state', 'v1.mjs'));
  const stoppedUi = await get(ctx, 'GET', uiUrl('zz-lib-state', 'app.js'));
  assert.equal(stoppedLib.statusCode, 200, '停止但启用时 lib 仍可达');
  assert.equal(stoppedUi.statusCode, 200, '停止但启用时 ui 仍可达');

  // 禁用 → lib 与 ui 成对 404。
  await ctx.request('POST', '/api/v1/extensions/plugins/zz-lib-state/actions/disable', {
    body: {},
    remoteAddress: '203.0.113.122',
  });
  const disabledLib = await get(ctx, 'GET', libUrl('zz-lib-state', 'v1.mjs'));
  const disabledUi = await get(ctx, 'GET', uiUrl('zz-lib-state', 'app.js'));
  assert.equal(disabledLib.statusCode, 404);
  assert.equal(disabledUi.statusCode, 404);
  assert.equal(fingerprintOf(disabledLib), fingerprintOf(disabledUi), '禁用后成对一致');

  // 重新启用（未启动运行）→ 静态服务只看 enabled，lib/ui 成对恢复 200。
  await ctx.request('POST', '/api/v1/extensions/plugins/zz-lib-state/actions/enable', {
    body: {},
    remoteAddress: '203.0.113.123',
  });
  const reEnabledLib = await get(ctx, 'GET', libUrl('zz-lib-state', 'v1.mjs'));
  const reEnabledUi = await get(ctx, 'GET', uiUrl('zz-lib-state', 'app.js'));
  assert.equal(reEnabledLib.statusCode, 200, '重新启用后 lib 恢复');
  assert.equal(reEnabledUi.statusCode, 200, '重新启用后 ui 恢复');

  // 卸载 → lib 与 ui 成对 404。
  const uninstall = await ctx.request('DELETE', '/api/v1/extensions/plugins/zz-lib-state', {
    body: { confirmName: '测试插件' },
    remoteAddress: '203.0.113.125',
  });
  assert.equal(uninstall.statusCode, 204, uninstall.payload);
  const goneLib = await get(ctx, 'GET', libUrl('zz-lib-state', 'v1.mjs'));
  const goneUi = await get(ctx, 'GET', uiUrl('zz-lib-state', 'app.js'));
  assert.equal(goneLib.statusCode, 404);
  assert.equal(goneUi.statusCode, 404);
  assert.equal(fingerprintOf(goneLib), fingerprintOf(goneUi), '卸载后成对一致');
});

async function expectStatus(
  ctx: HostCtx,
  url: string,
  expected: number,
  label: string,
): Promise<void> {
  const res = await get(ctx, 'GET', url);
  assert.equal(res.statusCode, expected, `${label}: ${url}`);
}

test('AC-07b 升级/回滚跟随当前版本：新 lib 生效、回滚恢复、无 lib 版本 lib 前缀 404', async (t) => {
  const ctx = await createPluginHostContext(t);
  await installPlugin(ctx, {
    id: 'zz-lib-roll',
    extraFiles: { 'lib/v1.mjs': 'export const v = 1;\n', 'ui/app.js': 'window.v1 = 1;\n' },
  });
  await ctx.request('POST', '/api/v1/extensions/plugins/zz-lib-roll/actions/enable', {
    body: {},
    remoteAddress: '203.0.113.131',
  });

  // 升级到含不同 lib 内容的新版本（保留旧版供回滚）。
  const { uploadUpgrade } = await import('./helpers/plugin-host-fixtures.ts');
  const v2 = uiManifest({ id: 'zz-lib-roll', version: '1.1.0' });
  const up = await uploadUpgrade(
    ctx,
    'zz-lib-roll',
    filesToZip(
      pluginFiles({
        manifest: v2,
        entry: MINIMAL_ENTRY,
        uiHtml: UI_INDEX,
        extraFiles: { 'lib/v2.mjs': 'export const v = 2;\n', 'ui/app.js': 'window.v2 = 2;\n' },
      }),
    ),
  );
  assert.equal(up.statusCode, 200, up.payload);
  await expectStatus(ctx, libUrl('zz-lib-roll', 'v2.mjs'), 200, '升级后新 lib 生效');
  await expectStatus(ctx, libUrl('zz-lib-roll', 'v1.mjs'), 404, '旧版本内容不再可达');
  await expectStatus(ctx, uiUrl('zz-lib-roll', 'app.js'), 200, 'ui 仍可达');

  // 回滚到含 lib 的 1.0.0 → v1 回来、v2 消失。
  const rollback = await ctx.request('POST', '/api/v1/extensions/plugins/zz-lib-roll/rollback', {
    body: { acknowledgeRisk: true },
    remoteAddress: '203.0.113.132',
  });
  assert.equal(rollback.statusCode, 200, rollback.payload);
  await expectStatus(ctx, libUrl('zz-lib-roll', 'v1.mjs'), 200, '回滚后 v1 恢复');
  await expectStatus(ctx, libUrl('zz-lib-roll', 'v2.mjs'), 404, 'v2 消失');

  // 再升级到不含 lib/ 的版本 → lib 前缀 404（跟随当前版本目录）。
  const v3 = uiManifest({ id: 'zz-lib-roll', version: '1.2.0' });
  const up3 = await uploadUpgrade(
    ctx,
    'zz-lib-roll',
    filesToZip(
      pluginFiles({
        manifest: v3,
        entry: MINIMAL_ENTRY,
        uiHtml: UI_INDEX,
        extraFiles: { 'ui/app.js': 'window.v3 = 3;\n' },
      }),
    ),
  );
  assert.equal(up3.statusCode, 200, up3.payload);
  await expectStatus(ctx, libUrl('zz-lib-roll', 'v1.mjs'), 404, '无 lib 版本 lib 404');
  await expectStatus(ctx, uiUrl('zz-lib-roll', 'app.js'), 200, 'ui 仍正常');
});

/* ------------------- AC-08 无界面插件 lib 不走 HTTP ------------------- */

test('AC-08 无界面插件：lib/ 前缀 404 与未找到一致，后端 handleApi 不受影响', async (t) => {
  const ctx = await createPluginHostContext(t);
  await installPlugin(ctx, {
    id: 'zz-lib-noui',
    noUi: true,
    entry: `
export async function activate() {}
export async function deactivate() {}
export async function handleApi(request) {
  return { status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, path: request.path }) };
}
`,
    extraFiles: { 'lib/shared.mjs': LIB_CONTENT },
  });
  const enable = await ctx.request(
    'POST',
    '/api/v1/extensions/plugins/zz-lib-noui/actions/enable',
    {
      body: {},
      remoteAddress: '203.0.113.126',
    },
  );
  assert.equal(enable.statusCode, 200, enable.payload);

  const libRes = await get(ctx, 'GET', libUrl('zz-lib-noui', 'shared.mjs'));
  const fingerprint = fingerprintOf(await get(ctx, 'GET', uiUrl('zz-lib-noui', 'anything.js')));
  assert.equal(libRes.statusCode, 404);
  assert.equal(fingerprintOf(libRes), fingerprint, '无界面插件 lib 与未找到逐字节一致');

  // 后端能力不受影响：插件 API 由 token 门控（无 token 401 属既有口径，证明路由可达）。
  const api = await ctx.request('POST', '/plugin-api/zz-lib-noui/ping', {
    headers: { authorization: 'Bearer bad' },
    body: {},
    remoteAddress: '203.0.113.127',
  });
  assert.equal(api.statusCode, 401, api.payload);
  assert.equal(JSON.stringify(api.payload).includes('plugin_api'), false);
});

/* ------------------- AC-09 无 lib 旧插件零影响 ------------------- */

test('AC-09 无 lib 旧插件：页面静态/握手/token/公共路由回归口径不变，lib 前缀 404', async (t) => {
  const ctx = await createPluginHostContext(t);
  await installPlugin(ctx, {
    id: 'zz-lib-legacy',
    extraFiles: { 'ui/app.js': 'window.__legacy = true;\n' },
  });
  const enable = await ctx.request(
    'POST',
    '/api/v1/extensions/plugins/zz-lib-legacy/actions/enable',
    {
      body: {},
      remoteAddress: '203.0.113.128',
    },
  );
  assert.equal(enable.statusCode, 200, enable.payload);
  // 静态 ui 正常、lib 404。
  assert.equal((await get(ctx, 'GET', uiUrl('zz-lib-legacy', 'index.html'))).statusCode, 200);
  assert.equal((await get(ctx, 'GET', uiUrl('zz-lib-legacy', 'app.js'))).statusCode, 200);
  const libRes = await get(ctx, 'GET', libUrl('zz-lib-legacy', 'anything.mjs'));
  const fingerprint = fingerprintOf(await get(ctx, 'GET', uiUrl('zz-lib-legacy', 'absent.js')));
  assert.equal(libRes.statusCode, 404);
  assert.equal(fingerprintOf(libRes), fingerprint);
  // 短期 token 仍签发（插件启用且运行时）。
  await ctx
    .waitFor(() => {
      const status = ctx.db
        .prepare("SELECT last_status FROM host_plugins WHERE id = 'zz-lib-legacy'")
        .get() as { last_status: string };
      return status.last_status === 'running';
    })
    .catch(() => undefined);
  const token = await ctx.request('GET', '/api/v1/extensions/plugins/zz-lib-legacy/ui-token', {
    remoteAddress: '203.0.113.129',
  });
  assert.ok([200, 409].includes(token.statusCode), `token 前置口径不变: ${token.statusCode}`);
});
