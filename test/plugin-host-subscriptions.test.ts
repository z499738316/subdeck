import assert from 'node:assert/strict';
import test from 'node:test';
import { dispatchHostApi } from '../src/modules/plugin-host/host-api.js';
import type {
  HostSubscriptionProjection,
  HostSubscriptionsPort,
} from '../src/modules/plugin-host/host-subscriptions.js';
import { subscriptionIdForName } from '../src/modules/b3b/subscription-id.js';
import {
  auditDetails,
  createSubscriptionHostHarness,
  createSubscriptionViaHost,
  errorCodeOf,
  errorStatusOf,
  fieldErrorsOf,
  type JsonRecord,
  type SubscriptionHostHarness,
} from './helpers/plugin-host-subscriptions.ts';

const PROJECTION_KEYS = [
  'displayName',
  'enabled',
  'host',
  'id',
  'mergeSources',
  'name',
  'noCache',
  'noFlow',
  'processCount',
  'remark',
  'revision',
  'source',
  'tag',
  'updatedAt',
  'urlCount',
];

function projectionKeys(value: unknown): string[] {
  return Object.keys(value as Record<string, unknown>).sort();
}

function expectCode(err: unknown, status: number, code: string) {
  assert.equal(errorStatusOf(err), status, `status: ${String(err)}`);
  assert.equal(errorCodeOf(err), code, `code: ${String(err)}`);
}

function advanceClock(h: SubscriptionHostHarness, ms = 60_001): void {
  h.clock.advance(ms);
}

async function ac01Harness(t: { after(fn: () => unknown): unknown }) {
  const h = await createSubscriptionHostHarness(t, {
    subscriptions: [
      {
        name: 'sub-a',
        displayName: 'A 订阅',
        remark: '备注',
        tag: ['x'],
        source: 'remote',
        url: 'https://alpha.example.test:8443/path?token=SECRET-URL-TOKEN',
        content: 'SECRET-CONTENT-VALUE',
        ua: 'SECRET-UA-VALUE',
        subUserinfo: 'SECRET-INFO-VALUE',
        process: [{ type: 'script', args: ['SECRET-PROCESS'] }],
        noCache: true,
        noFlow: false,
      },
      { name: 'sub-b', displayName: 'B', source: 'local', content: 'SECRET-LOCAL' },
      {
        name: 'zz-merge',
        displayName: '合并',
        source: 'remote',
        url: 'https://one.example.test/a\nhttps://two.example.test/b',
        content: 'base',
        mergeSources: 'localFirst',
      },
      { name: 'zz-off', displayName: '停用', source: 'local', content: 'off' },
    ],
  });
  await h.call('subscriptions.list');
  h.ctx.db
    .prepare(
      `INSERT INTO subscription_states (name, enabled, updated_at) VALUES ('zz-off', 0, '2026-01-01T00:00:00.000Z')`,
    )
    .run();
  h.ctx.db
    .prepare(
      `INSERT INTO aggregates (slug, name, collection, rule_ids, rule_policies, options, enabled, revision, created_at, updated_at, kind, config, hidden)
       VALUES ('zz-agg-sub', '订阅聚合', '', '[]', '{}', '{}', 1, 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'substore', '{}', 0)`,
    )
    .run();
  h.ctx.db
    .prepare(
      `INSERT INTO aggregates (slug, name, collection, rule_ids, rule_policies, options, enabled, revision, created_at, updated_at, kind, config, hidden)
       VALUES ('zz-agg-hidden', '隐藏聚合', '', '[]', '{}', '{}', 1, 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'substore', '{"subscriptions":["sub-a"]}', 1)`,
    )
    .run();
  const aggId = Number(
    (
      h.ctx.db.prepare("SELECT id FROM aggregates WHERE slug = 'zz-agg-sub'").get() as {
        id: number;
      }
    ).id,
  );
  return { h, aggId, id: subscriptionIdForName('sub-a') };
}

async function assertAc01List(h: SubscriptionHostHarness): Promise<void> {
  const listed = (await h.call('subscriptions.list')) as { items: JsonRecord[] };
  const names = listed.items.map((item) => item.name);
  assert.deepEqual(
    names,
    ['sub-a', 'sub-b', 'zz-merge', 'zz-off'].sort((a, b) => a.localeCompare(b, 'zh-CN')),
  );
  for (const item of listed.items) {
    assert.deepEqual(projectionKeys(item), PROJECTION_KEYS);
    for (const forbidden of [
      'kind',
      'url',
      'content',
      'ua',
      'subUserinfo',
      'process',
      'link',
      'slug',
      'hasAccessToken',
    ]) {
      assert.equal(item[forbidden], undefined, forbidden);
    }
    assert.match(String(item.revision), /^rev_[A-Za-z0-9_-]{43}$/);
  }
  const text = JSON.stringify(listed);
  for (const sentinel of [
    'SECRET-URL-TOKEN',
    'SECRET-CONTENT-VALUE',
    'SECRET-UA-VALUE',
    'SECRET-INFO-VALUE',
    'SECRET-PROCESS',
    'SECRET-LOCAL',
    '8443',
    '/path',
  ]) {
    assert.equal(text.includes(sentinel), false, `list leaked ${sentinel}`);
  }
  const byName = new Map(listed.items.map((item) => [item.name, item]));
  assert.equal(byName.get('sub-a')?.host, 'alpha.example.test');
  assert.equal(byName.get('sub-a')?.urlCount, 1);
  assert.equal(byName.get('sub-a')?.processCount, 1);
  assert.equal(byName.get('sub-a')?.source, 'remote');
  assert.equal(byName.get('sub-a')?.noCache, true);
  assert.equal(byName.get('sub-a')?.noFlow, false);
  assert.equal(byName.get('sub-a')?.updatedAt, null);
  assert.equal(byName.get('sub-b')?.host, '');
  assert.equal(byName.get('sub-b')?.urlCount, 0);
  assert.equal(byName.get('zz-merge')?.host, 'one.example.test');
  assert.equal(byName.get('zz-merge')?.urlCount, 2);
  assert.equal(byName.get('zz-merge')?.mergeSources, 'localFirst');
  assert.equal(byName.get('zz-off')?.enabled, false);
  assert.equal(byName.get('sub-a')?.enabled, true);
}

async function assertAc01LookupErrors(
  h: SubscriptionHostHarness,
  id: string,
  aggId: number,
): Promise<void> {
  const gotten = (await h.call('subscriptions.get', { id })) as JsonRecord;
  assert.equal(gotten.id, id);
  assert.deepEqual(projectionKeys(gotten), PROJECTION_KEYS);
  for (const badId of ['not-an-id', 'sub_short', '123', 12, null, String(aggId)]) {
    await assert.rejects(
      () => h.call('subscriptions.get', { id: badId }),
      (err) => {
        expectCode(err, 422, 'invalid_params');
        return true;
      },
    );
  }
  await assert.rejects(
    () => h.call('subscriptions.get', { id: subscriptionIdForName('missing') }),
    (err) => {
      expectCode(err, 404, 'not_found');
      return true;
    },
  );
  await assert.rejects(
    () => h.call('subscriptions.list', { page: 1 }),
    (err) => {
      expectCode(err, 422, 'invalid_params');
      return true;
    },
  );
}

async function assertAc01EngineErrors(
  t: { after(fn: () => unknown): unknown },
  h: SubscriptionHostHarness,
  id: string,
): Promise<void> {
  for (const behavior of [
    { kind: 'http-error', status: 500, message: 'ENGINE-BODY-SENTINEL' },
    { kind: 'envelope-error', message: 'ENGINE-BODY-SENTINEL' },
    { kind: 'raw', body: 'ENGINE-BODY-SENTINEL', contentType: 'text/plain' },
  ] as const) {
    h.stub.setBehavior(behavior as never);
    await assert.rejects(
      () => h.call('subscriptions.list'),
      (err) => {
        expectCode(err, 503, 'engine_unavailable');
        assert.equal(String((err as Error).message), '订阅引擎不可用');
        assert.equal(String((err as Error).message).includes('ENGINE-BODY'), false);
        return true;
      },
    );
    await assert.rejects(
      () => h.call('subscriptions.get', { id }),
      (err) => {
        expectCode(err, 503, 'engine_unavailable');
        return true;
      },
    );
  }
  h.stub.setBehavior(null);
  const h2 = await createSubscriptionHostHarness(t, { noSubstore: true });
  await assert.rejects(
    () => h2.call('subscriptions.list'),
    (err) => {
      expectCode(err, 503, 'engine_unavailable');
      assert.equal(String((err as Error).message), '订阅引擎不可用');
      return true;
    },
  );
  await assert.rejects(
    () => h2.call('subscriptions.get', { id }),
    (err) => {
      expectCode(err, 503, 'engine_unavailable');
      return true;
    },
  );
}

test('AC-01 模型对齐与安全投影：仅真实代理订阅、白名单字段、非法/未知 ID 与引擎不可用固定错误', async (t) => {
  const { h, aggId, id } = await ac01Harness(t);
  await assertAc01List(h);
  await assertAc01LookupErrors(h, id, aggId);
  await assertAc01EngineErrors(t, h, id);
});

