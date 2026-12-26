/*
 * 3.0-B3a 服务装配（组合根专用）：把 initDb 连接与平台密钥绑定到
 * auth/settings/logs/holidays/AI 测试/定价服务。业务规则都在 modules/ 的
 * 可注入实现里；这里只做接线与密钥读取（不生成 key）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { VERSION } from '../infra/config.js';
import { HttpError } from '../infra/errors.js';
import { REPO_ROOT } from '../platform/database-file.js';
import { createBackup } from '../platform/backup.js';
import { decryptCiphertext, encryptCiphertext, inspectSecretKeyFile } from '../platform/crypto.js';
import { createAuthService } from '../modules/auth/core/service.js';
import { createPatService } from '../modules/auth/pat/service.js';
import { maskSecret } from '../infra/passwords.js';
import { createSettingsService } from '../modules/settings/core/service.js';
import { createAuditWriter } from '../modules/logs/audit/service.js';
import { createLogQueryService } from '../modules/logs/queries/service.js';
import { createTrafficStatsService } from '../modules/logs/traffic-stats/service.js';
import { createHolidayFetchService } from '../modules/holidays/core/service.js';
import { HOLIDAY_SOURCE_RESPONSE_MAX_BYTES } from '../modules/holidays/constants.js';
import { createHolidayCalendarAccess } from '../modules/holidays/calendar.js';
import { createHolidayDescriber } from '../modules/holidays/describe.js';
import { createHolidayCalendarService } from '../modules/holidays/calendar-service.js';
import { HOLIDAY_OVERRIDE_STORE_MAX_BYTES } from '../shared/ai/holidays/index.js';
import { createConnectivityTestService } from '../modules/ai-workbench/config/connectivity.js';
import { createPricingService } from '../modules/settings/pricing-service.js';
import { createBackupAutoService } from '../modules/backup/service.js';
import { cleanupVersionTable } from '../modules/b6a/tasks-support.js';
import type { TwoFactorCrypto } from '../modules/auth/core/two-factor.js';
import type { PlatformDatabase } from '../types/db.js';

/** 平台连接 seam：组合根只通过既有 SQL 接口读写 settings。 */
interface SettingsStoreLike {
  get(key: string, fallback?: unknown): string;
  set(key: string, value: unknown): void;
  transaction<T>(fn: () => T): T;
}

function createSettingsStore(db: PlatformDatabase): SettingsStoreLike {
  return {
    get(key, fallback = null) {
      const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
      // 边界：settings.value 在 3.0 库内恒为 TEXT；fallback 由注入方按 string 传入，
      // 运行期原样返回（null 仍按既有语义返回 null）。
      return row ? (row.value as string) : (fallback as string);
    },
    set(key, value) {
      db.prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ).run(key, String(value));
    },
    transaction(fn) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = fn();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        try {
          db.exec('ROLLBACK');
        } catch {
          /* 事务已被 SQLite 回滚或连接已关闭时忽略。 */
        }
        throw error;
      }
    },
  };
}

function loadKey(keyPath: string): Buffer | null {
  if (!keyPath) return null;
  const state = inspectSecretKeyFile(keyPath);
  return state.present && state.valid ? state.key : null;
}

interface CryptoPort {
  key: Buffer | null;
  encryptSecret(plain: unknown): string;
  decryptSecret(payload: string): string | null;
  maskSecret: (value?: string) => string;
}

function createCrypto(settings: { keyPath: string }): CryptoPort {
  const key = loadKey(settings.keyPath);
  return {
    key,
    encryptSecret(plain) {
      if (!key) {
        // 不得静默生成 key：没有与 3.0 库配对的 secret.key 时拒绝写入密文。
        throw new HttpError(500, '服务器内部错误', { code: 'internal_error' });
      }
      return encryptCiphertext(key, String(plain));
    },
    decryptSecret: (payload) => (key ? decryptCiphertext(key, payload) : null),
    maskSecret,
  };
}

