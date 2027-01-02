/*
 * B7 返工：通知投递安全集成测试（06-decision-02「安全测试只改指不删除」）。
 *
 * 目标实现：src/modules/notifications/delivery/{request,deliver}.js（b6a 生产路径）
 * 与 src/modules/b3b/notifications/delivery/ 同一副本；两份实现都会被参数化执行。
 *
 * 只使用 127.0.0.1 随机端口真实 node:http 服务与真实 fetch；不访问外网、不写 DB、
 * 不读取生产密钥。deps 从真实 3.0 模块组装（b3b normalize/channels/text），
 * 覆盖：Webhook HMAC、签名配置校验、同源/跨源重定向矩阵、SSRF 与秘密不泄漏。
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import http from 'node:http';
import test from 'node:test';

import { normalizeChannelFields } from '../src/modules/b3b/notifications/normalize/index.js';
import {
  NOTIFICATION_EVENTS,
  DEFAULT_CHANNEL_EVENTS,
  RESERVED_WEBHOOK_HEADERS,
  isSupportedType,
} from '../src/modules/b3b/notifications/channels.js';
import { clampText } from '../src/modules/b3b/text.js';
import {
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
} from '../src/modules/notifications/delivery/request.js';
import type { TestContext } from 'node:test';

type ReceivedRequest = {
  method?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
};
type Reply = { status: number; headers?: Record<string, string>; body: string };
type ReplyHandler = (entry: ReceivedRequest, count: number) => Reply | Promise<Reply>;
type ServerHandle = {
  port: number;
  url: string;
  requests: ReceivedRequest[];
  close: () => Promise<void>;
};

const DELIVERY_IMPLS = await Promise.all([
  import('../src/modules/notifications/delivery/deliver.js'),
  import('../src/modules/b3b/notifications/delivery/deliver.js'),
]);
const IMPL_LABELS = ['notifications', 'b3b-copy'];

const SECRET = 'webhook-signing-secret-0123456789';
const CUSTOM_HEADER = 'X-Sec-Auth';
const CUSTOM_VALUE = 'sec-auth-value';
const BODY_HEADERS = [
  'content-type',
  'content-length',
  'content-encoding',
  'content-language',
  'content-location',
];

const DELIVERY_DEPS = Object.freeze({ clampText });
const NORMALIZE_DEPS = Object.freeze({
  NOTIFICATION_EVENTS,
  DEFAULT_CHANNEL_EVENTS,
  clampText,
  isSupportedType,
  reservedWebhookHeaders: RESERVED_WEBHOOK_HEADERS,
});

async function startServer(
  handler: ReplyHandler = () => ({ status: 200, body: '{}' }),
): Promise<ServerHandle> {
  const requests: ReceivedRequest[] = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const entry = {
      method: req.method,
      url: req.url,
      headers: { ...req.headers },
      body: Buffer.concat(chunks).toString('utf8'),
    };
    requests.push(entry);
    try {
      const reply = await handler(entry, requests.length);
      res.writeHead(reply.status || 200, {
        'content-type': 'application/json',
        ...(reply.headers || {}),
      });
      res.end(reply.body || '');
    } catch {
      if (!res.headersSent) res.writeHead(500);
      if (!res.writableEnded) res.end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as { port: number };
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

function payload(overrides = {}) {
  return {
    eventType: 'source_sync_failed',
    objectName: 'b7-sec-object',
    title: 'b7-sec-title',
    message: 'b7-sec-message',
    ...overrides,
  };
}

function webhookChannel(url: string, config: Record<string, unknown> = {}) {
  return {
    type: 'webhook',
    config: { url, headerName: CUSTOM_HEADER, headerValue: CUSTOM_VALUE, ...config },
  };
}

function verifySignature(entry: ReceivedRequest) {
  const timestamp = entry.headers[TIMESTAMP_HEADER.toLowerCase()];
  const signature = entry.headers[SIGNATURE_HEADER.toLowerCase()];
  assert.match(String(timestamp), /^\d+$/, '时间戳必须是十进制秒');
  assert.ok(Math.abs(Number(timestamp) - Date.now() / 1000) < 120, '时间戳应接近当前秒级时间');
  assert.match(String(signature), /^sha256=[0-9a-f]{64}$/, '签名形如 sha256=<hex>');
  const expected = `sha256=${createHmac('sha256', SECRET)
    .update(`${timestamp}.${entry.body}`, 'utf8')
    .digest('hex')}`;
  assert.equal(signature, expected, '接收端用 <timestamp>.<原始 body> 重算必须一致');
  return { timestamp, signature };
}

function assertNoBodyHeaders(entry: ReceivedRequest, id: string) {
  for (const name of BODY_HEADERS) {
    assert.equal(entry.headers[name], undefined, `${id} 不发送 ${name}`);
  }
}

function assertNoCredentials(entry: ReceivedRequest, id: string) {
  assert.equal(entry.headers[CUSTOM_HEADER.toLowerCase()], undefined, `${id} 无自定义鉴权头`);
  assert.equal(entry.headers[TIMESTAMP_HEADER.toLowerCase()], undefined, `${id} 无时间戳`);
  assert.equal(entry.headers[SIGNATURE_HEADER.toLowerCase()], undefined, `${id} 无签名`);
}

const SUCCESS = { ok: true, kind: '', status: 200, message: '' };

/* ------------------------------ Webhook HMAC ------------------------------ */

