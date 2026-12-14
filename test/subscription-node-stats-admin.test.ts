/*
 * 订阅节点统计管理端（4.9.0，H-20/AC-04）：列表/详情形状、权限矩阵、
 * 通知配置校验、隐藏/其他 kind 无统计、响应不含节点级字段。
 */
import assert from 'node:assert/strict';
import type { Database } from 'node:sqlite';
import test from 'node:test';
import { createPatContext, patAuth } from './helpers/pat-app.ts';
import { startSubstoreStub } from './helpers/substore-stub-engine.ts';

type PatContext = Awaited<ReturnType<typeof createPatContext>>;
type StubEngine = Awaited<ReturnType<typeof startSubstoreStub>>;
type AggregateInput = { kind?: string; config?: unknown };
type ListRow = { id?: number };
type FormatRow = { format?: string };

function json(response: { body: string }) {
  return JSON.parse(response.body);
}

let seq = 0;
let stub: StubEngine | null = null;

// 批次 10j：模块级夹具在 before 装配；访问器给出非空视图（未启动即失败）。
function getStub(): StubEngine {
  assert.ok(stub, 'stub 未启动');
  return stub;
}

test.before(async () => {
  stub = await startSubstoreStub();
});

test.after(async () => {
  if (stub) await stub.close();
});
function createAggregate(ctx: PatContext, body: AggregateInput = {}) {
  seq += 1;
  const kind = body.kind || 'substore';
  const config = body.config || {
    subscriptions: ['nqs-source'],
    nodeDrop: { enabled: false, minCount: 5, minPercent: 20, cooldownHours: 6 },
  };
  const result = ctx.db
    .prepare(
      `INSERT INTO aggregates (slug, name, kind, collection, rule_ids, options, config, enabled, hidden, revision, created_at, updated_at)
       VALUES (?, ?, ?, '', '[]', '{}', ?, 1, 0, 1, datetime('now'), datetime('now'))`,
    )
    .run(`nqs-admin-${seq}`, `nqs-agg-${seq}`, kind, JSON.stringify(config));
  return { id: Number(result.lastInsertRowid), name: `nqs-agg-${seq}`, revision: 1 };
}

function seedPoint(db: Database, aggregateId: number, format = 'mihomo') {
  db.prepare(
    `INSERT INTO subscription_node_stats
       (aggregate_id, format, member_sequence, stats_at, node_count, dedupe_count,
        duplicate_count, protocol_counts, region_counts, partial)
     VALUES (?, ?, 'nqs-seq', ?, 8, 7, 1, '{"ss":5,"vmess":3}', '{"香港":5,"未知":3}', 0)`,
  ).run(Number(aggregateId), format, '2026-12-08T00:00:00.000Z');
}

test('H-20 列表/详情返回最小摘要与完整统计，字段只含计数', async (t) => {
  const ctx = await createPatContext(t, { substoreBaseUrl: getStub().origin });
  const aggregate = createAggregate(ctx);
  seedPoint(ctx.db, aggregate.id);
  seedPoint(ctx.db, aggregate.id, 'singbox');

  const list = await ctx.request('GET', '/api/v1/aggregates?pageSize=200');
  assert.equal(list.statusCode, 200, list.body);
  const item = json(list).data.find((row: ListRow) => row.id === aggregate.id);
  assert.deepEqual(Object.keys(item.quality).sort(), ['latest']);
  assert.equal(item.quality.latest.nodeCount, 8);
  assert.equal(item.quality.latest.format, 'mihomo');

  const detail = await ctx.request('GET', `/api/v1/aggregates/${aggregate.id}`);
  assert.equal(detail.statusCode, 200, detail.body);
  const quality = json(detail).data.quality;
  assert.equal(quality.formats.length, 2);
  const mihomo = quality.formats.find((row: FormatRow) => row.format === 'mihomo');
  assert.equal(mihomo.latest.dedupeCount, 7);
  assert.deepEqual(mihomo.latest.protocolCounts, { ss: 5, vmess: 3 });
  assert.deepEqual(mihomo.latest.regionCounts, { 香港: 5, 未知: 3 });
  assert.equal(mihomo.change.kind, 'first');
  assert.equal(mihomo.dropped, false);
  assert.equal(mihomo.trend.length, 1);
  const text = JSON.stringify(json(detail));
  for (const sentinel of ['server', 'uuid', 'password', 'nqs-node', '192.0.2', '/nqs-path']) {
    assert.ok(!text.includes(sentinel), `详情出现 ${sentinel}`);
  }
});

