/*
 * 备份模块的可注入 fs 门面（测试 seam）：默认直连 node:fs。
 * 生产代码只通过这里的函数访问备份目录/临时包，测试可整体替换或覆盖单个方法
 * （ENOSPC/EACCES/重命名失败等），不需要 root 才能复现的 chmod。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Dirent, Stats } from 'node:fs';

/** 备份模块消费的流视图：只用结构类型，不新增流模块导入，保持既有 node 白名单口径。 */
export type BackupReadStream = {
  on(event: 'error', listener: (err: Error) => void): unknown;
  pipe(destination: unknown): unknown;
  destroy(error?: Error): unknown;
  [Symbol.asyncIterator](): AsyncIterator<Buffer>;
};
export type BackupWriteStream = {
  on(event: 'error', listener: (err: Error) => void): unknown;
  write(chunk: unknown): unknown;
  end(): unknown;
  destroy(error?: Error): unknown;
};

export type FsOps = {
  lstatSync(target: string): Stats;
  statSync(target: string, options?: undefined): Stats;
  realpathSync(target: string): string;
  mkdirSync(target: string, options: { recursive?: boolean; mode?: number }): void;
  readdirSync(target: string, options: { withFileTypes: true }): Array<string | Dirent>;
  rmSync(target: string, options: { recursive?: boolean; force?: boolean }): void;
  renameSync(from: string, to: string): void;
  chmodSync(target: string, mode: number): void;
  openSync(target: string, flags: string, mode?: number): number;
  writeSync(
    fd: number,
    buffer: Buffer,
    offset: number,
    length: number,
    position: number | null,
  ): number;
  readSync(
    fd: number,
    buffer: Buffer,
    offset: number,
    length: number,
    position: number | null,
  ): number;
  closeSync(fd: number): void;
  fsyncSync(fd: number): void;
  createReadStream(target: string, options?: { start?: number; end?: number }): BackupReadStream;
  createWriteStream(target: string, options?: Record<string, unknown>): BackupWriteStream;
  readFileSync(target: string): Buffer;
  writeFileSync(target: string, data: Buffer | string, options?: Record<string, unknown>): void;
  copyFileSync(from: string, to: string): void;
};

export const defaultFsOps: FsOps = Object.freeze({
  lstatSync: (target) => fs.lstatSync(target),
  statSync: (target, options) => fs.statSync(target, options),
  realpathSync: (target) => fs.realpathSync(target),
  mkdirSync: (target, options) => fs.mkdirSync(target, options),
  readdirSync: (target, options) => fs.readdirSync(target, options),
  rmSync: (target, options) => fs.rmSync(target, options),
  renameSync: (from, to) => fs.renameSync(from, to),
  chmodSync: (target, mode) => fs.chmodSync(target, mode),
  openSync: (target, flags, mode) => fs.openSync(target, flags, mode),
  writeSync: (fd, buffer, offset, length, position) =>
    fs.writeSync(fd, buffer, offset, length, position),
  readSync: (fd, buffer, offset, length, position) =>
    fs.readSync(fd, buffer, offset, length, position),
  closeSync: (fd) => fs.closeSync(fd),
  fsyncSync: (fd) => fs.fsyncSync(fd),
  createReadStream: (target, options) => fs.createReadStream(target, options),
  createWriteStream: (target, options) => fs.createWriteStream(target, options),
  readFileSync: (target) => fs.readFileSync(target),
  writeFileSync: (target, data, options) => fs.writeFileSync(target, data, options),
  copyFileSync: (from, to) => fs.copyFileSync(from, to),
});

/** 允许 tests 覆盖部分方法；未覆盖的继续使用默认实现。 */
export function withFsOps(overrides: Partial<FsOps> = {}): FsOps {
  return { ...defaultFsOps, ...overrides };
}

/** L2 插件备份限额错误（由调用方映射为安全错误类别，不折叠为符号链接错误）。 */
export class PluginBackupLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PluginBackupLimitError';
  }
}

export class BackupDirError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = 'BackupDirError';
  }
}

const PROC_FD_ROOT = '/proc/self/fd';
const procFdAvailable = fs.existsSync(PROC_FD_ROOT);

export function dirNodePath(fd: number, absPath: string): string {
  return procFdAvailable ? path.join(PROC_FD_ROOT, String(fd)) : absPath;
}

export function childNodePath(fd: number, absPath: string, name: string): string {
  return procFdAvailable ? path.join(PROC_FD_ROOT, String(fd), name) : path.join(absPath, name);
}

export function openDirStrict(target: string): number {
  return fs.openSync(
    target,
    fs.constants.O_RDONLY | (fs.constants.O_DIRECTORY || 0) | (fs.constants.O_NOFOLLOW || 0),
  );
}

export function closeAllQuietly(fds: Set<number>): void {
  for (const fd of fds) {
    try {
      fs.closeSync(fd);
    } catch {
      /* 忽略关闭失败 */
    }
  }
  fds.clear();
}

export function openBackupChildDir(parentFd: number, parentAbs: string, name: string): number {
  if (!name || name === '.' || name === '..' || /[\\/\0]/.test(name)) {
    throw new BackupDirError('备份目录名非法', 'EINVAL');
  }
  return openDirStrict(childNodePath(parentFd, parentAbs, name));
}

function discardOutput(fd: number, target: string): void {
  try {
    fs.closeSync(fd);
  } catch {
    /* ignore */
  }
  try {
    fs.unlinkSync(target);
  } catch {
    /* ignore */
  }
}

