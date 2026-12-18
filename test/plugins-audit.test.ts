/*
 * D-AC-11：8 个审计动作精确字段白名单、幂等不重复、敏感内容全链路脱敏、
 * 源码仅 Cookie 详情可读、审计失败不阻断管理操作。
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

const SOURCE_CANARY = 'SDOORCE_CANARY_MARK';
const INPUT_CANARY = 'SINPUT_CANARY_MARK';
const OUTPUT_CANARY = 'SOUTPUT_CANARY_MARK';
const ERROR_CANARY = 'SERROR_CANARY_MARK';

function auditOf(ctx: PluginContext, action: string, target: string) {
  return ctx.audit(action).filter((row) => row.target_name === target);
}

function assertDetailKeys(row: Record<string, unknown>, keys: string[]) {
  const detail = row.detail as Record<string, unknown>;
  assert.deepEqual(Object.keys(detail).sort(), [...keys].sort(), JSON.stringify(detail));
}

function assertNoCanary(value: unknown, label: string) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  for (const canary of [SOURCE_CANARY, INPUT_CANARY, OUTPUT_CANARY, ERROR_CANARY]) {
    assert.equal(text.includes(canary), false, `${label} 泄漏 ${canary}`);
  }
}

function assertAllAuditChecks(
  ctx: Awaited<ReturnType<typeof createPluginContext>>,
  sourceV1: string,
  sourceV2: string,
) {
  const checks: Array<[string, Record<string, unknown>]> = [
    [
      'plugin.install',
      {
        id: 'zz-audit',
        version: '1.0.0',
        hook: 'rules.output.transform',
        sourceBytes: Buffer.byteLength(sourceV1, 'utf8'),
      },
    ],
    [
      'plugin.update',
      {
        id: 'zz-audit',
        fromVersion: '1.0.0',
        toVersion: '2.0.0',
        sourceBytes: Buffer.byteLength(sourceV2, 'utf8'),
      },
    ],
    ['plugin.bindings_update', { id: 'zz-audit', count: 1, added: 1, removed: 0 }],
    ['plugin.enable', { id: 'zz-audit', version: '2.0.0', bindings: 1 }],
    ['plugin.test', { id: 'zz-audit', version: '2.0.0', ok: true }],
    ['plugin.disable', { id: 'zz-audit', version: '2.0.0' }],
    ['plugin.uninstall', { id: 'zz-audit', version: '2.0.0' }],
  ];
  for (const [action, detail] of checks) {
    const rows = auditOf(ctx, action, 'zz-audit');
    assert.equal(rows.length, 1, `${action} rows=${rows.length}`);
    assert.equal(rows[0].target_type, 'plugin');
    assert.equal(rows[0].username, 'admin');
    assert.deepEqual(rows[0].detail, detail, action);
    assertDetailKeys(rows[0], Object.keys(detail));
  }
}

test('8 个审计动作：精确白名单 detail、target/username、幂等不重复', async (t) => {
  const ctx = await createPluginContext(t);
  const agg = await ctx.createAggregate({ ruleType: 'proxy' });
  const sourceV1 = `// ${SOURCE_CANARY}\nexport default (i) => i.content + "${OUTPUT_CANARY}";`;
  const sourceV2 = `// ${SOURCE_CANARY}_2\nexport default (i) => i.content + "${OUTPUT_CANARY}_V2";`;
  const installed = await ctx.install(
    { ...validPackage(sourceV1, { id: 'zz-audit' }), acknowledgeRisk: true },
    { remoteAddress: nextIp() },
  );
  assert.equal(installed.statusCode, 201, installed.payload);
  const updated = await ctx.request('PUT', '/api/v1/plugins/zz-audit', {
    body: {
      manifest: {
        id: 'zz-audit',
        name: '测试插件',
        version: '2.0.0',
        apiVersion: 1,
        entry: 'index.mjs',
        description: '测试用插件',
        hook: 'rules.output.transform',
      },
      source: sourceV2,
      acknowledgeRisk: true,
    },
    remoteAddress: nextIp(),
  });
  assert.equal(updated.statusCode, 200, updated.payload);
  const bound = await ctx.bind('zz-audit', [agg.aggregateId]);
  assert.equal(bound.statusCode, 200, bound.payload);
  await ctx.bind('zz-audit', [agg.aggregateId]);
  const enabled = await ctx.enable('zz-audit', true);
  assert.equal(enabled.statusCode, 200, enabled.payload);
  const tested = await ctx.request('POST', '/api/v1/plugins/zz-audit/actions/test', {
    body: { content: INPUT_CANARY },
    remoteAddress: nextIp(),
  });
  assert.equal(tested.statusCode, 200);
  assert.ok(String((parseJson(tested).data as { output: string }).output).includes(OUTPUT_CANARY));
  await ctx.disable('zz-audit');
  await ctx.disable('zz-audit');
  const removed = await ctx.request('DELETE', '/api/v1/plugins/zz-audit', {
    remoteAddress: nextIp(),
  });
  assert.equal(removed.statusCode, 204);
  assertAllAuditChecks(ctx, sourceV1, sourceV2);
});

async function assertAuditRedaction(
  ctx: Awaited<ReturnType<typeof createPluginContext>>,
  failSource: string,
) {
  const list = await ctx.request('GET', '/api/v1/plugins');
  assertNoCanary(list.payload, 'list payload');
  assert.equal(list.payload.includes(SOURCE_CANARY), false);
  const detail = await ctx.request('GET', '/api/v1/plugins/zz-fail-audit');
  assert.equal(detail.headers['cache-control'], 'no-store');
  const data = parseJson(detail).data as {
    source: string;
    lastError: Record<string, unknown>;
    name: string;
  };
  assert.ok(data.source.includes(SOURCE_CANARY), '详情 source 按契约返回源码文本');
  assert.deepEqual(Object.keys(data.lastError).sort(), ['at', 'category']);
  assert.equal(data.lastError.category, 'crash');
  assert.match(String(data.lastError.at), /^\d{4}-\d{2}-\d{2}T/);
  assertNoCanary(data.lastError, 'lastError');
  const badUpdate = await ctx.request('PUT', '/api/v1/plugins/zz-fail-audit', {
    body: {
      manifest: {
        id: 'zz-fail-audit',
        name: 'x',
        version: 'bad',
        apiVersion: 1,
        entry: 'index.mjs',
        description: 'x',
        hook: 'rules.output.transform',
      },
      source: `${failSource}\n// ${INPUT_CANARY}`,
      acknowledgeRisk: true,
    },
    remoteAddress: nextIp(),
  });
  assert.equal(badUpdate.statusCode, 422);
  assertNoCanary(badUpdate.payload, 'error payload');
}

test('自动停用审计与敏感内容全链路脱敏（审计/日志/公开/列表/错误/lastError）', async (t) => {
  const ctx = await createPluginContext(t);
  const agg = await ctx.createAggregate({ ruleType: 'proxy' });
  const failSource = `// ${SOURCE_CANARY}\nexport default () => { throw new Error("${ERROR_CANARY}"); };`;
  const installed = await ctx.install(
    { ...validPackage(failSource, { id: 'zz-fail-audit' }), acknowledgeRisk: true },
    { remoteAddress: nextIp() },
  );
  assert.equal(installed.statusCode, 201, installed.payload);
  await ctx.bind('zz-fail-audit', [agg.aggregateId]);
  const base = await ctx.publicGet(`/rules/proxy/${agg.slug}`);
  await ctx.enable('zz-fail-audit', true);
  for (let index = 0; index < 3; index += 1) {
    const response = await ctx.publicGet(`/rules/proxy/${agg.slug}`);
    assert.equal(response.statusCode, 200);
    assert.equal(response.body, base.body);
    assertNoCanary(response.body, 'public body');
    assertNoCanary(response.headers, 'public headers');
  }
  const auto = auditOf(ctx, 'plugin.auto_disable', 'zz-fail-audit');
  assert.equal(auto.length, 1);
  assert.equal(auto[0].target_type, 'plugin');
  assert.equal(auto[0].username, 'system');
  assert.deepEqual(auto[0].detail, {
    id: 'zz-fail-audit',
    version: '1.0.0',
    errorCategory: 'crash',
    failures: 3,
  });
  assertDetailKeys(auto[0], ['id', 'version', 'errorCategory', 'failures']);
  for (const action of [
    'plugin.install',
    'plugin.bindings_update',
    'plugin.enable',
    'plugin.auto_disable',
  ]) {
    assertNoCanary(auditOf(ctx, action, 'zz-fail-audit'), `audit ${action}`);
  }
  for (const line of ctx.logs) assertNoCanary(line, 'log');
  await assertAuditRedaction(ctx, failSource);
});

test('审计写入失败不阻断安装/绑定/启用/停用，响应与日志不泄漏 SQL/触发文本', async (t) => {
  const ctx = await createPluginContext(t);
  const agg = await ctx.createAggregate({ ruleType: 'proxy' });
  ctx.db.exec(
    "CREATE TRIGGER zz_fail_audit BEFORE INSERT ON audit_logs WHEN NEW.action LIKE 'plugin.%' BEGIN SELECT RAISE(ABORT, 'audit-write-fail-token'); END;",
  );
  const pkg = validPackage('export default (i) => i.content;', { id: 'zz-auditfail' });
  const installed = await ctx.install(
    { ...pkg, acknowledgeRisk: true },
    { remoteAddress: nextIp() },
  );
  assert.equal(installed.statusCode, 201, installed.payload);
  assert.equal(installed.payload.includes('audit-write-fail-token'), false);
  const bound = await ctx.bind('zz-auditfail', [agg.aggregateId]);
  assert.equal(bound.statusCode, 200, bound.payload);
  const enabled = await ctx.enable('zz-auditfail', true);
  assert.equal(enabled.statusCode, 200, enabled.payload);
  assert.equal((parseJson(enabled).data as { enabled: boolean }).enabled, true);
  const disabled = await ctx.disable('zz-auditfail');
  assert.equal(disabled.statusCode, 200, disabled.payload);
  assert.equal(ctx.audit('plugin.install').length, 0);
  for (const line of ctx.logs) assert.equal(line.includes('audit-write-fail-token'), false);
});
