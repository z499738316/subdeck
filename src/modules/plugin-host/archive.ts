/* L2 插件包归档：解析 zip/tar/tar.gz 到临时目录、定位 plugin.json 根与仓库子路径。 */
import fs from 'node:fs';
import path from 'node:path';
import { extractZip } from './archive-zip.js';
import { extractTarBytes, detectArchiveKind } from './archive-tar.js';
import { pluginError } from './errors.js';
import { validateArchiveEntryPath } from './archive-zip.js';
import { closeFdQuietly, fdPath, openChildDirFd, openDirFd, safeOpenFlags } from './paths.js';

export interface TreeStats {
  bytes: number;
  files: number;
}

export { detectArchiveKind };

export interface ExtractedArchive {
  files: number;
  bytes: number;
}

export async function extractArchiveBytes(
  bytes: Buffer,
  kind: 'zip' | 'tar' | 'tar.gz',
  destDir: string,
): Promise<ExtractedArchive> {
  if (bytes.length > 20 * 1024 * 1024) {
    throw pluginError('invalid_package', { message: '插件包超过 20 MiB 上限' });
  }
  if (kind === 'zip') return extractZip(bytes, destDir);
  return extractTarBytes(bytes, destDir, { gzip: kind === 'tar.gz' });
}

export async function extractUploadArchive(
  bytes: Buffer,
  fileName: string,
  destDir: string,
): Promise<ExtractedArchive> {
  return extractArchiveBytes(bytes, detectArchiveKind(fileName), destDir);
}

function lstatRegular(target: string): fs.Stats | null {
  try {
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink()) return null;
    return stat;
  } catch {
    return null;
  }
}

function listTopLevel(root: string): string[] {
  try {
    return fs.readdirSync(root).sort();
  } catch {
    return [];
  }
}

/** 上传包要求 plugin.json 位于包根或唯一顶层目录；拒绝混合嵌套。 */
export function locatePackageRoot(extractDir: string): string {
  const rootManifest = path.join(extractDir, 'plugin.json');
  const rootStat = lstatRegular(rootManifest);
  if (rootStat?.isFile()) return extractDir;
  const tops = listTopLevel(extractDir);
  if (tops.length !== 1) {
    throw pluginError('invalid_package', {
      message: '插件包必须在根目录或唯一顶层目录包含 plugin.json',
    });
  }
  const topDir = path.join(extractDir, tops[0]);
  const stat = lstatRegular(topDir);
  if (!stat?.isDirectory()) {
    throw pluginError('invalid_package', { message: '插件包顶层必须是唯一目录' });
  }
  const nestedManifest = path.join(topDir, 'plugin.json');
  if (!lstatRegular(nestedManifest)?.isFile()) {
    throw pluginError('invalid_package', {
      message: '插件包必须在根目录或唯一顶层目录包含 plugin.json',
    });
  }
  return topDir;
}

function repoBase(root: string): string {
  const tops = listTopLevel(root);
  if (tops.length !== 1) return root;
  const only = path.join(root, tops[0]);
  const stat = lstatRegular(only);
  return stat?.isDirectory() ? only : root;
}

function requireRepoManifest(root: string): string {
  try {
    return locatePackageRoot(root);
  } catch (err) {
    if ((err as { extra?: { code?: string } })?.extra?.code === 'invalid_package') {
      throw pluginError('manifest_invalid', { message: '缺少 plugin.json' });
    }
    throw err;
  }
}

/** Git 仓库归档：取唯一顶层目录下的仓库内路径；路径逐段校验不得穿越。 */
export function locateRepoPackageRoot(extractDir: string, repoPath: string): string {
  const base = repoBase(extractDir);
  const trimmed = String(repoPath || '')
    .trim()
    .replace(/^\/+|\/+$/g, '');
  if (!trimmed) {
    const direct = path.join(base, 'plugin.json');
    if (lstatRegular(direct)?.isFile()) return base;
    return requireRepoManifest(base);
  }
  const segments = validateArchiveEntryPath(trimmed);
  let current = base;
  for (const segment of segments) {
    current = path.join(current, segment);
    const stat = lstatRegular(current);
    if (!stat?.isDirectory()) {
      throw pluginError('invalid_package', { message: '仓库内路径不存在或不是目录' });
    }
  }
  const manifest = path.join(current, 'plugin.json');
  if (lstatRegular(manifest)?.isFile()) return current;
  return requireRepoManifest(current);
}

