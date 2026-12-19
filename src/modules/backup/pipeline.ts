/*
 * 本地备份管线（R05/R06）：VACUUM INTO 快照（复用 platform/backup）+ 单文件 tar.gz +
 * 可选 AES-256-GCM 加密；临时文件 0600、工作目录 0700、fsync 后原子 rename；失败清理，
 * 不发布半成品。包内只含 subdeck.db / secret.key / manifest.json / SHA256SUMS。
 */
import crypto from 'node:crypto';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { createBackup, resolvePluginBackupLimits } from '../../platform/backup.js';
import type { BackupWarning } from '../../platform/backup.js';
import { TarArchiveError, tarHeaderFor } from './tar.js';
import type { PluginBackupLimits } from './plugin-entries.js';
import { encryptFile, BackupCryptoError } from './encryption.js';
import { defaultFsOps } from './fs-ops.js';
import type { FsOps } from './fs-ops.js';
import { TEMP_PREFIX, WORK_PREFIX } from './constants.js';

export type ErrorCategory = { stage: string; category: string };
export type LocalBackupResult = {
  ok: true;
  filename: string;
  path: string;
  sizeBytes: number;
  encrypted: boolean;
  warnings: BackupWarning[];
};
export type RunLocalBackupInput = {
  dataDir: string;
  dbPath?: string;
  localDir: string;
  encryptionEnabled?: boolean;
  passphrase?: string | null;
  appVersion?: string;
  nowMs?: number;
  fsOps?: FsOps;
  pluginBackupLimits?: Partial<PluginBackupLimits>;
  signal?: AbortSignal;
};
type WorkState = { workDir: string; bundleDir: string; tarPath: string; outputPath: string };
type ErrorLike = { code?: unknown; cause?: ErrorLike | null } | null | undefined;

export class BackupRunError extends Error {
  declare stage: string;
  declare category: string;

  constructor(stage: string, category: string, message: string) {
    super(message);
    this.name = 'BackupRunError';
    this.stage = stage;
    this.category = category;
  }
}

function writeFully(fsOps: FsOps, fd: number, buffer: Buffer): void {
  let offset = 0;
  while (offset < buffer.length) {
    offset += fsOps.writeSync(fd, buffer, offset, buffer.length - offset, null);
  }
}

function fsCategory(err: unknown): string {
  const code = String((err as ErrorLike)?.code || '');
  if (code === 'ENOSPC' || code === 'EDQUOT') return 'disk_full';
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS' || code === 'ENOTDIR') {
    return 'permission';
  }
  return '';
}

/** 平台备份错误 → 固定类别（不回显路径/密文）。 */
export function categorizeBackupError(err: unknown): ErrorCategory {
  const view = err as ErrorLike;
  const fsMapped = fsCategory(view?.cause) || fsCategory(err);
  if (fsMapped) return { stage: 'local', category: fsMapped };
  const code = String(
    (view?.code as string | undefined) || (view?.cause?.code as string | undefined) || '',
  );
  if (
    code === 'SECRET_KEY_MISSING' ||
    code === 'SECRET_KEY_INVALID' ||
    code === 'SECRET_KEY_MISMATCH'
  ) {
    return { stage: 'local', category: 'key_missing' };
  }
  if (code === 'BACKUP_INTEGRITY_FAILED' || code === 'BACKUP_FOREIGN_KEY_CONFLICT') {
    return { stage: 'local', category: 'integrity' };
  }
  if (code === 'BACKUP_PATH_INVALID' || code === 'BACKUP_TARGET_EXISTS') {
    return { stage: 'local', category: 'permission' };
  }
  if (code === 'BACKUP_SOURCE_LIMIT_EXCEEDED') {
    return { stage: 'local', category: 'limit' };
  }
  if (code === 'BACKUP_SOURCE_INVALID' || code === 'BACKUP_SNAPSHOT_FAILED') {
    return { stage: 'local', category: code === 'BACKUP_SNAPSHOT_FAILED' ? 'snapshot' : 'busy' };
  }
  if (code.startsWith?.('SQLITE_')) return { stage: 'local', category: 'busy' };
  return { stage: 'local', category: 'unknown' };
}

function utcStamp(ms: number): string {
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
}: {
  nowMs: number;
  encrypted: boolean;
  suffix?: string;
}): string {
  return `subdeck-backup-${utcStamp(nowMs)}-${suffix}.tar.gz${encrypted ? '.enc' : ''}`;
}

interface ArchiveFileEntry {
  name: string;
  path: string;
  size: number;
}

