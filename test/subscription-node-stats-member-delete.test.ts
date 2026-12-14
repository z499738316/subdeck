/*
 * 订阅节点统计成员删除（4.9.0，S-07）：
 * 删除被聚合引用的代理订阅后，成员序列失效、旧统计标记成员已变更；
 * 桩引擎容忍缺失成员并返回 40 节点时，新序列首点不比较、不触发骤降通知。
 * 真实 buildApp + 真实 SQLite + 本机桩引擎；0 真实外网/通知。
 */
import assert from 'node:assert/strict';
import type { Database } from 'node:sqlite';
import test from 'node:test';
import { closeB3b, createB3bApp, json } from './helpers/b3b-app.ts';
import { startSubstoreStub } from './helpers/substore-stub-engine.ts';
import { subscriptionIdForName } from '../src/modules/b3b/subscription-id.js';

type HttpResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type RequestOptions = { body?: unknown; ifMatch?: string };
type Context = Omit<Awaited<ReturnType<typeof createB3bApp>>, 'request'> & {
  request: (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
};
type FormatRow = { format?: string };
type AggregateRef = { id: number; slug: string };

const SOURCE = 'nqs-del-source';
const NODE_DROP = { enabled: true, minCount: 5, minPercent: 20, cooldownHours: 6 };

function yamlBody(count: number, label: string) {
  const lines = ['proxies:'];
  for (let index = 0; index < count; index += 1) {
    lines.push(
      `  - {name: "${label} 香港 ${index}", type: ss, server: 192.0.2.${(index % 250) + 1}, port: ${1000 + index}, password: nqs-del-${index}}`,
    );
  }
  return `${lines.join('\n')}\n`;
}

async function waitFor(predicate: () => boolean, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return predicate();
}

function statsRows(db: Database, aggregateId: number) {
  return db
    .prepare(
      `SELECT node_count, member_sequence FROM subscription_node_stats
        WHERE aggregate_id = ? AND format = 'mihomo' ORDER BY id ASC`,
    )
    .all(Number(aggregateId));
}

async function readMihomo(ctx: Context, aggregateId: number) {
  const detail = json(await ctx.request('GET', `/api/v1/aggregates/${aggregateId}`));
  return detail.data.quality.formats.find((row: FormatRow) => row.format === 'mihomo');
}

async function publish(
  ctx: Context,
  aggregate: AggregateRef,
  expectedRows: number,
  message: string,
) {
  const response = await ctx.request('GET', `/sub/${aggregate.slug}`);
  assert.equal(response.statusCode, 200, response.payload);
  assert.ok(await waitFor(() => statsRows(ctx.db, aggregate.id).length === expectedRows), message);
  return statsRows(ctx.db, aggregate.id);
}

async function createAggregate(ctx: Context) {
  const created = await ctx.request('POST', '/api/v1/aggregates', {
    body: {
      name: 'nqs-del-agg',
      kind: 'substore',
      config: { subscriptions: [SOURCE], nodeDrop: NODE_DROP },
    },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const aggregate = json(created).data.aggregate;
  assert.deepEqual(aggregate.config.nodeDrop, NODE_DROP);
  return aggregate;
}

test('S-07 删除被引用订阅：序列失效、旧统计保留、新序列不比较不通知', async (t) => {
  const stub = await startSubstoreStub({ subscriptions: [{ name: SOURCE }] });
  stub.state.downloadBody = yamlBody(100, 'US');
  let now = Date.parse('2026-12-08T00:00:00.000Z');
  const dispatched: unknown[] = [];
  const ctx = (await createB3bApp({
    substoreBaseUrl: stub.origin,
    b3bClock: () => now,
    notificationDelivery: {
      dispatch: (payload: unknown) => {
        dispatched.push(payload);
        return { matched: 1, queued: 1 };
      },
    },
  })) as Context;
  t.after(async () => {
    await closeB3b(ctx);
    await stub.close();
  });

  const aggregate = await createAggregate(ctx);

  const firstRows = await publish(ctx, aggregate, 1, '首次统计未写入');
  assert.equal(firstRows[0].node_count, 100);
  const mihomoBefore = await readMihomo(ctx, aggregate.id);
  assert.equal(mihomoBefore.seriesChanged, false);
  assert.equal(mihomoBefore.change.kind, 'first');

  // 删除被聚合引用的代理订阅：引擎不校验缺失成员，聚合配置仍保留该名称。
  const removed = await ctx.request(
    'DELETE',
    `/api/v1/subscriptions/${subscriptionIdForName(SOURCE)}`,
  );
  assert.equal(removed.statusCode, 204, removed.payload);
  assert.ok(!stub.state.subscriptions.some((entry) => entry.name === SOURCE));

  const mihomoAfter = await readMihomo(ctx, aggregate.id);
  assert.equal(mihomoAfter.seriesChanged, true, '删除订阅后旧统计应标记成员已变更');
  assert.equal(mihomoAfter.latest.nodeCount, 100, '旧统计保留');
  assert.equal(mihomoAfter.dropped, false);

  // 桩引擎容忍缺失成员，返回 40 节点；越过 30 秒限频后生成新统计点。
  now += 31_000;
  stub.state.downloadBody = yamlBody(40, 'US');
  const rows = await publish(ctx, aggregate, 2, '删除后第二次统计未写入');
  assert.equal(rows[0].node_count, 100);
  assert.equal(rows[1].node_count, 40);
  assert.notEqual(rows[0].member_sequence, rows[1].member_sequence, '成员序列应换代');

  const mihomoNew = await readMihomo(ctx, aggregate.id);
  assert.equal(mihomoNew.latest.nodeCount, 40);
  assert.equal(mihomoNew.change.kind, 'first', '新序列首点不比较');
  assert.equal(mihomoNew.seriesChanged, false);
  assert.equal(mihomoNew.dropped, false);
  assert.equal(dispatched.length, 0, '删除前后的 100→40 差异不得触发骤降通知');
});
