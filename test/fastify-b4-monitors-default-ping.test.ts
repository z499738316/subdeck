/*
 * AC-02 默认生产装配 Ping 能力：不传 b4PingCapability / 不注入 stub，
 * 组合根复用 probe-ping 的共享能力缓存；用 set/resetPingCapabilityForTest 控制两态。
 * 目标一律 TEST-NET 字面 IP（192.0.2.7），不真实解析/外联；未初始化用例只探测本机 127.0.0.1。
 */
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { auditRows, closeB4, createB4App, json, tableCount } from './helpers/b4-app.ts';
import { seedHeartbeat, seedMonitor } from './helpers/b4-fixtures.ts';
import {
  getPingCapability,
  resetPingCapabilityForTest,
  setPingCapabilityForTest,
} from '../src/modules/monitor-services/probe-ping.js';

type B4Context = Awaited<ReturnType<typeof createB4App>>;
type HttpResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};

async function startDefaultApp(t: TestContext): Promise<B4Context> {
  // 不传 b4PingCapability：走 createB4Services 默认组合根。
  const context = await createB4App();
  t.after(() => closeB4(context));
  return context;
}

function requireRow(ctx: B4Context, sql: string, ...params: Array<string | number>) {
  const row = ctx.db.prepare(sql).get(...params);
  assert.ok(row, `查询无结果：${sql}`);
  return row;
}

function assertApiError(res: HttpResult, status: number, code: string) {
  assert.equal(res.statusCode, status, res.payload);
  const body = json(res);
  assert.ok(body.error, res.payload);
  assert.equal(body.error.code, code);
  assert.ok(Array.isArray(body.error.fieldErrors));
  assert.equal(body.data, undefined);
  return body;
}

test('默认装配 Ping 支持态：list pingSupported=true，创建/改目标为 Ping 成功，HTTP/TCP 正常', async (t) => {
  setPingCapabilityForTest({ supported: true, checked: true });
  t.after(() => resetPingCapabilityForTest());
  const ctx = await startDefaultApp(t);

  const list = await ctx.request('GET', '/api/v1/monitors');
  assert.equal(list.statusCode, 200, list.payload);
  assert.equal(json(list).meta.pingSupported, true);

  const createdPing = await ctx.request('POST', '/api/v1/monitors', {
    body: { name: 'default-ping-ok', type: 'ping', target: '192.0.2.7' },
  });
  assert.equal(createdPing.statusCode, 201, createdPing.payload);
  const pingData = json(createdPing).data;
  assert.equal(pingData.type, 'ping');
  assert.equal(pingData.targetSummary, '192.0.2.7');
  assert.equal(pingData.status, 'pending');

  // 改已有 Ping 目标（同类型真实变更，带确认）。
  const changedTarget = await ctx.request('PUT', `/api/v1/monitors/${pingData.id}`, {
    body: { target: '192.0.2.8', confirmTargetChange: true },
  });
  assert.equal(changedTarget.statusCode, 200, changedTarget.payload);
  assert.equal(json(changedTarget).data.targetSummary, '192.0.2.8');

  // 改 HTTP 监控类型为目标 Ping（类型变更，带确认）。
  const createdHttp = await ctx.request('POST', '/api/v1/monitors', {
    body: { name: 'default-http', type: 'http', target: 'http://192.0.2.7:8123/health' },
  });
  assert.equal(createdHttp.statusCode, 201, createdHttp.payload);
  const httpId = json(createdHttp).data.id;
  const changedType = await ctx.request('PUT', `/api/v1/monitors/${httpId}`, {
    body: { type: 'ping', target: '192.0.2.9', confirmTargetChange: true },
  });
  assert.equal(changedType.statusCode, 200, changedType.payload);
  assert.equal(json(changedType).data.type, 'ping');
  assert.equal(json(changedType).data.targetSummary, '192.0.2.9');

  const createdTcp = await ctx.request('POST', '/api/v1/monitors', {
    body: { name: 'default-tcp', type: 'tcp', target: '192.0.2.7:8123' },
  });
  assert.equal(createdTcp.statusCode, 201, createdTcp.payload);
});

