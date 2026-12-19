import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createBackup } from '../src/platform/backup.js';
import { initDb } from '../src/platform/db.js';
import { restoreBackup } from '../src/platform/restore.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { DEFAULT_TIMINGS } from '../src/modules/plugin-host/runtime.js';
import { createSubscriptionsServices } from '../src/modules/b3b/subscriptions/service.js';
import type { SubstoreClient } from '../src/modules/b3b/substore-client.js';
import { subscriptionIdForName } from '../src/modules/b3b/subscription-id.js';
import {
  baseManifest,
  createPluginHostContext,
  filesToZip,
  installUpload,
  pluginFiles,
} from './helpers/plugin-host-fixtures.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试读取宽松 JSON 响应
type JsonRecord = Record<string, any>;

function tempDir(t: { after(fn: () => unknown): unknown }, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.chmodSync(dir, 0o700);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function dataOf(res: { payload: string }) {
  return (JSON.parse(res.payload) as { data: JsonRecord }).data;
}

test('G2 生命周期默认限额与可注入 start_timeout', async (t) => {
  assert.equal(DEFAULT_TIMINGS.startTimeoutMs, 10_000);
  assert.equal(DEFAULT_TIMINGS.healthIntervalMs, 30_000);
  assert.equal(DEFAULT_TIMINGS.healthTimeoutMs, 3_000);
  assert.equal(DEFAULT_TIMINGS.stopGraceMs, 5_000);
  assert.equal(DEFAULT_TIMINGS.autoRestartWindowMs, 600_000);
  const ctx = await createPluginHostContext(t, {
    timings: {
      startTimeoutMs: 200,
      healthIntervalMs: 0,
      healthTimeoutMs: 1000,
      stopGraceMs: 2000,
      rssPollMs: 100,
      autoRestartWindowMs: 600_000,
      npmTimeoutMs: 30_000,
    },
  });
  const entry = `export async function activate() { await new Promise(() => {}); }\nexport async function deactivate() {}\n`;
  const manifest = baseManifest({ id: 'zz-start-timeout' });
  const started = Date.now();
  const res = await installUpload(ctx, filesToZip(pluginFiles({ manifest, entry })));
  assert.ok(Date.now() - started < 4000);
  assert.equal(res.statusCode, 201, res.payload);
  const detail = dataOf(res);
  assert.equal(detail.status, 'error');
  assert.equal(detail.lastError.category, 'start_timeout');
});

test('G2 停止宽限：deactivate 阻塞时按 stopGraceMs 强杀并回收，关闭预算内完成', async (t) => {
  const ctx = await createPluginHostContext(t, {
    timings: {
      startTimeoutMs: 4000,
      healthIntervalMs: 0,
      healthTimeoutMs: 1000,
      stopGraceMs: 250,
      rssPollMs: 100,
      autoRestartWindowMs: 600_000,
      npmTimeoutMs: 30_000,
    },
  });
  const entry = `export async function activate() {}\nexport async function deactivate() { await new Promise(() => {}); }\n`;
  const manifest = baseManifest({ id: 'zz-stop-grace' });
  assert.equal(
    (await installUpload(ctx, filesToZip(pluginFiles({ manifest, entry })))).statusCode,
    201,
  );
  const started = Date.now();
  const stop = await ctx.request('POST', '/api/v1/extensions/plugins/zz-stop-grace/actions/stop');
  assert.equal(stop.statusCode, 200, stop.payload);
  assert.ok(Date.now() - started < 2500, 'stop must force kill after grace');
  assert.equal(dataOf(stop).status, 'stopped');

  const entry2 = `export async function activate() {}\nexport async function deactivate() { await new Promise(() => {}); }\n`;
  const manifest2 = baseManifest({ id: 'zz-close-budget' });
  assert.equal(
    (await installUpload(ctx, filesToZip(pluginFiles({ manifest: manifest2, entry: entry2 }))))
      .statusCode,
    201,
  );
  const closeStarted = Date.now();
  await (ctx.app as unknown as { close(): Promise<void> }).close();
  assert.ok(Date.now() - closeStarted < 3500, 'host close must stay within budget');
  // 已手动 close，避免 fixture after 再次 close 出错
  (ctx.app as unknown as { close: () => Promise<void> }).close = async () => undefined;
});

test('G2 自动重启窗口按注入时钟：窗口内不重启，超过 10 分钟后允许再次重启', async (t) => {
  const ctx = await createPluginHostContext(t);
  const manifest = baseManifest({ id: 'zz-auto-window' });
  const entry = `
import fs from 'node:fs';
import path from 'node:path';
const flag = path.join(process.env.PLUGIN_DATA_DIR, 'crash');
export async function activate() {
  setInterval(() => {
    try {
      if (fs.existsSync(flag)) {
        fs.unlinkSync(flag);
        process.exit(1);
      }
    } catch {}
  }, 40).unref();
}
export async function deactivate() {}
`;
  const installed = await installUpload(ctx, filesToZip(pluginFiles({ manifest, entry })));
  assert.equal(installed.statusCode, 201, installed.payload);
  const settings = await ctx.request('PUT', '/api/v1/extensions/plugins/zz-auto-window/settings', {
    body: { autoRestart: true },
  });
  assert.equal(settings.statusCode, 200, settings.payload);
  const dataDir = path.join(ctx.dataDir, 'plugins-data', 'zz-auto-window');
  const flag = path.join(dataDir, 'crash');
  const autoStarts = () =>
    ctx.audit('plugin_host.start').filter((row) => (row.detail as JsonRecord).auto === true).length;
  fs.writeFileSync(flag, '1');
  await ctx.waitFor(() => autoStarts() >= 1, { timeoutMs: 6000 });
  await ctx.waitFor(async () => {
    const d = dataOf(await ctx.request('GET', '/api/v1/extensions/plugins/zz-auto-window'));
    return d.status === 'running';
  });
  fs.writeFileSync(flag, '1');
  await ctx.waitFor(async () => {
    const d = dataOf(await ctx.request('GET', '/api/v1/extensions/plugins/zz-auto-window'));
    return d.status === 'error';
  });
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(autoStarts(), 1, 'within window must not auto restart again');
  ctx.clock.advance(600_001);
  const start = await ctx.request(
    'POST',
    '/api/v1/extensions/plugins/zz-auto-window/actions/start',
  );
  assert.equal(start.statusCode, 200, start.payload);
  // 手动启动重置窗口；再次崩溃后应允许自动重启一次
  fs.writeFileSync(flag, '1');
  await ctx.waitFor(() => autoStarts() >= 2, { timeoutMs: 6000 });
  assert.ok(autoStarts() >= 2);
});

test('G3 旧 4 条目备份：无插件目录时归档恰为 4 条目，新代码恢复自动补 011 且 L2 为空', async (t) => {
  const dataDir = tempDir(t, 'subdeck-old4-src-');
  generateSecretKey(path.join(dataDir, 'secret.key'));
  const source = initDb({ dataDir });
  source.db.exec(
    "DROP TABLE host_plugin_configs; DROP TABLE host_plugin_versions; DROP TABLE host_plugins; DELETE FROM schema_migrations WHERE version = '011';",
  );
  source.db.close();
  const backupRoot = tempDir(t, 'subdeck-old4-bak-');
  const backupDir = path.join(backupRoot, 'bundle');
  createBackup({ dataDir, backupDir, appVersion: '4.24.0' });
  const entries = fs
    .readdirSync(backupDir)
    .filter((name) => name !== '.backup-tmp-')
    .sort();
  assert.deepEqual(entries, ['SHA256SUMS', 'manifest.json', 'secret.key', 'subdeck.db']);
  const manifest = JSON.parse(fs.readFileSync(path.join(backupDir, 'manifest.json'), 'utf8')) as {
    plugins?: unknown;
  };
  assert.equal(manifest.plugins, undefined);
  const target = path.join(tempDir(t, 'subdeck-old4-dst-'), 'data');
  fs.mkdirSync(target, { mode: 0o700 });
  const restored = restoreBackup({ backupDir, dataDir: target });
  assert.equal(restored.restored, true);
  const { db, applied } = initDb({ dataDir: target });
  try {
    assert.deepEqual(
      applied.map((item) => item.version),
      ['011'],
    );
    const count = db.prepare('SELECT COUNT(*) AS n FROM host_plugins').get() as { n: number };
    assert.equal(Number(count.n), 0);
    // 4.26.0 起 L1 表随迁移 012 drop，不再可查询。
    const l1Left = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('plugins', 'plugin_aggregate_bindings')",
      )
      .all();
    assert.equal(l1Left.length, 0);
  } finally {
    db.close();
  }
});

