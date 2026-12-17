// e2e 失败产物保留策略：默认保留最近 N=5 份自有运行目录（E2E_KEEP_RUNS，1–50）。
// 只处理 <root>/shard-<index>-<timestamp>-<pid> 且内含所有权 marker 的目录：
// - 跳过无 marker/无关文件/目录/符号链接；绝不删除当前运行目录或活跃 marker 目录；
// - 排序确定（时间戳、pid、分片号降序）；删除失败只告警不抛错；
// - 仅记录目录名/数量/错误码，不读取产物文件内容。
import fs from 'node:fs';
import path from 'node:path';

export const E2E_ARTIFACT_MARKER = '.subdeck-e2e-owned.json';
export const E2E_DEFAULT_KEEP_RUNS = 5;
export const E2E_MIN_KEEP_RUNS = 1;
export const E2E_MAX_KEEP_RUNS = 50;
export const E2E_RUN_DIR_PATTERN = /^shard-(\d+)-(\d+)-(\d+)$/;

export interface E2eRunMarker {
  version: number;
  runId: string;
  kind: string;
  createdAt: string;
  shard?: number;
  active?: boolean;
  pid?: number;
}

export interface KeepRunsConfig {
  keep: number;
  warning?: string;
}

export interface PruneResult {
  removed: string[];
  kept: string[];
  warnings: string[];
}

interface RunEntry {
  name: string;
  fullPath: string;
  marker: E2eRunMarker;
  ts: number;
  pid: number;
  shard: number;
}

export function resolveKeepRuns(env: NodeJS.ProcessEnv = process.env): KeepRunsConfig {
  const raw = String(env.E2E_KEEP_RUNS ?? '').trim();
  if (!raw) return { keep: E2E_DEFAULT_KEEP_RUNS };
  if (/^\d+$/.test(raw)) {
    const value = Number(raw);
    if (value >= E2E_MIN_KEEP_RUNS && value <= E2E_MAX_KEEP_RUNS) return { keep: value };
  }
  return {
    keep: E2E_DEFAULT_KEEP_RUNS,
    warning:
      `[e2e-artifacts] E2E_KEEP_RUNS 非法（${raw.slice(0, 20)}），` +
      `需为 ${E2E_MIN_KEEP_RUNS}–${E2E_MAX_KEEP_RUNS} 的整数，回退默认 ${E2E_DEFAULT_KEEP_RUNS}`,
  };
}

/** 写入运行目录所有权 marker（目录不存在时创建）；只写内部元数据，不含凭据。 */
export function writeRunMarker(dir: string, marker: E2eRunMarker): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, E2E_ARTIFACT_MARKER), `${JSON.stringify(marker, null, 2)}\n`);
}

export function readRunMarker(dir: string): E2eRunMarker | null {
  try {
    const dirStat = fs.lstatSync(dir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return null;
    const file = path.join(dir, E2E_ARTIFACT_MARKER);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    const data = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<E2eRunMarker>;
    if (data.version !== 1 || typeof data.runId !== 'string' || !data.runId) return null;
    if (typeof data.kind !== 'string' || typeof data.createdAt !== 'string') return null;
    return data as E2eRunMarker;
  } catch {
    return null;
  }
}

function parseDirName(name: string): { ts: number; pid: number; shard: number } | null {
  const match = E2E_RUN_DIR_PATTERN.exec(name);
  if (!match) return null;
  const shard = Number(match[1]);
  const ts = Number(match[2]);
  const pid = Number(match[3]);
  if (![shard, ts, pid].every(Number.isFinite)) return null;
  return { shard, ts, pid };
}

function processAlive(pid: unknown): boolean {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return true;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = typeof err === 'object' && err && 'code' in err ? err.code : '';
    return code === 'EPERM';
  }
}

export function isMarkerActive(marker: E2eRunMarker): boolean {
  if (marker.active !== true) return false;
  if (marker.pid === undefined) return true;
  return processAlive(marker.pid);
}

function collectRunEntries(root: string): RunEntry[] {
  let entries: fs.Dirent[];
  try {
    const rootStat = fs.lstatSync(root);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return [];
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const runs: RunEntry[] = [];
  for (const entry of entries) {
    const parsed = parseDirName(entry.name);
    if (!parsed) continue;
    const fullPath = path.join(root, entry.name);
    const marker = readRunMarker(fullPath);
    if (!marker) continue;
    runs.push({ name: entry.name, fullPath, marker, ...parsed });
  }
  runs.sort(
    (a, b) => b.ts - a.ts || b.pid - a.pid || b.shard - a.shard || b.name.localeCompare(a.name),
  );
  return runs;
}

function errorCode(err: unknown): string {
  if (typeof err !== 'object' || err === null) return '';
  if ('code' in err && typeof err.code === 'string') return err.code;
  if ('name' in err && typeof err.name === 'string') return err.name;
  return 'Error';
}

function isProtected(
  run: RunEntry,
  { currentRunIds, keepDirs }: { currentRunIds: string[]; keepDirs: string[] },
): boolean {
  if (isMarkerActive(run.marker)) return true;
  if (currentRunIds.includes(run.marker.runId)) return true;
  const resolvedKeep = new Set(keepDirs.map((dir) => path.resolve(dir)));
  return resolvedKeep.has(path.resolve(run.fullPath));
}

/**
 * 清理超出保留份数的最旧自有运行目录。
 * keep 为保留目录总数（含当前运行目录）；当前/活跃/显式 keepDirs 永不删除。
 */
export function pruneE2eArtifacts({
  root,
  keep = E2E_DEFAULT_KEEP_RUNS,
  currentRunIds = [],
  keepDirs = [],
  rmSyncImpl = fs.rmSync,
  log = console.warn,
}: {
  root: string;
  keep?: number;
  currentRunIds?: string[];
  keepDirs?: string[];
  rmSyncImpl?: typeof fs.rmSync;
  log?: (line: string) => void;
}): PruneResult {
  const result: PruneResult = { removed: [], kept: [], warnings: [] };
  const resolvedRoot = path.resolve(root);
  const entries = collectRunEntries(resolvedRoot);
  const limit = Number.isInteger(keep) && keep > 0 ? keep : E2E_DEFAULT_KEEP_RUNS;
  let keptCount = 0;
  for (const run of entries) {
    const protect = isProtected(run, { currentRunIds, keepDirs });
    if (protect) {
      result.kept.push(run.name);
      keptCount += 1;
      continue;
    }
    if (keptCount < limit) {
      result.kept.push(run.name);
      keptCount += 1;
      continue;
    }
    try {
      rmSyncImpl(run.fullPath, { recursive: true, force: true });
      result.removed.push(run.name);
    } catch (err) {
      const message = `[e2e-artifacts] 清理旧产物失败：${run.name}（${errorCode(err)}）`;
      result.warnings.push(message);
      log(message);
    }
  }
  return result;
}

export function summarizePrune(result: PruneResult): string {
  return (
    `[e2e-artifacts] 保留 ${result.kept.length} 份，清理 ${result.removed.length} 份` +
    (result.warnings.length ? `，${result.warnings.length} 个清理告警` : '')
  );
}
