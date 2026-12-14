/*
 * 备份配置校验（服务端最终口径）：时间/保留份数/本地目录/加密开关/WebDAV 地址与凭据。
 * 只返回固定文案与 fieldErrors（path 与表单字段一致），不回显绝对路径、完整 URL 或口令。
 */
import { BackupPathError, resolveBackupDir } from './local-dir.js';
import type { ResolveBackupDirInput } from './local-dir.js';
import { BackupUrlError, validateRemoteUrl } from './webdav/url.js';
import type { BackupUrlReason } from './webdav/url.js';
import { isValidScheduleTime } from './schedule.js';
import { DEFAULT_RETENTION, MAX_RETENTION, MIN_RETENTION } from './constants.js';
import type { BackupConfig } from './state.js';

// eslint-disable-next-line no-control-regex -- 有意拒绝控制字符
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/;

export type ValidationError = { path: string; message: string };
export type CredentialActions = {
  clear: boolean;
  username: string | undefined;
  password: string | undefined;
};
export type ValidateDeps = {
  dataDir?: string;
  repoRoot?: string;
  staticRoot?: string;
  fsOps?: ResolveBackupDirInput['fsOps'];
};
export type ValidateUpdateInput = {
  input?: Record<string, unknown>;
  current: BackupConfig;
  deps?: ValidateDeps;
  hasUsername?: boolean;
  passphraseStatus?: string;
};
export type ValidateUpdateResult = {
  config: BackupConfig;
  credentialActions: CredentialActions;
  errors: ValidationError[];
};

const URL_MESSAGES: Record<BackupUrlReason, string> = {
  scheme: '地址需以 https:// 开头。',
  userinfo: '地址不能包含用户名或密码。',
  query: '地址不能带查询参数或片段。',
  fragment: '地址不能带查询参数或片段。',
  length: '地址过长。',
  format: '地址格式无效。',
  private: '地址需为公网 HTTPS 目标。',
};

function push(errors: ValidationError[], path: string, message: string): void {
  errors.push({ path: `body.${path}`, message });
}

function validRetention(value: unknown): boolean {
  return (
    Number.isInteger(value) &&
    (value as number) >= MIN_RETENTION &&
    (value as number) <= MAX_RETENTION
  );
}

function applyBooleans(
  input: Record<string, unknown>,
  config: BackupConfig,
  errors: ValidationError[],
): void {
  const booleanKeys: Array<'autoEnabled' | 'encryptionEnabled' | 'remoteEnabled'> = [
    'autoEnabled',
    'encryptionEnabled',
    'remoteEnabled',
  ];
  for (const key of booleanKeys) {
    const value = input[key];
    if (value === undefined) continue;
    if (typeof value !== 'boolean') {
      push(errors, key, '字段需为布尔值。');
      continue;
    }
    config[key] = value;
  }
}

function applySchedule(
  input: Record<string, unknown>,
  config: BackupConfig,
  errors: ValidationError[],
): void {
  const value = input.scheduleTime;
  if (value === undefined) return;
  if (typeof value !== 'string' || !isValidScheduleTime(value)) {
    push(errors, 'scheduleTime', '执行时间需为 00:00–23:59。');
    return;
  }
  config.scheduleTime = value;
}

function applyRetention(
  input: Record<string, unknown>,
  config: BackupConfig,
  errors: ValidationError[],
): void {
  const retentionKeys: Array<'localRetention' | 'remoteRetention'> = [
    'localRetention',
    'remoteRetention',
  ];
  for (const key of retentionKeys) {
    const value = input[key];
    if (value === undefined) continue;
    if (!validRetention(value)) {
      push(
        errors,
        key,
        key === 'localRetention'
          ? '本地保留份数需为 1–30 的整数。'
          : '远程保留份数需为 1–30 的整数。',
      );
      continue;
    }
    config[key] = value as number;
  }
}

/**
 * 首次启用远程且请求未显式给远程保留时，默认与本地保留对齐（01 §3.3.4）；
 * 用户显式保存过远程保留（非默认值）则不覆盖，之后两者独立保存。
 */
function alignRemoteRetention(
  input: Record<string, unknown>,
  current: BackupConfig,
  config: BackupConfig,
): void {
  if (input.remoteRetention !== undefined) return;
  if (current.remoteEnabled || !config.remoteEnabled) return;
  if (current.remoteRetention !== DEFAULT_RETENTION) return;
  if (config.localRetention === DEFAULT_RETENTION) return;
  config.remoteRetention = config.localRetention;
}

