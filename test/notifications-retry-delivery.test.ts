/*
 * B 批 2/3 M1：正式通知失败重试、退避、签名/时间戳重算、attempts/duration 与错误分类。
 * 全部使用临时 DATA_DIR、本地 127.0.0.1 回环 HTTP/SMTP 桩与注入时钟，不真实外发。
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';

process.env.VM_ENABLED = '0';

const { initDb } = await import('../src/platform/db.js');
const { generateSecretKey } = await import('../src/platform/crypto.js');
const { createB3bCrypto } = await import('../src/modules/b3b/crypto.js');
const { createNotificationDispatcher } = await import('../src/modules/b6a/notifications.js');
const timingModule = await import('../src/modules/notifications/delivery/timing.js');
const { seedChannel } = await import('./helpers/b3b-seed.ts');
const { startSmtpStub } = await import('./helpers/smtp-stub-server.ts');

const SIGNING_SECRET = 'retry-signing-secret-0123456789';
const SENTINEL = 'SENTINEL-UPSTREAM-SECRET-TOKEN';
const TO = 'ops@example.test';

interface World {
  dir: string;
  keyPath: string;
  key: Buffer;
  db: ReturnType<typeof initDb>['db'];
  crypto: { decryptSecret: (value: unknown) => string | null };
  cleanup: () => void;
}

interface HookRequest {
  method: string;
  headers: http.IncomingHttpHeaders;
  body: string;
  at: number;
}

interface HookServer {
  port: number;
  url: string;
  requests: HookRequest[];
  close: () => Promise<void>;
}

type Reply = { status: number; body?: string; headers?: Record<string, string> };

function createWorld(t: TestContext): World {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-notify-retry-'));
  fs.chmodSync(dir, 0o700);
  const keyPath = path.join(dir, 'secret.key');
  const key = generateSecretKey(keyPath);
  const { db } = initDb({ dataDir: dir });
  const b3bCrypto = createB3bCrypto(keyPath);
  const world: World = {
    dir,
    keyPath,
    key,
    db,
    crypto: { decryptSecret: (value) => b3bCrypto.decryptSecret(String(value)) },
    cleanup: () => {
      try {
        db.close();
      } catch {
        /* ignore */
      }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
  t.after(() => world.cleanup());
  return world;
}

