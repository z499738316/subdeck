/*
 * 滚动保留（R07）：只识别本功能最终包名（subdeck-backup-<UTC>[-随机].tar.gz[.enc]）的
 * 普通文件；不递归、不跟随符号链接、不删目录；先成功发布新包再调用；当前新包永不作为
 * 删除候选；删除失败保留并警告，不升级为失败。
 */
import path from 'node:path';
import { FINAL_NAME_PATTERN, MIN_RETENTION, MAX_RETENTION } from './constants.js';
import { defaultFsOps } from './fs-ops.js';

export function parseFinalName(name) {
  const match = FINAL_NAME_PATTERN.exec(String(name || ''));
  if (!match) return null;
  return {
    name: String(name),
    timestamp: match[1],
    suffix: match[2] || '',
    encrypted: Boolean(match[3]),
  };
}

export function compareOldestFirst(left, right) {
  if (left.timestamp !== right.timestamp) return left.timestamp < right.timestamp ? -1 : 1;
  return left.name < right.name ? -1 : left.name > right.name ? 1 : 0;
}

/** 读取备份目录中的本功能最终文件；目录不存在视为空。 */
export function listLocalBackups(dir, fsOps = defaultFsOps) {
  let names;
  try {
    names = fsOps.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    if (err?.code === 'ENOENT') return [];
    throw err;
  }
  const files = [];
  for (const entry of names) {
    const name = typeof entry === 'string' ? entry : entry.name;
    const parsed = parseFinalName(name);
    if (!parsed) continue;
    const target = path.join(dir, name);
    let stat;
    try {
      stat = fsOps.lstatSync(target);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink() || !stat.isFile()) continue;
    files.push({ ...parsed, path: target, size: Number(stat.size) || 0 });
  }
  return files.sort(compareOldestFirst);
}

/** 选出超出保留份数的最旧文件；currentName 永不参与删除。 */
export function selectDeletions(files, retention, currentName = '') {
  const keep = Math.min(MAX_RETENTION, Math.max(MIN_RETENTION, Math.trunc(Number(retention) || 0)));
  const candidates = files.filter((file) => file.name !== currentName).sort(compareOldestFirst);
  const excess = files.length - keep;
  if (excess <= 0) return [];
  return candidates.slice(0, excess);
}

/**
 * 执行本地保留清理。
 * @returns {{deleted:string[], warnings:Array<{category:string,count:number}>}}
 */
export function cleanupLocal({ dir, retention, currentName, fsOps = defaultFsOps }) {
  const files = listLocalBackups(dir, fsOps);
  const targets = selectDeletions(files, retention, currentName);
  const deleted = [];
  let failed = 0;
  for (const file of targets) {
    try {
      fsOps.rmSync(file.path, { force: false });
      deleted.push(file.name);
    } catch {
      failed += 1;
    }
  }
  return {
    deleted,
    warnings: failed ? [{ category: 'delete_failed', count: failed }] : [],
  };
}
