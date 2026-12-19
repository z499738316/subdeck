/* L2 插件日志文件：路径校验、目录、留存清理、轮转、查询与下载（目录句柄 + O_NOFOLLOW 有界读取）。 */
import fs from 'node:fs';
import path from 'node:path';
import { pluginError } from './errors.js';
import {
  appendLineAtDirFd,
  closeFdQuietly,
  ensurePrivateDir,
  fdPath,
  logsRoot,
  openChildDirFd,
  openDirChain,
  pluginTmpRoot,
  readFileNoFollow,
} from './paths.js';
import {
  LOG_DIR_MAX_BYTES,
  LOG_FILE_MAX_BYTES,
  LOG_QUERY_DEFAULT,
  LOG_QUERY_MAX,
  LOG_RETENTION_DAYS,
  LOG_ROTATE_MAX_FILES,
} from './types.js';
import { LOG_LEVELS, parseLogLines } from './log-format.js';
import type { LogEntryView, LogLevel, LogQuery } from './log-format.js';

const LOG_FILE_NAME = 'plugin.log';

function logFilePath(dataDir: string, pluginId: string): string {
  return path.join(logsRoot(dataDir, pluginId), LOG_FILE_NAME);
}

function rotatedPath(base: string, index: number): string {
  return `${base}.${index}`;
}

function rotatedName(index: number): string {
  return `${LOG_FILE_NAME}.${index}`;
}

function isoNow(clock: () => number): string {
  return new Date(clock()).toISOString();
}

function lstatOrNull(target: string): fs.Stats | null {
  try {
    return fs.lstatSync(target);
  } catch {
    return null;
  }
}

/** 逐级打开 plugins-data/<id>/logs 目录句柄（O_DIRECTORY|O_NOFOLLOW）；不存在返回 null。 */
function openLogsDirFd(dataDir: string, pluginId: string): number | null {
  try {
    return openDirChain(dataDir, ['plugins-data', pluginId, 'logs']);
  } catch (err) {
    if ((err as { code?: string })?.code === 'ENOENT') return null;
    throw pluginError('internal', { message: '日志目录不可用' });
  }
}

function countTreeBytesAtFd(rootFd: number): number {
  let bytes = 0;
  let nodes = 0;
  const frames: Array<{ fd: number; owned: boolean }> = [{ fd: rootFd, owned: false }];
  while (frames.length) {
    const frame = frames.pop() as { fd: number; owned: boolean };
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(fdPath(frame.fd), { withFileTypes: true });
    } catch {
      entries = [];
    }
    for (const entry of entries) {
      if (nodes >= 50_000) break;
      nodes += 1;
      const stat = lstatOrNull(fdPath(frame.fd, entry.name));
      if (!stat || stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        try {
          frames.push({ fd: openChildDirFd(frame.fd, entry.name), owned: true });
        } catch {
          /* 跳过不可读/被替换的子目录 */
        }
      } else if (stat.isFile()) {
        bytes += stat.size;
      }
    }
    if (frame.owned) closeFdQuietly(frame.fd);
  }
  return bytes;
}

function safeLogBytes(pluginId: string, dataDir: string): number {
  let fd: number | null = null;
  try {
    fd = openLogsDirFd(dataDir, pluginId);
    if (fd === null) return 0;
    return countTreeBytesAtFd(fd);
  } catch {
    return 0;
  } finally {
    closeFdQuietly(fd);
  }
}

function cleanupOldLogs(base: string): void {
  const retired = path.join(base, 'logs-retired-placeholder');
  void retired;
}

export { logFilePath, rotatedPath, safeLogBytes, cleanupOldLogs, isoNow };
export const LOG_PATH_HELPERS = Object.freeze({
  ensureDirs(dataDir: string, pluginId: string) {
    ensurePrivateDir(path.resolve(dataDir));
    ensurePrivateDir(dataDir);
    ensurePrivateDir(logsRoot(dataDir, pluginId));
    ensurePrivateDir(pluginTmpRoot(dataDir, pluginId));
  },
});

