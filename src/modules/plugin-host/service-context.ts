/* L2 插件宿主服务共享上下文与默认配置。 */
import path from 'node:path';
import type { PlatformDatabase } from '../../types/db.js';
import { createLogManager } from './logging.js';
import type { LogManager } from './logging.js';
import { createPageTokenStore } from './token-store.js';
import type { PageTokenStore } from './token-store.js';
import { createPluginHttpClient, resolveOutboundDeps } from './outbound-client.js';
import type { HopDeps, PluginHttpClient, LookupFn, FetchPinnedFn } from './outbound-client.js';
import { createPluginHostAuditLogger } from './audit.js';
import type { AuditWriterLike } from './audit.js';
import { DEFAULT_TIMINGS } from './runtime.js';
import type { RuntimeManager, RuntimeTimings } from './runtime.js';
import type { OperationStage } from './types.js';
import type { NotificationEmitter } from './host-api.js';
import type { HostSubscriptionsPort } from './host-subscriptions.js';
import { outboundFetch } from '../../infra/outbound-http.js';
import { loadSecretKey } from './config.js';
import type { StoredConfig } from './config.js';
import { getHostRecord } from './store.js';
import type { HostPluginRecord } from './store.js';
import { applySecretDefaults, decryptConfig, encryptConfig } from './config.js';
import type { PermissionDiff } from './permissions.js';
import { getConfigCipher, setConfigCipher } from './store.js';
import { versionRoot } from './paths.js';
import { pluginLog } from './log-util.js';

export interface UpdateCheckResult {
  pluginId: string;
  sourceKind: 'git' | 'upload';
  updateAvailable: boolean;
  currentVersion: string;
  targetVersion?: string;
  targetCommit?: string;
  targetRef?: string;
  permissionAdded?: PermissionDiff;
  dataVersionChange?: { from: number; to: number; needsMigrate: boolean } | null;
  needsMigrate?: boolean;
  checkedAt: string;
  reason?: string;
  error?: { code: string; message: string };
  rolledBack?: boolean;
  autoApplied?: boolean;
}

export type GitFetchImpl = (input: string, init?: RequestInit) => Promise<Response>;

export interface PluginHostServiceOptions {
  db: PlatformDatabase;
  dataDir: string;
  keyPath?: string;
  appVersion?: string;
  clock?: () => number;
  logger?: unknown;
  auditWriter?: AuditWriterLike | null;
  spawnImpl?: unknown;
  heavyConcurrency?: number;
  gitFetchImpl?: GitFetchImpl;
  lookup?: LookupFn;
  fetchPinned?: FetchPinnedFn;
  npmRegistry?: string;
  timings?: Partial<RuntimeTimings>;
  notify?: NotificationEmitter | null;
  subscriptions?: HostSubscriptionsPort | null;
  autoUpdateIntervalMs?: number;
}

export class HeavySemaphore {
  private active = 0;
  private queue: Array<() => void> = [];
  private readonly max: number;

  constructor(max = 1) {
    this.max = Number.isInteger(max) && max >= 1 ? max : 1;
  }

  run<T>(fn: () => Promise<T> | T): Promise<T> {
    return this.acquire().then(async () => {
      try {
        return await fn();
      } finally {
        this.release();
      }
    });
  }

  private acquire(): Promise<void> {
    if (this.active < this.max) {
      this.active += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.queue.push(() => {
        this.active += 1;
        resolve();
      });
    });
  }

  private release(): void {
    const next = this.queue.shift();
    if (next) {
      this.active -= 1;
      next();
      return;
    }
    this.active = Math.max(0, this.active - 1);
  }
}

export interface ServiceContext {
  options: PluginHostServiceOptions;
  db: PlatformDatabase;
  dataDir: string;
  keyPath: string;
  appVersion: string;
  clock: () => number;
  logger: unknown;
  audit: ReturnType<typeof createPluginHostAuditLogger>;
  logManager: LogManager;
  tokenStore: PageTokenStore;
  httpClient: PluginHttpClient;
  outboundDeps: HopDeps;
  gitFetch: GitFetchImpl;
  npmRegistry: string;
  timings: RuntimeTimings;
  runtime: RuntimeManager;
  heavy: HeavySemaphore;
  operations: Map<string, OperationStage>;
  apiDenyThrottle: Map<string, number>;
  apiRateBuckets: Map<string, { start: number; count: number }>;
  updateCache: Map<string, UpdateCheckResult>;
  autoUpdateApplied: Set<string>;
  getConfig(record: HostPluginRecord): StoredConfig;
  getSecrets(pluginId: string): string[];
  refreshSecrets(pluginId: string): void;
  clearSecrets(pluginId: string): void;
  saveConfig(record: HostPluginRecord, config: StoredConfig): void;
}

