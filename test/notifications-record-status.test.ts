/*
 * B 批 2/3 M9：新记录统一 sent/failed/skipped、旧 success 兼容读取、真实 duration/attempts 与 GET API。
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
const { closeB3b, createB3bApp, json } = await import('./helpers/b3b-app.ts');
const { seedChannel } = await import('./helpers/b3b-seed.ts');

function createWorld(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-record-status-'));
  fs.chmodSync(dir, 0o700);
  const keyPath = path.join(dir, 'secret.key');
  const key = generateSecretKey(keyPath);
  const { db } = initDb({ dataDir: dir });
  const b3bCrypto = createB3bCrypto(keyPath);
  const world = {
    key,
    db,
    crypto: { decryptSecret: (value: unknown) => b3bCrypto.decryptSecret(String(value)) },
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

async function startHook(t: TestContext, status: number): Promise<{ url: string }> {
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(status, { 'content-type': 'application/json' });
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
  return { url: `http://127.0.0.1:${port}` };
}

test('正式派发新记录结果为 sent/failed，attempts 与 duration_ms 为真实值（非恒 0/1）', async (t) => {
  const world = createWorld(t);
  const okHook = await startHook(t, 200);
  const failHook = await startHook(t, 404);
  seedChannel(world.db, world.key, {
    name: 'ok',
    type: 'webhook',
    enabled: 1,
    events: ['mcp_check_failed'],
    config: { type: 'webhook', url: `${okHook.url}/ok` },
  });
  const dispatcher = createNotificationDispatcher({ db: world.db, crypto: world.crypto });
  dispatcher.dispatch({
    eventType: 'mcp_check_failed',
    eventKey: 'record-ok',
    objectName: '对象成功',
    title: '标题',
    message: '正文',
  });
  await dispatcher.flush(1500);
  const okRow = world.db
    .prepare("SELECT * FROM notification_deliveries WHERE object_name = '对象成功'")
    .get() as { result: string; attempts: number; duration_ms: number };
  assert.equal(okRow.result, 'sent');
  assert.equal(okRow.attempts, 1);
  assert.ok(Number.isInteger(okRow.duration_ms) && okRow.duration_ms >= 0);

  world.db.prepare('UPDATE notification_channels SET enabled = 0').run();
  seedChannel(world.db, world.key, {
    name: 'fail',
    type: 'webhook',
    enabled: 1,
    events: ['mcp_check_failed'],
    config: { type: 'webhook', url: `${failHook.url}/fail` },
  });
  dispatcher.dispatch({
    eventType: 'mcp_check_failed',
    eventKey: 'record-fail',
    objectName: '对象失败',
    title: '标题',
    message: '正文',
  });
  await dispatcher.flush(1500);
  const failRow = world.db
    .prepare("SELECT * FROM notification_deliveries WHERE object_name = '对象失败'")
    .get() as { result: string; attempts: number; duration_ms: number; reason: string };
  assert.equal(failRow.result, 'failed');
  assert.equal(failRow.attempts, 1);
  assert.equal(failRow.reason, 'HTTP 404');
  const legacyResults = world.db
    .prepare("SELECT COUNT(*) AS n FROM notification_deliveries WHERE result = 'success'")
    .get() as { n: number };
  assert.equal(Number(legacyResults.n), 0, '新写入不再产生 success');
});

test('GET 投递记录兼容历史 success/sent/failed/skipped/空值/未知值，返回真实 attempts/durationMs', async (t) => {
  const context = (await createB3bApp()) as Awaited<ReturnType<typeof createB3bApp>>;
  t.after(() => closeB3b(context));
  const nowIso = new Date().toISOString();
  const mixed: Array<[string, number, number]> = [
    ['success', 1, 120],
    ['sent', 2, 1250],
    ['failed', 3, 5100],
    ['skipped', 0, 0],
    ['', 0, 0],
    ['mystery', 1, 42],
  ];
  const insert = context.db.prepare(
    `INSERT INTO notification_deliveries
      (created_at, event_type, object_name, channel_id, channel_name, result, reason, attempts, duration_ms)
     VALUES (?, 'mcp_check_failed', ?, 1, '主渠道', ?, '', ?, ?)`,
  );
  for (const [result, attempts, durationMs] of mixed) {
    insert.run(nowIso, `history-${result || 'empty'}`, result, attempts, durationMs);
  }
  const res = await context.request('GET', '/api/v1/notification-deliveries?pageSize=50');
  assert.equal(res.statusCode, 200, res.payload);
  const items = json(res).data as Array<{
    result: string;
    attempts: number;
    durationMs: number;
    objectName: string;
  }>;
  assert.equal(items.length, 6);
  const byName = new Map(items.map((item) => [item.objectName, item]));
  assert.equal(byName.get('history-success')?.result, 'success', '旧数据保留并可读');
  assert.equal(byName.get('history-success')?.attempts, 1);
  assert.equal(byName.get('history-success')?.durationMs, 120);
  assert.equal(byName.get('history-sent')?.result, 'sent');
  assert.equal(byName.get('history-sent')?.attempts, 2);
  assert.equal(byName.get('history-sent')?.durationMs, 1250);
  assert.equal(byName.get('history-failed')?.durationMs, 5100);
  assert.equal(byName.get('history-skipped')?.attempts, 0);
  assert.equal(byName.get('history-skipped')?.durationMs, 0);
  assert.equal(byName.get('history-empty')?.result, '');
  assert.equal(byName.get('history-mystery')?.result, 'mystery');
  const rawSuccess = context.db
    .prepare("SELECT COUNT(*) AS n FROM notification_deliveries WHERE result = 'success'")
    .get() as { n: number };
  assert.equal(Number(rawSuccess.n), 1, '历史 success 不被改写');
});