async function startHook(
  t: TestContext,
  reply: (request: HookRequest, index: number) => Reply | Promise<Reply>,
): Promise<HookServer> {
  const requests: HookRequest[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    req.on('end', async () => {
      const entry: HookRequest = {
        method: String(req.method),
        headers: { ...req.headers },
        body: Buffer.concat(chunks).toString('utf8'),
        at: Date.now(),
      };
      requests.push(entry);
      try {
        const result = await reply(entry, requests.length);
        res.writeHead(result.status, {
          'content-type': 'application/json',
          ...(result.headers || {}),
        });
        res.end(result.body || 'ok');
      } catch {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  );
  return { port, url: `http://127.0.0.1:${port}`, requests, close: async () => {} };
}

function webhookConfig(url: string, extra: Record<string, unknown> = {}) {
  return { type: 'webhook', url, signingSecret: SIGNING_SECRET, ...extra };
}

function seedWebhook(world: World, url: string, extra: Record<string, unknown> = {}) {
  return seedChannel(world.db, world.key, {
    name: `Hook-${Date.now()}-${Math.random()}`,
    type: 'webhook',
    events: ['book_source_check_failed'],
    config: webhookConfig(url, extra),
  });
}

function emailConfig(port: number, extra: Record<string, unknown> = {}) {
  return {
    type: 'email',
    host: '127.0.0.1',
    port,
    secure: false,
    allowInsecureAuth: true,
    from: 'subdeck@example.test',
    to: [TO],
    ...extra,
  };
}

function seedEmail(world: World, port: number, extra: Record<string, unknown> = {}) {
  return seedChannel(world.db, world.key, {
    name: `Mail-${Date.now()}-${Math.random()}`,
    type: 'email',
    events: ['book_source_check_failed'],
    config: emailConfig(port, extra),
  });
}

function dispatchEvent(
  dispatcher: ReturnType<typeof createNotificationDispatcher>,
  eventKey: string,
  outcome?: { value: unknown },
) {
  return dispatcher.dispatch({
    eventType: 'book_source_check_failed',
    eventKey,
    objectName: `OBJ-${eventKey}`,
    title: '标题',
    message: '正文',
    onSettled: outcome ? (result) => (outcome.value = result) : null,
  });
}

function rowsOf(world: World, objectName: string) {
  return world.db
    .prepare('SELECT * FROM notification_deliveries WHERE object_name = ? ORDER BY id ASC')
    .all(objectName) as Array<{
    result: string;
    reason: string;
    attempts: number;
    duration_ms: number;
    event_type: string;
  }>;
}

function verifySigned(entry: HookRequest) {
  const timestamp = String(entry.headers['x-subdeck-timestamp'] || '');
  const signature = String(entry.headers['x-subdeck-signature'] || '');
  assert.match(timestamp, /^\d+$/);
  assert.match(signature, /^sha256=[0-9a-f]{64}$/);
  const expected = `sha256=${createHmac('sha256', SIGNING_SECRET)
    .update(`${timestamp}.${entry.body}`, 'utf8')
    .digest('hex')}`;
  assert.equal(signature, expected, '每次尝试按当次时间戳与原始 body 重算签名');
  const body = JSON.parse(entry.body) as { timestamp?: string };
  assert.equal(Math.floor(Date.parse(String(body.timestamp)) / 1000), Number(timestamp));
  return { timestamp, signature };
}

function useFastDelays(t: TestContext): void {
  timingModule.setNotificationTimingForTest({ retryDelaysMs: [25, 50] });
  t.after(() => timingModule.resetNotificationTimingForTest());
}

test('序号 1：默认时序为 1s/4s；500→200 第 2 次成功，每次重算时间戳与签名', async (t) => {
  timingModule.resetNotificationTimingForTest();
  assert.deepEqual(timingModule.timing.retryDelaysMs, [1000, 4000]);
  const world = createWorld(t);
  let tick = Date.parse('2026-12-16T00:00:00.000Z');
  const dispatcher = createNotificationDispatcher({
    db: world.db,
    crypto: world.crypto,
    clock: () => {
      tick += 1000;
      return tick;
    },
  });
  const hook = await startHook(t, (_req, index) =>
    index === 1 ? { status: 500, body: SENTINEL } : { status: 200, body: '{"ok":true}' },
  );
  seedWebhook(world, `${hook.url}/hook`);
  timingModule.setNotificationTimingForTest({ retryDelaysMs: [15, 30] });
  t.after(() => timingModule.resetNotificationTimingForTest());
  const outcome: { value: unknown } = { value: null };
  dispatchEvent(dispatcher, 'k1', outcome);
  await dispatcher.flush(2000);
  assert.equal(hook.requests.length, 2);
  const first = verifySigned(hook.requests[0]);
  const second = verifySigned(hook.requests[1]);
  assert.notEqual(first.timestamp, second.timestamp, '重试必须使用新时间戳');
  assert.notEqual(first.signature, second.signature, '重试必须使用新签名');
  assert.equal((outcome.value as { delivered?: boolean }).delivered, true);
  const rows = rowsOf(world, 'OBJ-k1');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].result, 'sent');
  assert.equal(rows[0].attempts, 2);
  assert.ok(rows[0].duration_ms >= 10);
  assert.equal(rows[0].reason, '');
});

test('序号 2：默认 1s 退避实测（500→200），持续 500 共 3 次尝试、失败原因脱敏', async (t) => {
  timingModule.resetNotificationTimingForTest();
  const world = createWorld(t);
  const dispatcher = createNotificationDispatcher({ db: world.db, crypto: world.crypto });
  let mode: 'once' | 'always' = 'once';
  const hook = await startHook(t, () =>
    mode === 'once' && hook.requests.length === 1
      ? { status: 500, body: SENTINEL }
      : mode === 'always'
        ? { status: 500, body: SENTINEL }
        : { status: 200, body: 'ok' },
  );
  seedWebhook(world, `${hook.url}/hook`);
  dispatchEvent(dispatcher, 'delay-default');
  await dispatcher.flush(2500);
  assert.equal(hook.requests.length, 2);
  assert.ok(hook.requests[1].at - hook.requests[0].at >= 850, '默认首次重试约 1s');

  mode = 'always';
  hook.requests.length = 0;
  timingModule.setNotificationTimingForTest({ retryDelaysMs: [30, 60] });
  t.after(() => timingModule.resetNotificationTimingForTest());
  dispatchEvent(dispatcher, 'always-500');
  await dispatcher.flush(2000);
  assert.equal(hook.requests.length, 3);
  const gap1 = hook.requests[1].at - hook.requests[0].at;
  const gap2 = hook.requests[2].at - hook.requests[1].at;
  assert.ok(gap1 >= 20, `第一段等待过短：${gap1}`);
  assert.ok(gap2 >= 50 && gap2 > gap1, `第二段等待应更长：${gap1}/${gap2}`);
  const rows = rowsOf(world, 'OBJ-always-500');
  assert.equal(rows.length, 1, '同渠道同事件只写 1 条记录');
  assert.equal(rows[0].result, 'failed');
  assert.equal(rows[0].attempts, 3);
  assert.equal(rows[0].reason, 'HTTP 500');
  assert.equal(rows[0].reason.includes(SENTINEL), false);
  assert.ok(rows[0].duration_ms >= 70);
});

test('序号 3：4xx（400/401/408/429）与 4xx 响应体不可重试，仅尝试 1 次', async (t) => {
  useFastDelays(t);
  const world = createWorld(t);
  let currentUrl = '';
  const dispatcher = createNotificationDispatcher({
    db: world.db,
    crypto: {
      decryptSecret: () => JSON.stringify(webhookConfig(currentUrl)),
    },
  });
  seedWebhook(world, 'http://127.0.0.1:1/placeholder');
  for (const status of [400, 401, 403, 404, 408, 429]) {
    const local = await startHook(t, () => ({ status, body: SENTINEL }));
    currentUrl = `${local.url}/hook`;
    const key = `nonretry-${status}`;
    dispatchEvent(dispatcher, key);
    await dispatcher.flush(1000);
    assert.equal(local.requests.length, 1, `HTTP ${status} 不可重试`);
    const rows = rowsOf(world, `OBJ-${key}`);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].result, 'failed');
    assert.equal(rows[0].attempts, 1);
    assert.equal(rows[0].reason, `HTTP ${status}`);
  }
});

