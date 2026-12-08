/*
 * 本地备份管线（R05/R06）：VACUUM INTO 快照（复用 platform/backup）+ 单文件 tar.gz +
 * 可选 AES-256-GCM 加密；临时文件 0600、工作目录 0700、fsync 后原子 rename；失败清理，
 * 不发布半成品。包内只含 subdeck.db / secret.key / manifest.json / SHA256SUMS。
 */
import crypto from 'node:crypto';
import path from 'node:path';
import { createBackup } from '../../platform/backup.js';
import { createTarGz } from './tar.js';
import { encryptFile, BackupCryptoError } from './encryption.js';
import { defaultFsOps } from './fs-ops.js';
import { TEMP_PREFIX, WORK_PREFIX } from './constants.js';

export class BackupRunError extends Error {
  constructor(stage, category, message) {
    super(message);
    this.name = 'BackupRunError';
    this.stage = stage;
    this.category = category;
  }
}

function writeFully(fsOps, fd, buffer) {
  let offset = 0;
  while (offset < buffer.length) {
    offset += fsOps.writeSync(fd, buffer, offset, buffer.length - offset, null);
  }
}

function writeFileExclusive(fsOps, target, data) {
  const fd = fsOps.openSync(target, 'wx', 0o600);
  try {
    writeFully(fsOps, fd, data);
    fsOps.fsyncSync(fd);
  } finally {
    fsOps.closeSync(fd);
  }
  try {
    fsOps.chmodSync(target, 0o600);
  } catch {
    /* ignore */
  }
}

function fsCategory(err) {
  const code = String(err?.code || '');
  if (code === 'ENOSPC' || code === 'EDQUOT') return 'disk_full';
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS' || code === 'ENOTDIR') {
    return 'permission';
  }
  return '';
}

/** 平台备份错误 → 固定类别（不回显路径/密文）。 */
export function categorizeBackupError(err) {
  const fsMapped = fsCategory(err?.cause) || fsCategory(err);
  if (fsMapped) return { stage: 'local', category: fsMapped };
  const code = String(err?.code || err?.cause?.code || '');
  if (
    code === 'SECRET_KEY_MISSING' ||
    code === 'SECRET_KEY_INVALID' ||
    code === 'SECRET_KEY_MISMATCH'
  ) {
    return { stage: 'local', category: 'key_missing' };
  }
  if (code === 'BACKUP_INTEGRITY_FAILED') return { stage: 'local', category: 'integrity' };
  if (code === 'BACKUP_PATH_INVALID' || code === 'BACKUP_TARGET_EXISTS') {
    return { stage: 'local', category: 'permission' };
  }
  if (code === 'BACKUP_SOURCE_INVALID' || code === 'BACKUP_SNAPSHOT_FAILED') {
    return { stage: 'local', category: code === 'BACKUP_SNAPSHOT_FAILED' ? 'snapshot' : 'busy' };
  }
  if (code.startsWith?.('SQLITE_')) return { stage: 'local', category: 'busy' };
  return { stage: 'local', category: 'unknown' };
}

function utcStamp(ms) {
  return new Date(ms)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
}

/** 最终文件名：不断言唯一，靠随机后缀 + 目标存在检查避免覆盖。 */
export function buildFinalName({
  nowMs,
  encrypted,
  suffix = crypto.randomBytes(3).toString('hex'),
}) {
  return `subdeck-backup-${utcStamp(nowMs)}-${suffix}.tar.gz${encrypted ? '.enc' : ''}`;
}

function readBundleEntries(fsOps, bundleDir) {
  const names = ['subdeck.db', 'secret.key', 'manifest.json', 'SHA256SUMS'];
  const entries = [];
  for (const name of names) {
    const target = path.join(bundleDir, name);
    try {
      const stat = fsOps.lstatSync(target);
      if (stat.isSymbolicLink() || !stat.isFile()) continue;
      entries.push({ name, data: fsOps.readFileSync(target) });
    } catch {
      continue;
    }
  }
  if (!entries.some((entry) => entry.name === 'subdeck.db')) {
    throw new BackupRunError('local', 'snapshot', '备份快照缺少数据库');
  }
  return entries;
}

function syncDirectory(fsOps, dir) {
  try {
    const fd = fsOps.openSync(dir, 'r');
    try {
      fsOps.fsyncSync(fd);
    } finally {
      fsOps.closeSync(fd);
    }
  } catch {
    /* 目录 fsync 在部分文件系统不可用，不影响原子 rename 语义 */
  }
}

function chooseFinalPath({ localDir, nowMs, encrypted, fsOps }) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const filename = buildFinalName({ nowMs, encrypted });
    const finalPath = path.join(localDir, filename);
    try {
      fsOps.lstatSync(finalPath);
    } catch {
      return { finalPath, filename };
    }
  }
  throw new BackupRunError('local', 'permission', '备份目标已存在，拒绝覆盖');
}

function createWorkDir(localDir, fsOps) {
  const workDir = path.join(localDir, `${WORK_PREFIX}${crypto.randomBytes(6).toString('hex')}`);
  try {
    fsOps.mkdirSync(workDir, { recursive: false, mode: 0o700 });
    fsOps.chmodSync(workDir, 0o700);
  } catch {
    throw new BackupRunError('local', 'permission', '备份工作目录不可创建');
  }
  return workDir;
}

