/*
 * 备份配置校验（服务端最终口径）：时间/保留份数/本地目录/加密开关/WebDAV 地址与凭据。
 * 只返回固定文案与 fieldErrors（path 与表单字段一致），不回显绝对路径、完整 URL 或口令。
 */
import { BackupPathError, resolveBackupDir } from './local-dir.js';
import { BackupUrlError, validateRemoteUrl } from './webdav/url.js';
import { isValidScheduleTime } from './schedule.js';
import { DEFAULT_RETENTION, MAX_RETENTION, MIN_RETENTION } from './constants.js';

// eslint-disable-next-line no-control-regex -- 有意拒绝控制字符
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/;

const URL_MESSAGES = {
  scheme: '地址需以 https:// 开头。',
  userinfo: '地址不能包含用户名或密码。',
  query: '地址不能带查询参数或片段。',
  fragment: '地址不能带查询参数或片段。',
  length: '地址过长。',
  format: '地址格式无效。',
  private: '地址需为公网 HTTPS 目标。',
};

function push(errors, path, message) {
  errors.push({ path: `body.${path}`, message });
}

function validRetention(value) {
  return Number.isInteger(value) && value >= MIN_RETENTION && value <= MAX_RETENTION;
}

function applyBooleans(input, config, errors) {
  for (const key of ['autoEnabled', 'encryptionEnabled', 'remoteEnabled']) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== 'boolean') {
      push(errors, key, '字段需为布尔值。');
      continue;
    }
    config[key] = input[key];
  }
}

function applySchedule(input, config, errors) {
  if (input.scheduleTime === undefined) return;
  if (typeof input.scheduleTime !== 'string' || !isValidScheduleTime(input.scheduleTime)) {
    push(errors, 'scheduleTime', '执行时间需为 00:00–23:59。');
    return;
  }
  config.scheduleTime = input.scheduleTime;
}

function applyRetention(input, config, errors) {
  for (const key of ['localRetention', 'remoteRetention']) {
    if (input[key] === undefined) continue;
    if (!validRetention(input[key])) {
      push(
        errors,
        key,
        key === 'localRetention'
          ? '本地保留份数需为 1–30 的整数。'
          : '远程保留份数需为 1–30 的整数。',
      );
      continue;
    }
    config[key] = input[key];
  }
}

/**
 * 首次启用远程且请求未显式给远程保留时，默认与本地保留对齐（01 §3.3.4）；
 * 用户显式保存过远程保留（非默认值）则不覆盖，之后两者独立保存。
 */
function alignRemoteRetention(input, current, config) {
  if (input.remoteRetention !== undefined) return;
  if (current.remoteEnabled || !config.remoteEnabled) return;
  if (current.remoteRetention !== DEFAULT_RETENTION) return;
  if (config.localRetention === DEFAULT_RETENTION) return;
  config.remoteRetention = config.localRetention;
}

function applyLocalDir(input, config, deps, errors) {
  if (input.localDir === undefined) return;
  if (typeof input.localDir !== 'string' || CONTROL_PATTERN.test(input.localDir)) {
    push(errors, 'localDir', '本地目录格式无效。');
    return;
  }
  const value = input.localDir.trim();
  if (value !== '' && !value.startsWith('/')) {
    push(errors, 'localDir', '本地目录需为绝对路径。');
    return;
  }
  try {
    resolveBackupDir({ value, ...deps, create: true });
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

function applyRemoteUrl(input, config, errors) {
  if (input.remoteUrl === undefined) return;
  if (typeof input.remoteUrl !== 'string' || CONTROL_PATTERN.test(input.remoteUrl)) {
    push(errors, 'remoteUrl', '地址格式无效。');
    return;
  }
  const value = input.remoteUrl.trim();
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

function applyCredentials(input, errors) {
  const actions = { clear: false, username: undefined, password: undefined };
  if (input.clearRemoteCredentials !== undefined) {
    if (typeof input.clearRemoteCredentials !== 'boolean') {
      push(errors, 'clearRemoteCredentials', '字段需为布尔值。');
    } else {
      actions.clear = input.clearRemoteCredentials;
    }
  }
  if (actions.clear) return actions;
  if (input.remoteUsername !== undefined) {
    if (typeof input.remoteUsername !== 'string' || CONTROL_PATTERN.test(input.remoteUsername)) {
      push(errors, 'remoteUsername', '用户名格式无效。');
    } else {
      const value = input.remoteUsername.trim();
      if (value === '') actions.username = '';
      else if (value.length > 128) push(errors, 'remoteUsername', '用户名最多 128 个字符。');
      else if (value.includes(':')) push(errors, 'remoteUsername', '用户名不能包含冒号。');
      else actions.username = value;
    }
  }
  if (input.remotePassword !== undefined) {
    if (typeof input.remotePassword !== 'string' || CONTROL_PATTERN.test(input.remotePassword)) {
      push(errors, 'remotePassword', '密码格式无效。');
    } else if (input.remotePassword.length > 256) {
      push(errors, 'remotePassword', '密码最多 256 个字符。');
    } else {
      actions.password = input.remotePassword;
    }
  }
  return actions;
}

function assertRemoteReady(config, actions, hasUsername, errors) {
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
export function validateUpdate({
  input = {},
  current,
  deps = {},
  hasUsername = false,
  passphraseStatus = 'missing',
} = {}) {
  const errors = [];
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

export function isControlText(value) {
  return CONTROL_PATTERN.test(String(value ?? ''));
}
