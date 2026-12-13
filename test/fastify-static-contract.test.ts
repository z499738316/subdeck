import assert from 'node:assert/strict';
import test from 'node:test';
import { buildApp } from '../src/composition/fastify-app.js';
import { createStaticFixture, OUTSIDE_SENTINEL } from './helpers/static-fixture.ts';
import { createStubAuthService } from './helpers/fastify-test-app.ts';
import { VERSION } from '../src/infra/config.js';

type InjectOptions = { method: string; url: string };
type InjectResult = { statusCode: number; payload: string; headers: Record<string, string> };
type InjectedApp = Awaited<ReturnType<typeof buildApp>> & {
  inject: (options: InjectOptions) => Promise<InjectResult>;
};
type BuildAppSeam = (options: object) => Promise<InjectedApp>;

/*
 * AC-04 自写静态层契约：200/404/HEAD、CSP、缓存、MIME、路径穿越/编码绕过、
 * /agent/** 排除、无目录列表、API 不被静态层吞掉。
 */
const fixture = createStaticFixture();
const app = await (buildApp as BuildAppSeam)({
  staticRoot: fixture.root,
  authService: createStubAuthService(),
});

test.after(async () => {
  await app.close?.();
  fixture.cleanup();
});

function get(url: string, method = 'GET') {
  return app.inject({ method, url });
}

test('存在文件：200、Content-Type/Length 正确、HTML 带 CSP', async () => {
  const res = await get('/');
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-type'], 'text/html; charset=utf-8');
  assert.equal(res.headers['content-length'], String(Buffer.byteLength(fixture.indexHtml)));
  assert.equal(res.payload, fixture.indexHtml);
  assert.equal(res.headers['cache-control'], 'no-cache');
  const csp = res.headers['content-security-policy'] || '';
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.doesNotMatch(csp, /unsafe-eval/);
});

test('JS/CSS：MIME 正确、no-cache、不带 CSP', async () => {
  for (const [url, type] of [
    ['/assets/app.js', 'application/javascript; charset=utf-8'],
    ['/assets/app.css', 'text/css; charset=utf-8'],
  ]) {
    const res = await get(url);
    assert.equal(res.statusCode, 200, url);
    assert.equal(res.headers['content-type'], type, url);
    assert.equal(res.headers['cache-control'], 'no-cache', url);
    assert.equal(res.headers['content-security-policy'], undefined, url);
    assert.equal(res.headers['content-length'], String(Buffer.byteLength(res.payload)), url);
  }
});

test('其他静态资源：MIME 正确、public max-age=300', async () => {
  for (const [url, type] of [
    ['/favicon.svg', 'image/svg+xml'],
    ['/data.bin', 'application/octet-stream'],
  ]) {
    const res = await get(url);
    assert.equal(res.statusCode, 200, url);
    assert.equal(res.headers['content-type'], type, url);
    assert.equal(res.headers['cache-control'], 'public, max-age=300', url);
  }
});

test('HEAD 与 GET 同头、body 为空', async () => {
  for (const url of ['/', '/assets/app.js']) {
    const getRes = await get(url);
    const headRes = await get(url, 'HEAD');
    assert.equal(headRes.statusCode, getRes.statusCode, url);
    assert.equal(headRes.payload, '', url);
    for (const header of [
      'content-type',
      'content-length',
      'cache-control',
      'content-security-policy',
    ]) {
      assert.equal(headRes.headers[header], getRes.headers[header], `${url} ${header}`);
    }
  }
});

test('缺失文件/目录 404 且无目录列表（@fastify/static 默认）', async () => {
  const missing = await get('/missing.js');
  assert.equal(missing.statusCode, 404, '/missing.js');
  assert.doesNotMatch(missing.payload, /app\.js|app\.css|index\.html/, '/missing.js');
  for (const url of ['/assets', '/assets/']) {
    const res = await get(url);
    assert.ok([403, 404].includes(res.statusCode), `${url} status=${res.statusCode}`);
    assert.doesNotMatch(res.payload, /app\.js|app\.css|index\.html/, url);
  }
});

test('路径穿越与非法编码：不返回文件内容', async () => {
  const attacks = [
    '/../secret.txt',
    '/%2e%2e/%2e%2e/secret.txt',
    '/assets/..%2f..%2fsecret.txt',
    '/%2e%2e%2fpackage.json',
    '/..%5csecret.txt',
    '/%00',
    '/%E0%A4%A',
  ];
  for (const url of attacks) {
    const res = await get(url);
    assert.notEqual(res.statusCode, 200, url);
    assert.ok(!res.payload.includes(OUTSIDE_SENTINEL), `${url} 泄漏根外文件`);
  }
});

test('重复斜杠/编码的 /agent/** 与大小写变体一律 404', async () => {
  const attacks = [
    '//agent/linux-amd64',
    '/.//agent/linux-amd64',
    '/%61gent/linux-amd64',
    '/agent%2f..%2fpackage.json',
    '/AGENT/linux-amd64',
    '/agent/linux-amd64.sig',
    '/agent/install.sh',
  ];
  for (const url of attacks) {
    const res = await get(url);
    assert.ok([403, 404].includes(res.statusCode), `${url} status=${res.statusCode}`);
    assert.ok(!res.payload.includes('B0-AGENT-ARTIFACT'), `${url} 暴露采集器产物`);
    assert.ok(!res.payload.includes('B0-AGENT-SIGNATURE'), `${url} 暴露签名`);
  }
});

test('/agent、/agent/ 即使夹具内存在该文件也不公开', async () => {
  for (const url of ['/agent', '/agent/']) {
    const res = await get(url);
    assert.equal(res.statusCode, 404, url);
    assert.equal(res.payload, 'Not Found', url);
  }
});

test('符号链接：@fastify/static 默认行为下不泄露根外哨兵', async () => {
  const res = await get('/link.txt');
  assert.ok([200, 403, 404].includes(res.statusCode));
  assert.ok(!res.payload.includes(OUTSIDE_SENTINEL));
});

test('非 GET/HEAD 静态路径 404；不把静态层做成 405', async () => {
  const res = await app.inject({ method: 'POST', url: '/assets/app.js' });
  assert.equal(res.statusCode, 404);
  assert.equal(res.payload, 'Not Found');
});

test('静态层不吞 /health、/api/v1/auth 与 API JSON 404', async () => {
  const health = await get('/health');
  assert.equal(health.statusCode, 200);
  assert.deepEqual(JSON.parse(health.payload), { status: 'ok', version: VERSION });
  const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login' });
  assert.equal(login.statusCode, 422);
  const missing = await get('/api/v1/nope');
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(missing.headers['cache-control'], 'no-store');
  assert.equal(JSON.parse(missing.payload).error.code, 'not_found');
});
