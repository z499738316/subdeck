/*
 * 备份自动化服务（4.8.0）：配置读写、手动/定时运行、单实例互斥、启动恢复、状态视图。
 * 不新增表/迁移：配置与最近结果存 settings JSON；凭据单独用 secret.key 加密存储。
 * 所有敏感值（口令/密码/完整 URL）不出 service 的对外视图与日志。
 */
import { HttpError } from '../../infra/errors.js';
import { createWebdavClient } from './webdav/client.js';
import type { BackupWebdavClient, WebdavClientOptions } from './webdav/client.js';
import { cleanupStaleTemp, runLocalBackup } from './pipeline.js';
import type { LocalBackupResult, RunLocalBackupInput } from './pipeline.js';
import { executeRun, notifyFailure } from './run.js';
import type { BackupRunMeta, BackupRunResult, RunContext } from './run.js';
import { defaultFsOps } from './fs-ops.js';
import type { FsOps } from './fs-ops.js';
import { inspectPassphrase } from './passphrase.js';
import {
  buildConfigView,
  buildStatusView,
  hasCredential,
  readConfig,
  readState,
  recordRun,
  writeConfig,
  writeState,
} from './state.js';
import type {
  BackupConfig,
  BackupState,
  BackupStatusView,
  CryptoLike,
  SettingsLike,
} from './state.js';
import { validateUpdate } from './validate.js';
import type { CredentialActions, ValidationError } from './validate.js';
import { resolveBackupDir } from './local-dir.js';
import { shouldRunScheduled } from './schedule.js';
import { BACKUP_REMOTE_PASSWORD_KEY, BACKUP_REMOTE_USERNAME_KEY } from './constants.js';

type EnvLike = { [key: string]: string | undefined };
type LoggerLike = {
  warn?: (message: string, detail?: unknown) => unknown;
  debug?: (message: string) => unknown;
};
type NotifyDispatch = (payload: unknown) => unknown;
type RuntimeState = {
  running: BackupRunMeta | null;
  recovered: boolean;
  stopping: boolean;
  controller: AbortController | null;
  current: { meta: BackupRunMeta; promise: Promise<unknown> } | null;
};
type UpdateConfigView = ReturnType<typeof buildConfigView>;
const SHUTDOWN_BUDGET_MS = 1000;
export type BackupShutdownResult = { waited: boolean; interrupted: boolean };
export type BackupConfigAudit = {
  changed: string[];
  remoteOrigin: string;
  autoEnabled: boolean;
  encryptionEnabled: boolean;
  remoteEnabled: boolean;
  scheduleTime: string;
  localRetention: number;
  remoteRetention: number;
};
export type CreateBackupAutoServiceOptions = {
  dataDir?: string;
  settings: SettingsLike;
  crypto: CryptoLike;
  appVersion?: string;
  env?: EnvLike;
  clock?: () => number;
  logger?: LoggerLike | null;
  fsOps?: FsOps;
  repoRoot?: string;
  staticRoot?: string;
  webdavDeps?: unknown;
  createClient?: (() => BackupWebdavClient) | null;
  runLocal?: (input: RunLocalBackupInput) => Promise<LocalBackupResult>;
  notify?: unknown;
};
export type BackupAutoService = {
  configView(): UpdateConfigView;
  statusView(): BackupStatusView;
  updateConfig(input?: Record<string, unknown>): {
    view: UpdateConfigView;
    audit: BackupConfigAudit;
  };
  startManual(): BackupStatusView;
  runNow(options?: { source?: string; nowMs?: number }): Promise<BackupRunResult>;
  tick(nowMs?: number): Promise<{ run: boolean; skipped?: boolean; result?: BackupRunResult }>;
  recover(): { interrupted: boolean };
  shutdown(options?: { budgetMs?: number } | number): Promise<BackupShutdownResult>;
  isRunning(): boolean;
};

function validationFailed(errors: ValidationError[]): HttpError {
  return new HttpError(422, '请求参数校验未通过', {
    code: 'validation_failed',
    fieldErrors: errors.slice(0, 20),
  });
}

function conflict(): HttpError {
  return new HttpError(409, '已有备份在进行中，请等待本次完成。', { code: 'conflict' });
}

function shuttingDown(): HttpError {
  return new HttpError(409, '服务正在关闭，不能启动备份', { code: 'conflict' });
}

function normalizeNotify(notify: unknown): NotifyDispatch | null {
  if (typeof notify === 'function') {
    const fn = notify as (payload: unknown) => unknown;
    return (payload) => fn(payload);
  }
  const view = notify as
    | {
        dispatch?: (payload: unknown) => unknown;
        handle?: (payload: unknown) => unknown;
      }
    | null
    | undefined;
  if (view && typeof view.dispatch === 'function') {
    const dispatcher = view as { dispatch: (payload: unknown) => unknown };
    return (payload) => dispatcher.dispatch(payload);
  }
  if (view && typeof view.handle === 'function') {
    const handler = view as { handle: (payload: unknown) => unknown };
    return (payload) => handler.handle(payload);
  }
  return null;
}

