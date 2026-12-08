/*
 * 备份自动化状态与视图（settings 键，无新表/迁移）：
 * - backup_auto_config：非敏感配置 JSON；
 * - backup_auto_state：当前状态、最近 5 条运行摘要与调度所需时间戳；
 * - 凭据只存独立密文键，视图只返回布尔。
 */
import { nextScheduledRun, serverTimezone } from './schedule.js';
import {
  BACKUP_CONFIG_KEY,
  BACKUP_REMOTE_PASSWORD_KEY,
  BACKUP_REMOTE_USERNAME_KEY,
  BACKUP_STATE_KEY,
  DEFAULT_CONFIG,
  RECENT_RUN_LIMIT,
} from './constants.js';

function parseJson(value, fallback) {
  try {
    const parsed = JSON.parse(String(value ?? ''));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function booleanOf(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

function retentionOf(value) {
  const number = Number(value);
  return Number.isInteger(number) && number >= 1 && number <= 30
    ? number
    : DEFAULT_CONFIG.localRetention;
}

export function readConfig(settings) {
  const raw = parseJson(settings.get(BACKUP_CONFIG_KEY, ''), {});
  return {
    autoEnabled: booleanOf(raw.autoEnabled, DEFAULT_CONFIG.autoEnabled),
    scheduleTime:
      typeof raw.scheduleTime === 'string' ? raw.scheduleTime : DEFAULT_CONFIG.scheduleTime,
    localDir: typeof raw.localDir === 'string' ? raw.localDir : '',
    localRetention: retentionOf(raw.localRetention),
    encryptionEnabled: booleanOf(raw.encryptionEnabled, false),
    remoteEnabled: booleanOf(raw.remoteEnabled, false),
    remoteUrl: typeof raw.remoteUrl === 'string' ? raw.remoteUrl : '',
    remoteRetention: retentionOf(raw.remoteRetention),
  };
}

export function writeConfig(settings, config) {
  settings.set(BACKUP_CONFIG_KEY, JSON.stringify(config));
}

export function defaultState() {
  return {
    state: 'idle',
    running: null,
    enabledAt: null,
    lastAttemptAt: null,
    lastAttemptDateKey: null,
    lastSuccessAt: null,
    lastFailureAt: null,
    lastFailureNotifiedAt: null,
    lastResult: null,
    recentRuns: [],
  };
}

export function readState(settings) {
  const raw = parseJson(settings.get(BACKUP_STATE_KEY, ''), {});
  const base = defaultState();
  return {
    ...base,
    ...raw,
    running: raw.running && typeof raw.running === 'object' ? raw.running : null,
    recentRuns: Array.isArray(raw.recentRuns) ? raw.recentRuns.slice(0, RECENT_RUN_LIMIT) : [],
    state: ['idle', 'running_local', 'running_remote', 'failed'].includes(raw.state)
      ? raw.state
      : 'idle',
  };
}

export function writeState(settings, state) {
  settings.set(BACKUP_STATE_KEY, JSON.stringify(state));
}

/** 只保留契约字段，绝不写入绝对路径/URL/用户名/口令/响应体。 */
export function sanitizeRun(run) {
  return {
    startedAt: String(run.startedAt || ''),
    finishedAt: run.finishedAt ? String(run.finishedAt) : null,
    outcome: ['succeeded', 'failed', 'interrupted'].includes(run.outcome) ? run.outcome : 'failed',
    stage: ['local', 'encrypt', 'remote'].includes(run.stage) ? run.stage : null,
    category: run.category ? String(run.category) : null,
    httpStatus: Number.isInteger(run.httpStatus) ? run.httpStatus : null,
    filename: run.filename ? String(run.filename).split(/[\\/]/).pop() : null,
    sizeBytes: Number.isFinite(run.sizeBytes) ? Math.max(0, Math.trunc(run.sizeBytes)) : null,
    durationMs: Number.isFinite(run.durationMs) ? Math.max(0, Math.trunc(run.durationMs)) : null,
    encrypted: run.encrypted === true,
    remoteResult: ['not_configured', 'uploaded', 'failed'].includes(run.remoteResult)
      ? run.remoteResult
      : 'not_configured',
    localFileExists: run.localFileExists === true,
    cleanupWarning: run.cleanupWarning === true,
  };
}

export function recordRun(state, run, clockMs) {
  const clean = sanitizeRun(run);
  state.lastResult = clean;
  state.recentRuns = [clean, ...(state.recentRuns || [])].slice(0, RECENT_RUN_LIMIT);
  if (clean.outcome === 'succeeded') state.lastSuccessAt = clean.finishedAt;
  else state.lastFailureAt = clean.finishedAt;
  state.state = clean.outcome === 'succeeded' ? 'idle' : 'failed';
  state.running = null;
  state.lastAttemptAt = new Date(clockMs).toISOString();
  return state;
}

export function hasCredential(settings, crypto, key) {
  const payload = settings.get(key, '');
  if (!payload) return false;
  const plain = crypto.decryptSecret(payload);
  return typeof plain === 'string' && plain.length > 0;
}

export function readCredential(settings, crypto, key) {
  const payload = settings.get(key, '');
  if (!payload) return '';
  return crypto.decryptSecret(payload) || '';
}

export function buildConfigView({
  config,
  hasUsername,
  hasPassword,
  passphrase,
  nowMs = Date.now(),
}) {
  return {
    config: {
      autoEnabled: config.autoEnabled,
      scheduleTime: config.scheduleTime,
      localDir: config.localDir,
      localRetention: config.localRetention,
      encryptionEnabled: config.encryptionEnabled,
      remoteEnabled: config.remoteEnabled,
      remoteUrl: config.remoteUrl,
      remoteRetention: config.remoteRetention,
      hasRemoteUsername: Boolean(hasUsername),
      hasRemotePassword: Boolean(hasPassword),
    },
    passphrase,
    serverTimezone: serverTimezone(nowMs),
  };
}

export function buildStatusView({ state, config, nowMs = Date.now() }) {
  const runningStage = state.running?.stage;
  const nextRunAt = nextScheduledRun({
    nowMs,
    autoEnabled: config.autoEnabled,
    scheduleTime: config.scheduleTime,
    enabledAtMs: state.enabledAt ? Date.parse(state.enabledAt) : null,
    lastAttemptDateKey: state.lastAttemptDateKey,
  });
  let viewState = 'idle';
  if (state.running) viewState = runningStage === 'remote' ? 'running_remote' : 'running_local';
  else if (state.lastResult?.outcome === 'failed' || state.lastResult?.outcome === 'interrupted') {
    viewState = 'failed';
  }
  return {
    state: viewState,
    nextRunAt: nextRunAt === null ? null : new Date(nextRunAt).toISOString(),
    lastSuccessAt: state.lastSuccessAt || null,
    lastFailureAt: state.lastFailureAt || null,
    recentRuns: (state.recentRuns || []).map(sanitizeRun),
    manualCooldownUntil: null,
  };
}

export { BACKUP_REMOTE_PASSWORD_KEY, BACKUP_REMOTE_USERNAME_KEY };
