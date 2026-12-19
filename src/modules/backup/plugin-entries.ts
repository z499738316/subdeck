/* 备份/恢复中的插件目录条目：安全路径校验、流式复制/哈希与限额（排除临时/日志/快照）。 */
import fs from 'node:fs';
import path from 'node:path';
import {
  BackupDirError,
  PluginBackupLimitError,
  childNodePath,
  closeAllQuietly,
  copyAndHashFile,
  dirExists,
  dirNodePath,
  hashRegularFile,
  isPluginBackupDir,
  isPluginBackupEntry,
  openBackupChildDir,
  openDirStrict,
  skipInBackup,
} from './fs-ops.js';

export { PluginBackupLimitError } from './fs-ops.js';
export {
  isPluginBackupEntry,
  isPluginBackupDir,
  isCoreBackupEntry,
  parseChecksumLines,
} from './fs-ops.js';

export const DEFAULT_PLUGIN_BACKUP_MAX_BYTES = 8 * 1024 * 1024 * 1024;
export const DEFAULT_PLUGIN_BACKUP_MAX_FILES = 250_000;

export interface PluginBackupLimits {
  maxBytes: number;
  maxFiles: number;
}

export const DEFAULT_PLUGIN_BACKUP_LIMITS: PluginBackupLimits = Object.freeze({
  maxBytes: DEFAULT_PLUGIN_BACKUP_MAX_BYTES,
  maxFiles: DEFAULT_PLUGIN_BACKUP_MAX_FILES,
});

export interface PluginBackupEntry {
  name: string;
  sha256: string;
  size: number;
}

export interface PluginBackupCopy {
  present: boolean;
  files: number;
  bytes: number;
  entries: PluginBackupEntry[];
}

interface LimitState {
  limits: PluginBackupLimits;
  files: number;
  bytes: number;
}

function parseLimit(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.floor(parsed);
}

/** 从注入环境读取可配置的备份/恢复上限（默认有界；由平台层读取环境后传入）。 */
export function pluginBackupLimitsFromEnv(
  env: NodeJS.ProcessEnv,
  overrides: Partial<PluginBackupLimits> = {},
): PluginBackupLimits {
  const maxBytes = parseLimit(env.SUBDECK_PLUGIN_BACKUP_MAX_BYTES, DEFAULT_PLUGIN_BACKUP_MAX_BYTES);
  const maxFiles = parseLimit(env.SUBDECK_PLUGIN_BACKUP_MAX_FILES, DEFAULT_PLUGIN_BACKUP_MAX_FILES);
  const nextBytes = Number(overrides.maxBytes);
  const nextFiles = Number(overrides.maxFiles);
  return {
    maxBytes: Number.isFinite(nextBytes) && nextBytes > 0 ? Math.floor(nextBytes) : maxBytes,
    maxFiles: Number.isFinite(nextFiles) && nextFiles > 0 ? Math.floor(nextFiles) : maxFiles,
  };
}

function lstatOrNull(target: string): fs.Stats | null {
  try {
    return fs.lstatSync(target);
  } catch {
    return null;
  }
}

type SymlinkKind = 'dir' | 'file' | 'other';

/** 仅读取 link 目标元数据用于告警分类（不打开/不复制/不遍历目标内容）。 */
function symlinkKind(nodePath: string, baseDir: string): SymlinkKind {
  try {
    const stat = fs.lstatSync(path.resolve(baseDir, fs.readlinkSync(nodePath)));
    return stat.isDirectory() ? 'dir' : stat.isFile() ? 'file' : 'other';
  } catch {
    return 'other';
  }
}

function warnSymlink(warn: ((message: string) => void) | undefined, kind: SymlinkKind): void {
  const label = kind === 'dir' ? '目录' : kind === 'file' ? '文件' : '条目';
  warn?.(`备份目录遍历遇到符号链接${label}，已跳过`);
}

function checkLimits(state: LimitState, size: number): void {
  if (state.files + 1 > state.limits.maxFiles) {
    throw new PluginBackupLimitError('插件目录超过备份文件数上限');
  }
  if (state.bytes + size > state.limits.maxBytes) {
    throw new PluginBackupLimitError('插件目录超过备份体积上限');
  }
}

interface CopyFrame {
  fd: number;
  abs: string;
  dst: string;
  rel: string;
}

function addCopySubdir(
  frame: CopyFrame,
  name: string,
  rel: string,
  openFds: Set<number>,
  stack: CopyFrame[],
  warn?: (message: string) => void,
): void {
  if (!isPluginBackupDir(rel)) return;
  let childFd: number;
  try {
    childFd = openBackupChildDir(frame.fd, frame.abs, name);
    if (!fs.fstatSync(childFd).isDirectory()) {
      fs.closeSync(childFd);
      warn?.('备份目录遍历遇到非目录条目，已跳过');
      return;
    }
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code === 'ELOOP' || code === 'ENOTDIR' || code === 'ENOENT') {
      warn?.('备份目录遍历遇到符号链接或非目录，已跳过');
      return;
    }
    if (err instanceof BackupDirError) return;
    throw err;
  }
  const target = path.join(frame.dst, name);
  fs.mkdirSync(target, { mode: 0o700 });
  fs.chmodSync(target, 0o700);
  openFds.add(childFd);
  stack.push({ fd: childFd, abs: path.join(frame.abs, name), dst: target, rel });
}