function changedFields(before: BackupConfig, after: BackupConfig): string[] {
  const keys: Array<keyof BackupConfig> = [
    'autoEnabled',
    'scheduleTime',
    'localRetention',
    'encryptionEnabled',
    'remoteEnabled',
    'remoteRetention',
  ];
  return keys.filter((key) => before[key] !== after[key]);
}

function originOf(value: unknown): string {
  try {
    const url = new URL(String(value || ''));
    return `${url.protocol}//${url.host}`;
  } catch {
    return '';
  }
}

function passphraseStatus(ctx: RunContext): string {
  return inspectPassphrase(ctx.env).status;
}

function configViewOf(ctx: RunContext): UpdateConfigView {
  return buildConfigView({
    config: readConfig(ctx.settings),
    hasUsername: hasCredential(ctx.settings, ctx.crypto, BACKUP_REMOTE_USERNAME_KEY),
    hasPassword: hasCredential(ctx.settings, ctx.crypto, BACKUP_REMOTE_PASSWORD_KEY),
    passphrase: passphraseStatus(ctx),
    nowMs: ctx.clock(),
  });
}

function statusViewOf(ctx: RunContext): BackupStatusView {
  return buildStatusView({
    state: readState(ctx.settings),
    config: readConfig(ctx.settings),
    nowMs: ctx.clock(),
  });
}

function applyCredentials(ctx: RunContext, actions: CredentialActions): void {
  const { settings, crypto } = ctx;
  if (actions.clear) {
    settings.set(BACKUP_REMOTE_USERNAME_KEY, '');
    settings.set(BACKUP_REMOTE_PASSWORD_KEY, '');
    return;
  }
  if (actions.username !== undefined) {
    settings.set(
      BACKUP_REMOTE_USERNAME_KEY,
      actions.username === '' ? '' : crypto.encryptSecret(actions.username),
    );
  }
  if (actions.password !== undefined) {
    settings.set(
      BACKUP_REMOTE_PASSWORD_KEY,
      actions.password === '' ? '' : crypto.encryptSecret(actions.password),
    );
  }
}

function applyEnabledAt(ctx: RunContext, before: BackupConfig, after: BackupConfig): void {
  if (before.autoEnabled === after.autoEnabled) return;
  const state = readState(ctx.settings);
  state.enabledAt = after.autoEnabled ? new Date(ctx.clock()).toISOString() : null;
  writeState(ctx.settings, state);
}

function updateConfigOf(
  ctx: RunContext,
  input: Record<string, unknown> = {},
): { view: UpdateConfigView; audit: BackupConfigAudit } {
  const before = readConfig(ctx.settings);
  const { config, credentialActions, errors } = validateUpdate({
    input,
    current: before,
    deps: {
      dataDir: ctx.dataDir,
      repoRoot: ctx.repoRoot,
      staticRoot: ctx.staticRoot,
      fsOps: ctx.fsOps,
    },
    hasUsername: hasCredential(ctx.settings, ctx.crypto, BACKUP_REMOTE_USERNAME_KEY),
    passphraseStatus: passphraseStatus(ctx),
  });
  if (errors.length) throw validationFailed(errors);
  applyCredentials(ctx, credentialActions);
  applyEnabledAt(ctx, before, config);
  writeConfig(ctx.settings, config);
  return {
    view: configViewOf(ctx),
    audit: {
      changed: changedFields(before, config),
      remoteOrigin: originOf(config.remoteUrl),
      autoEnabled: config.autoEnabled,
      encryptionEnabled: config.encryptionEnabled,
      remoteEnabled: config.remoteEnabled,
      scheduleTime: config.scheduleTime,
      localRetention: config.localRetention,
      remoteRetention: config.remoteRetention,
    },
  };
}

function beginRun(
  runtime: RuntimeState,
  ctx: RunContext,
  source: string,
  nowMs: number = ctx.clock(),
): BackupRunMeta {
  if (runtime.stopping) throw shuttingDown();
  if (runtime.running) throw conflict();
  const startedAt = new Date(nowMs).toISOString();
  const state = readState(ctx.settings);
  state.state = 'running_local';
  state.running = { startedAt, stage: 'local', source };
  state.lastAttemptAt = startedAt;
  writeState(ctx.settings, state);
  const controller = new AbortController();
  const running: BackupRunMeta = {
    startedAt,
    startedMs: nowMs,
    source,
    signal: controller.signal,
    control: { finalized: false },
  };
  runtime.running = running;
  runtime.controller = controller;
  return running;
}

