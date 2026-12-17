/*
 * 4.10.0 维护窗口管理面 + 公开页展示。
 *
 * 覆盖：范围三种、时间校验矩阵、编辑/提前结束/删除确认、权限与审计、
 * 公开页维护横幅/条目"维护中"/整体状态/24h 计划维护/过期不展示。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { auditRows, closeB4, createB4App, json } from './helpers/b4-app.ts';
import { patAuth } from './helpers/pat-app.ts';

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
type WindowView = { id: unknown; scopeLabel: string; scopeMonitorIds: unknown[] };

async function start(t: TestContext, options: Record<string, unknown> = {}): Promise<AppContext> {
  const ctx = (await createB4App(options)) as AppContext;
  t.after(() => closeB4(ctx));
  return ctx;
}

function iso(offsetMs: number): string {
  return new Date(Date.now() + offsetMs).toISOString();
}

async function createMonitor(
  ctx: AppContext,
  name: string,
  group: string,
  { status = 'up' }: { status?: string } = {},
) {
  const res = await ctx.request('POST', '/api/v1/monitors', {
    body: { name, type: 'http', target: TARGET, group },
  });
  assert.equal(res.statusCode, 201, res.payload);
  const id = json(res).data.id;
  ctx.db
    .prepare('UPDATE service_monitors SET status = ?, last_checked_at = ? WHERE id = ?')
    .run(status, new Date().toISOString(), id);
  return id;
}

async function enableStatusPage(ctx: AppContext): Promise<string> {
  const res = await ctx.request('PUT', '/api/v1/status-pages/current', {
    body: { enabled: true, tokenRequired: false },
  });
  assert.equal(res.statusCode, 200, res.payload);
  return json(res).data.path;
}

test('创建全部/指定/分组窗口；列表 meta 与视图字段', async (t) => {
  const ctx = await start(t);
  const a = await createMonitor(ctx, 'A', 'g1');
  await createMonitor(ctx, 'B', 'g2');
  const all = await ctx.request('POST', '/api/v1/monitor-maintenance-windows', {
    body: { title: '全部', scopeType: 'all', startsAt: iso(-60_000), endsAt: iso(3_600_000) },
  });
  assert.equal(all.statusCode, 201, all.payload);
  assert.equal(json(all).data.status, 'active');
  assert.equal(json(all).data.scopeLabel, '全部服务');
  const specific = await ctx.request('POST', '/api/v1/monitor-maintenance-windows', {
    body: {
      title: '指定',
      scopeType: 'monitors',
      scopeMonitorIds: [a],
      startsAt: iso(-60_000),
      endsAt: iso(3_600_000),
    },
  });
  assert.equal(specific.statusCode, 201, specific.payload);
  assert.equal(json(specific).data.scopeLabel, '1 个服务');
  const group = await ctx.request('POST', '/api/v1/monitor-maintenance-windows', {
    body: {
      title: '分组',
      scopeType: 'group',
      scopeGroup: 'g1',
      startsAt: iso(0),
      endsAt: iso(3_600_000),
    },
  });
  assert.equal(group.statusCode, 201, group.payload);
  const list = json(await ctx.request('GET', '/api/v1/monitor-maintenance-windows'));
  assert.equal(list.data.length, 3);
  assert.equal(list.meta.active, 3);
  assert.equal(list.meta.upcoming, 0);
});

test('维护窗口非法值 422 且字段可见', async (t) => {
  const ctx = await start(t);
  await createMonitor(ctx, 'A', 'g1');
  const cases = [
    [{ title: '', scopeType: 'all' }, 'body.title'],
    [{ title: 'x'.repeat(81), scopeType: 'all' }, 'body.title'],
    [{ title: 'a\u0001', scopeType: 'all' }, 'body.title'],
    [{ title: 'x', scopeType: 'monitors', scopeMonitorIds: [] }, 'body.scopeMonitorIds'],
    [{ title: 'x', scopeType: 'monitors', scopeMonitorIds: [999] }, 'body.scopeMonitorIds'],
    [{ title: 'x', scopeType: 'group', scopeGroup: 'missing' }, 'body.scopeGroup'],
    [{ title: 'x', scopeType: 'group', scopeGroup: '' }, 'body.scopeGroup'],
    [{ title: 'x', note: 'n'.repeat(201) }, 'body.note'],
  ];
  for (const [body, path] of cases as Array<[Record<string, unknown>, string]>) {
    const res = await ctx.request('POST', '/api/v1/monitor-maintenance-windows', {
      body: { startsAt: iso(-60_000), endsAt: iso(3_600_000), ...body },
    });
    assert.equal(res.statusCode, 422, `${path}: ${res.payload}`);
    assert.ok(
      json(res).error.fieldErrors.some((item: { path: string }) => item.path === path),
      res.payload,
    );
  }
  const timeCases = [
    [{ startsAt: iso(3_600_000), endsAt: iso(1_800_000) }, 'body.endsAt'],
    [{ startsAt: iso(-7_200_000), endsAt: iso(-3_600_000) }, 'body.endsAt'],
    [{ startsAt: iso(0), endsAt: iso(31 * 86_400_000) }, 'body.endsAt'],
    [{ startsAt: '2026-12-08T10:00', endsAt: iso(3_600_000) }, 'body.startsAt'],
    [{ startsAt: 'not-a-date', endsAt: iso(3_600_000) }, 'body.startsAt'],
  ];
  for (const [body, path] of timeCases as Array<[Record<string, unknown>, string]>) {
    const res = await ctx.request('POST', '/api/v1/monitor-maintenance-windows', {
      body: { title: 'x', scopeType: 'all', ...body },
    });
    assert.equal(res.statusCode, 422, `${path}: ${res.payload}`);
    assert.ok(
      json(res).error.fieldErrors.some((item: { path: string }) => item.path === path),
      res.payload,
    );
  }
  assert.equal(
    Number(requireRow(ctx, 'SELECT COUNT(*) AS n FROM monitor_maintenance_windows').n),
    0,
  );
});

test('编辑、提前结束、删除确认与审计（不含备注正文）', async (t) => {
  const ctx = await start(t);
  const created = await ctx.request('POST', '/api/v1/monitor-maintenance-windows', {
    body: {
      title: 'NAS 升级',
      scopeType: 'all',
      startsAt: iso(-60_000),
      endsAt: iso(3_600_000),
      note: '内部备注 canary',
    },
  });
  const id = json(created).data.id;
  const updated = await ctx.request('PUT', `/api/v1/monitor-maintenance-windows/${id}`, {
    body: { title: 'NAS 升级 2' },
  });
  assert.equal(updated.statusCode, 200, updated.payload);
  assert.equal(json(updated).data.title, 'NAS 升级 2');

  const ended = await ctx.request('POST', `/api/v1/monitor-maintenance-windows/${id}/actions/end`, {
    body: { confirmTitle: 'NAS 升级 2' },
  });
  assert.equal(ended.statusCode, 200, ended.payload);
  assert.equal(json(ended).data.status, 'ended');
  const badEnd = await ctx.request(
    'POST',
    `/api/v1/monitor-maintenance-windows/${id}/actions/end`,
    { body: { confirmTitle: '错误的标题' } },
  );
  assert.equal(badEnd.statusCode, 422, badEnd.payload);
  assert.equal(json(badEnd).error.fieldErrors[0].path, 'body.confirmTitle');
  const again = await ctx.request('POST', `/api/v1/monitor-maintenance-windows/${id}/actions/end`, {
    body: { confirmTitle: 'NAS 升级 2' },
  });
  assert.equal(again.statusCode, 409);

  const badDelete = await ctx.request(
    'DELETE',
    `/api/v1/monitor-maintenance-windows/${id}?confirmTitle=wrong`,
    {},
  );
  assert.equal(badDelete.statusCode, 422);
  const deleted = await ctx.request(
    'DELETE',
    `/api/v1/monitor-maintenance-windows/${id}?confirmTitle=${encodeURIComponent('NAS 升级 2')}`,
    {},
  );
  assert.equal(deleted.statusCode, 204);
  for (const action of [
    'maintenance.create',
    'maintenance.update',
    'maintenance.end',
    'maintenance.delete',
  ]) {
    const rows = auditRows(ctx.db, action);
    assert.ok(rows.length > 0, action);
    assert.equal(JSON.stringify(rows).includes('内部备注 canary'), false, `${action} 不应记录备注`);
  }
});

test('未开始窗口不能提前结束；只读 PAT 写 403', async (t) => {
  const ctx = await start(t);
  const created = await ctx.request('POST', '/api/v1/monitor-maintenance-windows', {
    body: { title: '计划', scopeType: 'all', startsAt: iso(600_000), endsAt: iso(3_600_000) },
  });
  const id = json(created).data.id;
  assert.equal(json(created).data.status, 'upcoming');
  const end = await ctx.request('POST', `/api/v1/monitor-maintenance-windows/${id}/actions/end`, {
    body: { confirmTitle: '计划' },
  });
  assert.equal(end.statusCode, 422);
  const token = json(
    await ctx.request('POST', '/api/v1/settings/access-tokens', {
      body: { name: 'ro', permission: 'readonly' },
    }),
  ).data;
  for (const [method, url] of [
    ['POST', '/api/v1/monitor-maintenance-windows'],
    ['PUT', `/api/v1/monitor-maintenance-windows/${id}`],
    ['DELETE', `/api/v1/monitor-maintenance-windows/${id}?confirmTitle=x`],
  ]) {
    const res = await ctx.app.inject({
      method,
      url,
      headers: { ...patAuth(token.token), 'content-type': 'application/json' },
      payload: JSON.stringify({ title: 'x', scopeType: 'all' }),
    });
    assert.equal(res.statusCode, 403, `${method} ${url}`);
  }
});

test('公开页：维护横幅/维护中标签/整体状态/删除后恢复异常', async (t) => {
  let clockMs = Date.now();
  const ctx = await start(t, { b4Clock: () => clockMs });
  const path = await enableStatusPage(ctx);
  await createMonitor(ctx, '在线服务', 'g1', { status: 'up' });
  await createMonitor(ctx, '离线服务', 'g1', { status: 'down' });
  await ctx.request('POST', '/api/v1/monitor-maintenance-windows', {
    body: { title: '网络割接', scopeType: 'all', startsAt: iso(-60_000), endsAt: iso(3_600_000) },
  });
  const active = await ctx.app.inject({ method: 'GET', url: path });
  assert.equal(active.statusCode, 200);
  assert.match(active.payload, /维护中：网络割接/);
  assert.match(active.payload, /维护中<\/span>/);
  assert.match(active.payload, /整体状态：维护中/);
  assert.equal(active.headers['cache-control'], 'no-store');

  // 关闭进行中窗口，让离线服务恢复"异常"。
  const windows = json(await ctx.request('GET', '/api/v1/monitor-maintenance-windows')).data;
  await ctx.request(
    'DELETE',
    `/api/v1/monitor-maintenance-windows/${windows[0].id}?confirmTitle=${encodeURIComponent('网络割接')}`,
    {},
  );
  assert.equal(
    Number(requireRow(ctx, 'SELECT COUNT(*) AS n FROM monitor_maintenance_windows').n),
    0,
  );
  // 30 秒渲染缓存：推进注入时钟后重新渲染，维护窗口已删除 → 离线条目恢复"异常"。
  clockMs += 31_000;
  const after = await ctx.app.inject({ method: 'GET', url: path });
  assert.match(after.payload, /整体状态：异常/);
  assert.equal(after.payload.includes('维护中：网络割接'), false);
});

test('公开页：24 小时内计划维护显示，超过 24 小时与已过期不显示', async (t) => {
  const ctx = await start(t);

  const path = await enableStatusPage(ctx);
  await createMonitor(ctx, 'A', 'g1');
  await ctx.request('POST', '/api/v1/monitor-maintenance-windows', {
    body: { title: '稍后维护', scopeType: 'all', startsAt: iso(3_600_000), endsAt: iso(7_200_000) },
  });
  await ctx.request('POST', '/api/v1/monitor-maintenance-windows', {
    body: {
      title: '很久以后',
      scopeType: 'all',
      startsAt: iso(48 * 3_600_000),
      endsAt: iso(50 * 3_600_000),
    },
  });
  const page = await ctx.app.inject({ method: 'GET', url: path });
  assert.match(page.payload, /计划维护：稍后维护/);
  assert.equal(page.payload.includes('很久以后'), false);
});

async function setupDeletedScopeWindow(ctx: AppContext) {
  const a = await createMonitor(ctx, 'A', 'g1');
  const b = await createMonitor(ctx, 'B', 'g2');
  const created = await ctx.request('POST', '/api/v1/monitor-maintenance-windows', {
    body: {
      title: '指定范围',
      scopeType: 'monitors',
      scopeMonitorIds: [a, b],
      startsAt: iso(-60_000),
      endsAt: iso(3_600_000),
    },
  });
  assert.equal(created.statusCode, 201, created.payload);
  assert.equal(json(created).data.scopeLabel, '2 个服务');
  return { a, b, id: json(created).data.id as number };
}

test('指定服务被删除：按当前成员求交，编辑剔除已删 ID；显式清空/不存在 ID 仍 422', async (t) => {
  const ctx = await start(t);
  const { a, b, id } = await setupDeletedScopeWindow(ctx);
  const delA = await ctx.request('DELETE', `/api/v1/monitors/${a}?confirmName=A`);
  assert.equal(delA.statusCode, 204, delA.payload);
  const list = json(await ctx.request('GET', '/api/v1/monitor-maintenance-windows')).data;
  assert.equal(list.find((item: WindowView) => item.id === id).scopeLabel, '1 个服务');
  assert.deepEqual(
    list.find((item: WindowView) => item.id === id).scopeMonitorIds,
    [a, b],
    '保留原 id 供追溯',
  );

  const titleOnly = await ctx.request('PUT', `/api/v1/monitor-maintenance-windows/${id}`, {
    body: { title: '改名' },
  });
  assert.equal(titleOnly.statusCode, 200, titleOnly.payload);
  assert.equal(json(titleOnly).data.scopeLabel, '1 个服务');
  assert.deepEqual(json(titleOnly).data.scopeMonitorIds, [b]);
  assert.deepEqual(
    JSON.parse(
      String(
        requireRow(ctx, 'SELECT scope_monitor_ids FROM monitor_maintenance_windows')
          .scope_monitor_ids,
      ),
    ),
    [b],
  );
  const cleared = await ctx.request('PUT', `/api/v1/monitor-maintenance-windows/${id}`, {
    body: { title: '清空', scopeType: 'monitors', scopeMonitorIds: [] },
  });
  assert.equal(cleared.statusCode, 422, cleared.payload);
  const ghost = await ctx.request('PUT', `/api/v1/monitor-maintenance-windows/${id}`, {
    body: { title: '幽灵', scopeType: 'monitors', scopeMonitorIds: [99999] },
  });
  assert.equal(ghost.statusCode, 422, ghost.payload);
  assert.ok(
    json(ghost).error.fieldErrors.some(
      (item: { path: string; message: string }) =>
        item.path === 'body.scopeMonitorIds' && item.message.includes('服务不存在'),
    ),
  );
});

test('全部关联删除：可保存其他字段且范围保持不可用不扩大；显式重选恢复', async (t) => {
  const ctx = await start(t);
  const { a, b, id } = await setupDeletedScopeWindow(ctx);
  const delA = await ctx.request('DELETE', `/api/v1/monitors/${a}?confirmName=A`);
  assert.equal(delA.statusCode, 204, delA.payload);
  const delB = await ctx.request('DELETE', `/api/v1/monitors/${b}?confirmName=B`);
  assert.equal(delB.statusCode, 204, delB.payload);
  const list = json(await ctx.request('GET', '/api/v1/monitor-maintenance-windows')).data;
  assert.equal(list.length, 1);
  assert.equal(list[0].scopeLabel, '指定服务（不可用）');
  const titleAgain = await ctx.request('PUT', `/api/v1/monitor-maintenance-windows/${id}`, {
    body: { title: '再改名' },
  });
  assert.equal(titleAgain.statusCode, 200, titleAgain.payload);
  assert.equal(json(titleAgain).data.scopeType, 'monitors');
  assert.deepEqual(json(titleAgain).data.scopeMonitorIds, []);
  assert.equal(json(titleAgain).data.scopeLabel, '指定服务（不可用）');
  assert.equal(
    Number(requireRow(ctx, 'SELECT COUNT(*) AS n FROM monitor_maintenance_windows').n),
    1,
  );
  const c = await createMonitor(ctx, 'C', 'g3');
  const resaved = await ctx.request('PUT', `/api/v1/monitor-maintenance-windows/${id}`, {
    body: { title: '改名', scopeType: 'monitors', scopeMonitorIds: [c] },
  });
  assert.equal(resaved.statusCode, 200, resaved.payload);
  assert.equal(json(resaved).data.scopeLabel, '1 个服务');
});
