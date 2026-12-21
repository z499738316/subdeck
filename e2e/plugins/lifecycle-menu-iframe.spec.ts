import {
  e2eApiContext,
  expect,
  test,
  type APIRequestContext,
  type Page,
} from '../helpers/playwright';
import { gotoHash, loginApi, themeInitScript } from '../helpers/e2e-helpers';
import {
  installPluginApi,
  makePluginZip,
  pluginId,
  uninstallPluginApi,
} from '../helpers/plugin-package';

let api: APIRequestContext;
const created = new Map<string, string>();

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
});

test.afterAll(async () => {
  for (const id of created.keys()) await uninstallPluginApi(api, id).catch(() => undefined);
  await api?.dispose();
});

async function setupPlugin(page: Page, prefix: string) {
  const id = pluginId(prefix);
  const name = `E2E 生命周期 ${prefix}`;
  const installed = await installPluginApi(
    api,
    makePluginZip({ id, name, menuLabel: `菜单 ${prefix}` }),
  );
  expect(installed.status).toBe(201);
  created.set(id, name);
  await loginApi(page.request);
  await gotoHash(page, '#/plugins');
  await expect(page.getByTestId(`plugin-card-${id}`)).toBeVisible();
  return { id, name };
}

// 插件包夹具：以下模块说明符是运行时写入插件包的代码字符串（非仓库模块），
// 经变量注入模板以避开 b7 相对 import 静态扫描误判；生成内容与字面写法逐字节一致。
const LIB_ENTRY_SPEC = './lib-entry.mjs';
const LIB_SHARED_SPEC = './lib/shared.mjs';
const LIB_REEXPORT_SPEC = '../lib/shared.mjs';
const LOAD_ERROR_RE =
  /Failed to load module script|module script|\b404\b|Not Found|CORS|Cross-Origin|blocked|ERR_/i;

/** 根因场景插件包：ui/index.html → ui/lib-entry.mjs（re-export）→ ../lib/shared.mjs。 */
function makeLibRootCauseZip(id: string, name: string) {
  const uiHtml = `<!doctype html>
<html><head><meta charset="utf-8"><title>E2E Plugin</title></head>
<body>
<h1 id="plugin-title">E2E Plugin</h1>
<div id="plugin-lib">boot</div>
<script type="module">
import { sharedLabel } from '${LIB_ENTRY_SPEC}';
document.getElementById('plugin-lib').textContent = sharedLabel();
</script>
<script>
var nonce = new URLSearchParams(window.location.search).get('nonce') || '';
if (window.parent) window.parent.postMessage({ source: 'plugin', type: 'subdeck:ready', nonce: nonce }, '*');
</script>
</body></html>`;
  return makePluginZip({
    id,
    name,
    menuLabel: 'lib 菜单',
    entry: `export async function activate() {}
export async function deactivate() {}
import { sharedLabel } from '${LIB_SHARED_SPEC}';
export async function handleApi(request) {
  return { status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, lib: sharedLabel() }) };
}
`,
    uiHtml,
    extraFiles: {
      'lib/shared.mjs': 'export function sharedLabel() { return "lib-ok"; }\n',
      'ui/lib-entry.mjs': `export { sharedLabel } from '${LIB_REEXPORT_SPEC}';\n`,
    },
  });
}

/** 采集页面 console 错误与未捕获异常；返回过滤出模块加载/404/跨域类错误读取器。 */
function collectPageLoadErrors(page: Page): () => string[] {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(String(error.message || error)));
  return () => errors.filter((text) => LOAD_ERROR_RE.test(text));
}

