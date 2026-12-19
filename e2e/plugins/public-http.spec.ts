import {
  e2eApiContext,
  expect,
  test,
  type APIRequestContext,
  type Page,
} from '../helpers/playwright';
import { loginApi } from '../helpers/e2e-helpers';
import {
  installPluginApi,
  makePluginZip,
  pluginId,
  uninstallPluginApi,
} from '../helpers/plugin-package';

const PUBLIC_ENTRY = `
export async function activate() {}
export async function deactivate() {}
export async function handleHttp(request, response) {
  if (request.path === '/v1/ping') {
    return response.json(200, {
      ok: true,
      path: request.path,
      auth: request.headers.authorization || null,
      key: request.headers['x-api-key'] || null,
      cookie: request.headers.cookie || null,
      requestId: request.requestId,
    });
  }
  if (request.path === '/sse') {
    response.status(200);
    response.setHeader('content-type', 'text/event-stream');
    await response.write('data: first\\n\\n');
    await new Promise((resolve) => setTimeout(resolve, 250));
    await response.write('data: second\\n\\n');
    await response.end('data: [DONE]\\n\\n');
    return;
  }
  response.text(404, 'nf');
}
`;

let api: APIRequestContext;

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await e2eApiContext(playwright, baseURL);
  await loginApi(api);
});

test.afterAll(async () => {
  await api?.dispose();
});

function portOf(baseURL: string | undefined): string {
  return new URL(baseURL || 'http://127.0.0.1:18787').port;
}

async function installPublicPlugin(): Promise<{ id: string; baseURL: string }> {
  const id = pluginId('e2e-http');
  const zip = makePluginZip({
    id,
    name: 'E2E 公共路由插件',
    menuLabel: '公共路由',
    entry: PUBLIC_ENTRY,
    permissions: {
      network: [],
      allowPrivateNetwork: false,
      hostApi: ['log.write'],
      publicHttp: true,
    },
  });
  const installed = await installPluginApi(api, zip);
  expect(installed.status).toBe(201);
  return { id, baseURL: String(test.info().project.use.baseURL || 'http://127.0.0.1:18787') };
}

async function cleanupPlugin(id: string): Promise<void> {
  await uninstallPluginApi(api, id).catch(() => undefined);
}

test('AC-12 浏览器跨源预检与无凭据 CORS：Bearer/X-API-Key 可用、Expose 头、无 ACAC', async ({
  page,
  baseURL,
}) => {
  const { id } = await installPublicPlugin();
  try {
    const port = portOf(baseURL);
    const seen: Array<{ method: string; status: number; headers: Record<string, string> }> = [];
    page.on('response', (res) => {
      if (res.url().includes('/plugin-http/')) {
        seen.push({
          method: res.request().method(),
          status: res.status(),
          headers: res.headers(),
        });
      }
    });
    // e2e 代理隔离头不在公共路由 CORS 白名单内，跨源用例清空上下文默认头后再发起浏览器 fetch。
    await page.context().setExtraHTTPHeaders({});
    await page.goto(`http://localhost:${port}/health`);
    const result = await page.evaluate(
      async ({ url }) => {
        const response = await fetch(url, {
          method: 'POST',
          headers: {
            authorization: 'Bearer wbk_browser_fake',
            'x-api-key': 'wk_browser_key',
            'content-type': 'application/json',
          },
          body: '{}',
          credentials: 'omit',
        });
        const body = await response.json();
        return { status: response.status, body, requestId: response.headers.get('x-request-id') };
      },
      { url: `http://127.0.0.1:${port}/plugin-http/${id}/v1/ping` },
    );
    expect(result.status).toBe(200);
    expect(result.body.auth).toBe('Bearer wbk_browser_fake');
    expect(result.body.key).toBe('wk_browser_key');
    expect(result.requestId).toMatch(/^[0-9a-f-]{36}$/);
    const post = seen.find((item) => item.method === 'POST');
    expect(post?.status).toBe(200);
    expect(post?.headers['access-control-allow-origin']).toBe('*');
    expect(post?.headers['access-control-allow-credentials']).toBeUndefined();
    expect(post?.headers['access-control-expose-headers']).toContain('X-Request-Id');
    expect(post?.headers['vary']).toContain('Origin');
  } finally {
    await cleanupPlugin(id);
  }
});