function copyOnePluginFile(
  frame: CopyFrame,
  name: string,
  rel: string,
  size: number,
  state: LimitState,
  entries: PluginBackupEntry[],
  warn?: (message: string) => void,
): void {
  if (!isPluginBackupEntry(rel)) return;
  checkLimits(state, size);
  const target = path.join(frame.dst, name);
  const copied = copyAndHashFile(
    childNodePath(frame.fd, frame.abs, name),
    target,
    state.limits.maxBytes - state.bytes,
  );
  if (!copied) {
    try {
      fs.rmSync(target, { force: true });
    } catch {
      /* ignore */
    }
    warn?.('备份文件在遍历中不可读或被替换，已跳过');
    return;
  }
  state.files += 1;
  state.bytes += copied.size;
  entries.push({ name: rel, sha256: copied.sha256, size: copied.size });
}

function visitPluginDir(
  frame: CopyFrame,
  state: LimitState,
  entries: PluginBackupEntry[],
  openFds: Set<number>,
  stack: CopyFrame[],
  warn?: (message: string) => void,
): void {
  let dirents: fs.Dirent[];
  try {
    dirents = fs.readdirSync(dirNodePath(frame.fd, frame.abs), { withFileTypes: true });
  } catch {
    warn?.('备份目录遍历无法读取目录，已跳过');
    return;
  }
  for (const entry of dirents) {
    const name = entry.name;
    const rel = `${frame.rel}/${name}`;
    if (skipInBackup(rel)) continue;
    const itemPath = childNodePath(frame.fd, frame.abs, name);
    const itemStat = lstatOrNull(itemPath);
    if (!itemStat) continue;
    if (itemStat.isSymbolicLink() || entry.isSymbolicLink()) {
      // 真实 Dirent 对符号链接 isDirectory() 恒为 false；无条件告警并按目标类型区分文案。
      warnSymlink(warn, symlinkKind(itemPath, frame.abs));
    } else if (itemStat.isDirectory()) {
      addCopySubdir(frame, name, rel, openFds, stack, warn);
    } else if (itemStat.isFile()) {
      copyOnePluginFile(frame, name, rel, itemStat.size, state, entries, warn);
    }
  }
}

/** 把一个插件目录树流式复制进备份 bundle（目录句柄 + O_NOFOLLOW）；跳过符号链接/临时目录/日志/tmp。 */
export function copyPluginDir(
  dataDir: string,
  bundleDir: string,
  rootName: 'plugins' | 'plugins-data',
  limits: PluginBackupLimits = DEFAULT_PLUGIN_BACKUP_LIMITS,
  state: LimitState = { limits, files: 0, bytes: 0 },
  warn?: (message: string) => void,
): PluginBackupEntry[] {
  const sourceRoot = path.join(dataDir, rootName);
  let rootFd: number;
  try {
    rootFd = openDirStrict(sourceRoot);
  } catch (err) {
    if ((err as { code?: string })?.code === 'ENOENT') return [];
    throw new Error(`备份源 ${rootName} 必须是普通目录`, { cause: err });
  }
  const openFds = new Set<number>([rootFd]);
  try {
    if (!fs.fstatSync(rootFd).isDirectory()) {
      throw new Error(`备份源 ${rootName} 必须是普通目录`);
    }
    const targetRoot = path.join(bundleDir, rootName);
    fs.mkdirSync(targetRoot, { recursive: true, mode: 0o700 });
    fs.chmodSync(targetRoot, 0o700);
    const entries: PluginBackupEntry[] = [];
    const stack: CopyFrame[] = [{ fd: rootFd, abs: sourceRoot, dst: targetRoot, rel: rootName }];
    while (stack.length) {
      const current = stack.pop() as CopyFrame;
      visitPluginDir(current, state, entries, openFds, stack, warn);
      try {
        fs.closeSync(current.fd);
        openFds.delete(current.fd);
      } catch {
        /* ignore */
      }
    }
    return entries;
  } finally {
    closeAllQuietly(openFds);
  }
}

export function copyPluginDirsForBackup(
  dataDir: string,
  bundleDir: string,
  limits: PluginBackupLimits = DEFAULT_PLUGIN_BACKUP_LIMITS,
  warn?: (message: string) => void,
): PluginBackupCopy {
  const state: LimitState = { limits, files: 0, bytes: 0 };
  const plugins = copyPluginDir(dataDir, bundleDir, 'plugins', limits, state, warn);
  const data = copyPluginDir(dataDir, bundleDir, 'plugins-data', limits, state, warn);
  const entries = [...plugins, ...data].sort((a, b) => a.name.localeCompare(b.name));
  return {
    present:
      entries.length > 0 ||
      dirExists(path.join(dataDir, 'plugins')) ||
      dirExists(path.join(dataDir, 'plugins-data')),
    files: entries.length,
    bytes: entries.reduce((sum, item) => sum + item.size, 0),
    entries,
  };
}

