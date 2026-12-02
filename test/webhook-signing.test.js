import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { createHmac } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-webhook-signing-test-'));
process.env.DATA_DIR = dataDir;

const {
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  SIGNING_SECRET_MIN,
  createChannel,
  dispatchEvent,
  resetNotificationTimingForTest,
  setNotificationTimingForTest,
  testDraftChannel,
  waitForNotificationsIdle,
} = await import('../src/notifications.js');
const { db } = await import('../src/db.js');

const SECRET = 'webhook-signing-secret-0123456789';
const CUSTOM_HEADER = 'X-SubDeck-Test-Auth';
const CUSTOM_VALUE = 'custom-auth-value';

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

function startReceiver(handler = () => ({ status: 200, body: 'ok' })) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const entry = {
      method: req.method,
      url: req.url,
      headers: { ...req.headers },
      body: Buffer.concat(chunks).toString('utf8'),
    };
    requests.push(entry);
    const reply = await handler(entry, requests.length);
    res.writeHead(reply.status || 200, {
      'content-type': 'text/plain; charset=utf-8',
      ...(reply.headers || {}),
    });
    res.end(reply.body || '');
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        requests,
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

function verifySignature(secret, entry) {
  const timestamp = entry.headers[TIMESTAMP_HEADER.toLowerCase()];
  const signature = entry.headers[SIGNATURE_HEADER.toLowerCase()];
  assert.match(String(timestamp), /^\d+$/, '时间戳必须是十进制秒');
  const expected = `sha256=${createHmac('sha256', secret)
    .update(`${timestamp}.${entry.body}`, 'utf8')
    .digest('hex')}`;
  assert.equal(signature, expected);
  return { timestamp, signature };
}

function draftSigningInput(url, overrides = {}) {
  return {
    name: `签名草稿-${Math.random().toString(36).slice(2, 8)}`,
    type: 'webhook',
    url,
    allowPrivate: true,
    events: ['test'],
    headerName: CUSTOM_HEADER,
    headerValue: CUSTOM_VALUE,
    signingSecret: SECRET,
    ...overrides,
  };
}

test('Webhook 发送带秒级时间戳与 HMAC-SHA256 签名，原始 body 可重算', async () => {
  const receiver = await startReceiver();
  try {
    const input = draftSigningInput(`${receiver.url}/hook`);
    const result = await testDraftChannel(input);
    assert.equal(result.ok, true, result.message);
    assert.equal(receiver.requests.length, 1);
    const entry = receiver.requests[0];
    const { signature, timestamp } = verifySignature(SECRET, entry);
    assert.match(signature, /^sha256=[0-9a-f]{64}$/);
    // 篡改时间戳后，用同一 body 重算的签名必须不同。
    const tampered = `sha256=${createHmac('sha256', SECRET)
      .update(`${Number(timestamp) + 1}.${entry.body}`, 'utf8')
      .digest('hex')}`;
    assert.notEqual(signature, tampered);
    // 自定义鉴权头仍然保留。
    assert.equal(entry.headers[CUSTOM_HEADER.toLowerCase()], CUSTOM_VALUE);
    // 草稿测试不落库；已保存渠道的签名密钥不能以明文落库。
    const saved = createChannel({
      ...draftSigningInput(`${receiver.url}/saved`, { name: '签名落库渠道' }),
      events: [],
    });
    const raw = db
      .prepare('SELECT config_encrypted FROM notification_channels WHERE name = ?')
      .get(saved.name);
    assert.ok(raw);
    assert.ok(!String(raw.config_encrypted).includes(SECRET));
  } finally {
    await receiver.close();
  }
});

test('未配置签名密钥的 Webhook 不发送签名或时间戳头', async () => {
  const receiver = await startReceiver();
  try {
    const result = await testDraftChannel(
      draftSigningInput(`${receiver.url}/hook`, {
        signingSecret: '',
        headerName: '',
        headerValue: '',
      }),
    );
    assert.equal(result.ok, true, result.message);
    const entry = receiver.requests[0];
    assert.equal(entry.headers[TIMESTAMP_HEADER.toLowerCase()], undefined);
    assert.equal(entry.headers[SIGNATURE_HEADER.toLowerCase()], undefined);
    assert.equal(entry.headers[CUSTOM_HEADER.toLowerCase()], undefined);
  } finally {
    await receiver.close();
  }
});

test('同源 301/302/303 改 GET、无 body 与签名，自定义鉴权头保留', async () => {
  const source = await startReceiver((entry) => {
    if (entry.url.startsWith('/same-')) {
      return {
        status: Number(entry.url.slice('/same-'.length)),
        headers: { location: '/final' },
        body: '',
      };
    }
    return { status: 200, body: 'ok' };
  });
  try {
    for (const status of [301, 302, 303]) {
      const result = await testDraftChannel(
        draftSigningInput(`${source.url}/same-${status}`, { name: `签名同源-${status}` }),
      );
      assert.equal(result.ok, true, result.message);
      const finalEntry = source.requests.filter((entry) => entry.url === '/final').at(-1);
      assert.equal(finalEntry.method, 'GET', `${status} 改 GET`);
      assert.equal(finalEntry.body, '', `${status} 无 body`);
      assert.equal(finalEntry.headers['content-type'], undefined, `${status} 无 content-type`);
      assert.equal(finalEntry.headers[TIMESTAMP_HEADER.toLowerCase()], undefined);
      assert.equal(finalEntry.headers[SIGNATURE_HEADER.toLowerCase()], undefined);
      assert.equal(finalEntry.headers[CUSTOM_HEADER.toLowerCase()], CUSTOM_VALUE);
      source.requests.length = 0;
    }
  } finally {
    await source.close();
  }
});

