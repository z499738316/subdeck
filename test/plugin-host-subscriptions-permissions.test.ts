import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createPluginHostAuditLogger,
  sanitizeAuditDetail,
} from '../src/modules/plugin-host/audit.js';
import {
  diffPermissions,
  permissionRisk,
  permissionSummary,
  shortPermissionSummary,
} from '../src/modules/plugin-host/permissions.js';
import { subscriptionIdForName } from '../src/modules/b3b/subscription-id.js';
import {
  createSubscriptionHostHarness,
  createSubscriptionViaHost,
  errorCodeOf,
  errorStatusOf,
  type JsonRecord,
  type SubscriptionHostHarness,
} from './helpers/plugin-host-subscriptions.ts';
import {
  baseManifest,
  createPluginHostContext,
  filesToZip,
  installUpload,
  pluginFiles,
  previewUpload,
  uploadUpgrade,
} from './helpers/plugin-host-fixtures.ts';

const ALL_11 = [
  'config.read',
  'storage.kv',
  'http.request',
  'subscriptions.read',
  'subscriptions.write',
  'subscriptions.content.write',
  'aggregates.read',
  'aggregates.write',
  'resources.read',
  'notifications.emit',
  'log.write',
];
const OLD_10 = ALL_11.filter((token) => token !== 'subscriptions.content.write');

function expectCode(err: unknown, status: number, code: string) {
  assert.equal(errorStatusOf(err), status, `status: ${String(err)}`);
  assert.equal(errorCodeOf(err), code, `code: ${String(err)}`);
}

function deniedEntries(h: SubscriptionHostHarness): JsonRecord[] {
  return h.audits
    .filter((row) => row.action === 'plugin_host.api_denied')
    .map((row) => row.detail as JsonRecord);
}

function engineWrites(h: SubscriptionHostHarness): number {
  return h.stub.state.requests.filter((entry) => entry.method !== 'GET' && entry.method !== 'HEAD')
    .length;
}

async function expectDenied(promise: Promise<unknown>): Promise<void> {
  await assert.rejects(
    () => promise,
    (err) => {
      expectCode(err, 403, 'permission_denied');
      return true;
    },
  );
}

function assertSubscriptionSummaryCopy(): void {
  const content = permissionSummary({
    network: [],
    allowPrivateNetwork: false,
    publicHttp: false,
    hostApi: ['subscriptions.content.write'] as never,
  });
  assert.deepEqual(content, [
    {
      key: 'subscriptions.content.write',
      label: '写入代理订阅内容与来源',
      detail: '可修改公开订阅输出，请确认插件可信',
      warn: true,
    },
  ]);
  assert.deepEqual(
    permissionSummary({
      network: [],
      allowPrivateNetwork: false,
      publicHttp: false,
      hostApi: ['subscriptions.read', 'subscriptions.write'] as never,
    }),
    [{ key: 'subscriptions.readwrite', label: '代理订阅读写（元数据）' }],
  );
  assert.deepEqual(
    permissionSummary({
      network: [],
      allowPrivateNetwork: false,
      publicHttp: false,
      hostApi: ['subscriptions.read'] as never,
    }),
    [{ key: 'subscriptions.read', label: '读取代理订阅' }],
  );
  assert.deepEqual(
    permissionSummary({
      network: [],
      allowPrivateNetwork: false,
      publicHttp: false,
      hostApi: ['subscriptions.write'] as never,
    }),
    [{ key: 'subscriptions.write', label: '写入代理订阅元数据' }],
  );
}

