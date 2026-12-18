/*
 * D-AC-02：manifest/包校验与安装契约（API + 校验器边界、副作用、并发重复安装）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createPluginContext,
  parseJson,
  validManifest,
  validPackage,
  type PluginContext,
  nextIp,
  type PluginHttpResult,
} from './helpers/plugin-fixtures.ts';
import { validatePluginPackage } from '../src/modules/plugins/validation.js';

function errorOf(result: PluginHttpResult) {
  return (parseJson(result).error || {}) as {
    code?: string;
    fieldErrors?: Array<{ path: string; message: string }>;
  };
}

function assertFieldError(result: PluginHttpResult, path: string) {
  assert.equal(result.statusCode, 422, result.payload);
  const error = errorOf(result);
  assert.equal(error.code, 'validation_failed');
  assert.ok(
    error.fieldErrors?.some((item) => item.path === path),
    JSON.stringify(error.fieldErrors),
  );
}

async function countRows(ctx: PluginContext) {
  const plugins = ctx.db.prepare('SELECT COUNT(*) AS n FROM plugins').get() as { n: number };
  const audits = ctx.db
    .prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action LIKE 'plugin.%'")
    .get() as {
    n: number;
  };
  return { plugins: Number(plugins.n), audits: Number(audits.n) };
}

test('合法安装：201 + Location、初始停用/无绑定/无错误、列表升序且不含源码', async (t) => {
  const ctx = await createPluginContext(t);
  const pkg = validPackage('export default (input) => input.content;', { id: 'zz-install-a' });
  const result = await ctx.install({ ...pkg, acknowledgeRisk: true });
  assert.equal(result.statusCode, 201, result.payload);
  assert.equal(result.headers.location, '/api/v1/plugins/zz-install-a');
  assert.equal(result.headers['cache-control'], 'no-store');
  const detail = parseJson(result).data as Record<string, unknown>;
  assert.equal(detail.enabled, false);
  assert.equal(detail.autoDisabled, false);
  assert.equal(detail.boundCount, 0);
  assert.equal(detail.lastError, null);
  assert.equal(detail.source, pkg.source);
  assert.equal(detail.sourceBytes, Buffer.byteLength(pkg.source, 'utf8'));
  assert.deepEqual(detail.bindings, []);
  assert.match(String(detail.createdAt), /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(ctx.audit('plugin.install').length, 1);
  const second = await ctx.install({
    ...validPackage('export default (i) => i.content;', { id: 'zz-install-b' }),
    acknowledgeRisk: true,
  });
  assert.equal(second.statusCode, 201);
  const list = await ctx.request('GET', '/api/v1/plugins');
  assert.equal(list.statusCode, 200);
  const items = parseJson(list).data as Array<Record<string, unknown>>;
  assert.deepEqual(
    items.map((item) => item.id),
    ['zz-install-a', 'zz-install-b'],
  );
  assert.equal('source' in items[0], false);
  assert.equal('bindings' in items[0], false);
});

test('manifest 七字段与未知字段校验：逐一 422 + 精确 fieldErrors，无副作用', async (t) => {
  const ctx = await createPluginContext(t);
  const cases: Array<[Record<string, unknown>, string]> = [
    [{ id: 'a' }, 'body.manifest.id'],
    [{ id: 'a'.repeat(41) }, 'body.manifest.id'],
    [{ id: 'Bad' }, 'body.manifest.id'],
    [{ id: '1abc' }, 'body.manifest.id'],
    [{ id: 'ab--' }, 'body.manifest.id'],
    [{ name: '' }, 'body.manifest.name'],
    [{ name: 'x'.repeat(61) }, 'body.manifest.name'],
    [{ name: 'bad\nname' }, 'body.manifest.name'],
    [{ version: '1.0' }, 'body.manifest.version'],
    [{ version: 'v1.0.0' }, 'body.manifest.version'],
    [{ version: '1.0.0-beta' }, 'body.manifest.version'],
    [{ version: 'x'.repeat(21) }, 'body.manifest.version'],
    [{ apiVersion: 2 }, 'body.manifest.apiVersion'],
    [{ apiVersion: '1' }, 'body.manifest.apiVersion'],
    [{ entry: './index.mjs' }, 'body.manifest.entry'],
    [{ entry: 'index.js' }, 'body.manifest.entry'],
    [{ description: '' }, 'body.manifest.description'],
    [{ description: 'x'.repeat(201) }, 'body.manifest.description'],
    [{ description: 'a\rb' }, 'body.manifest.description'],
    [{ hook: 'other.hook' }, 'body.manifest.hook'],
    [{ capabilities: ['net'] }, 'body.manifest.capabilities'],
  ];
  const before = await countRows(ctx);
  for (const [override, path] of cases) {
    const pkg = validPackage('export default (i) => i.content;', override);
    const result = await ctx.install(
      { ...pkg, acknowledgeRisk: true },
      { remoteAddress: nextIp() },
    );
    assertFieldError(result, path);
  }
  const unknownTop = await ctx.install(
    { ...validPackage(), acknowledgeRisk: true, extra: 1 },
    { remoteAddress: nextIp() },
  );
  assertFieldError(unknownTop, 'body.extra');
  const missingHook = await ctx.install(
    {
      manifest: { ...validManifest(), hook: undefined },
      source: 'export default (i) => i.content;',
      acknowledgeRisk: true,
    },
    { remoteAddress: nextIp() },
  );
  assertFieldError(missingHook, 'body.manifest.hook');
  assert.deepEqual(await countRows(ctx), before);
});

test('source/acknowledgeRisk/请求体边界：字节上限、并发重复安装与 21 个上限', async (t) => {
  const ctx = await createPluginContext(t);
  const threshold = 'a'.repeat(262144);
  const exact = await ctx.install(
    {
      manifest: validManifest({ id: 'zz-source-exact' }),
      source: threshold,
      acknowledgeRisk: true,
    },
    { remoteAddress: nextIp() },
  );
  assert.equal(exact.statusCode, 201, exact.payload);
  const over = await ctx.install(
    {
      manifest: validManifest({ id: 'zz-source-over' }),
      source: `${threshold}a`,
      acknowledgeRisk: true,
    },
    { remoteAddress: nextIp() },
  );
  assertFieldError(over, 'body.source');
  for (const ack of [undefined, false, 'true', 1]) {
    const result = await ctx.install(
      { ...validPackage(), acknowledgeRisk: ack },
      { remoteAddress: nextIp() },
    );
    assertFieldError(result, 'body.acknowledgeRisk');
  }
  const results = await Promise.all([
    ctx.install(
      {
        ...validPackage('export default (i) => i.content;', { id: 'zz-race' }),
        acknowledgeRisk: true,
      },
      { remoteAddress: nextIp() },
    ),
    ctx.install(
      {
        ...validPackage('export default (i) => i.content;', { id: 'zz-race' }),
        acknowledgeRisk: true,
      },
      { remoteAddress: nextIp() },
    ),
  ]);
  assert.deepEqual(results.map((r) => r.statusCode).sort(), [201, 409]);
  assert.equal((await countRows(ctx)).plugins, 2);
  const duplicate = await ctx.install(
    {
      ...validPackage('export default (i) => i.content;', { id: 'zz-race' }),
      acknowledgeRisk: true,
    },
    { remoteAddress: nextIp() },
  );
  assert.equal(duplicate.statusCode, 409);
  assert.equal(errorOf(duplicate).code, 'plugin_exists');
});

test('数量上限 20、413/415/400 与非 JSON/非法 JSON、manifest 16 KiB 边界', async (t) => {
  const ctx = await createPluginContext(t);
  for (let index = 0; index < 20; index += 1) {
    const result = await ctx.install(
      {
        ...validPackage('export default (i) => i.content;', {
          id: `zz-limit-${String(index).padStart(2, '0')}`,
        }),
        acknowledgeRisk: true,
      },
      { remoteAddress: nextIp() },
    );
    assert.equal(result.statusCode, 201, result.payload);
  }
  const overflow = await ctx.install(
    {
      ...validPackage('export default (i) => i.content;', { id: 'zz-limit-over' }),
      acknowledgeRisk: true,
    },
    { remoteAddress: nextIp() },
  );
  assert.equal(overflow.statusCode, 409);
  assert.equal(errorOf(overflow).code, 'plugin_limit_reached');
  const huge = await ctx.request('POST', '/api/v1/plugins', {
    rawPayload: JSON.stringify({
      manifest: validManifest({ id: 'zz-huge' }),
      source: 'x'.repeat(1100000),
      acknowledgeRisk: true,
    }),
    headers: { 'content-type': 'application/json' },
    remoteAddress: nextIp(),
  });
  assert.equal(huge.statusCode, 413, huge.payload);
  const nonJson = await ctx.request('POST', '/api/v1/plugins', {
    rawPayload: 'manifest=1',
    headers: { 'content-type': 'text/plain' },
    remoteAddress: nextIp(),
  });
  assert.equal(nonJson.statusCode, 415);
  const badJson = await ctx.request('POST', '/api/v1/plugins', {
    rawPayload: '{bad',
    headers: { 'content-type': 'application/json' },
    remoteAddress: nextIp(),
  });
  assert.equal(badJson.statusCode, 400);
});

test('manifest 16384 通过大小检查后仍按字段校验；16385 报大小错误', () => {
  const make = (size: number) => {
    const base = validManifest();
    const baseSize = Buffer.byteLength(JSON.stringify({ ...base, pad: '' }), 'utf8');
    return { ...base, pad: 'x'.repeat(size - baseSize) };
  };
  const errorsOf = (size: number) => {
    try {
      validatePluginPackage(
        { manifest: make(size), source: 'x', acknowledgeRisk: true },
        { mode: 'install' },
      );
      return [] as Array<{ path: string; message: string }>;
    } catch (error) {
      return (
        (error as { extra?: { fieldErrors?: Array<{ path: string; message: string }> } }).extra
          ?.fieldErrors || []
      );
    }
  };
  const at = errorsOf(16384);
  assert.ok(at.some((item) => item.path === 'body.manifest.pad'));
  assert.equal(
    at.some((item) => item.message.includes('16 KiB')),
    false,
  );
  const over = errorsOf(16385);
  assert.ok(over.some((item) => item.path === 'body.manifest' && item.message.includes('16 KiB')));
});

test('更新契约：同 id 原子替换、ack 必填、id 不可改，自动停用保留绑定', async (t) => {
  const ctx = await createPluginContext(t);
  const agg = await ctx.createAggregate();
  const installed = await ctx.install({
    ...validPackage('export default (i) => i.content;', { id: 'zz-update' }),
    acknowledgeRisk: true,
  });
  assert.equal(installed.statusCode, 201);
  await ctx.bind('zz-update', [agg.aggregateId]);
  await ctx.enable('zz-update', true);
  const mismatch = await ctx.request('PUT', '/api/v1/plugins/zz-update', {
    body: {
      manifest: validManifest({ id: 'zz-other', version: '2.0.0' }),
      source: 'export default (i) => i.content;',
      acknowledgeRisk: true,
    },
  });
  assertFieldError(mismatch, 'body.manifest.id');
  const noAck = await ctx.request('PUT', '/api/v1/plugins/zz-update', {
    body: {
      manifest: validManifest({ id: 'zz-update', version: '2.0.0' }),
      source: 'export default (i) => i.content;',
    },
  });
  assertFieldError(noAck, 'body.acknowledgeRisk');
  const updated = await ctx.request('PUT', '/api/v1/plugins/zz-update', {
    body: {
      manifest: validManifest({ id: 'zz-update', version: '2.0.0', name: '更新后' }),
      source: 'export default (i) => i.content + "!";',
      acknowledgeRisk: true,
    },
  });
  assert.equal(updated.statusCode, 200, updated.payload);
  const detail = parseJson(updated).data as Record<string, unknown>;
  assert.equal(detail.version, '2.0.0');
  assert.equal(detail.enabled, false);
  assert.equal(detail.autoDisabled, false);
  assert.equal(detail.lastError, null);
  assert.equal(detail.boundCount, 1);
  const audits = ctx.audit('plugin.update');
  assert.equal(audits.length, 1);
  assert.deepEqual(audits[0].detail, {
    id: 'zz-update',
    fromVersion: '1.0.0',
    toVersion: '2.0.0',
    sourceBytes: Buffer.byteLength('export default (i) => i.content + "!";', 'utf8'),
  });
});