test('默认装配 Ping 不支持态：list pingSupported=false，创建/改 Ping 422，HTTP/TCP 仍可创建', async (t) => {
  setPingCapabilityForTest({ supported: false, reason: 'missing', checked: true });
  t.after(() => resetPingCapabilityForTest());
  const ctx = await startDefaultApp(t);

  const list = await ctx.request('GET', '/api/v1/monitors');
  assert.equal(list.statusCode, 200, list.payload);
  assert.equal(json(list).meta.pingSupported, false);

  const rejected = await ctx.request('POST', '/api/v1/monitors', {
    body: { name: 'default-ping-off', type: 'ping', target: '192.0.2.7' },
  });
  const rejectedBody = assertApiError(rejected, 422, 'validation_failed');
  assert.equal(rejectedBody.error.fieldErrors[0].path, 'body.type');
  assert.match(rejectedBody.error.message, /当前环境不支持 Ping/);
  assert.equal(tableCount(ctx.db, 'service_monitors'), 0);

  const createdHttp = await ctx.request('POST', '/api/v1/monitors', {
    body: { name: 'default-http-off', type: 'http', target: 'http://192.0.2.7:8123/health' },
  });
  assert.equal(createdHttp.statusCode, 201, createdHttp.payload);
  const createdTcp = await ctx.request('POST', '/api/v1/monitors', {
    body: { name: 'default-tcp-off', type: 'tcp', target: '192.0.2.7:8123' },
  });
  assert.equal(createdTcp.statusCode, 201, createdTcp.payload);
  assert.equal(tableCount(ctx.db, 'service_monitors'), 2);

  // 改 HTTP 类型/目标为 Ping：422 且数据库不变。
  const httpId = json(createdHttp).data.id;
  const typeChanged = await ctx.request('PUT', `/api/v1/monitors/${httpId}`, {
    body: { type: 'ping', target: '192.0.2.9', confirmTargetChange: true },
  });
  const typeError = assertApiError(typeChanged, 422, 'validation_failed');
  assert.equal(typeError.error.fieldErrors[0].path, 'body.type');
  assert.match(typeError.error.message, /当前环境不支持 Ping/);
  const httpRow = requireRow(
    ctx,
    'SELECT type, target_version, target_cipher FROM service_monitors WHERE id = ?',
    httpId,
  );
  assert.equal(httpRow.type, 'http');
  assert.equal(httpRow.target_version, 1);
});

test('默认装配 Ping 不支持态：存量 Ping 改目标 422，不写行/不清心跳/不加版本', async (t) => {
  setPingCapabilityForTest({ supported: false, reason: 'missing', checked: true });
  t.after(() => resetPingCapabilityForTest());
  const ctx = await startDefaultApp(t);

  const key = ctx.key;
  assert.ok(key, 'secret.key 未生成');
  const pingMonitor = seedMonitor(ctx.db, key, {
    name: 'seeded-ping-off',
    type: 'ping',
    target: '192.0.2.10',
    summary: '192.0.2.10',
    status: 'up',
    enabled: true,
    targetVersion: 2,
  });
  seedHeartbeat(ctx.db, pingMonitor.id, { status: 'up' });
  const changedPing = await ctx.request('PUT', `/api/v1/monitors/${pingMonitor.id}`, {
    body: { target: '192.0.2.11', confirmTargetChange: true },
  });
  const pingError = assertApiError(changedPing, 422, 'validation_failed');
  assert.equal(pingError.error.fieldErrors[0].path, 'body.type');
  assert.match(pingError.error.message, /当前环境不支持 Ping/);
  const pingRow = requireRow(
    ctx,
    'SELECT type, target_version, status FROM service_monitors WHERE id = ?',
    pingMonitor.id,
  );
  assert.equal(pingRow.type, 'ping');
  assert.equal(pingRow.target_version, 2);
  assert.equal(pingRow.status, 'up');
  assert.equal(
    requireRow(
      ctx,
      'SELECT COUNT(*) AS n FROM service_heartbeats WHERE monitor_id = ?',
      pingMonitor.id,
    ).n,
    1,
  );
  assert.equal(tableCount(ctx.db, 'service_monitors'), 1);
  assert.equal(auditRows(ctx.db, 'monitor.update').length, 0);
});

test('默认装配未初始化 Ping 能力：list/create 触发真实检测并反映结果，不长期判 false', async (t) => {
  resetPingCapabilityForTest();
  t.after(() => resetPingCapabilityForTest());
  assert.equal(getPingCapability().checked, false, '初始应为未检测');
  const ctx = await startDefaultApp(t);

  // list 触发检测：结果与 probe-ping 真实检测一致（只探测本机 127.0.0.1）。
  const list = await ctx.request('GET', '/api/v1/monitors');
  assert.equal(list.statusCode, 200, list.payload);
  const afterList = getPingCapability();
  assert.equal(afterList.checked, true, 'list 应完成能力检测');
  assert.equal(json(list).meta.pingSupported, afterList.supported);

  // 再次清空后 create Ping 也应触发检测，结果与真实能力一致。
  resetPingCapabilityForTest();
  assert.equal(getPingCapability().checked, false, 'reset 后应为未检测');
  const created = await ctx.request('POST', '/api/v1/monitors', {
    body: { name: 'default-ping-detect', type: 'ping', target: '192.0.2.7' },
  });
  const afterCreate = getPingCapability();
  assert.equal(afterCreate.checked, true, 'create ping 应完成能力检测');
  if (afterCreate.supported) {
    assert.equal(created.statusCode, 201, created.payload);
    assert.equal(tableCount(ctx.db, 'service_monitors'), 1);
  } else {
    const body = assertApiError(created, 422, 'validation_failed');
    assert.equal(body.error.fieldErrors[0].path, 'body.type');
    assert.match(body.error.message, /当前环境不支持 Ping/);
    assert.equal(tableCount(ctx.db, 'service_monitors'), 0);
  }
});