function assertAc02ProjectionFields(created: JsonRecord): void {
  assert.deepEqual(projectionKeys(created), PROJECTION_KEYS);
  assert.equal(created.id, subscriptionIdForName('zz-ps-local'));
  assert.equal(created.name, 'zz-ps-local');
  assert.equal(created.displayName, '本地订阅');
  assert.equal(created.remark, '备注');
  assert.deepEqual(created.tag, ['a', 'b']);
  assert.equal(created.enabled, true);
  assert.equal(created.source, 'local');
  assert.equal(created.mergeSources, '');
  assert.equal(created.host, '');
  assert.equal(created.urlCount, 0);
  assert.equal(created.processCount, 1);
  assert.equal(created.noCache, true);
  assert.equal(created.noFlow, true);
  assert.match(created.revision, /^rev_[A-Za-z0-9_-]{43}$/);
  assert.match(created.updatedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  const createdText = JSON.stringify(created);
  for (const sentinel of ['SECRET-LOCAL-CONTENT', 'SECRET-UA-CONTENT', 'SECRET-USERINFO']) {
    assert.equal(createdText.includes(sentinel), false);
  }
}

async function assertAc02EngineAndPage(
  h: SubscriptionHostHarness,
  created: JsonRecord,
): Promise<void> {
  const post = h.stub.state.requests.find(
    (entry) => entry.method === 'POST' && entry.pathname === '/api/subs',
  );
  assert.ok(post);
  const body = post.body as JsonRecord;
  assert.deepEqual(Object.keys(body).sort(), [
    'content',
    'displayName',
    'name',
    'noCache',
    'noFlow',
    'process',
    'remark',
    'source',
    'subUserinfo',
    'tag',
    'ua',
  ]);
  assert.equal(body.content, 'SECRET-LOCAL-CONTENT');
  assert.equal(body.enabled, undefined);
  assert.equal(countRows(h, 'subscription_access_tokens'), 0);
  assert.equal(countRows(h, 'aggregates'), 0);
  const pageList = await h.ctx.request('GET', '/api/v1/subscriptions');
  assert.equal(pageList.statusCode, 200, pageList.payload);
  const pageItem = (pageList.json() as { data: JsonRecord[] }).data.find(
    (item) => item.name === 'zz-ps-local',
  );
  assert.ok(pageItem);
  assert.equal(pageItem.id, created.id);
  const pageDetail = await h.ctx.request('GET', `/api/v1/subscriptions/${created.id}`);
  assert.equal(pageDetail.statusCode, 200, pageDetail.payload);
  assert.equal((pageDetail.json() as { data: JsonRecord }).data.content, 'SECRET-LOCAL-CONTENT');
}

async function assertAc02DuplicateAndAudit(
  h: SubscriptionHostHarness,
  created: JsonRecord,
): Promise<void> {
  await assert.rejects(
    () => createSubscriptionViaHost(h, 'zz-ps-local'),
    (err) => {
      expectCode(err, 409, 'already_exists');
      assert.equal(String((err as Error).message), '订阅名称已存在');
      return true;
    },
  );
  assert.equal(h.stub.state.subscriptions.length, 1);
  const off = (await createSubscriptionViaHost(h, 'zz-ps-off', {
    enabled: false,
    content: 'off-content',
  })) as JsonRecord;
  assert.equal(off.enabled, false);
  const state = h.ctx.db
    .prepare('SELECT enabled FROM subscription_states WHERE name = ?')
    .get('zz-ps-off') as { enabled: number } | undefined;
  assert.equal(Number(state?.enabled), 0);
  const writes = auditDetails(h, 'plugin_host.api_write');
  const createOk = writes.find(
    (detail) => detail.method === 'subscriptions.create' && detail.result === 'ok',
  );
  assert.ok(createOk);
  assert.equal(createOk.capability, 'subscriptions.content.write');
  assert.equal(createOk.targetType, 'subscription');
  assert.equal(createOk.targetId, created.id);
  assert.equal(createOk.revision, created.revision);
  assert.equal(JSON.stringify(writes).includes('SECRET-LOCAL-CONTENT'), false);
  assert.equal(JSON.stringify(writes).includes('zz-ps-local'), false);
  assert.ok(
    writes.some(
      (detail) => detail.result === 'failed' && detail.errorCategory === 'already_exists',
    ),
  );
}

test('AC-02 创建本地 content：投影/本地停用/页面互操作/重名 already_exists/审计', async (t) => {
  const h = await createSubscriptionHostHarness(t);
  const created = (await createSubscriptionViaHost(h, 'zz-ps-local', {
    displayName: '本地订阅',
    remark: '备注',
    tag: ['a', 'b'],
    enabled: true,
    content: 'SECRET-LOCAL-CONTENT',
    ua: 'SECRET-UA-CONTENT',
    subUserinfo: 'SECRET-USERINFO',
    noCache: true,
    noFlow: true,
    process: [{ type: 'script' }],
  })) as JsonRecord;
  assertAc02ProjectionFields(created);
  await assertAc02EngineAndPage(h, created);
  await assertAc02DuplicateAndAudit(h, created);
});

const PRIVATE_IPV4_URL = `http://${[10, 0, 0, 1].join('.')}/x`;
const INVALID_CREATE_CASES: Array<Record<string, unknown>> = [
  { name: 'bad-unknown', source: 'local', accessToken: 'SECRET-TOKEN-VALUE' },
  { name: 'bad-unknown2', source: 'local', clearAccessToken: true },
  { name: 'bad-unknown3', source: 'local', link: 'https://x.test/' },
  { name: 'bad-unknown4', source: 'local', slug: 'zz' },
  { name: 'bad-unknown5', source: 'local', kind: 'substore' },
  { name: 'bad-unknown6', source: 'local', id: 'sub_x' },
  { name: 'bad-unknown7', source: 'local', 'SECRET-UNKNOWN-FIELD-VALUE': 'x' },
  { name: 'bad-type-bool', source: 'local', noCache: 'true' },
  { name: 'bad-type-enabled', source: 'local', enabled: 'false' },
  { name: 'bad-type-tag', source: 'local', tag: 'x' },
  { name: 'bad-type-tag-item', source: 'local', tag: [1] },
  { name: 'bad-type-tag-empty', source: 'local', tag: ['  '] },
  { name: 'bad-type-tag-control', source: 'local', tag: ['a\nb'] },
  { name: 'bad-type-source', source: 'LOCAL' },
  {
    name: 'bad-type-merge',
    source: 'remote',
    url: 'https://a.test/x',
    content: 'c',
    mergeSources: 'other',
  },
  { name: 'bad-type-process', source: 'local', process: 'x' },
  { name: 'bad-type-process-item', source: 'local', process: [() => 1] },
  { name: 'bad-type-display', source: 'local', displayName: 123 },
  { source: 'local', name: 'bad\tname' },
  { name: 'bad-control-display', source: 'local', displayName: 'a\nb' },
  { name: 'bad-control-remark', source: 'local', remark: 'a\u0001b' },
  { name: 'bad-control-content', source: 'local', content: 'a\u0001b' },
  { name: 'bad-control-ua', source: 'local', ua: 'a\u0000' },
  { name: 'bad-control-info', source: 'local', subUserinfo: 'a\u007fb' },
  { name: 'bad-url-ftp', source: 'remote', url: 'ftp://a.example.test/x' },
  { name: 'bad-url-userinfo', source: 'remote', url: 'https://user:pass@a.example.test/x' },
  { name: 'bad-url-localhost', source: 'remote', url: 'http://localhost/x' },
  { name: 'bad-url-loopback', source: 'remote', url: 'http://127.0.0.1/x' },
  { name: 'bad-url-private', source: 'remote', url: PRIVATE_IPV4_URL },
  { name: 'bad-url-metadata', source: 'remote', url: 'http://169.254.169.254/latest' },
  { name: 'bad-url-dot-localhost', source: 'remote', url: 'http://localhost./x' },
  { name: 'bad-url-dot-upper', source: 'remote', url: 'http://LOCALHOST./x' },
  { name: 'bad-url-dot-multi', source: 'remote', url: 'http://localhost' + '../x' },
  { name: 'bad-url-dot-local', source: 'remote', url: 'http://x.local./x' },
  { name: 'bad-url-dot-internal', source: 'remote', url: 'http://x.internal./x' },
  { name: 'bad-url-dot-lan', source: 'remote', url: 'http://x.' + 'lan' + './x' },
  { name: 'bad-url-dot-metadata', source: 'remote', url: 'http://metadata.google.internal./x' },
  {
    name: 'bad-url-dot-ip',
    source: 'remote',
    url: 'http://' + [127, 0, 0, 1].join('.') + '../x',
  },
  {
    name: 'bad-url-dot-private',
    source: 'remote',
    url: 'http://' + [10, 0, 0, 1].join('.') + '../x',
  },
  { name: 'bad-url-mapped', source: 'remote', url: 'http://[::ffff:127.0.0.1]/x' },
  { name: 'bad-url-nat64', source: 'remote', url: 'http://[64:ff9b::a9fe:a9fe]/x' },
  { name: 'bad-url-6to4', source: 'remote', url: 'http://[2002:7f00:1::]/x' },
  { name: 'bad-url-line', source: 'remote', url: `https://a.example.test/${'a'.repeat(2100)}` },
  { name: 'bad-url-tab', source: 'remote', url: 'https://a.example.test/a\tb' },
  {
    name: 'bad-url-total',
    source: 'remote',
    url: `https://a.example.test/${'a'.repeat(65537 - 24)}`,
  },
  {
    name: 'bad-merge-local',
    source: 'local',
    mergeSources: 'localFirst',
    url: 'https://a.test/x',
    content: 'c',
  },
  { name: 'bad-merge-remote', source: 'remote', content: 'c', mergeSources: 'localFirst' },
  {
    name: 'bad-merge-content',
    source: 'remote',
    url: 'https://a.test/x',
    content: '   ',
    mergeSources: 'localFirst',
  },
  { name: 'bad-remote-no-url', source: 'remote' },
  { name: 'bad-tag-count', source: 'local', tag: Array.from({ length: 101 }, (_, i) => `t${i}`) },
  { name: 'bad-process-count', source: 'local', process: Array.from({ length: 201 }, () => ({})) },
  { name: 'bad-content-size', source: 'local', content: 'a'.repeat(4 * 1024 * 1024 + 1) },
  { source: 'local', name: '   ' },
  { source: 'local', name: 'a/b' },
  { source: 'local', name: 'x'.repeat(129) },
];

async function ac03LegalCreates(h: SubscriptionHostHarness): Promise<void> {
  const remote = (await h.call('subscriptions.create', {
    input: {
      name: 'zz-ps-remote',
      source: 'remote',
      url: 'https://a.example.test/x\r\n\r\nhttps://b.example.test/y\r',
      displayName: '远程',
    },
  })) as JsonRecord;
  assert.equal(remote.host, 'a.example.test');
  assert.equal(remote.urlCount, 2);
  const stored = h.stub.state.subscriptions.find((item) => item.name === 'zz-ps-remote') as
    JsonRecord | undefined;
  assert.equal(stored?.url, 'https://a.example.test/x\n\nhttps://b.example.test/y');
  const merged = (await h.call('subscriptions.create', {
    input: {
      name: 'zz-ps-merge',
      source: 'remote',
      url: 'https://m.example.test/sub',
      content: 'base content',
      mergeSources: 'remoteFirst',
    },
  })) as JsonRecord;
  assert.equal(merged.mergeSources, 'remoteFirst');
  assert.equal(merged.host, 'm.example.test');
  assert.equal(merged.urlCount, 1);
  const dotDomain = (await h.call('subscriptions.create', {
    input: { name: 'zz-ps-dot-domain', source: 'remote', url: 'https://example.com./sub' },
  })) as JsonRecord;
  assert.equal(dotDomain.host, 'example.com');
  assert.equal(dotDomain.urlCount, 1);
}

async function ac03Boundaries(h: SubscriptionHostHarness): Promise<void> {
  const boundaryUrlLine = `https://x.example.test/${'a'.repeat(2048 - 'https://x.example.test/'.length)}`;
  assert.equal(boundaryUrlLine.length, 2048);
  const boundary = (await h.call('subscriptions.create', {
    input: {
      name: 'zz-ps-boundary',
      source: 'remote',
      url: boundaryUrlLine,
      displayName: 'd'.repeat(200),
      remark: 'r'.repeat(2000),
      ua: 'u'.repeat(2000),
      subUserinfo: 's'.repeat(4000),
      tag: Array.from({ length: 100 }, (_, i) => `t${i}`.padEnd(200, 'x')),
      process: Array.from({ length: 200 }, (_, i) => ({ i })),
    },
  })) as JsonRecord;
  assert.equal(boundary.urlCount, 1);
  assert.equal(boundary.processCount, 200);
  assert.equal(boundary.tag.length, 100);
  assert.equal(boundary.tag[0].length, 200);
  const fourMiB = 'a'.repeat(4 * 1024 * 1024);
  const big = (await createSubscriptionViaHost(h, 'zz-ps-4m', { content: fourMiB })) as JsonRecord;
  assert.equal(big.processCount, 0);
  assert.equal(
    (h.stub.state.subscriptions.find((item) => item.name === 'zz-ps-4m') as JsonRecord).content
      .length,
    4 * 1024 * 1024,
  );
}

async function ac03RejectAll(h: SubscriptionHostHarness, unknownSentinel: string): Promise<void> {
  for (const input of INVALID_CREATE_CASES) {
    await assert.rejects(
      () => h.call('subscriptions.create', { input }),
      (err) => {
        expectCode(err, 422, 'invalid_params');
        const text = JSON.stringify(err);
        for (const sentinel of [unknownSentinel, 'SECRET-TOKEN-VALUE', 'user:pass', 'bad\tname']) {
          assert.equal(text.includes(sentinel), false, `error leaked ${sentinel}`);
        }
        return true;
      },
      `expected reject: ${String(input.name)}`,
    );
  }
  const utf8Over = 'a'.repeat(4 * 1024 * 1024 - 1) + '中';
  assert.ok(Buffer.byteLength(utf8Over, 'utf8') > 4 * 1024 * 1024);
  await assert.rejects(
    () =>
      h.call('subscriptions.create', {
        input: { name: 'bad-utf8', source: 'local', content: utf8Over },
      }),
    (err) => {
      expectCode(err, 422, 'invalid_params');
      return true;
    },
  );
}

function writeRequestCount(h: SubscriptionHostHarness): number {
  return h.stub.state.requests.filter((entry) => entry.method !== 'GET' && entry.method !== 'HEAD')
    .length;
}

function localStateSnapshot(h: SubscriptionHostHarness) {
  return {
    states: countRows(h, 'subscription_states'),
    meta: countRows(h, 'app_meta', "WHERE key LIKE 'subscription_host_meta_v1:%'"),
  };
}

test('AC-03 远程 URL/合并/边界与严格校验拒绝无副作用', async (t) => {
  const h = await createSubscriptionHostHarness(t);
  await ac03LegalCreates(h);
  await ac03Boundaries(h);
  advanceClock(h);
  const writesBefore = writeRequestCount(h);
  const localBefore = localStateSnapshot(h);
  const auditsBefore = h.audits.length;
  const unknownSentinel = 'SECRET-UNKNOWN-FIELD-VALUE';
  await ac03RejectAll(h, unknownSentinel);
  assert.equal(writeRequestCount(h), writesBefore, '拒绝场景不得产生引擎写入请求');
  assert.deepEqual(localStateSnapshot(h), localBefore);
  const newAudits = h.audits.slice(auditsBefore).map((row) => row.detail as JsonRecord);
  assert.ok(
    newAudits.some(
      (detail) => detail.method === 'subscriptions.create' && detail.result === 'failed',
    ),
  );
  assert.equal(
    newAudits.some((detail) => detail.result === 'ok'),
    false,
  );
  assert.equal(JSON.stringify(newAudits).includes(unknownSentinel), false);
});
async function ac04MetaUpdate(
  h: SubscriptionHostHarness,
  id: string,
  rev0: string,
  created: JsonRecord,
): Promise<JsonRecord> {
  h.clock.advance(1000);
  const meta = (await h.call('subscriptions.update', {
    id,
    input: { displayName: 'D1', remark: 'R1', tag: ['b', 'c'], enabled: false },
    expectedRevision: rev0,
  })) as JsonRecord;
  assert.equal(meta.displayName, 'D1');
  assert.equal(meta.remark, 'R1');
  assert.deepEqual(meta.tag, ['b', 'c']);
  assert.equal(meta.enabled, false);
  assert.notEqual(meta.revision, rev0);
  assert.notEqual(meta.updatedAt, created.updatedAt);
  const patch1 = h.stub.state.requests.filter(
    (entry) => entry.method === 'PATCH' && entry.pathname === '/api/sub/zz-ps-upd',
  );
  assert.equal(patch1.length, 1);
  assert.deepEqual(Object.keys(patch1[0].body as JsonRecord).sort(), [
    'displayName',
    'remark',
    'tag',
  ]);
  assert.equal((patch1[0].body as JsonRecord).enabled, undefined);
  assert.equal(
    Number(
      (
        h.ctx.db
          .prepare('SELECT enabled FROM subscription_states WHERE name = ?')
          .get('zz-ps-upd') as { enabled: number }
      ).enabled,
    ),
    0,
  );
  return meta;
}

async function ac04EnabledAndContent(
  h: SubscriptionHostHarness,
  id: string,
  meta: JsonRecord,
): Promise<JsonRecord> {
  h.clock.advance(1000);
  const enabledBack = (await h.call('subscriptions.update', {
    id,
    input: { enabled: true },
    expectedRevision: meta.revision,
  })) as JsonRecord;
  assert.equal(enabledBack.enabled, true);
  assert.notEqual(enabledBack.revision, meta.revision);
  assert.equal(
    h.stub.state.requests.filter(
      (entry) => entry.method === 'PATCH' && entry.pathname === '/api/sub/zz-ps-upd',
    ).length,
    1,
    'enabled 变更不得写引擎定义',
  );
  h.clock.advance(1000);
  const contentUpdated = (await h.call('subscriptions.update', {
    id,
    input: {
      source: 'local',
      content: 'c2',
      ua: 'UA2',
      subUserinfo: 'INFO2',
      noCache: true,
      noFlow: true,
      process: [{ type: 'script', args: ['x'] }],
    },
    expectedRevision: enabledBack.revision,
  })) as JsonRecord;
  assert.equal(contentUpdated.source, 'local');
  assert.equal(contentUpdated.processCount, 1);
  assert.equal(contentUpdated.noCache, true);
  assert.equal(contentUpdated.noFlow, true);
  assert.notEqual(contentUpdated.revision, enabledBack.revision);
  assert.equal(
    h.stub.state.requests.filter(
      (entry) => entry.method === 'PATCH' && entry.pathname === '/api/sub/zz-ps-upd',
    ).length,
    2,
  );
  return contentUpdated;
}

async function ac04SameValueNoWrite(
  h: SubscriptionHostHarness,
  id: string,
  contentUpdated: JsonRecord,
): Promise<void> {
  const sameValue = (await h.call('subscriptions.update', {
    id,
    input: {
      displayName: 'D1',
      remark: 'R1',
      tag: ['b', 'c'],
      enabled: true,
      source: 'local',
      content: 'c2',
      ua: 'UA2',
      subUserinfo: 'INFO2',
      noCache: true,
      noFlow: true,
      process: [{ type: 'script', args: ['x'] }],
    },
    expectedRevision: contentUpdated.revision,
  })) as JsonRecord;
  assert.equal(sameValue.revision, contentUpdated.revision);
  assert.equal(sameValue.updatedAt, contentUpdated.updatedAt);
  assert.equal(
    h.stub.state.requests.filter(
      (entry) => entry.method === 'PATCH' && entry.pathname === '/api/sub/zz-ps-upd',
    ).length,
    2,
    '同值提交不得写引擎',
  );
}

async function ac04NameAndRejects(
  h: SubscriptionHostHarness,
  id: string,
  rev: string,
): Promise<void> {
  for (const input of [{ name: 'other' }, { name: 'zz-ps-upd' }]) {
    await assert.rejects(
      () => h.call('subscriptions.update', { id, input, expectedRevision: rev }),
      (err) => {
        expectCode(err, 422, 'invalid_params');
        const fields = fieldErrorsOf(err);
        assert.ok(
          fields.some(
            (item) => item.path === 'input.name' && item.message.includes('订阅名称不可变'),
          ),
          JSON.stringify(fields),
        );
        return true;
      },
    );
  }
  const rejects: Array<[Record<string, unknown>, string | number | undefined]> = [
    [{ displayName: 'x'.repeat(201) }, undefined],
    [{ displayName: 'bad\nname' }, undefined],
    [{ remark: 'r'.repeat(2001) }, undefined],
    [{ tag: ['  '] }, undefined],
    [{ tag: 'x' }, undefined],
    [{ enabled: 'false' }, undefined],
    [{ source: 'local', mergeSources: 'localFirst' }, undefined],
    [{ accessToken: 'SECRET-TOKEN' }, undefined],
    [{ displayName: 'ok' }, undefined],
    [{ displayName: 'ok' }, 1],
    [{ displayName: 'ok' }, 'bad revision'],
    [{ displayName: 'ok' }, 'x'.repeat(65)],
    [{}, rev],
  ];
  for (const [input, expectedRevision] of rejects) {
    await assert.rejects(
      () =>
        h.call('subscriptions.update', {
          id,
          input,
          ...(expectedRevision === undefined ? {} : { expectedRevision }),
        }),
      (err) => {
        expectCode(err, 422, 'invalid_params');
        return true;
      },
      JSON.stringify(input),
    );
  }
  assert.equal(
    h.stub.state.requests.filter(
      (entry) => entry.method === 'PATCH' && entry.pathname === '/api/sub/zz-ps-upd',
    ).length,
    2,
  );
}

async function ac04HalfWriteFailure(h: SubscriptionHostHarness, id: string): Promise<void> {
  h.clock.advance(60_001);
  const before = (await h.call('subscriptions.get', { id })) as JsonRecord;
  h.stub.setBehavior({
    kind: 'http-error',
    method: 'PATCH',
    pathPrefix: '/api/sub/',
    status: 500,
    message: 'ENGINE-PATCH-BODY-SENTINEL',
  });
  await assert.rejects(
    () =>
      h.call('subscriptions.update', {
        id,
        input: { enabled: false, displayName: 'HalfWrite' },
        expectedRevision: before.revision,
      }),
    (err) => {
      expectCode(err, 503, 'engine_unavailable');
      assert.equal(JSON.stringify(err).includes('ENGINE-PATCH'), false);
      return true;
    },
  );
  h.stub.setBehavior(null);
  const after = (await h.call('subscriptions.get', { id })) as JsonRecord;
  assert.equal(after.displayName, before.displayName);
  assert.equal(after.enabled, before.enabled);
  assert.equal(after.revision, before.revision);
  assert.equal(after.updatedAt, before.updatedAt);
  const failureAudit = auditDetails(h, 'plugin_host.api_write').at(-1);
  assert.equal(failureAudit?.result, 'failed');
  assert.equal(failureAudit?.errorCategory, 'engine_unavailable');
  assert.equal(failureAudit?.method, 'subscriptions.update');
}

test('AC-04 更新元数据/来源/内容、同值幂等、name 不可变与混合失败无半写', async (t) => {
  const h = await createSubscriptionHostHarness(t);
  const created = (await createSubscriptionViaHost(h, 'zz-ps-upd', {
    displayName: 'D0',
    remark: 'R0',
    tag: ['a'],
    content: 'c0',
  })) as JsonRecord;
  const id = created.id as string;
  const meta = await ac04MetaUpdate(h, id, created.revision as string, created);
  const contentUpdated = await ac04EnabledAndContent(h, id, meta);
  await ac04SameValueNoWrite(h, id, contentUpdated);
  await ac04NameAndRejects(h, id, contentUpdated.revision as string);
  await ac04HalfWriteFailure(h, id);
});

async function ac05Setup(t: { after(fn: () => unknown): unknown }) {
  const h = await createSubscriptionHostHarness(t);
  const created = (await h.call('subscriptions.create', {
    input: {
      name: 'zz-ps-rev',
      source: 'remote',
      url: 'https://a.example.test/x',
      displayName: 'Rev',
    },
  })) as JsonRecord;
  const id = created.id as string;
  const r0 = created.revision as string;
  const h0 = (await h.call('subscriptions.get', { id })) as JsonRecord;
  assert.equal(h0.revision, r0);
  const h1 = (await h.call('subscriptions.list')) as { items: JsonRecord[] };
  assert.equal(h1.items.find((item) => item.id === id)?.revision, r0);
  h.clock.advance(1000);
  const meta = (await h.call('subscriptions.update', {
    id,
    input: { displayName: 'Rev2' },
    expectedRevision: r0,
  })) as JsonRecord;
  assert.notEqual(meta.revision, r0);
  return { h, id, r0, meta, rMeta: meta.revision as string };
}

async function ac05TokenAndLink(
  h: SubscriptionHostHarness,
  id: string,
  rMeta: string,
): Promise<{ afterToken: JsonRecord; rContent: string; content: JsonRecord }> {
  const pageToken = await h.ctx.request('PUT', `/api/v1/subscriptions/${id}`, {
    body: { accessToken: 'token-rev-0123456789' },
  });
  assert.equal(pageToken.statusCode, 200, pageToken.payload);
  const afterToken = (await h.call('subscriptions.get', { id })) as JsonRecord;
  assert.equal(afterToken.revision, rMeta);
  const linkRes = await h.ctx.request('POST', `/api/v1/subscriptions/${id}/actions/create-link`, {
    body: {},
  });
  assert.equal(linkRes.statusCode, 200, linkRes.payload);
  const linkId = Number(((linkRes.json() as { data: JsonRecord }).data.link as JsonRecord).id);
  h.ctx.db
    .prepare(
      `INSERT INTO subscription_content_cache (aggregate_id, format_id, signature, content, cached_at)
       VALUES (?, 'mihomo', 'sig', 'cached', '2026-01-01T00:00:00.000Z')`,
    )
    .run(linkId);
  h.ctx.db
    .prepare(
      `INSERT INTO subscription_checks (subscription_name, status, checked_at, created_at)
       VALUES ('zz-ps-rev', 'ok', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    )
    .run();
  const afterExtras = (await h.call('subscriptions.get', { id })) as JsonRecord;
  assert.equal(afterExtras.revision, rMeta);
  assert.equal(afterExtras.updatedAt, afterToken.updatedAt);
  h.clock.advance(1000);
  const enabled = (await h.call('subscriptions.update', {
    id,
    input: { enabled: false },
    expectedRevision: rMeta,
  })) as JsonRecord;
  assert.notEqual(enabled.revision, rMeta);
  h.clock.advance(1000);
  const content = (await h.call('subscriptions.update', {
    id,
    input: { url: 'https://b.example.test/y' },
    expectedRevision: enabled.revision,
  })) as JsonRecord;
  assert.notEqual(content.revision, enabled.revision);
  return { afterToken, rContent: content.revision as string, content };
}

async function ac05ExternalConflicts(
  h: SubscriptionHostHarness,
  id: string,
  rContent: string,
  content: JsonRecord,
): Promise<void> {
  const extRaw = h.stub.state.subscriptions.find((item) => item.name === 'zz-ps-rev') as JsonRecord;
  extRaw.content = 'external edit';
  const external = (await h.call('subscriptions.get', { id })) as JsonRecord;
  assert.notEqual(external.revision, rContent);
  assert.equal(external.updatedAt, content.updatedAt);
  await assert.rejects(
    () =>
      h.call('subscriptions.update', {
        id,
        input: { displayName: 'Stale' },
        expectedRevision: rContent,
      }),
    (err) => {
      expectCode(err, 409, 'revision_conflict');
      assert.equal(String((err as Error).message), '数据已被修改，请重试');
      return true;
    },
  );
  await assert.rejects(
    () => h.call('subscriptions.delete', { id, expectedRevision: rContent }),
    (err) => {
      expectCode(err, 409, 'revision_conflict');
      return true;
    },
  );
  const beforePage = external.revision as string;
  const pageUpdate = await h.ctx.request('PUT', `/api/v1/subscriptions/${id}`, {
    body: { displayName: 'PageEdit' },
  });
  assert.equal(pageUpdate.statusCode, 200, pageUpdate.payload);
  await assert.rejects(
    () =>
      h.call('subscriptions.update', {
        id,
        input: { displayName: 'Stale2' },
        expectedRevision: beforePage,
      }),
    (err) => {
      expectCode(err, 409, 'revision_conflict');
      return true;
    },
  );
}

async function ac05Concurrent(h: SubscriptionHostHarness, id: string): Promise<void> {
  h.clock.advance(60_001);
  const current = (await h.call('subscriptions.get', { id })) as JsonRecord;
  const patchBefore = h.stub.state.requests.filter(
    (entry) => entry.method === 'PATCH' && entry.pathname === '/api/sub/zz-ps-rev',
  ).length;
  const results = await Promise.allSettled([
    h.call('subscriptions.update', {
      id,
      input: { displayName: 'ConcurrentA' },
      expectedRevision: current.revision,
    }),
    h.call('subscriptions.update', {
      id,
      input: { displayName: 'ConcurrentB' },
      expectedRevision: current.revision,
    }),
  ]);
  assert.equal(results.filter((item) => item.status === 'fulfilled').length, 1);
  const rejected = results.find((item) => item.status === 'rejected') as PromiseRejectedResult;
  expectCode(rejected.reason, 409, 'revision_conflict');
  assert.equal(
    h.stub.state.requests.filter(
      (entry) => entry.method === 'PATCH' && entry.pathname === '/api/sub/zz-ps-rev',
    ).length,
    patchBefore + 1,
  );
}

async function ac05DeleteRecreate(h: SubscriptionHostHarness): Promise<void> {
  h.clock.advance(60_001);
  const rec = (await createSubscriptionViaHost(h, 'zz-ps-recreate', {
    content: 'same content',
    displayName: 'Same',
  })) as JsonRecord;
  const oldRev = rec.revision as string;
  const oldId = rec.id as string;
  const del = (await h.call('subscriptions.delete', {
    id: oldId,
    expectedRevision: oldRev,
  })) as JsonRecord;
  assert.deepEqual(del, { deleted: true, id: oldId });
  const rec2 = (await createSubscriptionViaHost(h, 'zz-ps-recreate', {
    content: 'same content',
    displayName: 'Same',
  })) as JsonRecord;
  assert.notEqual(rec2.revision, oldRev);
  for (const action of [
    () =>
      h.call('subscriptions.update', {
        id: oldId,
        input: { displayName: 'Wrong' },
        expectedRevision: oldRev,
      }),
    () => h.call('subscriptions.delete', { id: oldId, expectedRevision: oldRev }),
  ]) {
    await assert.rejects(action, (err) => {
      expectCode(err, 409, 'revision_conflict');
      return true;
    });
  }
  const stillThere = (await h.call('subscriptions.get', { id: oldId })) as JsonRecord;
  assert.equal(stillThere.revision, rec2.revision);
  assert.equal(stillThere.displayName, 'Same');
}

test('AC-05 revision 稳定/变化矩阵、CAS 冲突、并发与删除重建', async (t) => {
  const { h, id, rMeta } = await ac05Setup(t);
  const { rContent, content } = await ac05TokenAndLink(h, id, rMeta);
  await ac05ExternalConflicts(h, id, rContent, content);
  await ac05Concurrent(h, id);
  await ac05DeleteRecreate(h);
});

function insertCacheRow(h: SubscriptionHostHarness, aggregateId: number, format = 'mihomo'): void {
  h.ctx.db
    .prepare(
      `INSERT INTO subscription_content_cache (aggregate_id, format_id, signature, content, cached_at)
       VALUES (?, ?, 'sig', 'cached-node-content', '2026-01-01T00:00:00.000Z')`,
    )
    .run(Number(aggregateId), format);
}

function insertAggregateRow(
  h: SubscriptionHostHarness,
  input: {
    slug: string;
    name: string;
    kind?: string;
    config?: Record<string, unknown>;
    hidden?: boolean;
  },
): number {
  const result = h.ctx.db
    .prepare(
      `INSERT INTO aggregates (slug, name, collection, rule_ids, rule_policies, options, enabled, revision, created_at, updated_at, kind, config, hidden)
       VALUES (?, ?, '', '[]', '{}', '{}', 1, 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', ?, ?, ?)`,
    )
    .run(
      input.slug,
      input.name,
      input.kind || 'substore',
      JSON.stringify(input.config || {}),
      input.hidden ? 1 : 0,
    );
  return Number(result.lastInsertRowid);
}

function countRows(
  h: SubscriptionHostHarness,
  table: string,
  where = '',
  ...params: Array<string | number | null>
) {
  const row = h.ctx.db.prepare(`SELECT COUNT(*) AS n FROM ${table} ${where}`).get(...params) as {
    n: number;
  };
  return Number(row.n);
}

function pendingState(h: SubscriptionHostHarness): { names: string[]; hiddenIds: number[] } | null {
  const row = h.ctx.db
    .prepare("SELECT value FROM app_meta WHERE key = 'subscription_engine_cleanup_v1'")
    .get() as { value?: string } | undefined;
  return row?.value ? JSON.parse(row.value) : null;
}

interface Ac06World {
  h: SubscriptionHostHarness;
  id: string;
  rev0: string;
  rev: string;
  hiddenId: number;
  normalAgg: number;
  multiHidden: number;
  profile: number;
}

async function ac06Setup(
  h: SubscriptionHostHarness,
): Promise<{ id: string; rev0: string; rev: string; hiddenId: number }> {
  const created = (await createSubscriptionViaHost(h, 'zz-ps-del', {
    content: 'del-content',
    displayName: '待删订阅',
  })) as JsonRecord;
  const id = created.id as string;
  const rev0 = created.revision as string;
  const tokenRes = await h.ctx.request('PUT', `/api/v1/subscriptions/${id}`, {
    body: { accessToken: 'token-del-0123456789' },
  });
  assert.equal(tokenRes.statusCode, 200, tokenRes.payload);
  const linkRes = await h.ctx.request('POST', `/api/v1/subscriptions/${id}/actions/create-link`, {
    body: {},
  });
  assert.equal(linkRes.statusCode, 200, linkRes.payload);
  const hiddenId = Number(((linkRes.json() as { data: JsonRecord }).data.link as JsonRecord).id);
  const disableRes = await h.ctx.request('PUT', `/api/v1/subscriptions/${id}/enabled`, {
    body: { enabled: false },
  });
  assert.equal(disableRes.statusCode, 200, disableRes.payload);
  const current = (await h.call('subscriptions.get', { id })) as JsonRecord;
  assert.notEqual(current.revision, rev0);
  return { id, rev0, rev: current.revision as string, hiddenId };
}

function ac06SeedReferences(
  h: SubscriptionHostHarness,
  hiddenId: number,
): { normalAgg: number; multiHidden: number; profile: number } {
  h.ctx.db
    .prepare(
      `INSERT INTO subscription_checks (subscription_name, status, checked_at, created_at)
       VALUES ('zz-ps-del', 'ok', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    )
    .run();
  const normalAgg = insertAggregateRow(h, {
    slug: 'zz-ps-agg-del',
    name: '普通引用聚合',
    config: { subscriptions: ['zz-ps-del'] },
  });
  insertCacheRow(h, normalAgg, 'mihomo');
  insertCacheRow(h, normalAgg, 'singbox');
  const multiHidden = insertAggregateRow(h, {
    slug: 'zz-ps-multi-hidden',
    name: '多成员隐藏聚合',
    config: { subscriptions: ['zz-ps-del', 'zz-ps-other'] },
    hidden: true,
  });
  insertCacheRow(h, multiHidden, 'mihomo');
  const profile = insertAggregateRow(h, {
    slug: 'zz-ps-profile-del',
    name: '整包引用',
    kind: 'profile',
    config: {
      subscriptions: ['zz-ps-del', 'keep-me'],
      groups: [
        {
          name: 'AUTO',
          type: 'url-test',
          members: [
            { type: 'subscription', name: 'zz-ps-del' },
            { type: 'subscription', name: 'keep-me' },
          ],
        },
      ],
    },
  });
  insertCacheRow(h, hiddenId, 'mihomo');
  return { normalAgg, multiHidden, profile };
}

async function ac06WrongRevAndEngineFail(h: SubscriptionHostHarness, w: Ac06World): Promise<void> {
  await assert.rejects(
    () => h.call('subscriptions.delete', { id: w.id, expectedRevision: w.rev0 }),
    (err) => {
      expectCode(err, 409, 'revision_conflict');
      return true;
    },
  );
  assert.ok(h.stub.state.subscriptions.some((item) => item.name === 'zz-ps-del'));
  assert.equal(countRows(h, 'subscription_states', 'WHERE name = ?', 'zz-ps-del'), 1);
  assert.equal(countRows(h, 'subscription_access_tokens', 'WHERE name = ?', 'zz-ps-del'), 1);
  assert.equal(countRows(h, 'subscription_checks', 'WHERE subscription_name = ?', 'zz-ps-del'), 1);
  assert.equal(
    countRows(h, 'subscription_content_cache', 'WHERE aggregate_id = ?', w.normalAgg),
    2,
  );
  h.stub.setBehavior({
    kind: 'http-error',
    method: 'DELETE',
    pathPrefix: '/api/sub/',
    status: 500,
    message: 'ENGINE-DELETE-SENTINEL',
  });
  await assert.rejects(
    () => h.call('subscriptions.delete', { id: w.id, expectedRevision: w.rev }),
    (err) => {
      expectCode(err, 503, 'engine_unavailable');
      assert.equal(JSON.stringify(err).includes('ENGINE-DELETE'), false);
      return true;
    },
  );
  h.stub.setBehavior(null);
  assert.ok(h.stub.state.subscriptions.some((item) => item.name === 'zz-ps-del'));
  assert.equal(countRows(h, 'subscription_states', 'WHERE name = ?', 'zz-ps-del'), 1);
  assert.equal(
    countRows(h, 'subscription_content_cache', 'WHERE aggregate_id = ?', w.normalAgg),
    2,
  );
  assert.equal(((await h.call('subscriptions.get', { id: w.id })) as JsonRecord).revision, w.rev);
}

async function ac06DeleteWithHiddenFail(
  h: SubscriptionHostHarness,
  w: Ac06World,
): Promise<JsonRecord> {
  h.stub.setBehavior({
    kind: 'http-error',
    method: 'DELETE',
    pathPrefix: '/api/collection/',
    status: 500,
    message: 'ENGINE-COLLECTION-SENTINEL',
  });
  const pendingResult = (await h.call('subscriptions.delete', {
    id: w.id,
    expectedRevision: w.rev,
  })) as JsonRecord;
  h.stub.setBehavior(null);
  return pendingResult;
}

function assertAc06Cleaned(h: SubscriptionHostHarness, w: Ac06World): void {
  assert.equal(
    h.stub.state.subscriptions.some((item) => item.name === 'zz-ps-del'),
    false,
  );
  for (const table of [
    ['subscription_states', 'WHERE name = ?', 'zz-ps-del'],
    ['subscription_access_tokens', 'WHERE name = ?', 'zz-ps-del'],
    ['subscription_checks', 'WHERE subscription_name = ?', 'zz-ps-del'],
    ['aggregates', 'WHERE id = ?', w.hiddenId],
    ['subscription_content_cache', 'WHERE aggregate_id = ?', w.normalAgg],
    ['subscription_content_cache', 'WHERE aggregate_id = ?', w.multiHidden],
  ] as Array<[string, string, string | number]>) {
    assert.equal(countRows(h, table[0], table[1], table[2]), 0, `${table[0]} ${String(table[2])}`);
  }
  const multiRow = h.ctx.db
    .prepare('SELECT config FROM aggregates WHERE id = ?')
    .get(w.multiHidden) as { config: string };
  assert.deepEqual(JSON.parse(multiRow.config).subscriptions, ['zz-ps-other']);
  const profileRow = h.ctx.db
    .prepare('SELECT config FROM aggregates WHERE id = ?')
    .get(w.profile) as { config: string };
  const profileConfig = JSON.parse(profileRow.config) as {
    subscriptions: unknown[];
    groups: Array<{ members: Array<{ name: string }> }>;
  };
  assert.deepEqual(profileConfig.subscriptions, ['keep-me']);
  assert.equal(
    profileConfig.groups[0].members.some((member) => member.name === 'zz-ps-del'),
    false,
  );
  const pending = pendingState(h);
  assert.ok(pending);
  assert.equal(pending.names.includes('zz-ps-del'), false);
  assert.ok(pending.hiddenIds.includes(w.hiddenId));
}

async function ac06AssertDeletedAudit(h: SubscriptionHostHarness, id: string): Promise<void> {
  await assert.rejects(
    () => h.call('subscriptions.get', { id }),
    (err) => {
      expectCode(err, 404, 'not_found');
      return true;
    },
  );
  assert.ok(
    auditDetails(h, 'plugin_host.api_write').some(
      (detail) =>
        detail.method === 'subscriptions.delete' &&
        detail.result === 'ok' &&
        detail.targetId === id &&
        detail.revision === undefined,
    ),
  );
}

async function ac06NormalDeleteAndRepeat(h: SubscriptionHostHarness): Promise<void> {
  h.clock.advance(60_001);
  const created2 = (await createSubscriptionViaHost(h, 'zz-ps-del2', {
    content: 'del2',
  })) as JsonRecord;
  const id2 = created2.id as string;
  const rev2 = created2.revision as string;
  const link2 = await h.ctx.request('POST', `/api/v1/subscriptions/${id2}/actions/create-link`, {
    body: {},
  });
  assert.equal(link2.statusCode, 200, link2.payload);
  const hidden2 = Number(((link2.json() as { data: JsonRecord }).data.link as JsonRecord).id);
  const agg2 = insertAggregateRow(h, {
    slug: 'zz-ps-agg-del2',
    name: '引用2',
    config: { subscriptions: ['zz-ps-del2'] },
  });
  insertCacheRow(h, agg2, 'mihomo');
  h.ctx.db
    .prepare(
      `INSERT INTO subscription_checks (subscription_name, status, checked_at, created_at)
       VALUES ('zz-ps-del2', 'ok', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    )
    .run();
  const del2 = (await h.call('subscriptions.delete', {
    id: id2,
    expectedRevision: rev2,
  })) as JsonRecord;
  assert.deepEqual(del2, { deleted: true, id: id2 });
  assert.equal(
    h.stub.state.subscriptions.some((item) => item.name === 'zz-ps-del2'),
    false,
  );
  assert.equal(countRows(h, 'subscription_states', 'WHERE name = ?', 'zz-ps-del2'), 0);
  assert.equal(countRows(h, 'subscription_access_tokens', 'WHERE name = ?', 'zz-ps-del2'), 0);
  assert.equal(countRows(h, 'subscription_checks', 'WHERE subscription_name = ?', 'zz-ps-del2'), 0);
  assert.equal(countRows(h, 'aggregates', 'WHERE id = ?', hidden2), 0);
  assert.equal(countRows(h, 'subscription_content_cache', 'WHERE aggregate_id = ?', agg2), 0);
  assert.equal(pendingState(h)?.hiddenIds.includes(hidden2) ?? false, false);
  const deleteRequestsBefore = h.stub.state.requests.filter(
    (entry) => entry.method === 'DELETE' && entry.pathname.startsWith('/api/sub/'),
  ).length;
  await assert.rejects(
    () => h.call('subscriptions.delete', { id: id2, expectedRevision: rev2 }),
    (err) => {
      expectCode(err, 404, 'not_found');
      return true;
    },
  );
  assert.equal(
    h.stub.state.requests.filter(
      (entry) => entry.method === 'DELETE' && entry.pathname.startsWith('/api/sub/'),
    ).length,
    deleteRequestsBefore,
  );
}

async function ac06Delete404(h: SubscriptionHostHarness): Promise<void> {
  h.clock.advance(60_001);
  const created3 = (await createSubscriptionViaHost(h, 'zz-ps-del3', {
    content: 'del3',
  })) as JsonRecord;
  h.stub.setBehavior({
    kind: 'http-error',
    method: 'DELETE',
    pathPrefix: '/api/sub/',
    status: 404,
    message: 'not found',
  });
  const del3 = (await h.call('subscriptions.delete', {
    id: created3.id,
    expectedRevision: created3.revision,
  })) as JsonRecord;
  h.stub.setBehavior(null);
  h.stub.state.subscriptions = h.stub.state.subscriptions.filter(
    (item) => item.name !== 'zz-ps-del3',
  );
  assert.deepEqual(del3, { deleted: true, id: created3.id });
  assert.equal(countRows(h, 'app_meta', "WHERE key LIKE 'subscription_host_meta_v1:%'"), 0);
  await assert.rejects(
    () => h.call('subscriptions.get', { id: created3.id }),
    (err) => {
      expectCode(err, 404, 'not_found');
      return true;
    },
  );
}

test('AC-06 删除语义、联动清理、幂等、引擎失败与隐藏集合失败 warning', async (t) => {
  const h = await createSubscriptionHostHarness(t);
  const setup = await ac06Setup(h);
  const refs = ac06SeedReferences(h, setup.hiddenId);
  const world: Ac06World = { h, ...setup, ...refs };
  await ac06WrongRevAndEngineFail(h, world);
  const pendingResult = await ac06DeleteWithHiddenFail(h, world);
  assert.deepEqual(pendingResult, {
    deleted: true,
    id: world.id,
    warnings: ['engine_sync_pending'],
  });
  assertAc06Cleaned(h, world);
  await ac06AssertDeletedAudit(h, world.id);
  await ac06NormalDeleteAndRepeat(h);
  await ac06Delete404(h);
});

async function ac07Setup(h: SubscriptionHostHarness) {
  const created = (await createSubscriptionViaHost(h, 'zz-ps-trig', {
    content: 'trigger-content',
    displayName: '刷新订阅',
  })) as JsonRecord;
  const id = created.id as string;
  const tokenRes = await h.ctx.request('PUT', `/api/v1/subscriptions/${id}`, {
    body: { accessToken: 'token-trig-0123456789' },
  });
  assert.equal(tokenRes.statusCode, 200, tokenRes.payload);
  const aggRes = await h.ctx.request('POST', '/api/v1/aggregates', {
    body: {
      name: '刷新聚合',
      slug: 'zz-ps-agg-trig',
      kind: 'substore',
      config: { subscriptions: ['zz-ps-trig'] },
    },
  });
  assert.equal(aggRes.statusCode, 201, aggRes.payload);
  const aggId = Number(((aggRes.json() as { data: JsonRecord }).data.aggregate as JsonRecord).id);
  const linkRes = await h.ctx.request('POST', `/api/v1/subscriptions/${id}/actions/create-link`, {
    body: {},
  });
  assert.equal(linkRes.statusCode, 200, linkRes.payload);
  const hiddenId = Number(((linkRes.json() as { data: JsonRecord }).data.link as JsonRecord).id);
  insertCacheRow(h, aggId, 'mihomo');
  insertCacheRow(h, aggId, 'singbox');
  insertCacheRow(h, hiddenId, 'mihomo');
  const before = (await h.call('subscriptions.get', { id })) as JsonRecord;
  return { id, aggId, hiddenId, before };
}

async function ac07TriggerSuccess(
  h: SubscriptionHostHarness,
  setup: Awaited<ReturnType<typeof ac07Setup>>,
): Promise<JsonRecord> {
  const { id, aggId, hiddenId, before } = setup;
  h.stub.resetRequests();
  const synced = (await h.call('subscriptions.triggerSync', { id })) as JsonRecord;
  assert.deepEqual(synced, { ok: true, id, synced: true });
  assert.equal(countRows(h, 'subscription_content_cache', 'WHERE aggregate_id = ?', aggId), 0);
  assert.equal(countRows(h, 'subscription_content_cache', 'WHERE aggregate_id = ?', hiddenId), 0);
  assert.deepEqual(
    h.stub.state.requests.map((entry) => `${entry.method} ${entry.pathname}`),
    ['GET /api/subs'],
  );
  const after = (await h.call('subscriptions.get', { id })) as JsonRecord;
  assert.equal(after.revision, before.revision);
  assert.equal(after.updatedAt, before.updatedAt);
  assert.equal(after.enabled, before.enabled);
  assert.equal(after.displayName, before.displayName);
  assert.equal(countRows(h, 'subscription_access_tokens', 'WHERE name = ?', 'zz-ps-trig'), 1);
  h.stub.resetRequests();
  const again = (await h.call('subscriptions.triggerSync', { id })) as JsonRecord;
  assert.deepEqual(again, { ok: true, id, synced: true });
  assert.deepEqual(
    h.stub.state.requests.map((entry) => `${entry.method} ${entry.pathname}`),
    ['GET /api/subs'],
  );
  return after;
}

async function ac07TriggerErrors(h: SubscriptionHostHarness, id: string): Promise<void> {
  await assert.rejects(
    () => h.call('subscriptions.triggerSync', { id: subscriptionIdForName('zz-ps-missing') }),
    (err) => {
      expectCode(err, 404, 'not_found');
      return true;
    },
  );
  await assert.rejects(
    () => h.call('subscriptions.triggerSync', { id: 'bad-id' }),
    (err) => {
      expectCode(err, 422, 'invalid_params');
      return true;
    },
  );
  h.stub.setBehavior({
    kind: 'http-error',
    method: 'GET',
    pathPrefix: '/api/subs',
    status: 500,
    message: 'TRIGGER-ENGINE-SENTINEL',
  });
  await assert.rejects(
    () => h.call('subscriptions.triggerSync', { id }),
    (err) => {
      expectCode(err, 503, 'engine_unavailable');
      assert.equal(JSON.stringify(err).includes('TRIGGER-ENGINE-SENTINEL'), false);
      return true;
    },
  );
  h.stub.setBehavior({ kind: 'envelope-error' });
  await assert.rejects(
    () => h.call('subscriptions.triggerSync', { id }),
    (err) => {
      expectCode(err, 503, 'engine_unavailable');
      return true;
    },
  );
  h.stub.setBehavior(null);
}

async function ac07EnabledBehavior(
  h: SubscriptionHostHarness,
  id: string,
  after: JsonRecord,
): Promise<void> {
  h.clock.advance(60_001);
  const rev = after.revision as string;
  const sameEnabled = (await h.call('subscriptions.update', {
    id,
    input: { enabled: true },
    expectedRevision: rev,
  })) as JsonRecord;
  assert.equal(sameEnabled.revision, rev);
  assert.equal(sameEnabled.updatedAt, after.updatedAt);
  await assert.rejects(
    () =>
      h.call('subscriptions.update', {
        id,
        input: { enabled: false },
        expectedRevision: 'rev_wrong',
      }),
    (err) => {
      expectCode(err, 409, 'revision_conflict');
      return true;
    },
  );
  h.clock.advance(1000);
  const disabled = (await h.call('subscriptions.update', {
    id,
    input: { enabled: false },
    expectedRevision: rev,
  })) as JsonRecord;
  assert.equal(disabled.enabled, false);
  assert.notEqual(disabled.revision, rev);
  assert.equal(
    h.stub.state.requests.filter((entry) => entry.method === 'PATCH').length,
    0,
    '启停不得写引擎定义',
  );
}

test('AC-07 启停幂等与 triggerSync 清快照、不抓远程、不改状态与幂等', async (t) => {
  const h = await createSubscriptionHostHarness(t);
  const setup = await ac07Setup(h);
  const after = await ac07TriggerSuccess(h, setup);
  await ac07TriggerErrors(h, setup.id);
  await ac07EnabledBehavior(h, setup.id, after);
});

interface Ac10World {
  h: SubscriptionHostHarness;
  id: string;
  rev: string;
  created: JsonRecord;
  metaCountBefore: number;
  cacheAgg: number;
}

async function ac10World(t: { after(fn: () => unknown): unknown }): Promise<Ac10World> {
  const h = await createSubscriptionHostHarness(t, { timeoutMs: 60 });
  const created = (await createSubscriptionViaHost(h, 'zz-ps-fail', {
    content: 'base-fail-content',
  })) as JsonRecord;
  const cacheAgg = insertAggregateRow(h, {
    slug: 'zz-ps-fail-agg',
    name: '失败矩阵聚合',
    config: { subscriptions: ['zz-ps-fail'] },
  });
  insertCacheRow(h, cacheAgg, 'mihomo');
  return {
    h,
    id: created.id as string,
    rev: created.revision as string,
    created,
    metaCountBefore: countRows(h, 'app_meta', "WHERE key LIKE 'subscription_host_meta_v1:%'"),
    cacheAgg,
  };
}

async function ac10CreateMatrix(w: Ac10World): Promise<void> {
  const matrix = [
    ['POST', '/api/subs', 400, 'invalid_params', 422],
    ['POST', '/api/subs', 413, 'invalid_params', 422],
    ['POST', '/api/subs', 422, 'invalid_params', 422],
    ['POST', '/api/subs', 409, 'revision_conflict', 409],
    ['POST', '/api/subs', 500, 'engine_unavailable', 503],
  ] as const;
  for (const [index, [method, pathPrefix, status, code, http]] of matrix.entries()) {
    w.h.stub.setBehavior({
      kind: 'http-error',
      method,
      pathPrefix,
      status,
      message: 'MATRIX-ENGINE-SENTINEL',
      body: 'MATRIX-ENGINE-SENTINEL',
    } as never);
    await assert.rejects(
      () =>
        w.h.call('subscriptions.create', {
          input: { name: `zz-ps-fail-new-${index}`, source: 'local', content: 'MATRIX-CONTENT' },
        }),
      (err) => {
        expectCode(err, http, code);
        assert.equal(JSON.stringify(err).includes('MATRIX-'), false);
        return true;
      },
    );
  }
  for (const kind of ['envelope-error', 'raw'] as const) {
    w.h.stub.setBehavior({
      kind,
      method: 'POST',
      pathPrefix: '/api/subs',
      message: 'MATRIX-ENGINE-SENTINEL',
      body: 'MATRIX-ENGINE-SENTINEL',
    } as never);
    await assert.rejects(
      () =>
        w.h.call('subscriptions.create', {
          input: { name: `zz-ps-fail-kind-${kind}`, source: 'local', content: 'MATRIX-CONTENT' },
        }),
      (err) => {
        expectCode(err, 503, 'engine_unavailable');
        return true;
      },
    );
  }
  w.h.stub.setBehavior(null);
  assert.equal(
    countRows(w.h, 'app_meta', "WHERE key LIKE 'subscription_host_meta_v1:%'"),
    w.metaCountBefore,
  );
  assert.equal(
    w.h.stub.state.subscriptions.some((item) => String(item.name).startsWith('zz-ps-fail-new-')),
    false,
  );
  advanceClock(w.h);
}

async function ac10UpdateKindErrors(w: Ac10World): Promise<void> {
  for (const kind of ['envelope-error', 'raw'] as const) {
    w.h.stub.setBehavior({
      kind,
      method: 'PATCH',
      pathPrefix: '/api/sub/',
      message: 'MATRIX-PATCH-SENTINEL',
      body: 'MATRIX-PATCH-SENTINEL',
    } as never);
    await assert.rejects(
      () =>
        w.h.call('subscriptions.update', {
          id: w.id,
          input: { displayName: 'MATRIX-INPUT' },
          expectedRevision: w.rev,
        }),
      (err) => {
        expectCode(err, 503, 'engine_unavailable');
        return true;
      },
    );
  }
}

async function ac10UpdateMatrix(w: Ac10World): Promise<void> {
  const matrix = [
    ['PATCH', 400, 'invalid_params', 422],
    ['PATCH', 413, 'invalid_params', 422],
    ['PATCH', 404, 'not_found', 404],
    ['PATCH', 409, 'revision_conflict', 409],
    ['PATCH', 500, 'engine_unavailable', 503],
  ] as const;
  for (const [method, status, code, http] of matrix) {
    w.h.stub.setBehavior({
      kind: 'http-error',
      method,
      pathPrefix: '/api/sub/',
      status,
      message: 'MATRIX-PATCH-SENTINEL',
      body: 'MATRIX-PATCH-SENTINEL',
    } as never);
    await assert.rejects(
      () =>
        w.h.call('subscriptions.update', {
          id: w.id,
          input: { displayName: 'MATRIX-INPUT' },
          expectedRevision: w.rev,
        }),
      (err) => {
        expectCode(err, http, code);
        assert.equal(JSON.stringify(err).includes('MATRIX-'), false);
        return true;
      },
    );
  }
  await ac10UpdateKindErrors(w);
  w.h.stub.setBehavior(null);
  const after = (await w.h.call('subscriptions.get', { id: w.id })) as JsonRecord;
  assert.equal(after.displayName, w.created.displayName);
  assert.equal(after.revision, w.rev);
  assert.equal(after.updatedAt, w.created.updatedAt);
  assert.equal(
    countRows(w.h, 'subscription_content_cache', 'WHERE aggregate_id = ?', w.cacheAgg),
    1,
  );
  advanceClock(w.h);
}

async function ac10DeleteMatrixAndTrigger(w: Ac10World): Promise<void> {
  const matrix = [
    [400, 'invalid_params', 422],
    [500, 'engine_unavailable', 503],
  ] as const;
  for (const [status, code, http] of matrix) {
    w.h.stub.setBehavior({
      kind: 'http-error',
      method: 'DELETE',
      pathPrefix: '/api/sub/',
      status,
      message: 'MATRIX-DELETE-SENTINEL',
    } as never);
    await assert.rejects(
      () => w.h.call('subscriptions.delete', { id: w.id, expectedRevision: w.rev }),
      (err) => {
        expectCode(err, http, code);
        assert.equal(JSON.stringify(err).includes('MATRIX-DELETE'), false);
        return true;
      },
    );
  }
  w.h.stub.setBehavior({
    kind: 'envelope-error',
    method: 'DELETE',
    pathPrefix: '/api/sub/',
  } as never);
  await assert.rejects(
    () => w.h.call('subscriptions.delete', { id: w.id, expectedRevision: w.rev }),
    (err) => {
      expectCode(err, 503, 'engine_unavailable');
      return true;
    },
  );
  w.h.stub.setBehavior(null);
  assert.ok(w.h.stub.state.subscriptions.some((item) => item.name === 'zz-ps-fail'));
  assert.equal(
    countRows(w.h, 'subscription_content_cache', 'WHERE aggregate_id = ?', w.cacheAgg),
    1,
  );
  assert.equal(
    countRows(w.h, 'app_meta', "WHERE key LIKE 'subscription_host_meta_v1:%'"),
    w.metaCountBefore,
  );
  advanceClock(w.h);
  w.h.stub.setBehavior({ kind: 'http-error', method: 'GET', pathPrefix: '/api/subs', status: 500 });
  await assert.rejects(
    () => w.h.call('subscriptions.triggerSync', { id: w.id }),
    (err) => {
      expectCode(err, 503, 'engine_unavailable');
      return true;
    },
  );
  w.h.stub.setBehavior(null);
  assert.equal(
    countRows(w.h, 'subscription_content_cache', 'WHERE aggregate_id = ?', w.cacheAgg),
    1,
  );
}

async function ac10Timeouts(w: Ac10World): Promise<void> {
  w.h.stub.setBehavior({
    kind: 'delay',
    method: 'PATCH',
    pathPrefix: '/api/sub/',
    delayMs: 250,
    afterDelayStatus: 503,
  });
  const started = Date.now();
  await assert.rejects(
    () =>
      w.h.call('subscriptions.update', {
        id: w.id,
        input: { displayName: 'TimeoutWrite' },
        expectedRevision: w.rev,
      }),
    (err) => {
      expectCode(err, 503, 'engine_unavailable');
      return true;
    },
  );
  assert.ok(Date.now() - started < 2000);
  await new Promise((resolve) => setTimeout(resolve, 300));
  w.h.stub.setBehavior(null);
  const afterTimeout = (await w.h.call('subscriptions.get', { id: w.id })) as JsonRecord;
  assert.equal(afterTimeout.displayName, w.created.displayName);
  assert.equal(afterTimeout.revision, w.rev);
  assert.equal(afterTimeout.updatedAt, w.created.updatedAt);
}

async function ac10CreateDeleteTimeout(w: Ac10World): Promise<void> {
  w.h.stub.setBehavior({
    kind: 'delay',
    method: 'POST',
    pathPrefix: '/api/subs',
    delayMs: 250,
    afterDelayStatus: 503,
  });
  const t0 = Date.now();
  await assert.rejects(
    () =>
      w.h.call('subscriptions.create', {
        input: { name: 'zz-ps-timeout-create', source: 'local', content: 'timeout-content' },
      }),
    (err) => {
      expectCode(err, 503, 'engine_unavailable');
      return true;
    },
  );
  assert.ok(Date.now() - t0 < 2000);
  w.h.stub.setBehavior(null);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(
    w.h.stub.state.subscriptions.some((item) => item.name === 'zz-ps-timeout-create'),
    false,
  );
  assert.equal(
    countRows(w.h, 'app_meta', "WHERE key LIKE 'subscription_host_meta_v1:%'"),
    w.metaCountBefore,
  );
  advanceClock(w.h);
  w.h.stub.setBehavior({
    kind: 'delay',
    method: 'DELETE',
    pathPrefix: '/api/sub/',
    delayMs: 250,
    afterDelayStatus: 503,
  });
  await assert.rejects(
    () => w.h.call('subscriptions.delete', { id: w.id, expectedRevision: w.rev }),
    (err) => {
      expectCode(err, 503, 'engine_unavailable');
      return true;
    },
  );
  w.h.stub.setBehavior(null);
  assert.ok(w.h.stub.state.subscriptions.some((item) => item.name === 'zz-ps-fail'));
}

function assertAc10AuditScan(w: Ac10World): void {
  const failedAudits = auditDetails(w.h, 'plugin_host.api_write').filter(
    (detail) => detail.result === 'failed',
  );
  for (const category of [
    'engine_unavailable',
    'invalid_params',
    'not_found',
    'revision_conflict',
  ]) {
    assert.ok(
      failedAudits.some((detail) => detail.errorCategory === category),
      category,
    );
  }
  const allAuditText = JSON.stringify(w.h.audits);
  for (const sentinel of ['MATRIX-ENGINE', 'MATRIX-CONTENT', 'MATRIX-PATCH', 'MATRIX-DELETE']) {
    assert.equal(allAuditText.includes(sentinel), false);
  }
  assert.equal(JSON.stringify(w.h.logs).includes('base-fail-content'), false);
}

test('AC-10 引擎失败矩阵、超时、404/409/400 映射与无半写/无内容泄露', async (t) => {
  const w = await ac10World(t);
  await ac10CreateMatrix(w);
  await ac10UpdateMatrix(w);
  await ac10DeleteMatrixAndTrigger(w);
  await ac10Timeouts(w);
  await ac10CreateDeleteTimeout(w);
  assertAc10AuditScan(w);
});

test('AC-10 引擎未配置：全部订阅操作 engine_unavailable 且无本地副作用', async (t) => {
  const h = await createSubscriptionHostHarness(t, { noSubstore: true });
  const id = subscriptionIdForName('zz-missing');
  for (const [method, params] of [
    ['subscriptions.list', {}],
    ['subscriptions.get', { id }],
    ['subscriptions.create', { input: { name: 'zz-u', source: 'local', content: 'x' } }],
    ['subscriptions.update', { id, input: { displayName: 'x' }, expectedRevision: 'rev_x' }],
    ['subscriptions.delete', { id, expectedRevision: 'rev_x' }],
    ['subscriptions.triggerSync', { id }],
  ] as const) {
    await assert.rejects(
      () => h.call(method, params as Record<string, unknown>),
      (err) => {
        expectCode(err, 503, 'engine_unavailable');
        assert.equal(String((err as Error).message), '订阅引擎不可用');
        return true;
      },
      method,
    );
  }
  assert.equal(countRows(h, 'aggregates'), 0);
  assert.equal(countRows(h, 'subscription_states'), 0);
  assert.equal(countRows(h, 'subscription_access_tokens'), 0);
  assert.equal(countRows(h, 'subscription_content_cache'), 0);
});

function nestedProcess(depth: number): unknown[] {
  let value: unknown = 'leaf';
  for (let i = 0; i < depth; i += 1) value = { a: value };
  return [value];
}

test('AC-03 process 深度边界：相对 process 根 ≤12 通过、13 拒绝且无引擎写入', async (t) => {
  const h = await createSubscriptionHostHarness(t);
  const ok = (await h.call('subscriptions.create', {
    input: { name: 'zz-ps-depth-ok', source: 'local', content: 'c', process: nestedProcess(11) },
  })) as JsonRecord;
  assert.equal(ok.processCount, 1);
  await assert.rejects(
    () =>
      h.call('subscriptions.create', {
        input: {
          name: 'zz-ps-depth-bad',
          source: 'local',
          content: 'c',
          process: nestedProcess(12),
        },
      }),
    (err) => {
      expectCode(err, 422, 'invalid_params');
      assert.ok(fieldErrorsOf(err).some((item) => item.path === 'input.process'));
      return true;
    },
  );
  assert.equal(
    h.stub.state.subscriptions.some((item) => item.name === 'zz-ps-depth-bad'),
    false,
  );
});

test('AC-10 triggerSync 总预算超时：engine_unavailable + 仅失败审计且状态不变', async (t) => {
  const h = await createSubscriptionHostHarness(t);
  const created = (await createSubscriptionViaHost(h, 'zz-ps-tslow', {
    content: 'base',
  })) as JsonRecord;
  const agg = insertAggregateRow(h, {
    slug: 'zz-ps-tslow-agg',
    name: 'trigger slow',
    config: { subscriptions: ['zz-ps-tslow'] },
  });
  insertCacheRow(h, agg, 'mihomo');
  h.setWriteTimeout(80);
  h.stub.setBehavior({
    kind: 'delay',
    method: 'GET',
    pathPrefix: '/api/subs',
    delayMs: 300,
  });
  await assert.rejects(
    () => h.call('subscriptions.triggerSync', { id: created.id }),
    (err) => {
      expectCode(err, 503, 'engine_unavailable');
      return true;
    },
  );
  h.stub.setBehavior(null);
  assert.equal(countRows(h, 'subscription_content_cache', 'WHERE aggregate_id = ?', agg), 1);
  const after = (await h.call('subscriptions.get', { id: created.id })) as JsonRecord;
  assert.equal(after.revision, created.revision);
  assert.equal(after.updatedAt, created.updatedAt);
  const audits = auditDetails(h, 'plugin_host.api_write').filter(
    (detail) => detail.method === 'subscriptions.triggerSync',
  );
  assert.equal(audits.length, 1);
  assert.equal(audits[0].result, 'failed');
  assert.equal(audits[0].errorCategory, 'engine_unavailable');
});

function neverResolve(): Promise<never> {
  return new Promise<never>(() => undefined);
}

function hangingSubscriptionsPort(): HostSubscriptionsPort {
  return {
    list: async () => [],
    get: neverResolve,
    create: neverResolve,
    update: neverResolve,
    remove: neverResolve,
    triggerSync: neverResolve,
  };
}

test('AC-10 宿主超时后原端口 promise 迟到完成：只写失败审计、无成功审计', async (t) => {
  const h = await createSubscriptionHostHarness(t, { noSubstore: true });
  let resolveLate: ((value: HostSubscriptionProjection) => void) | undefined;
  const port = hangingSubscriptionsPort();
  port.create = () =>
    new Promise<HostSubscriptionProjection>((resolve) => {
      resolveLate = resolve;
    });
  h.api.subscriptions = port;
  h.setWriteTimeout(80);
  await assert.rejects(
    () => h.call('subscriptions.create', { input: { name: 'zz-late' } }),
    (err) => {
      expectCode(err, 503, 'engine_unavailable');
      return true;
    },
  );
  assert.ok(resolveLate);
  resolveLate?.({
    id: `sub_${'a'.repeat(43)}`,
    name: 'zz-late',
    displayName: '',
    remark: '',
    tag: [],
    enabled: true,
    source: 'local',
    mergeSources: '',
    host: '',
    urlCount: 0,
    processCount: 0,
    noCache: false,
    noFlow: false,
    revision: `rev_${'a'.repeat(43)}`,
    updatedAt: null,
  });
  await new Promise((resolve) => setTimeout(resolve, 150));
  const writes = auditDetails(h, 'plugin_host.api_write');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].result, 'failed');
  assert.equal(writes[0].errorCategory, 'engine_unavailable');
});

test('AC-10 IPC 中止信号立即失败且只写一次失败审计', async (t) => {
  const h = await createSubscriptionHostHarness(t, { noSubstore: true });
  h.api.subscriptions = hangingSubscriptionsPort();
  h.setWriteTimeout(5000);
  const controller = new AbortController();
  const call = dispatchHostApi(
    h.api,
    h.identity,
    'subscriptions.create',
    { input: { name: 'zz-abort' } },
    undefined,
    { signal: controller.signal },
  );
  setTimeout(() => controller.abort(), 30);
  await assert.rejects(call, (err) => {
    expectCode(err, 503, 'engine_unavailable');
    return true;
  });
  const writes = auditDetails(h, 'plugin_host.api_write');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].result, 'failed');
  assert.equal(writes[0].errorCategory, 'engine_unavailable');
});

