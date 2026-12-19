/* L2 插件宿主安全文件系统：路径构造、0700/0600、拒绝符号链接、原子写与有界统计。 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pluginError } from './errors.js';

export const ID_SAFE_PATTERN = /^[a-z][a-z0-9-]{0,38}[a-z0-9]$/;
export const VERSION_SAFE_PATTERN = /^\d+\.\d+\.\d+$/;

export function assertSafeId(id: string): string {
  if (!ID_SAFE_PATTERN.test(id)) throw pluginError('invalid_package', { message: '插件 ID 非法' });
  return id;
}

export function assertSafeVersion(version: string): string {
  if (!VERSION_SAFE_PATTERN.test(version)) {
    throw pluginError('invalid_package', { message: '插件版本非法' });
  }
  return version;
}

export function pluginRoot(dataDir: string, id: string): string {
  return path.join(path.resolve(dataDir), 'plugins', assertSafeId(id));
}

export function versionsRoot(dataDir: string, id: string): string {
  return path.join(pluginRoot(dataDir, id), 'versions');
}

export function versionRoot(dataDir: string, id: string, version: string): string {
  return path.join(versionsRoot(dataDir, id), assertSafeVersion(version));
}

export function dataRoot(dataDir: string, id: string): string {
  return path.join(path.resolve(dataDir), 'plugins-data', assertSafeId(id));
}

export function logsRoot(dataDir: string, id: string): string {
  return path.join(dataRoot(dataDir, id), 'logs');
}

export function pluginTmpRoot(dataDir: string, id: string): string {
  return path.join(dataRoot(dataDir, id), 'tmp');
}

export function snapshotsRoot(dataDir: string, id: string): string {
  return path.join(path.resolve(dataDir), 'plugin-snapshots', assertSafeId(id));
}

function lstatOrNull(target: string): fs.Stats | null {
  try {
    return fs.lstatSync(target);
  } catch {
    return null;
  }
}

export function assertNotSymlink(target: string): fs.Stats | null {
  const stat = lstatOrNull(target);
  if (stat?.isSymbolicLink()) throw pluginError('invalid_package', { message: '路径包含符号链接' });
  return stat;
}

/** 逐级确认 base 内已有路径分量不是符号链接且真实路径仍在 base 内。 */
export function assertPathInside(base: string, target: string): string {
  const baseResolved = path.resolve(base);
  const targetResolved = path.resolve(target);
  const rel = path.relative(baseResolved, targetResolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw pluginError('invalid_package', { message: '路径越界' });
  }
  let current = baseResolved;
  for (const segment of rel.split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    const stat = lstatOrNull(current);
    if (!stat) break;
    if (stat.isSymbolicLink()) {
      throw pluginError('invalid_package', { message: '路径包含符号链接' });
    }
  }
  return targetResolved;
}

export function ensurePrivateDir(target: string): string {
  fs.mkdirSync(target, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(target);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw pluginError('invalid_package', { message: '目录不可用' });
  }
  fs.chmodSync(target, 0o700);
  return fs.realpathSync(target);
}

export function ensureDirInside(root: string, target: string): string {
  ensurePrivateDir(root);
  const resolved = assertPathInside(root, target);
  fs.mkdirSync(resolved, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(resolved);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw pluginError('invalid_package', { message: '目录不可用' });
  }
  fs.chmodSync(resolved, 0o700);
  const realRoot = fs.realpathSync(root);
  const realTarget = fs.realpathSync(resolved);
  if (realTarget !== realRoot && !realTarget.startsWith(`${realRoot}${path.sep}`)) {
    throw pluginError('invalid_package', { message: '路径越界' });
  }
  return resolved;
}

export function safeOpenFlags(baseFlags: number): number {
  return baseFlags | (fs.constants.O_NOFOLLOW || 0);
}

function readBoundedFd(fd: number, maxBytes?: number): Buffer {
  const stat = fs.fstatSync(fd);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw pluginError('invalid_package', { message: '文件不可读' });
  }
  if (maxBytes !== undefined && stat.size > maxBytes) {
    throw pluginError('invalid_package', { message: '文件超过大小限制' });
  }
  const cap = maxBytes === undefined ? stat.size : Math.min(stat.size, maxBytes);
  const buffer = Buffer.alloc(cap);
  let offset = 0;
  while (offset < cap) {
    const read = fs.readSync(fd, buffer, offset, cap - offset, null);
    if (read <= 0) break;
    offset += read;
  }
  if (offset < cap) throw pluginError('invalid_package', { message: '文件读取不完整' });
  if (maxBytes !== undefined) {
    const extra = Buffer.alloc(1);
    for (;;) {
      const got = fs.readSync(fd, extra, 0, 1, null);
      if (got <= 0) break;
      throw pluginError('invalid_package', { message: '文件超过大小限制' });
    }
  }
  return offset === buffer.length ? buffer : buffer.subarray(0, offset);
}

