/*
 * AC-04 加密开关/口令来源/强度/未加密警告与 AC-05 加密包格式（服务端部分）。
 * 口令只来自注入 env 的 BACKUP_PASSPHRASE；失败关闭绝不降级；扫描 DB/审计/通知/响应。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { closeB3b } from './helpers/b3b-app.ts';
import {
  backupFiles,
  createBackupApp,
  entriesMap,
  readPackageEntries,
} from './helpers/backup-app.ts';
import { decryptFile, parseHeader } from '../src/modules/backup/encryption.js';
import { SETTINGS_CIPHERTEXT_KEYS } from '../src/platform/crypto.js';

const PASS = 'test-passphrase-123456';

type BackupAppOptions = {
  withSecretKey?: boolean;
  env?: Record<string, string | undefined>;
  notify?: (payload: unknown) => unknown;
};

type BackupRequestOptions = {
  body?: unknown;
};

type BackupContext = Omit<Awaited<ReturnType<typeof createBackupApp>>, 'request'> & {
  request: (
    method: string,
    url: string,
    options?: BackupRequestOptions,
  ) => Promise<{ statusCode: number; payload: string }>;
};

type PayloadResponse = {
  payload: string;
};

type BackupAuto = NonNullable<BackupContext['backupAuto']>;

function backupAutoOf(ctx: BackupContext): BackupAuto {
  const service = ctx.backupAuto;
  assert.ok(service, 'backupAuto 必须存在');
  return service;
}

function json(response: PayloadResponse) {
  return JSON.parse(response.payload);
}

async function save(ctx: BackupContext, body: Record<string, unknown>) {
  const res = await ctx.request('PUT', '/api/v1/settings/backup/auto', { body });
  assert.equal(res.statusCode, 200, res.payload);
  return json(res).data;
}

function headerOf(file: string) {
  const buffer = fs.readFileSync(file);
  return { buffer, header: parseHeader(buffer.subarray(0, 64)) };
}

test('AC-04 加密包：单文件 .enc、无明文、每次新 salt/nonce、可解密还原四件', async (t) => {
  const env: Record<string, string | undefined> = { BACKUP_PASSPHRASE: PASS };
  const notices: unknown[] = [];
  const ctx = (await createBackupApp({
    env,
    notify: (payload) => notices.push(payload),
  } as BackupAppOptions)) as BackupContext;
  t.after(() => closeB3b(ctx));
  assert.ok(ctx.key, '夹具必须生成 secret.key');
  await save(ctx, { encryptionEnabled: true, localRetention: 5 });
  const first = await backupAutoOf(ctx).runNow({ source: 'manual' });
  const second = await backupAutoOf(ctx).runNow({ source: 'manual' });
  assert.equal(first.outcome, 'succeeded');
  assert.equal(second.outcome, 'succeeded');
  assert.ok(first.filename, '成功备份必须有文件名');
  assert.ok(second.filename, '成功备份必须有文件名');
  assert.ok(first.filename.endsWith('.tar.gz.enc'));
  assert.ok(second.filename.endsWith('.tar.gz.enc'));
  const files = backupFiles(ctx.backupDir);
  assert.equal(files.length, 2);
  for (const name of files) assert.match(name, /\.tar\.gz\.enc$/);

  const one = headerOf(path.join(ctx.backupDir, first.filename));
  const two = headerOf(path.join(ctx.backupDir, second.filename));
  assert.equal(one.buffer.subarray(0, 8).toString(), 'SDBAKENC');
  assert.notDeepEqual(one.header.salt, two.header.salt);
  assert.notDeepEqual(one.header.nonce, two.header.nonce);
  assert.ok(one.header.kdf.N >= 1 << 15, 'scrypt N 至少 2^15');
  assert.equal(one.header.kdf.r, 8);
  assert.equal(one.header.kdf.p, 1);
  assert.equal(one.header.kdf.keyLen, 32);
  assert.ok(!one.buffer.includes(Buffer.from('SQLite format 3\0')));
  assert.ok(!one.buffer.includes(Buffer.from(ctx.key)));
  assert.ok(!one.buffer.includes(Buffer.from(PASS)));

  const outDir = fs.mkdtempSync(path.join(ctx.dir, 'decrypt-'));
  const out = path.join(outDir, 'plain.tar.gz');
  await decryptFile({
    inputPath: path.join(ctx.backupDir, first.filename),
    outputPath: out,
    passphrase: PASS,
  });
  assert.equal(fs.statSync(out).mode & 0o777, 0o600);
  const entries = entriesMap(await readPackageEntries(out));
  assert.deepEqual(Object.keys(entries).sort(), [
    'SHA256SUMS',
    'manifest.json',
    'secret.key',
    'subdeck.db',
  ]);
  assert.equal(entries['secret.key'].equals(Buffer.from(ctx.key)), true);
  await assertWrongPasswordAndTamper(
    ctx,
    path.join(ctx.backupDir, first.filename),
    one.buffer,
    outDir,
  );
  assert.equal(notices.length, 2);
});

async function assertWrongPasswordAndTamper(
  ctx: BackupContext,
  encryptedFile: string,
  ciphertext: Buffer,
  outDir: string,
) {
  const wrong = path.join(outDir, 'wrong.tar.gz');
  await assert.rejects(
    decryptFile({
      inputPath: encryptedFile,
      outputPath: wrong,
      passphrase: 'wrong-passphrase-123',
    }),
    (err) => (err as { code?: string }).code === 'auth',
  );
  assert.equal(fs.existsSync(wrong), false, '错误口令不得留下明文');
  const tampered = path.join(outDir, 'tampered.tar.gz.enc');
  const raw = Buffer.from(ciphertext);
  raw[100] ^= 0xff;
  fs.writeFileSync(tampered, raw);
  const tamperedOut = path.join(outDir, 'tampered.tar.gz');
  await assert.rejects(
    decryptFile({ inputPath: tampered, outputPath: tamperedOut, passphrase: PASS }),
    (err) => (err as { code?: string }).code === 'auth',
  );
  assert.equal(fs.existsSync(tamperedOut), false);
  fs.rmSync(outDir, { recursive: true, force: true });
}

test('AC-04 运行期口令缺失/过弱：失败关闭、不生成未加密包、恢复后成功', async (t) => {
  const env: Record<string, string | undefined> = { BACKUP_PASSPHRASE: PASS };
  const ctx = (await createBackupApp({ env } as BackupAppOptions)) as BackupContext;
  t.after(() => closeB3b(ctx));
  await save(ctx, { encryptionEnabled: true });
  const ok = await backupAutoOf(ctx).runNow({ source: 'manual' });
  assert.equal(ok.outcome, 'succeeded');
  const before = backupFiles(ctx.backupDir);
  assert.equal(before.length, 1);
  assert.ok(before[0].endsWith('.enc'));

  delete env.BACKUP_PASSPHRASE;
  const missing = await backupAutoOf(ctx).runNow({ source: 'manual' });
  assert.equal(missing.outcome, 'failed');
  assert.equal(missing.stage, 'encrypt');
  assert.equal(missing.category, 'passphrase_missing');
  assert.deepEqual(backupFiles(ctx.backupDir), before, '不得生成未加密包，也不得删除旧包');
  const status = backupAutoOf(ctx).statusView();
  assert.equal(status.state, 'failed');
  assert.equal(status.recentRuns[0].stage, 'encrypt');

  env.BACKUP_PASSPHRASE = 'short';
  const weak = await backupAutoOf(ctx).runNow({ source: 'manual' });
  assert.equal(weak.category, 'passphrase_weak');
  assert.deepEqual(backupFiles(ctx.backupDir), before);

  env.BACKUP_PASSPHRASE = PASS;
  const recovered = await backupAutoOf(ctx).runNow({ source: 'manual' });
  assert.equal(recovered.outcome, 'succeeded');
  assert.equal(backupFiles(ctx.backupDir).length, 2);
});

test('AC-04 关闭加密：新包为 .tar.gz，旧 .enc 保留且不重加密', async (t) => {
  const env: Record<string, string | undefined> = { BACKUP_PASSPHRASE: PASS };
  const ctx = (await createBackupApp({ env } as BackupAppOptions)) as BackupContext;
  t.after(() => closeB3b(ctx));
  await save(ctx, { encryptionEnabled: true });
  const encrypted = await backupAutoOf(ctx).runNow({ source: 'manual' });
  assert.ok(encrypted.filename, '成功备份必须有文件名');
  const encryptedPath = path.join(ctx.backupDir, encrypted.filename);
  const original = fs.readFileSync(encryptedPath);
  await save(ctx, { encryptionEnabled: false });
  const plain = await backupAutoOf(ctx).runNow({ source: 'manual' });
  assert.equal(plain.outcome, 'succeeded');
  assert.ok(plain.filename, '成功备份必须有文件名');
  assert.ok(plain.filename.endsWith('.tar.gz'));
  assert.ok(!plain.filename.endsWith('.enc'));
  assert.equal(fs.existsSync(encryptedPath), true);
  assert.equal(fs.readFileSync(encryptedPath).equals(original), true, '旧加密包不得重写');
});

test('AC-04 口令零泄露：DB/审计/通知/响应/错误体均无口令值', async (t) => {
  const env: Record<string, string | undefined> = { BACKUP_PASSPHRASE: PASS };
  const notices: unknown[] = [];
  const ctx = (await createBackupApp({
    env,
    notify: (payload) => notices.push(payload),
  } as BackupAppOptions)) as BackupContext;
  t.after(() => closeB3b(ctx));
  await save(ctx, { encryptionEnabled: true });
  const config = await ctx.request('GET', '/api/v1/settings/backup/auto');
  assert.ok(!config.payload.includes(PASS));
  assert.equal(json(config).data.passphrase, 'configured');
  const denied = await ctx.request('PUT', '/api/v1/settings/backup/auto', {
    body: { scheduleTime: '99:99' },
  });
  assert.equal(denied.statusCode, 422);
  assert.ok(!denied.payload.includes(PASS));
  await backupAutoOf(ctx).runNow({ source: 'manual' });
  const failed = await backupAutoOf(ctx).runNow({ source: 'manual' });
  assert.equal(failed.outcome, 'succeeded');
  const dump = JSON.stringify(ctx.db.prepare('SELECT key, value FROM settings').all());
  const audits = JSON.stringify(ctx.db.prepare('SELECT action, detail FROM audit_logs').all());
  const payloads = JSON.stringify(notices);
  assert.ok(!dump.includes(PASS), 'DB 不得含口令');
  assert.ok(!audits.includes(PASS), '审计不得含口令');
  assert.ok(!payloads.includes(PASS), '通知不得含口令');
  assert.ok(!payloads.includes(ctx.dir), '通知不得含绝对路径');
  assert.ok(SETTINGS_CIPHERTEXT_KEYS.includes('backup_remote_username_cipher'));
  assert.ok(SETTINGS_CIPHERTEXT_KEYS.includes('backup_remote_password_cipher'));
});
