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

export type BackupConfig = {
  autoEnabled: boolean;
  scheduleTime: string;
  localDir: string;
  localRetention: number;
  encryptionEnabled: boolean;
  remoteEnabled: boolean;
  remoteUrl: string;
  remoteRetention: number;
};
export type BackupRunInput = {
  startedAt?: unknown;
  finishedAt?: unknown;
  outcome?: unknown;
  stage?: unknown;
  category?: unknown;
  httpStatus?: unknown;
  filename?: unknown;
  sizeBytes?: unknown;
  durationMs?: unknown;
  encrypted?: unknown;
  remoteResult?: unknown;
  localFileExists?: unknown;
  cleanupWarning?: unknown;
};
export type BackupRunRecord = {
  startedAt: string;
  finishedAt: string | null;
  outcome: 'succeeded' | 'failed' | 'interrupted';
  stage: 'local' | 'encrypt' | 'remote' | null;
  category: string | null;
  httpStatus: number | null;
  filename: string | null;
  sizeBytes: number | null;
  durationMs: number | null;
  encrypted: boolean;
  remoteResult: 'not_configured' | 'uploaded' | 'failed';
  localFileExists: boolean;
  cleanupWarning: boolean;
};
export type RunningState = { startedAt?: string; stage?: string; source?: string };
export type BackupState = {
  state: 'idle' | 'running_local' | 'running_remote' | 'failed';
  running: RunningState | null;
  enabledAt: string | null;
  lastAttemptAt: string | null;
  lastAttemptDateKey: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastFailureNotifiedAt: string | null;
  lastResult: BackupRunRecord | null;
  recentRuns: BackupRunRecord[];
};
export type SettingsLike = {
  get(key: string, fallback?: unknown): unknown;
  set(key: string, value: unknown): void;
};
export type CryptoLike = {
  encryptSecret(plain: string): string;
  decryptSecret(payload: string): string | null;
};
export type PassphraseView = {
  config: BackupConfig & { hasRemoteUsername: boolean; hasRemotePassword: boolean };
  passphrase: string;
  serverTimezone: ReturnType<typeof serverTimezone>;
};
export type BackupStatusView = {
  state: 'idle' | 'running_local' | 'running_remote' | 'failed';
  nextRunAt: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  recentRuns: BackupRunRecord[];
  manualCooldownUntil: null;
};

const STATE_VALUES = ['idle', 'running_local', 'running_remote', 'failed'];
const OUTCOME_VALUES = ['succeeded', 'failed', 'interrupted'];
const STAGE_VALUES = ['local', 'encrypt', 'remote'];
const REMOTE_RESULT_VALUES = ['not_configured', 'uploaded', 'failed'];

function parseJson(value: unknown, fallback: Record<string, unknown>): Record<string, unknown> {
  try {
    const parsed = JSON.parse(String(value ?? ''));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function booleanOf(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function retentionOf(value: unknown): number {
  const number = Number(value);
  return Number.isInteger(number) && number >= 1 && number <= 30
    ? number
    : DEFAULT_CONFIG.localRetention;
}

export function readConfig(settings: SettingsLike): BackupConfig {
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

export function writeConfig(settings: SettingsLike, config: BackupConfig): void {
  settings.set(BACKUP_CONFIG_KEY, JSON.stringify(config));
}

export function defaultState(): BackupState {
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

export function readState(settings: SettingsLike): BackupState {
  const raw = parseJson(settings.get(BACKUP_STATE_KEY, ''), {});
  const base = defaultState();
  return {
    ...base,
    ...raw,
    running: raw.running && typeof raw.running === 'object' ? (raw.running as RunningState) : null,
    recentRuns: Array.isArray(raw.recentRuns)
      ? (raw.recentRuns as BackupRunRecord[]).slice(0, RECENT_RUN_LIMIT)
      : [],
    state: STATE_VALUES.includes(raw.state as string)
      ? (raw.state as BackupState['state'])
      : 'idle',
  };
}

export function writeState(settings: SettingsLike, state: BackupState): void {
  settings.set(BACKUP_STATE_KEY, JSON.stringify(state));
}

/** 只保留契约字段，绝不写入绝对路径/URL/用户名/口令/响应体。 */
export function sanitizeRun(run: BackupRunInput): BackupRunRecord {
  return {
    startedAt: String(run.startedAt || ''),
    finishedAt: run.finishedAt ? String(run.finishedAt) : null,
    outcome: OUTCOME_VALUES.includes(run.outcome as string)
      ? (run.outcome as BackupRunRecord['outcome'])
      : 'failed',
    stage: STAGE_VALUES.includes(run.stage as string)
      ? (run.stage as BackupRunRecord['stage'])
      : null,
    category: run.category ? String(run.category) : null,
    httpStatus: Number.isInteger(run.httpStatus) ? (run.httpStatus as number) : null,
    filename: run.filename ? (String(run.filename).split(/[\\/]/).pop() as string) : null,
    sizeBytes: Number.isFinite(run.sizeBytes)
      ? Math.max(0, Math.trunc(run.sizeBytes as number))
      : null,
    durationMs: Number.isFinite(run.durationMs)
      ? Math.max(0, Math.trunc(run.durationMs as number))
      : null,
    encrypted: run.encrypted === true,
    remoteResult: REMOTE_RESULT_VALUES.includes(run.remoteResult as string)
      ? (run.remoteResult as BackupRunRecord['remoteResult'])
      : 'not_configured',
    localFileExists: run.localFileExists === true,
    cleanupWarning: run.cleanupWarning === true,
  };
}

export function recordRun(state: BackupState, run: BackupRunInput, clockMs: number): BackupState {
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

export function hasCredential(settings: SettingsLike, crypto: CryptoLike, key: string): boolean {
  const payload = settings.get(key, '');
  if (!payload) return false;
  const plain = crypto.decryptSecret(payload as string);
  return typeof plain === 'string' && plain.length > 0;
}

export function readCredential(settings: SettingsLike, crypto: CryptoLike, key: string): string {
  const payload = settings.get(key, '');
  if (!payload) return '';
  return crypto.decryptSecret(payload as string) || '';
}

export function buildConfigView({
  config,
  hasUsername,
  hasPassword,
  passphrase,
  nowMs = Date.now(),
}: {
  config: BackupConfig;
  hasUsername: unknown;
  hasPassword: unknown;
  passphrase: string;
  nowMs?: number;
}): PassphraseView {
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

export function buildStatusView({
  state,
  config,
  nowMs = Date.now(),
}: {
  state: BackupState;
  config: BackupConfig;
  nowMs?: number;
}): BackupStatusView {
  const runningStage = state.running?.stage;
  const nextRunAt = nextScheduledRun({
    nowMs,
    autoEnabled: config.autoEnabled,
    scheduleTime: config.scheduleTime,
    enabledAtMs: state.enabledAt ? Date.parse(state.enabledAt) : null,
    lastAttemptDateKey: state.lastAttemptDateKey,
  });
  let viewState: BackupStatusView['state'] = 'idle';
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