function appendPluginEntries(fsOps: FsOps, bundleDir: string, entries: ArchiveFileEntry[]): void {
  for (const rootName of ['plugins', 'plugins-data']) {
    const root = path.join(bundleDir, rootName);
    let stat: ReturnType<FsOps['lstatSync']>;
    try {
      stat = fsOps.lstatSync(root);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new BackupRunError('local', 'snapshot', '备份插件目录不安全');
    }
    const stack = [root];
    while (stack.length) {
      const current = stack.pop() as string;
      for (const item of fsOps.readdirSync(current, { withFileTypes: true })) {
        const name = typeof item === 'string' ? item : item.name;
        const full = path.join(current, name);
        const rel = path.relative(bundleDir, full).split(path.sep).join('/');
        const itemStat = fsOps.lstatSync(full);
        if (itemStat.isSymbolicLink()) continue;
        if (itemStat.isDirectory()) stack.push(full);
        else if (itemStat.isFile()) entries.push({ name: rel, path: full, size: itemStat.size });
      }
    }
  }
}

function readBundleEntries(fsOps: FsOps, bundleDir: string): ArchiveFileEntry[] {
  const names = ['subdeck.db', 'secret.key', 'manifest.json', 'SHA256SUMS'];
  const entries: ArchiveFileEntry[] = [];
  for (const name of names) {
    const target = path.join(bundleDir, name);
    try {
      const stat = fsOps.lstatSync(target);
      if (stat.isSymbolicLink() || !stat.isFile()) continue;
      entries.push({ name, path: target, size: stat.size });
    } catch {
      continue;
    }
  }
  appendPluginEntries(fsOps, bundleDir, entries);
  if (!entries.some((entry) => entry.name === 'subdeck.db')) {
    throw new BackupRunError('local', 'snapshot', '备份快照缺少数据库');
  }
  return entries;
}

function validateArchiveEntries(entries: ArchiveFileEntry[], maxEntries: number): void {
  if (entries.length > maxEntries) throw new BackupRunError('local', 'snapshot', '备份条目过多');
  const seen = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.name)) throw new BackupRunError('local', 'snapshot', '备份条目重复');
    seen.add(entry.name);
  }
}

async function* tarChunks(fsOps: FsOps, entries: ArchiveFileEntry[]): AsyncGenerator<Buffer> {
  const mtime = Math.floor(Date.now() / 1000);
  for (const entry of entries) {
    yield tarHeaderFor(entry.name, entry.size, 0o600, mtime, true);
    const fd = fsOps.openSync(entry.path, 'r');
    try {
      const buffer = Buffer.alloc(64 * 1024);
      let offset = 0;
      while (offset < entry.size) {
        const read = fsOps.readSync(
          fd,
          buffer,
          0,
          Math.min(buffer.length, entry.size - offset),
          offset,
        );
        if (read <= 0) break;
        offset += read;
        yield Buffer.from(buffer.subarray(0, read));
      }
    } finally {
      fsOps.closeSync(fd);
    }
    const padding = (512 - (entry.size % 512)) % 512;
    if (padding) yield Buffer.alloc(padding);
  }
  yield Buffer.alloc(1024);
}

async function writeTarGzStreaming(
  fsOps: FsOps,
  tarPath: string,
  entries: ArchiveFileEntry[],
  maxEntries: number,
): Promise<void> {
  validateArchiveEntries(entries, maxEntries);
  const fd = fsOps.openSync(tarPath, 'wx', 0o600);
  const sink = new Writable({
    write(chunk: Buffer | string, _encoding, callback) {
      try {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        writeFully(fsOps, fd, buffer);
        callback();
      } catch (err) {
        callback(err as Error);
      }
    },
  });
  try {
    await pipeline(Readable.from(tarChunks(fsOps, entries)), createGzip({ level: 6 }), sink);
    fsOps.fsyncSync(fd);
  } finally {
    try {
      fsOps.closeSync(fd);
    } catch {
      /* ignore close error */
    }
  }
  try {
    fsOps.chmodSync(tarPath, 0o600);
  } catch {
    /* 权限加固失败不改变可用性 */
  }
}