type AuthServicePort = ReturnType<typeof createAuthService>;
type HolidayCalendarServicePort = ReturnType<typeof createHolidayCalendarService>;
type HolidayFetchForYearPort = NonNullable<
  Parameters<typeof createHolidayFetchService>[0]['fetchForYear']
>;

interface BuildSettingsAndAuthOptions {
  db: PlatformDatabase;
  dataDir: string;
  keyPath: string;
  injectedAuthService?: AuthServicePort;
  onRetentionChange?: (() => void) | null;
  runRetentionCleanup?: RetentionCleanupFn | null;
  patClock?: () => number;
}

type RetentionCleanupResult = { deleted?: number; error?: unknown };
type RetentionCleanupFn = () => RetentionCleanupResult | null | undefined;

/** 默认版本保留清理：保存后立即按新策略清理资源版本、普通聚合版本与 MCP 聚合版本。 */
function defaultRetentionCleanup(db: PlatformDatabase): RetentionCleanupFn {
  return () => ({
    deleted:
      Number(cleanupVersionTable({ db }, 'resource_versions', 'resource_id')) +
      Number(cleanupVersionTable({ db }, 'aggregate_versions', 'aggregate_id')) +
      Number(cleanupVersionTable({ db }, 'mcp_aggregation_versions', 'aggregation_id')),
  });
}

function buildSettingsAndAuth({
  db,
  dataDir,
  keyPath,
  injectedAuthService,
  onRetentionChange,
  runRetentionCleanup = null,
  patClock,
}: BuildSettingsAndAuthOptions) {
  const settings = createSettingsStore(db);
  const crypto = createCrypto({ keyPath });
  const retentionCleanup =
    typeof runRetentionCleanup === 'function' ? runRetentionCleanup : defaultRetentionCleanup(db);
  const authService =
    injectedAuthService ||
    createAuthService({
      settings,
      db,
      // 边界：认证域 crypto seam 的 key 声明为 string|Buffer（无 null），运行期同一对象；
      // key 的全部读取处只做 truthiness 判断（two-factor.ts 的 `if (!crypto?.key)`）。
      crypto: crypto as TwoFactorCrypto,
      dataDir,
      env: process.env,
      // 与旧实现一致：60s 清理过期会话/登录失败记录，unref 不阻止进程退出。
      pruneIntervalMs: 60_000,
    });
  const settingsService = createSettingsService({
    getSetting: settings.get,
    setSetting: settings.set,
    transaction: settings.transaction,
    encryptSecret: crypto.encryptSecret,
    decryptSecret: crypto.decryptSecret,
    maskSecret: crypto.maskSecret,
    env: process.env,
    onRetentionChange,
    runRetentionCleanup: retentionCleanup,
  });
  const patService = createPatService({ db, clock: patClock });
  return { settings, crypto, authService, settingsService, patService };
}

interface BackupExportBundle {
  entries: Array<{ name: string; data: Buffer }>;
  info: unknown;
}

function buildBackupExport({ dataDir }: { dataDir: string }): {
  createBundle(): Promise<BackupExportBundle>;
} | null {
  if (!dataDir) return null;
  return {
    async createBundle() {
      const root = path.join(dataDir, 'backups');
      fs.mkdirSync(root, { recursive: true, mode: 0o700 });
      const backupDir = path.join(
        root,
        `web-export-${Date.now()}-${randomBytes(4).toString('hex')}`,
      );
      const info = createBackup({ dataDir, backupDir, appVersion: VERSION });
      try {
        const names = ['subdeck.db', 'secret.key', 'manifest.json', 'SHA256SUMS'];
        const entries = names
          .filter((name) => fs.existsSync(path.join(backupDir, name)))
          .map((name) => ({ name, data: fs.readFileSync(path.join(backupDir, name)) }));
        return { entries, info };
      } finally {
        fs.rmSync(backupDir, { recursive: true, force: true });
      }
    },
  };
}