interface HashScene {
  backupDir: string;
  limits: PluginBackupLimits;
  result: Map<string, { sha256: string; size: number }>;
  totals: { bytes: number; files: number };
  openFds: Set<number>;
  stack: Array<{ fd: number; abs: string }>;
}

function addHashFile(scene: HashScene, rel: string, itemPath: string): void {
  scene.totals.files += 1;
  if (scene.totals.files > scene.limits.maxFiles) {
    throw new PluginBackupLimitError('备份插件条目数量超过上限');
  }
  const hashed = hashRegularFile(itemPath, scene.limits.maxBytes - scene.totals.bytes);
  scene.totals.bytes += hashed.size;
  if (scene.totals.bytes > scene.limits.maxBytes) {
    throw new PluginBackupLimitError('备份插件条目总大小超过上限');
  }
  scene.result.set(rel, hashed);
}

function addHashSubdir(scene: HashScene, full: string, rel: string, itemPath: string): void {
  if (!isPluginBackupDir(rel)) throw new Error('备份插件目录路径非法');
  let childFd: number;
  try {
    childFd = openDirStrict(itemPath);
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code === 'ELOOP' || code === 'ENOTDIR') {
      throw new Error('备份插件条目包含符号链接', { cause: err });
    }
    throw new Error('备份插件目录不可读', { cause: err });
  }
  scene.openFds.add(childFd);
  scene.stack.push({ fd: childFd, abs: full });
}

function visitHashDir(scene: HashScene, current: { fd: number; abs: string }): void {
  let names: string[];
  try {
    names = fs.readdirSync(dirNodePath(current.fd, current.abs));
  } catch (err) {
    throw new Error('备份插件目录不可读', { cause: err });
  }
  for (const name of names) {
    if (!name || name === '.' || name === '..') throw new Error('备份插件目录路径非法');
    const full = path.join(current.abs, name);
    const rel = path.relative(scene.backupDir, full).split(path.sep).join('/');
    const itemPath = childNodePath(current.fd, current.abs, name);
    let itemStat: fs.Stats;
    try {
      itemStat = fs.lstatSync(itemPath);
    } catch (err) {
      throw new Error('备份插件条目包含符号链接', { cause: err });
    }
    if (itemStat.isSymbolicLink()) throw new Error('备份插件条目包含符号链接');
    if (itemStat.isDirectory()) {
      addHashSubdir(scene, full, rel, itemPath);
      continue;
    }
    if (!itemStat.isFile() || !isPluginBackupEntry(rel)) {
      throw new Error('备份插件条目类型或路径非法');
    }
    addHashFile(scene, rel, itemPath);
  }
  try {
    fs.closeSync(current.fd);
    scene.openFds.delete(current.fd);
  } catch {
    /* ignore */
  }
}

function openHashRootDir(scene: HashScene, rootFd: number, rootName: string): void {
  let dirFd: number;
  try {
    dirFd = openDirStrict(childNodePath(rootFd, scene.backupDir, rootName));
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code === 'ENOENT') return;
    throw new Error(`备份插件目录 ${rootName} 不安全`, { cause: err });
  }
  scene.openFds.add(dirFd);
  scene.stack.push({ fd: dirFd, abs: path.join(scene.backupDir, rootName) });
  while (scene.stack.length) visitHashDir(scene, scene.stack.pop() as { fd: number; abs: string });
}

/** 校验备份目录内插件条目的路径/类型/大小并返回 SHA-256 清单（拒绝符号链接，目录句柄 + 流式读取）。 */
export function hashBackupPluginFiles(
  backupDir: string,
  limits: PluginBackupLimits = DEFAULT_PLUGIN_BACKUP_LIMITS,
): Map<string, { sha256: string; size: number }> {
  const scene: HashScene = {
    backupDir,
    limits,
    result: new Map(),
    totals: { bytes: 0, files: 0 },
    openFds: new Set(),
    stack: [],
  };
  let rootFd: number;
  try {
    rootFd = fs.openSync(backupDir, fs.constants.O_RDONLY | (fs.constants.O_DIRECTORY || 0));
  } catch (err) {
    if ((err as { code?: string })?.code === 'ENOENT') return scene.result;
    throw new Error('备份目录不可读', { cause: err });
  }
  scene.openFds.add(rootFd);
  try {
    for (const rootName of ['plugins', 'plugins-data']) openHashRootDir(scene, rootFd, rootName);
    return scene.result;
  } finally {
    closeAllQuietly(scene.openFds);
  }
}
