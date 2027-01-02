/* 恢复备份中的 plugins/ 与 plugins-data/：校验、暂存、原子替换与失败回滚。 */
import fs from 'node:fs';
import path from 'node:path';
import { PlatformError } from './errors.js';
import {
  hashBackupPluginFiles,
  isPluginBackupEntry,
  parseChecksumLines,
} from '../modules/backup/plugin-entries.js';
import type { BackupManifest } from './backup.js';
import { resolvePluginBackupLimits } from './backup.js';
import type { PluginBackupLimits } from '../modules/backup/plugin-entries.js';

const PLUGIN_ROOTS = ['plugins', 'plugins-data'] as const;

export interface PluginRestoreRecord {
  placed: boolean;
  targetDir: string;
  roots: Array<{
    name: string;
    staged: string;
    rollback: string;
    hadOriginal: boolean;
  }>;
}

function regularFile(filePath: string): boolean {
  try {
    const stat = fs.lstatSync(filePath);
    return stat.isFile() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

function verifyChecksumCoverage(
  backupDir: string,
  hashes: Map<string, { sha256: string; size: number }>,
  manifest: BackupManifest,
): void {
  if (hashes.size === 0 && !manifest.plugins?.present) return;
  const sumsPath = path.join(backupDir, 'SHA256SUMS');
  if (!regularFile(sumsPath)) {
    throw new PlatformError('RESTORE_MANIFEST_INVALID', '备份缺少 SHA256SUMS');
  }
  const sums = parseChecksumLines(fs.readFileSync(sumsPath, 'utf8'));
  for (const [name, info] of hashes) {
    if (sums.get(name) !== info.sha256) {
      throw new PlatformError('RESTORE_DATABASE_TAMPERED', '备份插件条目 SHA256 校验失败');
    }
  }
  for (const name of sums.keys()) {
    if (isPluginBackupEntry(name) && !hashes.has(name)) {
      throw new PlatformError('RESTORE_MANIFEST_INVALID', '校验清单引用了缺失的插件条目');
    }
  }
  if (manifest.plugins) {
    if (manifest.plugins.files !== hashes.size) {
      throw new PlatformError('RESTORE_MANIFEST_INVALID', '备份插件条目数与 manifest 不一致');
    }
    const bytes = [...hashes.values()].reduce((sum, item) => sum + item.size, 0);
    if (manifest.plugins.bytes !== bytes) {
      throw new PlatformError('RESTORE_MANIFEST_INVALID', '备份插件条目字节数与 manifest 不一致');
    }
  }
}

export function verifyRestorePluginFiles(
  backupDir: string,
  manifest: BackupManifest,
  limits: PluginBackupLimits = resolvePluginBackupLimits(),
): void {
  let hashes: Map<string, { sha256: string; size: number }>;
  try {
    hashes = hashBackupPluginFiles(backupDir, limits);
  } catch {
    throw new PlatformError('RESTORE_BACKUP_INVALID', '备份插件条目包含不安全路径或符号链接');
  }
  verifyChecksumCoverage(backupDir, hashes, manifest);
}

function setTreeReadOnly(root: string): void {
  const dirs: string[] = [root];
  const stack = [root];
  while (stack.length) {
    const current = stack.pop() as string;
    for (const name of fs.readdirSync(current)) {
      const full = path.join(current, name);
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

function removeTreeQuietly(target: string): boolean {
  try {
    if (!fs.existsSync(target)) return true;
    const stat = fs.lstatSync(target);
    if (stat.isDirectory() && !stat.isSymbolicLink()) makeTreeWritable(target);
    fs.rmSync(target, { recursive: true, force: true });
    return !fs.existsSync(target);
  } catch {
    /* 回滚清理失败保留副本 */
    return false;
  }
}

function copyRegularFileStrict(from: string, to: string): void {
  let inFd: number;
  try {
    inFd = fs.openSync(from, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  } catch {
    throw new PlatformError('RESTORE_BACKUP_INVALID', '备份插件条目不可读');
  }
  let outFd: number | null = null;
  try {
    const stat = fs.fstatSync(inFd);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new PlatformError('RESTORE_BACKUP_INVALID', '备份插件条目类型非法');
    }
    outFd = fs.openSync(
      to,
      fs.constants.O_WRONLY |
        fs.constants.O_CREAT |
        fs.constants.O_EXCL |
        (fs.constants.O_NOFOLLOW || 0),
      0o600,
    );
    const buffer = Buffer.alloc(64 * 1024);
    let total = 0;
    for (;;) {
      const read = fs.readSync(inFd, buffer, 0, buffer.length, null);
      if (read <= 0) break;
      total += read;
      let offset = 0;
      while (offset < read) offset += fs.writeSync(outFd, buffer, offset, read - offset);
    }
    if (total !== stat.size) {
      throw new PlatformError('RESTORE_BACKUP_INVALID', '备份插件条目读取不完整');
    }
    fs.fchmodSync(outFd, 0o600);
  } finally {
    if (outFd !== null) fs.closeSync(outFd);
    fs.closeSync(inFd);
  }
}

function copyTreeSafe(source: string, target: string): void {
  fs.mkdirSync(target, { mode: 0o700 });
  fs.chmodSync(target, 0o700);
  const stack: Array<{ src: string; dst: string }> = [{ src: source, dst: target }];
  while (stack.length) {
    const current = stack.pop() as { src: string; dst: string };
    const dirStat = fs.lstatSync(current.src);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new PlatformError('RESTORE_BACKUP_INVALID', '备份插件目录包含符号链接');
    }
    for (const name of fs.readdirSync(current.src)) {
      const from = path.join(current.src, name);
      const to = path.join(current.dst, name);
      const stat = fs.lstatSync(from);
      if (stat.isSymbolicLink()) {
        throw new PlatformError('RESTORE_BACKUP_INVALID', '备份插件条目包含符号链接');
      }
      if (stat.isDirectory()) {
        fs.mkdirSync(to, { mode: 0o700 });
        fs.chmodSync(to, 0o700);
        stack.push({ src: from, dst: to });
      } else if (stat.isFile()) {
        copyRegularFileStrict(from, to);
      } else {
        throw new PlatformError('RESTORE_BACKUP_INVALID', '备份插件条目类型非法');
      }
    }
  }
}

function stageRoot(backupDir: string, targetDir: string, stamp: string, name: string) {
  const source = path.join(backupDir, name);
  if (!fs.existsSync(source)) return null;
  const staged = path.join(targetDir, `.${name}.restore-${stamp}`);
  const rollback = path.join(targetDir, `.rollback-${stamp}-${name}`);
  fs.rmSync(staged, { recursive: true, force: true });
  copyTreeSafe(source, staged);
  if (name === 'plugins') setTreeReadOnly(staged);
  const target = path.join(targetDir, name);
  let hadOriginal = false;
  if (fs.existsSync(target)) {
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new PlatformError('RESTORE_TARGET_INVALID', '恢复目标插件目录包含符号链接或非目录');
    }
    fs.renameSync(target, rollback);
    hadOriginal = true;
  }
  try {
    fs.renameSync(staged, target);
  } catch (err) {
    if (hadOriginal) fs.renameSync(rollback, target);
    throw err;
  }
  return { name, staged, rollback, hadOriginal };
}

export function placePluginDirsSafe(
  backupDir: string,
  targetDir: string,
  stamp: string,
): PluginRestoreRecord {
  const record: PluginRestoreRecord = { placed: false, targetDir, roots: [] };
  try {
    for (const name of PLUGIN_ROOTS) {
      const root = stageRoot(backupDir, targetDir, stamp, name);
      if (root) {
        record.roots.push(root);
        record.placed = true;
      }
    }
    return record;
  } catch (err) {
    const rollback = rollbackPluginDirs(record);
    if (!rollback.ok) {
      const retained = rollback.retained.length
        ? `；已保留可恢复副本/残留项：${rollback.retained.join(', ')}`
        : '';
      throw new PlatformError(
        'RESTORE_ROLLBACK_FAILED',
        `恢复未完成，需人工处理：插件目录回滚失败${retained}。请停止服务并按恢复文档人工恢复。`,
        { cause: err, detail: { retained: rollback.retained } },
      );
    }
    throw err;
  }
}

export interface PluginRollbackResult {
  ok: boolean;
  retained: string[];
}

export function rollbackPluginDirs(record: PluginRestoreRecord): PluginRollbackResult {
  const retained: string[] = [];
  let ok = true;
  const keep = (root: PluginRestoreRecord['roots'][number]): void => {
    const label =
      root.hadOriginal && fs.existsSync(root.rollback) ? path.basename(root.rollback) : root.name;
    if (!retained.includes(label)) retained.push(label);
  };
  for (const root of [...record.roots].reverse()) {
    const target = path.join(record.targetDir, root.name);
    if (!removeTreeQuietly(target)) {
      ok = false;
      keep(root);
      continue;
    }
    if (root.hadOriginal) {
      try {
        if (!fs.existsSync(root.rollback)) throw new Error('缺少插件回滚副本');
        fs.renameSync(root.rollback, target);
      } catch {
        ok = false;
        keep(root);
      }
    }
    removeTreeQuietly(root.staged);
  }
  return { ok, retained };
}

export function commitPluginDirs(record: PluginRestoreRecord): void {
  for (const root of record.roots) removeTreeQuietly(root.rollback);
}