/** 流式复制并计算 SHA-256：源 O_NOFOLLOW 打开后 fstat 校验，目标 O_EXCL 创建。 */
export function copyAndHashFile(
  source: string,
  target: string,
  remainingBytes: number,
): { sha256: string; size: number } | null {
  let inFd: number;
  try {
    inFd = fs.openSync(source, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code === 'ENOENT' || code === 'ELOOP') return null;
    throw err;
  }
  let outFd: number | null = null;
  try {
    const stat = fs.fstatSync(inFd);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    if (stat.size > remainingBytes) {
      throw new PluginBackupLimitError('插件目录超过备份体积上限');
    }
    outFd = fs.openSync(
      target,
      fs.constants.O_WRONLY |
        fs.constants.O_CREAT |
        fs.constants.O_EXCL |
        (fs.constants.O_NOFOLLOW || 0),
      0o600,
    );
    const hash = crypto.createHash('sha256');
    const buffer = Buffer.alloc(64 * 1024);
    let total = 0;
    for (;;) {
      const read = fs.readSync(inFd, buffer, 0, buffer.length, null);
      if (read <= 0) break;
      total += read;
      if (total > remainingBytes) {
        throw new PluginBackupLimitError('插件目录超过备份体积上限');
      }
      hash.update(buffer.subarray(0, read));
      let offset = 0;
      while (offset < read) {
        offset += fs.writeSync(outFd, buffer, offset, read - offset);
      }
    }
    fs.fchmodSync(outFd, 0o600);
    return { sha256: hash.digest('hex'), size: total };
  } catch (err) {
    if (outFd !== null) {
      discardOutput(outFd, target);
      outFd = null;
    }
    throw err;
  } finally {
    if (outFd !== null) fs.closeSync(outFd);
    fs.closeSync(inFd);
  }
}

export function hashRegularFile(full: string, remaining: number): { sha256: string; size: number } {
  const fd = fs.openSync(full, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error('备份插件条目类型非法');
    }
    if (stat.size > remaining) throw new PluginBackupLimitError('备份插件条目超过体积上限');
    const hash = crypto.createHash('sha256');
    const buffer = Buffer.alloc(64 * 1024);
    let total = 0;
    for (;;) {
      const read = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (read <= 0) break;
      total += read;
      if (total > remaining) throw new PluginBackupLimitError('备份插件条目超过体积上限');
      hash.update(buffer.subarray(0, read));
    }
    return { sha256: hash.digest('hex'), size: total };
  } finally {
    fs.closeSync(fd);
  }
}

const ID = '[a-z][a-z0-9-]{0,38}[a-z0-9]';
const VERSION = '\\d+\\.\\d+\\.\\d+';
const PLUGIN_FILE = new RegExp(`^plugins/${ID}/versions/${VERSION}/.+$`);
const DATA_FILE = new RegExp(`^plugins-data/${ID}/.+$`);
const PLUGIN_ID = new RegExp(`^${ID}$`);
const PLUGIN_VERSION = new RegExp(`^${VERSION}$`);

function safeSegments(name: string): string[] | null {
  if (!name || name.length > 512) return null;
  if (name.startsWith('/') || name.includes('\\') || name.includes('\0')) return null;
  // eslint-disable-next-line no-control-regex -- 拒绝控制字符
  if (/[\u0000-\u001f\u007f]/.test(name)) return null;
  const segments = name.split('/');
  if (segments.some((part) => !part || part === '.' || part === '..')) return null;
  return segments;
}

export function isPluginBackupEntry(name: string): boolean {
  const segments = safeSegments(name);
  if (!segments) return false;
  if (segments.some((part) => part.startsWith('.tmp-'))) return false;
  if (PLUGIN_FILE.test(name)) return true;
  if (!DATA_FILE.test(name)) return false;
  if (segments[2] === 'logs' || segments[2] === 'tmp') return false;
  return true;
}

export function isPluginBackupDir(name: string): boolean {
  const segments = safeSegments(name);
  if (!segments) return false;
  if (segments.some((part) => part.startsWith('.tmp-'))) return false;
  if (segments[0] === 'plugins-data') {
    if (segments.length < 2 || segments[2] === 'logs' || segments[2] === 'tmp') return false;
    return PLUGIN_ID.test(segments[1]);
  }
  if (segments[0] !== 'plugins' || segments.length < 2) return false;
  if (!PLUGIN_ID.test(segments[1])) return false;
  if (segments.length === 2) return true;
  if (segments[2] !== 'versions') return false;
  if (segments.length === 3) return true;
  return PLUGIN_VERSION.test(segments[3]);
}

export function isCoreBackupEntry(name: string): boolean {
  return ['subdeck.db', 'secret.key', 'manifest.json', 'SHA256SUMS'].includes(name);
}

export function skipInBackup(relative: string): boolean {
  const segments = relative.split('/');
  if (segments.some((part) => part.startsWith('.tmp-'))) return true;
  return segments[0] === 'plugins-data' && (segments[2] === 'logs' || segments[2] === 'tmp');
}

export function dirExists(target: string): boolean {
  try {
    const stat = fs.lstatSync(target);
    return stat.isDirectory() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

export function parseChecksumLines(text: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of String(text).split('\n')) {
    const match = /^([0-9a-f]{64}) {2}(.+)$/.exec(line.trim());
    if (match) map.set(match[2], match[1]);
  }
  return map;
}
