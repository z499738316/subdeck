/*
 * B3a-AC-06：logs/access、logs/audit、stats/traffic 的分页/过滤/排序/严格参数
 * 与空集合语义。直接向 3.0 临时库插入基线行验证。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { closeB3a, createB3aApp, inject, setupAdmin } from './helpers/b3a-app.ts';
import { ACCESS_LOG_RANGES as CONTRACT_ACCESS_RANGES } from '../src/http/fastify/contracts/logs-contracts.js';
import { ACCESS_LOG_RANGES as QUERY_ACCESS_RANGES } from '../src/modules/logs/queries/filters.js';
import type { PlatformDatabase } from '../src/types/db.js';

const NOW = Date.now();

type HttpResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type Request = (method: string, url: string, body?: unknown) => Promise<HttpResult>;
type AccessRow = {
  id: number;
  createdAt: string;
  kind: string;
  targetId?: number;
  targetName: string;
  slug: string;
  method: string;
  path: string;
  status: number;
  bytes: number;
  durationMs: number;
  ip: string;
  model: string;
  upstreamModel?: string;
  inputTokens: number;
  outputTokens: number;
  isStream: boolean;
  firstByteMs: number;
  detail: string;
  requestId: string;
};

function iso(msAgo: number): string {
  return new Date(NOW - msAgo).toISOString();
}

function insertAccess(db: PlatformDatabase, row: AccessRow): void {
  db.prepare(
    `INSERT INTO access_logs
      (id, created_at, kind, target_type, target_id, target_name, slug, variant, method, path,
       status, bytes, duration_ms, ip, user_agent, model, upstream_model,
       input_tokens, output_tokens, is_stream, first_byte_ms, detail, request_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.id,
    row.createdAt,
    row.kind,
    'aggregate',
    row.targetId ?? null,
    row.targetName,
    row.slug,
    '',
    row.method,
    row.path,
    row.status,
    row.bytes,
    row.durationMs,
    row.ip,
    'test-agent',
    row.model,
    row.upstreamModel || '',
    row.inputTokens,
    row.outputTokens,
    row.isStream ? 1 : 0,
    row.firstByteMs,
    row.detail,
    row.requestId,
  );
}

function seedAccessRows(db: PlatformDatabase): void {
  insertAccess(db, {
    id: 1,
    createdAt: iso(60 * 60 * 1000),
    kind: 'ai',
    targetId: 7,
    targetName: 'alpha',
    slug: 'alpha',
    method: 'POST',
    path: '/v1/chat/completions',
    status: 200,
    bytes: 100,
    durationMs: 20,
    ip: '192.0.2.10',
    model: 'm1',
    upstreamModel: 'u1',
    inputTokens: 100,
    outputTokens: 50,
    isStream: true,
    firstByteMs: 30,
    detail: JSON.stringify({ resource_id: 7 }),
    requestId: 'req-1',
  });
  insertAccess(db, {
    id: 3,
    createdAt: iso(60 * 60 * 1000),
    kind: 'ai',
    targetName: 'beta',
    slug: 'ai-channel-7',
    method: 'POST',
    path: '/v1/chat/completions',
    status: 200,
    bytes: 300,
    durationMs: 60,
    ip: '192.0.2.12',
    model: 'm2',
    upstreamModel: 'u2',
    inputTokens: 200,
    outputTokens: 100,
    isStream: false,
    firstByteMs: 0,
    detail: JSON.stringify({ resource_slug: 'ai-channel-7' }),
    requestId: 'req-3',
  });
}

function seedOtherRow(db: PlatformDatabase): void {
  insertAccess(db, {
    id: 2,
    createdAt: iso(2 * 60 * 60 * 1000),
    kind: 'subscription',
    targetName: '100%',
    slug: '50_',
    method: 'GET',
    path: '/50_',
    status: 500,
    bytes: 200,
    durationMs: 40,
    ip: '192.0.2.11',
    model: '',
    inputTokens: 0,
    outputTokens: 0,
    isStream: false,
    firstByteMs: 0,
    detail: '{}',
    requestId: 'req-2',
  });
}

function seedResource(db: PlatformDatabase): void {
  db.prepare(
    `INSERT INTO resources (id, slug, name, kind, created_at, updated_at)
     VALUES (7, 'ai-channel-7', 'Channel Seven', 'ai_model', ?, ?)`,
  ).run(iso(0), iso(0));
}

function seedAuditRows(db: PlatformDatabase): void {
  const insertAudit = db.prepare(
    `INSERT INTO audit_logs (created_at, action, target_name, detail, username, request_id)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  insertAudit.run(iso(60 * 60 * 1000), 'settings.update', '系统设置', '{}', 'admin', 'audit-1');
  insertAudit.run(iso(20 * 24 * 60 * 60 * 1000), 'auth.login', 'admin', '{}', 'admin', 'audit-2');
  insertAudit.run(iso(60 * 24 * 60 * 60 * 1000), 'auth.logout', 'admin', '{}', 'admin', 'audit-3');
}

function seedRows(db: PlatformDatabase): void {
  seedAccessRows(db);
  seedOtherRow(db);
  seedResource(db);
  seedAuditRows(db);
}

const INVALID_ACCESS_QUERIES = [
  'pageSize=201',
  'pageSize=0',
  'pageSize=-1',
  'pageSize=abc',
  'pageSize=1.5',
  'page=0',
  'page=-1',
  'page=abc',
  'page=1.5',
  'range=bad',
  'kind=bad',
  'status=bad',
  'stream=1',
  'stream=yes',
  'resourceId=0',
  'resourceId=-1',
  'resourceId=1.5',
  'q=' + 'a'.repeat(101),
  'foo=1',
];

async function assertInvalidAccessQueries(request: Request): Promise<void> {
  for (const query of INVALID_ACCESS_QUERIES) {
    const res = await request('GET', `/api/v1/logs/access?${query}`);
    assert.equal(res.statusCode, 422, `${query} -> ${res.statusCode} ${res.payload}`);
  }
}

test('access：默认分页/排序/page 超出/pageSize 边界与非法参数', async (t) => {
  const context = await createB3aApp();
  t.after(() => closeB3a(context));
  const { app, db } = context;
  seedRows(db);
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);

  const first = await request('GET', '/api/v1/logs/access');
  assert.equal(first.statusCode, 200);
  assert.equal(first.headers['cache-control'], 'no-store');
  const body = JSON.parse(first.payload);
  assert.equal(body.pagination.page, 1);
  assert.equal(body.pagination.pageSize, 50);
  assert.equal(body.pagination.total, 3);
  assert.equal(body.pagination.totalPages, 1);
  assert.equal(body.pagination.hasMore, false);
  assert.equal(body.data[0].id, 3, '同 created_at 按 id desc');
  assert.equal(body.data[1].id, 1);
  assert.equal(body.data[0].requestId, 'req-3');
  assert.equal(body.data[0].accessKeyMask, '');
  assert.equal(body.data[1].channelName, 'Channel Seven');
  assert.equal(body.data[0].channelName, 'Channel Seven');
  assert.equal(body.data[2].channelName, '');
  assert.equal(typeof body.data[0].detail, 'object');
  assert.equal(body.data[0].isStream, false);
  assert.equal(body.range, undefined, '不返回旧顶层 range');
  assert.equal(body.retentionDays, undefined);

  const secondPage = await request('GET', '/api/v1/logs/access?page=10&pageSize=2');
  const sp = JSON.parse(secondPage.payload);
  assert.equal(sp.pagination.page, 2);
  assert.equal(sp.pagination.totalPages, 2);
  assert.equal(sp.pagination.hasMore, false);
  assert.equal(sp.data.length, 1);

  for (const pageSize of [1, 50, 200]) {
    const res = await request('GET', `/api/v1/logs/access?pageSize=${pageSize}`);
    assert.equal(res.statusCode, 200, String(pageSize));
    assert.equal(JSON.parse(res.payload).pagination.pageSize, pageSize);
  }
  await assertInvalidAccessQueries(request);
});

test('access：kind/status/stream/q 字面匹配与 resourceId 优先级', async (t) => {
  const context = await createB3aApp();
  t.after(() => closeB3a(context));
  const { app, db } = context;
  seedRows(db);
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);

  const family = await request('GET', '/api/v1/logs/access?kind=family');
  assert.equal(family.statusCode, 200);
  assert.equal(JSON.parse(family.payload).data.length, 0);

  const stream = await request('GET', '/api/v1/logs/access?stream=true');
  const streamBody = JSON.parse(stream.payload);
  assert.equal(streamBody.data.length, 1);
  assert.equal(streamBody.data[0].isStream, true);
  const streamFalse = await request('GET', '/api/v1/logs/access?stream=false');
  assert.equal(JSON.parse(streamFalse.payload).data.length, 3);

  const dbError = await request('GET', '/api/v1/logs/access?status=error');
  assert.equal(JSON.parse(dbError.payload).data.length, 1);
  const dbSuccess = await request('GET', '/api/v1/logs/access?status=success');
  assert.equal(JSON.parse(dbSuccess.payload).data.length, 2);

  const percent = await request('GET', '/api/v1/logs/access?q=%25');
  const percentBody = JSON.parse(percent.payload);
  assert.equal(percentBody.data.length, 1, 'q 中的 % 必须按字面匹配');
  assert.equal(percentBody.data[0].id, 2);
  const underscore = await request('GET', '/api/v1/logs/access?q=50_');
  assert.equal(JSON.parse(underscore.payload).data.length, 1);

  const byId = await request(
    'GET',
    '/api/v1/logs/access?resourceId=7&resourceSlug=nomatch&channel=nomatch',
  );
  const byIdBody = JSON.parse(byId.payload);
  assert.equal(byIdBody.data.length, 2, 'resourceId 优先于 slug/channel');
  assert.equal(byIdBody.data[0].id, 3);
  assert.equal(byIdBody.data[1].id, 1);

  const unknown = await request('GET', '/api/v1/logs/access?foo=1');
  assert.deepEqual(JSON.parse(unknown.payload).error.details, { parameter: 'foo' });
});

test('audit：默认/空集合/range all/q/严格参数', async (t) => {
  const context = await createB3aApp();
  t.after(() => closeB3a(context));
  const { app, db } = context;
  seedRows(db);
  const { cookie } = await setupAdmin(app);
  db.exec("DELETE FROM audit_logs WHERE action = 'auth.setup'");
  const request = inject(app, cookie);

  const def = await request('GET', '/api/v1/logs/audit');
  const body = JSON.parse(def.payload);
  assert.equal(def.statusCode, 200);
  assert.equal(body.pagination.total, 2);
  assert.equal(body.data[0].requestId, 'audit-1');
  assert.equal(body.data[1].requestId, 'audit-2');

  const all = await request('GET', '/api/v1/logs/audit?range=all');
  assert.equal(JSON.parse(all.payload).pagination.total, 3);
  const ninety = await request('GET', '/api/v1/logs/audit?range=90d');
  assert.equal(JSON.parse(ninety.payload).pagination.total, 3);
  const seven = await request('GET', '/api/v1/logs/audit?range=7d');
  assert.equal(JSON.parse(seven.payload).pagination.total, 1);

  const search = await request('GET', '/api/v1/logs/audit?q=settings');
  assert.equal(JSON.parse(search.payload).pagination.total, 1);

  for (const query of ['range=24h', 'range=bad', 'pageSize=201', 'foo=1']) {
    const res = await request('GET', `/api/v1/logs/audit?${query}`);
    assert.equal(res.statusCode, 422, query);
  }
});

test('traffic：空库零值/桶数/tzMinutes 与 range 严格校验', async (t) => {
  const context = await createB3aApp();
  t.after(() => closeB3a(context));
  const { app } = context;
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);

  const empty = await request('GET', '/api/v1/stats/traffic');
  assert.equal(empty.statusCode, 200);
  const emptyBody = JSON.parse(empty.payload).data;
  assert.equal(emptyBody.range, '24h');
  assert.equal(emptyBody.totals.requests, 0);
  assert.equal(emptyBody.totals.bytes, 0);
  assert.equal(emptyBody.series.length, 24);
  assert.equal(typeof emptyBody.since, 'string');

  const seven = await request('GET', '/api/v1/stats/traffic?range=7d&tzMinutes=480');
  assert.equal(JSON.parse(seven.payload).data.series.length, 7);
  const thirty = await request('GET', '/api/v1/stats/traffic?range=30d&tzMinutes=-330');
  assert.equal(JSON.parse(thirty.payload).data.series.length, 30);

  for (const query of [
    'range=90d',
    'range=180d',
    'range=365d',
    'range=bad',
    'tzMinutes=1440',
    'tzMinutes=-1440',
    'tzMinutes=1.5',
    'tzMinutes=abc',
    'foo=1',
  ]) {
    const res = await request('GET', `/api/v1/stats/traffic?${query}`);
    assert.equal(res.statusCode, 422, `${query} -> ${res.statusCode}`);
  }
});

test('空 access/audit 集合 totalPages=1、hasMore=false', async (t) => {
  const context = await createB3aApp();
  t.after(() => closeB3a(context));
  const { app } = context;
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);
  // setup 会写一条 auth.setup 审计；清空后验证真正的空集合语义。
  context.db.exec('DELETE FROM audit_logs');
  for (const url of ['/api/v1/logs/access', '/api/v1/logs/audit']) {
    const res = await request('GET', url);
    const body = JSON.parse(res.payload);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(body.data, []);
    assert.equal(body.pagination.total, 0);
    assert.equal(body.pagination.totalPages, 1);
    assert.equal(body.pagination.hasMore, false);
    assert.equal(body.pagination.page, 1);
  }
});

const DAY_MS = 24 * 60 * 60 * 1000;

/** B1：跨 7/90/180/365 天边界的访问日志行（id 101–110）。 */
function seedRetentionAccessRows(db: PlatformDatabase): void {
  const rows: Array<[number, number, string, number]> = [
    [101, 100, 'ai', 200],
    [102, 200, 'ai', 500],
    [103, 300, 'subscription', 200],
    [104, 360, 'subscription', 200],
    [105, 89, 'ai', 200],
    [106, 91, 'subscription', 200],
    [107, 6, 'ai', 500],
    [108, 8, 'subscription', 200],
    [109, 2, 'ai', 200],
    [110, 0, 'ai', 200],
  ];
  for (const [id, days, kind, status] of rows) {
    const createdAt = id === 110 ? iso(2 * 60 * 60 * 1000) : iso(days * DAY_MS);
    insertAccess(db, {
      id,
      createdAt,
      kind,
      targetName: `retention-${id}`,
      slug: `retention-${id}`,
      method: 'GET',
      path: `/retention/${id}`,
      status,
      bytes: 10,
      durationMs: 5,
      ip: '192.0.2.20',
      model: kind === 'ai' ? `m-${id}` : '',
      inputTokens: 0,
      outputTokens: 0,
      isStream: false,
      firstByteMs: 0,
      detail: '{}',
      requestId: `ret-${id}`,
    });
  }
}