function makeTriggerSubstore(calls: string[]) {
  const record = (name: string) => async () => {
    calls.push(name);
    return name === 'listSubscriptions' ? [{ name: 'zz-sub-a' }, { name: 'zz-other' }] : [];
  };
  return {
    configured: true,
    baseUrl: 'http://127.0.0.1:1',
    request: async () => {
      calls.push('request');
      return '';
    },
    requestJson: async () => {
      calls.push('requestJson');
      return {};
    },
    parseList: async () => {
      calls.push('parseList');
      return [];
    },
    listSubscriptions: async () => {
      calls.push('listSubscriptions');
      return [{ name: 'zz-sub-a' }, { name: 'zz-other' }];
    },
    listCollections: record('listCollections'),
    subscriptionNames: async () => new Set(['zz-sub-a', 'zz-other']),
    collectionNames: async () => new Set(),
  } as unknown as SubstoreClient;
}

function seedTriggerAggregate(db: ReturnType<typeof initDb>['db'], name: string): number {
  const agg = db
    .prepare(
      `INSERT INTO aggregates (slug, name, collection, rule_ids, rule_policies, options, enabled, revision, created_at, updated_at, kind, config, hidden)
       VALUES ('zz-trig-agg', '触发聚合', '', '[]', '{}', '{}', 1, 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'substore', ?, 0)`,
    )
    .run(JSON.stringify({ subscriptions: [name] }));
  const aggregateId = Number(agg.lastInsertRowid);
  db.prepare(
    `INSERT INTO subscription_content_cache (aggregate_id, format_id, signature, content, cached_at)
     VALUES (?, 'mihomo', 'sig', 'cached-content', '2026-01-01T00:00:00.000Z')`,
  ).run(aggregateId);
  return aggregateId;
}