for (const [index, impl] of DELIVERY_IMPLS.entries()) {
  const label = IMPL_LABELS[index];

  test(`[${label}] Webhook HMAC：秒级时间戳 + 原始 body 可重算，自定义鉴权头保留`, async (t: TestContext) => {
    const receiver = await startServer();
    t.after(() => receiver.close());
    const result = await impl.deliverOnceWithDeps(DELIVERY_DEPS, {
      channel: webhookChannel(`${receiver.url}/hook`, { signingSecret: SECRET }),
      payload: payload(),
    });
    assert.deepEqual(result, SUCCESS);
    assert.equal(receiver.requests.length, 1);
    const entry = receiver.requests[0];
    const { timestamp, signature } = verifySignature(entry);
    // 篡改时间戳后同一 body 重算的签名必须不同。
    const tampered = `sha256=${createHmac('sha256', SECRET)
      .update(`${Number(timestamp) + 1}.${entry.body}`, 'utf8')
      .digest('hex')}`;
    assert.notEqual(signature, tampered);
    assert.equal(entry.headers[CUSTOM_HEADER.toLowerCase()], CUSTOM_VALUE, '自定义鉴权头正常保留');
    assert.ok(entry.body.includes('"event":"source_sync_failed"'));
  });

  test(`[${label}] 未配置 signingSecret 的 Webhook 不发送时间戳/签名/自定义头`, async (t: TestContext) => {
    const receiver = await startServer();
    t.after(() => receiver.close());
    const result = await impl.deliverOnceWithDeps(DELIVERY_DEPS, {
      channel: { type: 'webhook', config: { url: `${receiver.url}/hook` } },
      payload: payload(),
    });
    assert.deepEqual(result, SUCCESS);
    const entry = receiver.requests[0];
    assert.equal(entry.headers[TIMESTAMP_HEADER.toLowerCase()], undefined);
    assert.equal(entry.headers[SIGNATURE_HEADER.toLowerCase()], undefined);
    assert.equal(entry.headers[CUSTOM_HEADER.toLowerCase()], undefined);
  });

  test(`[${label}] 同源 301/302/303 改 GET 丢 body 与签名，307/308 保留方法/body/签名`, async (t: TestContext) => {
    const server = await startServer((entry) => {
      const match = /^\/same-(\d{3})$/.exec(entry.url ?? '');
      if (match) return { status: Number(match[1]), headers: { location: '/final' }, body: '' };
      return { status: 200, body: '{}' };
    });
    t.after(() => server.close());
    for (const status of [301, 302, 303, 307, 308]) {
      server.requests.length = 0;
      const result = await impl.deliverOnceWithDeps(DELIVERY_DEPS, {
        channel: webhookChannel(`${server.url}/same-${status}`, { signingSecret: SECRET }),
        payload: payload(),
      });
      assert.deepEqual(result, SUCCESS, `同源 ${status} 成功`);
      assert.equal(server.requests.length, 2, `同源 ${status} 两跳`);
      const [first, second] = server.requests;
      assert.equal(first.method, 'POST', `同源 ${status} 首跳 POST`);
      if ([301, 302, 303].includes(status)) {
        assert.equal(second.method, 'GET', `${status} 第二跳 GET`);
        assert.equal(second.body, '', `${status} 第二跳无 body`);
        assertNoBodyHeaders(second, `同源 ${status}`);
        assert.equal(second.headers[TIMESTAMP_HEADER.toLowerCase()], undefined);
        assert.equal(second.headers[SIGNATURE_HEADER.toLowerCase()], undefined);
        assert.equal(second.headers[CUSTOM_HEADER.toLowerCase()], CUSTOM_VALUE, '鉴权头保留');
      } else {
        assert.equal(second.method, 'POST', `${status} 第二跳仍 POST`);
        assert.equal(second.body, first.body, `${status} body 一致`);
        assert.equal(second.headers['content-type'], 'application/json');
        assert.equal(second.headers[CUSTOM_HEADER.toLowerCase()], CUSTOM_VALUE, '鉴权头保留');
        verifySignature(second);
      }
    }
  });

  test(`[${label}] 跨源 301/302/303/307/308 剥离鉴权/签名且不回填`, async (t: TestContext) => {
    const target = await startServer((entry) => {
      if (entry.url === '/mid') {
        return { status: 307, headers: { location: `${source.url}/home` }, body: '' };
      }
      return { status: 200, body: '{}' };
    });
    const source = await startServer((entry) => {
      const match = /^\/cross-(\d{3})$/.exec(entry.url ?? '');
      if (match) {
        return { status: Number(match[1]), headers: { location: `${target.url}/final` }, body: '' };
      }
      if (entry.url === '/back') {
        return { status: 307, headers: { location: `${target.url}/mid` }, body: '' };
      }
      return { status: 200, body: '{}' };
    });
    t.after(async () => {
      await target.close();
      await source.close();
    });
    for (const status of [301, 302, 303, 307, 308]) {
      source.requests.length = 0;
      target.requests.length = 0;
      const result = await impl.deliverOnceWithDeps(DELIVERY_DEPS, {
        channel: webhookChannel(`${source.url}/cross-${status}`, { signingSecret: SECRET }),
        payload: payload(),
      });
      assert.deepEqual(result, SUCCESS, `跨源 ${status} 成功`);
      const first = source.requests[0];
      const entry = target.requests[0];
      assert.ok(entry, `跨源 ${status} 到达目标`);
      if ([301, 302, 303].includes(status)) {
        assert.equal(entry.method, 'GET', `${status} 跨源改 GET`);
        assert.equal(entry.body, '', `${status} 跨源无 body`);
        assertNoBodyHeaders(entry, `跨源 ${status}`);
      } else {
        assert.equal(entry.method, 'POST', `${status} 跨源仍 POST`);
        assert.equal(entry.body, first.body, `${status} 跨源 body 一致`);
        assert.equal(entry.headers['content-type'], 'application/json');
      }
      assertNoCredentials(entry, `跨源 ${status}`);
    }
    // 跨源后再回到原源：被剥离的头不得恢复。
    source.requests.length = 0;
    target.requests.length = 0;
    const back = await impl.deliverOnceWithDeps(DELIVERY_DEPS, {
      channel: webhookChannel(`${source.url}/back`, { signingSecret: SECRET }),
      payload: payload(),
    });
    assert.deepEqual(back, SUCCESS);
    const home = source.requests.find((entry) => entry.url === '/home');
    assert.ok(home, '跨源后回源请求存在');
    assert.equal(home.method, 'POST');
    assert.equal(home.body, source.requests[0].body);
    assertNoCredentials(home, '回源');
  });

  test(`[${label}] 缺 Location / 超 5 跳 / 非 http(s) Location 保持旧 kind 与文案`, async (t: TestContext) => {
    const missing = await startServer(() => ({ status: 302, body: '' }));
    const loop = await startServer(() => ({
      status: 302,
      headers: { location: '/next' },
      body: '',
    }));
    const ftp = await startServer(() => ({
      status: 302,
      headers: { location: 'ftp://b7-sec.example/file' },
      body: '',
    }));
    t.after(async () => {
      await missing.close();
      await loop.close();
      await ftp.close();
    });

    const missingResult = await impl.deliverOnceWithDeps(DELIVERY_DEPS, {
      channel: webhookChannel(`${missing.url}/start`),
      payload: payload(),
    });
    assert.deepEqual(
      { ok: missingResult.ok, kind: missingResult.kind, message: missingResult.message },
      { ok: false, kind: 'redirects', message: '重定向过多' },
      '缺 Location',
    );

    const loopResult = await impl.deliverOnceWithDeps(DELIVERY_DEPS, {
      channel: webhookChannel(`${loop.url}/start`),
      payload: payload(),
    });
    assert.deepEqual(
      { ok: loopResult.ok, kind: loopResult.kind, message: loopResult.message },
      { ok: false, kind: 'redirects', message: '重定向过多' },
      '超过 5 跳',
    );
    assert.equal(loop.requests.length, 6, '最多 6 次 3xx 响应');

    const ftpResult = await impl.deliverOnceWithDeps(DELIVERY_DEPS, {
      channel: webhookChannel(`${ftp.url}/start`),
      payload: payload(),
    });
    assert.deepEqual(
      { ok: ftpResult.ok, kind: ftpResult.kind, message: ftpResult.message },
      { ok: false, kind: 'invalid_url', message: '地址无效' },
      '非 http(s) Location',
    );
  });

  test(`[${label}] 失败结果不包含 URL、token、签名密钥与自定义头值`, async (t: TestContext) => {
    const receiver = await startServer(() => ({ status: 500, body: 'boom' }));
    t.after(() => receiver.close());
    const url = `${receiver.url}/b7-sec-private-hook`;
    const result = await impl.deliverOnceWithDeps(DELIVERY_DEPS, {
      channel: webhookChannel(url, { signingSecret: SECRET }),
      payload: payload(),
    });
    assert.equal(result.ok, false);
    assert.equal(result.kind, 'http_5xx');
    const serialized = JSON.stringify(result);
    for (const secret of [SECRET, CUSTOM_VALUE, url, 'b7-sec-private-hook']) {
      assert.ok(!serialized.includes(secret), '结果不泄漏敏感值');
    }
  });
}