function assertShortSummaryAndRisk(): void {
  const short = (tokens: string[]) =>
    shortPermissionSummary({
      network: [],
      allowPrivateNetwork: false,
      publicHttp: false,
      hostApi: tokens as never,
    });
  assert.deepEqual(short(['subscriptions.read']), ['订阅']);
  assert.deepEqual(short(['subscriptions.write']), ['订阅元数据']);
  assert.deepEqual(short(['subscriptions.content.write']), ['订阅内容']);
  assert.deepEqual(
    short(['subscriptions.read', 'subscriptions.write', 'subscriptions.content.write']),
    ['订阅', '订阅内容'],
  );
  const risk = permissionRisk({
    network: [],
    allowPrivateNetwork: false,
    publicHttp: false,
    hostApi: ['subscriptions.content.write'] as never,
  });
  assert.ok(risk.risks.some((item) => item.includes('可修改公开订阅输出，请确认插件可信')));
  assert.equal(
    diffPermissions(
      { network: [], allowPrivateNetwork: false, hostApi: OLD_10 as never, publicHttp: false },
      {
        network: [],
        allowPrivateNetwork: false,
        publicHttp: false,
        hostApi: [...OLD_10, 'subscriptions.content.write'] as never,
      },
    ).hostApiAdded.includes('subscriptions.content.write'),
    true,
  );
}

async function assertManifestTokenPreviews(t: {
  after(fn: () => unknown): unknown;
}): Promise<void> {
  const ctx = await createPluginHostContext(t);
  const previewManifest = async (id: string, hostApi: string[]) => {
    const manifest = baseManifest({
      id,
      permissions: {
        network: [],
        allowPrivateNetwork: false,
        hostApi: hostApi as never,
        publicHttp: false,
      },
    });
    return previewUpload(ctx, filesToZip(pluginFiles({ manifest })));
  };
  const previewNew = await previewManifest('zz-perm-new', ALL_11);
  assert.equal(previewNew.statusCode, 200, previewNew.payload);
  const previewData = (previewNew.json() as { data: JsonRecord }).data;
  assert.equal(previewData.permissions.hostApi.length, 11);
  assert.ok(
    (previewData.permissionSummary as JsonRecord[]).some(
      (item) => item.key === 'subscriptions.content.write' && item.warn === true,
    ),
  );
  assert.ok(
    ((previewData.risk as JsonRecord).risks as unknown[]).some((item) =>
      String(item).includes('可修改公开订阅输出，请确认插件可信'),
    ),
  );
  assert.equal((await previewManifest('zz-perm-old', OLD_10)).statusCode, 200);
  assert.equal((await previewManifest('zz-perm-bad', ['db.read'])).statusCode, 422);
  assert.equal(
    (await previewManifest('zz-perm-dup', ['subscriptions.read', 'subscriptions.read'])).statusCode,
    422,
  );
}

test('AC-08 权限文案/风险摘要与 manifest 11 token / 旧 10 token 校验', async (t) => {
  assertSubscriptionSummaryCopy();
  assertShortSummaryAndRisk();
  await assertManifestTokenPreviews(t);
});

async function permissionMatrixReadOnly(
  h: SubscriptionHostHarness,
  id: string,
  base: JsonRecord,
): Promise<void> {
  h.setPermissions(['subscriptions.read']);
  await expectDenied(
    h.call('subscriptions.update', {
      id,
      input: { displayName: 'X' },
      expectedRevision: base.revision,
    }),
  );
  await expectDenied(h.call('subscriptions.delete', { id, expectedRevision: base.revision }));
  await expectDenied(h.call('subscriptions.triggerSync', { id }));
  await expectDenied(
    h.call('subscriptions.create', { input: { name: 'nope', source: 'local', content: 'x' } }),
  );
  await expectDenied(h.call('subscriptions.update', { id: 'bad-id', input: 'garbage' }));
}

async function permissionMatrixWriteOnly(
  h: SubscriptionHostHarness,
  id: string,
  base: JsonRecord,
): Promise<string> {
  h.setPermissions(['subscriptions.read', 'subscriptions.write']);
  const metadata = (await h.call('subscriptions.update', {
    id,
    input: { displayName: 'WriteOnly' },
    expectedRevision: base.revision,
  })) as JsonRecord;
  assert.equal(metadata.displayName, 'WriteOnly');
  const rev = metadata.revision as string;
  await expectDenied(
    h.call('subscriptions.update', {
      id,
      input: { content: 'content-write-denied' },
      expectedRevision: rev,
    }),
  );
  await expectDenied(
    h.call('subscriptions.update', {
      id,
      input: { displayName: 'MixedDenied', enabled: false, content: 'x' },
      expectedRevision: rev,
    }),
  );
  await expectDenied(
    h.call('subscriptions.create', { input: { name: 'zz-w-only', source: 'local', content: 'x' } }),
  );
  await assert.rejects(
    () => h.call('subscriptions.create', { input: { name: 'zz-w-only-meta' } }),
    (err) => {
      expectCode(err, 422, 'invalid_params');
      return true;
    },
  );
  const trigger = (await h.call('subscriptions.triggerSync', { id })) as JsonRecord;
  assert.deepEqual(trigger, { ok: true, id, synced: true });
  return rev;
}

