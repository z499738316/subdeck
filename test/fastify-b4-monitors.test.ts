/*
 * 3.0-B4 monitors 管理面验收测试（B4-AC-04）。
 *
 * 覆盖：创建/校验/上限/ping 能力、列表分页与汇总、notifyMissing/statusPage、
 * 详情 chart/lastNotification、更新与目标变更清空、enabled 严格布尔、
 * reveal 明文与审计脱敏、key 不可用 503、删除级联、metrics 关/不可达/正常/缓存、
 * 审计 request_id 与 no-store。
 *
 * 目标一律 TEST-NET 字面 IP（192.0.2.7），受禁回环/链路本地/组播/IPv6 回环；
 * VM/DNS/ping 能力全部注入 stub，不真实解析/探测/外连。
 */
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertNoStore,
  auditRows,
  closeB4,
  createB4App,
  findForbiddenKeys,
  json,
  tableCount,
} from './helpers/b4-app.ts';
import { seedHeartbeat, seedMonitor, seedStatusPage } from './helpers/b4-fixtures.ts';

const PING_SUPPORTED = Object.freeze({ supported: true, checked: true });
const PING_UNSUPPORTED = Object.freeze({ supported: false, checked: true });
const VM_DISABLED = Object.freeze({
  enabled: false,
  reason: 'disabled',
  latencyOffsetSeconds: 10,
});
const KEY_UNAVAILABLE = Object.freeze({
  keyPresent: false,
  decrypt: (): null => null,
  encrypt: () => {
    throw new Error('key unavailable');
  },
});

