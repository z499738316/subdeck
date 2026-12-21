import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  PLUGIN_HOST_AUDIT_ACTIONS,
  createPluginHostAuditLogger,
  sanitizeAuditDetail,
} from '../src/modules/plugin-host/audit.js';
import {
  baseManifest,
  createPluginHostContext,
  filesToZip,
  installUpload,
  pluginFiles,
} from './helpers/plugin-host-fixtures.ts';

test('审计动作清单：20 个 plugin_host.* 精确集合，独立于 L1 plugin.*', () => {
  assert.equal(PLUGIN_HOST_AUDIT_ACTIONS.length, 20);
  assert.deepEqual([...PLUGIN_HOST_AUDIT_ACTIONS].sort(), [
    'plugin_host.api_denied',
    'plugin_host.api_write',
    'plugin_host.auto_update',
    'plugin_host.config_update',
    'plugin_host.data_delete',
    'plugin_host.disable',
    'plugin_host.display_name_update',
    'plugin_host.enable',
    'plugin_host.http_request',
    'plugin_host.http_stream',
    'plugin_host.install',
    'plugin_host.permission_confirm',
    'plugin_host.restart',
    'plugin_host.rollback',
    'plugin_host.settings_update',
    'plugin_host.start',
    'plugin_host.stop',
    'plugin_host.token_issue',
    'plugin_host.uninstall',
    'plugin_host.upgrade',
  ]);
  assert.equal(PLUGIN_HOST_AUDIT_ACTIONS.includes('plugin.install' as never), false);
});

test('审计 detail 清洗：保留白名单字段与类型', () => {
  const out = sanitizeAuditDetail({
    pluginId: 'zz-audit',
    version: '1.0.0',
    fromVersion: '1.0.0',
    toVersion: '1.1.0',
    previousVersion: '1.0.0',
    sourceKind: 'upload',
    commit: 'a'.repeat(40),
    archiveSha256: 'b'.repeat(64),
    lockfileSha256: 'c'.repeat(64),
    result: 'failed',
    errorCategory: 'crash',
    capability: 'subscriptions.write',
    method: 'subscriptions.update',
    reason: 'permission_denied',
    targetType: 'subscription',
    targetId: 42,
    revision: 3,
    permissionCount: 5,
    permissionCategories: ['network', 'storage.kv'],
    changedFields: ['token', 'endpoint'],
    deleteData: true,
    auto: false,
    rolledBack: true,
    snapshot: '1.0.0-20230101T000000Z',
    setting: 'autoRestart',
  });
  assert.equal(out.pluginId, 'zz-audit');
  assert.equal(out.targetId, 42);
  assert.equal(out.revision, 3);
  assert.equal(out.permissionCount, 5);
  assert.deepEqual(out.changedFields, ['token', 'endpoint']);
  assert.equal(out.deleteData, true);
  assert.equal(out.rolledBack, true);
  assert.equal(out.snapshot, '1.0.0-20230101T000000Z');
  const stringRev = sanitizeAuditDetail({
    method: 'subscriptions.update',
    capability: 'subscriptions.content.write',
    targetId: 'sub_' + 'a'.repeat(43),
    revision: 'rev_abc-123_XYZ',
  });
  assert.equal(stringRev.revision, 'rev_abc-123_XYZ');
  assert.equal(stringRev.method, 'subscriptions.update');
  assert.equal(stringRev.capability, 'subscriptions.content.write');
  assert.equal(stringRev.targetId, 'sub_' + 'a'.repeat(43));
  assert.equal(
    Object.hasOwn(sanitizeAuditDetail({ revision: 'bad revision!' }), 'revision'),
    false,
  );
  assert.equal(Object.hasOwn(sanitizeAuditDetail({ revision: 'x'.repeat(65) }), 'revision'), false);
  assert.equal(sanitizeAuditDetail({ revision: 7 }).revision, 7);
});

test('审计 detail 清洗：http_request/http_stream 数值与布尔字段上限', () => {
  const stream = sanitizeAuditDetail({
    pluginId: 'zz-audit',
    version: '1.0.0',
    method: 'http.stream',
    status: 503,
    durationMs: 2_147_483_647,
    requestBytes: 33_554_432,
    responseBytes: 134_217_728,
    streamed: true,
    result: 'ok',
    errorCategory: 'none',
  });
  assert.equal(stream.status, 503);
  assert.equal(stream.durationMs, 2_147_483_647);
  assert.equal(stream.requestBytes, 33_554_432);
  assert.equal(stream.responseBytes, 134_217_728);
  assert.equal(stream.streamed, true);
  for (const bad of [
    { status: 600 },
    { durationMs: 2_147_483_648 },
    { requestBytes: 33_554_433 },
    { responseBytes: 134_217_729 },
    { status: -1 },
    { requestBytes: -1 },
    { streamed: 'true' },
  ]) {
    const cleaned = sanitizeAuditDetail(bad);
    assert.deepEqual(Object.keys(cleaned), [], JSON.stringify(bad));
  }
});

