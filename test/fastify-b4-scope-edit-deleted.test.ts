/*
 * B 批 2/3 M16：删除关联监控后，维护窗/状态事件编辑忽略并剔除已删除 ID；
 * 全部删除仍可保存其他字段且范围保持不可用、不扩大；新提交不存在 ID/空范围/分组不存在仍 422。
 */
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { closeB4, createB4App, json } from './helpers/b4-app.ts';

const TARGET = 'http://192.0.2.7:8080/';
type Ctx = Awaited<ReturnType<typeof createB4App>>;

function iso(offsetMs: number): string {
  return new Date(Date.now() + offsetMs).toISOString();
}

async function start(t: TestContext): Promise<Ctx> {
  const ctx = await createB4App();
  t.after(() => closeB4(ctx));
  return ctx;
}

async function createMonitor(ctx: Ctx, name: string, group = ''): Promise<number> {
  const res = await ctx.request('POST', '/api/v1/monitors', {
    body: { name, type: 'http', target: TARGET, group },
  });
  assert.equal(res.statusCode, 201, res.payload);
  return json(res).data.id;
}

async function deleteMonitor(ctx: Ctx, id: number, name: string) {
  const res = await ctx.request(
    'DELETE',
    `/api/v1/monitors/${id}?confirmName=${encodeURIComponent(name)}`,
  );
  assert.equal(res.statusCode, 204, res.payload);
}

function hasFieldError(body: ReturnType<typeof json>, path: string, message?: string): boolean {
  const errors = body?.error?.fieldErrors as Array<{ path: string; message: string }>;
  return errors.some(
    (item) => item.path === path && (message ? item.message.includes(message) : true),
  );
}

async function createWindow(ctx: Ctx, body: Record<string, unknown> = {}) {
  return ctx.request('POST', '/api/v1/monitor-maintenance-windows', {
    body: {
      title: '维护',
      scopeType: 'all',
      startsAt: iso(-60_000),
      endsAt: iso(3_600_000),
      ...body,
    },
  });
}

async function createEvent(ctx: Ctx, body: Record<string, unknown> = {}) {
  return ctx.request('POST', '/api/v1/status-page-events', {
    body: { title: '事件', scopeType: 'all', ...body },
  });
}

async function setupDeletedScope(
  ctx: Ctx,
  kind: 'window' | 'event',
): Promise<{ a: number; b: number; id: number }> {
  const a = await createMonitor(ctx, 'A', 'g1');
  const b = await createMonitor(ctx, 'B', 'g2');
  const res =
    kind === 'window'
      ? await createWindow(ctx, { title: '指定', scopeType: 'monitors', scopeMonitorIds: [a, b] })
      : await createEvent(ctx, {
          title: '范围事件',
          scopeType: 'monitors',
          scopeMonitorIds: [a, b],
        });
  assert.equal(res.statusCode, 201, res.payload);
  await deleteMonitor(ctx, a, 'A');
  return { a, b, id: json(res).data.id };
}

test('维护窗部分删除：旧列表/仅改标题/带旧 ID 保存均剔除已删项；不存在/空范围 422', async (t) => {
  const ctx = await start(t);
  const { a, b, id } = await setupDeletedScope(ctx, 'window');
  const url = `/api/v1/monitor-maintenance-windows/${id}`;
  const list = json(await ctx.request('GET', '/api/v1/monitor-maintenance-windows')).data;
  assert.equal(list.find((item: { id: number }) => item.id === id).scopeLabel, '1 个服务');
  assert.deepEqual(list.find((item: { id: number }) => item.id === id).scopeMonitorIds, [a, b]);

  const stale = await ctx.request('PUT', url, {
    body: { title: '带旧 ID', scopeType: 'monitors', scopeMonitorIds: [a, b] },
  });
  assert.equal(stale.statusCode, 200, stale.payload);
  assert.deepEqual(json(stale).data.scopeMonitorIds, [b]);
  assert.equal(json(stale).data.scopeLabel, '1 个服务');
  const titleOnly = await ctx.request('PUT', url, { body: { title: '仅改标题' } });
  assert.equal(titleOnly.statusCode, 200, titleOnly.payload);
  assert.deepEqual(json(titleOnly).data.scopeMonitorIds, [b]);
  const ghost = await ctx.request('PUT', url, {
    body: { title: '幽灵', scopeType: 'monitors', scopeMonitorIds: [b, 99999] },
  });
  assert.equal(ghost.statusCode, 422, ghost.payload);
  assert.ok(hasFieldError(json(ghost), 'body.scopeMonitorIds', '服务不存在'));
  const empty = await ctx.request('PUT', url, {
    body: { title: '清空', scopeType: 'monitors', scopeMonitorIds: [] },
  });
  assert.equal(empty.statusCode, 422, empty.payload);
  assert.ok(hasFieldError(json(empty), 'body.scopeMonitorIds'));
});

