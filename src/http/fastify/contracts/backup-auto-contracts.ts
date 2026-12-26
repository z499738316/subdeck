/*
 * 备份自动化契约（4.8.0）：配置读取/保存、状态、手动运行。
 * 纯常量，不 import Fastify/db/服务/环境。
 */
const nullableString = { type: ['string', 'null'] };

export const BACKUP_AUTO_CONFIG_VIEW = {
  type: 'object',
  required: [
    'autoEnabled',
    'scheduleTime',
    'localDir',
    'localRetention',
    'encryptionEnabled',
    'remoteEnabled',
    'remoteUrl',
    'remoteRetention',
    'hasRemoteUsername',
    'hasRemotePassword',
  ],
  additionalProperties: false,
  properties: {
    autoEnabled: { type: 'boolean' },
    scheduleTime: { type: 'string' },
    localDir: { type: 'string' },
    localRetention: { type: 'integer', minimum: 1, maximum: 30 },
    encryptionEnabled: { type: 'boolean' },
    remoteEnabled: { type: 'boolean' },
    remoteUrl: { type: 'string' },
    remoteRetention: { type: 'integer', minimum: 1, maximum: 30 },
    hasRemoteUsername: { type: 'boolean' },
    hasRemotePassword: { type: 'boolean' },
  },
};

export const BACKUP_AUTO_SERVER_TIMEZONE = {
  type: 'object',
  required: ['name', 'offset'],
  additionalProperties: false,
  properties: {
    name: { type: 'string' },
    offset: { type: 'string' },
  },
};

export const BACKUP_AUTO_CONFIG_RESPONSE = {
  type: 'object',
  required: ['data'],
  additionalProperties: false,
  properties: {
    data: {
      type: 'object',
      required: ['config', 'passphrase', 'serverTimezone'],
      additionalProperties: false,
      properties: {
        config: BACKUP_AUTO_CONFIG_VIEW,
        passphrase: { type: 'string', enum: ['configured', 'missing', 'invalid'] },
        serverTimezone: BACKUP_AUTO_SERVER_TIMEZONE,
      },
    },
  },
};

export const BACKUP_AUTO_UPDATE = {
  type: 'object',
  additionalProperties: false,
  properties: {
    autoEnabled: { type: 'boolean' },
    scheduleTime: { type: 'string', maxLength: 5, pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' },
    localDir: { type: 'string', maxLength: 1024 },
    localRetention: { type: 'integer', minimum: 1, maximum: 30 },
    encryptionEnabled: { type: 'boolean' },
    remoteEnabled: { type: 'boolean' },
    remoteUrl: { type: 'string', maxLength: 2048 },
    remoteRetention: { type: 'integer', minimum: 1, maximum: 30 },
    remoteUsername: { type: 'string', maxLength: 128 },
    remotePassword: { type: 'string', maxLength: 256 },
    clearRemoteCredentials: { type: 'boolean' },
  },
};

export const BACKUP_AUTO_RUN_VIEW = {
  type: 'object',
  required: [
    'startedAt',
    'finishedAt',
    'outcome',
    'stage',
    'category',
    'httpStatus',
    'filename',
    'sizeBytes',
    'durationMs',
    'encrypted',
    'remoteResult',
    'localFileExists',
    'cleanupWarning',
  ],
  additionalProperties: false,
  properties: {
    startedAt: { type: 'string' },
    finishedAt: nullableString,
    outcome: { type: 'string', enum: ['succeeded', 'failed', 'interrupted'] },
    stage: { type: ['string', 'null'], enum: ['local', 'encrypt', 'remote', null] },
    category: nullableString,
    httpStatus: { type: ['integer', 'null'] },
    filename: nullableString,
    sizeBytes: { type: ['integer', 'null'] },
    durationMs: { type: ['integer', 'null'] },
    encrypted: { type: 'boolean' },
    remoteResult: { type: 'string', enum: ['not_configured', 'uploaded', 'failed'] },
    localFileExists: { type: 'boolean' },
    cleanupWarning: { type: 'boolean' },
  },
};

export const BACKUP_AUTO_STATUS_VIEW = {
  type: 'object',
  required: [
    'state',
    'nextRunAt',
    'lastSuccessAt',
    'lastFailureAt',
    'recentRuns',
    'manualCooldownUntil',
  ],
  additionalProperties: false,
  properties: {
    state: {
      type: 'string',
      enum: ['idle', 'running_local', 'running_remote', 'failed'],
    },
    nextRunAt: nullableString,
    lastSuccessAt: nullableString,
    lastFailureAt: nullableString,
    recentRuns: { type: 'array', maxItems: 5, items: BACKUP_AUTO_RUN_VIEW },
    manualCooldownUntil: nullableString,
  },
};

export const BACKUP_AUTO_STATUS_RESPONSE = {
  type: 'object',
  required: ['data'],
  additionalProperties: false,
  properties: { data: BACKUP_AUTO_STATUS_VIEW },
};

export const SCHEMAS = Object.freeze({
  BackupAutoConfigView: BACKUP_AUTO_CONFIG_VIEW,
  BackupAutoConfigResponse: BACKUP_AUTO_CONFIG_RESPONSE,
  BackupAutoUpdate: BACKUP_AUTO_UPDATE,
  BackupAutoRunView: BACKUP_AUTO_RUN_VIEW,
  BackupAutoStatusView: BACKUP_AUTO_STATUS_VIEW,
  BackupAutoStatusResponse: BACKUP_AUTO_STATUS_RESPONSE,
});

export const ROUTES = Object.freeze([
  {
    method: 'GET',
    path: '/api/v1/settings/backup/auto',
    operationId: 'settingsBackupAutoGet',
    ai: false,
    aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
    summary: '读取自动备份配置（Cookie-only，凭据只返回布尔）',
    query: 'EmptyQuery',
    success: { status: 200, schema: 'BackupAutoConfigResponse' },
    errors: [401, 403, 405, 422, 500],
  },
  {
    method: 'PUT',
    path: '/api/v1/settings/backup/auto',
    operationId: 'settingsBackupAutoUpdate',
    ai: false,
    aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
    summary: '保存自动备份配置（Cookie-only，凭据加密存储）',
    query: 'EmptyQuery',
    body: 'BackupAutoUpdate',
    success: { status: 200, schema: 'BackupAutoConfigResponse' },
    errors: [400, 401, 403, 405, 413, 415, 422, 500],
  },
  {
    method: 'GET',
    path: '/api/v1/settings/backup/auto/status',
    operationId: 'settingsBackupAutoStatus',
    ai: false,
    aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
    summary: '读取备份运行状态与最近 5 条摘要（Cookie-only）',
    query: 'EmptyQuery',
    success: { status: 200, schema: 'BackupAutoStatusResponse' },
    errors: [401, 403, 405, 422, 500],
  },
  {
    method: 'POST',
    path: '/api/v1/settings/backup/auto/run',
    operationId: 'settingsBackupAutoRun',
    ai: false,
    aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
    summary: '立即执行一次备份（Cookie-only，3 次/10 分钟）',
    query: 'EmptyQuery',
    body: 'EmptyBody',
    success: { status: 202, schema: 'BackupAutoStatusResponse' },
    errors: [400, 401, 403, 405, 409, 413, 415, 422, 429, 500],
  },
]);