const MONITOR_VIEW_KEYS = [
  'id',
  'name',
  'group',
  'type',
  'status',
  'targetSummary',
  'method',
  'expectedStatus',
  'intervalSeconds',
  'timeoutSeconds',
  'retries',
  'notifyEnabled',
  'enabled',
  'lastCheckedAt',
  'lastResponseMs',
  'lastErrorType',
  'lastFailureReason',
  'lastHttpStatus',
  'certExpiresAt',
  'assertionCount',
  'assertions',
  'maintenance',
  'availability24h',
  'availability30d',
  'heartbeats',
];
const FORBIDDEN_TARGET_KEYS = [
  'target',
  'targetCipher',
  'targetSummaryCipher',
  'target_cipher',
  'target_summary_cipher',
];
const SERVICE_METRIC_WHITELIST = [
  'subdeck_service_availability_percent',
  'subdeck_service_latency_ms',
  'subdeck_service_http_status',
  'subdeck_service_cert_expires_timestamp_seconds',
];
type HttpResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type RequestOptions = {
  body?: unknown;
  headers?: Record<string, string>;
  contentType?: string;
};
type B4Context = Omit<Awaited<ReturnType<typeof createB4App>>, 'request'> & {
  request: (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
};
type SeededMonitor = ReturnType<typeof seedMonitor>;
type MonitorStatus = 'up' | 'down' | 'pending' | 'paused' | 'unsupported';
type ListSpec = {
  name: string;
  status: MonitorStatus;
  enabled: boolean;
  notify: boolean;
  port: number;
};
type Summary = {
  total: number;
  up: number;
  down: number;
  paused: number;
  unsupported: number;
  pending: number;
  overall?: string;
};
type MetricSeriesItem = { metric: string; points: Array<[number, number]> };
type MetricsData = {
  enabled?: boolean;
  range?: string;
  step?: number;
  latencyOffsetSeconds?: number;
  series?: MetricSeriesItem[];
};
type MetricsFetch = ReturnType<typeof createMetricsFetch>;

function appOptions(overrides: Record<string, unknown> = {}) {
  return {
    b4PingCapability: PING_SUPPORTED,
    b4VmConfig: { ...VM_DISABLED },
    ...overrides,
  };
}

async function startApp(
  t: TestContext,
  overrides: Record<string, unknown> = {},
): Promise<B4Context> {
  const context: B4Context = await createB4App(appOptions(overrides));
  t.after(() => closeB4(context));
  return context;
}

function assertJsonSuccess(res: HttpResult) {
  assertNoStore(assert, res);
  assert.match(String(res.headers['content-type'] || ''), /^application\/json/);
}

function assertMonitorView(
  data: Record<string, unknown>,
  { detail = false }: { detail?: boolean } = {},
) {
  const expected = detail
    ? [...MONITOR_VIEW_KEYS, 'chart', 'lastNotification']
    : [...MONITOR_VIEW_KEYS];
  assert.deepEqual(Object.keys(data).sort(), [...expected].sort());
}

function assertNoTargetSecrets(payload: unknown) {
  assert.deepEqual(findForbiddenKeys(payload, FORBIDDEN_TARGET_KEYS), []);
}

function assertApiError(res: HttpResult, status: number, code: string) {
  assert.equal(res.statusCode, status, res.payload);
  const body = json(res);
  assert.ok(body.error, res.payload);
  assert.equal(body.error.code, code);
  assert.ok(Array.isArray(body.error.fieldErrors));
  assert.equal(body.data, undefined);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.ok(res.headers['x-request-id']);
  assert.equal(body.error.requestId, res.headers['x-request-id']);
  return body;
}

function iso(ms: number) {
  return new Date(ms).toISOString();
}

function bucketOf(ms: number) {
  return Math.floor(ms / 300_000) * 300_000;
}

function auditDetail(row: Record<string, unknown>) {
  return JSON.parse(row.detail as string);
}

// 批次 10j：B4 上下文默认生成 secret.key；缺失即失败（与直接解引用等价的显式守卫）。
function requireKey(ctx: B4Context): Buffer {
  assert.ok(ctx.key, 'secret.key 未生成');
  return ctx.key;
}

// 批次 10j：单行查询必有结果；缺失即失败（与直接解引用等价的显式守卫）。
function requireRow(ctx: B4Context, sql: string, ...params: Array<string | number>) {
  const row = ctx.db.prepare(sql).get(...params);
  assert.ok(row, `查询无结果：${sql}`);
  return row;
}

// 批次 10j：审计动作在用例内必存在；缺失即失败（与直接解引用等价的显式守卫）。
function requireAudit(ctx: B4Context, action: string) {
  const audit = auditRows(ctx.db, action).at(-1);
  assert.ok(audit, `缺少审计 ${action}`);
  return audit;
}

/* ---------- 创建 ---------- */

function assertCreateCase(
  ctx: B4Context,
  item: { type: string; target: string; summary: string },
  res: HttpResult,
) {
  const body = json(res);
  const data = body.data;
  assert.equal(res.headers.location, `/api/v1/monitors/${data.id}`);
  assert.equal(data.name, `create-${item.type}`);
  assert.equal(data.group, '');
  assert.equal(data.type, item.type);
  assert.equal(data.status, 'pending');
  assert.equal(data.targetSummary, item.summary);
  // 默认值（§5.4）
  assert.equal(data.method, 'GET');
  assert.equal(data.expectedStatus, 200);
  assert.equal(data.intervalSeconds, 60);
  assert.equal(data.timeoutSeconds, 10);
  assert.equal(data.retries, 2);
  assert.equal(data.notifyEnabled, false);
  assert.equal(data.enabled, true);
  assert.equal(data.lastCheckedAt, null);
  assert.equal(data.lastResponseMs, null);
  assert.equal(data.lastErrorType, '');
  assert.equal(data.lastHttpStatus, 0);
  assert.equal(data.certExpiresAt, null);
  assert.equal(data.availability24h, null);
  assert.equal(data.availability30d, null);
  assert.deepEqual(data.heartbeats, []);
  assertMonitorView(data);
  assertNoTargetSecrets(body);
  if (item.type === 'http') {
    // 摘要只 scheme+host，不泄漏 path/query。
    assert.equal(res.payload.includes('create-secret-path'), false);
    assert.equal(res.payload.includes('probe=1'), false);
  }

  const row = requireRow(
    ctx,
    'SELECT target_cipher, target_summary_cipher FROM service_monitors WHERE id = ?',
    data.id,
  );
  assert.ok(row.target_cipher);
  assert.notEqual(row.target_cipher, item.target);
  assert.notEqual(row.target_summary_cipher, item.summary);
  if (item.type === 'http') {
    assert.equal((row.target_cipher as string).includes('create-secret-path'), false);
  }

  const audit = requireAudit(ctx, 'monitor.create');
  assert.equal(audit.action, 'monitor.create');
  assert.equal(audit.target_type, 'monitor');
  assert.equal(audit.target_id, data.id);
  assert.equal(audit.target_name, `create-${item.type}`);
  assert.equal(audit.request_id, res.headers['x-request-id']);
  assert.equal(JSON.stringify(auditDetail(audit)).includes('192.0.2.7'), false);
}

const INVALID_CREATE_CASES = [
  ['非法类型', { name: 'bad-type', type: 'dns', target: '192.0.2.7' }],
  ['元数据目标', { name: 'metadata', type: 'http', target: 'http://169.254.169.254/latest' }],
  ['回环目标', { name: 'loopback', type: 'http', target: 'http://127.0.0.1/' }],
  ['IPv6 回环', { name: 'loopback-v6', type: 'http', target: 'http://[::1]/' }],
  ['链路本地', { name: 'linklocal', type: 'http', target: `http://169${'.254.1.1'}/` }],
  ['组播', { name: 'multicast', type: 'http', target: 'http://224.0.0.1/' }],
  ['超长目标', { name: 'too-long', type: 'http', target: `http://192.0.2.7/${'a'.repeat(2001)}` }],
  [
    'interval 非枚举',
    { name: 'interval-enum', type: 'http', target: 'http://192.0.2.7:8123/', intervalSeconds: 90 },
  ],
  [
    'interval 越界',
    {
      name: 'interval-range',
      type: 'http',
      target: 'http://192.0.2.7:8123/',
      intervalSeconds: 30,
    },
  ],
  [
    'timeout 下界',
    { name: 'timeout-min', type: 'http', target: 'http://192.0.2.7:8123/', timeoutSeconds: 0 },
  ],
  [
    'timeout 上界',
    { name: 'timeout-max', type: 'http', target: 'http://192.0.2.7:8123/', timeoutSeconds: 61 },
  ],
  ['retries 下界', { name: 'retries-min', type: 'tcp', target: '192.0.2.7:8123', retries: -1 }],
  ['retries 上界', { name: 'retries-max', type: 'tcp', target: '192.0.2.7:8123', retries: 6 }],
  [
    'expectedStatus 下界',
    { name: 'expect-min', type: 'http', target: 'http://192.0.2.7:8123/', expectedStatus: 99 },
  ],
  [
    'expectedStatus 上界',
    { name: 'expect-max', type: 'http', target: 'http://192.0.2.7:8123/', expectedStatus: 600 },
  ],
  [
    '未知 body 字段',
    { name: 'unknown-field', type: 'http', target: 'http://192.0.2.7:8123/', jitter: 1 },
  ],
];

test('B4-AC-04 monitors 创建：http/tcp/ping 201+Location、默认值、摘要、无目标/密文', async (t) => {
  const ctx = await startApp(t);
  const cases = [
    {
      type: 'http',
      target: 'http://192.0.2.7:8123/create-secret-path?probe=1',
      summary: 'http://192.0.2.7:8123',
    },
    { type: 'tcp', target: '192.0.2.7:8123', summary: '192.0.2.7:8123' },
    { type: 'ping', target: '192.0.2.7', summary: '192.0.2.7' },
  ];

  for (const item of cases) {
    const res = await ctx.request('POST', '/api/v1/monitors', {
      body: { name: `create-${item.type}`, type: item.type, target: item.target },
    });
    assert.equal(res.statusCode, 201, res.payload);
    assertJsonSuccess(res);
    assertCreateCase(ctx, item, res);
  }
});

test('B4-AC-04 monitors 创建校验：重名 409、非法类型/受禁目标/越界/未知字段 422', async (t) => {
  const ctx = await startApp(t);
  seedMonitor(ctx.db, requireKey(ctx), {
    name: 'Existing',
    type: 'http',
    target: 'http://192.0.2.7:8123/existing',
    summary: 'http://192.0.2.7:8123',
  });

  // 重名（大小写不敏感）→ 409 conflict。
  const duplicate = await ctx.request('POST', '/api/v1/monitors', {
    body: { name: 'existing', type: 'http', target: 'http://192.0.2.7:8123/dup' },
  });
  assertApiError(duplicate, 409, 'conflict');

  for (const [label, body] of INVALID_CREATE_CASES) {
    const res = await ctx.request('POST', '/api/v1/monitors', { body });
    assertApiError(res, 422, 'validation_failed');
    assert.ok(json(res).error.fieldErrors.length > 0, `${label} 应有 fieldErrors`);
  }

  // 失败请求不产生业务行。
  assert.equal(tableCount(ctx.db, 'service_monitors'), 1);
});

test('B4-AC-04 monitors 上限：已 50 条时创建 422（DB 直接 seed，不靠 API 触发限流）', async (t) => {
  const ctx = await startApp(t);
  for (let index = 1; index <= 50; index += 1) {
    const port = 8000 + index;
    seedMonitor(ctx.db, requireKey(ctx), {
      name: `cap-${index}`,
      type: 'tcp',
      target: `192.0.2.7:${port}`,
      summary: `192.0.2.7:${port}`,
    });
  }
  assert.equal(tableCount(ctx.db, 'service_monitors'), 50);

  const res = await ctx.request('POST', '/api/v1/monitors', {
    body: { name: 'cap-51', type: 'http', target: 'http://192.0.2.7:8123/' },
  });
  const body = assertApiError(res, 422, 'validation_failed');
  assert.match(body.error.message, /50/);
  assert.equal(tableCount(ctx.db, 'service_monitors'), 50);
  assert.equal(auditRows(ctx.db, 'monitor.create').length, 0);
});

test('B4-AC-04 monitors ping 能力不支持：创建 422，列表 pingSupported=false', async (t) => {
  const ctx = await startApp(t, { b4PingCapability: PING_UNSUPPORTED });
  const res = await ctx.request('POST', '/api/v1/monitors', {
    body: { name: 'ping-unsupported', type: 'ping', target: '192.0.2.7' },
  });
  assertApiError(res, 422, 'validation_failed');
  assert.equal(tableCount(ctx.db, 'service_monitors'), 0);

  const list = await ctx.request('GET', '/api/v1/monitors');
  assert.equal(list.statusCode, 200);
  assertJsonSuccess(list);
  assert.equal(json(list).meta.pingSupported, false);
});

test('B4-AC-04 monitors DNS 暂时失败允许保存；目标只给摘要', async (t) => {
  const ctx = await startApp(t, {
    b4DnsLookup: async () => {
      const error: NodeJS.ErrnoException = new Error('temporary dns failure');
      error.code = 'EAI_AGAIN';
      throw error;
    },
  });
  const res = await ctx.request('POST', '/api/v1/monitors', {
    body: {
      name: 'dns-temporary-failure',
      type: 'http',
      target: 'http://unresolved.example.test/health?probe=1',
    },
  });
  assert.equal(res.statusCode, 201, res.payload);
  assertJsonSuccess(res);
  assert.equal(json(res).data.targetSummary, 'http://unresolved.example.test');
  assert.equal(res.payload.includes('/health'), false);
  assert.equal(res.payload.includes('probe=1'), false);
});

/* ---------- 列表 ---------- */

test('B4-AC-04 monitors 列表：空集合分页/meta 合法', async (t) => {
  const ctx = await startApp(t);
  const res = await ctx.request('GET', '/api/v1/monitors');
  assert.equal(res.statusCode, 200);
  assertJsonSuccess(res);
  const body = json(res);
  assert.deepEqual(body.data, []);
  assert.deepEqual(body.pagination, {
    page: 1,
    pageSize: 50,
    total: 0,
    totalPages: 1,
    hasMore: false,
  });
  assert.deepEqual(body.meta.summary, {
    total: 0,
    up: 0,
    down: 0,
    paused: 0,
    unsupported: 0,
    pending: 0,
    overall: 'none',
  });
  assert.equal(body.meta.pingSupported, true);
  assert.equal(body.meta.notifyMissing, false);
  assert.deepEqual(body.meta.statusPage, {
    enabled: false,
    tokenRequired: false,
    path: '',
    tokenHint: '',
  });
  assert.deepEqual(findForbiddenKeys(body, ['token', 'tokenCipher']), []);
});

function buildListSpecs(): ListSpec[] {
  const statuses: MonitorStatus[] = ['up', 'down', 'pending', 'paused', 'unsupported'];
  const specs: ListSpec[] = [];
  for (let index = 0; index < 55; index += 1) {
    specs.push({
      name: `list-${String(index + 1).padStart(2, '0')}`,
      status: statuses[index % statuses.length],
      enabled: index % 7 !== 0,
      notify: index === 0,
      port: 8100 + index,
    });
  }
  return specs;
}

function expectedSummaryOf(specs: ListSpec[]) {
  const summary: Summary = {
    total: specs.length,
    up: 0,
    down: 0,
    paused: 0,
    unsupported: 0,
    pending: 0,
  };
  for (const spec of specs) {
    if (!spec.enabled || spec.status === 'paused') summary.paused += 1;
    else summary[spec.status] += 1;
  }
  summary.overall =
    summary.down > 0
      ? 'abnormal'
      : summary.pending > 0
        ? 'checking'
        : summary.up === 0
          ? 'none'
          : 'normal';
  return summary;
}

function seedListWorld(ctx: B4Context) {
  const specs = buildListSpecs();
  const seeded = specs.map((spec) =>
    seedMonitor(ctx.db, requireKey(ctx), {
      name: spec.name,
      type: 'http',
      target: `http://192.0.2.7:${spec.port}/page`,
      summary: `http://192.0.2.7:${spec.port}`,
      status: spec.status,
      enabled: spec.enabled,
      notify: spec.notify,
    }),
  );
  const slug = `sp-${'b4'.repeat(16)}`;
  const statusToken = 'spt_B4fixtureStatusToken0123456789';
  seedStatusPage(ctx.db, requireKey(ctx), {
    enabled: true,
    tokenRequired: true,
    token: statusToken,
    slug,
  });
  ctx.db
    .prepare(
      `INSERT INTO notification_channels
         (name, type, enabled, events, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run('b4-service-down', 'webhook', 1, JSON.stringify(['service_down']), iso(0), iso(0));
  const baseMs = Date.parse('2026-01-05T00:00:00.000Z');
  for (let index = 0; index < 55; index += 1) {
    seedHeartbeat(ctx.db, seeded[0].id, {
      status: index % 2 === 0 ? 'up' : 'down',
      checkedAt: iso(baseMs + index * 60_000),
      responseMs: 10 + index,
    });
  }
  return { specs, seeded, expectedSummary: expectedSummaryOf(specs), slug, statusToken, baseMs };
}

async function assertListPagination(ctx: B4Context, world: ReturnType<typeof seedListWorld>) {
  const first = await ctx.request('GET', '/api/v1/monitors?page=1&pageSize=10');
  assert.equal(first.statusCode, 200);
  assertJsonSuccess(first);
  const page1 = json(first);
  assert.equal(page1.data.length, 10);
  assert.deepEqual(page1.pagination, {
    page: 1,
    pageSize: 10,
    total: 55,
    totalPages: 6,
    hasMore: true,
  });
  assert.deepEqual(page1.meta.summary, world.expectedSummary);
  assert.equal(page1.meta.pingSupported, true);
  assert.equal(page1.meta.notifyMissing, false);
  assert.deepEqual(page1.meta.statusPage, {
    enabled: true,
    tokenRequired: true,
    path: `/status/${world.slug}`,
    tokenHint: `${world.statusToken.slice(0, 4)}…${world.statusToken.slice(-4)}`,
  });
  assert.deepEqual(findForbiddenKeys(page1.meta, ['token', 'tokenCipher']), []);
  assert.equal(page1.data[0].id, world.seeded[0].id);
  for (let index = 1; index < page1.data.length; index += 1) {
    assert.ok(page1.data[index].id > page1.data[index - 1].id, '列表应按 id ASC');
  }
  for (const item of page1.data) {
    assertMonitorView(item);
    assertNoTargetSecrets(item);
  }
  const heartbeats = page1.data[0].heartbeats;
  assert.equal(heartbeats.length, 50);
  for (let index = 1; index < heartbeats.length; index += 1) {
    assert.ok(
      Date.parse(heartbeats[index].checkedAt) > Date.parse(heartbeats[index - 1].checkedAt),
      '心跳应按时间升序',
    );
  }
  assert.equal(heartbeats[0].checkedAt, iso(world.baseMs + 5 * 60_000));

  const sixth = await ctx.request('GET', '/api/v1/monitors?page=6&pageSize=10');
  assertJsonSuccess(sixth);
  const page6 = json(sixth);
  assert.equal(page6.data.length, 5);
  assert.equal(page6.pagination.hasMore, false);
  assert.equal(page6.data[0].id, world.seeded[50].id);
  assert.equal(page6.data[4].id, world.seeded[54].id);

  const beyond = await ctx.request('GET', '/api/v1/monitors?page=7&pageSize=10');
  assertJsonSuccess(beyond);
  const page7 = json(beyond);
  assert.deepEqual(page7.data, []);
  assert.equal(page7.pagination.totalPages, 6);
  assert.equal(page7.pagination.hasMore, false);
}

test('B4-AC-04 monitors 列表：55 条分页/id 升序/summary/statusPage/心跳截断 50', async (t) => {
  const ctx = await startApp(t);
  const world = seedListWorld(ctx);
  await assertListPagination(ctx, world);
});

test('B4-AC-04 monitors notifyMissing：渠道存在 false、无渠道 true、key 不可用 false', async (t) => {
  const ctx = await startApp(t);
  seedMonitor(ctx.db, requireKey(ctx), {
    name: 'notify-on',
    type: 'http',
    target: 'http://192.0.2.7:8123/notify',
    summary: 'http://192.0.2.7:8123',
    notify: true,
    enabled: true,
  });
  ctx.db
    .prepare(
      `INSERT INTO notification_channels
         (name, type, enabled, events, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      'b4-notify-channel',
      'webhook',
      1,
      JSON.stringify(['service_down']),
      '2026-01-02T03:04:05.000Z',
      '2026-01-02T03:04:05.000Z',
    );

  let res = await ctx.request('GET', '/api/v1/monitors?pageSize=1');
  assertJsonSuccess(res);
  assert.equal(json(res).meta.notifyMissing, false);

  ctx.db.prepare("DELETE FROM notification_channels WHERE name = 'b4-notify-channel'").run();
  res = await ctx.request('GET', '/api/v1/monitors?pageSize=1');
  assertJsonSuccess(res);
  assert.equal(json(res).meta.notifyMissing, true);

  // key 不可用时 notifyMissing 固定 false（无法确认解密/配置）。
  const noKey = await startApp(t, { b4Crypto: { ...KEY_UNAVAILABLE } });
  seedMonitor(noKey.db, requireKey(noKey), {
    name: 'notify-no-key',
    type: 'http',
    target: 'http://192.0.2.7:8123/no-key',
    summary: 'http://192.0.2.7:8123',
    notify: true,
    enabled: true,
  });
  const noKeyList = await noKey.request('GET', '/api/v1/monitors?pageSize=1');
  assertJsonSuccess(noKeyList);
  assert.equal(json(noKeyList).meta.notifyMissing, false);
});

/* ---------- 详情 ---------- */

function seedDetailWorld(ctx: B4Context, NOW: number) {
  const monitor = seedMonitor(ctx.db, requireKey(ctx), {
    name: 'detail-monitor',
    type: 'http',
    target: 'http://192.0.2.7:8123/detail-secret-path',
    summary: 'http://192.0.2.7:8123',
    status: 'up',
    lastCheckedAt: iso(NOW - 60_000),
    lastResponseMs: 88,
    lastErrorType: 'timeout',
    lastHttpStatus: 500,
    certExpiresAt: iso(NOW + 86_400_000),
    lastNotifyResult: 'success',
    lastNotifyDetail: 'ok',
    lastNotifiedAt: iso(NOW - 30_000),
  });
  seedHeartbeat(ctx.db, monitor.id, {
    status: 'up',
    checkedAt: iso(NOW - 10 * 60_000),
    responseMs: 100,
  });
  seedHeartbeat(ctx.db, monitor.id, {
    status: 'up',
    checkedAt: iso(NOW - 9 * 60_000),
    responseMs: 300,
  });
  seedHeartbeat(ctx.db, monitor.id, {
    status: 'down',
    checkedAt: iso(NOW - 5 * 60_000),
    responseMs: 999,
  });
  seedHeartbeat(ctx.db, monitor.id, {
    status: 'up',
    checkedAt: iso(NOW - 6 * 3_600_000),
    responseMs: 50,
  });
  seedHeartbeat(ctx.db, monitor.id, {
    status: 'up',
    checkedAt: iso(NOW - 26 * 3_600_000),
    responseMs: 70,
  });
  seedHeartbeat(ctx.db, monitor.id, {
    status: 'up',
    checkedAt: iso(NOW - 20 * 60_000),
    responseMs: null,
  });
  return { monitor };
}

test('B4-AC-04 monitors 详情：chart 24h/5 分钟桶仅 up、lastNotification 枚举、无目标明文', async (t) => {
  const NOW = Date.parse('2026-01-05T12:00:00.000Z');
  const ctx = await startApp(t, { b4Clock: () => NOW });
  const { monitor } = seedDetailWorld(ctx, NOW);
  const res = await ctx.request('GET', `/api/v1/monitors/${monitor.id}`);
  assert.equal(res.statusCode, 200, res.payload);
  assertJsonSuccess(res);
  const data = json(res).data;
  assertMonitorView(data, { detail: true });
  assertNoTargetSecrets(json(res));
  assert.deepEqual(data.chart, [
    { at: bucketOf(NOW - 6 * 3_600_000), ms: 50 },
    { at: bucketOf(NOW - 10 * 60_000), ms: 200 },
  ]);
  for (const point of data.chart) {
    assert.ok(Number.isInteger(point.at));
    assert.ok(Number.isInteger(point.ms));
  }
  assert.deepEqual(data.lastNotification, {
    result: 'success',
    detail: 'ok',
    at: iso(NOW - 30_000),
  });
  assert.equal(res.payload.includes('detail-secret-path'), false);
  assert.equal(data.heartbeats.length, 6);

  // 非法/未知通知结果降级为 none。
  const odd = seedMonitor(ctx.db, requireKey(ctx), {
    name: 'detail-odd-notify',
    type: 'tcp',
    target: '192.0.2.7:8124',
    summary: '192.0.2.7:8124',
    lastNotifyResult: 'exploded',
  });
  const oddRes = await ctx.request('GET', `/api/v1/monitors/${odd.id}`);
  assertJsonSuccess(oddRes);
  const oddData = json(oddRes).data;
  assert.deepEqual(oddData.chart, []);
  assert.deepEqual(oddData.lastNotification, { result: 'none', detail: '', at: null });
});

/* ---------- 更新 ---------- */

function seedUpdateMonitor(ctx: B4Context) {
  const NOW = Date.parse('2026-01-05T12:00:00.000Z');
  const monitor = seedMonitor(ctx.db, requireKey(ctx), {
    name: 'update-target',
    type: 'http',
    target: 'http://192.0.2.7:8123/update-old',
    summary: 'http://192.0.2.7:8123',
    group: 'old-group',
    status: 'up',
    enabled: true,
    notify: true,
    method: 'HEAD',
    expectedStatus: 204,
    intervalSeconds: 120,
    timeoutSeconds: 20,
    retries: 3,
    targetVersion: 3,
    lastCheckedAt: iso(NOW - 60_000),
    lastResponseMs: 123,
    lastErrorType: 'timeout',
    lastHttpStatus: 500,
    certExpiresAt: iso(NOW + 86_400_000),
    lastNotifyResult: 'success',
    lastNotifyDetail: 'notified',
    lastNotifiedAt: iso(NOW - 30_000),
  });
  seedHeartbeat(ctx.db, monitor.id, {
    status: 'up',
    checkedAt: iso(NOW - 60_000),
    responseMs: 100,
  });
  seedHeartbeat(ctx.db, monitor.id, {
    status: 'down',
    checkedAt: iso(NOW - 120_000),
    responseMs: null,
  });
  return { monitor, NOW };
}

test('B4-AC-04 monitors 更新：字段更新、enabled 422、目标变更 409/确认清空、审计 fields', async (t) => {
  const ctx = await startApp(t);
  const { monitor } = seedUpdateMonitor(ctx);
  // 普通字段更新；心跳保留。
  let res = await ctx.request('PUT', `/api/v1/monitors/${monitor.id}`, {
    body: { name: 'update-renamed', group: 'new-group' },
  });
  assert.equal(res.statusCode, 200, res.payload);
  assertJsonSuccess(res);
  const data = json(res).data;
  assert.equal(data.name, 'update-renamed');
  assert.equal(data.group, 'new-group');
  assert.equal(data.heartbeats.length, 2);
  assert.equal(auditRows(ctx.db, 'monitor.update').length, 1);
  assert.deepEqual(auditDetail(requireAudit(ctx, 'monitor.update')).fields, ['name', 'group']);

  // enabled 只允许专用端点。
  res = await ctx.request('PUT', `/api/v1/monitors/${monitor.id}`, { body: { enabled: true } });
  assertApiError(res, 422, 'validation_failed');

  // 改 target / type 无确认 → 409，且不清空。
  res = await ctx.request('PUT', `/api/v1/monitors/${monitor.id}`, {
    body: { target: 'http://192.0.2.7:8124/update-new' },
  });
  assertApiError(res, 409, 'conflict');
  res = await ctx.request('PUT', `/api/v1/monitors/${monitor.id}`, { body: { type: 'tcp' } });
  assertApiError(res, 409, 'conflict');
  assert.equal(tableCount(ctx.db, 'service_heartbeats'), 2);
  assert.equal(
    requireRow(ctx, 'SELECT target_version FROM service_monitors WHERE id = ?', monitor.id)
      .target_version,
    3,
  );
});

test('B4-AC-04 monitors 目标变更确认：清心跳/可用率/last_*，target_version+1，审计 fields', async (t) => {
  const ctx = await startApp(t);
  const { monitor } = seedUpdateMonitor(ctx);
  // 带确认后：心跳/可用率/上次结果清空，target_version+1，status pending。
  const res = await ctx.request('PUT', `/api/v1/monitors/${monitor.id}`, {
    body: { target: 'http://192.0.2.7:8124/update-new', confirmTargetChange: true },
  });
  assert.equal(res.statusCode, 200, res.payload);
  assertJsonSuccess(res);
  const data = json(res).data;
  assert.equal(data.status, 'pending');
  assert.equal(data.targetSummary, 'http://192.0.2.7:8124');
  assert.equal(data.lastCheckedAt, null);
  assert.equal(data.lastResponseMs, null);
  assert.equal(data.lastErrorType, '');
  assert.equal(data.lastHttpStatus, 0);
  assert.equal(data.certExpiresAt, null);
  assert.equal(data.availability24h, null);
  assert.equal(data.availability30d, null);
  assert.deepEqual(data.heartbeats, []);

  const row = requireRow(ctx, 'SELECT * FROM service_monitors WHERE id = ?', monitor.id);
  assert.equal(row.target_version, 4);
  assert.equal(row.status, 'pending');
  assert.equal(row.last_checked_at, null);
  assert.equal(row.last_response_ms, null);
  assert.equal(row.last_error_type, '');
  assert.equal(row.last_http_status, 0);
  assert.equal(row.cert_expires_at, null);
  assert.equal(row.last_notify_result, '');
  assert.equal(row.last_notify_detail, '');
  assert.equal(row.last_notified_at, null);
  assert.equal(row.last_notified_status, '');
  assert.equal(tableCount(ctx.db, 'service_heartbeats'), 0);

  const updateAudit = requireAudit(ctx, 'monitor.update');
  const fields = auditDetail(updateAudit).fields;
  assert.ok(fields.includes('type'));
  assert.ok(fields.includes('target'));
});

test('B4-AC-04 monitors 更新事务化：目标替换与字段更新同事务，字段失败不清心跳/不加版本（C9）', async (t) => {
  const ctx = await startApp(t);
  const { monitor } = seedUpdateMonitor(ctx);
  ctx.db.exec(
    'CREATE TRIGGER b4_fail_monitor_name BEFORE UPDATE OF name ON service_monitors ' +
      "BEGIN SELECT RAISE(ABORT, 'name write failed'); END;",
  );
  const failed = await ctx.request('PUT', `/api/v1/monitors/${monitor.id}`, {
    body: {
      name: 'tx-renamed',
      target: 'http://192.0.2.7:8124/tx-new',
      confirmTargetChange: true,
    },
  });
  assertApiError(failed, 500, 'internal_error');
  const row = requireRow(
    ctx,
    'SELECT name, target_version, status FROM service_monitors WHERE id = ?',
    monitor.id,
  );
  assert.equal(row.name, 'update-target');
  assert.equal(row.target_version, 3);
  assert.equal(row.status, 'up');
  assert.equal(tableCount(ctx.db, 'service_heartbeats'), 2);
  assert.equal(auditRows(ctx.db, 'monitor.update').length, 0);

  ctx.db.exec('DROP TRIGGER b4_fail_monitor_name');
  const ok = await ctx.request('PUT', `/api/v1/monitors/${monitor.id}`, {
    body: {
      name: 'tx-renamed',
      target: 'http://192.0.2.7:8124/tx-new',
      confirmTargetChange: true,
    },
  });
  assert.equal(ok.statusCode, 200, ok.payload);
  const updated = requireRow(
    ctx,
    'SELECT name, target_version, status FROM service_monitors WHERE id = ?',
    monitor.id,
  );
  assert.equal(updated.name, 'tx-renamed');
  assert.equal(updated.target_version, 4);
  assert.equal(updated.status, 'pending');
  assert.equal(tableCount(ctx.db, 'service_heartbeats'), 0);
});

async function seedNonTargetWorld(t: TestContext, ctx: B4Context) {
  const monitor = seedMonitor(ctx.db, requireKey(ctx), {
    name: 'non-target',
    type: 'http',
    target: 'https://example.test/health',
    summary: 'https://example.test',
    group: 'old-group',
    status: 'up',
    enabled: true,
    notify: true,
    method: 'GET',
    expectedStatus: 200,
    intervalSeconds: 60,
    timeoutSeconds: 10,
    retries: 2,
    targetVersion: 5,
    lastCheckedAt: iso(Date.parse('2026-01-05T12:00:00.000Z') - 60_000),
    lastResponseMs: 88,
    lastHttpStatus: 200,
  });
  seedHeartbeat(ctx.db, monitor.id, {
    status: 'up',
    checkedAt: iso(Date.parse('2026-01-05T12:00:00.000Z') - 60_000),
    responseMs: 80,
  });
  seedHeartbeat(ctx.db, monitor.id, {
    status: 'down',
    checkedAt: iso(Date.parse('2026-01-05T12:00:00.000Z') - 120_000),
    responseMs: null,
  });
  const assertions = { bodyContains: 'ok', maxResponseMs: 5000 };
  ctx.db
    .prepare('UPDATE service_monitors SET assertions_json = ? WHERE id = ?')
    .run(JSON.stringify(assertions), monitor.id);
  const before = requireRow(
    ctx,
    `SELECT target_cipher, target_summary_cipher, assertions_json, target_version, status,
            last_checked_at, last_response_ms
       FROM service_monitors WHERE id = ?`,
    monitor.id,
  );
  return { monitor, assertions, before };
}

async function updateNonTargetWorld(ctx: B4Context, monitorId: number) {
  const res = await ctx.request('PUT', `/api/v1/monitors/${monitorId}`, {
    body: {
      name: 'non-target-renamed',
      group: 'new-group',
      intervalSeconds: 120,
      timeoutSeconds: 20,
      retries: 4,
      notifyEnabled: false,
      type: 'http',
    },
  });
  assert.equal(res.statusCode, 200, res.payload);
  assertJsonSuccess(res);
  return res;
}

test('B4-AC-04 monitors 更新：非目标字段不触发确认，心跳/断言/版本不变', async (t) => {
  const ctx = await startApp(t);
  const { monitor, assertions, before } = await seedNonTargetWorld(t, ctx);
  const res = await updateNonTargetWorld(ctx, monitor.id);
  const data = json(res).data;
  assert.equal(data.name, 'non-target-renamed');
  assert.equal(data.group, 'new-group');
  assert.equal(data.status, 'up');
  assert.equal(data.targetSummary, 'https://example.test');
  assert.equal(data.heartbeats.length, 2);
  assert.equal(data.assertionCount, 2);

  const after = requireRow(
    ctx,
    `SELECT target_cipher, target_summary_cipher, assertions_json, target_version, status,
            last_checked_at, last_response_ms
       FROM service_monitors WHERE id = ?`,
    monitor.id,
  );
  assert.equal(after.target_cipher, before.target_cipher);
  assert.equal(after.target_summary_cipher, before.target_summary_cipher);
  assert.equal(after.assertions_json, JSON.stringify(assertions));
  assert.equal(after.target_version, 5);
  assert.equal(after.status, 'up');
  assert.equal(after.last_checked_at, before.last_checked_at);
  assert.equal(after.last_response_ms, before.last_response_ms);
  assert.equal(tableCount(ctx.db, 'service_heartbeats'), 2);
});

test('B4-AC-04 monitors 更新：非目标字段审计不含 target/type', async (t) => {
  const ctx = await startApp(t);
  const { monitor } = await seedNonTargetWorld(t, ctx);
  await updateNonTargetWorld(ctx, monitor.id);
  const fields = auditDetail(requireAudit(ctx, 'monitor.update')).fields;
  assert.deepEqual(fields, [
    'name',
    'group',
    'intervalSeconds',
    'timeoutSeconds',
    'retries',
    'notifyEnabled',
  ]);
  assert.equal(fields.includes('target'), false);
  assert.equal(fields.includes('type'), false);
});

const EQUIVALENT_TARGET_CASES = [
  {
    name: 'eq-http-upper',
    type: 'http',
    target: 'http://example.test/health',
    summary: 'http://example.test',
    submit: '  HTTP://EXAMPLE.TEST:80/health  ',
  },
  {
    name: 'eq-https-default-port',
    type: 'http',
    target: 'https://example.test/health',
    summary: 'https://example.test',
    submit: 'HTTPS://EXAMPLE.TEST:443/health',
  },
  {
    name: 'eq-tcp-host-case',
    type: 'tcp',
    target: 'db.example.test:3306',
    summary: 'db.example.test:3306',
    submit: '  DB.EXAMPLE.TEST:3306  ',
  },
  {
    name: 'eq-tcp-whitespace',
    type: 'tcp',
    target: '192.0.2.7:8123',
    summary: '192.0.2.7:8123',
    submit: '  192.0.2.7:8123  ',
  },
  {
    name: 'eq-ping-host-case',
    type: 'ping',
    target: 'nas.example.test',
    summary: 'nas.example.test',
    submit: ' NAS.EXAMPLE.TEST ',
  },
  {
    name: 'eq-ping-whitespace',
    type: 'ping',
    target: '192.0.2.7',
    summary: '192.0.2.7',
    submit: ' 192.0.2.7 ',
  },
];

async function assertEquivalentTargetCase(
  ctx: B4Context,
  key: Buffer,
  item: (typeof EQUIVALENT_TARGET_CASES)[number],
) {
  const targetVersion = 2;
  const checkedAt = iso(Date.parse('2026-01-05T11:59:00.000Z'));
  const monitor = seedMonitor(ctx.db, key, {
    name: item.name,
    type: item.type,
    target: item.target,
    summary: item.summary,
    status: 'up',
    enabled: true,
    targetVersion,
    lastCheckedAt: checkedAt,
    lastResponseMs: 42,
  });
  seedHeartbeat(ctx.db, monitor.id, { status: 'up', checkedAt, responseMs: 42 });
  const res = await ctx.request('PUT', `/api/v1/monitors/${monitor.id}`, {
    body: { target: item.submit },
  });
  assert.equal(res.statusCode, 200, `${item.name}: ${res.payload}`);
  assertJsonSuccess(res);
  const data = json(res).data;
  assert.equal(data.type, item.type, item.name);
  assert.equal(data.status, 'up', item.name);
  assert.equal(data.targetSummary, item.summary, item.name);
  assert.equal(data.heartbeats.length, 1, item.name);
  const row = requireRow(
    ctx,
    'SELECT target_version, status FROM service_monitors WHERE id = ?',
    monitor.id,
  );
  assert.equal(row.target_version, targetVersion, item.name);
  assert.equal(row.status, 'up', item.name);
}

test('B4-AC-04 monitors 更新：规范化等价目标不触发确认/清心跳', async (t) => {
  const ctx = await startApp(t);
  const key = requireKey(ctx);
  for (const item of EQUIVALENT_TARGET_CASES) await assertEquivalentTargetCase(ctx, key, item);
  const audits = auditRows(ctx.db, 'monitor.update');
  assert.equal(audits.length, EQUIVALENT_TARGET_CASES.length);
  for (const audit of audits) {
    const fields = auditDetail(audit).fields;
    assert.equal(fields.includes('target'), false);
    assert.equal(fields.includes('type'), false);
  }
});

test('B4-AC-04 monitors 更新：同值 type + 其他字段不触发确认与目标审计', async (t) => {
  const ctx = await startApp(t);
  const key = requireKey(ctx);
  const sameTypeMonitor = seedMonitor(ctx.db, key, {
    name: 'same-type-only',
    type: 'http',
    target: 'http://192.0.2.7:8123/same-type',
    summary: 'http://192.0.2.7:8123',
    status: 'up',
    targetVersion: 2,
  });
  seedHeartbeat(ctx.db, sameTypeMonitor.id, { status: 'up' });
  const sameType = await ctx.request('PUT', `/api/v1/monitors/${sameTypeMonitor.id}`, {
    body: { type: 'http', group: 'same-type-group' },
  });
  assert.equal(sameType.statusCode, 200, sameType.payload);
  assertJsonSuccess(sameType);
  assert.equal(json(sameType).data.group, 'same-type-group');
  assert.equal(json(sameType).data.heartbeats.length, 1);
  assert.deepEqual(auditDetail(requireAudit(ctx, 'monitor.update')).fields, ['group']);
  assert.equal(
    requireRow(ctx, 'SELECT target_version FROM service_monitors WHERE id = ?', sameTypeMonitor.id)
      .target_version,
    2,
  );
});

function seedTypeSwitchMonitor(ctx: B4Context) {
  const monitor = seedMonitor(ctx.db, requireKey(ctx), {
    name: 'type-switch',
    type: 'http',
    target: 'http://192.0.2.7:8123/type-switch',
    summary: 'http://192.0.2.7:8123',
    status: 'up',
    enabled: true,
    method: 'GET',
    targetVersion: 2,
    lastCheckedAt: iso(Date.parse('2026-01-05T11:59:00.000Z')),
  });
  seedHeartbeat(ctx.db, monitor.id, { status: 'up' });
  seedHeartbeat(ctx.db, monitor.id, { status: 'down' });
  const assertions = { bodyContains: 'ok' };
  ctx.db
    .prepare('UPDATE service_monitors SET assertions_json = ? WHERE id = ?')
    .run(JSON.stringify(assertions), monitor.id);
  return { monitor, assertions };
}

test('B4-AC-04 monitors 类型切换确认：清心跳/清断言/版本+1，审计含 type/target', async (t) => {
  const ctx = await startApp(t);
  const { monitor, assertions } = seedTypeSwitchMonitor(ctx);

  // 未确认：409 且断言/心跳/版本不变。
  let res = await ctx.request('PUT', `/api/v1/monitors/${monitor.id}`, {
    body: { type: 'tcp', target: '192.0.2.7:8123' },
  });
  assertApiError(res, 409, 'conflict');
  assert.equal(tableCount(ctx.db, 'service_heartbeats'), 2);
  assert.equal(
    requireRow(ctx, 'SELECT assertions_json FROM service_monitors WHERE id = ?', monitor.id)
      .assertions_json,
    JSON.stringify(assertions),
  );
  assert.equal(
    requireRow(ctx, 'SELECT target_version FROM service_monitors WHERE id = ?', monitor.id)
      .target_version,
    2,
  );
  assert.equal(auditRows(ctx.db, 'monitor.update').length, 0);

  // 确认后：类型切换清空断言与心跳，target_version+1。
  res = await ctx.request('PUT', `/api/v1/monitors/${monitor.id}`, {
    body: { type: 'tcp', target: '192.0.2.7:8123', confirmTargetChange: true },
  });
  assert.equal(res.statusCode, 200, res.payload);
  assertJsonSuccess(res);
  const data = json(res).data;
  assert.equal(data.type, 'tcp');
  assert.equal(data.status, 'pending');
  assert.equal(data.assertionCount, 0);
  assert.deepEqual(data.heartbeats, []);
  const row = requireRow(
    ctx,
    'SELECT type, assertions_json, target_version, status FROM service_monitors WHERE id = ?',
    monitor.id,
  );
  assert.equal(row.type, 'tcp');
  assert.equal(row.assertions_json, '{}');
  assert.equal(row.target_version, 3);
  assert.equal(row.status, 'pending');
  assert.equal(tableCount(ctx.db, 'service_heartbeats'), 0);
  const fields = auditDetail(requireAudit(ctx, 'monitor.update')).fields;
  assert.deepEqual(fields, ['type', 'target']);
});

test('B4-AC-04 monitors 非法目标：语法/回环/元数据即使带确认也 422 body.target 且不写库', async (t) => {
  const ctx = await startApp(t);
  const monitor = seedMonitor(ctx.db, requireKey(ctx), {
    name: 'illegal-target',
    type: 'http',
    target: 'http://192.0.2.7:8123/illegal-old',
    summary: 'http://192.0.2.7:8123',
    status: 'up',
    enabled: true,
    targetVersion: 2,
    lastCheckedAt: iso(Date.parse('2026-01-05T11:59:00.000Z')),
  });
  seedHeartbeat(ctx.db, monitor.id, { status: 'up' });
  seedHeartbeat(ctx.db, monitor.id, { status: 'down' });
  const before = requireRow(
    ctx,
    'SELECT target_cipher, target_summary_cipher, target_version, status FROM service_monitors WHERE id = ?',
    monitor.id,
  );

  for (const body of [
    { target: 'not-a-url', confirmTargetChange: true },
    { target: '   ', confirmTargetChange: true },
    { target: 'http://127.0.0.1/health', confirmTargetChange: true },
    { target: 'http://169.254.169.254/latest', confirmTargetChange: true },
  ]) {
    const res = await ctx.request('PUT', `/api/v1/monitors/${monitor.id}`, { body });
    const parsed = assertApiError(res, 422, 'validation_failed');
    assert.equal(parsed.error.fieldErrors[0].path, 'body.target');
    const after = requireRow(
      ctx,
      'SELECT target_cipher, target_summary_cipher, target_version, status FROM service_monitors WHERE id = ?',
      monitor.id,
    );
    assert.equal(after.target_cipher, before.target_cipher);
    assert.equal(after.target_summary_cipher, before.target_summary_cipher);
    assert.equal(after.target_version, 2);
    assert.equal(after.status, 'up');
    assert.equal(tableCount(ctx.db, 'service_heartbeats'), 2);
  }

  // 同类型目标格式非法（即使未带确认）直接 422，不要求确认。
  const malformed = await ctx.request('PUT', `/api/v1/monitors/${monitor.id}`, {
    body: { target: 'not-a-url' },
  });
  assertApiError(malformed, 422, 'validation_failed');
  assert.equal(tableCount(ctx.db, 'service_heartbeats'), 2);
  assert.equal(auditRows(ctx.db, 'monitor.update').length, 0);
});

test('B4-AC-04 monitors 更新：key 不可用时纯非目标字段更新成功，不触发解密校验', async (t) => {
  const ctx = await startApp(t, { b4Crypto: { ...KEY_UNAVAILABLE } });
  const monitor = seedMonitor(ctx.db, requireKey(ctx), {
    name: 'no-key-update',
    type: 'http',
    target: 'http://192.0.2.7:8123/no-key-update',
    summary: 'http://192.0.2.7:8123',
    status: 'up',
    enabled: true,
    targetVersion: 2,
  });
  seedHeartbeat(ctx.db, monitor.id, { status: 'up' });

  const res = await ctx.request('PUT', `/api/v1/monitors/${monitor.id}`, {
    body: { name: 'no-key-updated' },
  });
  assert.equal(res.statusCode, 200, res.payload);
  assertJsonSuccess(res);
  assert.equal(json(res).data.name, 'no-key-updated');
  assert.equal(json(res).data.heartbeats.length, 1);
  const row = requireRow(
    ctx,
    'SELECT name, target_version FROM service_monitors WHERE id = ?',
    monitor.id,
  );
  assert.equal(row.name, 'no-key-updated');
  assert.equal(row.target_version, 2);
  assert.equal(tableCount(ctx.db, 'service_heartbeats'), 1);
});

async function assertPingUnsupportedHttp(ctx: B4Context) {
  const httpMonitor = seedMonitor(ctx.db, requireKey(ctx), {
    name: 'ping-upgrade-http',
    type: 'http',
    target: 'http://192.0.2.7:8123/ping-upgrade',
    summary: 'http://192.0.2.7:8123',
    status: 'up',
    enabled: true,
    targetVersion: 2,
  });
  seedHeartbeat(ctx.db, httpMonitor.id, { status: 'up' });
  const res = await ctx.request('PUT', `/api/v1/monitors/${httpMonitor.id}`, {
    body: { type: 'ping', target: '192.0.2.7', confirmTargetChange: true },
  });
  const body = assertApiError(res, 422, 'validation_failed');
  assert.equal(body.error.fieldErrors[0].path, 'body.type');
  assert.match(body.error.message, /当前环境不支持 Ping/);
  const row = requireRow(
    ctx,
    'SELECT type, target_version, status FROM service_monitors WHERE id = ?',
    httpMonitor.id,
  );
  assert.equal(row.type, 'http');
  assert.equal(row.target_version, 2);
  assert.equal(row.status, 'up');
  assert.equal(tableCount(ctx.db, 'service_heartbeats'), 1);
  assert.equal(auditRows(ctx.db, 'monitor.update').length, 0);
}

async function assertPingUnsupportedSeed(ctx: B4Context) {
  const pingMonitor = seedMonitor(ctx.db, requireKey(ctx), {
    name: 'ping-existing-unsupported',
    type: 'ping',
    target: '192.0.2.10',
    summary: '192.0.2.10',
    status: 'up',
    enabled: true,
    targetVersion: 2,
  });
  seedHeartbeat(ctx.db, pingMonitor.id, { status: 'up' });
  const same = await ctx.request('PUT', `/api/v1/monitors/${pingMonitor.id}`, {
    body: { target: ' 192.0.2.10 ' },
  });
  assert.equal(same.statusCode, 200, same.payload);
  assertJsonSuccess(same);
  assert.equal(json(same).data.targetSummary, '192.0.2.10');
  assert.equal(json(same).data.heartbeats.length, 1);
  const changed = await ctx.request('PUT', `/api/v1/monitors/${pingMonitor.id}`, {
    body: { target: '192.0.2.11', confirmTargetChange: true },
  });
  const body = assertApiError(changed, 422, 'validation_failed');
  assert.equal(body.error.fieldErrors[0].path, 'body.type');
  assert.match(body.error.message, /当前环境不支持 Ping/);
  const row = requireRow(
    ctx,
    'SELECT target_version, status FROM service_monitors WHERE id = ?',
    pingMonitor.id,
  );
  assert.equal(row.target_version, 2);
  assert.equal(row.status, 'up');
  assert.equal(
    requireRow(
      ctx,
      'SELECT COUNT(*) AS n FROM service_heartbeats WHERE monitor_id = ?',
      pingMonitor.id,
    ).n,
    1,
  );
}

test('B4-AC-04 monitors ping 能力不支持：改类型为 Ping 带确认 422 body.type 且不写库', async (t) => {
  const ctx = await startApp(t, { b4PingCapability: PING_UNSUPPORTED });
  await assertPingUnsupportedHttp(ctx);
});

test('B4-AC-04 monitors ping 能力不支持：存量 Ping 改目标 422，等价目标不触发能力检查', async (t) => {
  const ctx = await startApp(t, { b4PingCapability: PING_UNSUPPORTED });
  await assertPingUnsupportedSeed(ctx);
});

test('B4-AC-04 monitors enabled：true/false/同值幂等/非布尔 422', async (t) => {
  const ctx = await startApp(t);
  const checkedAt = iso(Date.parse('2026-01-05T12:00:00.000Z'));
  const monitor = seedMonitor(ctx.db, requireKey(ctx), {
    name: 'enabled-monitor',
    type: 'http',
    target: 'http://192.0.2.7:8123/enabled',
    summary: 'http://192.0.2.7:8123',
    status: 'up',
    enabled: true,
    lastCheckedAt: checkedAt,
  });
  let res = await ctx.request('PUT', `/api/v1/monitors/${monitor.id}/enabled`, {
    body: { enabled: false },
  });
  assertJsonSuccess(res);
  assert.equal(res.statusCode, 200);
  let data = json(res).data;
  assert.equal(data.enabled, false);
  assert.equal(data.status, 'paused');
  assert.equal(auditRows(ctx.db, 'monitor.enabled').length, 1);
  assert.deepEqual(auditDetail(requireAudit(ctx, 'monitor.enabled')).enabled, false);

  // 同值幂等：200 且不写审计。
  res = await ctx.request('PUT', `/api/v1/monitors/${monitor.id}/enabled`, {
    body: { enabled: false },
  });
  assert.equal(res.statusCode, 200);
  assertJsonSuccess(res);
  assert.equal(auditRows(ctx.db, 'monitor.enabled').length, 1);

  res = await ctx.request('PUT', `/api/v1/monitors/${monitor.id}/enabled`, {
    body: { enabled: true },
  });
  assert.equal(res.statusCode, 200);
  assertJsonSuccess(res);
  data = json(res).data;
  assert.equal(data.enabled, true);
  assert.equal(data.status, 'pending');
  assert.equal(data.lastCheckedAt, null);
  assert.equal(auditRows(ctx.db, 'monitor.enabled').length, 2);
  assert.deepEqual(auditDetail(requireAudit(ctx, 'monitor.enabled')).enabled, true);

  res = await ctx.request('PUT', `/api/v1/monitors/${monitor.id}/enabled`, {
    body: { enabled: true },
  });
  assert.equal(res.statusCode, 200);
  assertJsonSuccess(res);
  assert.equal(auditRows(ctx.db, 'monitor.enabled').length, 2);

  for (const body of [{ enabled: 'true' }, { enabled: 1 }, { enabled: 0 }, { enabled: null }, {}]) {
    const invalid = await ctx.request('PUT', `/api/v1/monitors/${monitor.id}/enabled`, { body });
    assertApiError(invalid, 422, 'validation_failed');
  }
  assert.equal(auditRows(ctx.db, 'monitor.enabled').length, 2);
  assert.equal(
    requireRow(ctx, 'SELECT enabled FROM service_monitors WHERE id = ?', monitor.id).enabled,
    1,
  );
});

/* ---------- reveal target ---------- */

test('B4-AC-04 monitors reveal target：200 明文、no-store、审计不含目标', async (t) => {
  const ctx = await startApp(t);
  const target = 'http://192.0.2.7:8123/reveal-secret-target?token=abc';
  const monitor = seedMonitor(ctx.db, requireKey(ctx), {
    name: 'reveal-monitor',
    type: 'http',
    target,
    summary: 'http://192.0.2.7:8123',
  });

  const res = await ctx.request('POST', `/api/v1/monitors/${monitor.id}/secrets/target/reveal`);
  assert.equal(res.statusCode, 200, res.payload);
  assertJsonSuccess(res);
  assert.deepEqual(json(res), { data: { target } });
  assert.equal(res.headers['cache-control'], 'no-store');

  const audit = requireAudit(ctx, 'monitor.reveal_target');
  assert.ok(audit);
  assert.equal(audit.target_id, monitor.id);
  assert.equal(audit.request_id, res.headers['x-request-id']);
  const detailText = audit.detail;
  assert.equal(detailText.includes('reveal-secret-target'), false);
  assert.equal(detailText.includes('token=abc'), false);
  assert.equal(detailText.includes(target), false);

  const missing = await ctx.request('POST', '/api/v1/monitors/999999/secrets/target/reveal');
  assertApiError(missing, 404, 'not_found');
});

test('B4-AC-04 monitors key 不可用：reveal/create 503 unavailable 固定文案', async (t) => {
  const ctx = await startApp(t, { b4Crypto: { ...KEY_UNAVAILABLE } });
  const target = 'http://192.0.2.7:8123/key-unavailable-secret';
  const monitor = seedMonitor(ctx.db, requireKey(ctx), {
    name: 'no-key-monitor',
    type: 'http',
    target,
    summary: 'http://192.0.2.7:8123',
  });

  let res = await ctx.request('POST', `/api/v1/monitors/${monitor.id}/secrets/target/reveal`);
  let body = assertApiError(res, 503, 'unavailable');
  assert.equal(body.error.message, '服务不可用');
  assert.deepEqual(body.error.fieldErrors, []);
  assert.equal(res.payload.includes('key-unavailable-secret'), false);

  res = await ctx.request('POST', '/api/v1/monitors', {
    body: { name: 'no-key-create', type: 'http', target: 'http://192.0.2.7:8123/new' },
  });
  body = assertApiError(res, 503, 'unavailable');
  assert.equal(body.error.message, '服务不可用');
  assert.equal(tableCount(ctx.db, 'service_monitors'), 1);
});

/* ---------- 删除 ---------- */

test('B4-AC-04 monitors 删除：confirmName 不匹配 422、匹配 204、级联心跳、审计', async (t) => {
  const ctx = await startApp(t);
  const target = 'http://192.0.2.7:8123/delete-secret-target';
  const monitor = seedMonitor(ctx.db, requireKey(ctx), {
    name: 'deletable',
    type: 'http',
    target,
    summary: 'http://192.0.2.7:8123',
  });
  for (let index = 0; index < 3; index += 1) {
    seedHeartbeat(ctx.db, monitor.id, {
      status: 'up',
      checkedAt: iso(Date.parse('2026-01-05T12:00:00.000Z') + index * 60_000),
      responseMs: 10,
    });
  }

  let res = await ctx.request(
    'DELETE',
    `/api/v1/monitors/${monitor.id}?confirmName=${encodeURIComponent('wrong-name')}`,
  );
  const body = assertApiError(res, 422, 'validation_failed');
  assert.equal(body.error.fieldErrors[0].path, 'query.confirmName');
  assert.equal(tableCount(ctx.db, 'service_monitors'), 1);
  assert.equal(tableCount(ctx.db, 'service_heartbeats'), 3);
  assert.equal(auditRows(ctx.db, 'monitor.delete').length, 0);

  res = await ctx.request(
    'DELETE',
    `/api/v1/monitors/${monitor.id}?confirmName=${encodeURIComponent('deletable')}`,
  );
  assert.equal(res.statusCode, 204);
  assert.equal(res.payload, '');
  assertNoStore(assert, res);
  assert.equal(tableCount(ctx.db, 'service_monitors'), 0);
  assert.equal(tableCount(ctx.db, 'service_heartbeats'), 0);

  const audit = requireAudit(ctx, 'monitor.delete');
  assert.ok(audit);
  assert.equal(audit.target_id, monitor.id);
  assert.equal(audit.target_name, 'deletable');
  assert.equal(audit.request_id, res.headers['x-request-id']);
  assert.equal(audit.detail.includes('delete-secret-target'), false);

  const missing = await ctx.request('DELETE', '/api/v1/monitors/999999?confirmName=x');
  assertApiError(missing, 404, 'not_found');
});

/* ---------- metrics ---------- */

function metricResponse(metric: string, values: Array<[number | string, string]>) {
  return {
    ok: true,
    headers: { get: (): null => null },
    text: async () =>
      JSON.stringify({
        status: 'success',
        data: {
          resultType: 'matrix',
          result: [{ metric: { __name__: metric }, values }],
        },
      }),
  };
}

function createMetricsFetch(ts: number) {
  const calls: string[] = [];
  const fetchImpl = async (input: unknown) => {
    const url = new URL(String(input));
    calls.push(url.toString());
    const query = url.searchParams.get('query') || '';
    if (query.includes('avg_over_time(subdeck_service_up')) {
      return metricResponse('subdeck_service_up', [[ts, '99.5']]);
    }
    if (query.includes('subdeck_service_latency_ms')) {
      return metricResponse('subdeck_service_latency_ms', [[ts, '123.4']]);
    }
    if (query.includes('subdeck_service_http_status')) {
      return metricResponse('subdeck_service_http_status', [[ts, '200.6']]);
    }
    if (query.includes('subdeck_service_cert_expires_timestamp_seconds')) {
      return metricResponse('subdeck_service_cert_expires_timestamp_seconds', [[ts, '1767225600']]);
    }
    throw new Error(`unexpected query: ${query}`);
  };
  return { fetchImpl, calls };
}

test('B4-AC-04 monitors metrics：VM 关闭 200 enabled:false 且不调用 fetch；非法参数 422；未知 id 404', async (t) => {
  let fetchCalls = 0;
  const fetchImpl = async () => {
    fetchCalls += 1;
    throw new Error('VM 关闭时不应调用 fetch');
  };
  const ctx = await startApp(t, { fetchImpl });
  const monitor = seedMonitor(ctx.db, requireKey(ctx), {
    name: 'metrics-disabled',
    type: 'http',
    target: 'http://192.0.2.7:8123/metrics',
    summary: 'http://192.0.2.7:8123',
  });

  let res = await ctx.request('GET', `/api/v1/monitors/${monitor.id}/metrics`);
  assert.equal(res.statusCode, 200, res.payload);
  assertJsonSuccess(res);
  assert.deepEqual(json(res).data, {
    enabled: false,
    range: '1h',
    step: 60,
    latencyOffsetSeconds: 10,
    series: [],
  });

  res = await ctx.request('GET', `/api/v1/monitors/${monitor.id}/metrics?range=24h&step=300`);
  assert.equal(res.statusCode, 200);
  assertJsonSuccess(res);
  assert.deepEqual(json(res).data, {
    enabled: false,
    range: '24h',
    step: 300,
    latencyOffsetSeconds: 10,
    series: [],
  });
  assert.equal(fetchCalls, 0);

  assertApiError(
    await ctx.request('GET', `/api/v1/monitors/${monitor.id}/metrics?range=2h`),
    422,
    'validation_failed',
  );
  assertApiError(
    await ctx.request('GET', `/api/v1/monitors/${monitor.id}/metrics?step=10`),
    422,
    'validation_failed',
  );
  assertApiError(
    await ctx.request('GET', `/api/v1/monitors/${monitor.id}/metrics?step=abc`),
    422,
    'validation_failed',
  );
  assertApiError(await ctx.request('GET', '/api/v1/monitors/999999/metrics'), 404, 'not_found');
  assert.equal(fetchCalls, 0);
});

test('B4-AC-04 monitors metrics：未知 id + 非法 range 仍应 404（实体存在性先于参数）', async (t) => {
  const ctx = await startApp(t);
  const res = await ctx.request('GET', '/api/v1/monitors/999999/metrics?range=2h');
  // §3.5/任务要求：实体存在性先于参数；未知 id 即使参数非法也必须 404。
  assert.equal(res.statusCode, 404, res.payload);
  assert.equal(json(res).error.code, 'not_found');
});

test('B4-AC-04 monitors metrics：VM 不可达 503 vm_unavailable 固定文案且不泄漏上游地址', async (t) => {
  const fetchImpl = async () => {
    throw new Error('vm connect refused');
  };
  const ctx = await startApp(t, {
    fetchImpl,
    b4VmConfig: {
      enabled: true,
      baseUrl: 'http://127.0.0.1:8428',
      latencyOffsetSeconds: 10,
    },
  });
  const monitor = seedMonitor(ctx.db, requireKey(ctx), {
    name: 'metrics-unreachable',
    type: 'http',
    target: 'http://192.0.2.7:8123/metrics',
    summary: 'http://192.0.2.7:8123',
  });

  const res = await ctx.request('GET', `/api/v1/monitors/${monitor.id}/metrics`);
  const body = assertApiError(res, 503, 'vm_unavailable');
  assert.equal(body.error.message, '长期历史暂不可用');
  assert.deepEqual(body.error.fieldErrors, []);
  assert.equal(res.payload.includes('8428'), false);
  assert.equal(res.payload.includes('127.0.0.1'), false);
  assert.equal(res.payload.includes('vm connect refused'), false);
});

function seedMetricsWorld(ctx: B4Context) {
  const monitor = seedMonitor(ctx.db, requireKey(ctx), {
    name: 'metrics-normal',
    type: 'http',
    target: 'http://192.0.2.7:8123/metrics-normal',
    summary: 'http://192.0.2.7:8123',
    targetVersion: 7,
  });
  return monitor;
}

function assertMetricSeries(first: { series: MetricSeriesItem[] }, TS: number) {
  const byMetric: Map<string, MetricSeriesItem> = new Map(
    first.series.map((item: MetricSeriesItem): [string, MetricSeriesItem] => [item.metric, item]),
  );
  assert.deepEqual([...byMetric.keys()].sort(), [...SERVICE_METRIC_WHITELIST].sort());
  for (const item of first.series) {
    assert.ok(SERVICE_METRIC_WHITELIST.includes(item.metric), `未知指标 ${item.metric}`);
  }
  const seriesOf = (metric: string) => {
    const series = byMetric.get(metric);
    assert.ok(series, `缺少指标 ${metric}`);
    return series;
  };
  assert.deepEqual(seriesOf('subdeck_service_availability_percent').points, [[TS, 99.5]]);
  assert.deepEqual(seriesOf('subdeck_service_latency_ms').points, [[TS, 123.4]]);
  assert.deepEqual(seriesOf('subdeck_service_http_status').points, [[TS, 201]]);
  assert.deepEqual(seriesOf('subdeck_service_cert_expires_timestamp_seconds').points, [
    [TS, 1767225600],
  ]);
}

async function assertMetricsCache(
  ctx: B4Context,
  monitor: SeededMonitor,
  metricsFetch: MetricsFetch,
  first: MetricsData,
) {
  let res = await ctx.request('GET', `/api/v1/monitors/${monitor.id}/metrics`);
  assert.equal(res.statusCode, 200);
  assertJsonSuccess(res);
  assert.deepEqual(json(res).data, first);
  assert.equal(metricsFetch.calls.length, 4);
  let update = await ctx.request('PUT', `/api/v1/monitors/${monitor.id}`, {
    body: { target: 'http://192.0.2.7:8124/metrics-new', confirmTargetChange: true },
  });
  assert.equal(update.statusCode, 200, update.payload);
  assert.equal(
    requireRow(ctx, 'SELECT target_version FROM service_monitors WHERE id = ?', monitor.id)
      .target_version,
    8,
  );
  res = await ctx.request('GET', `/api/v1/monitors/${monitor.id}/metrics`);
  assert.equal(res.statusCode, 200);
  assertJsonSuccess(res);
  assert.equal(metricsFetch.calls.length, 8);
  assert.deepEqual(json(res).data, first);
  update = await ctx.request('PUT', `/api/v1/monitors/${monitor.id}`, {
    body: { type: 'tcp', target: '192.0.2.7:8125', confirmTargetChange: true },
  });
  assert.equal(update.statusCode, 200, update.payload);
  res = await ctx.request('GET', `/api/v1/monitors/${monitor.id}/metrics`);
  assert.equal(res.statusCode, 200);
  assertJsonSuccess(res);
  assert.equal(metricsFetch.calls.length, 10);
  const tcpSeries = json(res).data.series;
  assert.deepEqual(tcpSeries.map((item: MetricSeriesItem) => item.metric).sort(), [
    'subdeck_service_availability_percent',
    'subdeck_service_latency_ms',
  ]);
  for (const item of tcpSeries) {
    assert.ok(SERVICE_METRIC_WHITELIST.includes(item.metric));
  }
}

test('B4-AC-04 monitors metrics：VM 正常指标白名单/httpStatus 取整/缓存命中与失效', async (t) => {
  const TS = 1_767_600_000;
  const metricsFetch = createMetricsFetch(TS);
  const ctx = await startApp(t, {
    fetchImpl: metricsFetch.fetchImpl,
    b4VmConfig: {
      enabled: true,
      baseUrl: 'http://127.0.0.1:8428',
      latencyOffsetSeconds: 10,
    },
  });
  const monitor = seedMetricsWorld(ctx);
  const res = await ctx.request('GET', `/api/v1/monitors/${monitor.id}/metrics`);
  assert.equal(res.statusCode, 200, res.payload);
  assertJsonSuccess(res);
  const first = json(res).data;
  assert.equal(first.enabled, true);
  assert.equal(first.range, '1h');
  assert.equal(first.step, 60);
  assert.equal(first.latencyOffsetSeconds, 10);
  assert.equal(metricsFetch.calls.length, 4);
  for (const call of metricsFetch.calls) {
    assert.match(call, /\/api\/v1\/query_range\?/);
  }
  assertMetricSeries(first, TS);
  await assertMetricsCache(ctx, monitor, metricsFetch, first);
});

/* ---------- 审计 request_id / no-store ---------- */

test('B4-AC-04 monitors 审计 request_id 与响应头一致；成功响应 no-store', async (t) => {
  const ctx = await startApp(t);
  const create = await ctx.request('POST', '/api/v1/monitors', {
    body: { name: 'audit-flow', type: 'http', target: 'http://192.0.2.7:8123/audit' },
  });
  assert.equal(create.statusCode, 201);
  assertJsonSuccess(create);
  const id = json(create).data.id;
  assert.equal(requireAudit(ctx, 'monitor.create').request_id, create.headers['x-request-id']);
  const list = await ctx.request('GET', '/api/v1/monitors');
  assertJsonSuccess(list);
  const detail = await ctx.request('GET', `/api/v1/monitors/${id}`);
  assertJsonSuccess(detail);

  const update = await ctx.request('PUT', `/api/v1/monitors/${id}`, {
    body: { name: 'audit-flow-renamed' },
  });
  assert.equal(update.statusCode, 200);
  assertJsonSuccess(update);
  assert.equal(requireAudit(ctx, 'monitor.update').request_id, update.headers['x-request-id']);

  const enabled = await ctx.request('PUT', `/api/v1/monitors/${id}/enabled`, {
    body: { enabled: false },
  });
  assert.equal(enabled.statusCode, 200);
  assertJsonSuccess(enabled);
  assert.equal(requireAudit(ctx, 'monitor.enabled').request_id, enabled.headers['x-request-id']);

  const reveal = await ctx.request('POST', `/api/v1/monitors/${id}/secrets/target/reveal`);
  assert.equal(reveal.statusCode, 200);
  assertJsonSuccess(reveal);
  assert.equal(
    requireAudit(ctx, 'monitor.reveal_target').request_id,
    reveal.headers['x-request-id'],
  );

  const metrics = await ctx.request('GET', `/api/v1/monitors/${id}/metrics`);
  assert.equal(metrics.statusCode, 200);
  assertJsonSuccess(metrics);

  const removed = await ctx.request(
    'DELETE',
    `/api/v1/monitors/${id}?confirmName=${encodeURIComponent('audit-flow-renamed')}`,
  );
  assert.equal(removed.statusCode, 204);
  assertNoStore(assert, removed);
  assert.equal(requireAudit(ctx, 'monitor.delete').request_id, removed.headers['x-request-id']);
});