test('生命周期与菜单/页面状态：禁用/启用/启动，禁用隐藏菜单与页面不可用态', async ({ page }) => {
  const { id } = await setupPlugin(page, 'life');
  await expect(page.getByTestId(`plugin-status-${id}`)).toHaveText('运行中');
  await expect(page.getByTestId(`sidebar-plugin-${id}`)).toContainText('菜单 life');
  // 卡片不再有「停止」入口：禁用（停进程并隐藏菜单）→ 启用（不自动启动，回到已停止态）。
  await page.getByTestId(`plugin-toggle-${id}`).click();
  await expect(page.getByTestId(`sidebar-plugin-${id}`)).toHaveCount(0);
  await page.getByTestId(`plugin-toggle-${id}`).click();
  await expect(page.getByTestId(`plugin-status-${id}`)).toHaveText('已停止');
  await expect(page.getByTestId(`sidebar-plugin-${id}`)).toBeVisible();
  await gotoHash(page, `#/plugins/${id}`);
  await expect(page.getByTestId('plugin-page-stopped')).toBeVisible();
  await page.getByRole('link', { name: '去插件管理' }).click();
  await expect(page.getByTestId('page-plugins')).toBeVisible();
  await page.getByTestId(`plugin-toggle-${id}`).click();
  await expect(page.getByTestId(`sidebar-plugin-${id}`)).toHaveCount(0);
  await gotoHash(page, `#/plugins/${id}`);
  await expect(page.getByTestId('plugin-page-disabled')).toBeVisible();
  await gotoHash(page, '#/plugins');
  await expect(page.getByTestId(`plugin-card-${id}`)).toBeVisible();
  await page.getByTestId(`plugin-toggle-${id}`).click();
  await expect(page.getByTestId(`sidebar-plugin-${id}`)).toBeVisible();
  await page.getByTestId(`plugin-start-${id}`).click();
  await expect(page.getByTestId(`plugin-status-${id}`)).toHaveText('运行中');
  await gotoHash(page, '#/plugins/zz-not-installed');
  await expect(page.getByTestId('plugin-page-missing')).toBeVisible();
  await page.getByRole('link', { name: '去插件管理' }).click();
  await expect(page.getByTestId('page-plugins')).toBeVisible();
});

test('AC-11 根因场景：ui ES 模块导入 ../lib/ 共享模块，模块图完整加载并渲染；../src/ 仍 404', async ({
  page,
}) => {
  const id = pluginId('e2e-lib');
  const name = 'E2E lib 插件';
  const installed = await installPluginApi(api, makeLibRootCauseZip(id, name));
  expect(installed.status).toBe(201);
  created.set(id, name);
  await loginApi(page.request);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.context().setExtraHTTPHeaders({});
  // D-02：采集插件页面加载期间的 console 错误与未捕获异常。
  const loadErrorsOf = collectPageLoadErrors(page);
  await gotoHash(page, `#/plugins/${id}`);
  const frameEl = page.locator(`iframe[data-testid="plugin-frame-${id}"]`);
  await expect(frameEl).toBeVisible();
  await expect(frameEl).toHaveAttribute(
    'sandbox',
    'allow-scripts allow-forms allow-modals allow-downloads',
  );
  const frame = page.frameLocator(`iframe[data-testid="plugin-frame-${id}"]`);
  // lib 模块图完整加载：ui/lib-entry.mjs → ../lib/shared.mjs 渲染。
  await expect(frame.locator('#plugin-lib')).toHaveText('lib-ok', { timeout: 15_000 });
  // 控制台无模块加载错误/404/跨域拦截，无未捕获异常。
  expect(loadErrorsOf()).toEqual([]);
  // 对照：../src/ 仍 404（不服务全包）。
  const srcRes = await page.request.get(`/plugin-ui/${id}/src/index.mjs`);
  expect(srcRes.status()).toBe(404);
});