function logNamesAtFd(dirFd: number): string[] {
  const names: string[] = [];
  for (let index = LOG_ROTATE_MAX_FILES; index >= 1; index -= 1) {
    const name = rotatedName(index);
    const stat = lstatOrNull(fdPath(dirFd, name));
    if (stat && !stat.isSymbolicLink() && stat.isFile()) names.push(name);
  }
  const baseStat = lstatOrNull(fdPath(dirFd, LOG_FILE_NAME));
  if (baseStat && !baseStat.isSymbolicLink() && baseStat.isFile()) names.push(LOG_FILE_NAME);
  return names;
}

export function listLogFiles(dataDir: string, pluginId: string): string[] {
  let fd: number | null = null;
  try {
    fd = openLogsDirFd(dataDir, pluginId);
    if (fd === null) return [];
    const root = logsRoot(dataDir, pluginId);
    return logNamesAtFd(fd).map((name) => path.join(root, name));
  } catch {
    return [];
  } finally {
    closeFdQuietly(fd);
  }
}

function unlinkAtFd(dirFd: number, name: string): void {
  try {
    if (!lstatOrNull(fdPath(dirFd, name))) return;
    fs.unlinkSync(fdPath(dirFd, name));
  } catch {
    /* 清理失败忽略 */
  }
}

function trimAtFd(dirFd: number, clock: () => number): void {
  const cutoff = clock() - LOG_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  for (let index = 1; index <= LOG_ROTATE_MAX_FILES; index += 1) {
    const name = rotatedName(index);
    try {
      const stat = lstatOrNull(fdPath(dirFd, name));
      if (!stat) continue;
      if (stat.isSymbolicLink()) {
        unlinkAtFd(dirFd, name);
      } else if (!stat.isFile()) {
        continue;
      } else if (stat.mtimeMs < cutoff) {
        fs.rmSync(fdPath(dirFd, name), { force: true });
      }
    } catch {
      /* 不存在 */
    }
  }
  let guard = 0;
  while (countTreeBytesAtFd(dirFd) > LOG_DIR_MAX_BYTES && guard < LOG_ROTATE_MAX_FILES + 2) {
    guard += 1;
    let removed = false;
    for (let index = LOG_ROTATE_MAX_FILES; index >= 1; index -= 1) {
      const name = rotatedName(index);
      const stat = lstatOrNull(fdPath(dirFd, name));
      if (!stat) continue;
      if (stat.isSymbolicLink()) unlinkAtFd(dirFd, name);
      else if (stat.isFile()) fs.rmSync(fdPath(dirFd, name), { force: true });
      else continue;
      removed = true;
      break;
    }
    if (!removed) break;
  }
}

export function trimLogDirectory(dataDir: string, pluginId: string, clock: () => number): void {
  let fd: number | null = null;
  try {
    fd = openLogsDirFd(dataDir, pluginId);
    if (fd === null) return;
    trimAtFd(fd, clock);
  } catch {
    /* 日志目录异常时不触发外部操作 */
  } finally {
    closeFdQuietly(fd);
  }
}

export function rotateIfNeeded(
  dataDir: string,
  pluginId: string,
  incomingBytes: number,
  clock: () => number,
): void {
  let fd: number | null = null;
  try {
    fd = openLogsDirFd(dataDir, pluginId);
    if (fd === null) return;
    const baseStat = lstatOrNull(fdPath(fd, LOG_FILE_NAME));
    if (baseStat?.isSymbolicLink()) {
      unlinkAtFd(fd, LOG_FILE_NAME);
      return;
    }
    if (!baseStat?.isFile()) return;
    if (baseStat.size + incomingBytes <= LOG_FILE_MAX_BYTES) return;
    for (let index = LOG_ROTATE_MAX_FILES - 1; index >= 1; index -= 1) {
      const fromName = rotatedName(index);
      const toName = rotatedName(index + 1);
      const fromStat = lstatOrNull(fdPath(fd, fromName));
      if (!fromStat) continue;
      if (fromStat.isSymbolicLink()) {
        unlinkAtFd(fd, fromName);
        continue;
      }
      if (!fromStat.isFile()) continue;
      const toStat = lstatOrNull(fdPath(fd, toName));
      if (toStat?.isSymbolicLink()) unlinkAtFd(fd, toName);
      fs.renameSync(fdPath(fd, fromName), fdPath(fd, toName));
    }
    const current = lstatOrNull(fdPath(fd, LOG_FILE_NAME));
    if (current?.isFile()) {
      const first = rotatedName(1);
      const firstStat = lstatOrNull(fdPath(fd, first));
      if (firstStat?.isSymbolicLink()) unlinkAtFd(fd, first);
      fs.renameSync(fdPath(fd, LOG_FILE_NAME), fdPath(fd, first));
    }
    trimAtFd(fd, clock);
  } finally {
    closeFdQuietly(fd);
  }
}

