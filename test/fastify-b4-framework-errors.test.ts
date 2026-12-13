/*
 * B4 安审打回 C1/C3/C6：外部冻结面的框架级错误与兜底出口。
 *
 * - 路由匹配前的非法百分号/超长参数不得被改写成 3.0 JSON；
 *   按严格前缀/逐方法返回旧协议响应（status HTML、report JSON、agent 文本），
 *   旧 /i、/status-page、/deck 前缀不再识别，走通用 400/404，并带全局安全头。
 * - 状态页 URL 解析兜底也必须经过同一包装层（CSP/frame/permissions/requestId）。
 * - 外部路由未预期异常保持纯文本 500（不 JSON）。
 */
import assert from 'node:assert/strict';
import type http from 'node:http';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { closeB4, createB4App } from './helpers/b4-app.ts';
import { seedStatusPage } from './helpers/b4-fixtures.ts';
import { rawRequest } from './helpers/b4-raw-http.ts';
import { handleStatusPage } from '../src/http/fastify/routes/b4-external-routes.js';

const CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
const LONG = 'a'.repeat(5000);
const FIXTURE_SLUG = `sp-${'cd'.repeat(16)}`;

type RawResponse = {
  status: number;
  headers: http.IncomingHttpHeaders;
  raw: Buffer;
  text: string;
};
type RawRequestOptions = {
  method?: string;
  path?: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
  timeoutMs?: number;
};

function assertGlobalHeaders(response: RawResponse): void {
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
  assert.equal(response.headers['referrer-policy'], 'no-referrer');
  assert.equal(response.headers['x-frame-options'], 'DENY');
  assert.ok(response.headers['permissions-policy']);
  assert.ok(response.headers['x-request-id']);
}

function assertPlain404(response: RawResponse): void {
  assert.equal(response.status, 404);
  assert.equal(response.headers['content-type'], 'text/plain; charset=utf-8');
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.text, 'Not Found');
  assertGlobalHeaders(response);
}

function assertOldJson404(response: RawResponse): void {
  assert.equal(response.status, 404);
  assert.equal(response.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.text, JSON.stringify({ error: { message: '接口不存在' } }));
  assertGlobalHeaders(response);
}

function assertGeneric400(response: RawResponse): void {
  assert.equal(response.status, 400);
  assert.equal(response.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(JSON.parse(response.text).error.code, 'invalid_query');
  assert.equal(response.text.includes('页面不存在'), false);
  assertGlobalHeaders(response);
}

function assertHtml404(response: RawResponse, expectedBody?: Buffer): void {
  assert.equal(response.status, 404);
  assert.equal(response.headers['content-type'], 'text/html; charset=utf-8');
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.headers['content-security-policy'], CSP);
  assert.equal(response.headers['x-robots-tag'], 'noindex, nofollow');
  assert.equal(response.headers['content-length'], String(response.raw.length));
  assertGlobalHeaders(response);
  assert.ok(response.text.includes('页面不存在'));
  if (expectedBody) assert.deepEqual(response.raw, expectedBody);
}

// 批次 10j：B4 上下文默认生成 secret.key；缺失即失败（与直接解引用等价的显式守卫）。
function requireKey(context: Awaited<ReturnType<typeof createB4App>>): Buffer {
  assert.ok(context.key, 'secret.key 未生成');
  return context.key;
}

async function setup(t: TestContext, extra: Record<string, unknown> = {}) {
  const context = await createB4App(extra);
  t.after(() => closeB4(context));
  seedStatusPage(context.db, requireKey(context), {
    enabled: true,
    tokenRequired: false,
    slug: FIXTURE_SLUG,
  });
  const port = Number(new URL(await context.listen()).port);
  return { context, port };
}

test('非法百分号：status 404 HTML、旧 /i 与 /deck 走通用 400、report 404 JSON、agent 文本', async (t) => {
  const { port } = await setup(t);
  const baseline = await rawRequest(port, { path: `/status/${FIXTURE_SLUG}-unknown` });
  assertHtml404(baseline);

  const status = await rawRequest(port, { path: '/status/%zz' });
  assertHtml404(status, baseline.raw);
  const statusHead = await rawRequest(port, { method: 'HEAD', path: '/status/%zz' });
  assert.equal(statusHead.status, 404);
  assert.equal(statusHead.raw.length, 0);
  assert.equal(statusHead.headers['content-type'], 'text/html; charset=utf-8');
  assert.equal(statusHead.headers['content-security-policy'], CSP);
  assert.equal(statusHead.headers['content-length'], status.headers['content-length']);
  assertGlobalHeaders(statusHead);

  // 4.1 起旧前缀不再属于外部面：框架级非法 URL 失败走通用 400 JSON。
  assertGeneric400(await rawRequest(port, { path: '/deck/status/%zz' }));
  assertGeneric400(await rawRequest(port, { path: '/i/%zz' }));
  assertGeneric400(
    await rawRequest(port, { method: 'POST', path: '/deck/i/%zz', body: 'x' } as RawRequestOptions),
  );

  // 合法旧路径：不再有 405/渲染，统一 404 纯文本且不消耗短链。
  assertPlain404(await rawRequest(port, { path: '/i/unknown' }));
  const iHead = await rawRequest(port, { method: 'HEAD', path: '/i/unknown' });
  assert.equal(iHead.status, 404);
  assert.equal(iHead.raw.length, 0);
  const iPost = await rawRequest(port, {
    method: 'POST',
    path: '/i/unknown',
    body: 'x',
  } as RawRequestOptions);
  assert.equal(iPost.status, 404);
  assert.equal(iPost.headers.allow, undefined);

  assertOldJson404(await rawRequest(port, { method: 'POST', path: '/api/v1/host/report/%zz' }));
  assertOldJson404(await rawRequest(port, { method: 'GET', path: '/api/v1/host/report/%zz' }));
  assertGeneric400(
    await rawRequest(port, { method: 'POST', path: '/deck/api/v1/host/report/%zz' }),
  );

  assertPlain404(await rawRequest(port, { path: '/api/v1/host/agent/%zz' }));
  assertPlain404(await rawRequest(port, { path: '/api/v1/host/agent/3.0.0/%zz' }));
  assertOldJson404(
    await rawRequest(port, { method: 'POST', path: '/api/v1/host/agent/3.0.0/%zz' }),
  );
});

