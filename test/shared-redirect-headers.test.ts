import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CROSS_ORIGIN_SAFE_HEADERS,
  buildRedirectRequest,
  isFollowableRedirect,
  isSameOrigin,
  redirectOrigin,
  rewriteRedirectMethod,
  stripCrossOriginHeaders,
  toHeaderObject,
} from '../src/shared/redirect-headers.js';

/*
 * SEC P2-7：重定向跨源判定 / 头剥离 / 方法改写纯函数（AC-02 纯函数矩阵）。
 * 只用假值；断言失败信息只打印头名。
 */

const SYSTEM = Object.freeze({
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
  'mcp-protocol-version': '2025-06-18',
});

// 系统默认头 + 凭据 + 用户自定义头（含与白名单同名、大小写不同的键）。
function credentialHeaders() {
  return {
    ...SYSTEM,
    'mcp-session-id': 'fake-sess-A',
    'last-event-id': 'ev-1',
    Authorization: 'Bearer fake-ac02',
    Cookie: 'sid=fake',
    'Proxy-Authorization': 'Basic fake',
    'x-test-key': 'fake-key',
    'X-Forwarded-For': '192.0.2.1',
    Accept: 'fake/custom',
    'User-Agent': 'fake-ua',
  };
}

const SENSITIVE = [
  'authorization',
  'proxy-authorization',
  'cookie',
  'mcp-session-id',
  'last-event-id',
  'x-test-key',
  'x-forwarded-for',
];

function lowerKeys(headers: Record<string, string>) {
  return Object.keys(headers).map((key) => key.toLowerCase());
}

function assertNoSensitive(headers: Record<string, string>, label: string) {
  const leaked = lowerKeys(headers).filter(
    (key) => SENSITIVE.includes(key) || !CROSS_ORIGIN_SAFE_HEADERS.includes(key),
  );
  assert.deepEqual(leaked, [], `${label} 跨源后不应保留：${leaked.join(',')}`);
  for (const [key, value] of Object.entries(headers)) {
    assert.ok(!String(value).includes('fake'), `${label} 跨源后 ${key} 不应带用户值`);
  }
}

const ORIGINS = {
  same: ['http://a.example:8080/mcp', 'http://a.example:8080/mcp2'],
  host: ['http://a.example/mcp', 'http://b.example/mcp'],
  port: ['http://h.example:8080/mcp', 'http://h.example:8081/mcp'],
  scheme: ['http://h.example/mcp', 'https://h.example/mcp'],
};
const STATUSES = [301, 302, 303, 307, 308];
const METHODS = ['GET', 'POST'];

for (const [relation, [fromUrl, toUrl]] of Object.entries(ORIGINS)) {
  for (const status of STATUSES) {
    for (const method of METHODS) {
      const cross = relation !== 'same';
      test(`矩阵 ${cross ? '跨源' : '同源'}(${relation}) × ${status} × ${method}`, () => {
        const headers = credentialHeaders();
        const snapshot = structuredClone(headers);
        const body =
          method === 'POST' ? '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' : undefined;
        const next = buildRedirectRequest({
          status,
          fromUrl,
          toUrl,
          method,
          headers,
          body,
          safeDefaults: SYSTEM,
        });
        assert.deepEqual(headers, snapshot, '入参不得被修改');
        assert.equal(next.crossOrigin, cross);
        const toGet = method === 'POST' && status !== 307 && status !== 308;
        assert.equal(next.method, toGet ? 'GET' : method);
        assert.equal(next.body, toGet ? undefined : body);
        const keys = lowerKeys(next.headers);
        if (toGet) {
          assert.ok(!keys.includes('content-type'), '改为 GET 后不应保留 content-type');
        }
        if (cross) {
          assertNoSensitive(next.headers, relation);
          assert.equal(next.headers.accept, SYSTEM.accept);
          assert.equal(next.headers['mcp-protocol-version'], SYSTEM['mcp-protocol-version']);
          assert.equal(
            next.headers['content-type'],
            next.body === undefined ? undefined : SYSTEM['content-type'],
          );
        } else {
          const expected: Record<string, string | undefined> = { ...credentialHeaders() };
          if (toGet) delete expected['content-type'];
          assert.deepEqual(next.headers, expected, '同源保留全部原头');
        }
      });
    }
  }
}

test('跨源判定：默认端口归一化、ws/wss 映射、不透明 origin 与非法 URL', () => {
  assert.equal(isSameOrigin('https://h.example:443/a', 'https://h.example/b'), true);
  assert.equal(isSameOrigin('http://h.example:80/a', 'http://h.example/b'), true);
  assert.equal(isSameOrigin('ws://h.example/a', 'http://h.example/b'), true);
  assert.equal(isSameOrigin('wss://h.example/a', 'https://h.example/b'), true);
  assert.equal(isSameOrigin('wss://h.example/a', 'http://h.example/b'), false);
  assert.equal(isSameOrigin('http://h.example/a', 'https://h.example/a'), false);
  assert.equal(isSameOrigin('foo://x/a', 'foo://x/a'), false, '不透明 origin 视为跨源');
  assert.equal(isSameOrigin('data:text/plain,a', 'data:text/plain,a'), false);
  assert.equal(isSameOrigin('not a url', 'not a url'), false, '无法解析视为跨源');
  assert.equal(isSameOrigin('http://H.Example/a', 'http://h.example/b'), true);
  assert.equal(
    isSameOrigin('http://a.example.com./x', 'http://a.example.com/x'),
    false,
    '尾点按不同源处理',
  );
  assert.equal(redirectOrigin(new URL('wss://h.example:443/x')), 'https://h.example');
  assert.equal(redirectOrigin('::bad'), null);
});