/* --------------------------- 签名配置校验（真实 normalize） --------------------------- */

test('签名密钥长度 16–256 与保留头大小写不敏感拒绝', () => {
  const base = { type: 'webhook', name: 'b7-sec-normalize', url: 'https://example.com/b7-hook' };
  for (const length of [16, 256]) {
    const result = normalizeChannelFields(
      { ...base, signingSecret: 's'.repeat(length) },
      null,
      NORMALIZE_DEPS,
    );
    assert.deepEqual(result.errors, [], `${length} 个字符允许`);
    const value = result.value;
    assert.ok(value, '签名配置必须通过归一化');
    assert.equal(value.config.signingSecret, 's'.repeat(length));
  }
  for (const length of [1, 15, 257]) {
    const result = normalizeChannelFields(
      { ...base, signingSecret: 's'.repeat(length) },
      null,
      NORMALIZE_DEPS,
    );
    assert.ok(
      result.errors.some((message) => message.includes('签名密钥需为 16–256 个字符')),
      `${length} 个字符拒绝`,
    );
  }
  for (const headerName of [
    'X-SubDeck-Signature',
    'x-subdeck-signature',
    'X-SubDeck-Timestamp',
    'x-subdeck-timestamp',
  ]) {
    const result = normalizeChannelFields(
      { ...base, headerName, headerValue: 'b7-sec-header' },
      null,
      NORMALIZE_DEPS,
    );
    assert.ok(
      result.errors.some((message) =>
        message.includes('保留头 X-SubDeck-Signature 或 X-SubDeck-Timestamp'),
      ),
      `${headerName} 大小写不敏感拒绝`,
    );
  }
  const custom = normalizeChannelFields(
    { ...base, headerName: 'X-B7-Custom', headerValue: 'b7-sec-header' },
    null,
    NORMALIZE_DEPS,
  );
  assert.deepEqual(custom.errors, [], '非保留自定义头允许');
});