async function assertTriggerSyncBehavior(
  service: ReturnType<typeof createSubscriptionsServices>,
  db: ReturnType<typeof initDb>['db'],
  id: string,
  aggregateId: number,
  calls: string[],
) {
  await assert.rejects(
    () => service.triggerSync(subscriptionIdForName('zz-missing')),
    (err: unknown) =>
      (err as { status?: number; extra?: { code?: string } })?.status === 404 &&
      (err as { extra?: { code?: string } })?.extra?.code === 'not_found',
  );
  await assert.rejects(
    () => service.triggerSync('not-an-id'),
    (err: unknown) =>
      (err as { status?: number; extra?: { code?: string } })?.status === 422 &&
      (err as { extra?: { code?: string } })?.extra?.code === 'invalid_params',
  );
  const result = await service.triggerSync(id);
  assert.deepEqual(result, { ok: true, id, synced: true });
  const rows = db
    .prepare('SELECT COUNT(*) AS n FROM subscription_content_cache WHERE aggregate_id = ?')
    .get(aggregateId) as { n: number };
  assert.equal(Number(rows.n), 0, '引用聚合内容快照必须清空');
  assert.ok(calls.includes('listSubscriptions'));
  assert.equal(calls.includes('listCollections'), false);
  assert.equal(calls.includes('requestJson'), false);
}

test('G4 生产 subscriptions.triggerSync 按真实订阅 ID 清理引用快照，不抓远程也不回退聚合', async (t) => {
  const dataDir = tempDir(t, 'subdeck-trig-');
  generateSecretKey(path.join(dataDir, 'secret.key'));
  const { db } = initDb({ dataDir });
  t.after(() => db.close());
  const name = 'zz-sub-a';
  const id = subscriptionIdForName(name);
  const aggregateId = seedTriggerAggregate(db, name);
  const calls: string[] = [];
  const crypto = {
    encryptSecret: (plain: string) => plain,
    decryptSecret: (value: string) => value,
  };
  const service = createSubscriptionsServices({ db, crypto, substore: makeTriggerSubstore(calls) });
  try {
    await assertTriggerSyncBehavior(service, db, id, aggregateId, calls);
  } finally {
    service.dispose();
  }
});

test('N-02 重启失败安全类别/固定文案：原生 fs 错误不透传宿主路径', async (t) => {
  const ctx = await createPluginHostContext(t);
  const id = 'zz-restart-err';
  const manifest = baseManifest({
    id,
    configSchema: [{ key: 'name', label: '名称', type: 'string' }],
  });
  const installed = await installUpload(ctx, filesToZip(pluginFiles({ manifest })));
  assert.equal(installed.statusCode, 201, installed.payload);
  const stop = await ctx.request('POST', `/api/v1/extensions/plugins/${id}/actions/stop`);
  assert.equal(stop.statusCode, 200, stop.payload);
  const dataPath = path.join(ctx.dataDir, 'plugins-data', id);
  fs.rmSync(dataPath, { recursive: true, force: true });
  fs.writeFileSync(dataPath, 'not-a-directory');
  const saved = await ctx.request('PUT', `/api/v1/extensions/plugins/${id}/config`, {
    body: { values: { name: 'x' }, restart: true },
  });
  assert.equal(saved.statusCode, 200, saved.payload);
  const data = dataOf(saved);
  assert.deepEqual(data.restartError, { code: 'internal', message: '服务暂时不可用' });
  assert.equal(saved.payload.includes(ctx.dataDir), false);
  assert.equal(saved.payload.includes('/tmp'), false);
});