type BackupAutoOptions = NonNullable<Parameters<typeof createBackupAutoService>[0]>;

/** backupAuto 依赖 seam：由测试/组合根注入，字段原样透传给 JS 实现。 */
interface BackupAutoDepsLike {
  env?: BackupAutoOptions['env'];
  clock?: BackupAutoOptions['clock'];
  fsOps?: BackupAutoOptions['fsOps'];
  webdavDeps?: BackupAutoOptions['webdavDeps'];
  createClient?: BackupAutoOptions['createClient'];
  runLocal?: BackupAutoOptions['runLocal'];
  logger?: BackupAutoOptions['logger'];
  notify?: BackupAutoOptions['notify'];
}

interface BuildBackupAutoOptions {
  settings: SettingsStoreLike;
  crypto: CryptoPort;
  dataDir: string;
  staticRoot: string;
  notificationDelivery?: unknown;
  backupAutoDeps?: unknown;
}

function buildBackupAutoService({
  settings,
  crypto,
  dataDir,
  staticRoot,
  notificationDelivery,
  backupAutoDeps,
}: BuildBackupAutoOptions) {
  if (!dataDir) return null;
  // 边界：注入的 backupAuto 依赖以 unknown 进入，按既有字段视图读取（运行期原样透传）。
  const deps: BackupAutoDepsLike =
    backupAutoDeps && typeof backupAutoDeps === 'object'
      ? (backupAutoDeps as BackupAutoDepsLike)
      : {};
  return createBackupAutoService({
    dataDir,
    settings,
    crypto,
    appVersion: VERSION,
    repoRoot: REPO_ROOT,
    staticRoot,
    env: deps.env,
    clock: deps.clock,
    fsOps: deps.fsOps,
    webdavDeps: deps.webdavDeps,
    createClient: deps.createClient,
    runLocal: deps.runLocal,
    logger: deps.logger,
    notify: deps.notify ?? notificationDelivery,
  } as Parameters<typeof createBackupAutoService>[0]);
}

interface BuildHolidayOptions {
  db: PlatformDatabase;
  settings: SettingsStoreLike;
  holidaysFetchForYear?: HolidayFetchForYearPort | null;
  fetchImpl?: Parameters<typeof createHolidayFetchService>[0]['fetchImpl'];
}

function buildHolidayServices({
  db,
  settings,
  holidaysFetchForYear,
  fetchImpl,
}: BuildHolidayOptions) {
  const holidayFetch = createHolidayFetchService({
    db,
    getSetting: settings.get,
    setSetting: settings.set,
    fetchForYear: holidaysFetchForYear,
    fetchImpl,
    // source 拉取上限：3.0 实例 64KiB；旧 HTTP 门面仍为 1MB。
    maxSourceBytes: HOLIDAY_SOURCE_RESPONSE_MAX_BYTES,
  });
  const calendarAccess = createHolidayCalendarAccess({
    getSetting: settings.get,
    readHolidayCacheSnapshot: holidayFetch.readHolidayCacheSnapshot,
    // 读取与保存共用 256KiB，避免“保存 200 但读取回退内置”。
    maxOverrideBytes: HOLIDAY_OVERRIDE_STORE_MAX_BYTES,
  });
  const describer = createHolidayDescriber({
    readHolidayOverrides: calendarAccess.readHolidayOverrides,
    buildHolidayCalendar: calendarAccess.buildHolidayCalendar,
    readHolidayRemoteConfig: holidayFetch.readHolidayRemoteConfig,
    listHolidayFetchStates: holidayFetch.listHolidayFetchStates,
    holidayWindowYears: holidayFetch.holidayWindowYears,
  });
  const holidaysService = createHolidayCalendarService({
    // 边界：既有调用方多传 getSetting（实现未消费）；保持实参形状，仅类型层对齐 deps。
    getSetting: settings.get,
    maxOverrideBytes: HOLIDAY_OVERRIDE_STORE_MAX_BYTES,
    setSetting: settings.set,
    calendarAccess,
    describer,
    getHolidayCacheVersion: holidayFetch.getHolidayCacheVersion,
  } as Parameters<typeof createHolidayCalendarService>[0]);
  return { holidayFetch, holidaysService };
}