test('维护窗全部删除：可仅改其他字段保存且范围保持不可用不扩大；重选恢复；分组消失 422', async (t) => {
  const ctx = await start(t);
  const { b, id } = await setupDeletedScope(ctx, 'window');
  const url = `/api/v1/monitor-maintenance-windows/${id}`;
  const c = await createMonitor(ctx, 'C', 'g3');
  await deleteMonitor(ctx, b, 'B');
  const allDeleted = await ctx.request('PUT', url, {
    body: { title: '全部删除后', note: '仍可保存' },
  });
  assert.equal(allDeleted.statusCode, 200, allDeleted.payload);
  assert.equal(json(allDeleted).data.scopeType, 'monitors');
  assert.deepEqual(json(allDeleted).data.scopeMonitorIds, []);
  assert.equal(json(allDeleted).data.scopeLabel, '指定服务（不可用）');
  assert.equal(JSON.stringify(json(allDeleted).data).includes(`"${c}"`), false);
  const reselect = await ctx.request('PUT', url, {
    body: { title: '重选', scopeType: 'monitors', scopeMonitorIds: [c] },
  });
  assert.equal(reselect.statusCode, 200, reselect.payload);
  assert.equal(json(reselect).data.scopeLabel, '1 个服务');
  assert.equal(
    (await createWindow(ctx, { title: '新空', scopeType: 'monitors', scopeMonitorIds: [] }))
      .statusCode,
    422,
  );
  assert.equal(
    (await createWindow(ctx, { title: '新幽灵', scopeType: 'monitors', scopeMonitorIds: [99999] }))
      .statusCode,
    422,
  );
  const groupWindow = await createWindow(ctx, {
    title: '分组',
    scopeType: 'group',
    scopeGroup: 'g3',
  });
  assert.equal(groupWindow.statusCode, 201, groupWindow.payload);
  await deleteMonitor(ctx, c, 'C');
  const groupGone = await ctx.request(
    'PUT',
    `/api/v1/monitor-maintenance-windows/${json(groupWindow).data.id}`,
    { body: { title: '分组消失' } },
  );
  assert.equal(groupGone.statusCode, 422, groupGone.payload);
  assert.ok(hasFieldError(json(groupGone), 'body.scopeGroup', '分组不存在'));
});

test('状态事件部分删除：旧列表/仅改标题/带旧 ID 保存均剔除已删项；不存在/空范围 422', async (t) => {
  const ctx = await start(t);
  const { a, b, id } = await setupDeletedScope(ctx, 'event');
  const url = `/api/v1/status-page-events/${id}`;
  const stale = await ctx.request('PUT', url, {
    body: { title: '带旧 ID', scopeType: 'monitors', scopeMonitorIds: [a, b] },
  });
  assert.equal(stale.statusCode, 200, stale.payload);
  assert.deepEqual(json(stale).data.scopeMonitorIds, [b]);
  assert.equal(json(stale).data.scopeLabel, '1 个服务');
  const titleOnly = await ctx.request('PUT', url, { body: { title: '仅改标题' } });
  assert.equal(titleOnly.statusCode, 200, titleOnly.payload);
  assert.deepEqual(json(titleOnly).data.scopeMonitorIds, [b]);
  const ghost = await ctx.request('PUT', url, {
    body: { title: '幽灵', scopeType: 'monitors', scopeMonitorIds: [b, 99999] },
  });
  assert.equal(ghost.statusCode, 422, ghost.payload);
  assert.ok(hasFieldError(json(ghost), 'body.scopeMonitorIds', '服务不存在'));
  const empty = await ctx.request('PUT', url, {
    body: { title: '清空', scopeType: 'monitors', scopeMonitorIds: [] },
  });
  assert.equal(empty.statusCode, 422, empty.payload);
  assert.ok(hasFieldError(json(empty), 'body.scopeMonitorIds'));
});

test('状态事件全部删除：可保存且范围不可用不扩大；重选恢复；分组消失 422；已恢复 409', async (t) => {
  const ctx = await start(t);
  const { b, id } = await setupDeletedScope(ctx, 'event');
  const url = `/api/v1/status-page-events/${id}`;
  const c = await createMonitor(ctx, 'C', 'g3');
  await deleteMonitor(ctx, b, 'B');
  const allDeleted = await ctx.request('PUT', url, { body: { title: '全部删除后' } });
  assert.equal(allDeleted.statusCode, 200, allDeleted.payload);
  assert.equal(json(allDeleted).data.scopeType, 'monitors');
  assert.deepEqual(json(allDeleted).data.scopeMonitorIds, []);
  assert.equal(json(allDeleted).data.scopeLabel, '范围不可用');
  const reselect = await ctx.request('PUT', url, {
    body: { title: '重选', scopeType: 'monitors', scopeMonitorIds: [c] },
  });
  assert.equal(reselect.statusCode, 200, reselect.payload);
  assert.equal(json(reselect).data.scopeLabel, '1 个服务');
  assert.equal(
    (await createEvent(ctx, { title: '新空', scopeType: 'monitors', scopeMonitorIds: [] }))
      .statusCode,
    422,
  );
  assert.equal(
    (await createEvent(ctx, { title: '新幽灵', scopeType: 'monitors', scopeMonitorIds: [99999] }))
      .statusCode,
    422,
  );
  const groupEvent = await createEvent(ctx, {
    title: '分组事件',
    scopeType: 'group',
    scopeGroup: 'g3',
  });
  assert.equal(groupEvent.statusCode, 201, groupEvent.payload);
  await deleteMonitor(ctx, c, 'C');
  const groupGone = await ctx.request(
    'PUT',
    `/api/v1/status-page-events/${json(groupEvent).data.id}`,
    { body: { title: '分组消失' } },
  );
  assert.equal(groupGone.statusCode, 422, groupGone.payload);
  assert.ok(hasFieldError(json(groupGone), 'body.scopeGroup', '分组不存在'));
  await ctx.request('POST', `/api/v1/status-page-events/${id}/actions/progress`, {
    body: { status: 'resolved' },
  });
  const resolvedEdit = await ctx.request('PUT', url, { body: { title: '不能再改' } });
  assert.equal(resolvedEdit.statusCode, 409, resolvedEdit.payload);
});