function endRun(runtime: RuntimeState, meta: BackupRunMeta): void {
  if (runtime.running === meta) runtime.running = null;
  if (runtime.current?.meta === meta) runtime.current = null;
  if (runtime.controller?.signal === meta.signal) runtime.controller = null;
}

function trackRun(
  runtime: RuntimeState,
  meta: BackupRunMeta,
  work: Promise<BackupRunResult>,
): Promise<BackupRunResult> {
  const tracked = work.finally(() => endRun(runtime, meta));
  runtime.current = { meta, promise: tracked };
  return tracked;
}

function logError(ctx: RunContext, scope: string, err: unknown): void {
  const view = err as { category?: unknown; code?: unknown; name?: unknown } | null | undefined;
  ctx.logger?.warn?.(scope, {
    category: view?.category || view?.code || view?.name || 'unknown',
  });
}

async function runNowOf(
  runtime: RuntimeState,
  ctx: RunContext,
  { source = 'manual', nowMs = ctx.clock() }: { source?: string; nowMs?: number } = {},
): Promise<BackupRunResult> {
  const meta = beginRun(runtime, ctx, source, nowMs);
  return trackRun(runtime, meta, executeRun(ctx, meta));
}

function startManualOf(runtime: RuntimeState, ctx: RunContext): BackupStatusView {
  const meta = beginRun(runtime, ctx, 'manual');
  const tracked = trackRun(runtime, meta, executeRun(ctx, meta));
  void tracked.catch((err) => logError(ctx, '手动备份异常', err));
  return statusViewOf(ctx);
}

function markInterrupted(ctx: RunContext): void {
  const nowMs = ctx.clock();
  const state = readState(ctx.settings);
  const startedAt =
    state.running?.startedAt || state.lastAttemptAt || new Date(nowMs).toISOString();
  const startedMs = Date.parse(startedAt);
  const run = {
    startedAt,
    finishedAt: new Date(nowMs).toISOString(),
    outcome: 'interrupted',
    stage: state.running?.stage || 'local',
    category: 'interrupted',
    durationMs: Number.isFinite(startedMs) ? Math.max(0, nowMs - startedMs) : null,
    remoteResult: 'not_configured',
    localFileExists: false,
  };
  recordRun(state, run, nowMs);
  writeState(ctx.settings, state);
  try {
    notifyFailure(ctx, state, run, readConfig(ctx.settings), nowMs);
    writeState(ctx.settings, state);
  } catch {
    /* 通知失败不影响启动 */
  }
}

function cleanupBeforeStart(ctx: RunContext): void {
  const config = readConfig(ctx.settings);
  try {
    const dir = resolveBackupDir({
      value: config.localDir,
      dataDir: ctx.dataDir,
      repoRoot: ctx.repoRoot,
      staticRoot: ctx.staticRoot,
      fsOps: ctx.fsOps,
      create: false,
    });
    cleanupStaleTemp(dir, ctx.fsOps);
  } catch (err) {
    const view = err as { category?: unknown; code?: unknown; name?: unknown } | null | undefined;
    ctx.logger?.warn?.('备份启动清理失败', {
      category: view?.category || view?.code || view?.name || 'unknown',
    });
  }
}

/** 启动恢复：清理本功能临时文件；持久化状态为 running 时标记 interrupted 并通知一次。 */
function recoverOf(runtime: RuntimeState, ctx: RunContext): { interrupted: boolean } {
  if (runtime.recovered) return { interrupted: false };
  runtime.recovered = true;
  cleanupBeforeStart(ctx);
  if (!readState(ctx.settings).running) return { interrupted: false };
  markInterrupted(ctx);
  return { interrupted: true };
}

async function tickOf(
  runtime: RuntimeState,
  ctx: RunContext,
  nowMs: number = ctx.clock(),
): Promise<{ run: boolean; skipped?: boolean; result?: BackupRunResult }> {
  if (runtime.stopping) return { run: false, skipped: true };
  if (runtime.running) {
    ctx.logger?.debug?.('已有备份运行，跳过本次定时');
    return { run: false, skipped: true };
  }
  const config = readConfig(ctx.settings);
  const state: BackupState = readState(ctx.settings);
  const decision = shouldRunScheduled({
    nowMs,
    autoEnabled: config.autoEnabled,
    scheduleTime: config.scheduleTime,
    enabledAtMs: state.enabledAt ? Date.parse(state.enabledAt) : null,
    lastAttemptDateKey: state.lastAttemptDateKey,
  });
  if (!decision.run) return { run: false, skipped: false };
  // 先占住本地日期：即使本次失败，同一计划日不再自动重试（等手动或次日）。
  state.lastAttemptDateKey = decision.dateKey;
  state.lastAttemptAt = new Date(nowMs).toISOString();
  writeState(ctx.settings, state);
  const meta = beginRun(runtime, ctx, 'schedule', nowMs);
  const result = await trackRun(runtime, meta, executeRun(ctx, meta));
  return { run: true, result };
}