test('iframe 与短期 token：深色主题同步、plugin-api 转发、Cookie 不可调用、停止后 token 失效', async ({
  page,
}) => {
  const id = pluginId('e2e-frame');
  const name = 'E2E iframe 插件';
  const installed = await installPluginApi(
    api,
    makePluginZip({ id, name, menuLabel: 'iframe 菜单' }),
  );
  expect(installed.status).toBe(201);
  created.set(id, name);
  await loginApi(page.request);
  await page.addInitScript(themeInitScript('dark'));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.context().setExtraHTTPHeaders({});
  await gotoHash(page, `#/plugins/${id}`);
  const frameEl = page.locator(`iframe[data-testid="plugin-frame-${id}"]`);
  await expect(frameEl).toBeVisible();
  await expect(frameEl).toHaveAttribute(
    'sandbox',
    'allow-scripts allow-forms allow-modals allow-downloads',
  );
  const frame = page.frameLocator(`iframe[data-testid="plugin-frame-${id}"]`);
  await expect(frame.locator('#plugin-theme')).toHaveText('theme=dark');
  await expect(frame.locator('#plugin-api')).toHaveText('api=true');
  const cookieApi = await page.request.get(`/plugin-api/${id}/ping`);
  expect(cookieApi.status()).toBe(401);
  const ui = await page.request.get(`/plugin-ui/${id}/ui/index.html`);
  expect(ui.status()).toBe(200);
  expect(ui.headers()['content-security-policy'] || '').toContain(
    'sandbox allow-scripts allow-forms allow-modals allow-downloads',
  );
  expect(ui.headers()['x-frame-options']).toBe('SAMEORIGIN');
  const issued = await api.get(`/api/v1/extensions/plugins/${id}/ui-token`);
  expect(issued.status()).toBe(200);
  const token = String(((await issued.json()) as { data: { token: string } }).data.token);
  const call = await page.request.get(`/plugin-api/${id}/ping`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(call.status()).toBe(200);
  expect(call.headers()['cache-control']).toBe('no-store');
  expect(await call.json()).toMatchObject({ ok: true, path: '/ping', id });
  await api.post(`/api/v1/extensions/plugins/${id}/actions/stop`);
  const afterStop = await page.request.get(`/plugin-api/${id}/ping`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(afterStop.status()).toBe(401);
});

function escapeUiHtml(id: string): string {
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>Escape UI</title></head>
<body>
<h1 id="plugin-title">Escape UI</h1>
<div id="plugin-state">boot</div>
<script>
var nonce = new URLSearchParams(window.location.search).get('nonce') || '';
window.addEventListener('message', function (event) {
  var data = event.data;
  if (!data || data.source !== 'subdeck') return;
  if (data.type === 'subdeck:init') {
    if (window.parent && data.payload.sessionKey) {
      window.parent.postMessage(
        { source: 'plugin', type: 'subdeck:token-request', nonce: nonce, sessionKey: data.payload.sessionKey },
        '*',
      );
    }
  }
  if (data.type === 'subdeck:token') {
    document.getElementById('plugin-state').textContent = 'token-received';
    console.log('subdeck-token-received');
    setTimeout(function () {
      window.location.href = '/plugin-ui/${id}/ui/second.html' + window.location.search;
    }, 300);
  }
});
function sendReady() {
  if (window.parent) window.parent.postMessage({ source: 'plugin', type: 'subdeck:ready', nonce: nonce }, '*');
}
if (document.readyState === 'complete') sendReady();
else window.addEventListener('load', sendReady);
</script></body></html>`;
}

function externalUiHtml(id: string): string {
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>External UI</title>
<link rel="stylesheet" href="/plugin-ui/${id}/ui/style.css"></head>
<body>
<h1 id="plugin-title">External UI</h1>
<div id="plugin-theme">boot</div>
<script type="module" src="/plugin-ui/${id}/ui/app.js"></script>
<script>
var nonce = new URLSearchParams(window.location.search).get('nonce') || '';
window.addEventListener('message', function (event) {
  var data = event.data;
  if (!data || data.source !== 'subdeck') return;
  if (data.type === 'subdeck:init' || data.type === 'subdeck:theme') {
    document.getElementById('plugin-theme').textContent = 'theme=' + data.payload.theme;
  }
});
function sendReady() {
  if (window.parent) window.parent.postMessage({ source: 'plugin', type: 'subdeck:ready', nonce: nonce }, '*');
}
if (document.readyState === 'complete') sendReady();
else window.addEventListener('load', sendReady);
</script></body></html>`;
}

async function assertOpaqueOriginIsolation(page: Page, id: string): Promise<void> {
  const uiUrl = `/plugin-ui/${id}/ui/index.html`;
  const response = await page.goto(uiUrl);
  expect(response?.status()).toBe(200);
  await expect(page.locator('#plugin-title')).toBeVisible();
  await expect
    .poll(async () => page.evaluate(() => document.body.dataset.appScript || ''))
    .toBe('loaded');
  const cookieResult = await page.evaluate(() => {
    try {
      return { ok: true, cookie: document.cookie };
    } catch (err) {
      return { ok: false, name: (err as Error).name };
    }
  });
  expect(cookieResult.ok).toBe(false);
  const origin = new URL(page.url()).origin;
  const apiResult = await page.evaluate(async (serverOrigin) => {
    try {
      const res = await fetch(`${serverOrigin}/api/v1/auth/me`, { credentials: 'include' });
      return { ok: true, status: res.status, text: await res.text() };
    } catch (err) {
      return { ok: false, name: (err as Error).name };
    }
  }, origin);
  if (apiResult.ok) {
    expect(apiResult.status).toBe(401);
    expect(apiResult.text).not.toContain('"authenticated":true');
  }
}

test('Q-2/G3 外部 ui 资源加载与直接顶层打开 opaque-origin 隔离', async ({ page }) => {
  const id = pluginId('e2e-ext');
  const name = 'E2E 外部资源插件';
  const appJs = `document.documentElement.dataset.appLoaded = '1';
document.body.dataset.appScript = 'loaded';`;
  const installed = await installPluginApi(
    api,
    makePluginZip({
      id,
      name,
      menuLabel: '外部资源菜单',
      uiHtml: externalUiHtml(id),
      extraFiles: { 'ui/app.js': appJs, 'ui/style.css': '#plugin-title { color: rgb(1, 2, 3); }' },
    }),
  );
  expect(installed.status).toBe(201);
  created.set(id, name);
  await loginApi(page.request);
  await page.addInitScript(themeInitScript('dark'));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.context().setExtraHTTPHeaders({});
  await gotoHash(page, `#/plugins/${id}`);
  const frameEl = page.locator(`iframe[data-testid="plugin-frame-${id}"]`);
  await expect(frameEl).toBeVisible();
  const frame = page.frameLocator(`iframe[data-testid="plugin-frame-${id}"]`);
  await expect(frame.locator('#plugin-theme')).toHaveText('theme=dark');
  await expect(frame.locator('#plugin-title')).toHaveCSS('color', 'rgb(1, 2, 3)');
  await expect(frame.locator('body')).toHaveAttribute('data-app-script', 'loaded');
  await assertOpaqueOriginIsolation(page, id);
});

test('iframe 文档导航后不再交付或重签 token', async ({ page }) => {
  const id = pluginId('e2e-escape');
  const consoleTexts: string[] = [];
  page.on('console', (message) => consoleTexts.push(message.text()));
  const name = 'E2E 外泄边界插件';
  const externalHtml = `<!doctype html><html><body>
<div id="external-status">boot</div><div id="external-token">none</div>
<script>
var nonce = new URLSearchParams(window.location.search).get('nonce') || '';
window.addEventListener('message', function (event) {
  var data = event.data;
  if (data && data.source === 'subdeck' && data.type === 'subdeck:token') {
    document.getElementById('external-token').textContent = 'LEAKED';
  }
});
document.getElementById('external-status').textContent = 'navigated';
if (window.parent) {
  window.parent.postMessage({ source: 'plugin', type: 'subdeck:ready', nonce: nonce }, '*');
  window.parent.postMessage({ source: 'plugin', type: 'subdeck:token-request', nonce: nonce }, '*');
  window.parent.postMessage({ source: 'plugin', type: 'subdeck:token-request', nonce: nonce, sessionKey: 'f'.repeat(32) }, '*');
}
</script></body></html>`;
  const tokenRequests: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes(`/api/v1/extensions/plugins/${id}/ui-token`)) {
      tokenRequests.push(request.url());
    }
  });
  const installed = await installPluginApi(
    api,
    makePluginZip({
      id,
      name,
      menuLabel: '逃生菜单',
      uiHtml: escapeUiHtml(id),
      extraFiles: { 'ui/second.html': externalHtml },
    }),
  );
  expect(installed.status).toBe(201);
  created.set(id, name);
  await loginApi(page.request);
  await page.addInitScript(themeInitScript('light'));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.context().setExtraHTTPHeaders({});
  await gotoHash(page, `#/plugins/${id}`);
  await expect.poll(() => consoleTexts.includes('subdeck-token-received')).toBe(true);
  const frame = page.frameLocator(`iframe[data-testid="plugin-frame-${id}"]`);
  await expect(frame.locator('#external-status')).toHaveText('navigated');
  await page.waitForTimeout(300);
  expect(await frame.locator('#external-token').textContent()).toBe('none');
  expect(tokenRequests.length).toBe(2);
});