export function readFileNoFollow(filePath: string, maxBytes?: number): Buffer {
  const fd = fs.openSync(filePath, safeOpenFlags(fs.constants.O_RDONLY));
  try {
    return readBoundedFd(fd, maxBytes);
  } finally {
    fs.closeSync(fd);
  }
}

export function readTextNoFollow(filePath: string, maxBytes?: number): string {
  return readFileNoFollow(filePath, maxBytes).toString('utf8');
}

export function writeFileAtomicNoFollow(root: string, target: string, data: Buffer, mode = 0o600) {
  const parent = path.dirname(target);
  assertPathInside(root, parent);
  const stat = lstatOrNull(target);
  if (stat?.isSymbolicLink()) throw pluginError('invalid_package', { message: '目标不是普通文件' });
  if (stat && !stat.isFile()) throw pluginError('invalid_package', { message: '目标不是普通文件' });
  const tmp = path.join(parent, `.tmp-${crypto.randomBytes(6).toString('hex')}`);
  const fd = fs.openSync(tmp, 'wx', mode);
  try {
    let offset = 0;
    while (offset < data.length) offset += fs.writeSync(fd, data, offset, data.length - offset);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, target);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* 清理失败不掩盖原始错误 */
    }
    throw err;
  }
}

const PROC_FD_ROOT = '/proc/self/fd';
let procFdSupported: boolean | null = null;
export function procFdAvailable(): boolean {
  if (procFdSupported === null) procFdSupported = fs.existsSync(PROC_FD_ROOT);
  return procFdSupported;
}
/** 已打开目录 fd 的稳定访问路径（Linux /proc/self/fd；不重新解析父级路径）。 */
export function fdPath(fd: number, ...names: string[]): string {
  return path.join(PROC_FD_ROOT, String(fd), ...names);
}
export function openDirFd(target: string, noFollow = true): number {
  const flags = fs.constants.O_RDONLY | (fs.constants.O_DIRECTORY || 0);
  return fs.openSync(target, noFollow ? flags | (fs.constants.O_NOFOLLOW || 0) : flags);
}
export function openChildDirFd(parentFd: number, name: string): number {
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(name) || name === '.' || name === '..') {
    throw pluginError('invalid_package', { message: '路径非法' });
  }
  return openDirFd(fdPath(parentFd, name), true);
}
/** 从可信根逐级打开子目录（每级 O_DIRECTORY|O_NOFOLLOW，避免 lstat→路径重开窗口）；失败抛原生或 pluginError。 */
export function openDirChain(root: string, segments: string[]): number {
  const base = path.resolve(root);
  let fd = openDirFd(base, false);
  let current = base;
  try {
    for (const segment of segments) {
      if (!segment || segment === '.' || segment === '..' || /[\\/]/.test(segment)) {
        throw pluginError('invalid_package', { message: '路径非法' });
      }
      current = path.join(current, segment);
      let next: number;
      if (procFdAvailable()) {
        next = openChildDirFd(fd, segment);
      } else {
        const stat = fs.lstatSync(current);
        if (stat.isSymbolicLink() || !stat.isDirectory()) {
          throw pluginError('internal', { message: '目录不可用' });
        }
        next = openDirFd(current, true);
      }
      fs.closeSync(fd);
      fd = next;
    }
    if (!fs.fstatSync(fd).isDirectory()) throw pluginError('internal', { message: '目录不可用' });
    return fd;
  } catch (err) {
    closeFdQuietly(fd);
    throw err;
  }
}
export function closeFdQuietly(fd: number | null | undefined): void {
  try {
    if (fd !== null && fd !== undefined) fs.closeSync(fd);
  } catch {
    /* 忽略关闭失败 */
  }
}
/** 在已打开目录 fd 下追加日志行：O_NOFOLLOW + fstat 校验 + 长度上限。 */
export function appendLineAtDirFd(dirFd: number, name: string, line: Buffer, maxBytes: number) {
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(name) || name === '.' || name === '..') {
    throw pluginError('invalid_package', { message: '文件名非法' });
  }
  const fd = fs.openSync(
    fdPath(dirFd, name),
    safeOpenFlags(fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND),
    0o600,
  );
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw pluginError('invalid_package', { message: '日志文件不可写' });
    }
    if (stat.size + line.length > maxBytes) {
      throw pluginError('invalid_package', { message: '日志文件超过上限' });
    }
    let offset = 0;
    while (offset < line.length) {
      offset += fs.writeSync(fd, line, offset, line.length - offset);
    }
    try {
      fs.fchmodSync(fd, 0o600);
    } catch {
      /* 某些文件系统不支持 fchmod */
    }
  } finally {
    fs.closeSync(fd);
  }
}

