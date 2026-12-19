/* L2 升级前数据快照：plugins-data 子集复制、宿主专属目录、保留最近 2 份与恢复。 */
import fs from 'node:fs';
import path from 'node:path';
import { pluginError } from './errors.js';
import { copyFileNoFollow, copyTreeNoSymlink } from './archive.js';
import {
  closeFdQuietly,
  dataRoot,
  ensurePrivateDir,
  fdPath,
  listSubdirs,
  openChildDirFd,
  openDirChain,
  removeTreeStrict,
  snapshotsRoot,
} from './paths.js';
import { SNAPSHOT_KEEP } from './types.js';

const SNAPSHOT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
function failSnapshot(message: string): never {
  throw pluginError('snapshot_failed', { message });
}

function utcStamp(ms: number): string {
  return new Date(ms)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
}

function snapshotSkip(rel: string): boolean {
  const first = rel.split('/')[0];
  return first === 'logs' || first === 'tmp';
}

export function listSnapshots(dataDir: string, pluginId: string): string[] {
  return listSubdirs(snapshotsRoot(dataDir, pluginId)).filter((name) =>
    SNAPSHOT_NAME_PATTERN.test(name),
  );
}

function pruneSnapshots(dataDir: string, pluginId: string): void {
  const root = snapshotsRoot(dataDir, pluginId);
  const names = listSnapshots(dataDir, pluginId);
  const ranked = names
    .map((name) => {
      try {
        const stat = fs.lstatSync(path.join(root, name));
        return { name, mtime: stat.mtimeMs };
      } catch {
        return { name, mtime: 0 };
      }
    })
    .sort((a, b) => b.mtime - a.mtime || b.name.localeCompare(a.name));
  for (const extra of ranked.slice(SNAPSHOT_KEEP)) {
    try {
      removeTreeStrict(root, path.join(root, extra.name));
    } catch {
      /* 清理旧快照失败不阻塞升级 */
    }
  }
}