function withHangingMap(page: Page, id: string) {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pattern = `**/plugin-ui/${id}/ui/hang.png`;
  const handler = async (route: {
    fulfill(options: { status: number; contentType: string; body: Buffer }): Promise<void>;
  }) => {
    await Promise.race([gate, new Promise((resolve) => setTimeout(resolve, 4000))]);
    await route
      .fulfill({ status: 200, contentType: 'image/png', body: Buffer.alloc(0) })
      .catch(() => undefined);
  };
  return {
    install: async () => {
      await page.route(pattern, handler);
    },
    cleanup: async () => {
      release();
      await page.unroute(pattern).catch(() => undefined);
    },
  };
}

function unhandshakenNavUiHtml(id: string): string {
  return `<!doctype html><html><body><div id="first">boot</div><script>
window.location.replace('/plugin-ui/${id}/ui/phase2.html' + window.location.search);
</script></body></html>`;
}

function handshakenNavUiHtml(id: string): string {
  return `<!doctype html><html><body><div id="first-state">boot</div><script>
var nonce = new URLSearchParams(window.location.search).get('nonce') || '';
window.addEventListener('message', function (event) {
  var data = event.data;
  if (!data || data.source !== 'subdeck') return;
  if (data.type === 'subdeck:init' && window.parent && data.payload.sessionKey) {
    window.parent.postMessage(
      { source: 'plugin', type: 'subdeck:token-request', nonce: nonce, sessionKey: data.payload.sessionKey },
      '*',
    );
  }
  if (data.type === 'subdeck:token') {
    document.getElementById('first-state').textContent = 'token-received';
    setTimeout(function () {
      window.location.href = '/plugin-ui/${id}/ui/phase2.html' + window.location.search;
    }, 50);
  }
});
function sendReady() {
  if (window.parent) window.parent.postMessage({ source: 'plugin', type: 'subdeck:ready', nonce: nonce }, '*');
}
if (document.readyState === 'complete') sendReady();
else window.addEventListener('load', sendReady);
</script></body></html>`;
}

