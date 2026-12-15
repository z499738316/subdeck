/*
 * B 批 2/3 M3：旧下线类型不投递、不解密配置、不产生发送记录；可用渠道判断过滤旧类型。
 */
import assert from 'node:assert/strict';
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
const { hasServiceDownChannel } = await import('../src/modules/b4/monitors/store.js');
const { seedChannel } = await import('./helpers/b3b-seed.ts');
const { createB4App, closeB4, json } = await import('./helpers/b4-app.ts');

function createWorld(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-notify-legacy-'));
  fs.chmodSync(dir, 0o700);
  const keyPath = path.join(dir, 'secret.key');
  const key = generateSecretKey(keyPath);
  const { db } = initDb({ dataDir: dir });
  const b3bCrypto = createB3bCrypto(keyPath);
  const decryptCalls: string[] = [];
  const world = {
    dir,
    key,
    db,
    decryptCalls,
    crypto: {
      decryptSecret: (value: unknown) => {
        decryptCalls.push(String(value));
        return b3bCrypto.decryptSecret(String(value));
      },
    },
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

async function startServer(t: TestContext): Promise<{ url: string; hits: number[] }> {
  const hits: number[] = [];
  const server = http.createServer((req, res) => {
    hits.push(1);
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  );
  return { url: `http://127.0.0.1:${port}`, hits };
}

test('派发只选 webhook/email：旧类型渠道不发请求、不写记录、不解密；新渠道正常收到', async (t) => {
  const world = createWorld(t);
  const legacyServer = await startServer(t);
  const webhookServer = await startServer(t);
  const legacy = seedChannel(world.db, world.key, {
    name: 'Legacy Slack',
    type: 'slack',
    enabled: 1,
    events: ['mcp_check_failed'],
    config: { type: 'slack', url: `${legacyServer.url}/legacy` },
  });
  const legacyCipher = world.db
    .prepare('SELECT config_encrypted FROM notification_channels WHERE id = ?')
    .get(legacy.id)?.config_encrypted;
  const webhook = seedChannel(world.db, world.key, {
    name: 'Webhook',
    type: 'webhook',
    enabled: 1,
    events: ['mcp_check_failed'],
    config: { type: 'webhook', url: `${webhookServer.url}/hook` },
  });
  const dispatcher = createNotificationDispatcher({ db: world.db, crypto: world.crypto });
  dispatcher.dispatch({
    eventType: 'mcp_check_failed',
    eventKey: 'legacy-1',
    objectName: '对象',
    title: '标题',
    message: '正文',
  });
  await dispatcher.flush(1500);
  assert.equal(legacyServer.hits.length, 0, '旧类型绝不发起网络请求');
  assert.equal(webhookServer.hits.length, 1, '支持类型正常投递');
  const rows = world.db
    .prepare('SELECT * FROM notification_deliveries ORDER BY id ASC')
    .all() as Array<{ result: string; channel_id: number; event_type: string }>;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].channel_id, webhook.id);
  assert.equal(rows[0].result, 'sent');
  assert.ok(legacyCipher);
  assert.equal(world.decryptCalls.includes(String(legacyCipher)), false, '旧类型配置不得解密');
  const legacyRow = world.db
    .prepare('SELECT enabled, type FROM notification_channels WHERE id = ?')
    .get(legacy.id);
  assert.equal(legacyRow?.type, 'slack');
  assert.equal(legacyRow?.enabled, 1, '不通过迁移清洗存量旧行');
});

test('旧类型单独存在时派发零请求零记录；可用渠道判断不把旧类型计为有效渠道', async (t) => {
  const world = createWorld(t);
  const legacyServer = await startServer(t);
  seedChannel(world.db, world.key, {
    name: 'Legacy Only',
    type: 'slack',
    enabled: 1,
    events: ['service_down', 'mcp_check_failed'],
    config: { type: 'slack', url: `${legacyServer.url}/legacy` },
  });
  const dispatcher = createNotificationDispatcher({ db: world.db, crypto: world.crypto });
  const result = dispatcher.dispatch({
    eventType: 'mcp_check_failed',
    eventKey: 'legacy-only',
    objectName: '对象',
    title: '标题',
    message: '正文',
  });
  await dispatcher.flush(1000);
  assert.equal(result.queued, 0);
  assert.equal(legacyServer.hits.length, 0);
  assert.equal(
    Number(
      (world.db.prepare('SELECT COUNT(*) AS n FROM notification_deliveries').get() as { n: number })
        .n,
    ),
    0,
    '旧类型不产生成功或失败记录',
  );
  assert.equal(hasServiceDownChannel(world.db), false, '旧类型不计为可用渠道');

  seedChannel(world.db, world.key, {
    name: 'Mail Down',
    type: 'email',
    enabled: 1,
    events: ['service_down'],
    config: {
      type: 'email',
      host: '127.0.0.1',
      port: 25,
      from: 'a@example.test',
      to: ['b@example.test'],
    },
  });
  assert.equal(hasServiceDownChannel(world.db), true, '仅 webhook/email 计为可用渠道');
});

test('监控列表 notifyMissing：旧类型启用渠道不满足通知条件', async (t) => {
  const ctx = await createB4App();
  t.after(() => closeB4(ctx));
  const create = await ctx.request('POST', '/api/v1/monitors', {
    body: { name: 'M1', type: 'http', target: 'http://192.0.2.7:8080/', notifyEnabled: true },
  });
  assert.equal(create.statusCode, 201, create.payload);
  const before = json(await ctx.request('GET', '/api/v1/monitors')).meta.notifyMissing;
  assert.equal(before, true);
  const key = ctx.key;
  assert.ok(key);
  seedChannel(ctx.db, key, {
    name: 'Old Slack',
    type: 'slack',
    enabled: 1,
    events: ['service_down'],
    config: { type: 'slack', url: 'http://127.0.0.1:1/legacy' },
  });
  const withLegacy = json(await ctx.request('GET', '/api/v1/monitors')).meta.notifyMissing;
  assert.equal(withLegacy, true, '旧类型不计入可用渠道');
  void ctx.app;
});