export function createSnapshot(
  dataDir: string,
  pluginId: string,
  version: string,
  clock: () => number,
  warn?: (message: string) => void,
): string {
  const source = dataRoot(dataDir, pluginId);
  const root = ensurePrivateDir(snapshotsRoot(dataDir, pluginId));
  const stamp = utcStamp(clock());
  let name = `${version}-${stamp}`;
  let suffix = 1;
  while (fs.existsSync(path.join(root, name))) {
    suffix += 1;
    name = `${version}-${stamp}-${suffix}`;
  }
  const target = path.join(root, name);
  if (!SNAPSHOT_NAME_PATTERN.test(name)) {
    failSnapshot('快照名称无效');
  }
  try {
    fs.mkdirSync(target, { mode: 0o700 });
    fs.chmodSync(target, 0o700);
    if (fs.existsSync(source)) {
      copyTreeNoSymlink(source, target, { skip: snapshotSkip, ...(warn ? { warn } : {}) });
    }
    pruneSnapshots(dataDir, pluginId);
    return name;
  } catch (err) {
    try {
      fs.rmSync(target, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    if ((err as { extra?: { code?: string } })?.extra?.code) throw err;
    failSnapshot('创建数据快照失败');
  }
}

function openSnapshotDirFd(dataDir: string, pluginId: string, name: string): number {
  if (!SNAPSHOT_NAME_PATTERN.test(name)) {
    failSnapshot('快照名称无效');
  }
  snapshotsRoot(dataDir, pluginId);
  try {
    return openDirChain(dataDir, ['plugin-snapshots', pluginId, name]);
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code === 'ENOENT') {
      failSnapshot('快照不存在');
    }
    if ((err as { extra?: { code?: string } })?.extra?.code) throw err;
    failSnapshot('快照目录异常');
  }
}

interface SnapshotEntry {
  rel: string;
  dir: boolean;
}

function collectSnapshotEntries(snapshotFd: number): SnapshotEntry[] {
  const entries: SnapshotEntry[] = [];
  const openFds = new Set<number>();
  const stack: Array<{ fd: number; rel: string }> = [{ fd: snapshotFd, rel: '' }];
  try {
    while (stack.length) {
      const current = stack.pop() as { fd: number; rel: string };
      let names: string[];
      try {
        names = fs.readdirSync(fdPath(current.fd));
      } catch {
        failSnapshot('快照读取失败');
      }
      for (const name of names) {
        if (!name || name === '.' || name === '..' || /[\\/]/.test(name)) {
          failSnapshot('快照包含非法路径');
        }
        const childRel = current.rel ? `${current.rel}/${name}` : name;
        const childPath = fdPath(current.fd, name);
        let stat: fs.Stats;
        try {
          stat = fs.lstatSync(childPath);
        } catch {
          failSnapshot('快照读取失败');
        }
        if (stat.isSymbolicLink()) {
          failSnapshot('快照包含符号链接');
        }
        if (stat.isDirectory()) {
          entries.push({ rel: childRel, dir: true });
          let childFd: number;
          try {
            childFd = openChildDirFd(current.fd, name);
          } catch {
            failSnapshot('快照包含符号链接');
          }
          openFds.add(childFd);
          stack.push({ fd: childFd, rel: childRel });
          continue;
        }
        if (!stat.isFile()) failSnapshot('快照包含不支持的文件类型');
        entries.push({ rel: childRel, dir: false });
        if (entries.length > 100_000) failSnapshot('快照条目过多');
      }
      if (current.fd !== snapshotFd) {
        try {
          fs.closeSync(current.fd);
          openFds.delete(current.fd);
        } catch {
          /* ignore */
        }
      }
    }
    return entries;
  } finally {
    for (const fd of openFds) closeFdQuietly(fd);
  }
}

function partsOf(rel: string): string[] {
  return rel.split('/').filter(Boolean);
}

/** 恢复快照到插件数据目录：先完整校验快照，再保留 logs/tmp 替换其余数据。 */
export function restoreSnapshot(dataDir: string, pluginId: string, snapshotName: string): void {
  const snapshotFd = openSnapshotDirFd(dataDir, pluginId, snapshotName);
  const targetRoot = dataRoot(dataDir, pluginId);
  let targetFd: number | null = null;
  try {
    const entries = collectSnapshotEntries(snapshotFd);
    ensurePrivateDir(targetRoot);
    targetFd = openDirChain(dataDir, ['plugins-data', pluginId]);
    for (const name of fs.readdirSync(fdPath(targetFd))) {
      if (name === 'logs' || name === 'tmp') continue;
      const entryPath = fdPath(targetFd, name);
      const stat = fs.lstatSync(entryPath, { throwIfNoEntry: false });
      if (!stat) continue;
      if (stat.isSymbolicLink()) {
        fs.unlinkSync(entryPath);
        continue;
      }
      removeTreeStrict(targetRoot, path.join(targetRoot, name));
    }
    for (const entry of entries) {
      const parts = partsOf(entry.rel);
      if (entry.dir) {
        const out = fdPath(targetFd, ...parts);
        fs.mkdirSync(out, { recursive: true, mode: 0o700 });
        fs.chmodSync(out, 0o700);
      } else {
        const out = fdPath(targetFd, ...parts);
        const parent = path.dirname(out);
        fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
        copyFileNoFollow(fdPath(snapshotFd, ...parts), out, 0o600);
      }
    }
  } finally {
    closeFdQuietly(snapshotFd);
    closeFdQuietly(targetFd);
  }
}

export function deletePluginSnapshots(dataDir: string, pluginId: string): void {
  const root = path.resolve(dataDir, 'plugin-snapshots');
  const target = snapshotsRoot(dataDir, pluginId);
  const stat = fs.lstatSync(target, { throwIfNoEntry: false });
  if (!stat) return;
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    failSnapshot('快照目录异常');
  }
  removeTreeStrict(root, target);
}