function accessIds(body: { data: Array<{ id: number }> }): number[] {
  return body.data.map((item) => item.id);
}

function invalidRangeMessage(days: number): string {
  return `查询范围超过当前保留期（${days} 天）；改选较小范围，或到「日志设置」调整保留期。`;
}

function assertInvalidRange(res: HttpResult, days: number): void {
  assert.equal(res.statusCode, 422, res.payload);
  const error = JSON.parse(res.payload).error;
  assert.equal(error.code, 'invalid_range');
  assert.equal(error.message, invalidRangeMessage(days));
}

test('B1 访问日志范围枚举契约与查询实现一致', () => {
  const expected = ['24h', '7d', '30d', '90d', '180d', '365d'];
  assert.deepEqual([...CONTRACT_ACCESS_RANGES], expected);
  assert.deepEqual([...QUERY_ACCESS_RANGES], expected);
});

test('B1 保留期 365：180d/365d 可查、返回 90 天前记录且过滤分页正常', async (t) => {
  const context = await createB3aApp();
  t.after(() => closeB3a(context));
  const { app, db } = context;
  seedRetentionAccessRows(db);
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);

  const put = await request('PUT', '/api/v1/settings', { logRetentionDays: '365' });
  assert.equal(put.statusCode, 200, put.payload);

  const year = await request('GET', '/api/v1/logs/access?range=365d&pageSize=200');
  assert.equal(year.statusCode, 200, year.payload);
  const yearBody = JSON.parse(year.payload);
  assert.equal(yearBody.pagination.total, 10);
  assert.equal(yearBody.retentionDays, undefined, '不新增响应字段');
  assert.deepEqual(
    accessIds(yearBody).sort((a: number, b: number) => a - b),
    [101, 102, 103, 104, 105, 106, 107, 108, 109, 110],
  );

  const half = await request('GET', '/api/v1/logs/access?range=180d&pageSize=200');
  assert.equal(half.statusCode, 200, half.payload);
  const halfBody = JSON.parse(half.payload);
  assert.equal(halfBody.pagination.total, 7);
  const halfIds = accessIds(halfBody);
  assert.ok(halfIds.includes(101), '100 天前记录在 180 天内');
  assert.ok(!halfIds.includes(102), '200 天前记录不在 180 天内');

  const filtered = await request(
    'GET',
    '/api/v1/logs/access?range=365d&kind=ai&status=error&pageSize=1',
  );
  assert.equal(filtered.statusCode, 200, filtered.payload);
  const filteredBody = JSON.parse(filtered.payload);
  assert.equal(filteredBody.pagination.total, 2);
  assert.equal(filteredBody.pagination.totalPages, 2);
  assert.equal(filteredBody.pagination.hasMore, true);
  assert.equal(filteredBody.data[0].id, 107, '新到旧排序');
  const nextPage = await request(
    'GET',
    '/api/v1/logs/access?range=365d&kind=ai&status=error&pageSize=1&page=2',
  );
  assert.equal(JSON.parse(nextPage.payload).data[0].id, 102);
});

