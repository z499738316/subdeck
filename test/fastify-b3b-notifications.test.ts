/*
 * B3b-AC-09：notifications 渠道 CRUD/测试/启停与投递分页。
 * 全部使用临时 DATA_DIR、注入投递 stub 与 poisonFetch；断言 0 真实外发。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { decryptCiphertext } from '../src/platform/crypto.js';
import {
  assertNoStore,
  auditRows,
  closeB3b,
  createB3bApp,
  json,
  tableCount,
} from './helpers/b3b-app.ts';
import { seedChannel, seedDelivery, SENTINELS } from './helpers/b3b-seed.ts';
import { poisonFetch } from './helpers/b3b-stubs.ts';

type B3bContext = Awaited<ReturnType<typeof createB3bApp>>;
type Db = B3bContext['db'];
type HttpResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type RequestOptions = {
  body?: unknown;
  headers?: Record<string, string>;
  ifMatch?: string;
  contentType?: string;
};
type Request = (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
type InjectOptions = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: string;
};
type Context = Omit<B3bContext, 'request' | 'app'> & {
  request: Request;
  app: B3bContext['app'] & { inject: (options: InjectOptions) => Promise<HttpResult> };
};
type ChannelRow = {
  id: number;
  config_encrypted: string;
  enabled: number;
  last_test_at: string | null;
};
type ChannelCall = { channel: unknown; payload: unknown };
type StubResult = { ok: boolean; kind: string; status: number; message?: string };
type StubOptions = {
  result?: (channel: unknown, payload: unknown) => StubResult;
  app?: Record<string, unknown>;
};

const SECRET_KEYS = [
  'config',
  'config_encrypted',
  'configEncrypted',
  'allowPrivate',
  'maskedConfig',
  'configKeys',
  'headerValue',
  'signingSecret',
];

function assertNoSecrets(payload: unknown) {
  const text = JSON.stringify(payload);
  assert.ok(!text.includes(SENTINELS.notificationHeader), '响应不得含 secret');
  assert.ok(!text.includes(SENTINELS.notificationToken), '响应不得含 secret');
  for (const key of SECRET_KEYS) {
    assert.ok(!text.includes(`"${key}"`), `响应不得含字段 ${key}`);
  }
}

function channelRow(db: Db, id: number) {
  return db.prepare('SELECT * FROM notification_channels WHERE id = ?').get(Number(id)) as
    ChannelRow | undefined;
}

function requireKey(context: Context): Buffer {
  const key = context.key;
  if (key === null) throw new Error('B3b 临时实例缺少 secret.key');
  return key;
}

function requireChannelRow(db: Db, id: number): ChannelRow {
  const row = channelRow(db, id);
  if (row === undefined) throw new Error('通知渠道行不存在');
  return row;
}

function decryptOrThrow(key: Buffer, payload: string): string {
  const plain = decryptCiphertext(key, payload);
  if (plain === null) throw new Error('通知渠道密文解密失败');
  return plain;
}

async function withStub(options: StubOptions = {}) {
  const calls: ChannelCall[] = [];
  const stub = async (channel: unknown, payload: unknown) => {
    calls.push({ channel, payload });
    return options.result ? options.result(channel, payload) : { ok: true, kind: '', status: 200 };
  };
  const context = (await createB3bApp({ notificationDelivery: stub, ...options.app })) as Context;
  return { ...context, calls, stub };
}

test('N1 列表：掩码/无 config/旧类型不展示且零解密；未登录 401；no-store', async (t) => {
  const context = await withStub();
  t.after(() => closeB3b(context));
  const { db } = context;
  const webhook = seedChannel(db, requireKey(context), { name: 'Hook Webhook' });
  const legacy = seedChannel(db, requireKey(context), {
    name: 'Hook Legacy',
    type: 'slack',
    config: { type: 'slack', url: 'https://legacy.example.test/hook' },
  });

  const list = await context.request('GET', '/api/v1/notification-channels');
  assert.equal(list.statusCode, 200);
  assertNoStore(assert, list);
  const body = json(list);
  assert.equal(body.data.length, 1, '旧类型残留行不出现在列表');
  assertNoSecrets(body);
  assert.equal(body.data[0].id, webhook.id);
  assert.equal(body.data[0].maskedTarget, 'https://hooks.example.test/****');
  assert.equal(body.data[0].hasSecret, true);
  assert.equal(body.data[0].configAvailable, true);
  assert.equal(body.data[0].meta.headerName, 'X-Fixture-Token');
  assert.equal(JSON.stringify(body).includes('Hook Legacy'), false);
  assert.equal(JSON.stringify(body).includes('legacy.example.test'), false);
  const legacyTest = await context.request(
    'POST',
    `/api/v1/notification-channels/${legacy.id}/actions/test`,
  );
  assert.equal(legacyTest.statusCode, 404, '旧类型测试不可达且不写记录');
  assert.equal(tableCount(db, 'notification_deliveries'), 0);
  const legacyDelete = await context.request(
    'DELETE',
    `/api/v1/notification-channels/${legacy.id}`,
  );
  assert.equal(legacyDelete.statusCode, 404, '旧类型删除按不存在返回且不解密');

  const anonymous = await context.app.inject({
    method: 'GET',
    url: '/api/v1/notification-channels',
  });
  assert.equal(anonymous.statusCode, 401);
  assertNoStore(assert, anonymous);
});

async function assertCreateValidation(context: Context) {
  const cases = [
    { name: 'Bad Type', type: 'slack' },
    { name: 'Bad Event', type: 'webhook', url: 'https://hooks.example.test/x', events: ['nope'] },
    { name: 'Loose Bool', type: 'webhook', url: 'https://hooks.example.test/x', enabled: 'true' },
    { name: 'Unknown', type: 'webhook', url: 'https://hooks.example.test/x', nope: 1 },
  ];
  for (const body of cases) {
    const res = await context.request('POST', '/api/v1/notification-channels', { body });
    assert.equal(res.statusCode, 422, `${body.name}: ${res.payload}`);
  }
}

async function assertChannelLimit(context: Context, db: Db) {
  for (let index = 0; index < 9; index += 1) {
    const res = await context.request('POST', '/api/v1/notification-channels', {
      body: { name: `Bulk ${index}`, type: 'webhook', url: `https://hooks.example.test/${index}` },
    });
    assert.equal(res.statusCode, 201, res.payload);
  }
  const eleventh = await context.request('POST', '/api/v1/notification-channels', {
    body: { name: 'Bulk 10', type: 'webhook', url: 'https://hooks.example.test/10' },
  });
  assert.equal(eleventh.statusCode, 409);
  assert.equal(tableCount(db, 'notification_channels'), 10);
}

test('N2 创建：201+Location/密文可解/409 上限与重名/422 严格类型', async (t) => {
  const context = await withStub();
  t.after(() => closeB3b(context));
  const { db } = context;
  const created = await context.request('POST', '/api/v1/notification-channels', {
    body: {
      name: 'Hook A',
      type: 'webhook',
      url: 'https://hooks.example.test/a',
      headerName: 'X-Fixture-Token',
      headerValue: SENTINELS.notificationHeader,
    },
  });
  assert.equal(created.statusCode, 201, created.payload);
  assertNoStore(assert, created);
  assert.match(String(created.headers.location || ''), /^\/api\/v1\/notification-channels\/1$/);
  const payload = json(created);
  assertNoSecrets(payload);
  assert.equal(payload.data.channel.hasSecret, true);
  const row = requireChannelRow(db, payload.data.channel.id);
  assert.ok(row.config_encrypted.startsWith('v1.'));
  assert.ok(!row.config_encrypted.includes(SENTINELS.notificationHeader));
  assert.ok(
    decryptOrThrow(requireKey(context), row.config_encrypted).includes(
      SENTINELS.notificationHeader,
    ),
    '密文必须可用本库 key 解密',
  );

  const duplicate = await context.request('POST', '/api/v1/notification-channels', {
    body: { name: 'Hook A', type: 'webhook', url: 'https://hooks.example.test/duplicate' },
  });
  assert.equal(duplicate.statusCode, 409);
  await assertCreateValidation(context);
  await assertChannelLimit(context, db);

  const audits = auditRows(db, 'notification.create');
  assert.equal(audits.length, 10);
  assert.ok(audits.every((item: { request_id: unknown }) => item.request_id));
  assert.ok(
    !audits.some((item: { detail: unknown }) =>
      String(item.detail).includes(SENTINELS.notificationHeader),
    ),
  );
});

test('N3 局部更新：secret 留空保留/clear* 清除/换类型停用/404/409', async (t) => {
  const context = await withStub();
  t.after(() => closeB3b(context));
  const { db } = context;
  const { id } = seedChannel(db, requireKey(context), { name: 'Hook Update' });

  const renamed = await context.request('PUT', `/api/v1/notification-channels/${id}`, {
    body: { name: 'Hook Update 2' },
  });
  assert.equal(renamed.statusCode, 200, renamed.payload);
  assert.equal(json(renamed).data.channel.hasSecret, true, '留空 secret 必须保留');
  const kept = JSON.parse(
    decryptOrThrow(requireKey(context), requireChannelRow(db, id).config_encrypted),
  );
  assert.equal(kept.headerValue, SENTINELS.notificationHeader);

  const cleared = await context.request('PUT', `/api/v1/notification-channels/${id}`, {
    body: { clearHeaderValue: true },
  });
  assert.equal(cleared.statusCode, 200, cleared.payload);
  assert.equal(json(cleared).data.channel.hasSecret, false);
  const clearedConfig = JSON.parse(
    decryptOrThrow(requireKey(context), requireChannelRow(db, id).config_encrypted),
  );
  assert.equal(clearedConfig.headerValue, '');

  const converted = await context.request('PUT', `/api/v1/notification-channels/${id}`, {
    body: {
      type: 'email',
      host: 'smtp.example.test',
      port: 587,
      from: 'subdeck@example.test',
      to: ['ops@example.test'],
    },
  });
  assert.equal(converted.statusCode, 200, converted.payload);
  assert.equal(json(converted).data.channel.type, 'email');
  assert.equal(json(converted).data.channel.enabled, false, '换类型默认停用');
  assert.equal(requireChannelRow(db, id).enabled, 0);

  const missing = await context.request('PUT', '/api/v1/notification-channels/9999', {
    body: { name: 'Nope' },
  });
  assert.equal(missing.statusCode, 404);

  const { id: otherId } = seedChannel(db, requireKey(context), { name: 'Hook Other' });
  const duplicate = await context.request('PUT', `/api/v1/notification-channels/${otherId}`, {
    body: { name: 'Hook Update 2' },
  });
  assert.equal(duplicate.statusCode, 409);
});

test('N4/N5 删除保留投递；启停严格布尔与旧类型 404', async (t) => {
  const context = await withStub();
  t.after(() => closeB3b(context));
  const { db } = context;
  const { id } = seedChannel(db, requireKey(context), { name: 'Hook Delete' });
  seedDelivery(db, { channelId: id, channelName: 'Hook Delete' });

  const loose = await context.request('PUT', `/api/v1/notification-channels/${id}/enabled`, {
    body: { enabled: 'false' },
  });
  assert.equal(loose.statusCode, 422);
  const disabled = await context.request('PUT', `/api/v1/notification-channels/${id}/enabled`, {
    body: { enabled: false },
  });
  assert.equal(disabled.statusCode, 200);
  assert.equal(json(disabled).data.channel.enabled, false);
  assert.equal(requireChannelRow(db, id).enabled, 0);

  const legacy = seedChannel(db, requireKey(context), {
    name: 'Hook Legacy Enable',
    type: 'slack',
    config: { type: 'slack', url: 'https://legacy.example.test/hook' },
  });
  const legacyEnable = await context.request(
    'PUT',
    `/api/v1/notification-channels/${legacy.id}/enabled`,
    { body: { enabled: true } },
  );
  assert.equal(legacyEnable.statusCode, 404);
  assert.equal(requireChannelRow(db, legacy.id).enabled, 1, '旧类型启停请求零副作用');

  const deleted = await context.request('DELETE', `/api/v1/notification-channels/${id}`);
  assert.equal(deleted.statusCode, 204);
  assertNoStore(assert, deleted);
  assert.equal(channelRow(db, id), undefined);
  assert.equal(tableCount(db, 'notification_deliveries'), 1, '投递历史必须保留');
  const again = await context.request('DELETE', `/api/v1/notification-channels/${id}`);
  assert.equal(again.statusCode, 404);
});

test('N6/N7 测试：注入 stub 1 次、0 真实外发、失败仍 200、429 限流、审计无 secret', async (t) => {
  let now = 1_000_000;
  const context = await withStub({ app: { rateLimitNow: () => now } });
  t.after(() => closeB3b(context));
  const { db, calls } = context;
  const { id } = seedChannel(db, requireKey(context), { name: 'Hook Test' });
  const poison = poisonFetch();
  t.after(() => poison.restore());

  const saved = await context.request('POST', `/api/v1/notification-channels/${id}/actions/test`);
  assert.equal(saved.statusCode, 200, saved.payload);
  assert.equal(json(saved).data.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(poison.calls.length, 0);
  assert.equal(tableCount(db, 'notification_deliveries'), 1);
  assert.ok(requireChannelRow(db, id).last_test_at);

  const draft = await context.request('POST', '/api/v1/notification-channels/actions/test', {
    body: {
      name: 'Draft Hook',
      type: 'webhook',
      url: 'https://hooks.example.test/draft',
      headerName: 'X-Draft',
      headerValue: 'draft-secret',
    },
  });
  assert.equal(draft.statusCode, 200, draft.payload);
  assert.equal(calls.length, 2);
  assert.equal(poison.calls.length, 0);
  const draftMissing = await context.request('POST', '/api/v1/notification-channels/actions/test', {
    body: { id: 9999, name: 'Nope', type: 'webhook', url: 'https://hooks.example.test/x' },
  });
  assert.equal(draftMissing.statusCode, 404);

  const audits = auditRows(db, 'notification.test');
  assert.equal(audits.length, 2, '成功测试各写一条审计；404 不写');
  assert.ok(
    audits.every((row: { detail: unknown }) => !String(row.detail).includes('draft-secret')),
  );

  now += 1;
  const limited = [];
  for (let index = 0; index < 9; index += 1) {
    limited.push(await context.request('POST', `/api/v1/notification-channels/${id}/actions/test`));
  }
  assert.ok(limited.every((res) => res.statusCode === 200));
  assert.equal(limited.length, 9);
  const blocked = await context.request('POST', `/api/v1/notification-channels/${id}/actions/test`);
  assert.equal(blocked.statusCode, 429);
  assert.match(String(blocked.headers['retry-after'] || ''), /^\d+$/);
});

test('失败投递：200 {ok:false}、delivery failed、reason 脱敏', async (t) => {
  const context = await withStub({
    result: () => ({
      ok: false,
      kind: 'blocked_private',
      status: 0,
      message: '已被安全策略阻止 https://secret.example.test/x?token=abc',
    }),
  });
  t.after(() => closeB3b(context));
  const { db, calls } = context;
  const { id } = seedChannel(db, requireKey(context), { name: 'Hook Fail' });
  const res = await context.request('POST', `/api/v1/notification-channels/${id}/actions/test`);
  assert.equal(res.statusCode, 200);
  const body = json(res);
  assert.equal(body.data.ok, false);
  assert.equal(body.data.errorKind, 'blocked_private');
  assert.ok(!body.data.message.includes('secret.example.test'), 'message 不得回显 URL');
  assert.equal(calls.length, 1);
  const delivery = db
    .prepare('SELECT * FROM notification_deliveries ORDER BY id DESC LIMIT 1')
    .get();
  assert.ok(delivery);
  assert.equal(delivery.result, 'failed');
  assert.ok(!String(delivery.reason).includes('secret.example.test'));
});

test('N8 投递分页：默认 50、meta.retentionDays、limit 422、空 totalPages=1、删除渠道保留快照名', async (t) => {
  const context = await withStub();
  t.after(() => closeB3b(context));
  const { db } = context;
  seedChannel(db, requireKey(context), { name: 'Hook Deliveries' });
  const nowIso = new Date().toISOString();
  for (let index = 0; index < 55; index += 1) {
    seedDelivery(db, { created_at: nowIso, channelName: `Snapshot ${index}` });
  }

  const first = await context.request('GET', '/api/v1/notification-deliveries');
  assert.equal(first.statusCode, 200);
  assertNoStore(assert, first);
  const page1 = json(first);
  assert.equal(page1.data.length, 50);
  assert.equal(page1.pagination.total, 55);
  assert.equal(page1.pagination.totalPages, 2);
  assert.equal(page1.pagination.hasMore, true);
  assert.equal(page1.meta.retentionDays, 30);
  assert.equal(page1.data[0].eventLabel, '来源同步失败');

  const page2 = await context.request('GET', '/api/v1/notification-deliveries?page=2');
  assert.equal(json(page2).data.length, 5);
  assert.equal(json(page2).pagination.hasMore, false);

  const limit = await context.request('GET', '/api/v1/notification-deliveries?limit=10');
  assert.equal(limit.statusCode, 422);
  assert.equal(json(limit).error.code, 'unknown_query_parameter');

  const { id } = seedChannel(db, requireKey(context), { name: 'Hook Gone' });
  seedDelivery(db, { created_at: nowIso, channelId: id, channelName: 'Gone Snapshot' });
  await context.request('DELETE', `/api/v1/notification-channels/${id}`);
  const afterDelete = await context.request('GET', '/api/v1/notification-deliveries?pageSize=200');
  assert.ok(
    json(afterDelete).data.some(
      (item: { channelName: string }) => item.channelName === 'Gone Snapshot',
    ),
    '删除渠道后投递保留快照名',
  );

  const empty = (await createB3bApp()) as Context;
  t.after(() => closeB3b(empty));
  const emptyList = await empty.request('GET', '/api/v1/notification-deliveries');
  assert.deepEqual(json(emptyList).data, []);
  assert.equal(json(emptyList).pagination.totalPages, 1);
});

test('旧 PATCH 方法 405 + Allow；无 PATCH 契约', async (t) => {
  const context = await withStub();
  t.after(() => closeB3b(context));
  const { db } = context;
  const { id } = seedChannel(db, requireKey(context), { name: 'Hook Patch' });
  const patched = await context.request('PATCH', `/api/v1/notification-channels/${id}/enabled`, {
    body: { enabled: true },
  });
  assert.equal(patched.statusCode, 405);
  assert.match(String(patched.headers.allow || ''), /PUT/);
});

test('4.10.0 事件枚举：20 项白名单、原 10 项顺序不变、新事件有中文标签', async () => {
  const { NOTIFICATION_EVENTS, DEFAULT_CHANNEL_EVENTS, EVENT_LABELS } =
    await import('../src/modules/b3b/notifications/channels.js');
  assert.equal(NOTIFICATION_EVENTS.length, 20);
  assert.deepEqual([...DEFAULT_CHANNEL_EVENTS], NOTIFICATION_EVENTS.slice(0, 10));
  const newEvents = NOTIFICATION_EVENTS.slice(10);
  assert.deepEqual(newEvents, [
    'host_offline',
    'host_recovered',
    'host_threshold_alert',
    'service_cert_expiring',
    'aggregate_expiring',
    'aggregate_expired',
    'backup_succeeded',
    'backup_failed',
    'subscription_nodes_dropped',
    'resource_changed',
  ]);
  for (const event of newEvents) {
    assert.equal(typeof EVENT_LABELS[event], 'string', `${event} 缺中文标签`);
    assert.ok(EVENT_LABELS[event].length > 0);
  }
});

test('4.8.0 事件保存：新建渠道默认只勾原 10 项、新事件可保存', async (t) => {
  const { NOTIFICATION_EVENTS, DEFAULT_CHANNEL_EVENTS } =
    await import('../src/modules/b3b/notifications/channels.js');
  const context = await withStub();
  t.after(() => closeB3b(context));
  const defaults = await context.request('POST', '/api/v1/notification-channels', {
    body: { name: 'Hook Default', type: 'webhook', url: 'https://hooks.example.test/d' },
  });
  assert.equal(defaults.statusCode, 201, defaults.payload);
  assert.deepEqual(json(defaults).data.channel.events, [...DEFAULT_CHANNEL_EVENTS]);
  assert.ok(!json(defaults).data.channel.events.includes('host_offline'));

  const all = await context.request('POST', '/api/v1/notification-channels', {
    body: {
      name: 'Hook All',
      type: 'webhook',
      url: 'https://hooks.example.test/all',
      events: [...NOTIFICATION_EVENTS],
    },
  });
  assert.equal(all.statusCode, 201, all.payload);
  assert.deepEqual(json(all).data.channel.events, [...NOTIFICATION_EVENTS]);

  const one = await context.request('POST', '/api/v1/notification-channels', {
    body: {
      name: 'Hook New',
      type: 'webhook',
      url: 'https://hooks.example.test/new',
      events: ['host_offline', 'aggregate_expired'],
    },
  });
  assert.equal(one.statusCode, 201, one.payload);
  assert.deepEqual(json(one).data.channel.events, ['host_offline', 'aggregate_expired']);

  const tooMany = await context.request('POST', '/api/v1/notification-channels', {
    body: {
      name: 'Hook Overflow',
      type: 'webhook',
      url: 'https://hooks.example.test/overflow',
      events: [...NOTIFICATION_EVENTS, 'host_offline'],
    },
  });
  assert.equal(tooMany.statusCode, 422, tooMany.payload);
});

test('4.8.0 备份事件可保存且默认不订阅', async (t) => {
  const context = await withStub();
  t.after(() => closeB3b(context));
  const backup = await context.request('POST', '/api/v1/notification-channels', {
    body: {
      name: 'Hook Backup',
      type: 'webhook',
      url: 'https://hooks.example.test/backup',
      events: ['backup_succeeded', 'backup_failed'],
    },
  });
  assert.equal(backup.statusCode, 201, backup.payload);
  assert.deepEqual(json(backup).data.channel.events, ['backup_succeeded', 'backup_failed']);
  const defaults = await context.request('POST', '/api/v1/notification-channels', {
    body: { name: 'Hook No Backup', type: 'webhook', url: 'https://hooks.example.test/nb' },
  });
  assert.equal(defaults.statusCode, 201, defaults.payload);
  assert.ok(!json(defaults).data.channel.events.includes('backup_succeeded'));
  assert.ok(!json(defaults).data.channel.events.includes('backup_failed'));
});

test('F-05 渠道事件数组按首次出现去重', async (t) => {
  const context = await withStub();
  t.after(() => closeB3b(context));
  const duplicate = await context.request('POST', '/api/v1/notification-channels', {
    body: {
      name: 'Hook Duplicate',
      type: 'webhook',
      url: 'https://hooks.example.test/duplicate',
      events: ['host_offline', 'host_offline', 'aggregate_expired', 'host_offline'],
    },
  });
  assert.equal(duplicate.statusCode, 201, duplicate.payload);
  assert.deepEqual(json(duplicate).data.channel.events, ['host_offline', 'aggregate_expired']);
});

test('feishu-card 契约：创建/更新 2xx 回显，未知格式 422', async (t) => {
  const context = await withStub();
  t.after(() => closeB3b(context));
  const { db } = context;

  const created = await context.request('POST', '/api/v1/notification-channels', {
    body: {
      name: 'Hook Card',
      type: 'webhook',
      url: 'https://hooks.example.test/card',
      bodyFormat: 'feishu-card',
    },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const view = json(created).data.channel;
  assert.equal(view.meta.bodyFormat, 'feishu-card');
  assert.equal(view.meta.hasBodyTemplate, false);
  const id = view.id;
  const stored = JSON.parse(
    decryptOrThrow(requireKey(context), requireChannelRow(db, id).config_encrypted),
  );
  assert.equal(stored.bodyFormat, 'feishu-card');
  assert.equal(stored.bodyTemplate, undefined);

  const kept = await context.request('PUT', `/api/v1/notification-channels/${id}`, {
    body: { name: 'Hook Card 2' },
  });
  assert.equal(kept.statusCode, 200, kept.payload);
  assert.equal(json(kept).data.channel.meta.bodyFormat, 'feishu-card');

  const bad = await context.request('POST', '/api/v1/notification-channels', {
    body: {
      name: 'Hook Xml',
      type: 'webhook',
      url: 'https://hooks.example.test/xml',
      bodyFormat: 'xml',
    },
  });
  assert.equal(bad.statusCode, 422, bad.payload);
});
