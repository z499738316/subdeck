/*
 * D-AC-06/08：2s 超时、64MiB 堆 + 256MiB RSS、4MiB 输入/输出边界（UTF-8）、
 * 非法返回/崩溃、并发池 4/2 与关闭清理；失败统一 fail-open 原 ETag/原头。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  createPluginContext,
  nextIp,
  parseJson,
  pluginsServiceOf,
  validPackage,
  type PluginContext,
} from './helpers/plugin-fixtures.ts';

async function install(ctx: PluginContext, id: string, source: string) {
  const result = await ctx.install(
    { ...validPackage(source, { id }), acknowledgeRisk: true },
    { remoteAddress: nextIp() },
  );
  assert.equal(result.statusCode, 201, result.payload);
}

async function bindAndEnable(ctx: PluginContext, id: string, aggregateId: number) {
  const bound = await ctx.bind(id, [aggregateId]);
  assert.equal(bound.statusCode, 200, bound.payload);
  const enabled = await ctx.enable(id, true);
  assert.equal(enabled.statusCode, 200, enabled.payload);
}

function dryRun(ctx: PluginContext, id: string, content = 'x') {
  return ctx.request('POST', `/api/v1/plugins/${id}/actions/test`, {
    body: { content },
    remoteAddress: nextIp(),
  });
}

function pluginTempRoots(ctx: PluginContext): string[] {
  const roots = new Set<string>();
  for (const call of ctx.spawnCalls) {
    const arg = call.args.find((item) => item.includes('/plugin/index.mjs'));
    if (!arg) continue;
    const pluginPath = arg.split('=').slice(1).join('=');
    roots.add(path.dirname(path.dirname(pluginPath)));
  }
  return [...roots];
}

function assertTempCleaned(ctx: PluginContext) {
  for (const root of pluginTempRoots(ctx)) {
    assert.equal(fs.existsSync(root), false, `临时目录残留：${root}`);
  }
}

async function waitFor(check: () => boolean, timeoutMs = 1200) {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor 超时');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test('超时：同步死循环与永不 resolve 的 Promise 在 2 秒内终止并回原文 200/原 ETag/HEAD', async (t) => {
  const ctx = await createPluginContext(t);
  const agg = await ctx.createAggregate({ ruleType: 'proxy' });
  const base = await ctx.publicGet(`/rules/proxy/${agg.slug}`);
  const loop = 'export default () => { while (true) {} };';
  await install(ctx, 'zz-loop', loop);
  await bindAndEnable(ctx, 'zz-loop', agg.aggregateId);
  const started = Date.now();
  const response = await ctx.publicGet(`/rules/proxy/${agg.slug}`);
  assert.ok(Date.now() - started < 4500, '单次超时应接近 2s（给足容差）');
  assert.equal(response.statusCode, 200);
  assert.equal(response.body, base.body);
  assert.equal(response.headers.etag, base.headers.etag);
  assert.equal(response.headers['content-length'], base.headers['content-length']);
  const head = await ctx.publicGet(`/rules/proxy/${agg.slug}`, { method: 'HEAD' });
  assert.equal(head.statusCode, 200);
  assert.equal(head.body, '');
  assert.equal(head.headers.etag, base.headers.etag);
  await waitFor(() => ctx.activePids.size === 0);
  assertTempCleaned(ctx);
  const asyncAgg = await ctx.createAggregate({ ruleType: 'proxy' });
  const never = 'export default () => new Promise(() => {});';
  await install(ctx, 'zz-never', never);
  await ctx.bind('zz-never', [asyncAgg.aggregateId]);
  await ctx.enable('zz-never', true);
  const dry = await dryRun(ctx, 'zz-never');
  assert.equal(dry.statusCode, 200);
  const data = parseJson(dry).data as { ok: boolean; errorCategory: string };
  assert.equal(data.ok, false);
  assert.equal(data.errorCategory, 'timeout');
});

test('内存与崩溃：堆炸弹/RSS 超限/非字符串/异常/process.exit 均安全类别并 fail-open 原文', async (t) => {
  const ctx = await createPluginContext(t);
  const agg = await ctx.createAggregate({ ruleType: 'proxy' });
  const base = await ctx.publicGet(`/rules/proxy/${agg.slug}`);
  const cases: Array<[string, string, string]> = [
    [
      'zz-heap',
      'export default () => { const a = []; while (true) { a.push(new Array(8000).fill("x")); } };',
      'crash',
    ],
    [
      'zz-rss',
      'export default async () => { const b = Buffer.allocUnsafe(300 * 1024 * 1024); b.fill(1); await new Promise((r) => setTimeout(r, 5000)); return b.length ? "x" : "y"; };',
      'crash',
    ],
    ['zz-throw', 'export default () => { throw new Error("SECRET-CANARY"); };', 'crash'],
    ['zz-reject', 'export default async () => { throw new Error("SECRET-CANARY"); };', 'crash'],
    ['zz-exit0', 'export default () => { process.exit(0); };', 'crash'],
    ['zz-exit1', 'export default () => { process.exit(1); };', 'crash'],
    ['zz-kill', 'export default () => { process.kill(process.pid, "SIGKILL"); };', 'crash'],
    ['zz-null', 'export default () => null;', 'invalid_output'],
    ['zz-num', 'export default () => 42;', 'invalid_output'],
    ['zz-arr', 'export default () => [];', 'invalid_output'],
    ['zz-obj', 'export default () => ({ ok: true });', 'invalid_output'],
    ['zz-buf', 'export default () => Buffer.from("x");', 'invalid_output'],
    ['zz-promise', 'export default () => Promise.resolve(1);', 'invalid_output'],
  ];
  for (const [id, source, category] of cases) {
    await install(ctx, id, source);
    const result = await dryRun(ctx, id);
    assert.equal(result.statusCode, 200, `${id}: ${result.payload}`);
    const data = parseJson(result).data as { ok: boolean; errorCategory: string; output?: string };
    assert.equal(data.ok, false, id);
    assert.equal(data.errorCategory, category, id);
    assert.equal(result.payload.includes('SECRET-CANARY'), false, id);
  }
  await install(ctx, 'zz-public-crash', cases[2][1]);
  await bindAndEnable(ctx, 'zz-public-crash', agg.aggregateId);
  const fallback = await ctx.publicGet(`/rules/proxy/${agg.slug}`);
  assert.equal(fallback.statusCode, 200);
  assert.equal(fallback.body, base.body);
  assert.equal(fallback.headers.etag, base.headers.etag);
  assert.equal(JSON.stringify(fallback.headers).includes('SECRET-CANARY'), false);
  await waitFor(() => ctx.activePids.size === 0);
  assertTempCleaned(ctx);
});

async function assertOutputBoundaries(ctx: PluginContext) {
  const exact = `export default () => "a".repeat(4 * 1024 * 1024);`;
  await install(ctx, 'zz-out-exact', exact);
  const ok = await dryRun(ctx, 'zz-out-exact');
  const okData = parseJson(ok).data as { ok: boolean; outputBytes: number; output: string };
  assert.equal(okData.ok, true);
  assert.equal(okData.outputBytes, 4 * 1024 * 1024);
  assert.equal(okData.output.length, 4 * 1024 * 1024);
  const multi = `export default () => "中".repeat(1398101) + "a";`;
  await install(ctx, 'zz-out-multi', multi);
  const multiData = parseJson(await dryRun(ctx, 'zz-out-multi')).data as {
    ok: boolean;
    outputBytes: number;
  };
  assert.equal(multiData.ok, true);
  assert.equal(multiData.outputBytes, 4 * 1024 * 1024);
  const overSource = `export default () => "中".repeat(1398101) + "aa";`;
  await install(ctx, 'zz-out-over', overSource);
  const overData = parseJson(await dryRun(ctx, 'zz-out-over')).data as {
    ok: boolean;
    errorCategory: string;
  };
  assert.equal(overData.ok, false);
  assert.equal(overData.errorCategory, 'output_too_large');
}

test('4 MiB 输出/输入 UTF-8 字节边界与 input_too_large 不 spawn、计入熔断', async (t) => {
  const ctx = await createPluginContext(t);
  await assertOutputBoundaries(ctx);
  const agg = await ctx.createAggregate({ ruleType: 'proxy' });
  const base = await ctx.publicGet(`/rules/proxy/${agg.slug}`);
  await install(ctx, 'zz-in', 'export default (i) => i.content;');
  await bindAndEnable(ctx, 'zz-in', agg.aggregateId);
  const service = pluginsServiceOf(ctx);
  const exactInput = 'x'.repeat(4 * 1024 * 1024);
  const pass = await service.applyRulesTransform(agg.aggregateId, {
    content: exactInput,
    contentType: 'text/plain',
    ruleType: 'proxy',
    format: 'proxy-list',
  });
  assert.equal(pass, exactInput);
  const spawnBefore = ctx.spawnCalls.length;
  for (let index = 0; index < 3; index += 1) {
    const skipped = await service.applyRulesTransform(agg.aggregateId, {
      content: `${exactInput}y`,
      contentType: 'text/plain',
      ruleType: 'proxy',
      format: 'proxy-list',
    });
    assert.equal(skipped, null);
  }
  assert.equal(ctx.spawnCalls.length, spawnBefore, '输入超限不启动子进程');
  const detail = parseJson(await ctx.request('GET', '/api/v1/plugins/zz-in')).data as {
    enabled: boolean;
    autoDisabled: boolean;
    lastError: { category: string };
  };
  assert.equal(detail.enabled, false);
  assert.equal(detail.autoDisabled, true);
  assert.equal(detail.lastError.category, 'input_too_large');
  const audit = ctx.audit('plugin.auto_disable');
  assert.equal(audit.length, 1);
  assert.deepEqual(audit[0].detail, {
    id: 'zz-in',
    version: '1.0.0',
    errorCategory: 'input_too_large',
    failures: 3,
  });
  const fallback = await ctx.publicGet(`/rules/proxy/${agg.slug}`);
  assert.equal(fallback.body, base.body);
  assert.equal(fallback.headers.etag, base.headers.etag);
});

test('并发池：单插件最多 2、全局最多 4，超出立即 busy 回原文且不计数不熔断', async (t) => {
  const ctx = await createPluginContext(t);
  const slow = `export default async (i) => { await new Promise((r) => setTimeout(r, 350)); return i.content + "!"; };`;
  const agg = await ctx.createAggregate({ ruleType: 'proxy' });
  const base = (await ctx.publicGet(`/rules/proxy/${agg.slug}`)).body;
  await install(ctx, 'zz-pool', slow);
  await bindAndEnable(ctx, 'zz-pool', agg.aggregateId);
  const spawnBefore = ctx.spawnCalls.length;
  const started = Date.now();
  const results = await Promise.all(
    Array.from({ length: 5 }, () => ctx.publicGet(`/rules/proxy/${agg.slug}`)),
  );
  assert.ok(Date.now() - started < 2500);
  assert.equal(ctx.spawnCalls.length - spawnBefore, 2, '单插件并发最多 2');
  assert.equal(results.filter((item) => item.body === `${base}!`).length, 2);
  assert.equal(results.filter((item) => item.body === base).length, 3);
  const detail = parseJson(await ctx.request('GET', '/api/v1/plugins/zz-pool')).data as {
    enabled: boolean;
    lastError: unknown;
  };
  assert.equal(detail.enabled, true);
  assert.equal(detail.lastError, null);
  assert.equal(ctx.audit('plugin.auto_disable').length, 0);
});

test('并发池：跨插件全局最多 4，第 5/6 个请求立即回原文 200', async (t) => {
  const ctx = await createPluginContext(t);
  const slow = `export default async (i) => { await new Promise((r) => setTimeout(r, 400)); return i.content + "!"; };`;
  const aggs = [];
  const originals: string[] = [];
  const ids = ['zz-g1', 'zz-g2', 'zz-g3'];
  for (let index = 0; index < ids.length; index += 1) {
    const agg = await ctx.createAggregate({ ruleType: 'proxy' });
    aggs.push(agg);
    originals.push((await ctx.publicGet(`/rules/proxy/${agg.slug}`)).body);
  }
  for (let index = 0; index < aggs.length; index += 1) {
    await install(ctx, ids[index], slow);
    await bindAndEnable(ctx, ids[index], aggs[index].aggregateId);
  }
  const spawnBefore = ctx.spawnCalls.length;
  const requests = aggs.flatMap((agg) => [
    ctx.publicGet(`/rules/proxy/${agg.slug}`),
    ctx.publicGet(`/rules/proxy/${agg.slug}`),
  ]);
  const started = Date.now();
  const results = await Promise.all(requests);
  assert.ok(Date.now() - started < 2500);
  assert.equal(ctx.spawnCalls.length - spawnBefore, 4, '全局并发最多 4');
  assert.deepEqual(
    results.map((item) => item.statusCode),
    [200, 200, 200, 200, 200, 200],
  );
  for (let index = 0; index < results.length; index += 1) {
    const base = originals[Math.floor(index / 2)];
    assert.ok([base, `${base}!`].includes(results[index].body));
  }
  assert.equal(ctx.audit('plugin.auto_disable').length, 0);
});

test('关闭清理：在途慢插件被终止、无孤儿 PID 与临时目录残留', async (t) => {
  const ctx = await createPluginContext(t);
  const agg = await ctx.createAggregate({ ruleType: 'proxy' });
  const slow = `export default async (i) => { await new Promise((r) => setTimeout(r, 1200)); return i.content + "!"; };`;
  await install(ctx, 'zz-close', slow);
  await bindAndEnable(ctx, 'zz-close', agg.aggregateId);
  const before = ctx.spawnCalls.length;
  const pending = ctx.publicGet(`/rules/proxy/${agg.slug}`).catch(() => null);
  await waitFor(() => ctx.spawnCalls.length > before);
  assert.equal(ctx.activePids.size, 1);
  const pids = [...ctx.allPids];
  const roots = pluginTempRoots(ctx);
  await ctx.app.close?.();
  await waitFor(() => ctx.activePids.size === 0, 1500);
  await pending;
  for (const pid of pids) {
    assert.throws(() => process.kill(pid, 0));
  }
  for (const root of roots) assert.equal(fs.existsSync(root), false, root);
});

test('关闭时 dispose 强杀在途执行不计公开失败、不推进熔断、不写 lastError（B2）', async (t) => {
  const ctx = await createPluginContext(t);
  const failAgg = await ctx.createAggregate({
    ruleType: 'proxy',
    content: 'DOMAIN,FAILMARK.example,PROXY\n',
  });
  const slowAgg = await ctx.createAggregate({ ruleType: 'proxy' });
  const source =
    'export default async (i) => { if (i.content.includes("FAILMARK")) throw new Error("x"); await new Promise((r) => setTimeout(r, 1500)); return i.content; };';
  await install(ctx, 'zz-close-b2', source);
  await bindAndEnable(ctx, 'zz-close-b2', failAgg.aggregateId);
  const bound = await ctx.bind('zz-close-b2', [failAgg.aggregateId, slowAgg.aggregateId]);
  assert.equal(bound.statusCode, 200, bound.payload);
  for (let index = 0; index < 2; index += 1) {
    const response = await ctx.publicGet(`/rules/proxy/${failAgg.slug}`);
    assert.equal(response.statusCode, 200);
  }
  type PluginStateRow = {
    enabled: number;
    auto_disabled: number;
    last_error_category: string | null;
    last_error_at: string | null;
    revision: number;
  };
  const stateOf = () =>
    ctx.db
      .prepare(
        'SELECT enabled, auto_disabled, last_error_category, last_error_at, revision FROM plugins WHERE id = ?',
      )
      .get('zz-close-b2') as PluginStateRow;
  const before = stateOf();
  assert.equal(before.enabled, 1);
  assert.equal(before.auto_disabled, 0);
  assert.equal(before.last_error_category, 'crash');
  const service = pluginsServiceOf(ctx);
  const spawnBefore = ctx.spawnCalls.length;
  const pending = service.applyRulesTransform(slowAgg.aggregateId, {
    content: 'DOMAIN,slow.example,PROXY\n',
    contentType: 'text/plain',
    ruleType: 'proxy',
    format: 'proxy-list',
  });
  await waitFor(() => ctx.spawnCalls.length > spawnBefore);
  await ctx.app.close?.();
  const result = await pending;
  assert.equal(result, null, '关闭强杀 fail-open 原文');
  const after = stateOf();
  assert.equal(after.enabled, before.enabled);
  assert.equal(after.auto_disabled, before.auto_disabled);
  assert.equal(after.last_error_category, before.last_error_category);
  assert.equal(after.last_error_at, before.last_error_at);
  assert.equal(after.revision, before.revision);
  assert.equal(ctx.audit('plugin.auto_disable').length, 0);
  await waitFor(() => ctx.activePids.size === 0);
  assertTempCleaned(ctx);
});

test('公开输出过大 fail-open 原文与原 ETag，不新增错误头', async (t) => {
  const ctx = await createPluginContext(t);
  const agg = await ctx.createAggregate({ ruleType: 'proxy' });
  const base = await ctx.publicGet(`/rules/proxy/${agg.slug}`);
  await install(ctx, 'zz-public-big', 'export default () => "a".repeat(4 * 1024 * 1024 + 1);');
  await bindAndEnable(ctx, 'zz-public-big', agg.aggregateId);
  const response = await ctx.publicGet(`/rules/proxy/${agg.slug}`);
  assert.equal(response.statusCode, 200);
  assert.equal(response.body, base.body);
  assert.equal(response.headers.etag, base.headers.etag);
  assert.equal(response.headers['content-length'], base.headers['content-length']);
  assert.equal(response.headers['x-subdeck-mode'], base.headers['x-subdeck-mode']);
  const detail = parseJson(await ctx.request('GET', '/api/v1/plugins/zz-public-big')).data as {
    enabled: boolean;
    lastError: { category: string };
  };
  assert.equal(detail.enabled, true);
  assert.equal(detail.lastError.category, 'output_too_large');
  await waitFor(() => ctx.activePids.size === 0);
  assertTempCleaned(ctx);
});