async function ac13ReadBucket(h: SubscriptionHostHarness, id: string): Promise<void> {
  let reads = 0;
  try {
    for (let i = 0; i < 300; i += 1) {
      await h.call('subscriptions.list');
      reads += 1;
    }
    for (let i = 0; i < 300; i += 1) {
      await h.call('subscriptions.get', { id });
      reads += 1;
    }
  } catch (err) {
    assert.fail(`read ${reads} failed unexpectedly: ${String(err)}`);
  }
  await assert.rejects(
    () => h.call('subscriptions.get', { id }),
    (err) => {
      expectCode(err, 429, 'rate_limited');
      return true;
    },
  );
  await assert.rejects(
    () => h.call('subscriptions.list'),
    (err) => {
      expectCode(err, 429, 'rate_limited');
      return true;
    },
  );
  const deniedRead = auditDetails(h, 'plugin_host.api_denied').filter(
    (detail) => detail.method === 'subscriptions.get',
  );
  assert.equal(deniedRead.length, 1);
  assert.equal(deniedRead[0].reason, 'rate_limited');
  h.clock.advance(60_001);
  assert.equal(((await h.call('subscriptions.list')) as { items: unknown[] }).items.length, 1);
}

async function ac13WriteBucket(h: SubscriptionHostHarness, id: string): Promise<void> {
  for (let i = 0; i < 60; i += 1) {
    const synced = (await h.call('subscriptions.triggerSync', { id })) as JsonRecord;
    assert.equal(synced.synced, true);
  }
  const writesBefore = h.stub.state.requests.length;
  await assert.rejects(
    () =>
      h.call('subscriptions.update', {
        id,
        input: { displayName: 'Blocked' },
        expectedRevision: 'rev_any',
      }),
    (err) => {
      expectCode(err, 429, 'rate_limited');
      return true;
    },
  );
  assert.equal(h.stub.state.requests.length, writesBefore);
  assert.ok(
    auditDetails(h, 'plugin_host.api_denied').some(
      (detail) => detail.method === 'subscriptions.update' && detail.reason === 'rate_limited',
    ),
  );
}

