/*
 * 单次备份运行编排：本地快照/加密 → 远程上传 → 本地/远程滚动保留 → 记录与通知。
 * 失败不发布半成品、不删旧包；远程失败不回滚本地包；任何阶段失败都不影响主服务。
 */
import { BackupCryptoError } from './encryption.js';
import { BackupPathError, resolveBackupDir } from './local-dir.js';
import { BackupRunError, categorizeBackupError, cleanupStaleTemp } from './pipeline.js';
import { cleanupLocal } from './retention.js';
import { inspectPassphrase } from './passphrase.js';
import { readConfig, readCredential, readState, recordRun, writeState } from './state.js';
import { validateRemoteUrl } from './webdav/url.js';
import { buildFailurePayload, buildSuccessPayload } from './notify.js';
import {
  BACKUP_REMOTE_PASSWORD_KEY,
  BACKUP_REMOTE_USERNAME_KEY,
  FAILURE_NOTIFY_COOLDOWN_MS,
} from './constants.js';
import { nextScheduledRun } from './schedule.js';

function mapError(err) {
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

function dispatch(ctx, payload) {
  if (typeof ctx.notify !== 'function') return;
  try {
    const result = ctx.notify(payload);
    if (result && typeof result.catch === 'function') result.catch(() => {});
  } catch {
    /* 通知失败不影响备份结果 */
  }
}

function failureCooldownActive(state, nowMs) {
  const last = Date.parse(String(state.lastFailureNotifiedAt || ''));
  return Number.isFinite(last) && nowMs - last < FAILURE_NOTIFY_COOLDOWN_MS;
}

export function notifyFailure(ctx, state, run, config, nowMs) {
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

function markRunning(ctx, state, stage) {
  state.state = stage === 'remote' ? 'running_remote' : 'running_local';
  state.running = { ...(state.running || {}), stage };
  writeState(ctx.settings, state);
}

async function runRemote(ctx, config, local, result) {
  result.remoteResult = 'failed';
  result.stage = 'remote';
  let dirUrl;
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

function createResult(config, meta) {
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

async function createLocal(ctx, config, meta) {
  const localDir = resolveBackupDir({
    value: config.localDir,
    dataDir: ctx.dataDir,
    repoRoot: ctx.repoRoot,
    staticRoot: ctx.staticRoot,
    fsOps: ctx.fsOps,
  });
  cleanupStaleTemp(localDir, ctx.fsOps);
  let passphrase = null;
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

function applyLocalResult(result, local) {
  result.filename = local.filename;
  result.sizeBytes = local.sizeBytes;
  result.encrypted = local.encrypted;
  result.localFileExists = true;
  result.keyWarning = (local.warnings || []).some(
    (warning) => warning?.code === 'SECRET_KEY_MISSING_NO_CIPHERTEXT',
  );
}

async function runRemoteAndRetention(ctx, config, local, localDir, result) {
  const cleanupWarnings = [];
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

function finishRun(ctx, config, result, meta) {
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
 * @param {object} ctx 由 service 组装：settings/crypto/env/clock/fsOps/runLocal/notify/
 *   createClient/dataDir/staticRoot/repoRoot/appVersion/logger
 * @param {{startedAt:string, startedMs:number, source:string}} meta
 */
export async function executeRun(ctx, meta) {
  const config = readConfig(ctx.settings);
  const result = createResult(config, meta);
  try {
    const { local, localDir } = await createLocal(ctx, config, meta);
    applyLocalResult(result, local);
    await runRemoteAndRetention(ctx, config, local, localDir, result);
  } catch (err) {
    const mapped = mapError(err);
    result.outcome = 'failed';
    result.stage = mapped.stage;
    result.category = mapped.category;
    result.localFileExists = Boolean(result.localFileExists);
  }
  finishRun(ctx, config, result, meta);
  return result;
}
