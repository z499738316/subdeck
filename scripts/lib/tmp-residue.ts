// 测试临时目录残留检查与历史清理公共件（W3-5 AC-07）。
// 只判定本次运行新增/当前运行所有权残留；对既有目录、带其他 runId marker 的并发目录、
// 符号链接不误报也不删除；只输出路径/类别/数量，绝不读取 secret.key 或其它文件内容。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
export const OWNED_TEMP_MARKER = '.subdeck-temp-owned';
export const DEFAULT_TEST_TEMP_PREFIXES = Object.freeze([
  'subdeck-',
  'R2-T-',
  'R3-T-',
  'docs-check-',
]);
/** 历史清理默认只接受项目专有前缀（与扫描同源，已移除泛化的 fixture- 等）；且必须带所有权标记。 */
export const DEFAULT_HISTORY_CLEAN_PREFIXES = DEFAULT_TEST_TEMP_PREFIXES;
export const MIN_HISTORY_AGE_MS = 60_000;
export const DEFAULT_HISTORY_MIN_AGE_MS = 60 * 60_000;
export interface MarkerInfo {
  runId?: string;
  pid?: number;
  active?: boolean;
  kind?: string;
}
export interface ResidueEntry {
  name: string;
  path: string;
  kind: 'directory' | 'file' | 'other';
  reason: 'owned' | 'new-since-baseline';
}
export interface ResidueReport {
  residue: ResidueEntry[];
  ignoredSymlinks: number;
  ignoredForeign: number;
  ignoredActive: number;
  ignoredPreexisting: number;
  scanned: number;
}
export interface TmpBaseline {
  version: number;
  tmpRoot: string;
  prefixes: string[];
  entries: string[];
  recordedAt: string;
}
function errorCode(err: unknown): string {
  if (typeof err !== 'object' || err === null) return '';
  if ('code' in err && typeof err.code === 'string') return err.code;
  if ('name' in err && typeof err.name === 'string') return err.name;
  return 'Error';
}
function prefixesFrom(prefixes?: readonly string[]): string[] {
  const list = prefixes && prefixes.length ? [...prefixes] : [...DEFAULT_TEST_TEMP_PREFIXES];
  return list.filter((p) => typeof p === 'string' && p.length > 0);
}
export function matchesTestPrefix(name: string, prefixes?: readonly string[]): boolean {
  return prefixesFrom(prefixes).some((prefix) => name.startsWith(prefix));
}
export function readMarkerInfo(dir: string, marker = OWNED_TEMP_MARKER): MarkerInfo | null {
  try {
    const dirStat = fs.lstatSync(dir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return null;
    const file = path.join(dir, marker);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    const text = fs.readFileSync(file, 'utf8').trim();
    if (!text) return {};
    try {
      const data = JSON.parse(text) as MarkerInfo;
      if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
      return {
        ...(typeof data.runId === 'string' ? { runId: data.runId } : {}),
        ...(typeof data.pid === 'number' ? { pid: data.pid } : {}),
        ...(typeof data.active === 'boolean' ? { active: data.active } : {}),
        ...(typeof data.kind === 'string' ? { kind: data.kind } : {}),
      };
    } catch {
      return {};
    }
  } catch {
    return null;
  }
}
function pidAlive(pid: unknown): boolean {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = typeof err === 'object' && err && 'code' in err ? err.code : '';
    return code === 'EPERM';
  }
}
export function snapshotTmpDir(
  tmpRoot: string = os.tmpdir(),
  prefixes?: readonly string[],
): TmpBaseline {
  let entries: string[];
  try {
    entries = fs.readdirSync(tmpRoot).sort();
  } catch {
    entries = [];
  }
  return {
    version: 1,
    tmpRoot: path.resolve(tmpRoot),
    prefixes: prefixesFrom(prefixes),
    entries,
    recordedAt: new Date().toISOString(),
  };
}
export function writeBaselineFile(file: string, baseline: TmpBaseline): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(baseline, null, 2)}\n`);
}
export function readBaselineFile(
  file: string,
): { ok: true; baseline: TmpBaseline } | { ok: false; error: string } {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return { ok: false, error: '无法读取基线文件' };
  }
  try {
    const data = JSON.parse(text) as Partial<TmpBaseline>;
    if (!data || data.version !== 1 || !Array.isArray(data.entries)) {
      return { ok: false, error: '基线文件格式不正确' };
    }
    return {
      ok: true,
      baseline: {
        version: 1,
        tmpRoot: typeof data.tmpRoot === 'string' ? data.tmpRoot : os.tmpdir(),
        prefixes: Array.isArray(data.prefixes) ? data.prefixes.map(String) : [],
        entries: data.entries.map(String),
        recordedAt: typeof data.recordedAt === 'string' ? data.recordedAt : '',
      },
    };
  } catch {
    return { ok: false, error: '基线文件不是合法 JSON' };
  }
}
function entryKind(fullPath: string): ResidueEntry['kind'] | null {
  try {
    const stat = fs.lstatSync(fullPath);
    if (stat.isSymbolicLink()) return null;
    if (stat.isDirectory()) return 'directory';
    if (stat.isFile()) return 'file';
    return 'other';
  } catch {
    return null;
  }
}

type EntryDecision =
  | { type: 'skip' }
  | { type: 'symlink' }
  | { type: 'foreign' }
  | { type: 'active' }
  | { type: 'residue'; entry: ResidueEntry }
  | { type: 'preexisting' };

function decideResidueEntry(
  fullPath: string,
  name: string,
  kind: ResidueEntry['kind'],
  opts: {
    baseline: Set<string> | null;
    runId: string;
    marker: MarkerInfo | null;
  },
): EntryDecision {
  const { baseline, runId, marker } = opts;
  if (runId && marker?.runId && marker.runId !== runId) return { type: 'foreign' };
  if (marker?.active === true && pidAlive(marker.pid) && !(runId && marker.runId === runId)) {
    return { type: 'active' };
  }
  const owned = Boolean(
    runId && (marker?.runId === runId || (marker?.runId === undefined && name.includes(runId))),
  );
  if (owned) return { type: 'residue', entry: { name, path: fullPath, kind, reason: 'owned' } };
  if (baseline && !baseline.has(name)) {
    return {
      type: 'residue',
      entry: { name, path: fullPath, kind, reason: 'new-since-baseline' },
    };
  }
  return baseline ? { type: 'preexisting' } : { type: 'skip' };
}
export function scanResidue({
  tmpRoot = os.tmpdir(),
  baselineEntries = null,
  prefixes,
  runId = '',
}: {
  tmpRoot?: string;
  baselineEntries?: readonly string[] | null;
  prefixes?: readonly string[];
  runId?: string;
}): ResidueReport {
  const report: ResidueReport = {
    residue: [],
    ignoredSymlinks: 0,
    ignoredForeign: 0,
    ignoredActive: 0,
    ignoredPreexisting: 0,
    scanned: 0,
  };
  const root = path.resolve(tmpRoot);
  let names: string[];
  try {
    names = fs.readdirSync(root).sort();
  } catch {
    return report;
  }
  const baseline = baselineEntries ? new Set(baselineEntries) : null;
  for (const name of names) {
    if (!matchesTestPrefix(name, prefixes)) continue;
    report.scanned += 1;
    const fullPath = path.join(root, name);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(fullPath);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) {
      report.ignoredSymlinks += 1;
      continue;
    }
    const kind = entryKind(fullPath);
    if (kind === null) continue;
    const marker = stat.isDirectory() ? readMarkerInfo(fullPath) : null;
    const decision = decideResidueEntry(fullPath, name, kind, { baseline, runId, marker });
    if (decision.type === 'foreign') report.ignoredForeign += 1;
    else if (decision.type === 'active') report.ignoredActive += 1;
    else if (decision.type === 'preexisting') report.ignoredPreexisting += 1;
    else if (decision.type === 'residue') report.residue.push(decision.entry);
  }
  return report;
}
export interface HistoryCleanupResult {
  scanned: number;
  removed: number;
  failed: number;
  skippedSymlink: number;
  skippedActive: number;
  skippedForeign: number;
  skippedNonDir: number;
  skippedUnmarked: number;
  skippedRecent: number;
  byPrefix: Record<string, number>;
}

/** 历史清理计数器初始化。 */
function emptyHistoryResult(): HistoryCleanupResult {
  return {
    scanned: 0,
    removed: 0,
    failed: 0,
    skippedSymlink: 0,
    skippedActive: 0,
    skippedForeign: 0,
    skippedNonDir: 0,
    skippedUnmarked: 0,
    skippedRecent: 0,
    byPrefix: {},
  };
}
function cleanupOneHistoryEntry(
  fullPath: string,
  name: string,
  prefix: string,
  options: {
    result: HistoryCleanupResult;
    marker: MarkerInfo | null;
    runId: string;
    rmSyncImpl: typeof fs.rmSync;
    log: (line: string) => void;
  },
): void {
  const { result, marker, runId, rmSyncImpl, log } = options;
  if (!marker) {
    result.skippedUnmarked += 1;
    return;
  }
  if (runId && marker?.runId && marker.runId !== runId) {
    result.skippedForeign += 1;
    return;
  }
  if ((marker?.active === true && pidAlive(marker.pid)) || (runId && marker?.runId === runId)) {
    result.skippedActive += 1;
    return;
  }
  try {
    rmSyncImpl(fullPath, { recursive: true, force: true });
    result.removed += 1;
    result.byPrefix[prefix] = (result.byPrefix[prefix] || 0) + 1;
  } catch (err) {
    result.failed += 1;
    log(`[tmp-residue] 历史清理失败 1 个目录（${errorCode(err)}）`);
  }
}

/**
 * 显式历史残留清理：默认只匹配项目专有窄前缀 + 必须带所有权标记 + 非符号链接目录 +
 * 非活动目录 + 过龄（至少 1 分钟，默认 60 分钟）；仅统计数量/类别（不输出目录名/文件内容）；
 * 删除失败只计数不抛出；无标记外部目录/历史未知目录一律跳过。
 */
export function cleanHistoricalResidue({
  tmpRoot = os.tmpdir(),
  prefixes,
  runId = '',
  minAgeMs = DEFAULT_HISTORY_MIN_AGE_MS,
  rmSyncImpl = fs.rmSync,
  log = console.warn,
}: {
  tmpRoot?: string;
  prefixes?: readonly string[];
  runId?: string;
  minAgeMs?: number;
  rmSyncImpl?: typeof fs.rmSync;
  log?: (line: string) => void;
}): HistoryCleanupResult {
  if (!Number.isFinite(minAgeMs) || minAgeMs < MIN_HISTORY_AGE_MS) {
    throw new RangeError('历史清理 minAgeMs 不得低于 1 分钟');
  }
  const result = emptyHistoryResult();
  const list = prefixes && prefixes.length ? [...prefixes] : [...DEFAULT_HISTORY_CLEAN_PREFIXES];
  const root = path.resolve(tmpRoot);
  let names: string[];
  try {
    names = fs.readdirSync(root).sort();
  } catch {
    return result;
  }
  for (const name of names) {
    const prefix = list.find((item) => name.startsWith(item));
    if (!prefix) continue;
    result.scanned += 1;
    const fullPath = path.join(root, name);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(fullPath);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) {
      result.skippedSymlink += 1;
      continue;
    }
    if (!stat.isDirectory()) {
      result.skippedNonDir += 1;
      continue;
    }
    const marker = readMarkerInfo(fullPath);
    if (!marker) {
      result.skippedUnmarked += 1;
      continue;
    }
    if (Date.now() - stat.mtimeMs < minAgeMs) {
      result.skippedRecent += 1;
      continue;
    }
    cleanupOneHistoryEntry(fullPath, name, prefix, { result, marker, runId, rmSyncImpl, log });
  }
  return result;
}
export function formatResidueReport(report: ResidueReport): string[] {
  const lines: string[] = [];
  for (const item of report.residue) {
    lines.push(`残留：${item.path}（类别 ${item.kind}，原因 ${item.reason}）`);
  }
  lines.push(
    `[tmp-residue] 扫描 ${report.scanned}，残留 ${report.residue.length}，` +
      `忽略符号链接 ${report.ignoredSymlinks}，既有 ${report.ignoredPreexisting}，` +
      `并发其他运行 ${report.ignoredForeign}，活动 ${report.ignoredActive}`,
  );
  return lines;
}
export function formatHistoryCleanup(result: HistoryCleanupResult): string {
  const prefixes =
    Object.entries(result.byPrefix)
      .map(([prefix, count]) => `${prefix}=${count}`)
      .join(' ') || '无';
  return (
    `[tmp-residue] 历史清理：扫描 ${result.scanned}，删除 ${result.removed}（${prefixes}），` +
    `失败 ${result.failed}，跳过符号链接 ${result.skippedSymlink}，` +
    `活动 ${result.skippedActive}，其他运行 ${result.skippedForeign}，非目录 ${result.skippedNonDir}，` +
    `缺少所有权标记 ${result.skippedUnmarked}，近期跳过 ${result.skippedRecent}`
  );
}
