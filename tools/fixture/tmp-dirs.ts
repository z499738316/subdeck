// 暂存/备份目录一律放在仓库外 os.tmpdir()，带本工具 marker，支持陈旧残留清理。
// 目录名含 pid 与随机串；SIGKILL 后仍可被 marker + 前缀发现并清理。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TOOL_MARKER, TOOL_NAME, TOOL_VERSION } from './constants.ts';

export const STAGING_PREFIX = 'subdeck-fixture-staging-';
export const BACKUP_PREFIX = 'subdeck-fixture-backup-';
export const MARKER_NAME = '.fixture-snapshot.json';
export const STALE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const TOOL_PREFIXES = [STAGING_PREFIX, BACKUP_PREFIX];

function markerPath(dir: string): string {
  return path.join(dir, MARKER_NAME);
}

function writeMarker(dir: string, kind: string): void {
  const marker = {
    tool: TOOL_NAME,
    version: TOOL_VERSION,
    marker: TOOL_MARKER,
    kind,
    pid: process.pid,
    created_at: new Date().toISOString(),
  };
  fs.writeFileSync(markerPath(dir), `${JSON.stringify(marker)}\n`, { mode: 0o600 });
}

function readMarker(dir: string): Record<string, unknown> | null {
  try {
    return JSON.parse(fs.readFileSync(markerPath(dir), 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** 创建本工具专用临时目录（700），写入 marker 便于崩溃后发现。 */
export function createToolTmpDir(kind: string): string {
  const prefix = kind === 'backup' ? BACKUP_PREFIX : STAGING_PREFIX;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}${process.pid}-`));
  fs.chmodSync(dir, 0o700);
  writeMarker(dir, kind);
  return dir;
}

/** 仅删除 os.tmpdir() 下、带本工具双字段 marker 且名字前缀匹配的目录。 */
export function removeToolTmpDir(dir: unknown): boolean {
  const resolved = path.resolve(String(dir));
  // R7：调用方虽只传内部路径，仍校验必须是 os.tmpdir() 的直接子目录。
  if (path.dirname(resolved) !== path.resolve(os.tmpdir())) return false;
  const base = path.basename(resolved);
  if (!TOOL_PREFIXES.some((prefix) => base.startsWith(prefix))) return false;
  const marker = readMarker(resolved);
  if (!marker || marker.tool !== TOOL_NAME || marker.marker !== TOOL_MARKER) return false;
  fs.rmSync(resolved, { recursive: true, force: true });
  return true;
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function isStale(dir: string, now: number, maxAgeMs: number): boolean {
  try {
    const marker = readMarker(dir);
    if (!marker || marker.tool !== TOOL_NAME || marker.marker !== TOOL_MARKER) return false;
    const stat = fs.statSync(dir);
    if (now - stat.mtimeMs < maxAgeMs) return false;
    return !isProcessAlive(Number(marker.pid));
  } catch {
    return false;
  }
}

/**
 * 启动时清理本工具遗留的陈旧目录。
 * 只处理 os.tmpdir() 下带本工具 marker、超过阈值且进程已不在的目录。
 */
export function cleanupStaleTmpDirs({
  maxAgeMs = STALE_MAX_AGE_MS,
  now = Date.now(),
}: { maxAgeMs?: number; now?: number } = {}): string[] {
  const removed: string[] = [];
  let entries: string[];
  try {
    entries = fs.readdirSync(os.tmpdir());
  } catch {
    return removed;
  }
  for (const name of entries) {
    if (!TOOL_PREFIXES.some((prefix) => name.startsWith(prefix))) continue;
    const dir = path.join(os.tmpdir(), name);
    if (!isStale(dir, now, maxAgeMs)) continue;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      removed.push(name);
    } catch {
      /* 清理失败不阻塞生成 */
    }
  }
  return removed;
}

/** 测试/部署排查用：列出本工具在 tmp 下的全部目录（只返回路径）。 */
export function listToolTmpDirs(): string[] {
  let entries: string[];
  try {
    entries = fs.readdirSync(os.tmpdir());
  } catch {
    return [];
  }
  return entries
    .filter((name) => TOOL_PREFIXES.some((prefix) => name.startsWith(prefix)))
    .map((name) => path.join(os.tmpdir(), name));
}

/** 生成随机后缀，供临时文件名使用（不用于安全用途）。 */
export function randomSuffix(): string {
  return crypto.randomBytes(4).toString('hex');
}