async function permissionMatrixContentOnly(
  h: SubscriptionHostHarness,
  id: string,
  revAfterMeta: string,
): Promise<string> {
  h.setPermissions(['subscriptions.content.write']);
  await expectDenied(h.call('subscriptions.list'));
  await expectDenied(h.call('subscriptions.get', { id }));
  await expectDenied(h.call('subscriptions.delete', { id, expectedRevision: revAfterMeta }));
  await expectDenied(h.call('subscriptions.triggerSync', { id }));
  await expectDenied(
    h.call('subscriptions.update', {
      id,
      input: { displayName: 'MetaDenied' },
      expectedRevision: revAfterMeta,
    }),
  );
  await expectDenied(
    h.call('subscriptions.create', {
      input: { name: 'zz-content-only-create', source: 'local', content: 'x' },
    }),
  );
  const contentUpdate = (await h.call('subscriptions.update', {
    id,
    input: { content: 'content-only-updated', noCache: true },
    expectedRevision: revAfterMeta,
  })) as JsonRecord;
  assert.notEqual(contentUpdate.revision, revAfterMeta);
  assert.equal(contentUpdate.noCache, true);
  assert.equal(contentUpdate.displayName, 'WriteOnly');
  const revAfterContent = contentUpdate.revision as string;
  await expectDenied(
    h.call('subscriptions.update', {
      id,
      input: { displayName: 'MixedDenied2', content: 'x' },
      expectedRevision: revAfterContent,
    }),
  );
  return revAfterContent;
}

async function permissionMatrixWritePlusContent(
  h: SubscriptionHostHarness,
  id: string,
  revAfterContent: string,
): Promise<string> {
  h.setPermissions(['subscriptions.write', 'subscriptions.content.write']);
  await expectDenied(h.call('subscriptions.list'));
  const mixedWrite = (await h.call('subscriptions.update', {
    id,
    input: { displayName: 'WritePlusContent', content: 'mixed-content' },
    expectedRevision: revAfterContent,
  })) as JsonRecord;
  assert.equal(mixedWrite.displayName, 'WritePlusContent');
  const revAfterMixed = mixedWrite.revision as string;
  h.setPermissions(['subscriptions.read', 'subscriptions.write']);
  await expectDenied(
    h.call('subscriptions.update', {
      id,
      input: { content: 'still-denied' },
      expectedRevision: revAfterMixed,
    }),
  );
  return revAfterMixed;
}

function assertPermissionMatrixAudit(
  h: SubscriptionHostHarness,
  revAfterMeta: string,
  revAfterContent: string,
): void {
  const writeAudits = h.audits
    .filter((row) => row.action === 'plugin_host.api_write')
    .map((row) => row.detail as JsonRecord);
  assert.ok(
    writeAudits.some(
      (detail) =>
        detail.method === 'subscriptions.update' &&
        detail.capability === 'subscriptions.content.write' &&
        detail.result === 'ok' &&
        detail.revision === revAfterContent,
    ),
  );
  assert.ok(
    writeAudits.some(
      (detail) =>
        detail.method === 'subscriptions.update' &&
        detail.capability === 'subscriptions.write' &&
        detail.result === 'ok' &&
        detail.revision === revAfterMeta,
    ),
  );
  const denied = deniedEntries(h);
  const byMethod = new Map<string, number>();
  for (const detail of denied) byMethod.set(detail.method, (byMethod.get(detail.method) ?? 0) + 1);
  assert.equal(byMethod.get('subscriptions.update'), 1, '权限拒绝按插件+方法节流');
  for (const detail of denied) {
    assert.deepEqual(Object.keys(detail).sort(), [
      'method',
      'pluginId',
      'reason',
      'result',
      'version',
    ]);
    assert.equal(detail.reason, 'permission_denied');
  }
  const engineText = JSON.stringify(h.stub.state.subscriptions);
  assert.equal(engineText.includes('content-write-denied'), false);
  assert.equal(engineText.includes('MixedDenied'), false);
  assert.ok(engineWrites(h) >= 1);
}

