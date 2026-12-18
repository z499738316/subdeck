/*
 * D-AC-07：10 分钟滑动窗口 / 3 次自动停用、busy/试运行不计、成功/启用/更新清零、
 * 重启窗口清零、并发单条审计、日志 60 秒限频与脱敏。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createPluginContext,
  nextIp,
  parseJson,
  validPackage,
  type PluginContext,
} from './helpers/plugin-fixtures.ts';

const FAIL_SOURCE = 'export default () => { throw new Error("SECRET-CANARY-MSG"); };';
const CONDITIONAL_SOURCE =
  'export default (i) => { if (i.content.includes("FAILMARK")) throw new Error("x"); return i.content; };';

function pluginLogs(ctx: PluginContext, id: string) {
  return ctx.logs
    .map((line) => {
      try {
        return JSON.parse(line) as Record<string, unknown>;
      } catch {
        return null;
      }
    })
    .filter((row): row is Record<string, unknown> => row !== null)
    .filter(
      (row) => row.module === 'plugins' && (row.context as { id?: string } | undefined)?.id === id,
    );
}

type DetailState = {
  enabled?: boolean;
  autoDisabled?: boolean;
  lastError?: { category?: string } | null;
};

async function detailState(ctx: PluginContext, id: string): Promise<DetailState> {
  const response = await ctx.request('GET', `/api/v1/plugins/${id}`);
  return parseJson(response).data as DetailState;
}

async function addFailing(ctx: PluginContext, id: string, aggregateId: number) {
  const installed = await ctx.install(
    { ...validPackage(FAIL_SOURCE, { id }), acknowledgeRisk: true },
    { remoteAddress: nextIp() },
  );
  assert.equal(installed.statusCode, 201, installed.payload);
  await ctx.bind(id, [aggregateId]);
  await ctx.enable(id, true);
}

test('10 分钟窗口内连续 3 次失败原子自动停用：单条审计、后续不 spawn、公开响应原文 200', async (t) => {
  const ctx = await createPluginContext(t);
  const agg = await ctx.createAggregate({ ruleType: 'proxy' });
  const base = await ctx.publicGet(`/rules/proxy/${agg.slug}`);
  await addFailing(ctx, 'zz-fail', agg.aggregateId);
  for (let index = 0; index < 3; index += 1) {
    const response = await ctx.publicGet(`/rules/proxy/${agg.slug}`);
    assert.equal(response.statusCode, 200);
    assert.equal(response.body, base.body);
    assert.equal(response.headers.etag, base.headers.etag);
    assert.equal(response.headers['x-subdeck-rules'], base.headers['x-subdeck-rules']);
  }
  const audits = ctx.audit('plugin.auto_disable');
  assert.equal(audits.length, 1);
  assert.equal(audits[0].target_type, 'plugin');
  assert.equal(audits[0].target_name, 'zz-fail');
  assert.deepEqual(audits[0].detail, {
    id: 'zz-fail',
    version: '1.0.0',
    errorCategory: 'crash',
    failures: 3,
  });
  const detail = parseJson(await ctx.request('GET', '/api/v1/plugins/zz-fail')).data as {
    enabled: boolean;
    autoDisabled: boolean;
    lastError: { category: string; at: string };
  };
  assert.equal(detail.enabled, false);
  assert.equal(detail.autoDisabled, true);
  assert.equal(detail.lastError.category, 'crash');
  const spawns = ctx.spawnCalls.length;
  await ctx.publicGet(`/rules/proxy/${agg.slug}`);
  await ctx.publicGet(`/rules/proxy/${agg.slug}`, { method: 'HEAD' });
  assert.equal(ctx.spawnCalls.length, spawns);
  assert.equal(ctx.audit('plugin.auto_disable').length, 1);
});

test('滑动窗口：2 次失败 + 推进 >10 分钟 + 1 次不熔断；窗口内再 2 次触发', async (t) => {
  const ctx = await createPluginContext(t);
  const agg = await ctx.createAggregate({ ruleType: 'proxy' });
  await addFailing(ctx, 'zz-window', agg.aggregateId);
  await ctx.publicGet(`/rules/proxy/${agg.slug}`);
  await ctx.publicGet(`/rules/proxy/${agg.slug}`);
  assert.equal(ctx.audit('plugin.auto_disable').length, 0);
  ctx.clock.advance(10 * 60 * 1000 + 1);
  await ctx.publicGet(`/rules/proxy/${agg.slug}`);
  let detail = await detailState(ctx, 'zz-window');
  assert.equal(detail.enabled, true);
  assert.equal(detail.autoDisabled, false);
  await ctx.publicGet(`/rules/proxy/${agg.slug}`);
  await ctx.publicGet(`/rules/proxy/${agg.slug}`);
  detail = await detailState(ctx, 'zz-window');
  assert.equal(detail.enabled, false);
  assert.equal(detail.autoDisabled, true);
  assert.equal(ctx.audit('plugin.auto_disable').length, 1);
  const auditedFailures = (ctx.audit('plugin.auto_disable')[0].detail as { failures: number })
    .failures;
  assert.equal(auditedFailures, 3);
  const disabled = await ctx.disable('zz-window');
  assert.equal(disabled.statusCode, 200);
  const manual = await detailState(ctx, 'zz-window');
  assert.equal(manual.enabled, false);
  assert.equal(manual.autoDisabled, false);
  assert.equal(manual.lastError?.category, 'crash');
  const cleared = await ctx.enable('zz-window', true);
  assert.equal(cleared.statusCode, 200);
  const reenabled = await detailState(ctx, 'zz-window');
  assert.equal(reenabled.enabled, true);
  assert.equal(reenabled.autoDisabled, false);
  assert.equal(reenabled.lastError, null);
});

test('busy 不计失败/熔断；试运行失败不计状态；并发 3 次失败只自动停用一次', async (t) => {
  const ctx = await createPluginContext(t);
  const busyAgg = await ctx.createAggregate({ ruleType: 'proxy' });
  const slowFail = `export default async () => { await new Promise((r) => setTimeout(r, 250)); throw new Error("x"); };`;
  await ctx.install(
    { ...validPackage(slowFail, { id: 'zz-busy' }), acknowledgeRisk: true },
    { remoteAddress: nextIp() },
  );
  await ctx.bind('zz-busy', [busyAgg.aggregateId]);
  await ctx.enable('zz-busy', true);
  const first = ctx.publicGet(`/rules/proxy/${busyAgg.slug}`);
  const second = ctx.publicGet(`/rules/proxy/${busyAgg.slug}`);
  await new Promise((resolve) => setTimeout(resolve, 60));
  const busy = await ctx.publicGet(`/rules/proxy/${busyAgg.slug}`);
  assert.equal(busy.statusCode, 200);
  await Promise.all([first, second]);
  let detail = await detailState(ctx, 'zz-busy');
  assert.equal(detail.enabled, true);
  assert.equal(detail.autoDisabled, false);
  assert.equal(detail.lastError?.category, 'crash');
  await ctx.publicGet(`/rules/proxy/${busyAgg.slug}`);
  detail = await detailState(ctx, 'zz-busy');
  assert.equal(detail.enabled, false);
  const dryAgg = await ctx.createAggregate({ ruleType: 'proxy' });
  await ctx.install(
    { ...validPackage(FAIL_SOURCE, { id: 'zz-dryonly' }), acknowledgeRisk: true },
    { remoteAddress: nextIp() },
  );
  for (let index = 0; index < 4; index += 1) {
    const dry = await ctx.request('POST', '/api/v1/plugins/zz-dryonly/actions/test', {
      body: { content: 'x' },
      remoteAddress: nextIp(),
    });
    assert.equal(dry.statusCode, 200, dry.payload);
    assert.equal((parseJson(dry).data as { ok: boolean }).ok, false);
  }
  const dryDetail = await detailState(ctx, 'zz-dryonly');
  assert.equal(dryDetail.lastError, null);
  assert.equal(dryDetail.autoDisabled, false);
  assert.equal(ctx.audit('plugin.test').length, 4);
  assert.equal(
    ctx.audit('plugin.auto_disable').filter((row) => row.target_name === 'zz-dryonly').length,
    0,
  );
  assert.equal(ctx.audit('plugin.auto_disable').length, 1);
  void dryAgg;
});

test('成功执行清零计数与最近错误；再次启用/更新清零并可重新开始失败计数', async (t) => {
  const ctx = await createPluginContext(t);
  const failAgg = await ctx.createAggregate({
    ruleType: 'proxy',
    content: 'DOMAIN,FAILMARK.example,PROXY\n',
  });
  const goodAgg = await ctx.createAggregate({ ruleType: 'proxy' });
  await ctx.install(
    { ...validPackage(CONDITIONAL_SOURCE, { id: 'zz-reset' }), acknowledgeRisk: true },
    { remoteAddress: nextIp() },
  );
  await ctx.bind('zz-reset', [failAgg.aggregateId, goodAgg.aggregateId]);
  await ctx.enable('zz-reset', true);
  await ctx.publicGet(`/rules/proxy/${failAgg.slug}`);
  await ctx.publicGet(`/rules/proxy/${failAgg.slug}`);
  let detail = await detailState(ctx, 'zz-reset');
  assert.equal(detail.lastError?.category, 'crash');
  const ok = await ctx.publicGet(`/rules/proxy/${goodAgg.slug}`);
  assert.equal(ok.statusCode, 200);
  detail = await detailState(ctx, 'zz-reset');
  assert.equal(detail.lastError, null);
  await ctx.publicGet(`/rules/proxy/${failAgg.slug}`);
  await ctx.publicGet(`/rules/proxy/${failAgg.slug}`);
  assert.equal(ctx.audit('plugin.auto_disable').length, 0);
  await ctx.publicGet(`/rules/proxy/${failAgg.slug}`);
  assert.equal(ctx.audit('plugin.auto_disable').length, 1);
  const enabled = await ctx.enable('zz-reset', true);
  assert.equal(enabled.statusCode, 200);
  detail = parseJson(enabled).data as DetailState;
  assert.equal(detail.enabled, true);
  assert.equal(detail.autoDisabled, false);
  assert.equal(detail.lastError, null);
});

test('日志 60 秒限频（注入时钟）与字段脱敏；重启后失败窗口清零', async (t) => {
  const ctx = await createPluginContext(t);
  const failAgg = await ctx.createAggregate({
    ruleType: 'proxy',
    content: 'DOMAIN,FAILMARK.example,PROXY\n',
  });
  const goodAgg = await ctx.createAggregate({ ruleType: 'proxy' });
  await ctx.install(
    { ...validPackage(CONDITIONAL_SOURCE, { id: 'zz-log' }), acknowledgeRisk: true },
    { remoteAddress: nextIp() },
  );
  await ctx.bind('zz-log', [failAgg.aggregateId, goodAgg.aggregateId]);
  await ctx.enable('zz-log', true);
  await ctx.publicGet(`/rules/proxy/${failAgg.slug}`);
  await ctx.publicGet(`/rules/proxy/${goodAgg.slug}`);
  await ctx.publicGet(`/rules/proxy/${failAgg.slug}`);
  assert.equal(pluginLogs(ctx, 'zz-log').length, 1, '60 秒内同插件同类别只记 1 条');
  const first = pluginLogs(ctx, 'zz-log')[0];
  const context = first.context as Record<string, unknown>;
  assert.deepEqual(Object.keys(context).sort(), ['category', 'durationMs', 'id', 'version']);
  assert.equal(context.id, 'zz-log');
  assert.equal(context.version, '1.0.0');
  assert.equal(context.category, 'crash');
  assert.equal(JSON.stringify(first).includes('SECRET-CANARY-MSG'), false);
  assert.equal(JSON.stringify(first).includes(failAgg.slug), false);
  ctx.clock.advance(60_000);
  await ctx.publicGet(`/rules/proxy/${failAgg.slug}`);
  assert.equal(pluginLogs(ctx, 'zz-log').length, 2);
  await ctx.restart();
  await ctx.publicGet(`/rules/proxy/${failAgg.slug}`);
  let detail = await detailState(ctx, 'zz-log');
  assert.equal(detail.enabled, true, '重启后连续失败窗口从 0 开始，单次失败不熔断');
  assert.equal(detail.autoDisabled, false);
  await ctx.publicGet(`/rules/proxy/${failAgg.slug}`);
  await ctx.publicGet(`/rules/proxy/${failAgg.slug}`);
  detail = await detailState(ctx, 'zz-log');
  assert.equal(detail.enabled, false);
});

test('并发：成功请求在途期间失败写入 lastError，成功后仍无条件清除（C1）', async (t) => {
  const ctx = await createPluginContext(t);
  const slowAgg = await ctx.createAggregate({ ruleType: 'proxy' });
  const failAgg = await ctx.createAggregate({
    ruleType: 'proxy',
    content: 'DOMAIN,FAILMARK.example,PROXY\n',
  });
  const source =
    'export default async (i) => { if (i.content.includes("FAILMARK")) throw new Error("x"); await new Promise((r) => setTimeout(r, 400)); return i.content; };';
  await ctx.install(
    { ...validPackage(source, { id: 'zz-c1' }), acknowledgeRisk: true },
    { remoteAddress: nextIp() },
  );
  await ctx.bind('zz-c1', [slowAgg.aggregateId, failAgg.aggregateId]);
  await ctx.enable('zz-c1', true);
  const spawnBefore = ctx.spawnCalls.length;
  const slow = ctx.publicGet(`/rules/proxy/${slowAgg.slug}`);
  const waitStarted = Date.now();
  while (ctx.spawnCalls.length <= spawnBefore) {
    assert.ok(Date.now() - waitStarted < 2000, '等待成功请求启动子进程超时');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const failed = await ctx.publicGet(`/rules/proxy/${failAgg.slug}`);
  assert.equal(failed.statusCode, 200);
  let detail = await detailState(ctx, 'zz-c1');
  assert.equal(detail.lastError?.category, 'crash');
  const slowResult = await slow;
  assert.equal(slowResult.statusCode, 200);
  detail = await detailState(ctx, 'zz-c1');
  assert.equal(detail.lastError, null, '成功请求应清除在途期间写入的 lastError');
  assert.equal(detail.enabled, true);
});

test('并发公开失败：在第 3 次触发自动停用后，旧版本在途失败不得重复审计或写回状态', async (t) => {
  const ctx = await createPluginContext(t);
  const agg = await ctx.createAggregate({ ruleType: 'proxy' });
  await addFailing(ctx, 'zz-concurrent', agg.aggregateId);
  const firstBatch = await Promise.all([
    ctx.publicGet(`/rules/proxy/${agg.slug}`),
    ctx.publicGet(`/rules/proxy/${agg.slug}`),
  ]);
  assert.deepEqual(
    firstBatch.map((item) => item.statusCode),
    [200, 200],
  );
  assert.equal(ctx.audit('plugin.auto_disable').length, 0);
  const secondBatch = await Promise.all([
    ctx.publicGet(`/rules/proxy/${agg.slug}`),
    ctx.publicGet(`/rules/proxy/${agg.slug}`),
  ]);
  assert.deepEqual(
    secondBatch.map((item) => item.statusCode),
    [200, 200],
  );
  assert.equal(ctx.audit('plugin.auto_disable').length, 1);
  const rows = ctx.db
    .prepare('SELECT enabled, auto_disabled, last_error_category FROM plugins WHERE id = ?')
    .get('zz-concurrent') as {
    enabled: number;
    auto_disabled: number;
    last_error_category: string;
  };
  assert.equal(rows.enabled, 0);
  assert.equal(rows.auto_disabled, 1);
  assert.equal(rows.last_error_category, 'crash');
  const spawns = ctx.spawnCalls.length;
  await ctx.publicGet(`/rules/proxy/${agg.slug}`);
  assert.equal(ctx.spawnCalls.length, spawns);
});