export function readPluginJsonRaw(packageRoot: string): { bytes: Buffer; json: unknown } {
  const manifestPath = path.join(packageRoot, 'plugin.json');
  const stat = lstatRegular(manifestPath);
  if (!stat?.isFile()) {
    throw pluginError('manifest_invalid', { message: '缺少 plugin.json' });
  }
  if (stat.size > 64 * 1024) {
    throw pluginError('manifest_invalid', { message: 'plugin.json 超过 64 KiB' });
  }
  const fd = fs.openSync(manifestPath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  let json: unknown;
  try {
    json = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw pluginError('manifest_invalid', { message: 'plugin.json 不是合法 JSON' });
  }
  return { bytes, json };
}

function assertEntryInsidePackage(packageRoot: string, entry: string, kind: 'entry' | 'ui') {
  const segments = validateArchiveEntryPath(entry);
  const target = path.join(packageRoot, ...segments);
  const rel = path.relative(packageRoot, target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw pluginError('manifest_invalid', {
      message: kind === 'ui' ? 'ui.entry 越界' : 'entry 越界',
    });
  }
  let current = packageRoot;
  for (const segment of segments) {
    current = path.join(current, segment);
    const stat = lstatRegular(current);
    if (!stat) {
      throw pluginError('manifest_invalid', {
        message: kind === 'ui' ? 'ui.entry 文件不存在' : 'entry 文件不存在',
      });
    }
    if (stat.isSymbolicLink()) {
      throw pluginError('manifest_invalid', { message: '入口路径包含符号链接' });
    }
  }
  const finalStat = lstatRegular(target);
  if (!finalStat?.isFile()) {
    throw pluginError('manifest_invalid', {
      message: kind === 'ui' ? 'ui.entry 必须是普通文件' : 'entry 必须是普通文件',
    });
  }
  return target;
}

export function assertPackageEntryFiles(
  packageRoot: string,
  manifest: { entry: string; ui?: { entry: string } },
): { entryPath: string; uiPath: string | null } {
  const entryPath = assertEntryInsidePackage(packageRoot, manifest.entry, 'entry');
  const uiPath = manifest.ui
    ? assertEntryInsidePackage(packageRoot, manifest.ui.entry, 'ui')
    : null;
  return { entryPath, uiPath };
}

export function readPackageFile(packageRoot: string, relative: string): Buffer | null {
  const segments = validateArchiveEntryPath(relative);
  const stat = lstatRegular(path.join(packageRoot, ...segments));
  if (!stat?.isFile()) return null;
  return fs.readFileSync(path.join(packageRoot, ...segments));
}

function lstatOrNull(target: string): fs.Stats | null {
  try {
    return fs.lstatSync(target);
  } catch {
    return null;
  }
}

export function treeStats(root: string): TreeStats {
  const stat = lstatOrNull(root);
  if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) return { bytes: 0, files: 0 };
  const stack = [root];
  let bytes = 0;
  let files = 0;
  const maxNodes = 50000;
  while (stack.length) {
    const current = stack.pop() as string;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (files > maxNodes) return { bytes, files };
      const full = path.join(current, entry.name);
      const item = lstatOrNull(full);
      if (!item || item.isSymbolicLink()) continue;
      if (item.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (item.isFile()) {
        bytes += item.size;
        files += 1;
      }
    }
  }
  return { bytes, files };
}