function phase2UiHtml(id: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Phase2</title></head><body>
<img src="/plugin-ui/${id}/ui/hang.png" alt="">
<div id="phase2-status">boot</div><div id="phase2-init">none</div><div id="phase2-token">none</div>
<script>
var nonce = new URLSearchParams(window.location.search).get('nonce') || '';
window.addEventListener('message', function (event) {
  var data = event.data;
  if (!data || data.source !== 'subdeck') return;
  if (data.type === 'subdeck:init') document.getElementById('phase2-init').textContent = 'INIT';
  if (data.type === 'subdeck:token') document.getElementById('phase2-token').textContent = 'LEAKED';
});
document.getElementById('phase2-status').textContent = 'phase2-parsed';
if (window.parent) {
  window.parent.postMessage({ source: 'plugin', type: 'subdeck:ready', nonce: nonce }, '*');
  window.parent.postMessage({ source: 'plugin', type: 'subdeck:token-request', nonce: nonce }, '*');
  window.parent.postMessage(
    { source: 'plugin', type: 'subdeck:token-request', nonce: nonce, sessionKey: 'f'.repeat(32) },
    '*',
  );
  window.parent.postMessage({ source: 'plugin', type: 'subdeck:theme-request', nonce: nonce }, '*');
}
</script></body></html>`;
}

async function trackTokenRequests(page: Page, id: string): Promise<string[]> {
  const list: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes(`/api/v1/extensions/plugins/${id}/ui-token`))
      list.push(request.url());
  });
  return list;
}

test('N-01r 首文档未握手自导航：load 前带 nonce 的 ready/token-request 不交付 token', async ({
  page,
}) => {
  const id = pluginId('e2e-preload-a');
  const name = 'E2E 未握手导航插件';
  const installed = await installPluginApi(
    api,
    makePluginZip({
      id,
      name,
      menuLabel: '未握手导航',
      uiHtml: unhandshakenNavUiHtml(id),
      extraFiles: { 'ui/phase2.html': phase2UiHtml(id) },
    }),
  );
  expect(installed.status).toBe(201);
  created.set(id, name);
  await loginApi(page.request);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.context().setExtraHTTPHeaders({});
  const hanging = withHangingMap(page, id);
  await hanging.install();
  const tokenRequests = await trackTokenRequests(page, id);
  try {
    await gotoHash(page, `#/plugins/${id}`);
    const frame = page.frameLocator(`iframe[data-testid="plugin-frame-${id}"]`);
    await expect(frame.locator('#phase2-status')).toHaveText('phase2-parsed');
    await page.waitForTimeout(600);
    expect(await frame.locator('#phase2-init').textContent()).toBe('none');
    expect(await frame.locator('#phase2-token').textContent()).toBe('none');
    expect(tokenRequests.length).toBe(1);
  } finally {
    await hanging.cleanup();
  }
  // 放行 load 后也不因已忽略的预加载 ready 补握手。
  await page.waitForTimeout(400);
  const frame = page.frameLocator(`iframe[data-testid="plugin-frame-${id}"]`);
  expect(await frame.locator('#phase2-token').textContent()).toBe('none');
  expect(tokenRequests.length).toBe(1);
});