test('同源 307 保持 POST/body，签名与自定义鉴权头可验签', async () => {
  const source = await startReceiver((entry) =>
    entry.url === '/same-307'
      ? { status: 307, headers: { location: '/final' }, body: '' }
      : { status: 200, body: 'ok' },
  );
  try {
    const result = await testDraftChannel(
      draftSigningInput(`${source.url}/same-307`, { name: '签名同源 307' }),
    );
    assert.equal(result.ok, true, result.message);
    const finalEntry = source.requests.find((entry) => entry.url === '/final');
    assert.ok(finalEntry, '同源 307 应到达 /final');
    assert.equal(finalEntry.method, 'POST');
    assert.ok(finalEntry.body.includes('"event":"test"'));
    assert.equal(finalEntry.headers['content-type'], 'application/json');
    assert.equal(finalEntry.headers[CUSTOM_HEADER.toLowerCase()], CUSTOM_VALUE);
    verifySignature(SECRET, finalEntry);
  } finally {
    await source.close();
  }
});

test('跨源 301/302/303 改 GET 且丢弃签名、时间戳与自定义鉴权头', async () => {
  const target = await startReceiver();
  const source = await startReceiver((entry) => {
    const status = Number(entry.url.slice('/cross-'.length));
    return { status, headers: { location: `${target.url}/final` }, body: '' };
  });
  try {
    for (const status of [301, 302, 303]) {
      const result = await testDraftChannel(
        draftSigningInput(`${source.url}/cross-${status}`, { name: `签名跨源-${status}` }),
      );
      assert.equal(result.ok, true, result.message);
      const entry = target.requests.at(-1);
      assert.equal(entry.method, 'GET', `${status} 跨源改 GET`);
      assert.equal(entry.body, '', `${status} 跨源无 body`);
      assert.equal(entry.headers[TIMESTAMP_HEADER.toLowerCase()], undefined);
      assert.equal(entry.headers[SIGNATURE_HEADER.toLowerCase()], undefined);
      assert.equal(entry.headers[CUSTOM_HEADER.toLowerCase()], undefined);
    }
  } finally {
    await source.close();
    await target.close();
  }
});

test('跨源 307 保持 POST/body 但剥离签名、时间戳与自定义鉴权头', async () => {
  const target = await startReceiver();
  const source = await startReceiver(() => ({
    status: 307,
    headers: { location: `${target.url}/final` },
    body: '',
  }));
  try {
    const result = await testDraftChannel(
      draftSigningInput(`${source.url}/cross`, { name: '签名跨源 307' }),
    );
    assert.equal(result.ok, true, result.message);
    const entry = target.requests[0];
    assert.equal(entry.method, 'POST');
    assert.ok(entry.body.includes('"event":"test"'));
    assert.equal(entry.headers['content-type'], 'application/json');
    assert.equal(entry.headers[TIMESTAMP_HEADER.toLowerCase()], undefined);
    assert.equal(entry.headers[SIGNATURE_HEADER.toLowerCase()], undefined);
    assert.equal(entry.headers[CUSTOM_HEADER.toLowerCase()], undefined);
  } finally {
    await source.close();
    await target.close();
  }
});

test('重试会重新生成时间戳和签名', async () => {
  const receiver = await startReceiver((entry, count) =>
    count === 1 ? { status: 500, body: 'temporary failure' } : { status: 200, body: 'ok' },
  );
  setNotificationTimingForTest({ retryDelaysMs: [1100] });
  try {
    const name = '重试签名渠道';
    createChannel({
      name,
      type: 'webhook',
      url: `${receiver.url}/retry`,
      allowPrivate: true,
      events: ['source_sync_failed'],
      signingSecret: SECRET,
      headerName: CUSTOM_HEADER,
      headerValue: CUSTOM_VALUE,
    });
    const dispatched = dispatchEvent({
      eventType: 'source_sync_failed',
      eventKey: 'retry-signing-key',
      objectName: '重试对象',
      title: '重试签名',
      message: '验证重试请求的签名时间戳会更新。',
      minIntervalMinutes: 0,
    });
    assert.equal(dispatched.queued, 1);
    assert.equal(await waitForNotificationsIdle(15_000), true);
    assert.equal(receiver.requests.length, 2, '第一次 500 后应重试一次');
    const first = verifySignature(SECRET, receiver.requests[0]);
    const second = verifySignature(SECRET, receiver.requests[1]);
    assert.notEqual(first.timestamp, second.timestamp);
    assert.notEqual(first.signature, second.signature);
  } finally {
    resetNotificationTimingForTest();
    await receiver.close();
  }
});

test('签名密钥与保留头校验：长度 16–256，自定义头不能与签名头冲突', () => {
  assert.equal(SIGNING_SECRET_MIN, 16);
  assert.throws(
    () =>
      createChannel({
        name: '签名太短',
        type: 'webhook',
        url: 'https://example.com/hook',
        events: ['test'],
        signingSecret: 'too-short',
      }),
    /签名密钥需为 16–256 个字符/,
  );
  assert.throws(
    () =>
      createChannel({
        name: '保留头冲突',
        type: 'webhook',
        url: 'https://example.com/hook',
        events: ['test'],
        headerName: 'x-subdeck-signature',
        headerValue: 'value',
      }),
    /保留头 X-SubDeck-Signature 或 X-SubDeck-Timestamp/,
  );
});