export function copyFileNoFollow(source: string, target: string, mode = 0o600): number {
  const inFd = fs.openSync(source, safeOpenFlags(fs.constants.O_RDONLY));
  let outFd: number | null = null;
  try {
    const inStat = fs.fstatSync(inFd);
    if (!inStat.isFile() || inStat.isSymbolicLink()) {
      throw pluginError('invalid_package', { message: '文件类型不支持' });
    }
    outFd = fs.openSync(
      target,
      safeOpenFlags(fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL),
      mode,
    );
    const buffer = Buffer.alloc(64 * 1024);
    let total = 0;
    for (;;) {
      const read = fs.readSync(inFd, buffer, 0, buffer.length, null);
      if (read <= 0) break;
      total += read;
      let offset = 0;
      while (offset < read) {
        offset += fs.writeSync(outFd, buffer, offset, read - offset);
      }
    }
    if (total !== inStat.size) {
      throw pluginError('invalid_package', { message: '文件复制不完整' });
    }
    fs.fchmodSync(outFd, mode);
    return total;
  } finally {
    if (outFd !== null) fs.closeSync(outFd);
    fs.closeSync(inFd);
  }
}
interface CopyFrame {
  fd: number;
  src: string;
  dst: string;
  rel: string;
}

function openCopySubdir(
  frame: CopyFrame,
  name: string,
  warn?: (message: string) => void,
): number | null {
  try {
    const fd = openChildDirFd(frame.fd, name);
    if (fs.fstatSync(fd).isDirectory()) return fd;
    closeFdQuietly(fd);
    warn?.('快照/复制目录遍历遇到非目录条目，已跳过');
    return null;
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code === 'ELOOP' || code === 'ENOTDIR' || code === 'ENOENT') {
      warn?.('快照/复制目录遍历遇到符号链接或非目录，已跳过');
      return null;
    }
    throw err;
  }
}
type SymlinkKind = 'dir' | 'file' | 'other';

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
  warn?.(`快照/复制目录遍历遇到符号链接${label}，已跳过`);
}
function copyTreeChild(
  frame: CopyFrame,
  entry: fs.Dirent,
  options: { skip?: (rel: string) => boolean; warn?: (message: string) => void },
  stats: TreeStats,
): CopyFrame | null {
  const childRel = frame.rel ? `${frame.rel}/${entry.name}` : entry.name;
  if (options.skip?.(childRel)) return null;
  const nodePath = fdPath(frame.fd, entry.name);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(nodePath);
  } catch {
    return null;
  }
  if (stat.isSymbolicLink() || entry.isSymbolicLink()) {
    warnSymlink(options.warn, symlinkKind(nodePath, frame.src));
    return null;
  }
  if (stat.isFile()) {
    stats.bytes += copyFileNoFollow(nodePath, path.join(frame.dst, entry.name), 0o600);
    stats.files += 1;
    return null;
  }
  if (!stat.isDirectory()) return null;
  const childFd = openCopySubdir(frame, entry.name, options.warn);
  if (childFd === null) return null;
  const out = path.join(frame.dst, entry.name);
  fs.mkdirSync(out, { mode: 0o700 });
  fs.chmodSync(out, 0o700);
  return { fd: childFd, src: path.join(frame.src, entry.name), dst: out, rel: childRel };
}
export function copyTreeNoSymlink(
  source: string,
  target: string,
  options: { skip?: (rel: string) => boolean; warn?: (message: string) => void } = {},
): TreeStats {
  const stats: TreeStats = { bytes: 0, files: 0 };
  let rootFd: number;
  try {
    rootFd = openDirFd(source, true);
    if (!fs.fstatSync(rootFd).isDirectory()) {
      fs.closeSync(rootFd);
      return stats;
    }
  } catch {
    return stats;
  }
  const openFds = new Set<number>([rootFd]);
  try {
    fs.mkdirSync(target, { recursive: true, mode: 0o700 });
    fs.chmodSync(target, 0o700);
    const stack: CopyFrame[] = [{ fd: rootFd, src: source, dst: target, rel: '' }];
    while (stack.length) {
      const current = stack.pop() as CopyFrame;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(fdPath(current.fd), { withFileTypes: true });
      } catch {
        options.warn?.('快照/复制目录遍历无法读取目录，已跳过');
        entries = [];
      }
      for (const entry of entries) {
        const child = copyTreeChild(current, entry, options, stats);
        if (child) {
          openFds.add(child.fd);
          stack.push(child);
        }
      }
      try {
        fs.closeSync(current.fd);
        openFds.delete(current.fd);
      } catch {
        /* ignore */
      }
    }
    return stats;
  } finally {
    for (const fd of openFds) closeFdQuietly(fd);
  }
}