function syncDirectory(fsOps: FsOps, dir: string): void {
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

function chooseFinalPath({
  localDir,
  nowMs,
  encrypted,
  fsOps,
}: {
  localDir: string;
  nowMs: number;
  encrypted: boolean;
  fsOps: FsOps;
}): { finalPath: string; filename: string } {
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

function createWorkDir(localDir: string, fsOps: FsOps): string {
  const workDir = path.join(localDir, `${WORK_PREFIX}${crypto.randomBytes(6).toString('hex')}`);
  try {
    fsOps.mkdirSync(workDir, { recursive: false, mode: 0o700 });
    fsOps.chmodSync(workDir, 0o700);
  } catch {
    throw new BackupRunError('local', 'permission', '备份工作目录不可创建');
  }
  return workDir;
}

async function createArchive({
  dataDir,
  dbPath,
  appVersion,
  workDir,
  fsOps,
  pluginBackupLimits,
}: {
  dataDir: string;
  dbPath?: string;
  appVersion: string;
  workDir: string;
  fsOps: FsOps;
  pluginBackupLimits?: Partial<PluginBackupLimits>;
}): Promise<{ tarPath: string; info: { warnings?: BackupWarning[] }; bundleDir: string }> {
  const bundleDir = path.join(workDir, 'bundle');
  let info: ReturnType<typeof createBackup>;
  try {
    info = createBackup({
      dataDir,
      backupDir: bundleDir,
      dbPath,
      appVersion,
      ...(pluginBackupLimits ? { pluginBackupLimits } : {}),
    });
  } catch (err) {
    const mapped = categorizeBackupError(err);
    throw new BackupRunError(mapped.stage, mapped.category, '本地备份失败');
  }
  const entries = readBundleEntries(fsOps, bundleDir);
  const tarPath = path.join(
    workDir,
    `${TEMP_PREFIX}archive-${crypto.randomBytes(4).toString('hex')}.tar.gz`,
  );
  const limits = resolvePluginBackupLimits(pluginBackupLimits);
  try {
    await writeTarGzStreaming(fsOps, tarPath, entries, 4 + limits.maxFiles);
  } catch (err) {
    if (err instanceof BackupRunError) throw err;
    if (err instanceof TarArchiveError) {
      throw new BackupRunError('local', 'snapshot', '备份条目路径或格式不受支持');
    }
    throw new BackupRunError('local', fsCategory(err) || 'unknown', '写入临时备份包失败');
  }
  return { tarPath, info, bundleDir };
}

function runArchive(
  dataDir: string,
  dbPath: string | undefined,
  appVersion: string,
  workDir: string,
  fsOps: FsOps,
  pluginBackupLimits?: Partial<PluginBackupLimits>,
) {
  return createArchive({ dataDir, dbPath, appVersion, workDir, fsOps, pluginBackupLimits });
}

async function encryptArchive({
  tarPath,
  workDir,
  passphrase,
  fsOps,
}: {
  tarPath: string;
  workDir: string;
  passphrase: string;
  fsOps: FsOps;
}): Promise<string> {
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

function publishArchive({
  finalTemp,
  localDir,
  nowMs,
  encrypted,
  fsOps,
}: {
  finalTemp: string;
  localDir: string;
  nowMs: number;
  encrypted: boolean;
  fsOps: FsOps;
}): { finalPath: string; filename: string } {
  const { finalPath, filename } = chooseFinalPath({ localDir, nowMs, encrypted, fsOps });
  try {
    fsOps.renameSync(finalTemp, finalPath);
  } catch (err) {
    throw new BackupRunError('local', fsCategory(err) || 'unknown', '发布备份包失败');
  }
  syncDirectory(fsOps, localDir);
  return { finalPath, filename };
}

function cleanupWork({ ws, fsOps }: { ws: WorkState; fsOps: FsOps }): void {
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

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new BackupRunError('local', 'interrupted', '备份已中断');
}

async function encryptLocalArchive(
  ws: WorkState,
  tarPath: string,
  passphrase: string | null,
  fsOps: FsOps,
  signal?: AbortSignal,
): Promise<string> {
  if (!passphrase) throw new BackupRunError('encrypt', 'passphrase_missing', '加密口令未配置');
  ws.outputPath = await encryptArchive({ tarPath, workDir: ws.workDir, passphrase, fsOps });
  ws.tarPath = '';
  throwIfAborted(signal);
  return ws.outputPath;
}

/**
 * 生成一份本地备份包。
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
  pluginBackupLimits,
  signal,
}: RunLocalBackupInput): Promise<LocalBackupResult> {
  const ws: WorkState = { workDir: '', bundleDir: '', tarPath: '', outputPath: '' };
  try {
    throwIfAborted(signal);
    ws.workDir = createWorkDir(localDir, fsOps);
    throwIfAborted(signal);
    const archive = await runArchive(
      dataDir,
      dbPath,
      appVersion,
      ws.workDir,
      fsOps,
      pluginBackupLimits,
    );
    ws.bundleDir = archive.bundleDir;
    ws.tarPath = archive.tarPath;
    let finalTemp = archive.tarPath;
    throwIfAborted(signal);
    if (encryptionEnabled) {
      finalTemp = await encryptLocalArchive(ws, archive.tarPath, passphrase, fsOps, signal);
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
export function cleanupStaleTemp(
  localDir: string,
  fsOps: FsOps = defaultFsOps,
): { removed: number } {
  let entries: ReturnType<FsOps['readdirSync']>;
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
