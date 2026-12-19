/*
 * 备份自动化（4.8.0）共享常量：命名前缀、保留范围、阶段/类别枚举、settings 键。
 * 纯常量，不 import Fastify/db/fs/环境；页面/服务/CLI 只从这里取口径。
 */

export const BACKUP_CONFIG_KEY = 'backup_auto_config';
export const BACKUP_STATE_KEY = 'backup_auto_state';
export const BACKUP_REMOTE_USERNAME_KEY = 'backup_remote_username_cipher';
export const BACKUP_REMOTE_PASSWORD_KEY = 'backup_remote_password_cipher';

/** 最终包文件名：UTC 时间戳 + 随机后缀，扩展名区分加密。 */
export const FINAL_NAME_PATTERN =
  /^subdeck-backup-(\d{8}T\d{6}Z)(?:-([0-9a-f]{6}))?\.tar\.gz(\.enc)?$/;
export const FINAL_NAME_PREFIX = 'subdeck-backup-';
/** 临时文件/工作目录前缀：不匹配最终名，保留策略永不把它们计入份数。 */
export const TEMP_PREFIX = '.subdeck-backup-tmp-';
export const WORK_PREFIX = '.subdeck-backup-work-';
export const RESTORE_TEMP_PREFIX = '.subdeck-restore-';

export const DEFAULT_RETENTION = 7;
export const MIN_RETENTION = 1;
export const MAX_RETENTION = 30;
export const DEFAULT_SCHEDULE_TIME = '03:00';

export const MANUAL_RATE_LIMIT = Object.freeze({ max: 3, windowMs: 10 * 60_000, key: 'subject' });
/** 失败通知冷却：手动与定时共用同一键。 */
export const FAILURE_NOTIFY_COOLDOWN_MS = 6 * 60 * 60_000;
export const RECENT_RUN_LIMIT = 5;
export const SCHEDULER_INTERVAL_MS = 60_000;
export const CATCH_UP_DELAY_MS = 5_000;

export const PASSPHRASE_ENV = 'BACKUP_PASSPHRASE';
export const PASSPHRASE_MIN = 12;
export const PASSPHRASE_MAX = 128;

export const STAGES = Object.freeze(['local', 'encrypt', 'remote']);
export const OUTCOMES = Object.freeze(['succeeded', 'failed', 'interrupted']);
export const REMOTE_RESULTS = Object.freeze(['not_configured', 'uploaded', 'failed']);

export const CATEGORY_LABELS = Object.freeze({
  auth: '认证失败',
  not_found: '目录不存在或无权限',
  too_large: '包超过远程限制',
  rate_limited: '远程限流',
  server: '远程服务异常',
  network: '网络或证书错误',
  timeout: '远程操作超时',
  unsafe_redirect: '重定向地址被拒绝',
  list_failed: '远程列表读取失败',
  delete_failed: '远程清理失败',
  disk_full: '磁盘空间不足',
  permission: '目录不可写',
  busy: '数据库繁忙',
  key_missing: '密钥缺失或不匹配',
  integrity: '完整性校验失败',
  snapshot: '快照失败',
  limit: '备份大小或数量超限',
  passphrase_missing: '加密口令未配置',
  passphrase_weak: '加密口令不满足要求',
  encrypt_failed: '加密失败',
  interrupted: '运行中断',
  unknown: '未知错误',
});

export const STAGE_LABELS = Object.freeze({
  local: '本地备份',
  encrypt: '加密',
  remote: '上传',
});

export const OUTCOME_LABELS = Object.freeze({
  succeeded: '成功',
  failed: '失败',
  interrupted: '中断',
});

export const REMOTE_RESULT_LABELS = Object.freeze({
  not_configured: '异地副本未启用',
  uploaded: '上传成功',
  failed: '上传失败',
});

export const NOTIFY_EVENTS = Object.freeze({
  succeeded: 'backup_succeeded',
  failed: 'backup_failed',
});

export const DEFAULT_CONFIG = Object.freeze({
  autoEnabled: false,
  scheduleTime: DEFAULT_SCHEDULE_TIME,
  localDir: '',
  localRetention: DEFAULT_RETENTION,
  encryptionEnabled: false,
  remoteEnabled: false,
  remoteUrl: '',
  remoteRetention: DEFAULT_RETENTION,
});

/** 允许出现在包内的四个条目（顺序即校验顺序）。 */
export const BUNDLE_ENTRIES = Object.freeze([
  'subdeck.db',
  'secret.key',
  'manifest.json',
  'SHA256SUMS',
]);

export function isCategory(value: PropertyKey): boolean {
  return Object.hasOwn(CATEGORY_LABELS, value);
}