interface BuildLogsAndAiOptions {
  db: PlatformDatabase;
  settingsService: ReturnType<typeof createSettingsService>;
  holidaysService: HolidayCalendarServicePort;
  aiTestTimeoutMs: number;
}

function buildLogsAndAi({
  db,
  settingsService,
  holidaysService,
  aiTestTimeoutMs,
}: BuildLogsAndAiOptions) {
  const trafficStatsService = createTrafficStatsService({
    db,
    // 节假日服务由组合根注入，方法在运行时才被调用。
    describeHolidayCalendar: () => holidaysService.describeHolidayCalendar(),
    // 窗口按整点对齐，缓存 key 稳定；10 秒 TTL 只影响统计页刷新，不改变落库数据。
    cacheEnabled: true,
  });
  return {
    logsQueryService: createLogQueryService({
      db,
      readRetentionDays: () => settingsService.readLogRetentionDays(),
    }),
    trafficStatsService,
    auditWriter: createAuditWriter({ db }),
    aiTestService: createConnectivityTestService({ settingsService, timeoutMs: aiTestTimeoutMs }),
    pricingService: createPricingService({
      loadHolidayCalendar: () => holidaysService.loadHolidayCalendar(),
    }),
  };
}

function resolveKeyPath(keyPath: string, dataDir: string): string {
  if (keyPath) return keyPath;
  return dataDir ? path.join(dataDir, 'secret.key') : '';
}

interface CreateB3aOptions {
  db?: PlatformDatabase;
  dataDir?: string;
  keyPath?: string;
  authService?: AuthServicePort;
  holidaysFetchForYear?: HolidayFetchForYearPort | null;
  onRetentionChange?: (() => void) | null;
  runRetentionCleanup?: RetentionCleanupFn | null;
  aiTestTimeoutMs?: number;
  patClock?: () => number;
  staticRoot?: string;
  notificationDelivery?: unknown;
  backupAutoDeps?: unknown;
  fetchImpl?: Parameters<typeof createHolidayFetchService>[0]['fetchImpl'];
}

export function createB3aServices({
  db,
  dataDir = '',
  keyPath = '',
  authService: injectedAuthService,
  holidaysFetchForYear = null,
  onRetentionChange = null,
  runRetentionCleanup = null,
  aiTestTimeoutMs = 30000,
  patClock = Date.now,
  staticRoot = '',
  notificationDelivery = null,
  backupAutoDeps = null,
  fetchImpl = null,
}: CreateB3aOptions = {}) {
  if (!db) throw new Error('createB3aServices 需要 db');
  const base = buildSettingsAndAuth({
    db,
    dataDir,
    keyPath: resolveKeyPath(keyPath, dataDir),
    injectedAuthService,
    onRetentionChange,
    runRetentionCleanup,
    patClock,
  });
  const holidays = buildHolidayServices({
    db,
    settings: base.settings,
    holidaysFetchForYear,
    fetchImpl,
  });
  const tooling = buildLogsAndAi({
    db,
    settingsService: base.settingsService,
    holidaysService: holidays.holidaysService,
    aiTestTimeoutMs,
  });
  return {
    authService: base.authService,
    patService: base.patService,
    settingsService: base.settingsService,
    backupExport: buildBackupExport({ dataDir }),
    ...holidays,
    ...tooling,
    backupAuto: buildBackupAutoService({
      settings: base.settings,
      crypto: base.crypto,
      dataDir,
      staticRoot,
      notificationDelivery,
      backupAutoDeps,
    }),
    dispose: () => base.authService.dispose?.(),
    getFilingNumbers: () => ({
      icpNumber: base.settingsService.getIcpNumber(),
      policeNumber: base.settingsService.getPoliceNumber(),
    }),
  };
}
