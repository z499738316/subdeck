// P2-C/D 真库副本 helper：只读 master，复制到临时 DATA_DIR 后启动隔离实例。
// 安全红线：不把 master 当 DATA_DIR、不写 master、不读取/输出 secret.key 内容；
// 测试后核对 master 的 DB/key SHA256、bytes、mtime 未变。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'node:sqlite';
import type { SQLInputValue, SQLOutputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { startSyntheticInstance } from './p2cd-instance.ts';
import type { SyntheticInstance } from './p2cd-instance.ts';

export const REALTEST_DIR_ENV = 'SUBDECK_REALTEST_DIR';
export const REALTEST_MASTER_PREFIX_ENV = 'SUBDECK_REALTEST_MASTER_PREFIX';
export const REALTEST_DB_SHA256_ENV = 'SUBDECK_REALTEST_DB_SHA256';
export const REALTEST_DB_BYTES_ENV = 'SUBDECK_REALTEST_DB_BYTES';
export const REALTEST_PRELOAD_FILE = path.join(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..'),
  'test',
  'helpers',
  'realtest-preload.ts',
);

const NET_LOG_NAME = 'realtest-net.log';
const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const REPO_DATA_DIR = path.resolve(ROOT_DIR, 'data');

export interface MasterSnapshot {
  dbBytes: number;
  dbSha256: string;
  dbMtimeMs: number;
  keySha256: string;
  keyBytes: number;
  keyMtimeMs: number;
}

export interface IsolationNotificationChannels {
  status: string;
  total: number;
  updated: number;
  enabledAfter: number | null;
}

export interface TestIsolation {
  resources?: { updated: number; autoUpdateEnabledAfter: number };
  notificationChannels?: IsolationNotificationChannels;
  familyServices?: { total: number; writes: number };
}

export interface CopyCounts {
  [key: string]: number;
}

// 冻结测试契约：handler-modules-p2cd-realdata 的本地 Counts 要求这些键；复制阶段快照
// 实际不统计 visibleResources（测试启动后以临时库计数覆盖），仅类型层补齐。
export interface CopyCountFields {
  resources: number;
  visibleResources: number;
  aggregates: number;
  resourceVersions: number;
  aggregateVersions: number;
  settings: number;
}

export interface RealCopyData {
  dataDir: string;
  dbPath: string;
  before: MasterSnapshot;
  initialCounts: CopyCounts;
  isolation: TestIsolation;
}

export interface DisposeEvidence extends MasterSnapshot {
  netAttempts: number;
}

export interface RealCopyOverrides {
  masterDir?: string;
  copyMasterToTemp?: (masterDir: string) => RealCopyData;
  startSyntheticInstance?: (options?: {
    cwd?: string;
    env?: Record<string, string>;
    dataDir?: string;
    password?: string;
    preload?: boolean;
    preloadFile?: string;
    netLogPath?: string;
    silent?: boolean;
    cleanup?: boolean;
  }) => Promise<unknown>;
  snapshotMaster?: (masterDir: string) => MasterSnapshot;
}

export interface RealCopyResult {
  masterDir: string;
  masterBefore: MasterSnapshot;
  initialCounts: CopyCounts & CopyCountFields;
  isolation: TestIsolation;
  netLogPath: string;
  preloadFile: string;
  adminUsername: string;
  instance: SyntheticInstance;
  dispose: () => Promise<DisposeEvidence>;
  snapshotMaster: () => MasterSnapshot;
}

function envValue(name: string): string {
  return String(process.env[name] || '').trim();
}

/** 可选 master 前缀（如只读母本目录）；空表示不强制位置。 */
export function realtestMasterPrefix(): string {
  const raw = envValue(REALTEST_MASTER_PREFIX_ENV);
  return raw ? path.resolve(raw) : '';
}

// 运行时构造，避免公开仓库出现内部部署路径字面量；守卫语义不变。
function forbiddenMasterRoots(): string[] {
  return [
    REPO_DATA_DIR,
    path.resolve(path.sep, 'var', 'lib', 'subdeck'),
    path.resolve(path.sep, 'data', ['docker', 'compose'].join('-')),
  ];
}

export function sha256FileSync(file: string, chunkSize = 1024 * 1024): string {
  const fd = fs.openSync(file, 'r');
  const hash = crypto.createHash('sha256');
  const buffer = Buffer.allocUnsafe(chunkSize);
  try {
    let read = 0;
    do {
      read = fs.readSync(fd, buffer, 0, chunkSize, null);
      if (read > 0) hash.update(buffer.subarray(0, read));
    } while (read > 0);
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

/** 校验目录/文件权限、属主与位置；只 stat，不读取 secret.key 内容。 */
export function assertSafeMasterDir(dir: string): string {
  const raw = String(dir || '').trim();
  if (!raw) throw new Error(`${REALTEST_DIR_ENV} 为空`);
  const resolved = path.resolve(raw);
  const stat = fs.lstatSync(resolved);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error('真库 master 必须是非符号链接目录');
  }
  const prefix = realtestMasterPrefix();
  if (prefix && resolved !== prefix && !resolved.startsWith(`${prefix}${path.sep}`)) {
    throw new Error(`真库 master 必须在 ${REALTEST_MASTER_PREFIX_ENV} 指定目录下`);
  }
  if (
    forbiddenMasterRoots().some(
      (root) => resolved === root || resolved.startsWith(`${root}${path.sep}`),
    )
  ) {
    throw new Error('拒绝把生产/data 目录当作真库 master');
  }
  const real = fs.realpathSync(resolved);
  if (real !== resolved) throw new Error('真库 master 路径包含符号链接跳转');
  if ((stat.mode & 0o777) !== 0o700) throw new Error('真库 master 目录权限必须是 700');
  if (stat.uid !== 0) throw new Error('真库 master 目录属主必须是 root（uid 0）');
  for (const name of ['subdeck.db', 'secret.key']) {
    const file = path.join(resolved, name);
    const fileStat = fs.lstatSync(file);
    if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
      throw new Error(`${name} 必须是普通文件且非符号链接`);
    }
    if ((fileStat.mode & 0o777) !== 0o600) throw new Error(`${name} 权限必须是 600`);
    if (fileStat.uid !== 0) throw new Error(`${name} 属主必须是 root（uid 0）`);
  }
  return resolved;
}

export function realtestDirFromEnv(): string {
  const dir = String(process.env[REALTEST_DIR_ENV] || '').trim();
  return dir ? assertSafeMasterDir(dir) : '';
}

/** master 快照：DB/key 大小、流式 SHA256 与 mtime（key 只哈希，不解码/不输出内容）。 */
export function snapshotMaster(masterDir: string): MasterSnapshot {
  const db = path.join(masterDir, 'subdeck.db');
  const key = path.join(masterDir, 'secret.key');
  const dbStat = fs.statSync(db);
  const keyStat = fs.statSync(key);
  return {
    dbBytes: dbStat.size,
    dbSha256: sha256FileSync(db),
    dbMtimeMs: Math.trunc(dbStat.mtimeMs),
    keySha256: sha256FileSync(key),
    keyBytes: keyStat.size,
    keyMtimeMs: Math.trunc(keyStat.mtimeMs),
  };
}

export function assertExpectedMaster(snapshot: MasterSnapshot): void {
  const expectedBytesRaw = envValue(REALTEST_DB_BYTES_ENV);
  if (expectedBytesRaw) {
    const expectedBytes = Number(expectedBytesRaw);
    if (!Number.isSafeInteger(expectedBytes) || expectedBytes <= 0) {
      throw new Error(`${REALTEST_DB_BYTES_ENV} 必须是正整数`);
    }
    if (snapshot.dbBytes !== expectedBytes) {
      throw new Error('真库 master DB 大小与任务基线不一致，停止测试');
    }
  }
  const expectedSha = envValue(REALTEST_DB_SHA256_ENV).toLowerCase();
  if (expectedSha) {
    if (!/^[0-9a-f]{64}$/.test(expectedSha)) {
      throw new Error(`${REALTEST_DB_SHA256_ENV} 必须是 64 位十六进制`);
    }
    if (snapshot.dbSha256 !== expectedSha) {
      throw new Error('真库 master DB SHA256 与任务基线不一致，停止测试');
    }
  }
}

export function assertSnapshotUnchanged(
  before: MasterSnapshot,
  after: MasterSnapshot,
  label = '真库 master',
): void {
  if (
    before.dbBytes !== after.dbBytes ||
    before.dbSha256 !== after.dbSha256 ||
    before.dbMtimeMs !== after.dbMtimeMs ||
    before.keySha256 !== after.keySha256 ||
    before.keyBytes !== after.keyBytes ||
    before.keyMtimeMs !== after.keyMtimeMs
  ) {
    throw new Error(`${label} 在测试期间发生变化（只读约束被破坏）`);
  }
}

/** 只读查询任意 SQLite（用于 temp 副本，也可用于 master 只读检查）。 */
export function readOnlyRows(
  dbPath: string,
  sql: string,
  params: SQLInputValue[] = [],
): Array<Record<string, SQLOutputValue>> {
  const db = new Database(dbPath, { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON');
    return db.prepare(sql).all(...params);
  } finally {
    db.close();
  }
}

function readAdminUsername(dbPath: string): string {
  // node:sqlite 行形状的类型收窄：本查询固定返回 settings.value 单列。
  const row = readOnlyRows(dbPath, "SELECT value FROM settings WHERE key = 'admin_username'")[0] as
    { value?: string } | undefined;
  return row?.value || 'admin';
}

function countRows(dbPath: string, table: string): number {
  return Number(readOnlyRows(dbPath, `SELECT COUNT(*) AS n FROM ${table}`)[0].n);
}

// 边界：node:sqlite 的 get() 可能返回 undefined；COUNT 查询固定返回单行。
function countOf(db: Database, sql: string): number {
  const row = db.prepare(sql).get();
  if (row === undefined) throw new Error('计数查询无返回行');
  return Number(row.n);
}

function applyNotificationChannelIsolation(db: Database): IsolationNotificationChannels {
  const table = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'notification_channels'",
    )
    .get();
  if (!table) return { status: 'skipped:no-table', total: 0, updated: 0, enabledAfter: null };
  const columns = db
    .prepare('PRAGMA table_info(notification_channels)')
    .all()
    .map((column) => column.name);
  const total = countOf(db, 'SELECT COUNT(*) AS n FROM notification_channels');
  if (!columns.includes('enabled')) {
    return { status: 'skipped:no-enabled-column', total, updated: 0, enabledAfter: null };
  }
  const update = db.prepare('UPDATE notification_channels SET enabled = 0').run();
  const enabledAfter = countOf(
    db,
    'SELECT COUNT(*) AS n FROM notification_channels WHERE enabled <> 0',
  );
  return { status: 'disabled', total, updated: Number(update.changes), enabledAfter };
}

function countFamilyServices(db: Database): number {
  const table = db
    .prepare(
      "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'family_services'",
    )
    .get();
  return table ? countOf(db, 'SELECT COUNT(*) AS n FROM family_services') : 0;
}

/*
 * 测试侧隔离写：只写临时副本（SQLite 直连），不改 master、不改 settings 行。
 * - resources.source_auto_update=0：即使调度器 tick 漏网也不会同步真实来源；
 * - notification_channels.enabled=0：即使有通知派发路径也不会真实外发；
 * - family_services 真库为 0 行，只记录计数，不做写入。
 */
function applyIsolationWrites(dbPath: string): TestIsolation {
  const db = new Database(dbPath);
  try {
    const resources = db.prepare('UPDATE resources SET source_auto_update = 0').run();
    const resourcesOn = countOf(
      db,
      'SELECT COUNT(*) AS n FROM resources WHERE source_auto_update <> 0',
    );
    return {
      resources: {
        updated: Number(resources.changes),
        autoUpdateEnabledAfter: resourcesOn,
      },
      notificationChannels: applyNotificationChannelIsolation(db),
      familyServices: { total: countFamilyServices(db), writes: 0 },
    };
  } finally {
    db.close();
  }
}

function copyMasterToTemp(masterDir: string): RealCopyData {
  const before = snapshotMaster(masterDir);
  assertExpectedMaster(before);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-p2cd-real-'));
  // mkdtemp 之后的任何失败（复制/哈希/隔离写）都必须删除临时副本，
  // 避免生产 DB 与 secret.key 副本残留在系统临时目录。
  try {
    fs.chmodSync(dataDir, 0o700);
    const dbPath = path.join(dataDir, 'subdeck.db');
    const keyPath = path.join(dataDir, 'secret.key');
    fs.copyFileSync(path.join(masterDir, 'subdeck.db'), dbPath, fs.constants.COPYFILE_EXCL);
    fs.copyFileSync(path.join(masterDir, 'secret.key'), keyPath, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(dbPath, 0o600);
    fs.chmodSync(keyPath, 0o600);
    const afterCopy = snapshotMaster(masterDir);
    assertSnapshotUnchanged(before, afterCopy, '真库 master（复制期间）');
    const copySha = sha256FileSync(dbPath);
    if (copySha !== before.dbSha256) throw new Error('临时副本 DB SHA256 与 master 不一致');
    // 隔离写必须在副本哈希校验之后、进程启动之前完成。
    const isolation = applyIsolationWrites(dbPath);
    const initialCounts = {
      resources: countRows(dbPath, 'resources'),
      aggregates: countRows(dbPath, 'aggregates'),
      resourceVersions: countRows(dbPath, 'resource_versions'),
      aggregateVersions: countRows(dbPath, 'aggregate_versions'),
      settings: countRows(dbPath, 'settings'),
      visibleAggregates: Number(
        readOnlyRows(dbPath, 'SELECT COUNT(*) AS n FROM aggregates WHERE hidden = 0')[0].n,
      ),
      // 冻结测试 seam：visibleResources 由测试启动后按临时库重算，见 CopyCounts 注释。
    } as CopyCounts;
    return { dataDir, dbPath, before, initialCounts, isolation };
  } catch (err) {
    fs.rmSync(dataDir, { recursive: true, force: true });
    throw err;
  }
}

function readNetAttempts(logPath: string): number {
  try {
    return fs.statSync(logPath).size;
  } catch {
    return 0;
  }
}

/**
 * dispose 必须放在 finally：无论停进程/计数/快照是否失败，临时副本目录都要删除；
 * 计数 > 0（真库副本发生被阻断的网络尝试）或 master 快照变化时抛错。
 */
function createRealCopyDispose({
  instance,
  copy,
  masterDir,
  netLogPath,
  snapshot,
}: {
  instance: SyntheticInstance;
  copy: RealCopyData;
  masterDir: string;
  netLogPath: string;
  snapshot: (masterDir: string) => MasterSnapshot;
}) {
  let disposed = false;
  let disposeEvidence: DisposeEvidence | null = null;
  return async function dispose(): Promise<DisposeEvidence> {
    if (disposed) {
      if (disposeEvidence === null) throw new Error('dispose 状态不一致');
      return disposeEvidence;
    }
    disposed = true;
    let disposeError: unknown = null;
    try {
      await instance.dispose();
    } catch (err) {
      disposeError = err;
    }
    // 必须在删除临时目录前读取计数；计数只记录次数，不含 URL/请求内容。
    let netAttempts: number;
    let after: MasterSnapshot;
    try {
      netAttempts = readNetAttempts(netLogPath);
      after = snapshot(masterDir);
    } finally {
      fs.rmSync(copy.dataDir, { recursive: true, force: true });
    }
    assertSnapshotUnchanged(copy.before, after, '真库 master（测试结束）');
    disposeEvidence = { ...after, netAttempts };
    if (disposeError) throw disposeError;
    if (netAttempts > 0) throw new Error('真库副本发生被阻断的网络尝试');
    return disposeEvidence;
  };
}

/**
 * 启动真库副本实例；未设置环境变量时返回 null（调用方按 skip 处理）。
 * overrides 仅供失败注入测试替换复制/启动/快照步骤，验证临时副本必删；正常调用不传。
 */
export async function startRealCopyInstance({
  cwd = '',
  env = {},
  overrides = {},
}: {
  cwd?: string;
  env?: Record<string, string>;
  overrides?: RealCopyOverrides;
} = {}): Promise<RealCopyResult | null> {
  const masterDir = overrides.masterDir ?? realtestDirFromEnv();
  if (!masterDir) return null;
  const copyMaster = overrides.copyMasterToTemp || copyMasterToTemp;
  const startInstance = overrides.startSyntheticInstance || startSyntheticInstance;
  const snapshot = overrides.snapshotMaster || snapshotMaster;
  const copy = copyMaster(masterDir);
  const netLogPath = path.join(copy.dataDir, NET_LOG_NAME);
  let instance: SyntheticInstance | null = null;
  let adminUsername: string;
  try {
    adminUsername = readAdminUsername(copy.dbPath);
    // 失败注入可替换 startSyntheticInstance 为返回 unknown 的桩；正常路径即真实实例。
    instance = (await startInstance({
      ...(cwd ? { cwd } : {}),
      dataDir: copy.dataDir,
      password: crypto.randomBytes(18).toString('base64url'),
      preload: false,
      preloadFile: REALTEST_PRELOAD_FILE,
      netLogPath,
      silent: true,
      cleanup: false,
      env,
    })) as SyntheticInstance;
    await instance.login(adminUsername);
  } catch (err) {
    // instance.dispose 自身失败也不能跳过临时副本删除，且不掩盖启动/登录错误。
    try {
      if (instance) await instance.dispose();
    } catch {
      /* 清理错误忽略，保留原始错误 */
    } finally {
      fs.rmSync(copy.dataDir, { recursive: true, force: true });
    }
    throw err;
  }
  if (instance === null) throw new Error('真实副本实例未启动');
  const dispose = createRealCopyDispose({ instance, copy, masterDir, netLogPath, snapshot });
  return {
    masterDir,
    masterBefore: copy.before,
    initialCounts: copy.initialCounts as CopyCounts & CopyCountFields,
    isolation: copy.isolation,
    netLogPath,
    preloadFile: REALTEST_PRELOAD_FILE,
    adminUsername,
    instance,
    dispose,
    snapshotMaster: () => snapshot(masterDir),
  };
}
