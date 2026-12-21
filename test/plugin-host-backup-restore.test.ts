import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildApp } from '../src/composition/fastify-app.js';
import { createBackup } from '../src/platform/backup.js';
import { openImmutableSnapshot } from '../src/platform/database-file.js';
import { initDb } from '../src/platform/db.js';
import { restoreBackup } from '../src/platform/restore.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { decryptConfig, loadSecretKey } from '../src/modules/plugin-host/config.js';
import { createSnapshot } from '../src/modules/plugin-host/snapshots.js';
import type { PluginHostService } from '../src/modules/plugin-host/service.js';
import {
  baseManifest,
  createPluginHostContext,
  filesToZip,
  installUpload,
  makeClock,
  pluginFiles,
} from './helpers/plugin-host-fixtures.ts';

const BACKUP_ENTRY = `
import fs from 'node:fs'; import path from 'node:path';
export async function activate() {
  fs.writeFileSync(path.join(process.env.PLUGIN_DATA_DIR, 'data.txt'), 'PLUGIN-DATA-1');
  fs.writeFileSync(path.join(process.env.PLUGIN_DATA_DIR, 'tmp', 'work.bin'), 'TMP-DATA');
  console.log('backup plugin log line');
}
export async function deactivate() {}
`;

const TIMINGS = {
  startTimeoutMs: 4000,
  healthIntervalMs: 0,
  healthTimeoutMs: 1000,
  stopGraceMs: 2000,
  rssPollMs: 100,
  autoRestartWindowMs: 600_000,
  npmTimeoutMs: 30_000,
};

