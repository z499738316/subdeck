import type {
  BackupAutoConfigView,
  BackupAutoRunView,
  BackupAutoStatusView,
  BackupAutoUpdate,
} from '@/lib/contracts/generated';
import { fieldErrorMap } from '@/lib/errors';
export type BackupConfig = BackupAutoConfigView;
export type BackupStatus = BackupAutoStatusView;
export type BackupRun = BackupAutoRunView;
export type PassphraseStatus = 'configured' | 'missing' | 'invalid';
export type ServerTimezone = { name: string; offset: string };
export const SCHEDULE_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
export const RETENTION_PATTERN = /^\d+$/;
/** 后端默认保留份数；首次启用远程且未单独设置时与本地保留对齐（01 §3.3.4）。 */
export const DEFAULT_RETENTION = 7;
export const STAGE_LABELS: Record<'local' | 'encrypt' | 'remote', string> = {
  local: '本地备份',
  encrypt: '加密',
  remote: '上传',
};
export const REMOTE_RESULT_LABELS: Record<BackupRun['remoteResult'], string> = {
  not_configured: '异地副本未启用',
  uploaded: '上传成功',
  failed: '上传失败',
};
export interface BackupFormValues {
  autoEnabled: boolean;
  scheduleTime: string;
  localRetention: string;
  localDir: string;
  encryptionEnabled: boolean;
  remoteEnabled: boolean;
  remoteUrl: string;
  remoteUsername: string;
  remotePassword: string;
  remoteRetention: string;
  clearRemoteCredentials: boolean;
}
export type BackupField =
  | 'autoEnabled'
  | 'scheduleTime'
  | 'localRetention'
  | 'localDir'
  | 'encryptionEnabled'
  | 'remoteEnabled'
  | 'remoteUrl'
  | 'remoteUsername'
  | 'remotePassword'
  | 'remoteRetention';
export type BackupFieldErrors = Partial<Record<BackupField, string>>;
export const FIELD_LABELS: Record<BackupField, string> = {
  autoEnabled: '自动备份',
  scheduleTime: '执行时间',
  localRetention: '本地保留份数',
  localDir: '本地目录',
  encryptionEnabled: '备份加密',
  remoteEnabled: '开启异地副本',
  remoteUrl: 'WebDAV 地址',
  remoteUsername: '用户名',
  remotePassword: '密码',
  remoteRetention: '远程保留份数',
};
export type RunFeedback =
  | { kind: 'run'; run: BackupRun }
  | { kind: 'conflict' }
  | { kind: 'rate_limited' }
  | { kind: 'request_failed' };
export function configToForm(config: BackupConfig): BackupFormValues {
  return {
    autoEnabled: config.autoEnabled,
    scheduleTime: config.scheduleTime,
    localRetention: String(config.localRetention),
    localDir: config.localDir,
    encryptionEnabled: config.encryptionEnabled,
    remoteEnabled: config.remoteEnabled,
    remoteUrl: config.remoteUrl,
    remoteUsername: '',
    remotePassword: '',
    remoteRetention: String(config.remoteRetention),
    clearRemoteCredentials: false,
  };
}
/**
 * 首次启用远程时把远程保留默认填为与本地相同；用户已单独改过远程保留（或已保存非默认值）
 * 则保持不变，之后两者独立保存。
 */