test('序号 4：重定向超限、响应过大、地址缺失均只 1 次且失败分类固定', async (t) => {
  useFastDelays(t);
  const world = createWorld(t);
  const dispatcher = createNotificationDispatcher({ db: world.db, crypto: world.crypto });
  let loopUrl = '';
  const loop = await startHook(t, () => ({ status: 302, headers: { location: loopUrl } }));
  loopUrl = `${loop.url}/loop`;
  seedWebhook(world, loopUrl);
  dispatchEvent(dispatcher, 'redirect-limit');
  await dispatcher.flush(1000);
  assert.ok(loop.requests.length >= 2 && loop.requests.length <= 7);
  const redirectRow = rowsOf(world, 'OBJ-redirect-limit')[0];
  assert.equal(redirectRow.attempts, 1);
  assert.equal(redirectRow.reason, '重定向过多');
  world.db.prepare('UPDATE notification_channels SET enabled = 0').run();

  const large = await startHook(t, () => ({
    status: 200,
    headers: { 'content-length': String(70 * 1024) },
    body: 'x'.repeat(70 * 1024),
  }));
  seedWebhook(world, `${large.url}/large`);
  dispatchEvent(dispatcher, 'too-large');
  await dispatcher.flush(1000);
  assert.equal(large.requests.length, 1);
  const largeRow = rowsOf(world, 'OBJ-too-large')[0];
  assert.equal(largeRow.attempts, 1);
  assert.equal(largeRow.reason, '响应过大');
  world.db.prepare('UPDATE notification_channels SET enabled = 0').run();

  seedWebhook(world, '');
  dispatchEvent(dispatcher, 'missing-url');
  await dispatcher.flush(1000);
  const missingRow = rowsOf(world, 'OBJ-missing-url')[0];
  assert.equal(missingRow.attempts, 1);
  assert.equal(missingRow.reason, '地址无效');
});