function shutdownBudget(options?: { budgetMs?: number } | number): number {
  const raw = typeof options === 'number' ? options : options?.budgetMs;
  if (raw === undefined) return SHUTDOWN_BUDGET_MS;
  const value = Number(raw);
  return Number.isFinite(value) ? Math.max(0, value) : SHUTDOWN_BUDGET_MS;
}

type ShutdownWait = { settled: boolean; interrupted: boolean };

async function waitCurrentWithin(
  current: { meta: BackupRunMeta; promise: Promise<unknown> } | null,
  deadline: number,
): Promise<ShutdownWait> {
  if (!current) return { settled: true, interrupted: false };
  if (Date.now() >= deadline) {
    void current.promise.catch(() => {});
    return { settled: false, interrupted: false };
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<ShutdownWait>((resolve) => {
    timer = setTimeout(
      () => resolve({ settled: false, interrupted: false }),
      Math.max(0, deadline - Date.now()),
    );
    timer.unref?.();
  });
  const work = current.promise.then(
    (value) => ({
      settled: true,
      interrupted: (value as BackupRunResult | undefined)?.outcome === 'interrupted',
    }),
    (): ShutdownWait => ({ settled: true, interrupted: false }),
  );
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function forceShutdownInterrupted(
  runtime: RuntimeState,
  ctx: RunContext,
  current: { meta: BackupRunMeta; promise: Promise<unknown> } | null,
  meta: BackupRunMeta,
): BackupShutdownResult {
  if (meta.control) meta.control.finalized = true;
  let interrupted = false;
  try {
    if (readState(ctx.settings).running) {
      markInterrupted(ctx);
      interrupted = true;
    }
  } catch {
    /* DB 已关闭/不可写时仍清理内存状态并按中断返回 */
  }
  runtime.running = null;
  runtime.current = null;
  runtime.controller = null;
  cleanupBeforeStart(ctx);
  void current?.promise.catch(() => {});
  return { waited: false, interrupted };
}

async function shutdownOf(
  runtime: RuntimeState,
  ctx: RunContext,
  options?: { budgetMs?: number } | number,
): Promise<BackupShutdownResult> {
  runtime.stopping = true;
  const budgetMs = shutdownBudget(options);
  const deadline = Date.now() + budgetMs;
  const current = runtime.current;
  const meta = current?.meta ?? runtime.running;
  if (!meta) {
    runtime.running = null;
    runtime.current = null;
    runtime.controller = null;
    return { waited: false, interrupted: false };
  }
  try {
    runtime.controller?.abort();
  } catch {
    /* ignore */
  }
  if (budgetMs <= 0) return forceShutdownInterrupted(runtime, ctx, current, meta);
  const wait = await waitCurrentWithin(current, deadline);
  if (!wait.settled) return forceShutdownInterrupted(runtime, ctx, current, meta);
  runtime.running = null;
  runtime.current = null;
  runtime.controller = null;
  cleanupBeforeStart(ctx);
  return { waited: true, interrupted: wait.interrupted };
}

export function createBackupAutoService(
  {
    dataDir = '',
    settings,
    crypto,
    appVersion = '',
    env = process.env,
    clock = Date.now,
    logger = null,
    fsOps = defaultFsOps,
    repoRoot = '',
    staticRoot = '',
    webdavDeps = {},
    createClient = null,
    runLocal = runLocalBackup,
    notify = null,
  }: CreateBackupAutoServiceOptions = {} as CreateBackupAutoServiceOptions,
): BackupAutoService {
  if (!settings) throw new Error('createBackupAutoService 需要 settings');
  const ctx: RunContext = {
    settings,
    crypto,
    dataDir,
    repoRoot,
    staticRoot,
    appVersion,
    env,
    clock,
    logger,
    fsOps,
    runLocal,
    notify: normalizeNotify(notify),
    createClient: createClient || (() => createWebdavClient(webdavDeps as WebdavClientOptions)),
  };
  const runtime: RuntimeState = {
    running: null,
    recovered: false,
    stopping: false,
    controller: null,
    current: null,
  };
  return {
    configView: () => configViewOf(ctx),
    statusView: () => statusViewOf(ctx),
    updateConfig: (input) => updateConfigOf(ctx, input),
    startManual: () => startManualOf(runtime, ctx),
    runNow: (options) => runNowOf(runtime, ctx, options),
    tick: (nowMs) => tickOf(runtime, ctx, nowMs),
    recover: () => recoverOf(runtime, ctx),
    shutdown: (options) => shutdownOf(runtime, ctx, options),
    isRunning: () => Boolean(runtime.running),
  };
}
