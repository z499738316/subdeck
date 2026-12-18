/*
 * D-AC-03：绑定/启停/更新/卸载/级联/重启/在途竞态与并发一致性。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  createPluginContext,
  nextIp,
  parseJson,
  validPackage,
  type PluginContext,
} from './helpers/plugin-fixtures.ts';

function pluginRow(ctx: PluginContext, id: string) {
  return ctx.db.prepare('SELECT * FROM plugins WHERE id = ?').get(id) as
    Record<string, unknown> | undefined;
}

function bindingRows(ctx: PluginContext, id: string) {
  return ctx.db
    .prepare(
      'SELECT aggregate_id FROM plugin_aggregate_bindings WHERE plugin_id = ? ORDER BY aggregate_id',
    )
    .all(id);
}

function createNonRuleAggregate(ctx: PluginContext) {
  const slug = `zz-nonrule-${Date.now()}`;
  const now = new Date().toISOString();
  ctx.db
    .prepare(
      `INSERT INTO aggregates (slug, name, kind, collection, rule_ids, rule_policies, options, config,
        enabled, hidden, revision, created_at, updated_at)
       VALUES (?, '非规则聚合', 'file', '', '[]', '{}', '{}', '{}', 1, 0, 1, ?, ?)`,
    )
    .run(slug, now, now);
  const row = ctx.db.prepare('SELECT id FROM aggregates WHERE slug = ?').get(slug) as {
    id: number;
  };
  return row.id;
}

async function simplePlugin(ctx: PluginContext, id: string, suffix = '!') {
  const result = await ctx.install(
    {
      ...validPackage(`export default (i) => i.content + ${JSON.stringify(suffix)};`, { id }),
      acknowledgeRisk: true,
    },
    { remoteAddress: nextIp() },
  );
  assert.equal(result.statusCode, 201, result.payload);
}

async function waitFor(check: () => boolean, timeoutMs = 2000) {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor 超时');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test('绑定：升序/idempotent 审计/未知/非规则/重复/超 100/冲突/404 原子不落库', async (t) => {
  const ctx = await createPluginContext(t);
  const a = await ctx.createAggregate({ ruleType: 'proxy' });
  const b = await ctx.createAggregate({ ruleType: 'replace' });
  const nonRule = createNonRuleAggregate(ctx);
  await simplePlugin(ctx, 'zz-a');
  await simplePlugin(ctx, 'zz-b');
  const initial = await ctx.bind('zz-a', [b.aggregateId, a.aggregateId]);
  assert.equal(initial.statusCode, 200, initial.payload);
  const detail = parseJson(initial).data as {
    bindings: Array<Record<string, unknown>>;
    boundCount: number;
  };
  assert.equal(detail.boundCount, 2);
  assert.deepEqual(
    detail.bindings.map((item) => item.aggregateId),
    [a.aggregateId, b.aggregateId],
  );
  assert.equal(detail.bindings[0].ruleType, 'proxy');
  assert.equal(detail.bindings[1].ruleType, 'replace');
  assert.equal(ctx.audit('plugin.bindings_update').length, 1);
  const repeat = await ctx.bind('zz-a', [a.aggregateId, b.aggregateId]);
  assert.equal(repeat.statusCode, 200);
  assert.equal(ctx.audit('plugin.bindings_update').length, 1);
  const cases: Array<[string, unknown, string]> = [
    ['zz-missing', { aggregateIds: [a.aggregateId] }, '404'],
    ['zz-a', { aggregateIds: [999999] }, '422'],
    ['zz-a', { aggregateIds: [nonRule] }, '422'],
    ['zz-a', { aggregateIds: [a.aggregateId, a.aggregateId] }, '422'],
    ['zz-a', { aggregateIds: Array.from({ length: 101 }, (_, index) => index + 1) }, '422'],
    ['zz-a', { aggregateIds: ['1'] }, '422'],
    ['zz-a', { aggregateIds: [1], extra: true }, '422'],
  ];
  for (const [id, body, status] of cases) {
    const result = await ctx.request('PUT', `/api/v1/plugins/${id}/bindings`, {
      body,
      remoteAddress: nextIp(),
    });
    assert.equal(result.statusCode, Number(status), `${id}: ${result.payload}`);
  }
  assert.deepEqual(
    bindingRows(ctx, 'zz-a').map((row) => row.aggregate_id),
    [a.aggregateId, b.aggregateId],
  );
  const conflict = await ctx.bind('zz-b', [a.aggregateId]);
  assert.equal(conflict.statusCode, 409);
  assert.equal((parseJson(conflict).error as { code: string }).code, 'plugin_aggregate_conflict');
  assert.equal(bindingRows(ctx, 'zz-b').length, 0);
  const cleared = await ctx.bind('zz-a', []);
  assert.equal(cleared.statusCode, 200);
  assert.equal((parseJson(cleared).data as { boundCount: number }).boundCount, 0);
});

test('启用/停用：风险确认、无绑定 409、幂等/审计、立即生效与绑定清空保持启用', async (t) => {
  const ctx = await createPluginContext(t);
  const agg = await ctx.createAggregate({ ruleType: 'proxy' });
  const baseResult = await ctx.publicGet(`/rules/proxy/${agg.slug}`);
  const base = baseResult.body;
  await simplePlugin(ctx, 'zz-toggle');
  const noAck = await ctx.request('POST', '/api/v1/plugins/zz-toggle/actions/enable', {
    body: {},
    remoteAddress: nextIp(),
  });
  assert.equal(noAck.statusCode, 422);
  assert.equal(
    (parseJson(noAck).error as { fieldErrors: Array<{ path: string }> }).fieldErrors[0].path,
    'body.acknowledgeRisk',
  );
  const falseAck = await ctx.request('POST', '/api/v1/plugins/zz-toggle/actions/enable', {
    body: { acknowledgeRisk: false },
    remoteAddress: nextIp(),
  });
  assert.equal(falseAck.statusCode, 422);
  const noBindings = await ctx.enable('zz-toggle', true);
  assert.equal(noBindings.statusCode, 409);
  assert.equal((parseJson(noBindings).error as { code: string }).code, 'plugin_no_bindings');
  await ctx.bind('zz-toggle', [agg.aggregateId]);
  const enabled = await ctx.enable('zz-toggle', true);
  assert.equal(enabled.statusCode, 200, enabled.payload);
  assert.equal((parseJson(enabled).data as { enabled: boolean }).enabled, true);
  assert.equal(ctx.audit('plugin.enable').length, 1);
  assert.deepEqual(ctx.audit('plugin.enable')[0].detail, {
    id: 'zz-toggle',
    version: '1.0.0',
    bindings: 1,
  });
  const again = await ctx.enable('zz-toggle', true);
  assert.equal(again.statusCode, 200);
  assert.equal(ctx.audit('plugin.enable').length, 1);
  const transformed = await ctx.publicGet(`/rules/proxy/${agg.slug}`);
  assert.equal(transformed.body, `${base}!`);
  assert.notEqual(transformed.headers.etag, baseResult.headers.etag);
  await ctx.bind('zz-toggle', []);
  const cleared = await ctx.publicGet(`/rules/proxy/${agg.slug}`);
  assert.equal(cleared.body, base);
  assert.equal(
    (parseJson(await ctx.request('GET', '/api/v1/plugins/zz-toggle')).data as { enabled: boolean })
      .enabled,
    true,
  );
  const disabled = await ctx.request('POST', '/api/v1/plugins/zz-toggle/actions/disable', {
    remoteAddress: nextIp(),
  });
  assert.equal(disabled.statusCode, 200, disabled.payload);
  assert.equal(ctx.audit('plugin.disable').length, 1);
  assert.deepEqual(ctx.audit('plugin.disable')[0].detail, { id: 'zz-toggle', version: '1.0.0' });
  const disabledAgain = await ctx.disable('zz-toggle');
  assert.equal(disabledAgain.statusCode, 200);
  assert.equal(ctx.audit('plugin.disable').length, 1);
});

test('卸载 204 删除插件与绑定、未知 404、聚合删除级联绑定且插件保持启用状态', async (t) => {
  const ctx = await createPluginContext(t);
  const agg = await ctx.createAggregate({ ruleType: 'proxy' });
  const other = await ctx.createAggregate({ ruleType: 'proxy' });
  await simplePlugin(ctx, 'zz-uninstall');
  await simplePlugin(ctx, 'zz-clear');
  await ctx.bind('zz-uninstall', [agg.aggregateId, other.aggregateId]);
  await ctx.enable('zz-uninstall', true);
  const removed = await ctx.request('DELETE', '/api/v1/plugins/zz-uninstall', {
    remoteAddress: nextIp(),
  });
  assert.equal(removed.statusCode, 204);
  assert.equal(removed.headers['cache-control'], 'no-store');
  assert.equal(pluginRow(ctx, 'zz-uninstall'), undefined);
  assert.equal(bindingRows(ctx, 'zz-uninstall').length, 0);
  assert.deepEqual(ctx.audit('plugin.uninstall')[0].detail, {
    id: 'zz-uninstall',
    version: '1.0.0',
  });
  assert.equal((await ctx.request('DELETE', '/api/v1/plugins/zz-uninstall')).statusCode, 404);
  assert.equal((await ctx.request('GET', '/api/v1/plugins/zz-uninstall')).statusCode, 404);
  assert.equal(
    (
      await ctx.request('PUT', '/api/v1/plugins/zz-missing/bindings', {
        body: { aggregateIds: [] },
      })
    ).statusCode,
    404,
  );
  await ctx.bind('zz-clear', [agg.aggregateId]);
  await ctx.enable('zz-clear', true);
  ctx.db.prepare('DELETE FROM aggregates WHERE id = ?').run(agg.aggregateId);
  const detail = parseJson(await ctx.request('GET', '/api/v1/plugins/zz-clear')).data as {
    enabled: boolean;
    boundCount: number;
    bindings: unknown[];
  };
  assert.equal(detail.enabled, true);
  assert.equal(detail.boundCount, 0);
  assert.deepEqual(detail.bindings, []);
  assert.equal(ctx.db.prepare('PRAGMA foreign_key_check').all().length, 0);
});

test('在途请求跨卸载：最迟在超时内结束、不写回已删除状态、无残留进程/临时目录', async (t) => {
  const ctx = await createPluginContext(t);
  const agg = await ctx.createAggregate({ ruleType: 'proxy' });
  const base = (await ctx.publicGet(`/rules/proxy/${agg.slug}`)).body;
  const slowSource = `export default async (i) => { await new Promise((r) => setTimeout(r, 350)); return i.content + "!"; };`;
  await ctx.install(
    { ...validPackage(slowSource, { id: 'zz-slow' }), acknowledgeRisk: true },
    { remoteAddress: nextIp() },
  );
  await ctx.bind('zz-slow', [agg.aggregateId]);
  await ctx.enable('zz-slow', true);
  const before = ctx.spawnCalls.length;
  const pending = ctx.publicGet(`/rules/proxy/${agg.slug}`);
  await waitFor(() => ctx.spawnCalls.length > before);
  const removed = await ctx.request('DELETE', '/api/v1/plugins/zz-slow', {
    remoteAddress: nextIp(),
  });
  assert.equal(removed.statusCode, 204);
  const response = await pending;
  assert.equal(response.statusCode, 200);
  assert.ok([base, `${base}!`].includes(response.body));
  assert.equal(pluginRow(ctx, 'zz-slow'), undefined);
  assert.equal(bindingRows(ctx, 'zz-slow').length, 0);
  assert.equal(ctx.audit('plugin.auto_disable').length, 0);
  await waitFor(() => ctx.activePids.size === 0);
  for (const call of ctx.spawnCalls) {
    const arg = call.args.find((item) => item.includes('/plugin/index.mjs'));
    if (!arg) continue;
    const pluginPath = arg.split('=').slice(1).join('=');
    assert.equal(fs.existsSync(pluginPath), false, pluginPath);
    assert.equal(fs.existsSync(path.dirname(path.dirname(pluginPath))), false);
  }
});

test('重启恢复：插件/绑定/启用/自动停用/最近错误保留，启动不 spawn，窗口清零', async (t) => {
  const ctx = await createPluginContext(t);
  const good = await ctx.createAggregate({ ruleType: 'proxy' });
  const bad = await ctx.createAggregate({ ruleType: 'proxy' });
  await simplePlugin(ctx, 'zz-good', '!');
  await ctx.bind('zz-good', [good.aggregateId]);
  await ctx.enable('zz-good', true);
  const failing = 'export default () => { throw new Error("boom"); };';
  await ctx.install(
    { ...validPackage(failing, { id: 'zz-bad' }), acknowledgeRisk: true },
    { remoteAddress: nextIp() },
  );
  await ctx.bind('zz-bad', [bad.aggregateId]);
  await ctx.enable('zz-bad', true);
  for (let index = 0; index < 3; index += 1) await ctx.publicGet(`/rules/proxy/${bad.slug}`);
  const badDetail = parseJson(await ctx.request('GET', '/api/v1/plugins/zz-bad')).data as {
    enabled: boolean;
    autoDisabled: boolean;
    lastError: { category: string; at: string };
  };
  assert.equal(badDetail.enabled, false);
  assert.equal(badDetail.autoDisabled, true);
  assert.equal(badDetail.lastError.category, 'crash');
  const spawnBeforeRestart = ctx.spawnCalls.length;
  await ctx.restart();
  assert.equal(ctx.spawnCalls.length, spawnBeforeRestart, '重启本身不启动插件进程');
  const afterGood = parseJson(await ctx.request('GET', '/api/v1/plugins/zz-good')).data as {
    enabled: boolean;
    boundCount: number;
  };
  assert.equal(afterGood.enabled, true);
  assert.equal(afterGood.boundCount, 1);
  const afterBad = parseJson(await ctx.request('GET', '/api/v1/plugins/zz-bad')).data as {
    enabled: boolean;
    autoDisabled: boolean;
    lastError: { category: string };
  };
  assert.equal(afterBad.enabled, false);
  assert.equal(afterBad.autoDisabled, true);
  assert.equal(afterBad.lastError.category, 'crash');
  const spawnBeforeRequest = ctx.spawnCalls.length;
  await ctx.publicGet(`/rules/proxy/${bad.slug}`);
  assert.equal(ctx.spawnCalls.length, spawnBeforeRequest, '自动停用重启后不执行插件');
  const goodResponse = await ctx.publicGet(`/rules/proxy/${good.slug}`);
  assert.ok(goodResponse.body.endsWith('!'));
  assert.equal(ctx.spawnCalls.length, spawnBeforeRequest + 1);
});

test('并发公开读取与更新：响应只含完整原文或完整某版本输出，无 5xx 与半新半旧', async (t) => {
  const ctx = await createPluginContext(t);
  const agg = await ctx.createAggregate({ ruleType: 'proxy' });
  const base = (await ctx.publicGet(`/rules/proxy/${agg.slug}`)).body;
  const slowV1 = `export default async (i) => { await new Promise((r) => setTimeout(r, 80)); return i.content + "!v1"; };`;
  await ctx.install(
    { ...validPackage(slowV1, { id: 'zz-conc' }), acknowledgeRisk: true },
    { remoteAddress: nextIp() },
  );
  await ctx.bind('zz-conc', [agg.aggregateId]);
  await ctx.enable('zz-conc', true);
  const reads = Array.from({ length: 6 }, () => ctx.publicGet(`/rules/proxy/${agg.slug}`));
  await new Promise((resolve) => setTimeout(resolve, 30));
  const updated = await ctx.request('PUT', '/api/v1/plugins/zz-conc', {
    body: {
      manifest: {
        id: 'zz-conc',
        name: '测试插件',
        version: '2.0.0',
        apiVersion: 1,
        entry: 'index.mjs',
        description: '测试用插件',
        hook: 'rules.output.transform',
      },
      source: `export default async (i) => { await new Promise((r) => setTimeout(r, 80)); return i.content + "!v2"; };`,
      acknowledgeRisk: true,
    },
    remoteAddress: nextIp(),
  });
  assert.equal(updated.statusCode, 200, updated.payload);
  const results = await Promise.all(reads);
  const allowed = new Set([base, `${base}!v1`, `${base}!v2`]);
  for (const result of results) {
    assert.equal(result.statusCode, 200);
    assert.ok(allowed.has(result.body), `unexpected body: ${result.body}`);
  }
  const detail = parseJson(await ctx.request('GET', '/api/v1/plugins/zz-conc')).data as {
    enabled: boolean;
    boundCount: number;
  };
  assert.equal(detail.enabled, false);
  assert.equal(detail.boundCount, 1);
  const after = await ctx.publicGet(`/rules/proxy/${agg.slug}`);
  assert.equal(after.body, base);
});