function tempRoot(t: { after(fn: () => unknown): unknown }, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.chmodSync(dir, 0o700);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function decryptStoredToken(dataDir: string): string {
  const db = openImmutableSnapshot(path.join(dataDir, 'subdeck.db'));
  let cipher: string;
  try {
    const row = db
      .prepare('SELECT config_cipher FROM host_plugin_configs WHERE plugin_id = ?')
      .get('zz-bak') as { config_cipher: string };
    cipher = String(row.config_cipher);
  } finally {
    db.close();
  }
  const key = loadSecretKey(path.join(dataDir, 'secret.key'));
  const config = decryptConfig(key, cipher);
  return String(config.secrets.token);
}

async function openTargetHost(dataDir: string) {
  const { db } = initDb({ dataDir });
  const clock = makeClock();
  const app = await buildApp({
    db,
    dataDir,
    pluginHostClock: clock.now,
    pluginHostTimings: TIMINGS,
    pluginHostAutoUpdateIntervalMs: 0,
    pluginHostNotify: { emit: async () => ({ matched: 0, queued: 0 }) },
  });
  const service = (app.services as unknown as { pluginHost: PluginHostService }).pluginHost;
  return {
    db,
    service,
    close: async () => {
      await (app as unknown as { close(): Promise<unknown> }).close();
      db.close();
    },
  };
}

function assertBackupOutput(
  ctx: Awaited<ReturnType<typeof createPluginHostContext>>,
  backupDir: string,
) {
  assert.equal(fs.statSync(backupDir).mode & 0o777, 0o700);
  for (const name of ['subdeck.db', 'secret.key', 'manifest.json', 'SHA256SUMS']) {
    assert.equal(fs.statSync(path.join(backupDir, name)).mode & 0o777, 0o600, name);
  }
  const manifestJson = JSON.parse(
    fs.readFileSync(path.join(backupDir, 'manifest.json'), 'utf8'),
  ) as {
    plugins?: { present: boolean; files: number; bytes: number };
  };
  assert.ok(manifestJson.plugins);
  assert.equal(manifestJson.plugins?.present, true);
  const sums = fs.readFileSync(path.join(backupDir, 'SHA256SUMS'), 'utf8').trim().split('\n');
  const pluginSums = sums.filter(
    (line) => line.includes('  plugins/') || line.includes('  plugins-data/'),
  );
  assert.equal(pluginSums.length, manifestJson.plugins?.files);
  assert.ok(pluginSums.some((line) => line.endsWith('plugins/zz-bak/versions/1.0.0/plugin.json')));
  assert.ok(pluginSums.some((line) => line.endsWith('plugins-data/zz-bak/data.txt')));
  assert.equal(
    pluginSums.some(
      (line) => line.includes('.tmp-') || line.includes('/logs/') || line.includes('/tmp/'),
    ),
    false,
  );
  const exists = (rel: string) => fs.existsSync(path.join(backupDir, rel));
  assert.equal(exists('plugins/zz-bak/versions/1.0.0/plugin.json'), true);
  assert.equal(exists('plugins/zz-bak/versions/.tmp-dead'), false);
  assert.equal(exists('plugins-data/zz-bak/data.txt'), true);
  assert.equal(exists('plugins-data/zz-bak/logs'), false);
  assert.equal(exists('plugins-data/zz-bak/tmp'), false);
  assert.equal(exists('plugin-snapshots'), false);
  assert.equal(decryptStoredToken(backupDir), 'BACKUP-CONFIG-SECRET');
  const text = fs.readFileSync(path.join(backupDir, 'manifest.json'), 'utf8');
  assert.equal(text.includes(ctx.dataDir), false);
  assert.equal(text.includes('BACKUP-CONFIG-SECRET'), false);
}

test('新备份：包含 plugins/ 与 plugins-data/（排除 tmp/logs/快照/.tmp-*），清单与 SHA 校验覆盖', async (t) => {
  const ctx = await createPluginHostContext(t);
  const manifest = baseManifest({
    id: 'zz-bak',
    configSchema: [{ key: 'token', label: '令牌', type: 'password' }],
    configReload: 'live',
    permissions: { network: [], hostApi: ['log.write', 'config.read'] },
  });
  assert.equal(
    (await installUpload(ctx, filesToZip(pluginFiles({ manifest, entry: BACKUP_ENTRY }))))
      .statusCode,
    201,
  );
  const cfg = await ctx.request('PUT', '/api/v1/extensions/plugins/zz-bak/config', {
    body: { values: { token: 'BACKUP-CONFIG-SECRET' } },
  });
  assert.equal(cfg.statusCode, 200, cfg.payload);
  const dataRoot = path.join(ctx.dataDir, 'plugins-data', 'zz-bak');
  await ctx.waitFor(() => fs.existsSync(path.join(dataRoot, 'data.txt')));
  await ctx.waitFor(() => fs.existsSync(path.join(dataRoot, 'logs', 'plugin.log')));
  createSnapshot(ctx.dataDir, 'zz-bak', '1.0.0', ctx.clock.now);
  fs.mkdirSync(path.join(ctx.dataDir, 'plugins', 'zz-bak', 'versions', '.tmp-dead'), {
    recursive: true,
  });
  fs.writeFileSync(
    path.join(ctx.dataDir, 'plugins', 'zz-bak', 'versions', '.tmp-dead', 'x.txt'),
    'staging',
  );
  fs.mkdirSync(path.join(ctx.dataDir, 'substore'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(
    path.join(ctx.dataDir, 'substore', 'sentinel.txt'),
    'SUBSTORE-BACKUP-EXCLUDED-SENTINEL',
  );
  const backupRoot = tempRoot(t, 'subdeck-backup-l2-');
  const backupDir = path.join(backupRoot, 'bundle');
  const summary = createBackup({ dataDir: ctx.dataDir, backupDir, appVersion: '4.24.0' });
  assert.equal(summary.integrity.integrity, 'ok');
  assert.equal(summary.row_counts.host_plugins, 1);
  assert.equal(summary.row_counts.host_plugin_configs, 1);
  assertBackupOutput(ctx, backupDir);
  assert.equal(fs.existsSync(path.join(backupDir, 'substore')), false);
  const backupText = fs.readFileSync(path.join(backupDir, 'SHA256SUMS'), 'utf8');
  assert.equal(backupText.includes('substore'), false);
  assert.equal(backupText.includes('SUBSTORE-BACKUP-EXCLUDED-SENTINEL'), false);
});

function assertRestoredFiles(
  ctx: Awaited<ReturnType<typeof createPluginHostContext>>,
  target: string,
) {
  assert.equal(
    fs.readFileSync(path.join(target, 'secret.key'), 'utf8'),
    fs.readFileSync(path.join(ctx.dataDir, 'secret.key'), 'utf8'),
  );
  assert.equal(
    fs.existsSync(path.join(target, 'plugins', 'zz-bak', 'versions', '1.0.0', 'plugin.json')),
    true,
  );
  assert.equal(
    fs.statSync(path.join(target, 'plugins', 'zz-bak', 'versions', '1.0.0')).mode & 0o777,
    0o555,
  );
  assert.equal(
    fs.statSync(path.join(target, 'plugins', 'zz-bak', 'versions', '1.0.0', 'plugin.json')).mode &
      0o777,
    0o444,
  );
  assert.equal(
    fs.readFileSync(path.join(target, 'plugins-data', 'zz-bak', 'data.txt'), 'utf8'),
    'PLUGIN-DATA-1',
  );
  assert.equal(fs.existsSync(path.join(target, 'plugins-data', 'zz-bak', 'tmp')), false);
  assert.equal(fs.existsSync(path.join(target, 'plugins-data', 'zz-bak', 'logs')), false);
  assert.equal(decryptStoredToken(target), 'RESTORE-SECRET');
}

test('恢复新备份：插件目录/数据/加密配置一致并恢复运行；缺失版本目录置 version_missing 不自动运行', async (t) => {
  const ctx = await createPluginHostContext(t);
  const manifest = baseManifest({
    id: 'zz-bak',
    configSchema: [{ key: 'token', label: '令牌', type: 'password' }],
    configReload: 'live',
    permissions: { network: [], hostApi: ['log.write', 'config.read'] },
  });
  assert.equal(
    (await installUpload(ctx, filesToZip(pluginFiles({ manifest, entry: BACKUP_ENTRY }))))
      .statusCode,
    201,
  );
  assert.equal(
    (
      await ctx.request('PUT', '/api/v1/extensions/plugins/zz-bak/config', {
        body: { values: { token: 'RESTORE-SECRET' } },
      })
    ).statusCode,
    200,
  );
  await ctx.waitFor(() =>
    fs.existsSync(path.join(ctx.dataDir, 'plugins-data', 'zz-bak', 'data.txt')),
  );
  const backupRoot = tempRoot(t, 'subdeck-backup-restore-');
  const backupDir = path.join(backupRoot, 'bundle');
  createBackup({ dataDir: ctx.dataDir, backupDir, appVersion: '4.24.0' });
  const targetParent = tempRoot(t, 'subdeck-restore-target-');
  const target = path.join(targetParent, 'data');
  fs.mkdirSync(target, { mode: 0o700 });
  const restored = restoreBackup({ backupDir, dataDir: target });
  assert.equal(restored.restored, true);
  assert.equal(restored.pre_restore, null);
  assert.equal(restored.integrity, 'ok');
  assert.equal(restored.row_counts.host_plugins, 1);
  assertRestoredFiles(ctx, target);
  const host = await openTargetHost(target);
  try {
    await host.service.whenRecovered();
    const detail = host.service.get('zz-bak');
    assert.equal(detail.status, 'running');
    assert.equal(detail.version, '1.0.0');
    const view = host.service.getConfig('zz-bak');
    assert.equal(view.secrets.token.isSet, true);
    assert.equal(JSON.stringify(view).includes('RESTORE-SECRET'), false);
  } finally {
    await host.close();
  }
});

test('恢复备份缺失版本目录：插件置 error/version_missing 不自动运行，宿主不崩溃', async (t) => {
  const dataDir = tempRoot(t, 'subdeck-missing-ver-src-');
  generateSecretKey(path.join(dataDir, 'secret.key'));
  const source = await openTargetHost(dataDir);
  const manifest = baseManifest({ id: 'zz-bak', name: '缺版本插件' });
  const bytes = filesToZip(pluginFiles({ manifest, entry: BACKUP_ENTRY }));
  const sha = crypto.createHash('sha256').update(bytes).digest('hex');
  await source.service.install(
    { kind: 'upload', bytes, fileName: 'p.zip', expectedSha256: sha },
    { acknowledgeRisk: true },
  );
  await source.close();
  fs.rmSync(path.join(dataDir, 'plugins', 'zz-bak', 'versions', '1.0.0'), {
    recursive: true,
    force: true,
  });
  const backupRoot = tempRoot(t, 'subdeck-missing-ver-bak-');
  const backupDir = path.join(backupRoot, 'bundle');
  createBackup({ dataDir, backupDir });
  const target = path.join(tempRoot(t, 'subdeck-missing-ver-target-'), 'data');
  fs.mkdirSync(target, { mode: 0o700 });
  restoreBackup({ backupDir, dataDir: target });
  const host = await openTargetHost(target);
  try {
    await host.service.whenRecovered();
    const detail = host.service.get('zz-bak');
    assert.equal(detail.status, 'error');
    assert.equal(detail.lastError?.category, 'version_missing');
    assert.equal(host.service.list().items.length, 1);
  } finally {
    await host.close();
  }
});

test('恢复安全：篡改插件文件、符号链接、多余条目与目标非空均拒绝且不污染目标', async (t) => {
  const ctx = await createPluginHostContext(t);
  const manifest = baseManifest({ id: 'zz-bak' });
  assert.equal(
    (await installUpload(ctx, filesToZip(pluginFiles({ manifest, entry: BACKUP_ENTRY }))))
      .statusCode,
    201,
  );
  await ctx.waitFor(() =>
    fs.existsSync(path.join(ctx.dataDir, 'plugins-data', 'zz-bak', 'data.txt')),
  );
  const root = tempRoot(t, 'subdeck-restore-sec-');
  const backupDir = path.join(root, 'bundle');
  createBackup({ dataDir: ctx.dataDir, backupDir });
  const copies = (name: string) => {
    const copy = path.join(root, name);
    fs.cpSync(backupDir, copy, { recursive: true });
    return copy;
  };
  const tampered = copies('tampered');
  fs.appendFileSync(
    path.join(tampered, 'plugins', 'zz-bak', 'versions', '1.0.0', 'index.mjs'),
    '\n// evil',
  );
  const symlinked = copies('symlinked');
  fs.symlinkSync('/etc/passwd', path.join(symlinked, 'plugins-data', 'zz-bak', 'leak'));
  const extra = copies('extra');
  fs.writeFileSync(path.join(extra, 'plugins-data', 'zz-bak', 'evil.txt'), 'unlisted');
  const target = path.join(root, 'target');
  fs.mkdirSync(target, { mode: 0o700 });
  for (const dir of [tampered, symlinked, extra]) {
    assert.throws(
      () => restoreBackup({ backupDir: dir, dataDir: target }),
      (err: unknown) => Boolean((err as { code?: string }).code),
    );
    assert.equal(fs.existsSync(path.join(target, 'subdeck.db')), false);
    assert.equal(fs.existsSync(path.join(target, 'plugins')), false);
  }
  const ok = restoreBackup({ backupDir, dataDir: target });
  assert.equal(ok.restored, true);
  assert.throws(() => {
    try {
      restoreBackup({ backupDir, dataDir: target });
    } catch (err) {
      assert.equal((err as { code?: string }).code, 'RESTORE_TARGET_NOT_EMPTY');
      throw err;
    }
  });
  assert.equal(
    fs.existsSync(path.join(target, 'plugins', 'zz-bak', 'versions', '1.0.0', 'index.mjs')),
    true,
  );
  const forced = restoreBackup({ backupDir, dataDir: target, force: true });
  assert.equal(forced.restored, true);
  assert.ok(forced.pre_restore);
});

test('显示名随数据库备份与恢复保留（AC-08）', async (t) => {
  const ctx = await createPluginHostContext(t);
  const manifest = baseManifest({ id: 'zz-bak-disp' });
  assert.equal((await installUpload(ctx, filesToZip(pluginFiles({ manifest })))).statusCode, 201);
  const set = await ctx.request('PUT', '/api/v1/extensions/plugins/zz-bak-disp/display-name', {
    body: { displayName: '备份显示名' },
    remoteAddress: '203.0.113.95',
  });
  assert.equal(set.statusCode, 200, set.payload);
  const backupRoot = tempRoot(t, 'subdeck-backup-dn-');
  const backupDir = path.join(backupRoot, 'bundle');
  createBackup({ dataDir: ctx.dataDir, backupDir, appVersion: '4.24.0' });
  const targetParent = tempRoot(t, 'subdeck-restore-dn-');
  const target = path.join(targetParent, 'data');
  fs.mkdirSync(target, { mode: 0o700 });
  const restored = restoreBackup({ backupDir, dataDir: target });
  assert.equal(restored.restored, true);
  const host = await openTargetHost(target);
  try {
    const detail = host.service.get('zz-bak-disp');
    assert.equal(detail.displayName, '备份显示名');
    assert.equal(detail.name, '测试插件');
  } finally {
    await host.close();
  }
});
