/*
 * D-AC-10：试运行请求组合与规则类型推导、大小/枚举/422/413/415/429/404 契约、
 * 失败类别、输出 4 MiB、无状态副作用与 plugin.test 审计脱敏。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createPluginContext,
  nextIp,
  parseJson,
  probeSource,
  validPackage,
  type PluginContext,
} from './helpers/plugin-fixtures.ts';

async function installDisabled(ctx: PluginContext, id: string, source: string) {
  const result = await ctx.install(
    { ...validPackage(source, { id }), acknowledgeRisk: true },
    { remoteAddress: nextIp() },
  );
  assert.equal(result.statusCode, 201, result.payload);
}

function dryRun(ctx: PluginContext, id: string, body: unknown, remoteAddress = nextIp()) {
  return ctx.request('POST', `/api/v1/plugins/${id}/actions/test`, {
    body,
    remoteAddress,
  });
}

function errorCode(result: { payload: string }) {
  const body = JSON.parse(result.payload) as { error?: { code?: string } };
  return body.error?.code;
}

function fieldPaths(result: { payload: string }) {
  const body = JSON.parse(result.payload) as {
    error?: { fieldErrors?: Array<{ path: string }> };
  };
  return (body.error?.fieldErrors || []).map((item) => item.path);
}

const DRY_RUN_CASES: Array<{
  body: { content: string; contentType?: string; format?: string };
  expected: { contentType: string; ruleType: string; format: string };
}> = [
  {
    body: { content: 'alpha' },
    expected: { contentType: 'text/plain', ruleType: 'proxy', format: 'proxy-list' },
  },
  {
    body: { content: 'alpha', format: 'proxy-list', contentType: 'text/yaml' },
    expected: { contentType: 'text/yaml', ruleType: 'proxy', format: 'proxy-list' },
  },
  {
    body: { content: 'alpha', format: 'proxy-sing-box' },
    expected: { contentType: 'application/json', ruleType: 'proxy', format: 'proxy-sing-box' },
  },
  {
    body: { content: 'alpha', format: 'proxy-sing-box', contentType: 'application/json' },
    expected: { contentType: 'application/json', ruleType: 'proxy', format: 'proxy-sing-box' },
  },
  {
    body: { content: 'alpha', format: 'proxy-adguard' },
    expected: { contentType: 'text/plain', ruleType: 'proxy', format: 'proxy-adguard' },
  },
  {
    body: { content: 'alpha', format: 'replacerule-legado' },
    expected: {
      contentType: 'application/json',
      ruleType: 'replacerule',
      format: 'replacerule-legado',
    },
  },
  {
    body: { content: 'alpha', format: 'tocrule-legado' },
    expected: { contentType: 'application/json', ruleType: 'tocrule', format: 'tocrule-legado' },
  },
];

test('组合与推导：默认与五种格式、4 键输入、固定安全响应字段且不回传 ruleType', async (t) => {
  const ctx = await createPluginContext(t);
  await installDisabled(ctx, 'zz-dry', probeSource());
  const cases = DRY_RUN_CASES;
  for (const item of cases) {
    const response = await dryRun(ctx, 'zz-dry', item.body);
    assert.equal(response.statusCode, 200, response.payload);
    const data = parseJson(response).data as Record<string, unknown>;
    assert.deepEqual(Object.keys(data).sort(), [
      'durationMs',
      'inputBytes',
      'ok',
      'output',
      'outputBytes',
    ]);
    assert.equal(data.ok, true);
    assert.equal(data.inputBytes, Buffer.byteLength(String(item.body.content), 'utf8'));
    assert.equal(data.outputBytes, Buffer.byteLength(String(data.output), 'utf8'));
    assert.equal(typeof data.durationMs, 'number');
    const echoed = JSON.parse(String(data.output)) as Record<string, unknown>;
    assert.deepEqual(echoed.keys, ['content', 'contentType', 'format', 'ruleType']);
    assert.equal(echoed.contentType, item.expected.contentType);
    assert.equal(echoed.ruleType, item.expected.ruleType);
    assert.equal(echoed.format, item.expected.format);
    assert.equal(echoed.content, item.body.content);
  }
  const empty = await dryRun(ctx, 'zz-dry', { content: '' });
  assert.equal(empty.statusCode, 200);
  assert.equal((parseJson(empty).data as { ok: boolean }).ok, true);
});

test('校验：422 精确 fieldErrors、content 256 KiB 413、请求体 1 MiB 413/415/404', async (t) => {
  const ctx = await createPluginContext(t);
  await installDisabled(ctx, 'zz-valid', 'export default (i) => i.content;');
  const badCases: Array<[Record<string, unknown>, string]> = [
    [{}, 'body.content'],
    [{ content: 123 }, 'body.content'],
    [{ content: 'x', format: 'bad' }, 'body.format'],
    [{ content: 'x', contentType: 'text/html' }, 'body.contentType'],
    [{ content: 'x', format: 'proxy-sing-box', contentType: 'text/plain' }, 'body.contentType'],
    [{ content: 'x', format: 'replacerule-legado', contentType: 'text/yaml' }, 'body.contentType'],
    [{ content: 'x', ruleType: 'proxy' }, 'body.ruleType'],
    [{ content: 'x', extra: 1 }, 'body.extra'],
  ];
  for (const [body, path] of badCases) {
    const result = await dryRun(ctx, 'zz-valid', body);
    assert.equal(result.statusCode, 422, `${JSON.stringify(body)}: ${result.payload}`);
    assert.equal(errorCode(result), 'validation_failed');
    assert.ok(
      fieldPaths(result).includes(path),
      `${JSON.stringify(body)} => ${fieldPaths(result)}`,
    );
  }
  const exactContent = `${'中'.repeat(87381)}a`;
  assert.equal(Buffer.byteLength(exactContent, 'utf8'), 262144);
  const exact = await dryRun(ctx, 'zz-valid', { content: exactContent });
  assert.equal(exact.statusCode, 200, exact.payload);
  const over = await dryRun(ctx, 'zz-valid', { content: `${exactContent}中` });
  assert.equal(over.statusCode, 413);
  assert.equal(errorCode(over), 'payload_too_large');
  const hugeBody = await ctx.request('POST', '/api/v1/plugins/zz-valid/actions/test', {
    rawPayload: JSON.stringify({ content: 'x'.repeat(1100000) }),
    headers: { 'content-type': 'application/json' },
    remoteAddress: nextIp(),
  });
  assert.equal(hugeBody.statusCode, 413);
  const nonJson = await ctx.request('POST', '/api/v1/plugins/zz-valid/actions/test', {
    rawPayload: 'content=x',
    headers: { 'content-type': 'text/plain' },
    remoteAddress: nextIp(),
  });
  assert.equal(nonJson.statusCode, 415);
  const missing = await dryRun(ctx, 'zz-missing', { content: 'x' });
  assert.equal(missing.statusCode, 404);
  assert.equal(errorCode(missing), 'plugin_not_found');
  const wildcard = await ctx.request('POST', '/api/v1/plugins/zz-valid/actions/test', {
    rawPayload: JSON.stringify({ content: 'x' }),
    headers: { 'content-type': 'text/plain' },
    remoteAddress: nextIp(),
  });
  assert.equal(wildcard.statusCode, 415);
});

test('失败类别与输出上限/超时：ok:false 固定字段、无异常文本、成功/失败均审计 plugin.test', async (t) => {
  const ctx = await createPluginContext(t);
  const cases: Array<[string, string, string]> = [
    ['zz-crash', 'export default () => { throw new Error("SECRET-CANARY"); };', 'crash'],
    ['zz-invalid', 'export default () => ({ bad: true });', 'invalid_output'],
    ['zz-lone', 'export default () => "\\uD800";', 'invalid_output'],
    ['zz-big', 'export default () => "a".repeat(4 * 1024 * 1024 + 1);', 'output_too_large'],
  ];
  for (const [id, source, category] of cases) {
    await installDisabled(ctx, id, source);
    const result = await dryRun(ctx, id, { content: 'x' });
    assert.equal(result.statusCode, 200, `${id}: ${result.payload}`);
    assert.equal(result.headers['cache-control'], 'no-store');
    const data = parseJson(result).data as Record<string, unknown>;
    assert.deepEqual(Object.keys(data).sort(), ['durationMs', 'errorCategory', 'inputBytes', 'ok']);
    assert.equal(data.ok, false);
    assert.equal(data.errorCategory, category, id);
    assert.equal(result.payload.includes('SECRET-CANARY'), false);
    assert.equal(result.payload.includes('bad'), false);
    const audits = ctx.audit('plugin.test').filter((row) => row.target_name === id);
    assert.equal(audits.length, 1);
    assert.deepEqual(audits[0].detail, {
      id,
      version: '1.0.0',
      ok: false,
      errorCategory: category,
    });
  }
  await installDisabled(ctx, 'zz-timeout', 'export default () => { while (true) {} };');
  const timeout = await dryRun(ctx, 'zz-timeout', { content: 'x' });
  assert.equal(timeout.statusCode, 200);
  assert.equal((parseJson(timeout).data as { errorCategory: string }).errorCategory, 'timeout');
  await installDisabled(ctx, 'zz-ok', 'export default (i) => i.content + "!";');
  const ok = await dryRun(ctx, 'zz-ok', { content: 'hi' });
  assert.equal(ok.statusCode, 200);
  const data = parseJson(ok).data as { output: string; ok: boolean };
  assert.equal(data.ok, true);
  assert.equal(data.output, 'hi!');
  const audit = ctx.audit('plugin.test').find((row) => row.target_name === 'zz-ok');
  assert.deepEqual(audit?.detail, { id: 'zz-ok', version: '1.0.0', ok: true });
});

test('副作用隔离：失败试运行不改状态/计数/最近错误/自动停用/公开输出，审计与日志不含正文', async (t) => {
  const ctx = await createPluginContext(t);
  const agg = await ctx.createAggregate({ ruleType: 'proxy' });
  const base = await ctx.publicGet(`/rules/proxy/${agg.slug}`);
  await ctx.install(
    {
      ...validPackage('export default (i) => i.content;', { id: 'zz-state' }),
      acknowledgeRisk: true,
    },
    { remoteAddress: nextIp() },
  );
  await ctx.bind('zz-state', [agg.aggregateId]);
  await ctx.enable('zz-state', true);
  const before = parseJson(await ctx.request('GET', '/api/v1/plugins/zz-state')).data as Record<
    string,
    unknown
  >;
  await ctx.install(
    {
      ...validPackage('export default () => { throw new Error("x"); };', { id: 'zz-faildry' }),
      acknowledgeRisk: true,
    },
    { remoteAddress: nextIp() },
  );
  const beforeFail = parseJson(await ctx.request('GET', '/api/v1/plugins/zz-faildry'))
    .data as Record<string, unknown>;
  const marker = 'CONTENT-CANARY-123';
  for (let index = 0; index < 4; index += 1) {
    await dryRun(ctx, 'zz-faildry', { content: marker });
  }
  await dryRun(ctx, 'zz-state', { content: marker });
  const afterFail = parseJson(await ctx.request('GET', '/api/v1/plugins/zz-faildry'))
    .data as Record<string, unknown>;
  assert.deepEqual(afterFail, beforeFail);
  const after = parseJson(await ctx.request('GET', '/api/v1/plugins/zz-state')).data as Record<
    string,
    unknown
  >;
  assert.deepEqual(after, before);
  assert.equal(ctx.audit('plugin.auto_disable').length, 0);
  assert.equal((await ctx.publicGet(`/rules/proxy/${agg.slug}`)).body, base.body);
  const testAudits = ctx.audit('plugin.test');
  assert.equal(testAudits.length, 5);
  for (const row of testAudits) {
    const detail = row.detail as Record<string, unknown>;
    assert.equal(JSON.stringify(detail).includes(marker), false);
    assert.equal(
      Object.keys(detail).some((key) => ['content', 'output', 'source'].includes(key)),
      false,
    );
  }
  for (const line of ctx.logs) assert.equal(line.includes(marker), false);
});

test('试运行限流 10 次/60 秒/IP：第 11 次 429 + Retry-After + no-store', async (t) => {
  const ctx = await createPluginContext(t);
  await installDisabled(ctx, 'zz-rl', 'export default (i) => i.content;');
  const ip = '203.0.113.77';
  for (let index = 0; index < 10; index += 1) {
    const response = await dryRun(ctx, 'zz-rl', { content: 'x' }, ip);
    assert.equal(response.statusCode, 200, `request ${index + 1}: ${response.payload}`);
  }
  const limited = await dryRun(ctx, 'zz-rl', { content: 'x' }, ip);
  assert.equal(limited.statusCode, 429);
  assert.equal(errorCode(limited), 'rate_limited');
  assert.match(String(limited.headers['retry-after']), /^\d+$/);
  assert.equal(limited.headers['cache-control'], 'no-store');
  const otherIp = await dryRun(ctx, 'zz-rl', { content: 'x' }, '203.0.113.78');
  assert.equal(otherIp.statusCode, 200);
});

test('试运行共享并发池：繁忙返回 200 ok:false busy，不改变状态', async (t) => {
  const ctx = await createPluginContext(t);
  await installDisabled(
    ctx,
    'zz-busy-dry',
    'export default async (i) => { await new Promise((r) => setTimeout(r, 300)); return i.content; };',
  );
  const first = dryRun(ctx, 'zz-busy-dry', { content: 'a' });
  const second = dryRun(ctx, 'zz-busy-dry', { content: 'b' });
  await new Promise((resolve) => setTimeout(resolve, 60));
  const busy = await dryRun(ctx, 'zz-busy-dry', { content: 'c' });
  assert.equal(busy.statusCode, 200, busy.payload);
  const busyData = parseJson(busy).data as { ok: boolean; errorCategory: string };
  assert.equal(busyData.ok, false);
  assert.equal(busyData.errorCategory, 'busy');
  assert.deepEqual(Object.keys(busyData).sort(), [
    'durationMs',
    'errorCategory',
    'inputBytes',
    'ok',
  ]);
  const completed = await Promise.all([first, second]);
  assert.deepEqual(
    completed.map((item) => item.statusCode),
    [200, 200],
  );
  const detail = parseJson(await ctx.request('GET', '/api/v1/plugins/zz-busy-dry')).data as {
    lastError: unknown;
    autoDisabled: boolean;
  };
  assert.equal(detail.lastError, null);
  assert.equal(detail.autoDisabled, false);
});
