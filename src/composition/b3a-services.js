/*
 * 3.0-B3a 服务装配（组合根专用）：把 initDb 连接与平台密钥绑定到
 * auth/settings/logs/holidays/AI 测试/定价服务。业务规则都在 modules/ 的
 * 可注入实现里；这里只做接线与密钥读取（不生成 key）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { VERSION } from '../infra/config.js';
import { HttpError } from '../infra/errors.js';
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
import { createAiTestService } from '../modules/ai-assistant/test-service.js';
import { createPricingService } from '../modules/settings/pricing-service.js';
import { createBackupAutoService } from '../modules/backup/service.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function createSettingsStore(db) {
  return {
    get(key, fallback = null) {
      const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
      return row ? row.value : fallback;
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

function loadKey(keyPath) {
  if (!keyPath) return null;
  const state = inspectSecretKeyFile(keyPath);
  return state.present && state.valid ? state.key : null;
}

function createCrypto(settings) {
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

function buildSettingsAndAuth({
  db,
  dataDir,
  keyPath,
  injectedAuthService,
  onRetentionChange,
  patClock,
}) {
  const settings = createSettingsStore(db);
  const crypto = createCrypto({ keyPath });
  const authService =
    injectedAuthService ||
    createAuthService({
      settings,
      db,
      crypto,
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
  });
  const patService = createPatService({ db, clock: patClock });
  return { settings, crypto, authService, settingsService, patService };
}

function buildBackupExport({ dataDir }) {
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

function buildBackupAutoService({
  settings,
  crypto,
  dataDir,
  staticRoot,
  notificationDelivery,
  backupAutoDeps,
}) {
  if (!dataDir) return null;
  const deps = backupAutoDeps && typeof backupAutoDeps === 'object' ? backupAutoDeps : {};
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
  });
}

function buildHolidayServices({ db, settings, holidaysFetchForYear, fetchImpl }) {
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
    getSetting: settings.get,
    maxOverrideBytes: HOLIDAY_OVERRIDE_STORE_MAX_BYTES,
    setSetting: settings.set,
    calendarAccess,
    describer,
    getHolidayCacheVersion: holidayFetch.getHolidayCacheVersion,
  });
  return { holidayFetch, holidaysService };
}

function buildLogsAndAi({ db, settingsService, holidaysService, aiTestTimeoutMs }) {
  const trafficStatsService = createTrafficStatsService({
    db,
    describeHolidayCalendar: () => holidaysService.describeHolidayCalendar(),
    // 窗口按整点对齐，缓存 key 稳定；10 秒 TTL 只影响统计页刷新，不改变落库数据。
    cacheEnabled: true,
  });
  return {
    logsQueryService: createLogQueryService({ db }),
    trafficStatsService,
    auditWriter: createAuditWriter({ db }),
    aiTestService: createAiTestService({ settingsService, timeoutMs: aiTestTimeoutMs }),
    pricingService: createPricingService({
      loadHolidayCalendar: () => holidaysService.loadHolidayCalendar(),
    }),
  };
}

function resolveKeyPath(keyPath, dataDir) {
  if (keyPath) return keyPath;
  return dataDir ? path.join(dataDir, 'secret.key') : '';
}

export function createB3aServices({
  db,
  dataDir = '',
  keyPath = '',
  authService: injectedAuthService,
  holidaysFetchForYear = null,
  onRetentionChange = null,
  aiTestTimeoutMs = 30000,
  patClock = Date.now,
  staticRoot = '',
  notificationDelivery = null,
  backupAutoDeps = null,
  fetchImpl = null,
} = {}) {
  if (!db) throw new Error('createB3aServices 需要 db');
  const base = buildSettingsAndAuth({
    db,
    dataDir,
    keyPath: resolveKeyPath(keyPath, dataDir),
    injectedAuthService,
    onRetentionChange,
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
    dispose() {
      base.authService.dispose?.();
    },
    getFilingNumbers: () => ({
      icpNumber: base.settingsService.getIcpNumber(),
      policeNumber: base.settingsService.getPoliceNumber(),
    }),
  };
}
