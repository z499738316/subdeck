import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runLocalBackup } from '../src/modules/backup/pipeline.js';
import { restoreBackup } from '../src/platform/restore.js';
import { openImmutableSnapshot } from '../src/platform/database-file.js';
import {
  baseManifest,
  createPluginHostContext,
  filesToZip,
  installUpload,
  pluginFiles,
} from './helpers/plugin-host-fixtures.ts';

const ENTRY = `
import fs from 'node:fs'; import path from 'node:path';
export async function activate() {
  fs.writeFileSync(path.join(process.env.PLUGIN_DATA_DIR, 'data.txt'), 'PIPELINE-DATA');
  console.log('pipeline log');
}
export async function deactivate() {}
`;

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const CLI = path.join(REPO_ROOT, 'dist', 'scripts', 'backup-decrypt.js');
const PASS = 'pipeline-passphrase-123';

function tempDir(t: { after(fn: () => unknown): unknown }, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.chmodSync(dir, 0o700);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function assertDecryptedOutput(out: string) {
  assert.equal(fs.statSync(out).mode & 0o777, 0o700);
  assert.equal(
    fs.readdirSync(out).some((name) => name.startsWith('.subdeck-restore-')),
    false,
  );
  const pluginJson = path.join(out, 'plugins', 'zz-pipe', 'versions', '1.0.0', 'plugin.json');
  const dataFile = path.join(out, 'plugins-data', 'zz-pipe', 'data.txt');
  assert.equal(fs.existsSync(pluginJson), true);
  assert.equal(fs.readFileSync(dataFile, 'utf8'), 'PIPELINE-DATA');
  assert.equal(fs.statSync(dataFile).mode & 0o777, 0o600);
  assert.equal(fs.existsSync(path.join(out, 'plugins-data', 'zz-pipe', 'logs')), false);
  assert.equal(fs.existsSync(path.join(out, 'plugin-snapshots')), false);
  assert.equal(fs.existsSync(path.join(out, 'substore')), false);
  const manifestJson = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8')) as {
    plugins?: { present: boolean; files: number };
  };
  assert.equal(manifestJson.plugins?.present, true);
  assert.ok((manifestJson.plugins?.files || 0) >= 3);
  const db = openImmutableSnapshot(path.join(out, 'subdeck.db'));
  try {
    const count = db.prepare('SELECT COUNT(*) AS n FROM host_plugins').get() as { n: number };
    assert.equal(Number(count.n), 1);
  } finally {
    db.close();
  }
}

test('自动备份包与离线解密：包含嵌套插件条目，解密后可直接恢复元数据/目录/数据', async (t) => {
  const ctx = await createPluginHostContext(t);
  const manifest = baseManifest({ id: 'zz-pipe' });
  assert.equal(
    (await installUpload(ctx, filesToZip(pluginFiles({ manifest, entry: ENTRY })))).statusCode,
    201,
  );
  await ctx.waitFor(() =>
    fs.existsSync(path.join(ctx.dataDir, 'plugins-data', 'zz-pipe', 'data.txt')),
  );
  await ctx.waitFor(() =>
    fs.existsSync(path.join(ctx.dataDir, 'plugins-data', 'zz-pipe', 'logs', 'plugin.log')),
  );
  fs.mkdirSync(path.join(ctx.dataDir, 'substore'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(
    path.join(ctx.dataDir, 'substore', 'sentinel.txt'),
    'SUBSTORE-PIPE-EXCLUDED-SENTINEL',
  );
  const localDir = tempDir(t, 'subdeck-pipe-backup-');
  const result = await runLocalBackup({
    dataDir: ctx.dataDir,
    localDir,
    encryptionEnabled: true,
    passphrase: PASS,
    appVersion: '4.24.0',
    nowMs: Date.now(),
  });
  assert.equal(result.encrypted, true);
  assert.match(result.filename, /\.tar\.gz\.enc$/);
  const pack = path.join(localDir, result.filename);
  assert.equal(fs.statSync(pack).mode & 0o777, 0o600);
  const outParent = tempDir(t, 'subdeck-pipe-decrypt-');
  const out = path.join(outParent, 'restored');
  const env = { ...process.env, BACKUP_PASSPHRASE: PASS };
  const cli = spawnSync(process.execPath, [CLI, pack, out], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env,
  });
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(cli.stdout.includes('解密与校验完成'), true);
  assertDecryptedOutput(out);
  const targetParent = tempDir(t, 'subdeck-pipe-target-');
  const target = path.join(targetParent, 'data');
  fs.mkdirSync(target, { mode: 0o700 });
  const restored = restoreBackup({ backupDir: out, dataDir: target });
  assert.equal(restored.restored, true);
  assert.equal(restored.row_counts.host_plugins, 1);
  assert.equal(
    fs.readFileSync(path.join(target, 'plugins-data', 'zz-pipe', 'data.txt'), 'utf8'),
    'PIPELINE-DATA',
  );
});