function alignedRemoteRetention(values: BackupFormValues, saved: BackupConfig): string {
  if (values.remoteRetention !== String(saved.remoteRetention)) return values.remoteRetention;
  if (saved.remoteEnabled || saved.remoteRetention !== DEFAULT_RETENTION) {
    return String(saved.remoteRetention);
  }
  const local = parseRetention(values.localRetention);
  if (local === null || local === DEFAULT_RETENTION) return String(saved.remoteRetention);
  return String(local);
}
export function applyFormField<K extends keyof BackupFormValues>(
  values: BackupFormValues,
  field: K,
  value: BackupFormValues[K],
  saved: BackupConfig,
): BackupFormValues {
  const next: BackupFormValues = { ...values, [field]: value };
  if (field === 'remoteEnabled' && value === true && !saved.remoteEnabled) {
    next.remoteRetention = alignedRemoteRetention(values, saved);
  }
  if (field === 'remoteEnabled' && value === false) {
    next.remoteUsername = '';
    next.remotePassword = '';
    next.remoteUrl = saved.remoteUrl;
    next.remoteRetention = String(saved.remoteRetention);
  }
  if ((field === 'remoteUsername' || field === 'remotePassword') && String(value) !== '') {
    next.clearRemoteCredentials = false;
  }
  return next;
}
export function clearFieldError(errors: BackupFieldErrors, field: keyof BackupFormValues) {
  if (!(field in errors)) return errors;
  const next = { ...errors };
  delete next[field as BackupField];
  return next;
}
function parseRetention(value: string): number | null {
  const text = value.trim();
  if (!RETENTION_PATTERN.test(text)) return null;
  const parsed = Number(text);
  return parsed >= 1 && parsed <= 30 ? parsed : null;
}
function hasControlChars(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 32 || code === 127) return true;
  }
  return false;
}
export function validateRemoteUrlInput(value: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return '地址格式无效。';
  }
  if (parsed.protocol !== 'https:') return '地址需以 https:// 开头。';
  if (parsed.username || parsed.password) return '地址不能包含用户名或密码。';
  if (parsed.search || parsed.hash) return '地址不能带查询参数或片段。';
  return null;
}
function validateLocalDir(value: string, errors: BackupFieldErrors) {
  const dir = value.trim();
  if (!dir) return;
  if (hasControlChars(dir)) errors.localDir = '本地目录格式无效。';
  else if (dir === '/') errors.localDir = '本地目录不可用。';
  else if (!dir.startsWith('/')) errors.localDir = '本地目录需为绝对路径。';
}
function validateRemote(values: BackupFormValues, saved: BackupConfig, errors: BackupFieldErrors) {
  if (!values.remoteEnabled) return;
  const url = values.remoteUrl.trim();
  if (!url) {
    errors.remoteUrl = '地址需以 https:// 开头。';
  } else {
    const message = validateRemoteUrlInput(url);
    if (message) errors.remoteUrl = message;
  }
  if (values.clearRemoteCredentials) {
    if (!values.remoteUsername.trim()) {
      errors.remoteUsername = '开启异地副本需填写用户名。';
    }
  } else {
    const username = values.remoteUsername.trim();
    if (username.length > 128) errors.remoteUsername = '用户名最多 128 个字符。';
    else if (username.includes(':')) errors.remoteUsername = '用户名不能包含冒号。';
    else if (!username && !saved.hasRemoteUsername) {
      errors.remoteUsername = '开启异地副本需填写用户名。';
    }
  }
  if (values.remotePassword.length > 256) errors.remotePassword = '密码最多 256 个字符。';
  if (parseRetention(values.remoteRetention) === null) {
    errors.remoteRetention = '远程保留份数需为 1–30 的整数。';
  }
}
export function validateBackupForm(
  values: BackupFormValues,
  saved: BackupConfig,
  passphrase: PassphraseStatus,
): BackupFieldErrors {
  const errors: BackupFieldErrors = {};
  if (!SCHEDULE_TIME_PATTERN.test(values.scheduleTime.trim())) {
    errors.scheduleTime = '执行时间需为 00:00–23:59。';
  }
  if (parseRetention(values.localRetention) === null) {
    errors.localRetention = '本地保留份数需为 1–30 的整数。';
  }
  validateLocalDir(values.localDir, errors);
  if (values.encryptionEnabled && !saved.encryptionEnabled && passphrase !== 'configured') {
    errors.encryptionEnabled = '无法开启加密：口令未配置或不满足要求。';
  }
  validateRemote(values, saved, errors);
  return errors;
}
/** PUT 语义：省略用户名/密码=保持；清除凭据走 clearRemoteCredentials。 */
export function toUpdatePayload(values: BackupFormValues): BackupAutoUpdate {
  const payload: BackupAutoUpdate = {
    autoEnabled: values.autoEnabled,
    scheduleTime: values.scheduleTime.trim(),
    localDir: values.localDir.trim(),
    localRetention: Number(values.localRetention.trim()),
    encryptionEnabled: values.encryptionEnabled,
    remoteEnabled: values.remoteEnabled,
    remoteUrl: values.remoteUrl.trim(),
    remoteRetention: Number(values.remoteRetention.trim()),
  };
  if (values.clearRemoteCredentials) {
    payload.clearRemoteCredentials = true;
    return payload;
  }
  const username = values.remoteUsername.trim();
  if (username) payload.remoteUsername = username;
  if (values.remotePassword) payload.remotePassword = values.remotePassword;
  return payload;
}
function normalizedValue(field: keyof BackupFormValues, value: string | boolean): string | boolean {
  if (field === 'localDir' || field === 'remoteUrl' || field === 'scheduleTime') {
    return String(value).trim();
  }
  return value;
}
export function isFormDirty(values: BackupFormValues, saved: BackupConfig): boolean {
  const baseline = configToForm(saved);
  const comparable: (keyof BackupFormValues)[] = [
    'autoEnabled',
    'scheduleTime',
    'localRetention',
    'localDir',
    'encryptionEnabled',
    'remoteEnabled',
    'remoteUrl',
    'remoteRetention',
  ];
  for (const field of comparable) {
    if (normalizedValue(field, values[field]) !== normalizedValue(field, baseline[field])) {
      return true;
    }
  }
  if (values.clearRemoteCredentials) return true;
  return (
    values.remoteEnabled && (values.remoteUsername.trim() !== '' || values.remotePassword !== '')
  );
}
export type ChangeKey =
  | 'auto_on'
  | 'auto_off'
  | 'encryption_on'
  | 'encryption_off'
  | 'remote_on'
  | 'remote_off'
  | 'url_changed'
  | 'dir_changed'
  | 'clear_credentials';