/** 代码版本目录只读（目录 0555 / 文件 0444）：纵深防御，避免运行期误写代码。 */
export function markCodeTreeReadOnly(root: string): void {
  const dirs: string[] = [root];
  const stack = [root];
  while (stack.length) {
    const current = stack.pop() as string;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      const stat = fs.lstatSync(full);
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        dirs.push(full);
        stack.push(full);
      } else if (stat.isFile()) {
        fs.chmodSync(full, 0o444);
      }
    }
  }
  for (const dir of dirs.reverse()) fs.chmodSync(dir, 0o555);
}

function makeTreeWritable(root: string): void {
  const stack = [root];
  while (stack.length) {
    const current = stack.pop() as string;
    const stat = fs.lstatSync(current);
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      fs.chmodSync(current, 0o700);
      for (const name of fs.readdirSync(current)) stack.push(path.join(current, name));
    } else if (stat.isFile()) {
      fs.chmodSync(current, 0o600);
    }
  }
}

export function removeTreeStrict(root: string, target: string): void {
  const resolved = assertPathInside(root, target);
  const stat = lstatOrNull(resolved);
  if (!stat) return;
  if (stat.isSymbolicLink()) {
    throw pluginError('invalid_package', { message: '拒绝删除符号链接目录' });
  }
  if (stat.isDirectory()) {
    makeTreeWritable(resolved);
    fs.rmSync(resolved, { recursive: true, force: true });
    return;
  }
  if (stat.isFile()) {
    fs.rmSync(resolved, { force: true });
    return;
  }
  throw pluginError('invalid_package', { message: '目录类型不支持删除' });
}

export function listSubdirs(target: string): string[] {
  try {
    return fs
      .readdirSync(target, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

export function dirExists(target: string): boolean {
  const stat = lstatOrNull(target);
  return Boolean(stat && stat.isDirectory() && !stat.isSymbolicLink());
}

export function readJsonFile(filePath: string): unknown {
  let text: string;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch {
    throw pluginError('invalid_package', { message: '插件包 JSON 文件不可读' });
  }
  if (Buffer.byteLength(text, 'utf8') > 1024 * 1024) {
    throw pluginError('invalid_package', { message: '插件包 JSON 文件过大' });
  }
  try {
    return JSON.parse(text);
  } catch {
    throw pluginError('invalid_package', { message: '插件包 JSON 文件格式无效' });
  }
}

export function rejectNpmrc(packageRoot: string): void {
  const stack = [packageRoot];
  const maxNodes = 20000;
  let visited = 0;
  while (stack.length) {
    const current = stack.pop() as string;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch (err) {
      if ((err as { code?: string })?.code === 'ENOENT') continue;
      throw pluginError('invalid_package', { message: '插件包目录不可读' });
    }
    for (const entry of entries) {
      visited += 1;
      if (visited > maxNodes) {
        throw pluginError('invalid_package', { message: '插件包文件数量过多' });
      }
      const full = path.join(current, entry.name);
      let stat: fs.Stats;
      try {
        stat = fs.lstatSync(full);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink()) continue;
      if (entry.name.toLowerCase() === '.npmrc') {
        throw pluginError('invalid_package', { message: '插件包不允许包含 .npmrc' });
      }
      if (stat.isDirectory()) stack.push(full);
    }
  }
}

export function fileExistsRegular(target: string): boolean {
  const stat = lstatOrNull(target);
  return Boolean(stat && stat.isFile() && !stat.isSymbolicLink());
}
