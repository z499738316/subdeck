/*
 * 单次备份运行编排：本地快照/加密 → 远程上传 → 本地/远程滚动保留 → 记录与通知。
 * 失败不发布半成品、不删旧包；远程失败不回滚本地包；任何阶段失败都不影响主服务。
 */
import { BackupCryptoError } from './encryption.js';
import { BackupPathError, resolveBackupDir } from './local-dir.js';
import { BackupRunError, categorizeBackupError, cleanupStaleTemp } from './pipeline.js';
import type { LocalBackupResult, RunLocalBackupInput } from './pipeline.js';
import { cleanupLocal } from './retention.js';
import type { RetentionWarning } from './retention.js';
import { inspectPassphrase } from './passphrase.js';
import { readConfig, readCredential, readState, recordRun, writeState } from './state.js';
import type { BackupConfig, BackupState, CryptoLike, SettingsLike } from './state.js';
import { validateRemoteUrl } from './webdav/url.js';
import { buildFailurePayload, buildSuccessPayload } from './notify.js';
import type { NotifyPayload, NotifyRun } from './notify.js';
import type { FsOps } from './fs-ops.js';
import type { BackupWebdavClient } from './webdav/client.js';
import {
  BACKUP_REMOTE_PASSWORD_KEY,
  BACKUP_REMOTE_USERNAME_KEY,
  FAILURE_NOTIFY_COOLDOWN_MS,
} from './constants.js';
import { nextScheduledRun } from './schedule.js';

type EnvLike = { [key: string]: string | undefined };
type NotifyDispatch = (payload: NotifyPayload) => unknown;
type LoggerLike = {
  warn?: (message: string, detail?: unknown) => unknown;
  debug?: (message: string) => unknown;
};
export type BackupRunMeta = { startedAt: string; startedMs: number; source: string };
export type RunContext = {
  settings: SettingsLike;
  crypto: CryptoLike;
  dataDir: string;
  repoRoot: string;
  staticRoot: string;
  appVersion: string;
  env: EnvLike;
  clock: () => number;
  logger: LoggerLike | null;
  fsOps: FsOps;
  runLocal: (input: RunLocalBackupInput) => Promise<LocalBackupResult>;
  notify: NotifyDispatch | null;
  createClient: () => BackupWebdavClient;
};
export type BackupRunResult = {
  startedAt: string;
  finishedAt: string | null;
  outcome: 'succeeded' | 'failed' | 'interrupted';
  stage: 'local' | 'encrypt' | 'remote';
  category: string | null;
  httpStatus: number | null;
  filename: string | null;
  sizeBytes: number | null;
  durationMs: number | null;
  encrypted: boolean;
  remoteResult: 'not_configured' | 'uploaded' | 'failed';
  localFileExists: boolean;
  cleanupWarning: boolean;
  keyWarning: boolean;
};

function mapError(err: unknown): { stage: string; category: string } {
  if (err instanceof BackupRunError) return { stage: err.stage, category: err.category };
  if (err instanceof BackupPathError) return { stage: 'local', category: err.code };
  if (err instanceof BackupCryptoError) {
    return {
      stage: 'encrypt',
      category: err.code === 'passphrase' ? 'passphrase_missing' : 'encrypt_failed',
    };
  }
  return categorizeBackupError(err);
}

function dispatch(ctx: RunContext, payload: NotifyPayload): void {
  if (typeof ctx.notify !== 'function') return;
  try {
    const result = ctx.notify(payload) as
      { catch?: (fn: () => void) => unknown } | null | undefined;
    if (result && typeof result.catch === 'function') result.catch(() => {});
  } catch {
    /* 通知失败不影响备份结果 */
  }
}

function failureCooldownActive(state: BackupState, nowMs: number): boolean {
  const last = Date.parse(String(state.lastFailureNotifiedAt || ''));
  return Number.isFinite(last) && nowMs - last < FAILURE_NOTIFY_COOLDOWN_MS;
}

export function notifyFailure(
  ctx: RunContext,
  state: BackupState,
  run: NotifyRun,
  config: BackupConfig,
  nowMs: number,
): void {
  if (failureCooldownActive(state, nowMs)) return;
  state.lastFailureNotifiedAt = new Date(nowMs).toISOString();
  const nextAt = nextScheduledRun({
    nowMs,
    autoEnabled: config.autoEnabled,
    scheduleTime: config.scheduleTime,
    enabledAtMs: state.enabledAt ? Date.parse(state.enabledAt) : null,
    lastAttemptDateKey: state.lastAttemptDateKey,
  });
  dispatch(ctx, buildFailurePayload(run, { nextRunAt: nextAt }));
}

function markRunning(ctx: RunContext, state: BackupState, stage: string): void {
  state.state = stage === 'remote' ? 'running_remote' : 'running_local';
  state.running = { ...(state.running || {}), stage };
  writeState(ctx.settings, state);
}

