/*
 * 4.5.0 主机资源告警配置（AC-03 API 部分）：
 * 契约字段、默认值、严格校验、局部更新、审计与关闭保留值。
 * 全部使用临时 DATA_DIR 与临时库；不发真实通知。
 */
import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import test from 'node:test';
import { auditRows, closeB4, createB4App, json } from './helpers/b4-app.ts';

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
type HostRow = {
  id?: number;
  alert_enabled?: number | null;
  alert_cpu_pct?: number | null;
  alert_memory_pct?: number | null;
  alert_disk_pct?: number | null;
  alert_load_per_core?: number | null;
  alert_duration_minutes?: number | null;
  alert_enabled_at_ms?: number | null;
  group_name?: string | null;
  c?: number;
};
type AuditRow = { detail: string };
type B4AppOptions = {
  withSecretKey?: boolean;
  agentAssetRoots?: string[];
  b4VmConfig?: object;
  b4Clock?: () => number;
  withoutAdmin?: boolean;
  rateLimitNow?: () => number;
};
type HostAlertContext = Omit<Awaited<ReturnType<typeof createB4App>>, 'request'> & {
  request: (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
};

const ALERT_KEYS = [
  'alertEnabled',
  'alertCpuPct',
  'alertMemoryPct',
  'alertDiskPct',
  'alertLoadPerCore',
  'alertDurationMinutes',
];

async function setup(t: TestContext) {
  const context: HostAlertContext = await createB4App();
  t.after(() => closeB4(context));
  return context;
}

async function createHost(context: HostAlertContext, name = 'alert-host') {
  const response = await context.request('POST', '/api/v1/hosts', { body: { name } });
  assert.equal(response.statusCode, 201, response.payload);
  return json(response).data;
}

function hostRow(context: HostAlertContext, id: unknown) {
  return context.db.prepare('SELECT * FROM hosts WHERE id = ?').get(Number(id)) as HostRow;
}

function detailOf(audit: AuditRow) {
  return JSON.parse(audit.detail);
}

test('AC-03 HostView 返回告警默认值（默认关闭、90/90/90/2.0/5）', async (t) => {
  const context = await setup(t);
  const host = await createHost(context, 'alert-default');
  for (const key of ALERT_KEYS) assert.ok(key in host, `HostView 缺 ${key}`);
  assert.equal(host.alertEnabled, false);
  assert.equal(host.alertCpuPct, 90);
  assert.equal(host.alertMemoryPct, 90);
  assert.equal(host.alertDiskPct, 90);
  assert.equal(host.alertLoadPerCore, 2);
  assert.equal(host.alertDurationMinutes, 5);
});

test('AC-03 合法值保存持久化；只更新分组不重置告警配置', async (t) => {
  const context = await setup(t);
  const host = await createHost(context, 'alert-save');
  const updated = await context.request('PUT', `/api/v1/hosts/${host.id}`, {
    body: {
      alertEnabled: true,
      alertCpuPct: 80,
      alertMemoryPct: 85,
      alertDiskPct: 95,
      alertLoadPerCore: 3.5,
      alertDurationMinutes: 10,
    },
  });
  assert.equal(updated.statusCode, 200, updated.payload);
  const view = json(updated).data;
  assert.deepEqual(
    ALERT_KEYS.map((key) => view[key]),
    [true, 80, 85, 95, 3.5, 10],
  );
  const row = hostRow(context, host.id);
  assert.equal(row.alert_enabled, 1);
  assert.equal(row.alert_cpu_pct, 80);
  assert.equal(row.alert_memory_pct, 85);
  assert.equal(row.alert_disk_pct, 95);
  assert.equal(row.alert_load_per_core, 3.5);
  assert.equal(row.alert_duration_minutes, 10);
  assert.ok(Number(row.alert_enabled_at_ms) > 0, '开启时记录起算时间');

  const audit = auditRows(context.db, 'host.update').at(-1);
  assert.ok(audit, 'host.update 审计必须存在');
  const detail = detailOf(audit);
  for (const key of ALERT_KEYS) assert.ok(detail.fields.includes(key), `审计缺 ${key}`);
  assert.ok(!audit.detail.includes('hk_'), '审计不得含 token');

  const groupOnly = await context.request('PUT', `/api/v1/hosts/${host.id}`, {
    body: { group: 'lab' },
  });
  assert.equal(groupOnly.statusCode, 200);
  const after = json(groupOnly).data;
  assert.equal(after.alertEnabled, true);
  assert.equal(after.alertCpuPct, 80);
  assert.equal(hostRow(context, host.id).alert_duration_minutes, 10);

  // 重复提交同一组值幂等。
  const repeat = await context.request('PUT', `/api/v1/hosts/${host.id}`, {
    body: { alertCpuPct: 80, alertDurationMinutes: 10 },
  });
  assert.equal(repeat.statusCode, 200);
  assert.equal(hostRow(context, host.id).alert_cpu_pct, 80);
});

test('AC-03 关闭保留上次值并清理阈值状态；再次开启重新计时', async (t) => {
  const context = await setup(t);
  const host = await createHost(context, 'alert-off');
  await context.request('PUT', `/api/v1/hosts/${host.id}`, {
    body: { alertEnabled: true, alertCpuPct: 70 },
  });
  context.db
    .prepare(
      `INSERT INTO host_alert_state (host_id, metric, last_attempt_at, last_alert_at)
       VALUES (?, 'cpu', '2026-12-07T00:00:00.000Z', '2026-12-07T00:00:00.000Z')`,
    )
    .run(host.id);
  const off = await context.request('PUT', `/api/v1/hosts/${host.id}`, {
    body: { alertEnabled: false },
  });
  assert.equal(off.statusCode, 200);
  const view = json(off).data;
  assert.equal(view.alertEnabled, false);
  assert.equal(view.alertCpuPct, 70, '关闭时保留上次阈值');
  assert.equal(hostRow(context, host.id).alert_enabled_at_ms, 0);
  assert.equal(
    Number(
      context.db
        .prepare('SELECT COUNT(*) AS c FROM host_alert_state WHERE host_id = ?')
        .get(host.id)?.c,
    ),
    0,
    '关闭时清理阈值冷却状态',
  );
  const onAgain = await context.request('PUT', `/api/v1/hosts/${host.id}`, {
    body: { alertEnabled: true },
  });
  assert.equal(onAgain.statusCode, 200);
  assert.ok(Number(hostRow(context, host.id).alert_enabled_at_ms) > 0);
  assert.equal(json(onAgain).data.alertCpuPct, 70);
});

test('AC-03 非法值整单 422 且不落库（0/101/负数/小数/字符串/空/负载两位小数/时长 0/61）', async (t) => {
  const context = await setup(t);
  const host = await createHost(context, 'alert-invalid');
  const cases = [
    { alertCpuPct: 0 },
    { alertCpuPct: 101 },
    { alertMemoryPct: -1 },
    { alertDiskPct: 90.5 },
    { alertCpuPct: '90' },
    { alertCpuPct: null },
    { alertLoadPerCore: 2.25 },
    { alertLoadPerCore: 0 },
    { alertLoadPerCore: 100.1 },
    { alertLoadPerCore: Infinity },
    { alertDurationMinutes: 0 },
    { alertDurationMinutes: 61 },
    { alertDurationMinutes: 5.5 },
    { alertEnabled: 'true' },
    { alertEnabled: 1 },
  ];
  for (const body of cases) {
    const response = await context.request('PUT', `/api/v1/hosts/${host.id}`, {
      body: { ...body, group: 'should-not-write' },
    });
    assert.equal(response.statusCode, 422, `${JSON.stringify(body)} -> ${response.payload}`);
    assert.equal(json(response).error.code, 'validation_failed');
    const row = hostRow(context, host.id);
    assert.equal(row.group_name, '', '非法请求不得部分写入');
    assert.equal(row.alert_enabled, 0);
    assert.equal(row.alert_cpu_pct, 90);
  }
  const unknown = await context.request('PUT', `/api/v1/hosts/${host.id}`, {
    body: { alertNope: 1 },
  });
  assert.equal(unknown.statusCode, 422);
});

test('AC-03 一位小数负载合法：2.3/1.2/0.3/0.7 与 0.1/100.0 边界均 200', async (t) => {
  const context = await setup(t);
  const host = await createHost(context, 'alert-load-decimal');
  for (const value of [2.3, 1.2, 0.3, 0.7, 0.1, 100]) {
    const response = await context.request('PUT', `/api/v1/hosts/${host.id}`, {
      body: { alertLoadPerCore: value },
    });
    assert.equal(response.statusCode, 200, `${value} -> ${response.payload}`);
    assert.equal(json(response).data.alertLoadPerCore, value, `${value} 应原样返回`);
  }
  assert.equal(hostRow(context, host.id).alert_load_per_core, 100);
});

test('AC-03 负载非法小数与非数值 422 且不落库（0.25/1.15/0.05/NaN/Infinity/字符串/null/布尔）', async (t) => {
  const context = await setup(t);
  const host = await createHost(context, 'alert-load-invalid');
  await context.request('PUT', `/api/v1/hosts/${host.id}`, {
    body: { alertLoadPerCore: 2.3 },
  });
  const cases = [0.25, 1.15, 0.05, Number.NaN, Infinity, '2.3', null, true];
  for (const value of cases) {
    const response = await context.request('PUT', `/api/v1/hosts/${host.id}`, {
      body: { alertLoadPerCore: value, group: 'should-not-write' },
    });
    assert.equal(response.statusCode, 422, `${String(value)} -> ${response.payload}`);
    assert.equal(json(response).error.code, 'validation_failed');
    const row = hostRow(context, host.id);
    assert.equal(row.alert_load_per_core, 2.3, '非法请求不得部分写入');
    assert.equal(row.group_name, '', '非法请求不得部分写入');
  }
});

test('AC-03 一位小数负载 0.1–100.0 共 1000 个值全部通过（契约不再有 multipleOf 浮点误判）', async (t) => {
  // 每次请求推进限流窗口，避免 30/min 写限流干扰本用例（只测校验，不测限流）。
  let rateLimitClock = 0;
  const context: HostAlertContext = await createB4App({
    rateLimitNow: () => (rateLimitClock += 61_000),
  } as B4AppOptions);
  t.after(() => closeB4(context));
  const host = await createHost(context, 'alert-load-all');
  for (let step = 1; step <= 1000; step += 1) {
    const value = step / 10;
    const response = await context.request('PUT', `/api/v1/hosts/${host.id}`, {
      body: { alertLoadPerCore: value },
    });
    assert.equal(response.statusCode, 200, `${value} -> ${response.payload}`);
    assert.equal(json(response).data.alertLoadPerCore, value, `${value} 应原样返回`);
  }
  assert.equal(hostRow(context, host.id).alert_load_per_core, 100);
});

test('AC-03 边界合法值：1/100/0.1/100.0/1/60；创建态不接受告警字段', async (t) => {
  const context = await setup(t);
  const host = await createHost(context, 'alert-bounds');
  const response = await context.request('PUT', `/api/v1/hosts/${host.id}`, {
    body: {
      alertEnabled: true,
      alertCpuPct: 100,
      alertMemoryPct: 1,
      alertDiskPct: 100,
      alertLoadPerCore: 100,
      alertDurationMinutes: 60,
    },
  });
  assert.equal(response.statusCode, 200, response.payload);
  assert.equal(json(response).data.alertLoadPerCore, 100);
  const low = await context.request('PUT', `/api/v1/hosts/${host.id}`, {
    body: { alertLoadPerCore: 0.1, alertDurationMinutes: 1 },
  });
  assert.equal(low.statusCode, 200, low.payload);
  assert.equal(json(low).data.alertLoadPerCore, 0.1);

  // 创建契约不变：B4HostCreate 不接受告警字段（422）。
  const created = await context.request('POST', '/api/v1/hosts', {
    body: { name: 'alert-create', alertEnabled: true },
  });
  assert.equal(created.statusCode, 422);
});

test('AC-03 删除主机清理告警去重状态（外键级联）', async (t) => {
  const context = await setup(t);
  const host = await createHost(context, 'alert-delete');
  context.db
    .prepare(
      `INSERT INTO host_alert_state (host_id, metric, last_attempt_at, last_alert_at)
       VALUES (?, 'cpu', '2026-12-07T00:00:00.000Z', '2026-12-07T00:00:00.000Z')`,
    )
    .run(host.id);
  const removed = await context.request(
    'DELETE',
    `/api/v1/hosts/${host.id}?confirmName=${encodeURIComponent('alert-delete')}`,
  );
  assert.equal(removed.statusCode, 204, removed.payload);
  assert.equal(
    Number(
      context.db
        .prepare('SELECT COUNT(*) AS c FROM host_alert_state WHERE host_id = ?')
        .get(host.id)?.c,
    ),
    0,
  );
});
