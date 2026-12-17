/*
 * B 批 2/3 M4：Webhook clearUrl / clearHeaderName 显式清空、契约字段与校验回归。
 * 临时 DATA_DIR + 注入投递 stub / poisonFetch；不真实外发。
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

const { decryptCiphertext } = await import('../src/platform/crypto.js');
const { createB3bCrypto } = await import('../src/modules/b3b/crypto.js');
const { createNotificationDispatcher } = await import('../src/modules/b6a/notifications.js');
const { closeB3b, createB3bApp, json, auditRows } = await import('./helpers/b3b-app.ts');
const { seedChannel, SENTINELS } = await import('./helpers/b3b-seed.ts');
const { poisonFetch } = await import('./helpers/b3b-stubs.ts');
const { SCHEMAS } = await import('../src/http/fastify/contracts/notifications-contracts.js');

type Context = Awaited<ReturnType<typeof createB3bApp>>;
function decryptConfig(context: Context, id: number) {
  const key = context.key;
  assert.ok(key);
  const row = context.db
    .prepare('SELECT config_encrypted FROM notification_channels WHERE id = ?')
    .get(id) as { config_encrypted: string };
  const plain = decryptCiphertext(key, row.config_encrypted);
  assert.ok(plain !== null);
  return JSON.parse(plain) as Record<string, string>;
}

async function seedWebhook(context: Context, name = 'Hook Clear') {
  const channel = seedChannel(context.db, context.key as Buffer, {
    name,
    type: 'webhook',
    enabled: 1,
    events: ['mcp_check_failed'],
    config: {
      type: 'webhook',
      url: 'https://old.example.test/hook?token=old-secret-token',
      headerName: 'X-Auth',
      headerValue: SENTINELS.notificationHeader,
      signingSecret: 'signing-secret-0123456789',
    },
  });
  return channel.id;
}

function assertNoSecretPayload(payload: unknown) {
  const text = JSON.stringify(payload);
  assert.equal(text.includes('old-secret-token'), false);
  assert.equal(text.includes(SENTINELS.notificationHeader), false);
  assert.equal(text.includes('signing-secret-0123456789'), false);
  assert.equal(text.includes('config_encrypted'), false);
}

test('clearUrl：省略保持旧值；清空后保存成功且不可发送（测试返回可读结果）', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const id = await seedWebhook(context);
  const renamed = await context.request('PUT', `/api/v1/notification-channels/${id}`, {
    body: { name: '改名' },
  });
  assert.equal(renamed.statusCode, 200, renamed.payload);
  assert.equal(
    decryptConfig(context, id).url,
    'https://old.example.test/hook?token=old-secret-token',
  );

  const cleared = await context.request('PUT', `/api/v1/notification-channels/${id}`, {
    body: { clearUrl: true },
  });
  assert.equal(cleared.statusCode, 200, cleared.payload);
  const view = json(cleared).data.channel;
  assert.equal(view.maskedTarget, '');
  assert.equal(view.sendable, false);
  assert.equal(view.hasSecret, true, '仅清 URL 不联动清除其他凭据');
  const config = decryptConfig(context, id);
  assert.equal(config.url, '');
  assert.equal(config.headerName, 'X-Auth');
  assert.equal(config.headerValue, SENTINELS.notificationHeader);
  assertNoSecretPayload(cleared.payload);
  const listed = await context.request('GET', '/api/v1/notification-channels');
  assertNoSecretPayload(listed.payload);

  const poison = poisonFetch();
  t.after(() => poison.restore());
  const testRes = await context.request('POST', `/api/v1/notification-channels/${id}/actions/test`);
  assert.equal(testRes.statusCode, 200, testRes.payload);
  assert.equal(json(testRes).data.ok, false);
  assert.equal(json(testRes).data.errorKind, 'invalid_url');
  assert.match(String(json(testRes).data.message), /测试失败/);
  assert.equal(poison.calls.length, 0, '清空 URL 后不建立任何连接');
  const rows = context.db
    .prepare('SELECT result, reason, attempts FROM notification_deliveries WHERE event_type = ?')
    .all('test') as Array<{ result: string; reason: string; attempts: number }>;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].result, 'failed');
  assert.match(rows[0].reason, /地址无效/);
  assert.equal(rows[0].attempts, 1);
});

test('clearUrl：清空后派发返回地址无效不建连；同时给新 URL 以新值为准；重填恢复可发送', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const id = await seedWebhook(context, '清空派发');
  await context.request('PUT', `/api/v1/notification-channels/${id}`, { body: { clearUrl: true } });
  const poison = poisonFetch();
  t.after(() => poison.restore());
  const dispatcher = createNotificationDispatcher({
    db: context.db,
    crypto: {
      decryptSecret: (value: unknown) =>
        createB3bCrypto(path.join(context.dir, 'secret.key')).decryptSecret(String(value)),
    },
  });
  dispatcher.dispatch({
    eventType: 'mcp_check_failed',
    eventKey: 'cleared-url',
    objectName: '对象',
    title: '标题',
    message: '正文',
  });
  await dispatcher.flush(1000);
  const dispatched = context.db
    .prepare(
      "SELECT result, reason, attempts FROM notification_deliveries WHERE object_name = '对象'",
    )
    .get() as { result: string; reason: string; attempts: number };
  assert.equal(dispatched.result, 'failed');
  assert.equal(dispatched.reason, '地址无效');
  assert.equal(dispatched.attempts, 1);
  assert.equal(poison.calls.length, 0);

  const replaced = await context.request('PUT', `/api/v1/notification-channels/${id}`, {
    body: { clearUrl: true, url: 'https://new.example.test/hook/' },
  });
  assert.equal(replaced.statusCode, 200, replaced.payload);
  assert.equal(decryptConfig(context, id).url, 'https://new.example.test/hook');
  assert.equal(json(replaced).data.channel.maskedTarget, 'https://new.example.test/****');
  assert.equal(json(replaced).data.channel.sendable, true);
  await context.request('PUT', `/api/v1/notification-channels/${id}`, { body: { clearUrl: true } });
  const refill = await context.request('PUT', `/api/v1/notification-channels/${id}`, {
    body: { url: 'https://restored.example.test/notify' },
  });
  assert.equal(refill.statusCode, 200);
  assert.equal(decryptConfig(context, id).url, 'https://restored.example.test/notify');
  assert.equal(json(refill).data.channel.sendable, true);
});

test('新建仍要求合法 URL；保留头、非法头与控制字符仍 422', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const rejects: Array<Record<string, unknown>> = [
    { name: '无地址', type: 'webhook' },
    { name: '非法', type: 'webhook', url: 'ftp://example.test/x' },
    { name: '带账号', type: 'webhook', url: 'https://u:p@example.test/x' },
    {
      name: '保留头',
      type: 'webhook',
      url: 'https://example.test/x',
      headerName: 'x-subdeck-signature',
      headerValue: 'v',
    },
    {
      name: '非法头',
      type: 'webhook',
      url: 'https://example.test/x',
      headerName: 'X Bad',
      headerValue: 'v',
    },
    {
      name: '控制字符',
      type: 'webhook',
      url: 'https://example.test/x',
      headerName: 'X-Good',
      headerValue: 'v\r\nX-Injected: 1',
    },
  ];
  for (const body of rejects) {
    const res = await context.request('POST', '/api/v1/notification-channels', { body });
    assert.equal(res.statusCode, 422, `${String(body.name)}: ${res.payload}`);
  }
});

test('清空 URL 后再次编辑不填 URL 422；未知字段 422；契约含 clearHeaderName', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const id = await seedWebhook(context, '清空后重编');
  await context.request('PUT', `/api/v1/notification-channels/${id}`, { body: { clearUrl: true } });
  const missing = await context.request('PUT', `/api/v1/notification-channels/${id}`, {
    body: { name: '仍无地址' },
  });
  assert.equal(missing.statusCode, 422, missing.payload);
  assert.ok(
    json(missing).error.fieldErrors.some((item: { path: string; message: string }) =>
      /地址/.test(item.message),
    ),
  );
  const unknownField = await context.request('PUT', `/api/v1/notification-channels/${id}`, {
    body: { unknownField: true },
  });
  assert.equal(unknownField.statusCode, 422);
  const updateSchema = JSON.parse(JSON.stringify(SCHEMAS.NotificationChannelUpdate)) as {
    properties: { clearHeaderName?: { type?: string } };
  };
  assert.equal(updateSchema.properties.clearHeaderName?.type, 'boolean');
});

test('clearHeaderName：同时清除名称与头值；新值覆盖；不残留且审计无秘密', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const id = await seedWebhook(context, 'Header Clear');
  const cleared = await context.request('PUT', `/api/v1/notification-channels/${id}`, {
    body: { clearHeaderName: true },
  });
  assert.equal(cleared.statusCode, 200, cleared.payload);
  const view = json(cleared).data.channel;
  assert.equal(view.meta.headerName, '');
  assert.equal(view.meta.hasHeaderValue, false);
  assert.equal(view.hasSecret, false);
  const config = decryptConfig(context, id);
  assert.equal(Boolean(config.headerName), false);
  assert.equal(Boolean(config.headerValue), false);
  assertNoSecretPayload(cleared.payload);

  const both = await context.request('PUT', `/api/v1/notification-channels/${id}`, {
    body: { clearHeaderName: true, headerName: 'X-New', headerValue: 'new-secret-value' },
  });
  assert.equal(both.statusCode, 200, both.payload);
  assert.equal(decryptConfig(context, id).headerName, 'X-New');
  assert.equal(decryptConfig(context, id).headerValue, 'new-secret-value');
  assert.equal(json(both).data.channel.meta.hasHeaderValue, true);
  assert.equal(JSON.stringify(both.payload).includes('new-secret-value'), false);

  const nameOnly = await context.request('PUT', `/api/v1/notification-channels/${id}`, {
    body: { clearHeaderName: true, headerName: 'X-OnlyName' },
  });
  assert.equal(nameOnly.statusCode, 200, nameOnly.payload);
  assert.equal(decryptConfig(context, id).headerName, 'X-OnlyName');
  assert.equal(Boolean(decryptConfig(context, id).headerValue), false, '清空后给新名称不保留旧值');
  const valueOnly = await context.request('PUT', `/api/v1/notification-channels/${id}`, {
    body: { clearHeaderName: true, headerValue: 'orphan-value' },
  });
  assert.equal(valueOnly.statusCode, 422, valueOnly.payload);
  const audits = auditRows(context.db, 'notification.update');
  assert.ok(audits.length >= 3);
  assert.equal(JSON.stringify(audits).includes('new-secret-value'), false);
  assert.equal(JSON.stringify(audits).includes(SENTINELS.notificationHeader), false);
});

test('omit fields 保持旧值：headerName/headerValue/签名密钥不清时保留，保留头校验大小写不敏感', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const id = await seedWebhook(context, 'Keep Secrets');
  const kept = await context.request('PUT', `/api/v1/notification-channels/${id}`, {
    body: { name: '保留全部', events: ['book_source_check_failed'] },
  });
  assert.equal(kept.statusCode, 200, kept.payload);
  const config = decryptConfig(context, id);
  assert.equal(config.url, 'https://old.example.test/hook?token=old-secret-token');
  assert.equal(config.headerName, 'X-Auth');
  assert.equal(config.headerValue, SENTINELS.notificationHeader);
  assert.equal(config.signingSecret, 'signing-secret-0123456789');
  for (const headerName of ['X-SubDeck-Signature', 'x-subdeck-timestamp', 'X-SUBDECK-SIGNATURE']) {
    const res = await context.request('PUT', `/api/v1/notification-channels/${id}`, {
      body: { headerName, headerValue: 'v' },
    });
    assert.equal(res.statusCode, 422, `${headerName}: ${res.payload}`);
  }
});
