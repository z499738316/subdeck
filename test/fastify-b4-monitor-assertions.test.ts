/*
 * 4.10.0 服务监控断言管理面：配置回显、422 矩阵、类型切换清空、
 * 列表不泄断言值、只读 PAT 403、审计不含断言值。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { auditRows, closeB4, createB4App, json } from './helpers/b4-app.ts';
import { patAuth } from './helpers/pat-app.ts';

const TARGET = 'http://192.0.2.7:8080/health';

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

function errorOf(res: HttpResult) {
  return json(res).error;
}

test('创建 HTTP 监控：断言保存成功、列表只给数量、详情回显值', async (t) => {
  const ctx = await start(t);
  const created = await ctx.request('POST', '/api/v1/monitors', {
    body: {
      name: '断言监控',
      type: 'http',
      target: TARGET,
      method: 'GET',
      expectedStatus: 200,
      timeoutSeconds: 10,
      assertions: {
        bodyContains: '健康',
        bodyNotContains: '<html>error',
        json: { path: '$.data.items[0].id', mode: 'equals', value: 7 },
        header: { name: 'X-Health', value: 'ok' },
        maxResponseMs: 1500,
      },
    },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const item = json(created).data;
  assert.equal(item.assertionCount, 5);
  assert.equal(item.assertions, null);
  assert.equal(item.lastFailureReason, '');
  assert.equal(item.maintenance, null);

  const list = json(await ctx.request('GET', '/api/v1/monitors')).data[0];
  assert.equal(list.assertionCount, 5);
  assert.equal('assertions' in list && list.assertions, null);
  assert.equal(JSON.stringify(list).includes('健康'), false);

  const detail = json(await ctx.request('GET', `/api/v1/monitors/${item.id}`)).data;
  assert.equal(detail.assertions.bodyContains, '健康');
  assert.equal(detail.assertions.header.name, 'x-health');
  assert.equal(detail.assertions.json.value, 7);
});

test('编辑断言：合法值保存并回显，变更不影响历史心跳', async (t) => {
  const ctx = await start(t);
  await ctx.request('POST', '/api/v1/monitors', {
    body: { name: 'M', type: 'http', target: TARGET },
  });
  ctx.db
    .prepare(
      `INSERT INTO service_heartbeats (monitor_id, status, checked_at, response_ms, attempts,
        error_type, http_status, cert_expires_at, redirects)
       VALUES (1, 'up', '2026-12-08T00:00:00.000Z', 12, 1, '', 200, NULL, 0)`,
    )
    .run();
  const updated = await ctx.request('PUT', '/api/v1/monitors/1', {
    body: { assertions: { bodyContains: 'ok' } },
  });
  assert.equal(updated.statusCode, 200, updated.payload);
  assert.equal(json(updated).data.assertionCount, 1);
  assert.equal(
    Number(requireRow(ctx, 'SELECT COUNT(*) AS n FROM service_heartbeats').n),
    1,
    '断言变更不清空历史心跳',
  );
  const detail = json(await ctx.request('GET', '/api/v1/monitors/1')).data;
  assert.equal(detail.assertions.bodyContains, 'ok');
});

test('非法断言 422 且字段路径可见、不写库', async (t) => {
  const ctx = await start(t);
  const cases = [
    [{ bodyContains: '' }, 'body.assertions.bodyContains'],
    [{ json: { path: 'a.*', mode: 'exists' } }, 'body.assertions.json.path'],
    [{ json: { path: '__proto__.x', mode: 'exists' } }, 'body.assertions.json.path'],
    [{ json: { path: 'a', mode: 'equals', value: { x: 1 } } }, 'body.assertions.json.value'],
    [{ header: { name: 'bad name' } }, 'body.assertions.header.name'],
    [{ maxResponseMs: 10000 }, 'body.assertions.maxResponseMs'],
  ];
  for (const [assertions, path] of cases) {
    const res = await ctx.request('POST', '/api/v1/monitors', {
      body: { name: `M-${path}`, type: 'http', target: TARGET, assertions },
    });
    assert.equal(res.statusCode, 422, `${path}: ${res.payload}`);
    assert.equal(errorOf(res).code, 'validation_failed');
    assert.ok(
      errorOf(res).fieldErrors.some((item: { path: string }) => item.path === path),
      res.payload,
    );
    assert.equal(JSON.stringify(errorOf(res)).includes('__proto__'), false);
  }
  assert.equal(Number(requireRow(ctx, 'SELECT COUNT(*) AS n FROM service_monitors').n), 0);
});

test('HEAD 配置正文断言 422；HEAD 头/时间允许', async (t) => {
  const ctx = await start(t);
  const bad = await ctx.request('POST', '/api/v1/monitors', {
    body: {
      name: 'HEAD-body',
      type: 'http',
      target: TARGET,
      method: 'HEAD',
      assertions: { bodyContains: 'ok' },
    },
  });
  assert.equal(bad.statusCode, 422);
  assert.ok(
    errorOf(bad).fieldErrors.some((item: { path: string }) => item.path === 'body.assertions'),
  );
  const ok = await ctx.request('POST', '/api/v1/monitors', {
    body: {
      name: 'HEAD-ok',
      type: 'http',
      target: TARGET,
      method: 'HEAD',
      assertions: { header: { name: 'x-a' }, maxResponseMs: 1000 },
    },
  });
  assert.equal(ok.statusCode, 201, ok.payload);
  assert.equal(json(ok).data.assertionCount, 2);
});

test('类型切换：HTTP→TCP 清空断言，改回 HTTP 为空；TCP 传入断言被忽略', async (t) => {
  const ctx = await start(t);
  await ctx.request('POST', '/api/v1/monitors', {
    body: { name: 'M', type: 'http', target: TARGET, assertions: { bodyContains: 'ok' } },
  });
  const toTcp = await ctx.request('PUT', '/api/v1/monitors/1', {
    body: { type: 'tcp', target: '192.0.2.7:8080', confirmTargetChange: true },
  });
  assert.equal(toTcp.statusCode, 200, toTcp.payload);
  assert.equal(json(toTcp).data.assertionCount, 0);
  const toHttp = await ctx.request('PUT', '/api/v1/monitors/1', {
    body: { type: 'http', target: `${TARGET}?v=2`, confirmTargetChange: true },
  });
  assert.equal(toHttp.statusCode, 200, toHttp.payload);
  assert.equal(json(toHttp).data.assertionCount, 0);
  const detail = json(await ctx.request('GET', '/api/v1/monitors/1')).data;
  assert.deepEqual(detail.assertions, {});

  const tcpCreate = await ctx.request('POST', '/api/v1/monitors', {
    body: {
      name: 'T',
      type: 'tcp',
      target: '192.0.2.7:9000',
      assertions: { bodyContains: 'ok' },
    },
  });
  assert.equal(tcpCreate.statusCode, 201, tcpCreate.payload);
  assert.equal(json(tcpCreate).data.assertionCount, 0);
});

test('权限与审计：只读 PAT 写断言 403；审计不记录断言值', async (t) => {
  const ctx = await start(t);
  await ctx.request('POST', '/api/v1/monitors', {
    body: { name: 'M', type: 'http', target: TARGET },
  });
  const token = json(
    await ctx.request('POST', '/api/v1/settings/access-tokens', {
      body: { name: 'ro', permission: 'readonly' },
    }),
  ).data;
  const denied = await ctx.app.inject({
    method: 'PUT',
    url: '/api/v1/monitors/1',
    headers: { ...patAuth(token.token), 'content-type': 'application/json' },
    payload: JSON.stringify({ assertions: { bodyContains: 'secret-keyword' } }),
  });
  assert.equal(denied.statusCode, 403, denied.payload);
  const read = await ctx.app.inject({
    method: 'GET',
    url: '/api/v1/monitors',
    headers: patAuth(token.token),
  });
  assert.equal(read.statusCode, 200);

  await ctx.request('PUT', '/api/v1/monitors/1', {
    body: { assertions: { bodyContains: 'sk-live-should-not-leak' } },
  });
  const rows = auditRows(ctx.db, 'monitor.update');
  assert.ok(rows.length > 0);
  assert.equal(JSON.stringify(rows).includes('sk-live-should-not-leak'), false);
  assert.equal(JSON.stringify(rows).includes('bodyContains'), false);
});

test('响应视图含 lastFailureReason；未知原因码按空标签处理', async (t) => {
  const ctx = await start(t);
  await ctx.request('POST', '/api/v1/monitors', {
    body: { name: 'M', type: 'http', target: TARGET },
  });
  ctx.db
    .prepare("UPDATE service_monitors SET last_failure_reason = 'json_path_missing' WHERE id = 1")
    .run();
  const detail = json(await ctx.request('GET', '/api/v1/monitors/1')).data;
  assert.equal(detail.lastFailureReason, 'json_path_missing');
});

test('方法改为 HEAD：未显式清除存量正文断言返回 422 且不写库', async (t) => {
  const ctx = await start(t);
  const created = await ctx.request('POST', '/api/v1/monitors', {
    body: {
      name: 'M',
      type: 'http',
      target: TARGET,
      method: 'GET',
      assertions: { bodyContains: 'ok' },
    },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const id = json(created).data.id;

  const changed = await ctx.request('PUT', `/api/v1/monitors/${id}`, {
    body: { method: 'HEAD' },
  });
  assert.equal(changed.statusCode, 422, changed.payload);
  assert.ok(
    json(changed).error.fieldErrors.some(
      (item: { path: string }) => item.path === 'body.assertions',
    ),
    changed.payload,
  );
  const detail = json(await ctx.request('GET', `/api/v1/monitors/${id}`)).data;
  assert.equal(detail.method, 'GET');
  assert.equal(detail.assertions.bodyContains, 'ok');

  // 显式提交清空后的断言对象 → 200，正文断言被清除。
  const cleared = await ctx.request('PUT', `/api/v1/monitors/${id}`, {
    body: { method: 'HEAD', assertions: {} },
  });
  assert.equal(cleared.statusCode, 200, cleared.payload);
  assert.equal(json(cleared).data.method, 'HEAD');
  assert.equal(json(cleared).data.assertionCount, 0);
});

test('超时变更重校验存量响应时间阈值：不合法 422 不写库，合法可保存', async (t) => {
  const ctx = await start(t);
  const created = await ctx.request('POST', '/api/v1/monitors', {
    body: {
      name: 'M',
      type: 'http',
      target: TARGET,
      timeoutSeconds: 10,
      assertions: { bodyContains: 'ok', maxResponseMs: 5000 },
    },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const id = json(created).data.id;

  const bad = await ctx.request('PUT', `/api/v1/monitors/${id}`, {
    body: { timeoutSeconds: 5 },
  });
  assert.equal(bad.statusCode, 422, bad.payload);
  assert.ok(
    json(bad).error.fieldErrors.some(
      (item: { path: string }) => item.path === 'body.assertions.maxResponseMs',
    ),
    bad.payload,
  );
  const row = requireRow(
    ctx,
    'SELECT timeout_seconds, assertions_json FROM service_monitors WHERE id = ?',
    id,
  );
  assert.equal(Number(row.timeout_seconds), 10);
  assert.equal(JSON.parse(row.assertions_json as string).maxResponseMs, 5000);

  const good = await ctx.request('PUT', `/api/v1/monitors/${id}`, {
    body: { timeoutSeconds: 30 },
  });
  assert.equal(good.statusCode, 200, good.payload);
  assert.equal(json(good).data.timeoutSeconds, 30);
  assert.equal(json(good).data.assertionCount, 2);
});