async function sameOriginFetch(page: Page, url: string) {
  return page.evaluate(
    async ({ url }) => {
      const response = await fetch(url, {
        headers: { authorization: 'Bearer wbk_same_origin', 'x-api-key': 'wk_same' },
        credentials: 'include',
      });
      return {
        status: response.status,
        body: await response.json(),
        setCookie: response.headers.get('set-cookie'),
        nosniff: response.headers.get('x-content-type-options'),
        frame: response.headers.get('x-frame-options'),
        requestId: response.headers.get('x-request-id'),
      };
    },
    { url },
  );
}

async function patFetch(page: Page, url: string) {
  return page.evaluate(
    async ({ url }) => {
      const response = await fetch(url, {
        headers: { authorization: 'Bearer pat_' + 'a'.repeat(48) },
        credentials: 'include',
      });
      return {
        status: response.status,
        body: await response.json(),
        www: response.headers.get('www-authenticate'),
      };
    },
    { url },
  );
}

test('AC-03/AC-12 浏览器同源：Cookie 剥离、PAT 401、无 Set-Cookie 与固定安全头', async ({
  page,
  baseURL,
}) => {
  const { id } = await installPublicPlugin();
  try {
    const headerPromises: Array<Promise<Record<string, string>>> = [];
    page.on('response', (res) => {
      if (res.url().includes('/plugin-http/')) headerPromises.push(res.allHeaders());
    });
    await loginApi(page.request);
    await page.goto(`${baseURL}/health`);
    const url = `${baseURL}/plugin-http/${id}/v1/ping`;
    const ok = await sameOriginFetch(page, url);
    expect(ok.status).toBe(200);
    expect(ok.body.auth).toBe('Bearer wbk_same_origin');
    expect(ok.body.key).toBe('wk_same');
    expect(ok.body.cookie).toBeNull();
    expect(ok.setCookie).toBeNull();
    expect(ok.nosniff).toBe('nosniff');
    expect(ok.frame).toBe('DENY');
    expect(ok.requestId).toMatch(/^[0-9a-f-]{36}$/);
    const pat = await patFetch(page, url);
    expect(pat.status).toBe(401);
    expect(pat.body.error.code).toBe('invalid_credential');
    expect(pat.www).toBe('Bearer');
    const rawHeaders = await Promise.all(headerPromises);
    expect(rawHeaders.length).toBeGreaterThanOrEqual(2);
    for (const headers of rawHeaders) {
      expect(headers['set-cookie']).toBeUndefined();
      expect(headers['access-control-allow-credentials']).toBeUndefined();
    }
    const admin = await api.get('/api/v1/extensions/plugins');
    expect(admin.status()).toBe(200);
  } finally {
    await cleanupPlugin(id);
  }
});

test('AC-07/AC-12 真实浏览器 SSE 分块与禁用插件固定 404', async ({ page, baseURL }) => {
  const { id } = await installPublicPlugin();
  try {
    await loginApi(page.request);
    await page.goto(`${baseURL}/health`);
    const stream = await page.evaluate(
      async ({ url }) => {
        const started = performance.now();
        const response = await fetch(url);
        if (!response.body) return { status: response.status, error: 'no-body' };
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let text = '';
        let firstAt = -1;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (firstAt < 0) firstAt = performance.now() - started;
          text += decoder.decode(value, { stream: true });
        }
        return {
          status: response.status,
          contentType: response.headers.get('content-type'),
          text,
          firstAt,
          total: performance.now() - started,
        };
      },
      { url: `${baseURL}/plugin-http/${id}/sse` },
    );
    expect(stream.status).toBe(200);
    expect(stream.contentType).toContain('text/event-stream');
    expect(stream.firstAt).toBeLessThan(200);
    expect(stream.total - stream.firstAt).toBeGreaterThan(150);
    expect(stream.text).toContain('data: first');
    expect(stream.text).toContain('data: [DONE]');
    const disabled = await api.post(`/api/v1/extensions/plugins/${id}/actions/disable`, {
      data: {},
    });
    expect(disabled.status()).toBe(200);
    const notFound = await page.evaluate(
      async ({ url }) => {
        const response = await fetch(url);
        return {
          status: response.status,
          body: await response.json(),
          acao: response.headers.get('access-control-allow-origin'),
        };
      },
      { url: `${baseURL}/plugin-http/${id}/v1/ping` },
    );
    expect(notFound.status).toBe(404);
    expect(notFound.body.error.code).toBe('not_found');
    expect(notFound.acao).toBe('*');
  } finally {
    await cleanupPlugin(id);
  }
});
