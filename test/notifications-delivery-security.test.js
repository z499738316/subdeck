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
import dns from 'node:dns/promises';
import http from 'node:http';
import test from 'node:test';

import {
  NEW_CHANNEL_TYPES,
  normalizeChannelFields,
} from '../src/modules/b3b/notifications/normalize/index.js';
import { BARK_LEVELS } from '../src/modules/b3b/notifications/normalize/readers.js';
import {
  NOTIFICATION_EVENTS,
  RESERVED_WEBHOOK_HEADERS,
  isOfficialChannelHost,
  isSupportedType,
} from '../src/modules/b3b/notifications/channels.js';
import { clampText } from '../src/modules/b3b/text.js';
import {
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
} from '../src/modules/notifications/delivery/request.js';

const DELIVERY_IMPLS = await Promise.all([
  import('../src/modules/notifications/delivery/deliver.js'),
  import('../src/modules/b3b/notifications/delivery/deliver.js'),
]);
const IMPL_LABELS = ['notifications', 'b3b-copy'];

const OFFICIAL_HOSTS = new Set(['ntfy.sh', 'api.day.app']);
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

function hostOf(value) {
  try {
    return new URL(String(value || '')).hostname.toLowerCase().replace(/\.+$/, '');
  } catch {
    return '';
  }
}

const DELIVERY_DEPS = Object.freeze({
  BARK_LEVELS,
  NEW_CHANNEL_TYPES,
  clampText,
  isOfficialNotificationHost: (value) => OFFICIAL_HOSTS.has(hostOf(value)),
  isOfficialChannelHost: (type, value) => isOfficialChannelHost(type, value),
});

const NORMALIZE_DEPS = Object.freeze({
  NOTIFICATION_EVENTS,
  clampText,
  isOfficialChannelHost,
  isSupportedType,
  reservedWebhookHeaders: RESERVED_WEBHOOK_HEADERS,
});

async function startServer(handler = () => ({ status: 200, body: '{}' })) {
  const requests = [];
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
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise((resolve) => {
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

function webhookChannel(url, config = {}) {
  return {
    type: 'webhook',
    config: { url, headerName: CUSTOM_HEADER, headerValue: CUSTOM_VALUE, ...config },
  };
}

function verifySignature(entry) {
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

function assertNoBodyHeaders(entry, id) {
  for (const name of BODY_HEADERS) {
    assert.equal(entry.headers[name], undefined, `${id} 不发送 ${name}`);
  }
}

function assertNoCredentials(entry, id) {
  assert.equal(entry.headers[CUSTOM_HEADER.toLowerCase()], undefined, `${id} 无自定义鉴权头`);
  assert.equal(entry.headers[TIMESTAMP_HEADER.toLowerCase()], undefined, `${id} 无时间戳`);
  assert.equal(entry.headers[SIGNATURE_HEADER.toLowerCase()], undefined, `${id} 无签名`);
}

const SUCCESS = { ok: true, kind: '', status: 200, message: '' };

/* ------------------------------ Webhook HMAC ------------------------------ */

for (const [index, impl] of DELIVERY_IMPLS.entries()) {
  const label = IMPL_LABELS[index];

  test(`[${label}] Webhook HMAC：秒级时间戳 + 原始 body 可重算，自定义鉴权头保留`, async (t) => {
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

  test(`[${label}] 未配置 signingSecret 的 Webhook 不发送时间戳/签名/自定义头`, async (t) => {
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

  test(`[${label}] 同源 301/302/303 改 GET 丢 body 与签名，307/308 保留方法/body/签名`, async (t) => {
    const server = await startServer((entry) => {
      const match = /^\/same-(\d{3})$/.exec(entry.url);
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

  test(`[${label}] 跨源 301/302/303/307/308 剥离鉴权/签名且不回填`, async (t) => {
    const target = await startServer((entry) => {
      if (entry.url === '/mid') {
        return { status: 307, headers: { location: `${source.url}/home` }, body: '' };
      }
      return { status: 200, body: '{}' };
    });
    const source = await startServer((entry) => {
      const match = /^\/cross-(\d{3})$/.exec(entry.url);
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

  test(`[${label}] 缺 Location / 超 5 跳 / 非 http(s) Location 保持旧 kind 与文案`, async (t) => {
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

  test(`[${label}] 非 Webhook 跨源 302 直接阻断，目标 0 请求`, async (t) => {
    const target = await startServer();
    const nonWebhookSource = await startServer(() => ({
      status: 302,
      headers: { location: `${target.url}/final` },
      body: '',
    }));
    t.after(async () => {
      await target.close();
      await nonWebhookSource.close();
    });
    const barkResult = await impl.deliverOnceWithDeps(DELIVERY_DEPS, {
      channel: { type: 'bark', config: { url: nonWebhookSource.url, key: 'b7-sec-bark' } },
      payload: payload(),
    });
    assert.deepEqual(
      { ok: barkResult.ok, kind: barkResult.kind, message: barkResult.message },
      { ok: false, kind: 'redirects', message: '跨源重定向已阻止' },
      '非 Webhook 跨源阻断',
    );
    assert.equal(nonWebhookSource.requests.length, 1, '只发生首跳');
    assert.equal(target.requests.length, 0, '跨源目标 0 次请求');
  });

  test(`[${label}] SSRF：feishu 本机地址在 fetch 前 blocked_private，计数 fetch 0 次`, async (t) => {
    const originalFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      throw new Error('unexpected fetch');
    };
    t.after(() => {
      globalThis.fetch = originalFetch;
    });
    const result = await impl.deliverOnceWithDeps(DELIVERY_DEPS, {
      channel: { type: 'feishu', config: { url: 'http://127.0.0.1:9/b7-sec-feishu-hook' } },
      payload: payload(),
    });
    assert.equal(result.ok, false);
    assert.equal(result.kind, 'blocked_private');
    assert.equal(calls, 0, '安全校验早于任何外呼');
    assert.ok(!JSON.stringify(result).includes('127.0.0.1'), '结果不回显目标地址');
  });

  test(`[${label}] SSRF：pushplus 官方端点解析到内网也 blocked_private，0 外呼`, async (t) => {
    const originalFetch = globalThis.fetch;
    const originalLookup = dns.lookup;
    let calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      throw new Error('unexpected fetch');
    };
    dns.lookup = async () => [{ address: '127.0.0.1', family: 4 }];
    t.after(() => {
      globalThis.fetch = originalFetch;
      dns.lookup = originalLookup;
    });
    const result = await impl.deliverOnceWithDeps(DELIVERY_DEPS, {
      channel: {
        type: 'pushplus',
        config: { token: 'b7-sec-push-token', url: 'http://127.0.0.1:9/ignored' },
      },
      payload: payload(),
    });
    assert.equal(result.ok, false);
    assert.equal(result.kind, 'blocked_private');
    assert.equal(calls, 0, '官方 host 解析到内网时不得外呼');
    assert.ok(!JSON.stringify(result).includes('b7-sec-push-token'));
  });

  test(`[${label}] 失败结果不包含 URL、token、签名密钥与自定义头值`, async (t) => {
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
    assert.equal(result.value.config.signingSecret, 's'.repeat(length));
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
