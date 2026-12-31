/*
 * 完整配置订阅（数据校验/links/公开合并/缓存/固定错误/QX 端点/预览）集成测试。
 * 临时 DATA_DIR + 本地 Sub-Store stub；夹具全部使用合成域/示例 IP，前缀 fc-。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createB3bApp, closeB3b, json, auditRows } from './helpers/b3b-app.ts';
import { startSubstoreStub } from './helpers/substore-stub-engine.ts';
import { seedAggregate } from './helpers/b3b-seed.ts';
import {
  ageCache,
  listCacheRows,
  readCacheRow,
  updateCacheFields,
  waitFor,
} from './helpers/subscription-content-cache.ts';

const SOURCE = 'fc-sub-source';
const TOKEN = 'fc-rules-token-0123456789';
const AGG_TOKEN = 'fc-aggregate-token-0123456789';
const RULE_SLUG = 'fc-rule-qx';
const RAW = (client: string) => `fc-raw-${client}`;
const RULE_URL = `https://subdeck.example.test/rules/proxy/${RULE_SLUG}?token=${TOKEN}`;

const RULE_FIXTURE = [
  '+.example.com',
  '.example.org',
  '*.example.net',
  'bare.example.test',
  '192.0.2.10',
  '198.51.100.0/24',
  '2001:db8::1',
  '2001:db8:1::/48',
  '+.example.com',
  'example.com',
  'DOMAIN-SUFFIX,ok.example.test,PROXY',
  'IP-CIDR,203.0.113.0/24,no-resolve',
  'MATCH,DIRECT',
  'DOMAIN-WILDCARD,*.wild.example.test,PROXY',
  'GEOIP,CN,DIRECT',
].join('\n');

const MIHOMO_TPL = [
  'proxies:',
  '  - { name: 直连, type: direct, udp: true }',
  'proxy-groups:',
  '  - name: 默认代理',
  '    type: select',
  '    include-all: true',
  'rule-providers:',
  '  proxy:',
  '    type: http',
  '    behavior: classical',
  '    url: ' + RULE_URL,
  'rules:',
  '  - RULE-SET,proxy,默认代理',
  '  - MATCH,直连',
].join('\n');
const LOON_TPL = [
  '[General]',
  'loglevel = info',
  '[Proxy]',
  '静态节点 = direct, 192.0.2.1',
  '[Remote Rule]',
  `${RULE_URL}, policy=默认, tag=代理规则, enabled=true`,
  '[Rule]',
  'FINAL,静态节点',
].join('\n');
const SURGE_TPL = [
  '[General]',
  'loglevel = notify',
  '[Proxy Group]',
  'Proxy = select, include-all-proxies=true, policy-regex-filter=.*',
  '[Rule]',
  `RULE-SET,${RULE_URL},Proxy`,
  'FINAL,Proxy',
].join('\n');
const SING_TPL = JSON.stringify({
  log: { level: 'info' },
  outbounds: [
    { type: 'direct', tag: 'direct' },
    { type: 'selector', tag: 'proxy', outbounds: ['__PROXIES__', 'direct'] },
  ],
  route: {
    rule_set: [{ tag: 'rules', type: 'remote', format: 'source', url: RULE_URL }],
    rules: [{ rule_set: ['rules'], action: 'route', outbound: 'direct' }],
  },
});
const SHADOW_TPL = [
  '[General]',
  'bypass-system = true',
  '[Proxy Group]',
  'Proxy = select, policy-regex-filter=.*',
  '[Rule]',
  `RULE-SET,${RULE_URL},Proxy`,
  'FINAL,Proxy',
].join('\n');
const QX_TPL = [
  '[general]',
  'server_check_url=http://www.gstatic.com/generate_204',
  '[policy]',
  'static=direct, server-tag-regex=.*',
  '[server_local]',
  'shadowsocks=192.0.2.2:1, method=aes-128-gcm, password=x, tag=静态节点',
  '[filter_remote]',
  `${RULE_URL.replace(/\?token=.*/, '.qx.txt?token=' + TOKEN)}, tag=代理规则, force-policy=static, enabled=true`,
  '[filter_local]',
  'host-suffix, local.example.test, direct',
].join('\n');

const ENGINE = {
  ClashMeta:
    'proxies:\n  - { name: node-a, type: ss, server: 192.0.2.10, port: 443, cipher: aes-128-gcm, password: x }\n  - { name: 直连, type: direct, udp: false }\n',
  Loon: 'node-loon=vless,192.0.2.10,443,username=u1,tls=true,sni=example.test\n静态节点=direct,192.0.2.9\n',
  Surge: 'node-surge = hysteria2, 192.0.2.12, 8443, password=p, sni=example.test\n',
  singbox: JSON.stringify({
    outbounds: [{ type: 'vless', tag: 'node-a', server: '192.0.2.10' }],
    endpoints: [],
  }),
  V2Ray: Buffer.from(
    'vless://11111111-2222-3333-4444-555555555555@192.0.2.10:443?encryption=none&security=tls&sni=example.test#node-vless\nhysteria2://pass@192.0.2.12:8443?sni=example.test&insecure=1#node-hy2\n',
  ).toString('base64'),
  QuantumultX:
    'vless=192.0.2.10:443, method=none, password=u1, tls-verification=false, tag=node-qx\nshadowsocks=192.0.2.9:1, method=aes-128-gcm, password=x, tag=静态节点\n',
};

type World = {
  app: Awaited<ReturnType<typeof createB3bApp>>;
  stub: Awaited<ReturnType<typeof startSubstoreStub>>;
  accessLogs: Array<Record<string, unknown>>;
  subId: number;
  subSlug: string;
  emptyId: number;
  emptySlug: string;
  tokenId: number;
  tokenSlug: string;
};

type RawTemplateSpec = { client: string; content: string; accessToken?: string };

async function createRawTemplate(app: World['app'], spec: RawTemplateSpec) {
  const resource = await app.request('POST', '/api/v1/resources', {
    body: {
      name: `fc-tpl-${spec.client}`,
      slug: `fc-res-${spec.client}`,
      kind: 'raw',
      content: spec.content,
    },
  });
  assert.equal(resource.statusCode, 201, resource.payload);
  const resourceId = json(resource).data.resource.id as number;
  const aggregate = await app.request('POST', '/api/v1/aggregates', {
    body: {
      name: `fc-tpl-${spec.client}`,
      slug: RAW(spec.client),
      kind: 'file',
      config: { format: 'raw', resourceIds: [resourceId] },
      ...(spec.accessToken ? { accessToken: spec.accessToken } : {}),
    },
  });
  assert.equal(aggregate.statusCode, 201, aggregate.payload);
  return {
    id: json(aggregate).data.aggregate.id as number,
    resourceId: resourceId,
  };
}

async function createRulesFixture(app: World['app']) {
  const resource = await app.request('POST', '/api/v1/resources', {
    body: {
      name: 'fc-rules-res',
      slug: 'fc-res-rule-qx',
      kind: 'rules',
      ruleType: 'proxy',
      behavior: 'classical',
      format: 'text',
      content: RULE_FIXTURE,
    },
  });
  assert.equal(resource.statusCode, 201, resource.payload);
  const ruleId = json(resource).data.resource.id as number;
  const aggregate = await app.request('POST', '/api/v1/aggregates', {
    body: {
      name: 'fc-rule-qx',
      slug: RULE_SLUG,
      kind: 'rules',
      config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
      ruleIds: [ruleId],
      accessToken: TOKEN,
    },
  });
  assert.equal(aggregate.statusCode, 201, aggregate.payload);
}

async function createSubscriptionAggregate(
  app: World['app'],
  slug: string,
  templates?: Record<string, string>,
  accessToken?: string,
) {
  const config = templates ? { fullConfig: { templates } } : {};
  const response = await app.request('POST', '/api/v1/aggregates', {
    body: {
      name: slug,
      slug,
      kind: 'substore',
      subscriptions: [SOURCE],
      config,
      ...(accessToken ? { accessToken } : {}),
    },
  });
  assert.equal(response.statusCode, 201, response.payload);
  return json(response).data.aggregate.id as number;
}

async function createWorld(): Promise<World> {
  const stub = await startSubstoreStub({
    subscriptions: [{ name: SOURCE, source: 'remote', url: 'https://upstream.example/fc' }],
  });
  stub.state.downloadBodies = ENGINE;
  const accessLogs: Array<Record<string, unknown>> = [];
  const accessLogSink = Object.assign(
    (record: unknown) => {
      accessLogs.push(record as Record<string, unknown>);
    },
    { dispose: () => undefined },
  );
  const app = await createB3bApp({ substoreBaseUrl: stub.origin, accessLogSink });
  const templates: Record<string, string> = {
    mihomo: `/raw/${RAW('mihomo')}`,
    loon: `/raw/${RAW('loon')}`,
    surge: `/raw/${RAW('surge')}`,
    singbox: `/raw/${RAW('singbox')}`,
    shadowrocket: `/raw/${RAW('shadowrocket')}`,
    quantumultx: `/raw/${RAW('quantumultx')}`,
  };
  const specs: RawTemplateSpec[] = [
    { client: 'mihomo', content: MIHOMO_TPL },
    { client: 'loon', content: LOON_TPL },
    { client: 'surge', content: SURGE_TPL },
    { client: 'singbox', content: SING_TPL },
    { client: 'shadowrocket', content: SHADOW_TPL },
    { client: 'quantumultx', content: QX_TPL },
  ];
  for (const spec of specs) await createRawTemplate(app, spec);
  await createRulesFixture(app);
  const subId = await createSubscriptionAggregate(app, 'fc-sub', templates);
  const emptyId = await createSubscriptionAggregate(app, 'fc-sub-empty', {});
  const tokenId = await createSubscriptionAggregate(
    app,
    'fc-sub-token',
    { mihomo: `/raw/${RAW('mihomo')}` },
    AGG_TOKEN,
  );
  return {
    app,
    stub,
    accessLogs,
    subId,
    subSlug: 'fc-sub',
    emptyId,
    emptySlug: 'fc-sub-empty',
    tokenId,
    tokenSlug: 'fc-sub-token',
  };
}

function dbPathOf(app: World['app']) {
  return `${app.dir}/subdeck.db`;
}

function cacheRows(app: World['app'], aggregateId: number) {
  return listCacheRows({ dbPath: dbPathOf(app) }, aggregateId);
}

function cacheRow(app: World['app'], aggregateId: number, formatId: string) {
  return readCacheRow({ dbPath: dbPathOf(app) }, aggregateId, formatId);
}

function age(app: World['app'], aggregateId: number, formatId: string) {
  return ageCache({ dbPath: dbPathOf(app) }, aggregateId, formatId);
}

function updateFields(
  app: World['app'],
  aggregateId: number,
  formatId: string,
  fields: Record<string, string | number | null>,
) {
  return updateCacheFields({ dbPath: dbPathOf(app) }, aggregateId, formatId, fields);
}

function pub(
  app: World['app'],
  url: string,
  opts: { method?: string; headers?: Record<string, string> } = {},
) {
  return app.app.inject({
    method: opts.method || 'GET',
    url,
    headers: opts.headers || {},
  });
}

test.before(async () => {
  (globalThis as unknown as { __fcWorld?: World }).__fcWorld = await createWorld();
});

test.after(async () => {
  const world = (globalThis as unknown as { __fcWorld?: World }).__fcWorld;
  if (!world) return;
  await closeB3b(world.app);
  await world.stub.close();
});

function world(): World {
  const value = (globalThis as unknown as { __fcWorld?: World }).__fcWorld;
  assert.ok(value, 'fc world 未初始化');
  return value;
}

test('AC-01 保存与回显：六客户端模板写库并回显', async () => {
  const { app } = world();
  const detail = await app.request('GET', `/api/v1/aggregates/${world().subId}`);
  assert.equal(detail.statusCode, 200);
  const config = json(detail).data.config as {
    fullConfig?: { templates?: Record<string, string> };
  };
  assert.deepEqual(config.fullConfig?.templates, {
    mihomo: '/raw/fc-raw-mihomo',
    loon: '/raw/fc-raw-loon',
    surge: '/raw/fc-raw-surge',
    singbox: '/raw/fc-raw-singbox',
    shadowrocket: '/raw/fc-raw-shadowrocket',
    quantumultx: '/raw/fc-raw-quantumultx',
  });
  const fetched = await app.request('GET', '/api/v1/aggregates');
  assert.equal(fetched.statusCode, 200);
});

test('AC-02 校验 422：未知键/协议/控制字符/超长/userinfo/raw query/结构', async () => {
  const { app } = world();
  const bad = [
    { templates: { clash: '/raw/fc-raw-mihomo' } },
    { templates: { mihomo: 'ftp://example.test/a' } },
    { templates: { mihomo: 'file:///etc/passwd' } },
    { templates: { mihomo: 'https://example.test/a\nb' } },
    { templates: { mihomo: 'https://example.test/\u0000' } },
    { templates: { mihomo: 'https://example.test/' + 'a'.repeat(2049) } },
    { templates: { mihomo: 'https://user:pass@example.test/t' } },
    { templates: { mihomo: '/raw/fc-raw-mihomo?foo=1' } },
    { templates: { mihomo: '/raw/fc-raw-mihomo?token=a&b=1' } },
    { templates: { mihomo: '/raw/fc-raw-mihomo#frag' } },
    { templates: [] },
    { templates: 'x' },
    { templates: { mihomo: null } },
    { templates: { mihomo: '' } },
    { templates: { mihomo: '   ' } },
    { templates: { mihomo: 1 } },
  ];
  for (const fullConfig of bad) {
    const res = await app.request('POST', '/api/v1/aggregates', {
      body: {
        name: 'fc-bad',
        kind: 'substore',
        subscriptions: [SOURCE],
        config: { fullConfig },
      },
    });
    assert.equal(res.statusCode, 422, `${JSON.stringify(fullConfig)}: ${res.payload}`);
    const body = json(res);
    assert.equal(body.error.code, 'validation_failed');
    const paths = body.error.fieldErrors.map((item: { path: string }) => item.path);
    assert.ok(
      paths.some((path: string) => path.includes('config.fullConfig')),
      paths.join(','),
    );
    assert.ok(!res.payload.includes('fixture-token'));
  }
  for (const fullConfig of [null, [], 'x', 1]) {
    const res = await app.request('POST', '/api/v1/aggregates', {
      body: { name: 'fc-bad', kind: 'substore', subscriptions: [SOURCE], config: { fullConfig } },
    });
    assert.equal(res.statusCode, 422, `fullConfig=${JSON.stringify(fullConfig)}`);
  }
  const unknownField = await app.request('POST', '/api/v1/aggregates', {
    body: {
      name: 'fc-bad',
      kind: 'substore',
      subscriptions: [SOURCE],
      config: { fullConfig: { templates: {}, other: 1 } },
    },
  });
  assert.equal(unknownField.statusCode, 422);
  assert.ok(
    json(unknownField).error.fieldErrors.some((e: { path: string }) =>
      e.path.includes('fullConfig.other'),
    ),
  );
});

test('AC-02 合法边界：trim、/raw token、http(s) 外部 URL 可保存', async () => {
  const { app } = world();
  const res = await app.request('POST', '/api/v1/aggregates', {
    body: {
      name: 'fc-ok',
      slug: 'fc-ok',
      kind: 'substore',
      subscriptions: [SOURCE],
      config: {
        fullConfig: {
          templates: {
            mihomo: '  /raw/fc-raw-mihomo?token=fixture-token  ',
            loon: 'http://example.test/loon.conf',
            surge: 'https://example.test/surge.conf',
          },
        },
      },
    },
  });
  assert.equal(res.statusCode, 201, res.payload);
  const id = json(res).data.aggregate.id as number;
  const detail = await app.request('GET', `/api/v1/aggregates/${id}`);
  assert.deepEqual(json(detail).data.config.fullConfig.templates, {
    mihomo: '/raw/fc-raw-mihomo?token=fixture-token',
    loon: 'http://example.test/loon.conf',
    surge: 'https://example.test/surge.conf',
  });
  const cleanup = await app.request('DELETE', `/api/v1/aggregates/${id}`, {
    headers: { 'if-match': detail.headers.etag as string },
  });
  assert.ok([200, 204].includes(cleanup.statusCode));
});

test('AC-03 PUT 局部更新：省略沿用、空对象清空、旧聚合保持', async () => {
  const { app } = world();
  const create = await app.request('POST', '/api/v1/aggregates', {
    body: {
      name: 'fc-partial',
      slug: 'fc-partial',
      kind: 'substore',
      subscriptions: [SOURCE],
      config: {},
    },
  });
  assert.equal(create.statusCode, 201, create.payload);
  const id = json(create).data.aggregate.id as number;
  let detail = await app.request('GET', `/api/v1/aggregates/${id}`);
  let config: { fullConfig?: { templates?: Record<string, string> } } = json(detail).data.config;
  assert.equal('fullConfig' in config, false, '旧聚合保持无 fullConfig');
  const put = async (body: Record<string, unknown>) => {
    detail = await app.request('GET', `/api/v1/aggregates/${id}`);
    return app.request('PUT', `/api/v1/aggregates/${id}`, {
      headers: { 'if-match': detail.headers.etag as string },
      body: { name: 'fc-partial', ...body },
    });
  };
  let res = await put({ config: { fullConfig: { templates: { mihomo: '/raw/fc-raw-mihomo' } } } });
  assert.equal(res.statusCode, 200, res.payload);
  res = await put({ config: { nodeDrop: { enabled: false } } });
  assert.equal(res.statusCode, 200, res.payload);
  detail = await app.request('GET', `/api/v1/aggregates/${id}`);
  config = json(detail).data.config as { fullConfig?: { templates?: Record<string, string> } };
  assert.deepEqual(config.fullConfig?.templates, { mihomo: '/raw/fc-raw-mihomo' });
  res = await put({ config: { fullConfig: {} } });
  assert.equal(res.statusCode, 200, res.payload);
  detail = await app.request('GET', `/api/v1/aggregates/${id}`);
  config = json(detail).data.config as { fullConfig?: { templates?: Record<string, string> } };
  assert.deepEqual(config.fullConfig?.templates, {});
  await app.request('DELETE', `/api/v1/aggregates/${id}`, {
    headers: { 'if-match': detail.headers.etag as string },
  });
});

test('AC-05 links full：URL 形状、token 仅启用密钥时、未配置/非 substore 422', async () => {
  const { app } = world();
  const open = await app.request('POST', `/api/v1/aggregates/${world().subId}/links`, {
    body: { full: 'quantumultx' },
  });
  assert.equal(open.statusCode, 200, open.payload);
  const openData = json(open).data;
  assert.equal(openData.publicPath, '/sub/fc-sub?full=1&target=quantumultx');
  assert.ok(openData.url.endsWith('/sub/fc-sub?full=1&target=quantumultx'));
  assert.equal(openData.hasAccessToken, false);
  const secured = await app.request('POST', `/api/v1/aggregates/${world().tokenId}/links`, {
    body: { full: 'mihomo' },
  });
  assert.equal(secured.statusCode, 200, secured.payload);
  const securedData = json(secured).data;
  assert.equal(securedData.publicPath, '/sub/fc-sub-token?full=1&target=mihomo');
  assert.ok(securedData.url.includes('target=mihomo'));
  assert.ok(securedData.url.includes(`token=${encodeURIComponent(AGG_TOKEN)}`));
  assert.equal(securedData.hasAccessToken, true);
  const unconfigured = await app.request('POST', `/api/v1/aggregates/${world().tokenId}/links`, {
    body: { full: 'loon' },
  });
  assert.equal(unconfigured.statusCode, 422, unconfigured.payload);
  assert.equal(json(unconfigured).error.fieldErrors[0].message, '该客户端未配置完整配置模板');
  assert.ok(!unconfigured.payload.includes(AGG_TOKEN));
  const invalid = await app.request('POST', `/api/v1/aggregates/${world().subId}/links`, {
    body: { full: 'clash' },
  });
  assert.equal(invalid.statusCode, 422);
  const mixed = await app.request('POST', `/api/v1/aggregates/${world().subId}/links`, {
    body: { full: 'mihomo', format: 'mihomo' },
  });
  assert.equal(mixed.statusCode, 422);
  const rules = await app.request('POST', `/api/v1/aggregates/${world().subId}/links`, {
    body: {},
  });
  assert.equal(rules.statusCode, 200, '既有默认链接回归');
  assert.equal(json(rules).data.publicPath, '/sub/fc-sub');
  for (const row of auditRows(app.db, 'aggregate.link')) {
    assert.ok(!String(row.detail).includes(AGG_TOKEN));
    assert.ok(!String(row.detail).includes('token='));
  }
});

function setSubEnabled(app: World['app'], enabled: boolean) {
  app.db
    .prepare(
      `INSERT INTO subscription_states (name, enabled, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(name) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at`,
    )
    .run(SOURCE, enabled ? 1 : 0, new Date().toISOString());
}

test('AC-08/16 优先级：全停用 503 优先于未配置 404；无成员 502；停用聚合 404', async () => {
  const { app: b3bApp } = world();
  await createSubscriptionAggregate(b3bApp, 'fc-priority', { mihomo: `/raw/${RAW('mihomo')}` });
  await createSubscriptionAggregate(b3bApp, 'fc-priority-empty', {});
  setSubEnabled(b3bApp, false);
  try {
    for (const slug of ['fc-priority', 'fc-priority-empty']) {
      const res = await pub(b3bApp, `/sub/${slug}?full=1&target=mihomo`);
      assert.equal(res.statusCode, 503, `${slug}: ${res.payload}`);
      assert.equal(res.body, 'All Subscriptions Disabled');
      assert.equal(res.headers['cache-control'], 'no-store');
      assert.equal(res.headers.etag, undefined);
    }
  } finally {
    setSubEnabled(b3bApp, true);
  }
  const noMembersId = seedAggregate(b3bApp.db, {
    slug: 'fc-nomembers',
    name: 'fc-nomembers',
    kind: 'substore',
    config: JSON.stringify({
      subscriptions: [],
      fullConfig: { templates: { mihomo: `/raw/${RAW('mihomo')}` } },
    }),
  });
  assert.ok(noMembersId > 0);
  const noMembers = await pub(b3bApp, '/sub/fc-nomembers?full=1&target=mihomo');
  assert.equal(noMembers.statusCode, 502, noMembers.payload);
  assert.equal(noMembers.body, 'Format Unavailable');
  const disabled = await b3bApp.request('POST', '/api/v1/aggregates', {
    body: {
      name: 'fc-disabled',
      slug: 'fc-disabled',
      kind: 'substore',
      enabled: false,
      subscriptions: [SOURCE],
      config: { fullConfig: { templates: { mihomo: `/raw/${RAW('mihomo')}` } } },
    },
  });
  assert.equal(disabled.statusCode, 201, disabled.payload);
  const disabledRes = await pub(b3bApp, '/sub/fc-disabled?full=1&target=mihomo');
  assert.equal(disabledRes.statusCode, 404);
  assert.equal(disabledRes.body, 'Not Found');
});

test('AC-08 到期订阅聚合：full=1 返回既有占位订阅，不读模板/缓存', async () => {
  const { app: b3bApp } = world();
  const expiredId = await createSubscriptionAggregate(b3bApp, 'fc-expired', {
    mihomo: `/raw/${RAW('mihomo')}`,
  });
  b3bApp.db
    .prepare('UPDATE aggregates SET expires_at = ? WHERE id = ?')
    .run('2000-01-01T00:00:00.000Z', expiredId);
  const expired = await pub(b3bApp, '/sub/fc-expired?full=1&target=mihomo');
  assert.equal(expired.statusCode, 200, expired.payload);
  assert.equal(expired.headers['x-subdeck-mode'], 'expired');
  assert.equal(expired.headers['x-subdeck-expired'], '1');
  assert.equal(expired.headers['x-subdeck-cache'], undefined);
  assert.ok(expired.body.includes('当前订阅已到期停止'));
  assert.ok(!expired.body.includes('node-a'));
  assert.equal(
    cacheRows(b3bApp, expiredId).filter((row) => row.format_id.startsWith('full:')).length,
    0,
  );
  const expiredBadTarget = await pub(b3bApp, '/sub/fc-expired?full=1&target=json');
  assert.equal(expiredBadTarget.statusCode, 400);
});

test('AC-16 鉴权边界：header/编码 query 可用，HEAD 不绕过，未授权先 404', async () => {
  const { app: b3bApp } = world();
  const fromHeader = await pub(b3bApp, '/sub/fc-sub-token?full=1&target=mihomo', {
    headers: { 'x-access-token': AGG_TOKEN },
  });
  assert.equal(fromHeader.statusCode, 200, fromHeader.payload);
  const encoded = await pub(b3bApp, `/sub/fc-sub-token?%66ull=1&target=mihomo&token=${AGG_TOKEN}`);
  assert.equal(encoded.statusCode, 200, encoded.payload);
  const noTokenHead = await pub(b3bApp, '/sub/fc-sub-token?full=1&target=mihomo', {
    method: 'HEAD',
  });
  assert.equal(noTokenHead.statusCode, 404);
  const wrongTargetHidden = await pub(b3bApp, '/sub/fc-sub-token?full=1&target=json');
  assert.equal(wrongTargetHidden.statusCode, 404, '未授权先 404，不泄漏 target 校验');
  const wrongTargetAuthed = await pub(
    b3bApp,
    `/sub/fc-sub-token?full=1&target=json&token=${AGG_TOKEN}`,
  );
  assert.equal(wrongTargetAuthed.statusCode, 400);
  for (const headers of [fromHeader.headers, encoded.headers]) {
    assert.ok(!JSON.stringify(headers).includes(AGG_TOKEN));
    assert.equal(headers['x-subdeck-full'], '1');
  }
});

test('AC-16 raw 模板停用/过期/错误 token：统一 502；日志/审计不含 token 与模板 URL', async () => {
  const { app: b3bApp } = world();
  const rawDisabled = await createRawTemplate(b3bApp, { client: 'rawdisabled', content: LOON_TPL });
  const rawDetail = await b3bApp.request('GET', `/api/v1/aggregates/${rawDisabled.id}`);
  const disableRes = await b3bApp.request('PUT', `/api/v1/aggregates/${rawDisabled.id}/enabled`, {
    headers: { 'if-match': rawDetail.headers.etag as string },
    body: { enabled: false },
  });
  assert.equal(disableRes.statusCode, 200, disableRes.payload);
  await createSubscriptionAggregate(b3bApp, 'fc-raw-disabled', {
    loon: `/raw/${RAW('rawdisabled')}`,
  });
  const disabledTpl = await pub(b3bApp, '/sub/fc-raw-disabled?full=1&target=loon');
  assert.equal(disabledTpl.statusCode, 502);
  assert.equal(disabledTpl.body, 'Full Config Unavailable');
  await createRawTemplate(b3bApp, { client: 'rawexpired', content: LOON_TPL });
  const expiredList = await b3bApp.request(
    'GET',
    '/api/v1/aggregates?pageSize=200&q=fc-raw-rawexpired',
  );
  const rawId = (json(expiredList).data as Array<{ id: number }>)[0].id;
  b3bApp.db
    .prepare('UPDATE aggregates SET expires_at = ? WHERE id = ?')
    .run('2000-01-01T00:00:00.000Z', rawId);
  await createSubscriptionAggregate(b3bApp, 'fc-raw-expired', {
    loon: `/raw/${RAW('rawexpired')}`,
  });
  const expiredTpl = await pub(b3bApp, '/sub/fc-raw-expired?full=1&target=loon');
  assert.equal(expiredTpl.statusCode, 502);
  assert.equal(expiredTpl.body, 'Full Config Unavailable');
  const audit = await b3bApp.request('GET', '/api/v1/logs/audit?range=all&pageSize=200');
  assert.ok(!audit.payload.includes(AGG_TOKEN));
  const accessRow = await waitFor(() =>
    world().accessLogs.find((record) => {
      const context = record.context as Record<string, unknown> | undefined;
      return context?.slug === 'fc-sub-token' && context?.variant === 'full:mihomo';
    }),
  );
  assert.ok(accessRow, '访问日志应记录完整配置请求');
  const context = accessRow.context as { variant?: string; detail?: { cache?: string } };
  assert.equal(context.variant, 'full:mihomo');
  assert.equal(context.detail?.cache, 'fresh');
  const detailText = JSON.stringify(accessRow);
  assert.ok(!detailText.includes(AGG_TOKEN), '访问日志不出现 token');
  assert.ok(!detailText.includes('raw/fc-raw'), '访问日志不出现模板 URL');
});

test('AC-06 纯节点零回归：无 full / full=0 / full=true / 重复 full 逐字节一致', async () => {
  const { app } = world();
  const base = await pub(app, '/sub/fc-sub?target=mihomo');
  assert.equal(base.statusCode, 200, base.payload);
  assert.equal(base.headers['x-subdeck-mode'], 'passthrough');
  for (const suffix of ['&full=0', '&full=true', '&full=', '&full=1&full=0']) {
    const res = await pub(app, `/sub/fc-sub?target=mihomo${suffix}`);
    assert.equal(res.statusCode, 200, suffix);
    assert.equal(res.body, base.body, `正文 ${suffix}`);
    assert.equal(res.headers['x-subdeck-mode'], 'passthrough', suffix);
    assert.equal(res.headers['x-subdeck-format'], 'mihomo', suffix);
    assert.equal(res.headers.etag, base.headers.etag, `ETag ${suffix}`);
  }
  const unknown = await pub(app, '/sub/fc-sub?target=nope');
  assert.equal(unknown.statusCode, 400);
  assert.equal(unknown.body, 'Unsupported Format');
  for (const target of [
    'json',
    'stash',
    'surfboard',
    'surgemac',
    'egern',
    'v2ray',
    'uri',
    'default',
  ]) {
    const res = await pub(app, `/sub/fc-sub?target=${target}`);
    assert.equal(res.statusCode, 200, target);
    assert.equal(res.headers['x-subdeck-mode'], 'passthrough');
  }
});

test('AC-07 六客户端完整配置主路径与响应头/别名/HEAD/304', async () => {
  const { app } = world();
  for (const client of ['mihomo', 'loon', 'surge', 'singbox', 'shadowrocket', 'quantumultx']) {
    const res = await pub(app, `/sub/fc-sub?full=1&target=${client}`);
    assert.equal(res.statusCode, 200, `${client}: ${res.payload}`);
    assert.equal(res.headers['x-subdeck-mode'], 'full-config', client);
    assert.equal(res.headers['x-subdeck-format'], client, client);
    assert.equal(res.headers['x-subdeck-full'], '1', client);
    assert.equal(res.headers['x-subdeck-cache'], 'fresh', client);
    assert.ok(res.headers['last-modified'], `${client} Last-Modified`);
    assert.equal(res.headers['cache-control'], 'no-cache');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.ok(res.headers.etag, client);
    const expectedType =
      client === 'mihomo' ? 'text/yaml' : client === 'singbox' ? 'application/json' : 'text/plain';
    assert.ok(String(res.headers['content-type']).startsWith(expectedType), `${client} CT`);
  }
  const alias = await pub(app, '/sub/fc-sub?full=1&target=clash');
  assert.equal(alias.statusCode, 200);
  assert.equal(alias.headers['x-subdeck-format'], 'mihomo');
  const qx = await pub(app, '/sub/fc-sub?full=1&target=qx');
  assert.equal(qx.headers['x-subdeck-format'], 'quantumultx');
  const def = await pub(app, '/sub/fc-sub?full=1');
  assert.equal(def.headers['x-subdeck-format'], 'mihomo');
  const head = await pub(app, '/sub/fc-sub?full=1&target=mihomo', { method: 'HEAD' });
  assert.equal(head.statusCode, 200);
  assert.equal(head.body, '');
  assert.equal(head.headers['x-subdeck-mode'], 'full-config');
  const cached = await pub(app, '/sub/fc-sub?full=1&target=mihomo', {
    headers: { 'if-none-match': String(alias.headers.etag) },
  });
  assert.equal(cached.statusCode, 304);
});

test('AC-07 合并内容：mihomo/sing-box/Loon/QX/Shadowrocket 结构与 token 保留', async () => {
  const { app } = world();
  const mihomo = await pub(app, '/sub/fc-sub?full=1&target=mihomo');
  assert.ok(mihomo.body.includes('name: node-a'));
  assert.ok(mihomo.body.includes('name: 直连'));
  assert.ok(mihomo.body.includes(`token=${TOKEN}`));
  assert.ok(mihomo.body.includes('include-all: true'));
  const sing = await pub(app, '/sub/fc-sub?full=1&target=singbox');
  const parsedSing = JSON.parse(sing.body) as {
    outbounds: Array<{ tag: string; outbounds?: string[] }>;
  };
  assert.deepEqual(parsedSing.outbounds.find((item) => item.tag === 'proxy')?.outbounds, [
    'node-a',
    'direct',
  ]);
  assert.ok(sing.body.includes(`token=${TOKEN}`));
  const loon = await pub(app, '/sub/fc-sub?full=1&target=loon');
  assert.ok(loon.body.includes('node-loon=vless'));
  assert.ok(loon.body.includes('[Remote Rule]'));
  assert.ok(loon.body.includes(`token=${TOKEN}`));
  const surge = await pub(app, '/sub/fc-sub?full=1&target=surge');
  assert.ok(surge.body.includes('node-surge = hysteria2'));
  assert.ok(surge.body.includes('include-all-proxies=true'));
  const qx = await pub(app, '/sub/fc-sub?full=1&target=quantumultx');
  assert.ok(qx.body.includes('tag=node-qx'));
  assert.ok(qx.body.includes('tag=静态节点'));
  assert.equal(qx.body.match(/tag=静态节点/g)?.length, 1);
  assert.ok(qx.body.includes('[filter_remote]'));
  const shadow = await pub(app, '/sub/fc-sub?full=1&target=shadowrocket');
  assert.ok(shadow.body.includes('node-vless = vless, 192.0.2.10, 443'));
  assert.ok(shadow.body.includes('node-hy2 = hysteria2'));
  assert.ok(shadow.body.includes('[Proxy Group]'));
});

test('AC-08 固定错误矩阵：未配置 404、不支持 target 400、模板失败 502、鉴权/停用/到期', async () => {
  const { app } = world();
  const notConfigured = await pub(app, '/sub/fc-sub-empty?full=1&target=mihomo');
  assert.equal(notConfigured.statusCode, 404);
  assert.equal(notConfigured.body, 'Full Config Not Configured');
  assert.equal(notConfigured.headers['cache-control'], 'no-store');
  assert.equal(notConfigured.headers['x-content-type-options'], 'nosniff');
  assert.equal(notConfigured.headers.etag, undefined);
  assert.equal(notConfigured.headers['x-subdeck-cache'], undefined);
  const rows = cacheRows(app, world().emptyId);
  assert.equal(rows.filter((row) => row.format_id.startsWith('full:')).length, 0, '未配置不写缓存');
  const badTarget = await pub(app, '/sub/fc-sub?full=1&target=json');
  assert.equal(badTarget.statusCode, 400);
  assert.equal(badTarget.body, 'Unsupported Full Config Target');
  assert.equal(badTarget.headers['cache-control'], 'no-store');
  assert.equal(badTarget.headers.etag, undefined);
  const unknownTarget = await pub(app, '/sub/fc-sub?full=1&target=nope');
  assert.equal(unknownTarget.statusCode, 400);
  assert.equal(unknownTarget.body, 'Unsupported Full Config Target');
  const missing = await pub(app, '/sub/fc-missing?full=1&target=mihomo');
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.body, 'Not Found');
  const wrongToken = await pub(app, '/sub/fc-sub-token?full=1&target=mihomo&token=wrong');
  assert.equal(wrongToken.statusCode, 404);
  assert.equal(wrongToken.body, 'Not Found');
  const okToken = await pub(app, `/sub/fc-sub-token?full=1&target=mihomo&token=${AGG_TOKEN}`);
  assert.equal(okToken.statusCode, 200);
  const headBad = await pub(app, '/sub/fc-sub-token?full=1&target=mihomo', { method: 'HEAD' });
  assert.equal(headBad.statusCode, 404, 'HEAD 不绕过鉴权');
});

test('AC-08 模板不存在/过期 raw/非法模板 → 502 固定文案；到期返回占位订阅', async () => {
  const { app } = world();
  const missingRaw = await app.request('POST', '/api/v1/aggregates', {
    body: {
      name: 'fc-missing-raw',
      slug: 'fc-missing-raw',
      kind: 'substore',
      subscriptions: [SOURCE],
      config: { fullConfig: { templates: { mihomo: '/raw/fc-raw-nope' } } },
    },
  });
  assert.equal(missingRaw.statusCode, 201, missingRaw.payload);
  const missingRes = await pub(app, '/sub/fc-missing-raw?full=1&target=mihomo');
  assert.equal(missingRes.statusCode, 502);
  assert.equal(missingRes.body, 'Full Config Unavailable');
  assert.ok(!missingRes.body.includes('fc-raw-nope'));
  assert.equal(missingRes.headers.etag, undefined);
  assert.equal(missingRes.headers['x-subdeck-cache'], undefined);
  const badTpl = await createRawTemplate(app, { client: 'badtpl', content: 'proxies: [\n' });
  const badAgg = await app.request('POST', '/api/v1/aggregates', {
    body: {
      name: 'fc-bad-tpl',
      slug: 'fc-bad-tpl',
      kind: 'substore',
      subscriptions: [SOURCE],
      config: { fullConfig: { templates: { mihomo: `/raw/${RAW('badtpl')}` } } },
    },
  });
  assert.equal(badAgg.statusCode, 201, badAgg.payload);
  const badRes = await pub(app, '/sub/fc-bad-tpl?full=1&target=mihomo');
  assert.equal(badRes.statusCode, 502);
  assert.equal(badRes.body, 'Full Config Unavailable');
  assert.ok(!badRes.body.includes('proxies'));
  void badTpl;
});

test('AC-09 raw 模板 token 校验与内容更新失效', async () => {
  const { app, stub } = world();
  await createRawTemplate(app, {
    client: 'secrettpl',
    content: LOON_TPL,
    accessToken: 'fc-raw-token-0123456789',
  });
  const create = async (slug: string, url: string) =>
    app.request('POST', '/api/v1/aggregates', {
      body: {
        name: slug,
        slug,
        kind: 'substore',
        subscriptions: [SOURCE],
        config: { fullConfig: { templates: { loon: url } } },
      },
    });
  assert.equal((await create('fc-raw-anon', `/raw/${RAW('secrettpl')}`)).statusCode, 201);
  assert.equal(
    (await create('fc-raw-ok', `/raw/${RAW('secrettpl')}?token=fc-raw-token-0123456789`))
      .statusCode,
    201,
  );
  const anon = await pub(app, '/sub/fc-raw-anon?full=1&target=loon');
  assert.equal(anon.statusCode, 502, 'raw 启用密钥后缺失 token 必须 502');
  assert.equal(anon.body, 'Full Config Unavailable');
  const ok = await pub(app, '/sub/fc-raw-ok?full=1&target=loon');
  assert.equal(ok.statusCode, 200, ok.payload);
  assert.ok(ok.body.includes('node-loon=vless'));
  stub.resetRequests();
  await pub(app, '/sub/fc-raw-ok?full=1&target=loon');
  assert.equal(stub.requestsFor('/download/collection/').length, 0, 'fresh 命中不重复触达引擎');
  // 更新 raw 资源内容后下一次请求输出新模板（内容哈希变化使缓存失效）。
  const list = await app.request('GET', '/api/v1/resources?pageSize=200&q=fc-res-secrettpl');
  const resourceId = (json(list).data as Array<{ id: number }>)[0].id;
  const detail = await app.request('GET', `/api/v1/resources/${resourceId}`);
  const updatedContent = LOON_TPL.replace('loglevel = info', 'loglevel = warn');
  const put = await app.request('PUT', `/api/v1/resources/${resourceId}`, {
    headers: { 'if-match': detail.headers.etag as string },
    body: { name: 'fc-tpl-secrettpl', content: updatedContent },
  });
  assert.ok([200, 201].includes(put.statusCode), put.payload);
  const refreshed = await pub(app, '/sub/fc-raw-ok?full=1&target=loon');
  assert.equal(refreshed.statusCode, 200, refreshed.payload);
  assert.ok(refreshed.body.includes('loglevel = warn'), 'raw 模板更新后输出新内容');
});

test('AC-11 缓存隔离/签名/fresh/stale 不回退纯节点', async () => {
  const { app: b3bApp, stub } = world();
  const slug = 'fc-cache';
  const tpl = await createRawTemplate(b3bApp, { client: 'cachevalid', content: MIHOMO_TPL });
  const created = await b3bApp.request('POST', '/api/v1/aggregates', {
    body: {
      name: slug,
      slug,
      kind: 'substore',
      subscriptions: [SOURCE],
      config: { fullConfig: { templates: { mihomo: `/raw/${RAW('cachevalid')}` } } },
    },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const aggregateId = json(created).data.aggregate.id as number;
  assert.equal((await pub(b3bApp, `/sub/${slug}`)).statusCode, 200);
  assert.equal((await pub(b3bApp, `/sub/${slug}?full=1&target=mihomo`)).statusCode, 200);
  const rows = cacheRows(b3bApp, aggregateId);
  assert.deepEqual(rows.map((row) => row.format_id).sort(), ['full:mihomo', 'mihomo']);
  const fullRow = cacheRow(b3bApp, aggregateId, 'full:mihomo');
  const nodeRow = cacheRow(b3bApp, aggregateId, 'mihomo');
  assert.ok(fullRow && nodeRow);
  assert.notEqual(fullRow.signature, nodeRow.signature);
  assert.ok(fullRow.content.includes('proxies:'));
  // fresh：30 秒内重复请求不触达引擎。
  stub.resetRequests();
  const fresh = await pub(b3bApp, `/sub/${slug}?full=1&target=mihomo`);
  assert.equal(fresh.headers['x-subdeck-cache'], 'fresh');
  assert.equal(stub.requestsFor('/download/collection/').length, 0);
  // stale：拨旧缓存 + 引擎失败 → 返回上次完整配置，而非纯节点正文或 502。
  age(b3bApp, aggregateId, 'full:mihomo');
  stub.setBehavior({ kind: 'http-error', status: 500, pathPrefix: '/download/collection/' });
  const stale = await pub(b3bApp, `/sub/${slug}?full=1&target=mihomo`);
  assert.equal(stale.statusCode, 200, stale.payload);
  assert.equal(stale.body, fullRow.content);
  assert.equal(stale.headers['x-subdeck-cache'], 'stale');
  assert.match(String(stale.headers['x-subdeck-cache-age']), /^\d+$/);
  assert.notEqual(stale.body, nodeRow.content, 'stale 不回退纯节点正文');
  assert.equal((await pub(b3bApp, `/sub/${slug}?target=mihomo`)).body, nodeRow.content);
  // 模板解析失败：不覆盖成功缓存、不返回 stale（模板改动后签名失配，旧行保留但不被读取）。
  stub.setBehavior(null);
  const rowBeforeBroken = cacheRow(b3bApp, aggregateId, 'full:mihomo');
  const detail = await b3bApp.request('GET', `/api/v1/resources/${tpl.resourceId}`);
  const put = await b3bApp.request('PUT', `/api/v1/resources/${tpl.resourceId}`, {
    headers: { 'if-match': detail.headers.etag as string },
    body: { name: 'fc-tpl-cachevalid', content: 'proxies: [\n' },
  });
  assert.ok([200, 201].includes(put.statusCode), put.payload);
  const broken = await pub(b3bApp, `/sub/${slug}?full=1&target=mihomo`);
  assert.equal(broken.statusCode, 502);
  assert.equal(broken.body, 'Full Config Unavailable');
  const rowAfter = cacheRow(b3bApp, aggregateId, 'full:mihomo');
  assert.ok(rowAfter && rowBeforeBroken, '成功缓存行不被解析失败覆盖/清除');
  assert.equal(rowAfter.content, fullRow.content);
  assert.equal(rowAfter.cached_at, rowBeforeBroken.cached_at);
  assert.equal(rowAfter.last_failed_at, rowBeforeBroken.last_failed_at);
  void updateFields;
});

test('AC-13/14 完整配置引用规则 URL+token 原样保留；QX 端点与预览', async () => {
  const { app } = world();
  const qx = await pub(app, `/rules/proxy/${RULE_SLUG}.qx.txt?token=${TOKEN}`);
  assert.equal(qx.statusCode, 200, qx.payload);
  assert.equal(qx.headers['x-subdeck-mode'], 'rules-aggregate');
  assert.equal(qx.headers['x-subdeck-format'], 'quantumultx');
  assert.ok(Number(qx.headers['x-subdeck-converted']) >= 9);
  assert.ok(Number(qx.headers['x-subdeck-skipped']) >= 2);
  assert.ok(qx.headers['last-modified']);
  assert.ok(String(qx.headers['content-type']).startsWith('text/plain'));
  assert.ok(qx.body.includes('host-suffix,example.com'));
  assert.ok(qx.body.includes('host-suffix,bare.example.test'));
  assert.ok(qx.body.includes('ip-cidr,192.0.2.10/32'));
  assert.ok(qx.body.includes('ip6-cidr,2001:db8::1/128'));
  assert.ok(!qx.body.includes('MATCH'));
  const noToken = await pub(app, `/rules/proxy/${RULE_SLUG}.qx.txt`);
  assert.equal(noToken.statusCode, 404);
  const head = await pub(app, `/rules/proxy/${RULE_SLUG}.qx.txt?token=${TOKEN}`, {
    method: 'HEAD',
  });
  assert.equal(head.statusCode, 200);
  assert.equal(head.body, '');
  const cached = await pub(app, `/rules/proxy/${RULE_SLUG}.qx.txt?token=${TOKEN}`, {
    headers: { 'if-none-match': String(qx.headers.etag) },
  });
  assert.equal(cached.statusCode, 304);
  const oldTxt = await pub(app, '/rules/proxy/fc-rule-qx.txt');
  assert.equal(oldTxt.statusCode, 404);
  const aggList = await app.request('GET', '/api/v1/aggregates?pageSize=200&q=fc-rule-qx');
  const aggId = (json(aggList).data as Array<{ id: number }>)[0].id;
  const preview = await app.request(
    'GET',
    `/api/v1/rule-formats/preview?aggregateId=${aggId}&format=quantumultx`,
  );
  assert.equal(preview.statusCode, 200, preview.payload);
  const data = json(preview).data;
  assert.equal(data.format, 'quantumultx');
  assert.equal(data.stats.format, 'quantumultx');
  assert.ok(data.content.includes('host-suffix,example.com'));
  const alias = await app.request(
    'GET',
    `/api/v1/rule-formats/preview?aggregateId=${aggId}&format=qx`,
  );
  assert.equal(alias.statusCode, 200);
  const rawText = await pub(app, `/rules/proxy/${RULE_SLUG}?token=${TOKEN}`);
  assert.equal(rawText.statusCode, 200, rawText.payload);
  assert.ok(rawText.body.includes('DOMAIN-SUFFIX,example.com'));
  assert.ok(rawText.body.includes('IP-CIDR,192.0.2.10/32'));
  assert.ok(rawText.body.includes('IP-CIDR6,2001:db8::1/128'));
  assert.equal(Number(rawText.headers['x-subdeck-rules']), 13);
});

test('AC-11 未配置模板不读取/不覆盖已有完整配置缓存行', async () => {
  const { app: b3bApp } = world();
  const id = world().emptyId;
  b3bApp.db
    .prepare(
      `INSERT OR REPLACE INTO subscription_content_cache
         (aggregate_id, format_id, signature, content, cached_at) VALUES (?, ?, ?, ?, ?)`,
    )
    .run(id, 'full:mihomo', 'old-sig', 'old-content', new Date().toISOString());
  const res = await pub(b3bApp, '/sub/fc-sub-empty?full=1&target=mihomo');
  assert.equal(res.statusCode, 404);
  assert.equal(res.body, 'Full Config Not Configured');
  const row = cacheRow(b3bApp, id, 'full:mihomo');
  assert.ok(row);
  assert.equal(row.signature, 'old-sig');
  assert.equal(row.content, 'old-content');
  assert.equal((await pub(b3bApp, '/sub/fc-sub-empty?full=1&target=loon')).statusCode, 404);
  assert.equal(cacheRow(b3bApp, id, 'full:loon'), null);
});

test('AC-11 模板获取失败不回 stale：停用 raw 模板后已有匹配快照仍 502', async () => {
  const { app: b3bApp } = world();
  const tpl = await createRawTemplate(b3bApp, { client: 'nostale', content: LOON_TPL });
  const aggId = await createSubscriptionAggregate(b3bApp, 'fc-nostale', {
    loon: `/raw/${RAW('nostale')}`,
  });
  const first = await pub(b3bApp, '/sub/fc-nostale?full=1&target=loon');
  assert.equal(first.statusCode, 200, first.payload);
  const before = cacheRow(b3bApp, aggId, 'full:loon');
  assert.ok(before);
  const detail = await b3bApp.request('GET', `/api/v1/aggregates/${tpl.id}`);
  const disabled = await b3bApp.request('PUT', `/api/v1/aggregates/${tpl.id}/enabled`, {
    headers: { 'if-match': detail.headers.etag as string },
    body: { enabled: false },
  });
  assert.equal(disabled.statusCode, 200, disabled.payload);
  const second = await pub(b3bApp, '/sub/fc-nostale?full=1&target=loon');
  assert.equal(second.statusCode, 502, second.payload);
  assert.equal(second.body, 'Full Config Unavailable');
  assert.equal(second.headers['x-subdeck-cache'], undefined);
  const after = cacheRow(b3bApp, aggId, 'full:loon');
  assert.ok(after);
  assert.equal(after.signature, before.signature);
  assert.equal(after.last_failed_at, null, '模板获取失败不写失败冷却');
});

test('AC-12/13 规则格式预览：mihomo 文本/YAML 与 sing-box 同步规范化', async () => {
  const { app } = world();
  const list = await app.request('GET', '/api/v1/aggregates?pageSize=200&q=fc-rule-qx');
  const aggId = (json(list).data as Array<{ id: number }>)[0].id;
  const text = await app.request(
    'GET',
    `/api/v1/rule-formats/preview?aggregateId=${aggId}&format=mihomo-text`,
  );
  assert.equal(text.statusCode, 200, text.payload);
  assert.ok(json(text).data.content.includes('DOMAIN-SUFFIX,example.com'));
  assert.ok(json(text).data.content.includes('IP-CIDR,192.0.2.10/32'));
  assert.ok(json(text).data.content.includes('IP-CIDR6,2001:db8::1/128'));
  const yaml = await app.request(
    'GET',
    `/api/v1/rule-formats/preview?aggregateId=${aggId}&format=mihomo-yaml`,
  );
  assert.equal(yaml.statusCode, 200, yaml.payload);
  assert.ok(json(yaml).data.content.includes('"DOMAIN-SUFFIX,example.com"'));
  const sing = await app.request(
    'GET',
    `/api/v1/rule-formats/preview?aggregateId=${aggId}&format=sing-box`,
  );
  assert.equal(sing.statusCode, 200, sing.payload);
  const rules = JSON.parse(json(sing).data.content).rules as Array<Record<string, string[]>>;
  assert.ok(rules.some((rule) => (rule.domain_suffix || []).includes('example.com')));
  assert.ok(rules.some((rule) => (rule.ip_cidr || []).includes('192.0.2.10/32')));
});

test('AC-15 审计与版本快照不泄露模板 token 明文；访问日志记录 full:<client>', async () => {
  const { app } = world();
  await pub(app, '/sub/fc-sub?full=1&target=mihomo');
  const audits = await app.request('GET', '/api/v1/logs/audit?range=all&pageSize=200');
  assert.equal(audits.statusCode, 200, audits.payload);
  assert.ok(!audits.payload.includes(TOKEN));
  const list = await app.request('GET', '/api/v1/aggregates?pageSize=200&q=fc-raw-ok');
  const agg = (json(list).data as Array<{ id: number }>)[0];
  assert.ok(agg, '缺少带 token 模板 URL 的聚合');
  const versions = await app.request('GET', `/api/v1/aggregates/${agg.id}/versions`);
  assert.equal(versions.statusCode, 200, versions.payload);
  const items = json(versions).data as Array<{ id: number }>;
  assert.ok(items.length >= 1);
  const first = await app.request('GET', `/api/v1/aggregates/${agg.id}/versions/${items[0].id}`);
  assert.equal(first.statusCode, 200, first.payload);
  assert.ok(!first.payload.includes('fc-raw-token-0123456789'), '版本快照不出现 token 明文');
  assert.ok(first.payload.includes('••••'), '版本快照对 ?token= 值脱敏');
});