test('序号 5：连接失败与超时可重试 3 次；超时按单次 deadline 中止', async (t) => {
  useFastDelays(t);
  const world = createWorld(t);
  const dispatcher = createNotificationDispatcher({ db: world.db, crypto: world.crypto });
  seedWebhook(world, 'http://127.0.0.1:1/refused');
  dispatchEvent(dispatcher, 'connect-fail');
  await dispatcher.flush(1500);
  const connectRow = rowsOf(world, 'OBJ-connect-fail')[0];
  assert.equal(connectRow.attempts, 3);
  assert.equal(connectRow.result, 'failed');
  assert.equal(connectRow.reason, '连接失败');
  world.db.prepare('UPDATE notification_channels SET enabled = 0').run();

  const hanging = http.createServer(() => {
    /* 保持连接不响应，等待客户端超时中止 */
  });
  await new Promise<void>((resolve) => hanging.listen(0, '127.0.0.1', resolve));
  const port = (hanging.address() as AddressInfo).port;
  t.after(
    () =>
      new Promise<void>((resolve) => {
        hanging.closeAllConnections?.();
        hanging.close(() => resolve());
      }),
  );
  timingModule.setNotificationTimingForTest({ timeoutMs: 60, retryDelaysMs: [10, 10] });
  seedWebhook(world, `http://127.0.0.1:${port}/hang`);
  dispatchEvent(dispatcher, 'timeout');
  await dispatcher.flush(2000);
  const timeoutRow = rowsOf(world, 'OBJ-timeout')[0];
  assert.equal(timeoutRow.attempts, 3);
  assert.equal(timeoutRow.result, 'failed');
  assert.equal(timeoutRow.reason, '连接超时');
});

test('序号 6：SMTP 4xx 临时响应重试成功；5xx 与认证失败只尝试 1 次', async (t) => {
  useFastDelays(t);
  const okWorld = createWorld(t);
  const okDispatcher = createNotificationDispatcher({ db: okWorld.db, crypto: okWorld.crypto });
  const transient = await startSmtpStub({ transientMailReject: { times: 2, code: 451 } });
  t.after(() => transient.close());
  seedEmail(okWorld, transient.port);
  dispatchEvent(okDispatcher, 'smtp-transient');
  await okDispatcher.flush(2000);
  assert.equal(transient.sessions.length, 3);
  const okRow = rowsOf(okWorld, 'OBJ-smtp-transient')[0];
  assert.equal(okRow.result, 'sent');
  assert.equal(okRow.attempts, 3);

  const permWorld = createWorld(t);
  const permanent = await startSmtpStub({ rejectMail: true });
  t.after(() => permanent.close());
  seedEmail(permWorld, permanent.port);
  const permDispatcher = createNotificationDispatcher({
    db: permWorld.db,
    crypto: permWorld.crypto,
  });
  dispatchEvent(permDispatcher, 'smtp-permanent');
  await permDispatcher.flush(1500);
  assert.equal(permanent.sessions.length, 1);
  const failRow = rowsOf(permWorld, 'OBJ-smtp-permanent')[0];
  assert.equal(failRow.result, 'failed');
  assert.equal(failRow.attempts, 1);
  assert.match(failRow.reason, /SMTP 服务器返回 550/);

  const authWorld = createWorld(t);
  const authStub = await startSmtpStub({
    auth: { user: 'u1', password: 'p1' },
    failAuth: true,
  });
  t.after(() => authStub.close());
  seedEmail(authWorld, authStub.port, {
    username: 'u1',
    password: 'p1-secret',
    allowInsecureAuth: true,
  });
  const authDispatcher = createNotificationDispatcher({
    db: authWorld.db,
    crypto: authWorld.crypto,
  });
  dispatchEvent(authDispatcher, 'smtp-auth');
  await authDispatcher.flush(1500);
  assert.equal(authStub.sessions.length, 1, '认证失败不可重试');
  const authRow = rowsOf(authWorld, 'OBJ-smtp-auth')[0];
  assert.equal(authRow.attempts, 1);
  assert.equal(authRow.result, 'failed');
  assert.equal(authRow.reason.includes('p1-secret'), false);
});

test('序号 7：测试通知仍只尝试 1 次', async (t) => {
  const world = createWorld(t);
  const hook = await startHook(t, () => ({ status: 500, body: SENTINEL }));
  const { sendTestNotification } = await import('../src/modules/b3b/notifications/delivery.js');
  const channel = {
    id: 1,
    name: 'test',
    type: 'webhook',
    config: webhookConfig(`${hook.url}/hook`),
  };
  const result = await sendTestNotification({ channel });
  assert.equal(result.ok, false);
  assert.equal(hook.requests.length, 1);
  assert.equal(world.db.prepare('SELECT COUNT(*) AS n FROM notification_deliveries').get()?.n, 0);
});
