// AC-04/05：通知 Webhook 重定向逐跳方法/body/头矩阵（本地 fake server，不连外网）。
// 301/302/303 → GET 且无 body；307/308 → 保持当前方法/body；跨源剥离鉴权/签名头且不恢复。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-webhook-redirect-method-'));
process.env.DATA_DIR = dataDir;

const {
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  deliverOnce,
  resetNotificationTimingForTest,
  waitForNotificationsIdle,
} = await import('../src/notifications.js');
const { db } = await import('../src/db.js');
const { startFakeServer } = await import('./helpers/fake-http-server.js');

test.after(async () => {
  resetNotificationTimingForTest();
  await waitForNotificationsIdle(2_000).catch(() => {});
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const BODY_HEADERS = [
  'content-type',
  'content-length',
  'content-encoding',
  'content-language',
  'content-location',
];
const SUCCESS = { ok: true, kind: '', status: 200, message: '' };

function payload(title) {
  return {
    eventType: 'source_sync_failed',
    objectName: 's36b-object',
    title,
    message: 's36b 通知正文',
  };
}

function webhookConfig(url, overrides = {}) {
  return { url, headerName: 'X-S36B-Auth', headerValue: 's36b-auth', ...overrides };
}

function assertNoBodyHeaders(entry, id) {
  for (const name of BODY_HEADERS) {
    assert.equal(entry.headers[name], undefined, `${id} 不发送 ${name}`);
  }
}

function assertNoAuthHeaders(entry, id) {
  assert.equal(entry.headers['x-s36b-auth'], undefined, `${id} 无自定义鉴权头`);
  assert.equal(entry.headers[TIMESTAMP_HEADER.toLowerCase()], undefined, `${id} 无时间戳`);
  assert.equal(entry.headers[SIGNATURE_HEADER.toLowerCase()], undefined, `${id} 无签名`);
}

function jsonOk(res) {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end('{}');
}

async function sameOriginFor(status, configOverrides) {
  const server = await startFakeServer((req, res, body, entry) => {
    if (entry.url === '/start') {
      res.writeHead(status, { location: '/final' });
      res.end();
      return;
    }
    jsonOk(res);
  });
  try {
    const result = await deliverOnce({
      channel: { type: 'webhook', config: webhookConfig(`${server.url}/start`, configOverrides) },
      payload: payload(`同源-${status}`),
    });
    assert.deepEqual(result, SUCCESS, `同源 ${status} 成功`);
    return server.requests;
  } finally {
    await server.close();
  }
}

async function crossOriginFor(status, configOverrides) {
  const target = await startFakeServer((req, res) => jsonOk(res));
  const source = await startFakeServer((req, res) => {
    res.writeHead(status, { location: `${target.url}/final` });
    res.end();
  });
  try {
    const result = await deliverOnce({
      channel: { type: 'webhook', config: webhookConfig(`${source.url}/start`, configOverrides) },
      payload: payload(`跨源-${status}`),
    });
    assert.deepEqual(result, SUCCESS, `跨源 ${status} 成功`);
    return { source: source.requests, target: target.requests };
  } finally {
    await source.close();
    await target.close();
  }
}

test('同源 301/302/303：第二跳 GET、空 body、无 body 头与签名，鉴权头保留', async () => {
  for (const status of [301, 302, 303]) {
    const requests = await sameOriginFor(status, { signingSecret: 's36b-signing-secret' });
    assert.equal(requests.length, 2, `${status} 两跳`);
    assert.equal(requests[0].method, 'POST', `${status} 首跳 POST`);
    assert.ok(requests[0].body.includes('"event":"source_sync_failed"'));
    const second = requests[1];
    assert.equal(second.method, 'GET', `${status} 第二跳 GET`);
    assert.equal(second.body, '', `${status} 第二跳无 body`);
    assertNoBodyHeaders(second, `同源 ${status}`);
    assert.equal(second.headers['x-s36b-auth'], 's36b-auth', `${status} 同源保留鉴权头`);
    assert.equal(second.headers[TIMESTAMP_HEADER.toLowerCase()], undefined);
    assert.equal(second.headers[SIGNATURE_HEADER.toLowerCase()], undefined);
  }
});

test('同源 307/308：第二跳 POST、body 一致、content-type 与签名保留', async () => {
  for (const status of [307, 308]) {
    const requests = await sameOriginFor(status, { signingSecret: 's36b-signing-secret' });
    assert.equal(requests.length, 2, `${status} 两跳`);
    const second = requests[1];
    assert.equal(requests[0].method, 'POST', `${status} 首跳 POST`);
    assert.equal(second.method, 'POST', `${status} 第二跳 POST`);
    assert.equal(second.body, requests[0].body, `${status} body 一致`);
    assert.equal(second.headers['content-type'], 'application/json', `${status} 保留 content-type`);
    assert.equal(second.headers['x-s36b-auth'], 's36b-auth', `${status} 保留鉴权头`);
    assert.ok(second.headers[TIMESTAMP_HEADER.toLowerCase()], `${status} 保留时间戳`);
    assert.ok(second.headers[SIGNATURE_HEADER.toLowerCase()], `${status} 保留签名`);
  }
});

test('跨源 301/302/303：第二跳 GET、空 body、无 body 头且不泄露鉴权/签名', async () => {
  for (const status of [301, 302, 303]) {
    const { target } = await crossOriginFor(status, { signingSecret: 's36b-signing-secret' });
    const entry = target[0];
    assert.equal(entry.method, 'GET', `${status} 跨源 GET`);
    assert.equal(entry.body, '', `${status} 跨源无 body`);
    assertNoBodyHeaders(entry, `跨源 ${status}`);
    assertNoAuthHeaders(entry, `跨源 ${status}`);
  }
});

test('跨源 307/308：第二跳 POST、body 一致、content-type 保留且不泄露鉴权/签名', async () => {
  for (const status of [307, 308]) {
    const { source, target } = await crossOriginFor(status, {
      signingSecret: 's36b-signing-secret',
    });
    const entry = target[0];
    assert.equal(entry.method, 'POST', `${status} 跨源 POST`);
    assert.equal(entry.body, source[0].body, `${status} 跨源 body 一致`);
    assert.equal(
      entry.headers['content-type'],
      'application/json',
      `${status} 跨源保留 content-type`,
    );
    assertNoAuthHeaders(entry, `跨源 ${status}`);
  }
});

test('混合链 302→307 与 307→302 逐跳方法/body 正确', async () => {
  const server = await startFakeServer((req, res, body, entry) => {
    const route = {
      '/start-302': () => res.writeHead(302, { location: '/mid-307' }),
      '/mid-307': () => res.writeHead(307, { location: '/final' }),
      '/start-307': () => res.writeHead(307, { location: '/mid-302' }),
      '/mid-302': () => res.writeHead(302, { location: '/final' }),
    }[entry.url];
    if (route) {
      route();
      res.end();
      return;
    }
    jsonOk(res);
  });
  try {
    const channel = { type: 'webhook', config: webhookConfig(`${server.url}/start-302`) };
    const first = await deliverOnce({ channel, payload: payload('混合-302-307') });
    assert.deepEqual(first, SUCCESS);
    assert.equal(server.requests[0].method, 'POST');
    assert.equal(server.requests[1].method, 'GET');
    assert.equal(server.requests[1].body, '');
    assert.equal(server.requests[2].method, 'GET');
    assert.equal(server.requests[2].body, '');
    server.requests.length = 0;
    const second = await deliverOnce({
      channel: { type: 'webhook', config: webhookConfig(`${server.url}/start-307`) },
      payload: payload('混合-307-302'),
    });
    assert.deepEqual(second, SUCCESS);
    assert.equal(server.requests[0].method, 'POST');
    assert.equal(server.requests[1].method, 'POST');
    assert.equal(server.requests[1].body, server.requests[0].body);
    assert.equal(server.requests[2].method, 'GET');
    assert.equal(server.requests[2].body, '');
  } finally {
    await server.close();
  }
});

test('headerName 配成白名单头名（Accept/Content-Type/User-Agent）跨源 307 不泄露', async () => {
  const secret = 's36b-whitelist-secret';
  for (const headerName of ['Accept', 'Content-Type', 'User-Agent']) {
    const { target } = await crossOriginFor(307, { headerName, headerValue: secret });
    const entry = target[0];
    assert.equal(entry.method, 'POST');
    assert.ok(
      !JSON.stringify(entry.headers).includes(secret),
      `${headerName} 的自定义值不得泄露到跨源目标`,
    );
    assert.equal(entry.headers[SIGNATURE_HEADER.toLowerCase()], undefined);
  }
});

function outcome(result) {
  return { ok: result.ok, kind: result.kind, message: result.message };
}

test('错误路径：缺 Location、超 5 跳、非 http(s) 均保持既有 kind/文案', async () => {
  const missing = await startFakeServer((req, res) => {
    res.writeHead(302);
    res.end();
  });
  const loop = await startFakeServer((req, res) => {
    res.writeHead(302, { location: '/next' });
    res.end();
  });
  const ftp = await startFakeServer((req, res) => {
    res.writeHead(302, { location: 'ftp://s36b.example/file' });
    res.end();
  });
  try {
    const missingResult = await deliverOnce({
      channel: { type: 'webhook', config: webhookConfig(`${missing.url}/start`) },
      payload: payload('缺 Location'),
    });
    assert.deepEqual(outcome(missingResult), {
      ok: false,
      kind: 'redirects',
      message: '重定向过多',
    });
    const loopResult = await deliverOnce({
      channel: { type: 'webhook', config: webhookConfig(`${loop.url}/start`) },
      payload: payload('超 5 跳'),
    });
    assert.deepEqual(outcome(loopResult), {
      ok: false,
      kind: 'redirects',
      message: '重定向过多',
    });
    assert.equal(loop.requests.length, 6, '最多 6 次 3xx 响应');
    const ftpResult = await deliverOnce({
      channel: { type: 'webhook', config: webhookConfig(`${ftp.url}/start`) },
      payload: payload('非 http'),
    });
    assert.deepEqual(outcome(ftpResult), {
      ok: false,
      kind: 'invalid_url',
      message: '地址无效',
    });
  } finally {
    await missing.close();
    await loop.close();
    await ftp.close();
  }
});

test('非 Webhook 跨源 302 仍直接阻断，目标 0 次请求', async () => {
  const target = await startFakeServer((req, res) => jsonOk(res));
  const source = await startFakeServer((req, res) => {
    res.writeHead(302, { location: `${target.url}/final` });
    res.end();
  });
  try {
    const result = await deliverOnce({
      channel: { type: 'bark', config: { url: source.url, key: 's36b-bark' } },
      payload: payload('非 Webhook 跨源'),
    });
    assert.deepEqual(outcome(result), {
      ok: false,
      kind: 'redirects',
      message: '跨源重定向已阻止',
    });
    assert.equal(source.requests.length, 1, '只发生首跳');
    assert.equal(target.requests.length, 0, '跨源目标 0 次请求');
  } finally {
    await source.close();
    await target.close();
  }
});