test('AC-08 字段级权限矩阵：read/write/content.write 组合与拒绝无副作用', async (t) => {
  const h = await createSubscriptionHostHarness(t, {
    subscriptions: [
      {
        name: 'zz-perm-sub',
        source: 'local',
        content: 'perm-content',
        displayName: 'Perm',
      },
    ],
  });
  const id = subscriptionIdForName('zz-perm-sub');
  const base = (await h.call('subscriptions.get', { id })) as JsonRecord;
  await permissionMatrixReadOnly(h, id, base);
  const revAfterMeta = await permissionMatrixWriteOnly(h, id, base);
  const revAfterContent = await permissionMatrixContentOnly(h, id, revAfterMeta);
  await permissionMatrixWritePlusContent(h, id, revAfterContent);
  assertPermissionMatrixAudit(h, revAfterMeta, revAfterContent);
});

function upgradeManifest(version: string, hostApi: string[]) {
  return baseManifest({
    id: 'zz-perm-upgrade',
    version,
    permissions: {
      network: [],
      allowPrivateNetwork: false,
      hostApi: hostApi as never,
      publicHttp: false,
    },
  });
}

function assertUpgradePreview(previewData: JsonRecord): void {
  assert.equal(previewData.action, 'upgrade');
  assert.deepEqual(previewData.permissionAdded.hostApiAdded, ['subscriptions.content.write']);
  assert.equal(previewData.permissionAdded.hasAdded, true);
  assert.ok(
    (previewData.permissionSummary as JsonRecord[]).some(
      (item) => item.key === 'subscriptions.content.write' && item.warn === true,
    ),
  );
}

async function assertUpgradeConfirm(
  ctx: Awaited<ReturnType<typeof createPluginHostContext>>,
  v2: Record<string, unknown>,
  entry: string,
): Promise<void> {
  const bytes = filesToZip(pluginFiles({ manifest: v2, entry }));
  const unconfirmed = await uploadUpgrade(ctx, 'zz-perm-upgrade', bytes);
  assert.equal(unconfirmed.statusCode, 409, unconfirmed.payload);
  const error = (unconfirmed.json() as { error: JsonRecord }).error;
  assert.equal(error.code, 'confirmation_required');
  assert.equal(error.details?.requiresPermissionConfirm, true);
  assert.equal(ctx.audit('plugin_host.permission_confirm').length, 0);
  const confirmed = await uploadUpgrade(ctx, 'zz-perm-upgrade', bytes, 'p.zip', {
    acknowledgePermissions: 'true',
  });
  assert.equal(confirmed.statusCode, 200, confirmed.payload);
  const detail = (confirmed.json() as { data: JsonRecord }).data;
  assert.equal(detail.version, '1.1.0');
  assert.ok(detail.permissionsFull.hostApi.includes('subscriptions.content.write'));
  const confirms = ctx.audit('plugin_host.permission_confirm');
  assert.equal(confirms.length, 1);
  assert.equal((confirms[0].detail as JsonRecord).fromVersion, '1.0.0');
}

test('AC-08 升级 manifest 新增 subscriptions.content.write 触发确认与权限差异', async (t) => {
  const ctx = await createPluginHostContext(t);
  const entry = `export async function activate() {}\nexport async function deactivate() {}\n`;
  const v1 = upgradeManifest('1.0.0', ['subscriptions.read', 'subscriptions.write']);
  assert.equal(
    (await installUpload(ctx, filesToZip(pluginFiles({ manifest: v1, entry })))).statusCode,
    201,
  );
  const v2 = upgradeManifest('1.1.0', [
    'subscriptions.read',
    'subscriptions.write',
    'subscriptions.content.write',
  ]);
  const preview = await previewUpload(ctx, filesToZip(pluginFiles({ manifest: v2, entry })));
  assert.equal(preview.statusCode, 200, preview.payload);
  assertUpgradePreview((preview.json() as { data: JsonRecord }).data);
  await assertUpgradeConfirm(ctx, v2, entry);
});