test('审计 detail 清洗：丢弃密钥/配置/请求/URL/堆栈并截断非法值', () => {
  const out = sanitizeAuditDetail({
    pluginId: 'zz-audit',
    secret: 'S1',
    token: 'T1',
    password: 'P1',
    config: { token: 'x' },
    body: '{"token":"x"}',
    repoUrl: 'https://github.com/a/b',
    url: 'https://example.com/x',
    headers: { authorization: 'Bearer x' },
    stack: 'Error: x\n at ...',
    log: 'log text',
    message: 'raw message',
    unknown: 1,
  });
  for (const forbidden of [
    'secret',
    'token',
    'password',
    'config',
    'body',
    'repoUrl',
    'url',
    'headers',
    'stack',
    'log',
    'message',
    'unknown',
  ]) {
    assert.equal(Object.hasOwn(out, forbidden), false, `should drop ${forbidden}`);
  }
  const malicious = sanitizeAuditDetail({
    pluginId: 'zz\u0000bad\nid',
    targetId: 'x'.repeat(200),
    changedFields: Array.from({ length: 30 }, (_, i) => `f${i}`),
    revision: 1.5,
    result: 'x'.repeat(300),
    auto: 'yes',
  });
  assert.equal(malicious.pluginId, 'zz bad id');
  assert.equal(String(malicious.targetId).length, 64);
  assert.equal((malicious.changedFields as string[]).length, 20);
  assert.equal(Object.hasOwn(malicious, 'revision'), false);
  assert.equal(String(malicious.result).length, 120);
  assert.equal(Object.hasOwn(malicious, 'auto'), false);
});

test('审计写入：未知动作忽略、写失败不抛、meta/插件 id 清洗、detail 再次白名单', () => {
  const entries: Array<Record<string, unknown>> = [];
  const logger = createPluginHostAuditLogger({
    auditWriter: { write: (entry) => entries.push(entry) },
    clock: () => 0,
  });
  logger.write('plugin.install', 'zz-audit', { pluginId: 'zz-audit' });
  assert.equal(entries.length, 0);
  logger.write(
    'plugin_host.config_update',
    'zz-audit',
    {
      pluginId: 'zz-audit',
      version: '1.0.0',
      changedFields: ['token'],
      result: 'ok',
      token: 'SECRET',
      config: { token: 'SECRET' },
    },
    {
      username: 'admin\r\n',
      ip: '203.0.113.5',
      userAgent: 'ua'.repeat(200),
      requestId: 'req-1',
    },
  );
  assert.equal(entries.length, 1);
  const entry = entries[0];
  assert.equal(entry.action, 'plugin_host.config_update');
  assert.equal(entry.targetType, 'plugin');
  assert.equal(entry.targetName, 'zz-audit');
  assert.equal(entry.username, 'admin');
  assert.equal(entry.ip, '203.0.113.5');
  assert.equal(String(entry.userAgent).length, 200);
  assert.equal(entry.requestId, 'req-1');
  assert.deepEqual(entry.detail, {
    pluginId: 'zz-audit',
    version: '1.0.0',
    changedFields: ['token'],
    result: 'ok',
  });
  const failing = createPluginHostAuditLogger({
    auditWriter: {
      write: () => {
        throw new Error('disk full');
      },
    },
  });
  assert.doesNotThrow(() =>
    failing.write('plugin_host.start', 'zz-audit', { pluginId: 'zz-audit' }),
  );
  const silent = createPluginHostAuditLogger({});
  assert.doesNotThrow(() => silent.write('plugin_host.start', 'zz-audit', {}));
});

test('集成审计扫描：常见操作产生的 plugin_host.* 不含密钥/配置值与堆栈，动作均在清单内', async (t) => {
  const ctx = await createPluginHostContext(t);
  const secret = 'AUDIT-NEVER-LEAK-123456';
  const manifest = baseManifest({
    id: 'zz-audit-run',
    name: '审计插件',
    configSchema: [{ key: 'token', label: '令牌', type: 'password' }],
    permissions: { network: [], hostApi: ['log.write', 'config.read'] },
  });
  assert.equal((await installUpload(ctx, filesToZip(pluginFiles({ manifest })))).statusCode, 201);
  assert.equal(
    (
      await ctx.request('PUT', '/api/v1/extensions/plugins/zz-audit-run/config', {
        body: { values: { token: secret } },
      })
    ).statusCode,
    200,
  );
  for (const step of [
    ['PUT', '/api/v1/extensions/plugins/zz-audit-run/settings', { autoRestart: true }],
    ['POST', '/api/v1/extensions/plugins/zz-audit-run/actions/stop', undefined],
    ['POST', '/api/v1/extensions/plugins/zz-audit-run/actions/start', undefined],
    ['POST', '/api/v1/extensions/plugins/zz-audit-run/actions/restart', undefined],
    ['POST', '/api/v1/extensions/plugins/zz-audit-run/actions/disable', undefined],
    ['POST', '/api/v1/extensions/plugins/zz-audit-run/actions/enable', undefined],
    ['POST', '/api/v1/extensions/plugins/zz-audit-run/actions/start', undefined],
  ] as Array<[string, string, unknown?]>) {
    const res = await ctx.request(step[0], step[1], step[2] !== undefined ? { body: step[2] } : {});
    assert.ok(res.statusCode < 400, `${step[1]}: ${res.statusCode} ${res.payload}`);
  }
  const rows = ctx.audit();
  const l2 = rows.filter((row) => String(row.action).startsWith('plugin_host.'));
  assert.ok(l2.length >= 7);
  for (const row of l2) {
    assert.ok(PLUGIN_HOST_AUDIT_ACTIONS.includes(row.action as never), String(row.action));
    const detail = row.detail as Record<string, unknown>;
    assert.equal(JSON.stringify(detail).includes(secret), false);
    assert.equal(JSON.stringify(detail).includes('AUDIT-NEVER'), false);
    assert.equal(Object.hasOwn(detail, 'token'), false);
    assert.equal(Object.hasOwn(detail, 'stack'), false);
  }
  const rawDb = fs.readFileSync(path.join(ctx.dataDir, 'subdeck.db'));
  assert.equal(rawDb.includes(Buffer.from(secret)), false);
});