async function startStallingServer(t: TestContext): Promise<ServerHandle> {
  const server = http.createServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'content-type': 'application/json' });
    res.write('{"partial":');
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as { port: number };
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  );
  return { port, url: `http://127.0.0.1:${port}`, requests: [], close: async () => {} };
}

test('响应头到达后正文停滞仍受单次 deadline 约束', async (t) => {
  const timingModules = await Promise.all([
    import('../src/modules/notifications/delivery/timing.js'),
    import('../src/modules/b3b/notifications/delivery/timing.js'),
  ]);
  for (const timingModule of timingModules) {
    timingModule.setNotificationTimingForTest({ timeoutMs: 250 });
  }
  t.after(() => {
    for (const timingModule of timingModules) timingModule.resetNotificationTimingForTest();
  });
  const server = await startStallingServer(t);
  for (const [index, impl] of DELIVERY_IMPLS.entries()) {
    const started = Date.now();
    const result = await impl.deliverOnceWithDeps(DELIVERY_DEPS, {
      channel: webhookChannel(`${server.url}/stall`),
      payload: payload(),
    });
    assert.equal(result.ok, false, IMPL_LABELS[index]);
    assert.equal(result.kind, 'timeout', `${IMPL_LABELS[index]} 正文停滞必须超时`);
    assert.ok(Date.now() - started < 2000, `${IMPL_LABELS[index]} 不得无限挂起`);
  }
});

test('响应头到达后外部取消信号立即中止正文读取', async (t) => {
  const timingModules = await Promise.all([
    import('../src/modules/notifications/delivery/timing.js'),
    import('../src/modules/b3b/notifications/delivery/timing.js'),
  ]);
  for (const timingModule of timingModules) {
    timingModule.setNotificationTimingForTest({ timeoutMs: 5000 });
  }
  t.after(() => {
    for (const timingModule of timingModules) timingModule.resetNotificationTimingForTest();
  });
  const server = await startStallingServer(t);
  for (const [index, impl] of DELIVERY_IMPLS.entries()) {
    const controller = new AbortController();
    const pending = impl.deliverOnceWithDeps(DELIVERY_DEPS, {
      channel: webhookChannel(`${server.url}/stall-abort`),
      payload: payload(),
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 50);
    const started = Date.now();
    const result = await pending;
    assert.equal(result.ok, false, IMPL_LABELS[index]);
    assert.equal(result.kind, 'timeout', `${IMPL_LABELS[index]} 取消必须结束投递`);
    assert.ok(Date.now() - started < 2000, `${IMPL_LABELS[index]} 取消后不得挂起`);
  }
});