function assertSanitizeRevisions(): void {
  const sanitized = sanitizeAuditDetail({
    revision: 'rev_abc-123_XYZ',
    method: 'subscriptions.update',
    capability: 'subscriptions.content.write',
    targetType: 'subscription',
    targetId: 'sub_' + 'a'.repeat(43),
    result: 'ok',
    errorCategory: 'engine_unavailable',
  });
  assert.equal(sanitized.revision, 'rev_abc-123_XYZ');
  assert.equal(sanitized.method, 'subscriptions.update');
  assert.equal(sanitized.capability, 'subscriptions.content.write');
  assert.equal(sanitized.targetId, 'sub_' + 'a'.repeat(43));
  assert.equal(sanitizeAuditDetail({ revision: 'bad revision!' }).revision, undefined);
  assert.equal(sanitizeAuditDetail({ revision: 'x'.repeat(65) }).revision, undefined);
  assert.equal(sanitizeAuditDetail({ revision: 'a'.repeat(60) }).revision, 'a'.repeat(60));
  assert.equal(sanitizeAuditDetail({ revision: 7 }).revision, 7);
  assert.equal(sanitizeAuditDetail({ revision: 'rev\u0000x' }).revision, undefined);
}

async function assertAuditFailureDoesNotBreak(t: {
  after(fn: () => unknown): unknown;
}): Promise<void> {
  const h = await createSubscriptionHostHarness(t);
  const warnings: Array<{ message: string; context?: Record<string, unknown> }> = [];
  h.api.audit = createPluginHostAuditLogger({
    auditWriter: {
      write: () => {
        throw new Error('disk full /tmp/secret-path');
      },
    },
    logger: {
      child: () => ({
        warn: (message: string, context?: Record<string, unknown>) => {
          warnings.push({ message, context });
        },
      }),
    },
  });
  const created = (await createSubscriptionViaHost(h, 'zz-audit-fail', {
    content: 'SECRET-AUDIT-CONTENT',
  })) as JsonRecord;
  assert.equal(created.name, 'zz-audit-fail');
  const list = (await h.call('subscriptions.list')) as { items: JsonRecord[] };
  assert.equal(list.items.length, 1);
  assert.ok(warnings.some((item) => item.message.includes('审计写入失败')));
  const warningText = JSON.stringify(warnings);
  assert.equal(warningText.includes('SECRET-AUDIT-CONTENT'), false);
  assert.equal(warningText.includes('/tmp/secret-path'), false);
}

async function assertAuditWhitelistFields(t: { after(fn: () => unknown): unknown }): Promise<void> {
  const h2 = await createSubscriptionHostHarness(t);
  await createSubscriptionViaHost(h2, 'zz-audit-keys', { content: 'SECRET-KEY-CONTENT' });
  const id = subscriptionIdForName('zz-audit-keys');
  const rev = ((await h2.call('subscriptions.get', { id })) as JsonRecord).revision as string;
  await h2.call('subscriptions.update', {
    id,
    input: { displayName: '审计' },
    expectedRevision: rev,
  });
  const details = h2.audits
    .filter((row) => row.action === 'plugin_host.api_write')
    .map((row) => row.detail as JsonRecord);
  const allowed = new Set([
    'pluginId',
    'version',
    'method',
    'capability',
    'targetType',
    'targetId',
    'revision',
    'result',
    'errorCategory',
  ]);
  for (const detail of details) {
    for (const key of Object.keys(detail)) assert.equal(allowed.has(key), true, key);
  }
  const text = JSON.stringify(details);
  for (const leaked of ['SECRET-KEY-CONTENT', 'zz-audit-keys', '审计']) {
    assert.equal(text.includes(leaked), false, leaked);
  }
}

test('AC-12 审计字符串 revision 清洗、白名单字段与审计失败不影响业务', async (t) => {
  assertSanitizeRevisions();
  await assertAuditFailureDoesNotBreak(t);
  await assertAuditWhitelistFields(t);
});