test('B1 保留期 180：180d 可查、365d 返回 invalid_range', async (t) => {
  const context = await createB3aApp();
  t.after(() => closeB3a(context));
  const { app, db } = context;
  seedRetentionAccessRows(db);
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);
  await request('PUT', '/api/v1/settings', { logRetentionDays: '180' });

  const ok = await request('GET', '/api/v1/logs/access?range=180d');
  assert.equal(ok.statusCode, 200, ok.payload);
  assert.equal(JSON.parse(ok.payload).pagination.total, 7);

  const denied = await request('GET', '/api/v1/logs/access?range=365d');
  assert.equal(denied.statusCode, 422, denied.payload);
  const error = JSON.parse(denied.payload).error;
  assert.equal(error.code, 'invalid_range');
  assert.equal(error.message, invalidRangeMessage(180));
  assert.equal(
    error.fieldErrors.some(
      (entry: { path: string; message: string }) =>
        entry.path === 'query.range' && entry.message === invalidRangeMessage(180),
    ),
    true,
  );
});

test('B1 保留期即时生效：7/90 原范围正常、越界 422 不 500、非法设置回落 90', async (t) => {
  const context = await createB3aApp();
  t.after(() => closeB3a(context));
  const { app, db } = context;
  seedRetentionAccessRows(db);
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);

  // 默认 90 天：原四档可用，180d/365d 明确 422。
  for (const range of ['24h', '7d', '30d', '90d']) {
    const res = await request('GET', `/api/v1/logs/access?range=${range}&pageSize=200`);
    assert.equal(res.statusCode, 200, `${range} -> ${res.payload}`);
  }
  assert.equal(
    JSON.parse((await request('GET', '/api/v1/logs/access?range=90d&pageSize=200')).payload)
      .pagination.total,
    5,
  );
  for (const range of ['180d', '365d']) {
    const res = await request('GET', `/api/v1/logs/access?range=${range}`);
    assertInvalidRange(res, 90);
  }

  // 调高到 365 后 365d 可查；立即调回 90 后旧大范围立即被拒绝。
  await request('PUT', '/api/v1/settings', { logRetentionDays: '365' });
  assert.equal(
    (await request('GET', '/api/v1/logs/access?range=365d&pageSize=200')).statusCode,
    200,
  );
  await request('PUT', '/api/v1/settings', { logRetentionDays: '90' });
  const lowered = await request('GET', '/api/v1/logs/access?range=365d');
  assertInvalidRange(lowered, 90);

  // 保留期 7：24h/7d 正常，其余越界 422（不出现 500）。
  await request('PUT', '/api/v1/settings', { logRetentionDays: '7' });
  const day = await request('GET', '/api/v1/logs/access?range=24h&pageSize=200');
  assert.equal(day.statusCode, 200, day.payload);
  assert.equal(JSON.parse(day.payload).pagination.total, 1);
  const week = await request('GET', '/api/v1/logs/access?range=7d&pageSize=200');
  assert.equal(week.statusCode, 200, week.payload);
  assert.equal(JSON.parse(week.payload).pagination.total, 3);
  for (const range of ['30d', '90d', '180d', '365d']) {
    const res = await request('GET', `/api/v1/logs/access?range=${range}`);
    assertInvalidRange(res, 7);
  }

  // 设置值非法时回落默认 90 天。
  db.prepare(
    `INSERT INTO settings (key, value) VALUES ('log_retention_days', 'abc')
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run();
  assert.equal((await request('GET', '/api/v1/logs/access?range=90d')).statusCode, 200);
  const fallback = await request('GET', '/api/v1/logs/access?range=180d');
  assertInvalidRange(fallback, 90);
});