test('AC-04 权限：管理员/只读 PAT 可读，匿名 401/404，只读 PAT 写配置 403', async (t) => {
  const ctx = await createPatContext(t, { substoreBaseUrl: getStub().origin });
  const aggregate = createAggregate(ctx);
  seedPoint(ctx.db, aggregate.id);
  const readonly = await ctx.createToken({ permission: 'readonly' });
  const url = `/api/v1/aggregates/${aggregate.id}`;

  assert.equal((await ctx.request('GET', url)).statusCode, 200);
  assert.equal(
    (await ctx.inject('GET', url, { headers: patAuth(readonly.token) })).statusCode,
    200,
  );
  const anonymous = await ctx.inject('GET', url);
  assert.ok([401, 404].includes(anonymous.statusCode), String(anonymous.statusCode));

  const write = await ctx.inject('PUT', url, {
    headers: patAuth(readonly.token),
    body: {
      name: aggregate.name,
      config: {
        nodeDrop: { enabled: true, minCount: 5, minPercent: 20, cooldownHours: 6 },
      },
    },
  });
  assert.equal(write.statusCode, 403, write.body);
});

test('N-16 API：开启时非法阈值 422 且字段路径可见，关闭时保留值不阻断', async (t) => {
  const ctx = await createPatContext(t, { substoreBaseUrl: getStub().origin });
  const aggregate = createAggregate(ctx);
  const url = `/api/v1/aggregates/${aggregate.id}`;
  const update = (nodeDrop: unknown) =>
    ctx.request('PUT', url, {
      body: { name: aggregate.name, config: { nodeDrop } },
      headers: { 'if-match': `"rev-${aggregate.revision}"` },
    });
  const invalid = await update({ enabled: true, minCount: 0, minPercent: 101, cooldownHours: 1.5 });
  assert.equal(invalid.statusCode, 422, invalid.body);
  const fields = json(invalid).error.fieldErrors.map((item: { path?: string }) => item.path);
  assert.ok(fields.includes('body.config.nodeDrop.minCount'));
  assert.ok(fields.includes('body.config.nodeDrop.minPercent'));
  assert.ok(fields.includes('body.config.nodeDrop.cooldownHours'));

  const detail = await ctx.request('GET', url);
  const disabled = await ctx.request('PUT', url, {
    body: {
      name: aggregate.name,
      config: { nodeDrop: { enabled: false, minCount: 0, minPercent: 101, cooldownHours: 1.5 } },
    },
    headers: { 'if-match': `"rev-${json(detail).data.revision}"` },
  });
  assert.equal(disabled.statusCode, 200, disabled.body);
  assert.deepEqual(json(disabled).data.aggregate.config.nodeDrop, {
    enabled: false,
    minCount: 5,
    minPercent: 20,
    cooldownHours: 6,
  });
});

test('AC-04 隐藏聚合与其他 kind 不返回统计', async (t) => {
  const ctx = await createPatContext(t, { substoreBaseUrl: getStub().origin });
  const aggregate = createAggregate(ctx);
  seedPoint(ctx.db, aggregate.id);
  ctx.db.prepare('UPDATE aggregates SET hidden = 1 WHERE id = ?').run(aggregate.id);
  const hiddenDetail = await ctx.request('GET', `/api/v1/aggregates/${aggregate.id}`);
  assert.equal(json(hiddenDetail).data.quality.latest, null);

  const rules = createAggregate(ctx, {
    kind: 'rules',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
  });
  const rulesDetail = await ctx.request('GET', `/api/v1/aggregates/${rules.id}`);
  assert.equal(json(rulesDetail).data.quality, undefined);
  const list = await ctx.request('GET', '/api/v1/aggregates?pageSize=200');
  assert.ok(!json(list).data.some((row: ListRow) => row.id === aggregate.id));
});