async function runRemote(
  ctx: RunContext,
  config: BackupConfig,
  local: LocalBackupResult,
  result: BackupRunResult,
): Promise<RetentionWarning[] | undefined> {
  result.remoteResult = 'failed';
  result.stage = 'remote';
  let dirUrl: URL;
  try {
    dirUrl = validateRemoteUrl(config.remoteUrl);
  } catch {
    result.category = 'network';
    return;
  }
  const username = readCredential(ctx.settings, ctx.crypto, BACKUP_REMOTE_USERNAME_KEY);
  if (!username) {
    result.category = 'auth';
    return;
  }
  const password = readCredential(ctx.settings, ctx.crypto, BACKUP_REMOTE_PASSWORD_KEY);
  const client = ctx.createClient();
  const upload = await client.upload({
    dirUrl,
    filename: local.filename,
    filePath: local.path,
    size: local.sizeBytes,
    username,
    password,
  });
  if (!upload.ok) {
    result.category = upload.category || 'network';
    result.httpStatus = Number(upload.status) || null;
    return;
  }
  result.remoteResult = 'uploaded';
  const prune = await client.prune({
    dirUrl,
    retention: config.remoteRetention,
    currentName: local.filename,
    username,
    password,
  });
  return prune.warnings;
}

function createResult(config: BackupConfig, meta: BackupRunMeta): BackupRunResult {
  return {
    startedAt: meta.startedAt,
    finishedAt: null,
    outcome: 'failed',
    stage: 'local',
    category: null,
    httpStatus: null,
    filename: null,
    sizeBytes: null,
    durationMs: null,
    encrypted: config.encryptionEnabled,
    remoteResult: 'not_configured',
    localFileExists: false,
    cleanupWarning: false,
    keyWarning: false,
  };
}

async function createLocal(
  ctx: RunContext,
  config: BackupConfig,
  meta: BackupRunMeta,
): Promise<{ local: LocalBackupResult; localDir: string }> {
  const localDir = resolveBackupDir({
    value: config.localDir,
    dataDir: ctx.dataDir,
    repoRoot: ctx.repoRoot,
    staticRoot: ctx.staticRoot,
    fsOps: ctx.fsOps,
  });
  cleanupStaleTemp(localDir, ctx.fsOps);
  let passphrase: string | null = null;
  if (config.encryptionEnabled) {
    const inspected = inspectPassphrase(ctx.env);
    if (inspected.status !== 'configured') {
      throw new BackupRunError(
        'encrypt',
        inspected.status === 'missing' ? 'passphrase_missing' : 'passphrase_weak',
        '加密口令不可用',
      );
    }
    passphrase = inspected.value;
  }
  const local = await ctx.runLocal({
    dataDir: ctx.dataDir,
    localDir,
    encryptionEnabled: config.encryptionEnabled,
    passphrase,
    appVersion: ctx.appVersion,
    nowMs: meta.startedMs,
    fsOps: ctx.fsOps,
  });
  return { local, localDir };
}

function applyLocalResult(result: BackupRunResult, local: LocalBackupResult): void {
  result.filename = local.filename;
  result.sizeBytes = local.sizeBytes;
  result.encrypted = local.encrypted;
  result.localFileExists = true;
  result.keyWarning = (local.warnings || []).some(
    (warning) => warning?.code === 'SECRET_KEY_MISSING_NO_CIPHERTEXT',
  );
}

async function runRemoteAndRetention(
  ctx: RunContext,
  config: BackupConfig,
  local: LocalBackupResult,
  localDir: string,
  result: BackupRunResult,
): Promise<void> {
  const cleanupWarnings: RetentionWarning[] = [];
  try {
    if (config.remoteEnabled) {
      markRunning(ctx, readState(ctx.settings), 'remote');
      const warnings = await runRemote(ctx, config, local, result);
      if (Array.isArray(warnings)) cleanupWarnings.push(...warnings);
    }
    const cleanup = cleanupLocal({
      dir: localDir,
      retention: config.localRetention,
      currentName: local.filename,
      fsOps: ctx.fsOps,
    });
    cleanupWarnings.push(...cleanup.warnings);
  } finally {
    result.cleanupWarning = cleanupWarnings.length > 0;
    result.outcome = result.remoteResult === 'failed' ? 'failed' : 'succeeded';
    if (result.outcome === 'failed') result.stage = 'remote';
  }
}

function finishRun(
  ctx: RunContext,
  config: BackupConfig,
  result: BackupRunResult,
  meta: BackupRunMeta,
): void {
  const finishedMs = ctx.clock();
  result.finishedAt = new Date(finishedMs).toISOString();
  result.durationMs = Math.max(0, finishedMs - meta.startedMs);
  const state = readState(ctx.settings);
  recordRun(state, result, finishedMs);
  writeState(ctx.settings, state);
  try {
    if (result.outcome === 'succeeded') {
      dispatch(ctx, buildSuccessPayload(result));
    } else {
      notifyFailure(ctx, state, result, config, finishedMs);
      writeState(ctx.settings, state);
    }
  } catch {
    /* 通知/状态写入失败不影响主服务与备份文件 */
  }
}

/**
 * executeRun 由 service 组装 ctx 后调用；meta 含本次运行起点。
 */
export async function executeRun(ctx: RunContext, meta: BackupRunMeta): Promise<BackupRunResult> {
  const config = readConfig(ctx.settings);
  const result = createResult(config, meta);
  try {
    const { local, localDir } = await createLocal(ctx, config, meta);
    applyLocalResult(result, local);
    await runRemoteAndRetention(ctx, config, local, localDir, result);
  } catch (err) {
    const mapped = mapError(err);
    result.outcome = 'failed';
    result.stage = mapped.stage as BackupRunResult['stage'];
    result.category = mapped.category;
    result.localFileExists = Boolean(result.localFileExists);
  }
  finishRun(ctx, config, result, meta);
  return result;
}