async function ac13LargeConcurrency(h: SubscriptionHostHarness): Promise<void> {
  h.clock.advance(60_001);
  const big = 'b'.repeat(1024 * 1024 + 10);
  h.stub.setBehavior({ kind: 'delay', method: 'POST', pathPrefix: '/api/subs', delayMs: 150 });
  const creates = [1, 2, 3].map((index) =>
    h.call('subscriptions.create', {
      input: { name: `zz-ps-big-${index}`, source: 'local', content: big },
    }),
  );
  const settled = await Promise.allSettled(creates);
  h.stub.setBehavior(null);
  assert.equal(settled.filter((item) => item.status === 'fulfilled').length, 2);
  const rejected = settled.find((item) => item.status === 'rejected') as PromiseRejectedResult;
  expectCode(rejected.reason, 429, 'rate_limited');
  const after = (await h.call('subscriptions.create', {
    input: { name: 'zz-ps-big-4', source: 'local', content: 'small' },
  })) as JsonRecord;
  assert.equal(after.name, 'zz-ps-big-4');
}

test('AC-13 共享限流桶（读 600 / 写 60）与大型负载并发有界', async (t) => {
  const h = await createSubscriptionHostHarness(t, {
    subscriptions: [
      {
        name: 'zz-ps-rl',
        source: 'local',
        content: 'rate-limit-content',
        displayName: '限流订阅',
      },
    ],
  });
  const id = subscriptionIdForName('zz-ps-rl');
  await ac13ReadBucket(h, id);
  await ac13WriteBucket(h, id);
  await ac13LargeConcurrency(h);
});
