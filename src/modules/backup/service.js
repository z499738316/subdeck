/*
 * 备份自动化服务（4.8.0）：配置读写、手动/定时运行、单实例互斥、启动恢复、状态视图。
 * 不新增表/迁移：配置与最近结果存 settings JSON；凭据单独用 secret.key 加密存储。
 * 所有敏感值（口令/密码/完整 URL）不出 service 的对外视图与日志。
 */
import { HttpError } from '../../infra/errors.js';
import { createWebdavClient } from './webdav/client.js';
import { cleanupStaleTemp, runLocalBackup } from './pipeline.js';
import { executeRun } from './run.js';
import { defaultFsOps } from './fs-ops.js';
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
import { validateUpdate } from './validate.js';
import { resolveBackupDir } from './local-dir.js';
import { shouldRunScheduled } from './schedule.js';
import { notifyFailure } from './run.js';
import { BACKUP_REMOTE_PASSWORD_KEY, BACKUP_REMOTE_USERNAME_KEY } from './constants.js';

function validationFailed(errors) {
  return new HttpError(422, '请求参数校验未通过', {
    code: 'validation_failed',
    fieldErrors: errors.slice(0, 20),
  });
}

function conflict() {
  return new HttpError(409, '已有备份在进行中，请等待本次完成。', { code: 'conflict' });
}

function normalizeNotify(notify) {
  if (typeof notify === 'function') return notify;
  if (notify && typeof notify.dispatch === 'function') return (payload) => notify.dispatch(payload);
  if (notify && typeof notify.handle === 'function') return (payload) => notify.handle(payload);
  return null;
}

function changedFields(before, after) {
  const keys = [
    'autoEnabled',
    'scheduleTime',
    'localRetention',
    'encryptionEnabled',
    'remoteEnabled',
    'remoteRetention',
  ];
  return keys.filter((key) => before[key] !== after[key]);
}

function originOf(value) {
  try {
    const url = new URL(String(value || ''));
    return `${url.protocol}//${url.host}`;
  } catch {
    return '';
  }
}

function passphraseStatus(ctx) {
  return inspectPassphrase(ctx.env).status;
}

function configViewOf(ctx) {
  return buildConfigView({
    config: readConfig(ctx.settings),
    hasUsername: hasCredential(ctx.settings, ctx.crypto, BACKUP_REMOTE_USERNAME_KEY),
    hasPassword: hasCredential(ctx.settings, ctx.crypto, BACKUP_REMOTE_PASSWORD_KEY),
    passphrase: passphraseStatus(ctx),
    nowMs: ctx.clock(),
  });
}

function statusViewOf(ctx) {
  return buildStatusView({
    state: readState(ctx.settings),
    config: readConfig(ctx.settings),
    nowMs: ctx.clock(),
  });
}

function applyCredentials(ctx, actions) {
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

function applyEnabledAt(ctx, before, after) {
  if (before.autoEnabled === after.autoEnabled) return;
  const state = readState(ctx.settings);
  state.enabledAt = after.autoEnabled ? new Date(ctx.clock()).toISOString() : null;
  writeState(ctx.settings, state);
}

function updateConfigOf(ctx, input = {}) {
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

function beginRun(runtime, ctx, source, nowMs = ctx.clock()) {
  if (runtime.running) throw conflict();
  const startedAt = new Date(nowMs).toISOString();
  const state = readState(ctx.settings);
  state.state = 'running_local';
  state.running = { startedAt, stage: 'local', source };
  state.lastAttemptAt = startedAt;
  writeState(ctx.settings, state);
  runtime.running = { startedAt, startedMs: nowMs, source };
  return runtime.running;
}

function endRun(runtime) {
  runtime.running = null;
}

function logError(ctx, scope, err) {
  ctx.logger?.warn?.(scope, {
    category: err?.category || err?.code || err?.name || 'unknown',
  });
}

async function runNowOf(runtime, ctx, { source = 'manual', nowMs = ctx.clock() } = {}) {
  const meta = beginRun(runtime, ctx, source, nowMs);
  try {
    return await executeRun(ctx, meta);
  } finally {
    endRun(runtime);
  }
}

function startManualOf(runtime, ctx) {
  const meta = beginRun(runtime, ctx, 'manual');
  void executeRun(ctx, meta)
    .catch((err) => logError(ctx, '手动备份异常', err))
    .finally(() => endRun(runtime));
  return statusViewOf(ctx);
}

function markInterrupted(ctx) {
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

function cleanupBeforeStart(ctx) {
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
    ctx.logger?.warn?.('备份启动清理失败', {
      category: err?.category || err?.code || err?.name || 'unknown',
    });
  }
}

/** 启动恢复：清理本功能临时文件；持久化状态为 running 时标记 interrupted 并通知一次。 */
function recoverOf(runtime, ctx) {
  if (runtime.recovered) return { interrupted: false };
  runtime.recovered = true;
  cleanupBeforeStart(ctx);
  if (!readState(ctx.settings).running) return { interrupted: false };
  markInterrupted(ctx);
  return { interrupted: true };
}

async function tickOf(runtime, ctx, nowMs = ctx.clock()) {
  if (runtime.running) {
    ctx.logger?.debug?.('已有备份运行，跳过本次定时');
    return { run: false, skipped: true };
  }
  const config = readConfig(ctx.settings);
  const state = readState(ctx.settings);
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
  try {
    return { run: true, result: await executeRun(ctx, meta) };
  } finally {
    endRun(runtime);
  }
}

export function createBackupAutoService({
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
} = {}) {
  if (!settings) throw new Error('createBackupAutoService 需要 settings');
  const ctx = {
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
    createClient: createClient || (() => createWebdavClient(webdavDeps)),
  };
  const runtime = { running: null, recovered: false };
  return {
    configView: () => configViewOf(ctx),
    statusView: () => statusViewOf(ctx),
    updateConfig: (input) => updateConfigOf(ctx, input),
    startManual: () => startManualOf(runtime, ctx),
    runNow: (options) => runNowOf(runtime, ctx, options),
    tick: (nowMs) => tickOf(runtime, ctx, nowMs),
    recover: () => recoverOf(runtime, ctx),
    isRunning: () => Boolean(runtime.running),
  };
}