/** 在受控目录句柄下追加一行日志（O_NOFOLLOW + fstat 上限）。 */
export function appendLogLine(
  dataDir: string,
  pluginId: string,
  line: Buffer,
  maxBytes: number,
): void {
  let fd: number | null = null;
  try {
    fd = openLogsDirFd(dataDir, pluginId);
    if (fd === null) throw pluginError('internal', { message: '日志目录不可用' });
    appendLineAtDirFd(fd, LOG_FILE_NAME, line, maxBytes);
  } finally {
    closeFdQuietly(fd);
  }
}

function parseFileEntries(file: string): LogEntryView[] {
  const stat = lstatOrNull(file);
  if (!stat || stat.isSymbolicLink() || !stat.isFile()) return [];
  if (stat.size > LOG_FILE_MAX_BYTES + 1024) return [];
  try {
    const bytes = readFileNoFollow(file, LOG_FILE_MAX_BYTES + 1024);
    return parseLogLines(bytes);
  } catch (err) {
    if ((err as { code?: string })?.code === 'ENOENT') return [];
    const extra = (err as { extra?: { code?: string } })?.extra?.code;
    if (extra === 'invalid_package') return [];
    throw pluginError('internal', { message: '日志读取失败' });
  }
}

export function queryLogs(dataDir: string, pluginId: string, query: LogQuery): LogEntryView[] {
  const limit = Math.min(Math.max(query.limit ?? LOG_QUERY_DEFAULT, 1), LOG_QUERY_MAX);
  if (query.level && !LOG_LEVELS.includes(query.level as LogLevel)) {
    throw pluginError('invalid_params', { message: '日志级别无效' });
  }
  let fd: number | null = null;
  try {
    fd = openLogsDirFd(dataDir, pluginId);
    if (fd === null) return [];
    const entries: LogEntryView[] = [];
    for (const name of logNamesAtFd(fd)) {
      entries.push(...parseFileEntries(fdPath(fd, name)));
    }
    const filtered = entries.filter((entry) => {
      if (query.level && entry.level !== query.level) return false;
      if (query.before && entry.time >= query.before) return false;
      return true;
    });
    return filtered.slice(-limit);
  } catch (err) {
    if ((err as { extra?: { code?: string } })?.extra?.code === 'invalid_params') throw err;
    throw pluginError('internal', { message: '日志读取失败' });
  } finally {
    closeFdQuietly(fd);
  }
}

export function readLogDownload(dataDir: string, pluginId: string): Buffer {
  let fd: number | null = null;
  try {
    fd = openLogsDirFd(dataDir, pluginId);
    if (fd === null) return Buffer.alloc(0);
    const target = fdPath(fd, LOG_FILE_NAME);
    try {
      return readFileNoFollow(target, LOG_FILE_MAX_BYTES + 1024);
    } catch (err) {
      if ((err as { code?: string })?.code === 'ENOENT') return Buffer.alloc(0);
      const extra = (err as { extra?: { code?: string } })?.extra?.code;
      if (extra === 'invalid_package') {
        if (lstatOrNull(target)) throw pluginError('internal', { message: '日志读取失败' });
        return Buffer.alloc(0);
      }
      return Buffer.alloc(0);
    }
  } catch (err) {
    if ((err as { extra?: { code?: string } })?.extra?.code === 'internal') throw err;
    throw pluginError('internal', { message: '日志读取失败' });
  } finally {
    closeFdQuietly(fd);
  }
}