test('超长路径参数：外部面 404 协议原生响应，内部 /api/v1 仍是 414 统一错误', async (t) => {
  const { port } = await setup(t);
  assertHtml404(await rawRequest(port, { path: `/status/${LONG}` }));
  assertPlain404(await rawRequest(port, { path: `/i/${LONG}` }));
  assertOldJson404(await rawRequest(port, { method: 'GET', path: `/api/v1/host/report/${LONG}` }));
  assertPlain404(await rawRequest(port, { path: `/api/v1/host/agent/${LONG}/linux-amd64` }));

  const internalBad = await rawRequest(port, { path: '/api/v1/hosts/%zz' });
  assert.equal(internalBad.status, 400);
  assert.equal(internalBad.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(JSON.parse(internalBad.text).error.code, 'invalid_query');

  const internalLong = await rawRequest(port, { path: `/api/v1/hosts/${LONG}` });
  assert.equal(internalLong.status, 414);
  assert.equal(JSON.parse(internalLong.text).error.code, 'uri_too_long');

  // 近似前缀（reportx/xxx）不得被外部面放行；仍是内部框架错误出口。
  const nearPrefix = await rawRequest(port, { path: '/api/v1/host/reportx/%zz' });
  assert.equal(nearPrefix.status, 400);
  assert.equal(nearPrefix.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(JSON.parse(nearPrefix.text).error.code, 'invalid_query');
  assert.equal(nearPrefix.text.includes('页面不存在'), false);
});

test('状态页 URL 解析兜底也带全局安全头（C3）', async () => {
  const captured: { status: number; headers: Record<string, string>; body: Buffer | null } = {
    status: 0,
    headers: {},
    body: null,
  };
  const reply = {
    raw: {
      headersSent: false,
      writeHead(status: number, headers: Record<string, string>) {
        captured.status = status;
        captured.headers = headers;
      },
      end(body: string | Buffer) {
        captured.body = body === undefined ? Buffer.alloc(0) : Buffer.from(body);
      },
    },
  };
  const request = {
    id: 'fallback-request-id',
    method: 'GET',
    raw: { url: 'http://[', method: 'GET', headers: {}, socket: {} },
  };
  let rendererCalled = false;
  await (
    handleStatusPage as (
      request: Parameters<typeof handleStatusPage>[0],
      reply: Parameters<typeof handleStatusPage>[1],
      b4: Partial<Parameters<typeof handleStatusPage>[2]>,
    ) => Promise<unknown>
  )(request, reply as Parameters<typeof handleStatusPage>[1], {
    statusPageRenderer: async () => {
      rendererCalled = true;
    },
  });
  assert.equal(rendererCalled, false);
  assert.equal(captured.status, 404);
  assert.equal(captured.headers['Content-Type'], 'text/html; charset=utf-8');
  assert.equal(captured.headers['Content-Security-Policy'], CSP);
  assert.equal(captured.headers['X-Frame-Options'], 'DENY');
  assert.equal(captured.headers['Referrer-Policy'], 'no-referrer');
  assert.equal(captured.headers['X-Content-Type-Options'], 'nosniff');
  assert.equal(captured.headers['X-Robots-Tag'], 'noindex, nofollow');
  assert.equal(captured.headers['x-request-id'], 'fallback-request-id');
  assert.equal(captured.headers['Cache-Control'], 'no-store');
  assert.ok(captured.headers['Permissions-Policy']);
  assert.ok(captured.body, '缺少兜底响应正文');
  assert.equal(String(captured.headers['Content-Length']), String(captured.body.length));
  assert.ok(captured.body.toString('utf8').includes('页面不存在'));
});

test('外部路由未预期异常：纯文本 500 + 安全头，不返回 3.0 JSON（C6）', async (t) => {
  let calls = 0;
  const context = await createB4App({
    b4Clock: () => {
      calls += 1;
      throw new Error('clock down');
    },
  });
  t.after(() => closeB4(context));
  seedStatusPage(context.db, requireKey(context), {
    enabled: true,
    tokenRequired: false,
    slug: FIXTURE_SLUG,
  });
  const port = Number(new URL(await context.listen()).port);
  const response = await rawRequest(port, { path: `/status/${FIXTURE_SLUG}` });
  assert.ok(calls > 0, '应触发注入时钟异常');
  assert.equal(response.status, 500);
  assert.equal(response.headers['content-type'], 'text/plain; charset=utf-8');
  assert.equal(response.text, 'Internal Server Error');
  assert.equal(response.headers['cache-control'], 'no-store');
  assertGlobalHeaders(response);
  assert.equal(response.text.includes('"error"'), false);
  const health = await rawRequest(port, { path: '/health' });
  assert.equal(health.status, 200);
});