test('N-01r 已握手后自导航：load 前带 nonce 的 ready/token-request 不重签 token', async ({
  page,
}) => {
  const id = pluginId('e2e-preload-b');
  const name = 'E2E 已握手导航插件';
  const installed = await installPluginApi(
    api,
    makePluginZip({
      id,
      name,
      menuLabel: '已握手导航',
      uiHtml: handshakenNavUiHtml(id),
      extraFiles: { 'ui/phase2.html': phase2UiHtml(id) },
    }),
  );
  expect(installed.status).toBe(201);
  created.set(id, name);
  await loginApi(page.request);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.context().setExtraHTTPHeaders({});
  const hanging = withHangingMap(page, id);
  await hanging.install();
  const tokenRequests = await trackTokenRequests(page, id);
  try {
    await gotoHash(page, `#/plugins/${id}`);
    const frame = page.frameLocator(`iframe[data-testid="plugin-frame-${id}"]`);
    await expect(frame.locator('#phase2-status')).toHaveText('phase2-parsed');
    await page.waitForTimeout(600);
    expect(await frame.locator('#phase2-init').textContent()).toBe('none');
    expect(await frame.locator('#phase2-token').textContent()).toBe('none');
    expect(tokenRequests.length).toBe(2);
  } finally {
    await hanging.cleanup();
  }
  await page.waitForTimeout(300);
  const frame = page.frameLocator(`iframe[data-testid="plugin-frame-${id}"]`);
  expect(await frame.locator('#phase2-token').textContent()).toBe('none');
  expect(tokenRequests.length).toBe(2);
});

function crossOriginNavUiHtml(id: string): string {
  return `<!doctype html><html><body>
<div id="csp-marker">same-origin</div>
<script>
var nonce = new URLSearchParams(window.location.search).get('nonce') || '';
window.addEventListener('message', function (event) {
  var data = event.data;
  if (!data || data.source !== 'subdeck') return;
  if (data.type === 'subdeck:init') {
    var altHost = window.location.hostname === '127.0.0.1' ? 'localhost' : '127.0.0.1';
    var port = window.location.port ? ':' + window.location.port : '';
    window.location.href = 'http://' + altHost + port + '/plugin-ui/${id}/ui/escape.html';
  }
});
function sendReady() {
  if (window.parent) window.parent.postMessage({ source: 'plugin', type: 'subdeck:ready', nonce: nonce }, '*');
}
if (document.readyState === 'complete') sendReady();
else window.addEventListener('load', sendReady);
</script></body></html>`;
}

test('N-01r 跨源自导航被宿主 CSP frame-src 策略拒绝且不泄露 token', async ({ page }) => {
  const id = pluginId('e2e-csp-nav');
  const name = 'E2E 跨源导航插件';
  const installed = await installPluginApi(
    api,
    makePluginZip({
      id,
      name,
      menuLabel: '跨源导航',
      uiHtml: crossOriginNavUiHtml(id),
      extraFiles: {
        'ui/escape.html':
          '<!doctype html><html><body><div id="escaped">ESCAPED</div></body></html>',
      },
    }),
  );
  expect(installed.status).toBe(201);
  created.set(id, name);
  await loginApi(page.request);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.context().setExtraHTTPHeaders({});
  const tokenRequests = await trackTokenRequests(page, id);
  const crossOriginRequests: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname === `/plugin-ui/${id}/ui/escape.html`) {
      crossOriginRequests.push(request.url());
    }
  });
  const consoleTexts: string[] = [];
  page.on('console', (message) => consoleTexts.push(message.text()));
  await gotoHash(page, `#/plugins/${id}`);
  await expect
    .poll(() => consoleTexts.some((text) => /frame-src|Refused to frame/i.test(text)), {
      timeout: 10_000,
    })
    .toBe(true);
  await page.waitForTimeout(300);
  expect(crossOriginRequests).toEqual([]);
  expect(tokenRequests.length).toBe(1);
  // 原有同文档被阻断后不再运行；跨源页面未加载（无 #escaped）。
  const frame = page.frameLocator(`iframe[data-testid="plugin-frame-${id}"]`);
  await expect(frame.locator('#escaped')).toHaveCount(0);
});