function buildAuditLogger(options: PluginHostServiceOptions, clock: () => number) {
  return createPluginHostAuditLogger({
    auditWriter: options.auditWriter,
    clock,
    logger: options.logger,
  });
}

function buildBaseDeps(options: PluginHostServiceOptions) {
  const clock = typeof options.clock === 'function' ? options.clock : Date.now;
  const keyPath = options.keyPath || path.join(options.dataDir, 'secret.key');
  const audit = buildAuditLogger(options, clock);
  const logManager = createLogManager({ dataDir: options.dataDir, clock });
  const tokenStore = createPageTokenStore({ clock });
  const httpClient = createPluginHttpClient({
    lookup: options.lookup,
    fetchPinned: options.fetchPinned,
  });
  const outboundDeps = resolveOutboundDeps({
    lookup: options.lookup,
    fetchPinned: options.fetchPinned,
  });
  const gitFetch: GitFetchImpl =
    options.gitFetchImpl || ((input, init) => outboundFetch(input, init as never));
  const timings: RuntimeTimings = { ...DEFAULT_TIMINGS, ...(options.timings || {}) };
  return {
    clock,
    keyPath,
    audit,
    logManager,
    tokenStore,
    httpClient,
    outboundDeps,
    gitFetch,
    timings,
  };
}

function createSecretsApi(
  options: PluginHostServiceOptions,
  cache: Map<string, string[]>,
  stale: Set<string>,
  getConfig: (record: HostPluginRecord) => StoredConfig,
): Pick<ServiceContext, 'getSecrets' | 'refreshSecrets' | 'clearSecrets'> {
  return {
    getSecrets(pluginId: string): string[] {
      if (!stale.has(pluginId)) {
        const cached = cache.get(pluginId);
        if (cached) return cached;
      }
      const record = getHostRecord(options.db, pluginId);
      if (!record) {
        cache.delete(pluginId);
        stale.delete(pluginId);
        return [];
      }
      try {
        const list = Object.values(getConfig(record).secrets);
        cache.set(pluginId, list);
        stale.delete(pluginId);
        return list;
      } catch (err) {
        // 解密/读取临时失败时不缓存空数组；保留上次有效值并记录安全告警（不含配置值/路径）。
        pluginLog(options.logger, 'warn', '插件配置解密失败，沿用上次脱敏密钥', {
          pluginId,
          errorName: String((err as { name?: string } | null)?.name || 'Error'),
        });
        return cache.get(pluginId) ?? [];
      }
    },
    refreshSecrets(pluginId: string): void {
      // 标记过期而非立即删除：下次解密失败时仍保留上次有效值用于脱敏。
      stale.add(pluginId);
    },
    clearSecrets(pluginId: string): void {
      cache.delete(pluginId);
      stale.delete(pluginId);
    },
  };
}

export function createBaseContext(
  options: PluginHostServiceOptions,
): Omit<ServiceContext, 'runtime'> {
  const deps = buildBaseDeps(options);
  const { clock, keyPath } = deps;
  const secretsCache = new Map<string, string[]>();
  const secretsStale = new Set<string>();
  const ctx: Omit<ServiceContext, 'runtime'> = {
    options,
    db: options.db,
    dataDir: options.dataDir,
    ...deps,
    appVersion: options.appVersion || '0.0.0',
    logger: options.logger,
    npmRegistry: options.npmRegistry || '',
    heavy: new HeavySemaphore(options.heavyConcurrency ?? 1),
    operations: new Map<string, OperationStage>(),
    apiDenyThrottle: new Map<string, number>(),
    apiRateBuckets: new Map<string, { start: number; count: number }>(),
    updateCache: new Map<string, UpdateCheckResult>(),
    autoUpdateApplied: new Set<string>(),
    getConfig(record: HostPluginRecord): StoredConfig {
      const stored = getConfigCipher(options.db, record.id);
      if (!stored) return applySecretDefaults(record.manifest, { values: {}, secrets: {} });
      const key = loadSecretKey(keyPath);
      return applySecretDefaults(record.manifest, decryptConfig(key, stored.cipher));
    },
    ...createSecretsApi(options, secretsCache, secretsStale, (record) => ctx.getConfig(record)),
    saveConfig(record: HostPluginRecord, config: StoredConfig): void {
      const key = loadSecretKey(keyPath);
      const cipher = encryptConfig(key, config);
      setConfigCipher(options.db, record.id, cipher, new Date(clock()).toISOString());
      secretsCache.set(record.id, Object.values(config.secrets));
      secretsStale.delete(record.id);
    },
  };
  return ctx;
}

export function entryFilePath(ctx: ServiceContext, record: HostPluginRecord): string {
  return `${versionRoot(ctx.dataDir, record.id, record.manifest.version)}/${record.manifest.entry}`;
}

export function configCipherText(ctx: ServiceContext, id: string): string | null {
  const stored = getConfigCipher(ctx.db, id);
  return stored?.cipher || null;
}