export interface DangerousChange {
  key: ChangeKey;
  title: string;
  text: string;
  summary: string;
  tone: 'default' | 'danger';
}
const CHANGES: Record<ChangeKey, Omit<DangerousChange, 'key'>> = {
  auto_on: {
    title: '开启自动备份？',
    text: '保存后按计划执行，不会立即备份；需要现在备份请点「立即备份」。',
    summary: '开启自动备份',
    tone: 'default',
  },
  auto_off: {
    title: '关闭自动备份？',
    text: '当前运行会继续；之后不再按计划执行；本地与远程文件保留。',
    summary: '关闭自动备份',
    tone: 'default',
  },
  encryption_on: {
    title: '开启备份加密？',
    text: '之后的包使用 AES-256-GCM 加密；口令来自 BACKUP_PASSPHRASE，不保存、不可找回；旧包不会重新加密。',
    summary: '开启备份加密',
    tone: 'default',
  },
  encryption_off: {
    title: '关闭备份加密？',
    text: '之后的包包含 secret.key 与密码哈希；原有加密包不受影响、不会重新加密；恢复旧包仍需对应旧口令。',
    summary: '关闭备份加密',
    tone: 'danger',
  },
  remote_on: {
    title: '开启异地副本？',
    text: '保存后按计划上传到 WebDAV；目录需已存在，可用「立即备份」验证连接。',
    summary: '开启异地副本',
    tone: 'default',
  },
  remote_off: {
    title: '关闭异地副本？',
    text: '之后不再上传；旧地址文件保留；凭据保留，可用「清除凭据…」移除。',
    summary: '关闭异地副本',
    tone: 'default',
  },
  url_changed: {
    title: '修改 WebDAV 地址？',
    text: '新备份上传到新地址；旧地址文件不迁移、不删除；保存过的凭据会用于新地址。',
    summary: '修改 WebDAV 地址',
    tone: 'default',
  },
  dir_changed: {
    title: '修改本地目录？',
    text: '新备份写入新目录；旧目录文件不迁移、不删除；保留策略只作用于新目录。',
    summary: '修改本地目录',
    tone: 'default',
  },
  clear_credentials: {
    title: '清除远程凭据？',
    text: '保存后用户名与密码被清除，上传会失败，直到重新填写用户名。',
    summary: '清除远程凭据',
    tone: 'danger',
  },
};
export function detectDangerousChanges(
  values: BackupFormValues,
  saved: BackupConfig,
): DangerousChange[] {
  const keys: ChangeKey[] = [];
  if (!saved.autoEnabled && values.autoEnabled) keys.push('auto_on');
  if (saved.autoEnabled && !values.autoEnabled) keys.push('auto_off');
  if (!saved.encryptionEnabled && values.encryptionEnabled) keys.push('encryption_on');
  if (saved.encryptionEnabled && !values.encryptionEnabled) keys.push('encryption_off');
  if (!saved.remoteEnabled && values.remoteEnabled) keys.push('remote_on');
  if (saved.remoteEnabled && !values.remoteEnabled) keys.push('remote_off');
  if (saved.remoteUrl && values.remoteUrl.trim() !== saved.remoteUrl.trim())
    keys.push('url_changed');
  if (values.localDir.trim() !== saved.localDir.trim()) keys.push('dir_changed');
  if (values.clearRemoteCredentials) keys.push('clear_credentials');
  return keys.map((key) => ({ key, ...CHANGES[key] }));
}
export function requiresSecretAck(values: BackupFormValues, saved: BackupConfig): boolean {
  if (values.encryptionEnabled) return false;
  const enablingAuto = !saved.autoEnabled && values.autoEnabled;
  const enablingRemote = !saved.remoteEnabled && values.remoteEnabled;
  return enablingAuto || enablingRemote;
}
export function mapBackupFieldErrors(error: unknown): {
  fields: BackupFieldErrors;
  messages: string[];
} {
  const fields: BackupFieldErrors = {};
  const messages: string[] = [];
  for (const [path, message] of Object.entries(fieldErrorMap(error))) {
    const field = path.startsWith('body.') ? path.slice('body.'.length) : path;
    if (field in FIELD_LABELS) fields[field as BackupField] = message;
    else messages.push(message);
  }
  return { fields, messages };
}
