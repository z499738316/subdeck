/*
 * 4.10.0 状态页事件：状态机、校验、权限/审计、删除，公开页展示与兼容。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { auditRows, closeB4, createB4App, json } from './helpers/b4-app.ts';
import { patAuth } from './helpers/pat-app.ts';
import { insertEventUpdate } from '../src/modules/b4/status-events/store.js';

const TARGET = 'http://192.0.2.7:8080/';

type HttpResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type RequestOptions = { body?: unknown; headers?: Record<string, string>; contentType?: string };
type InjectedApp = Awaited<ReturnType<typeof createB4App>>['app'] & {
  inject: (options: {
    method: string;
    url: string;
    headers?: Record<string, string>;
    payload?: string | Buffer;
  }) => Promise<HttpResult>;
  close: () => Promise<unknown>;
};
type B4Context = Awaited<ReturnType<typeof createB4App>>;
type AppContext = Omit<B4Context, 'request' | 'app'> & {
  request: (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
  app: InjectedApp;
};

// 批次 10j：单行查询必有结果；缺失即失败（与直接解引用等价的显式守卫）。
function requireRow(context: AppContext, sql: string, ...params: Array<string | number>) {
  const row = context.db.prepare(sql).get(...params);
  assert.ok(row, `查询无结果：${sql}`);
  return row;
}

async function start(t: TestContext): Promise<AppContext> {
  const ctx = (await createB4App()) as AppContext;
  t.after(() => closeB4(ctx));
  return ctx;
}

async function createEvent(ctx: AppContext, body: Record<string, unknown>) {
  const res = await ctx.request('POST', '/api/v1/status-page-events', {
    body: { title: '事件', scopeType: 'all', ...body },
  });
  assert.equal(res.statusCode, 201, res.payload);
  return json(res).data;
}

async function progress(ctx: AppContext, id: unknown, body?: unknown) {
  return ctx.request('POST', `/api/v1/status-page-events/${id}/actions/progress`, { body });
}

async function enableStatusPage(ctx: AppContext): Promise<string> {
  const res = await ctx.request('PUT', '/api/v1/status-pages/current', {
    body: { enabled: true, tokenRequired: false },
  });
  return json(res).data.path;
}

test('创建默认调查中；时间线首条；四态推进/跳级/同状态追加', async (t) => {
  const ctx = await start(t);
  const event = await createEvent(ctx, { title: '网络中断', note: '开始调查' });
  assert.equal(event.status, 'investigating');
  assert.equal(event.statusLabel, '调查中');
  assert.equal(event.updates.length, 1);
  assert.equal(event.updates[0].note, '开始调查');
  assert.equal(event.resolvedAt, null);
  const identified = json(
    await progress(ctx, event.id, { status: 'identified', note: '已定位' }),
  ).data;
  assert.equal(identified.status, 'identified');
  assert.equal(identified.updateCount, 2);
  const same = json(await progress(ctx, event.id, { status: 'identified', note: '继续观察' })).data;
  assert.equal(same.updateCount, 3);
  const resolved = json(await progress(ctx, event.id, { status: 'resolved', note: '恢复' })).data;
  assert.equal(resolved.status, 'resolved');
  assert.ok(resolved.resolvedAt);
  const skip = await createEvent(ctx, { title: '跳级' });
  const monitoring = json(await progress(ctx, skip.id, { status: 'monitoring' })).data;
  assert.equal(monitoring.status, 'monitoring');
  assert.equal(monitoring.updates.length, 2);
  const direct = await createEvent(ctx, { title: '直接恢复' });
  const done = json(await progress(ctx, direct.id, { status: 'resolved' })).data;
  assert.equal(done.status, 'resolved');
});

test('回退/终态更新/已恢复编辑均 422 且不写库', async (t) => {
  const ctx = await start(t);
  const event = await createEvent(ctx, { title: 'A' });
  await progress(ctx, event.id, { status: 'identified' });
  const backward = await progress(ctx, event.id, { status: 'investigating' });
  assert.equal(backward.statusCode, 422);
  assert.ok(
    json(backward).error.fieldErrors.some((item: { path: string }) => item.path === 'body.status'),
  );
  await progress(ctx, event.id, { status: 'resolved' });
  const after = await progress(ctx, event.id, { status: 'monitoring', note: 'x' });
  assert.equal(after.statusCode, 422);
  const edit = await ctx.request('PUT', `/api/v1/status-page-events/${event.id}`, {
    body: { title: 'B' },
  });
  assert.equal(edit.statusCode, 409);
  assert.equal(
    requireRow(ctx, 'SELECT title FROM status_page_events WHERE id = ?', event.id).title,
    'A',
  );
});

test('事件校验矩阵与 50 条更新上限（结束不被上限阻断）', async (t) => {
  const ctx = await start(t);
  for (const [body, path] of [
    [{ title: '' }, 'body.title'],
    [{ title: 'x'.repeat(81) }, 'body.title'],
    [{ title: 'a\u0001' }, 'body.title'],
    [{ scopeType: 'monitors', scopeMonitorIds: [] }, 'body.scopeMonitorIds'],
    [{ scopeType: 'group', scopeGroup: '' }, 'body.scopeGroup'],
    [{ note: 'n'.repeat(501) }, 'body.note'],
  ] as Array<[Record<string, unknown>, string]>) {
    const res = await ctx.request('POST', '/api/v1/status-page-events', {
      body: { title: '事件', scopeType: 'all', ...body },
    });
    assert.equal(res.statusCode, 422, `${path}: ${res.payload}`);
    assert.ok(
      json(res).error.fieldErrors.some((item: { path: string }) => item.path === path),
      res.payload,
    );
  }
  const event = await createEvent(ctx, { title: '上限' });
  // 49 条直接用 SQL 造（避免写限流 30/min 干扰），再用 API 验证第 50/51 条。
  const insert = ctx.db.prepare(
    `INSERT INTO status_page_event_updates (event_id, status, note, created_at)
     VALUES (?, 'investigating', ?, ?)`,
  );
  for (let index = 1; index < 49; index += 1) {
    insert.run(event.id, `追加 ${index}`, new Date().toISOString());
  }
  const fiftieth = await progress(ctx, event.id, { note: '第 50 条' });
  assert.equal(fiftieth.statusCode, 200, fiftieth.payload);
  const over = await progress(ctx, event.id, { note: '第 51 条' });
  assert.equal(over.statusCode, 422);
  const resolved = await progress(ctx, event.id, { status: 'resolved' });
  assert.equal(resolved.statusCode, 200, resolved.payload);
});

test('删除确认、列表顺序与分页、只读 PAT 与审计脱敏', async (t) => {
  const ctx = await start(t);
  const first = await createEvent(ctx, { title: '进行中', note: '私密说明 canary' });
  const second = await createEvent(ctx, { title: '已恢复' });
  await progress(ctx, second.id, { status: 'resolved' });
  const list = json(await ctx.request('GET', '/api/v1/status-page-events?page=1&pageSize=1'));
  assert.equal(list.data.length, 1);
  assert.equal(list.data[0].title, '进行中');
  assert.equal(list.pagination.total, 2);
  assert.deepEqual(list.meta, { active: 1, resolved: 1 });

  const bad = await ctx.request(
    'DELETE',
    `/api/v1/status-page-events/${first.id}?confirmTitle=wrong`,
    {},
  );
  assert.equal(bad.statusCode, 422);
  const token = json(
    await ctx.request('POST', '/api/v1/settings/access-tokens', {
      body: { name: 'ro', permission: 'readonly' },
    }),
  ).data;
  const denied = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/status-page-events',
    headers: { ...patAuth(token.token), 'content-type': 'application/json' },
    payload: JSON.stringify({ title: 'x', scopeType: 'all' }),
  });
  assert.equal(denied.statusCode, 403);
  const okRead = await ctx.app.inject({
    method: 'GET',
    url: '/api/v1/status-page-events',
    headers: patAuth(token.token),
  });
  assert.equal(okRead.statusCode, 200);

  const deleted = await ctx.request(
    'DELETE',
    `/api/v1/status-page-events/${first.id}?confirmTitle=${encodeURIComponent('进行中')}`,
    {},
  );
  assert.equal(deleted.statusCode, 204);
  assert.equal(
    Number(
      requireRow(
        ctx,
        'SELECT COUNT(*) AS n FROM status_page_event_updates WHERE event_id = ?',
        first.id,
      ).n,
    ),
    0,
    '删除级联时间线',
  );
  for (const action of ['status_event.create', 'status_event.progress', 'status_event.delete']) {
    const rows = auditRows(ctx.db, action);
    assert.ok(rows.length > 0, action);
    assert.equal(JSON.stringify(rows).includes('私密说明 canary'), false, action);
  }
});

test('公开页：进行中在服务列表上方、最新说明、历史 30 天/20 条、范围不可用', async (t) => {
  const ctx = await start(t);
  const path = await enableStatusPage(ctx);
  const monitor = json(
    await ctx.request('POST', '/api/v1/monitors', {
      body: { name: 'A', type: 'http', target: TARGET, group: 'g1' },
    }),
  ).data;
  await ctx.request('POST', '/api/v1/monitors', {
    body: { name: 'B', type: 'http', target: TARGET, group: 'g2' },
  });
  await createEvent(ctx, { title: '进行中事件', note: '最新进展' });
  await createEvent(ctx, {
    title: '指定范围',
    scopeType: 'monitors',
    scopeMonitorIds: [monitor.id],
  });
  await ctx.request(
    'DELETE',
    `/api/v1/monitors/${monitor.id}?confirmName=${encodeURIComponent('A')}`,
    {},
  );
  const resolved = await createEvent(ctx, { title: '已恢复事件', note: '已处理' });
  await progress(ctx, resolved.id, { status: 'resolved', note: '恢复说明' });
  // 30 天外已恢复事件不公开。
  const old = await createEvent(ctx, { title: '很旧的事件' });
  await progress(ctx, old.id, { status: 'resolved' });
  ctx.db
    .prepare('UPDATE status_page_events SET resolved_at = ? WHERE id = ?')
    .run(new Date(Date.now() - 31 * 86_400_000).toISOString(), old.id);

  const page = await ctx.app.inject({ method: 'GET', url: path });
  assert.equal(page.statusCode, 200);
  const html = page.payload;
  assert.ok(html.indexOf('进行中事件') < html.indexOf('g2</h2>'), '进行中事件应在服务列表上方');
  assert.match(html, /最新进展/);
  assert.match(html, /已恢复事件/);
  assert.match(html, /恢复说明/);
  assert.equal(html.includes('很旧的事件'), false);
  assert.match(html, /范围不可用/);
  assert.equal(html.includes('指定范围'), true);
  assert.equal(html.includes('scopeEvent'), false);
});

test('公开页：21 条已恢复只展示 20 条；XSS 转义；无目标/URL/token', async (t) => {
  const ctx = await start(t);
  const path = await enableStatusPage(ctx);
  await createEvent(ctx, {
    title: '<script>alert(1)</script>',
    note: '<img src=x onerror=alert(1)>',
  });
  for (let index = 0; index < 21; index += 1) {
    const event = await createEvent(ctx, { title: `历史事件 ${index}` });
    await progress(ctx, event.id, { status: 'resolved' });
  }
  const page = await ctx.app.inject({ method: 'GET', url: path });
  const html = page.payload;
  assert.equal(html.includes('<script>alert(1)</script>'), false);
  assert.equal(html.includes('<img src=x'), false);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.equal((html.match(/历史事件/g) || []).length, 20);
  assert.equal(html.includes('http://192.0.2.7'), false);
  assert.equal(html.includes('spt_'), false);
});

test('50 条上限：计数与插入同一事务，并发不突破上限，resolved 不被阻断', async (t) => {
  const ctx = await start(t);
  const event = await createEvent(ctx, { title: '上限并发' });
  const insert = ctx.db.prepare(
    `INSERT INTO status_page_event_updates (event_id, status, note, created_at)
     VALUES (?, 'investigating', ?, ?)`,
  );
  // 创建时已有 1 条；补到 49 条，随后两条并发请求竞争第 50 条。
  for (let index = 1; index < 49; index += 1) {
    insert.run(event.id, `追加 ${index}`, new Date().toISOString());
  }
  const [first, second] = await Promise.all([
    progress(ctx, event.id, { note: '并发 A' }),
    progress(ctx, event.id, { note: '并发 B' }),
  ]);
  assert.deepEqual([first.statusCode, second.statusCode].sort(), [200, 422]);

  const countOf = () =>
    Number(
      requireRow(
        ctx,
        'SELECT COUNT(*) AS n FROM status_page_event_updates WHERE event_id = ?',
        event.id,
      ).n,
    );
  assert.equal(countOf(), 50);

  // store 级：同一事务内计数 + 插入，第 51 条活跃更新返回 limit 且不写库。
  const rejected = insertEventUpdate(
    ctx.db,
    event.id,
    { status: 'investigating', note: '第 51 条', nowIso: new Date().toISOString() },
    null,
    { maxUpdates: 50 },
  );
  assert.deepEqual(rejected, { ok: false, reason: 'limit' });
  assert.equal(countOf(), 50);

  // resolved 不受上限阻断（06-02）。
  const resolved = await progress(ctx, event.id, { status: 'resolved' });
  assert.equal(resolved.statusCode, 200, resolved.payload);
  assert.equal(countOf(), 51);
});