function createArchive({ dataDir, dbPath, appVersion, workDir, fsOps }) {
  const bundleDir = path.join(workDir, 'bundle');
  let info;
  try {
    info = createBackup({ dataDir, backupDir: bundleDir, dbPath, appVersion });
  } catch (err) {
    const mapped = categorizeBackupError(err);
    throw new BackupRunError(mapped.stage, mapped.category, '本地备份失败');
  }
  const entries = readBundleEntries(fsOps, bundleDir);
  const tarPath = path.join(
    workDir,
    `${TEMP_PREFIX}archive-${crypto.randomBytes(4).toString('hex')}.tar.gz`,
  );
  try {
    writeFileExclusive(fsOps, tarPath, createTarGz(entries));
  } catch (err) {
    throw new BackupRunError('local', fsCategory(err) || 'unknown', '写入临时备份包失败');
  }
  return { tarPath, info, bundleDir };
}

async function encryptArchive({ tarPath, workDir, passphrase, fsOps }) {
  const outputPath = path.join(
    workDir,
    `${TEMP_PREFIX}encrypted-${crypto.randomBytes(4).toString('hex')}.tar.gz.enc`,
  );
  try {
    await encryptFile({ inputPath: tarPath, outputPath, passphrase, fsOps });
  } catch (err) {
    if (err instanceof BackupCryptoError) {
      const category = err.code === 'passphrase' ? 'passphrase_missing' : 'encrypt_failed';
      throw new BackupRunError('encrypt', category, '加密备份包失败');
    }
    throw new BackupRunError('encrypt', 'encrypt_failed', '加密备份包失败');
  }
  fsOps.rmSync(tarPath, { force: true });
  return outputPath;
}

function publishArchive({ finalTemp, localDir, nowMs, encrypted, fsOps }) {
  const { finalPath, filename } = chooseFinalPath({ localDir, nowMs, encrypted, fsOps });
  try {
    fsOps.renameSync(finalTemp, finalPath);
  } catch (err) {
    throw new BackupRunError('local', fsCategory(err) || 'unknown', '发布备份包失败');
  }
  syncDirectory(fsOps, localDir);
  return { finalPath, filename };
}

function cleanupWork({ ws, fsOps }) {
  for (const temp of [ws.tarPath, ws.outputPath]) {
    if (!temp) continue;
    try {
      fsOps.rmSync(temp, { force: true });
    } catch {
      /* ignore */
    }
  }
  for (const dir of [ws.bundleDir, ws.workDir]) {
    if (!dir) continue;
    try {
      fsOps.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

/**
 * 生成一份本地备份包。
 * @returns {Promise<{ok:true, filename:string, path:string, sizeBytes:number,
 *          encrypted:boolean, warnings:Array<object>}>}
 * @throws {BackupRunError|BackupCryptoError}
 */
export async function runLocalBackup({
  dataDir,
  dbPath,
  localDir,
  encryptionEnabled = false,
  passphrase = null,
  appVersion = '',
  nowMs = Date.now(),
  fsOps = defaultFsOps,
}) {
  const ws = { workDir: '', bundleDir: '', tarPath: '', outputPath: '' };
  try {
    ws.workDir = createWorkDir(localDir, fsOps);
    const archive = createArchive({ dataDir, dbPath, appVersion, workDir: ws.workDir, fsOps });
    ws.bundleDir = archive.bundleDir;
    ws.tarPath = archive.tarPath;
    let finalTemp = archive.tarPath;
    if (encryptionEnabled) {
      if (!passphrase) throw new BackupRunError('encrypt', 'passphrase_missing', '加密口令未配置');
      ws.outputPath = await encryptArchive({
        tarPath: archive.tarPath,
        workDir: ws.workDir,
        passphrase,
        fsOps,
      });
      ws.tarPath = '';
      finalTemp = ws.outputPath;
    }
    const { finalPath, filename } = publishArchive({
      finalTemp,
      localDir,
      nowMs,
      encrypted: encryptionEnabled,
      fsOps,
    });
    ws.outputPath = '';
    ws.tarPath = '';
    const stat = fsOps.statSync(finalPath);
    return {
      ok: true,
      filename,
      path: finalPath,
      sizeBytes: Number(stat.size) || 0,
      encrypted: encryptionEnabled,
      warnings: Array.isArray(archive.info?.warnings) ? archive.info.warnings : [],
    };
  } finally {
    cleanupWork({ ws, fsOps });
  }
}

/** 清理上次进程遗留的本功能临时文件/工作目录（不碰最终包与其他文件）。 */
export function cleanupStaleTemp(localDir, fsOps = defaultFsOps) {
  let entries;
  try {
    entries = fsOps.readdirSync(localDir, { withFileTypes: true });
  } catch {
    return { removed: 0 };
  }
  let removed = 0;
  for (const entry of entries) {
    const name = typeof entry === 'string' ? entry : entry.name;
    if (!name.startsWith(TEMP_PREFIX) && !name.startsWith(WORK_PREFIX)) continue;
    const target = path.join(localDir, name);
    try {
      const stat = fsOps.lstatSync(target);
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory() || stat.isFile()) {
        fsOps.rmSync(target, { recursive: true, force: true });
        removed += 1;
      }
    } catch {
      /* ignore */
    }
  }
  return { removed };
}