test('只跟随 301/302/303/307/308', () => {
  for (const status of STATUSES) assert.equal(isFollowableRedirect(status), true);
  for (const status of [200, 300, 304, 305, 306, 309, 400]) {
    assert.equal(isFollowableRedirect(status), false, `${status} 不应跟随`);
  }
});

test('方法改写：303 非 GET/HEAD → GET；301/302 只改 POST；307/308 不变', () => {
  assert.deepEqual(rewriteRedirectMethod(303, 'PUT'), { method: 'GET', dropBody: true });
  assert.deepEqual(rewriteRedirectMethod(303, 'HEAD'), { method: 'HEAD', dropBody: false });
  assert.deepEqual(rewriteRedirectMethod(301, 'PUT'), { method: 'PUT', dropBody: false });
  assert.deepEqual(rewriteRedirectMethod(302, 'post'), { method: 'GET', dropBody: true });
  assert.deepEqual(rewriteRedirectMethod(307, 'POST'), { method: 'POST', dropBody: false });
  assert.deepEqual(rewriteRedirectMethod(308, 'POST'), { method: 'POST', dropBody: false });
});

test('改为 GET 时删除全部请求体相关头（含用户自定义 Content-Length）', () => {
  const next = buildRedirectRequest({
    status: 302,
    fromUrl: 'http://a.example/x',
    toUrl: 'http://a.example/y',
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'Content-Length': '12',
      'Content-Encoding': 'gzip',
      'content-language': 'zh',
      'Content-Location': '/x',
      authorization: 'Bearer fake',
    },
    body: '{}',
    safeDefaults: SYSTEM,
  });
  assert.deepEqual(next.headers, { authorization: 'Bearer fake' });
});

test('头名大小写不敏感：跨源去掉大小写混合的凭据头', () => {
  const out = stripCrossOriginHeaders('http://a.example/', 'http://b.example/', {
    AUTHORIZATION: 'Bearer fake',
    'Mcp-Session-Id': 'fake',
    'Last-Event-ID': 'fake',
    COOKIE: 'fake',
    'Proxy-Authorization': 'fake',
    'x-anything': 'fake',
  });
  assert.deepEqual(out, {});
});

test('last-event-id：跨源去掉，同源保留', () => {
  const headers = { accept: 'text/event-stream', 'last-event-id': 'ev-1' };
  assert.deepEqual(
    stripCrossOriginHeaders('http://a.example/', 'http://b.example/', headers, {
      accept: 'text/event-stream',
    }),
    { accept: 'text/event-stream' },
  );
  assert.deepEqual(
    stripCrossOriginHeaders('http://a.example/x', 'http://a.example/y', headers),
    headers,
  );
});

test('自定义头与白名单同名：跨源后只取系统默认值', () => {
  const out = stripCrossOriginHeaders(
    'http://a.example/',
    'http://b.example/',
    { Accept: 'fake/custom', 'User-Agent': 'fake-ua', 'Content-Type': 'fake/x' },
    { accept: 'application/json', 'content-type': 'application/json' },
  );
  assert.deepEqual(out, { accept: 'application/json', 'content-type': 'application/json' });
});

test('剥离后不恢复：A→B→A 链路回到 A 仍无凭据', () => {
  let headers: Record<string, string> = credentialHeaders();
  let current = 'http://a.example/start';
  for (const nextUrl of ['http://b.example/1', 'http://a.example/2', 'http://a.example/3']) {
    const next = buildRedirectRequest({
      status: 307,
      fromUrl: current,
      toUrl: nextUrl,
      method: 'POST',
      headers,
      body: '{}',
      safeDefaults: SYSTEM,
    });
    assertNoSensitive(next.headers, nextUrl);
    headers = next.headers;
    current = nextUrl;
  }
});

test('三种入参形式（普通对象 / Headers / 数组）等价，且不修改入参', () => {
  const plain = { authorization: 'Bearer fake', 'x-test-key': 'fake', accept: 'a/b' };
  const asHeaders = new Headers(plain);
  const asArray = Object.entries(plain);
  const arraySnapshot = structuredClone(asArray);
  for (const input of [plain, asHeaders, asArray]) {
    assert.deepEqual(toHeaderObject(input), plain);
    assert.deepEqual(
      stripCrossOriginHeaders('http://a.example/', 'http://a.example/z', input),
      plain,
    );
    assert.deepEqual(stripCrossOriginHeaders('http://a.example/', 'http://b.example/', input), {});
  }
  assert.deepEqual(asArray, arraySnapshot);
  assert.deepEqual(toHeaderObject(undefined), {});
});