function applyLocalDir(
  input: Record<string, unknown>,
  config: BackupConfig,
  deps: ValidateDeps,
  errors: ValidationError[],
): void {
  const candidate = input.localDir;
  if (candidate === undefined) return;
  if (typeof candidate !== 'string' || CONTROL_PATTERN.test(candidate)) {
    push(errors, 'localDir', '本地目录格式无效。');
    return;
  }
  const value = candidate.trim();
  if (value !== '' && !value.startsWith('/')) {
    push(errors, 'localDir', '本地目录需为绝对路径。');
    return;
  }
  try {
    resolveBackupDir({ value, ...deps, create: true } as ResolveBackupDirInput);
  } catch (err) {
    if (err instanceof BackupPathError) {
      push(errors, 'localDir', `${err.message}。`);
      return;
    }
    push(errors, 'localDir', '目录不可用。');
    return;
  }
  config.localDir = value;
}

function applyRemoteUrl(
  input: Record<string, unknown>,
  config: BackupConfig,
  errors: ValidationError[],
): void {
  const candidate = input.remoteUrl;
  if (candidate === undefined) return;
  if (typeof candidate !== 'string' || CONTROL_PATTERN.test(candidate)) {
    push(errors, 'remoteUrl', '地址格式无效。');
    return;
  }
  const value = candidate.trim();
  if (value === '') {
    config.remoteUrl = '';
    return;
  }
  try {
    config.remoteUrl = validateRemoteUrl(value).href;
  } catch (err) {
    const message = err instanceof BackupUrlError ? URL_MESSAGES[err.reason] : '地址格式无效。';
    push(errors, 'remoteUrl', message || '地址格式无效。');
  }
}

function applyCredentials(
  input: Record<string, unknown>,
  errors: ValidationError[],
): CredentialActions {
  const actions: CredentialActions = { clear: false, username: undefined, password: undefined };
  if (input.clearRemoteCredentials !== undefined) {
    if (typeof input.clearRemoteCredentials !== 'boolean') {
      push(errors, 'clearRemoteCredentials', '字段需为布尔值。');
    } else {
      actions.clear = input.clearRemoteCredentials;
    }
  }
  if (actions.clear) return actions;
  if (input.remoteUsername !== undefined) {
    const candidate = input.remoteUsername;
    if (typeof candidate !== 'string' || CONTROL_PATTERN.test(candidate)) {
      push(errors, 'remoteUsername', '用户名格式无效。');
    } else {
      const value = candidate.trim();
      if (value === '') actions.username = '';
      else if (value.length > 128) push(errors, 'remoteUsername', '用户名最多 128 个字符。');
      else if (value.includes(':')) push(errors, 'remoteUsername', '用户名不能包含冒号。');
      else actions.username = value;
    }
  }
  if (input.remotePassword !== undefined) {
    const candidate = input.remotePassword;
    if (typeof candidate !== 'string' || CONTROL_PATTERN.test(candidate)) {
      push(errors, 'remotePassword', '密码格式无效。');
    } else if (candidate.length > 256) {
      push(errors, 'remotePassword', '密码最多 256 个字符。');
    } else {
      actions.password = candidate;
    }
  }
  return actions;
}

function assertRemoteReady(
  config: BackupConfig,
  actions: CredentialActions,
  hasUsername: boolean,
  errors: ValidationError[],
): void {
  if (!config.remoteEnabled) return;
  if (!config.remoteUrl) {
    push(errors, 'remoteUrl', '开启异地副本需填写 WebDAV 地址。');
  } else {
    try {
      validateRemoteUrl(config.remoteUrl);
    } catch {
      push(errors, 'remoteUrl', '地址需为公网 HTTPS 目标。');
    }
  }
  const usernameAfter = actions.username !== undefined ? actions.username : hasUsername;
  if (!usernameAfter) push(errors, 'remoteUsername', '开启异地副本需填写用户名。');
}

/**
 * 合并更新并校验；返回 { config, credentialActions, errors }。
 */
export function validateUpdate(
  {
    input = {},
    current,
    deps = {},
    hasUsername = false,
    passphraseStatus = 'missing',
  }: ValidateUpdateInput = {} as ValidateUpdateInput,
): ValidateUpdateResult {
  const errors: ValidationError[] = [];
  const config = { ...current };
  applyBooleans(input, config, errors);
  applySchedule(input, config, errors);
  applyRetention(input, config, errors);
  alignRemoteRetention(input, current, config);
  applyLocalDir(input, config, deps, errors);
  applyRemoteUrl(input, config, errors);
  const actions = applyCredentials(input, errors);
  if (config.encryptionEnabled && !current.encryptionEnabled && passphraseStatus !== 'configured') {
    push(errors, 'encryptionEnabled', '无法开启加密：口令未配置或不满足要求。');
  }
  assertRemoteReady(config, actions, hasUsername, errors);
  return { config, credentialActions: actions, errors };
}

export function isControlText(value: unknown): boolean {
  return CONTROL_PATTERN.test(String(value ?? ''));
}
