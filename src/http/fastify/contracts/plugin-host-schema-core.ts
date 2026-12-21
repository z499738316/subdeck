/*
 * L2 插件宿主契约 schema（/api/v1/extensions/plugins*）：纯常量，
 * 不 import Fastify/db/service/环境。
 */
export type Schema = Record<string, unknown>;

export const str = (extra: Schema = {}): Schema => ({ type: 'string', ...extra });
export const int = (extra: Schema = {}): Schema => ({ type: 'integer', ...extra });
export const bool = (extra: Schema = {}): Schema => ({ type: 'boolean', ...extra });
export const nullable = (schema: Schema): Schema => ({ ...schema, type: [schema.type, 'null'] });
export const arr = (items: Schema, extra: Schema = {}): Schema => ({
  type: 'array',
  items,
  ...extra,
});
export const obj = (properties: Schema, required: string[] = [], extra: Schema = {}): Schema => ({
  type: 'object',
  additionalProperties: false,
  ...(required.length ? { required } : {}),
  properties,
  ...extra,
});

export const ERROR_CATEGORIES = [
  'invalid_package',
  'manifest_invalid',
  'incompatible',
  'already_installed',
  'version_not_higher',
  'dependency_install_failed',
  'download_failed',
  'start_timeout',
  'health_failed',
  'crash',
  'memory_limit',
  'config_required',
  'config_invalid',
  'data_migration_failed',
  'snapshot_failed',
  'plugin_busy',
  'invalid_state',
  'not_ready',
  'permission_denied',
  'network_denied',
  'rate_limited',
  'revision_conflict',
  'already_exists',
  'engine_unavailable',
  'not_found',
  'version_missing',
  'unsupported',
  'internal',
];
export const PLUGIN_TYPES = ['connector', 'ai-adapter', 'utility'];
export const CONFIG_TYPES = ['string', 'password', 'url', 'number', 'boolean', 'select', 'list'];
export const CONFIG_RELOAD = ['restart', 'live'];
export const RUNTIME_STATUS = ['stopped', 'starting', 'running', 'stopping', 'error', 'updating'];
export const OPERATION_STAGES = [
  'download',
  'verify',
  'dependencies',
  'start',
  'stop_old',
  'switch',
  'health',
  'migrate',
  'rollback',
  'cleanup',
];
export const SOURCE_KINDS = ['git', 'upload'];
export const REF_KINDS = ['branch', 'tag', 'commit', 'default'];
export const HOST_API_TOKENS = [
  'config.read',
  'storage.kv',
  'http.request',
  'subscriptions.read',
  'subscriptions.write',
  'subscriptions.content.write',
  'aggregates.read',
  'aggregates.write',
  'resources.read',
  'notifications.emit',
  'log.write',
];

export const PLUGIN_HOST_PERMISSIONS = obj(
  {
    network: arr(str(), { maxItems: 50 }),
    allowPrivateNetwork: bool(),
    hostApi: arr(str({ enum: HOST_API_TOKENS }), { maxItems: 11 }),
    publicHttp: bool(),
  },
  ['network', 'allowPrivateNetwork', 'hostApi', 'publicHttp'],
);

export const CONFIG_OPTION = obj({ value: str(), label: str() }, ['value', 'label']);

export const PLUGIN_HOST_CONFIG_FIELD = obj(
  {
    key: str(),
    label: str(),
    type: str({ enum: CONFIG_TYPES }),
    required: bool(),
    default: { type: ['string', 'number', 'boolean', 'array'], items: str() },
    placeholder: str(),
    help: str(),
    pattern: str(),
    min: { type: 'number' },
    max: { type: 'number' },
    options: arr(CONFIG_OPTION, { maxItems: 100 }),
  },
  ['key', 'label', 'type'],
);

export const MANIFEST_UI = obj({ entry: str() }, ['entry']);
export const MANIFEST_MENU = obj({ label: str(), icon: str(), path: str() }, ['label']);
export const MANIFEST_COMPAT = obj({ subdeck: str() }, ['subdeck']);

export const PLUGIN_HOST_MANIFEST = obj(
  {
    apiVersion: str(),
    id: str(),
    name: str(),
    version: str(),
    type: str({ enum: PLUGIN_TYPES }),
    entry: str(),
    description: str(),
    compatibility: MANIFEST_COMPAT,
    permissions: PLUGIN_HOST_PERMISSIONS,
    ui: MANIFEST_UI,
    menu: MANIFEST_MENU,
    dataVersion: int({ minimum: 1 }),
    configSchema: arr(PLUGIN_HOST_CONFIG_FIELD, { maxItems: 50 }),
    configReload: str({ enum: CONFIG_RELOAD }),
  },
  [
    'apiVersion',
    'id',
    'name',
    'version',
    'type',
    'entry',
    'description',
    'compatibility',
    'permissions',
    'dataVersion',
    'configSchema',
    'configReload',
  ],
);

export const PLUGIN_HOST_ERROR = obj({ code: str(), message: str() }, ['code', 'message']);

export const PLUGIN_HOST_LAST_ERROR = obj(
  { category: str({ enum: ERROR_CATEGORIES }), at: str(), message: str() },
  ['category', 'at', 'message'],
);

export const PLUGIN_HOST_SOURCE = obj(
  {
    sourceKind: str({ enum: SOURCE_KINDS }),
    repoUrl: str(),
    path: str(),
    ref: str(),
    refKind: str({ enum: REF_KINDS }),
    resolvedCommit: str(),
    commit: str(),
    archiveSha256: str(),
    lockfileSha256: str(),
  },
  ['sourceKind'],
);

export const PLUGIN_HOST_SUMMARY = obj(
  {
    id: str(),
    name: str(),
    displayName: nullable(str()),
    version: str(),
    type: str({ enum: PLUGIN_TYPES }),
    description: str(),
    menu: nullable(MANIFEST_MENU),
    permissions: PLUGIN_HOST_PERMISSIONS,
    enabled: bool(),
    status: str({ enum: RUNTIME_STATUS }),
    healthAt: nullable(str()),
    lastError: nullable(PLUGIN_HOST_LAST_ERROR),
    updateAvailable: bool(),
    updateTargetVersion: str(),
    needsConfig: bool(),
    sourceKind: str({ enum: SOURCE_KINDS }),
    autoUpdate: bool(),
    autoRestart: bool(),
    operation: nullable(str({ enum: OPERATION_STAGES })),
    previousVersion: nullable(str()),
    hasUi: bool(),
    dataVersion: int({ minimum: 1 }),
    configReload: str({ enum: CONFIG_RELOAD }),
    installedAt: str(),
    updatedAt: str(),
  },
  [
    'id',
    'name',
    'displayName',
    'version',
    'type',
    'description',
    'menu',
    'permissions',
    'enabled',
    'status',
    'healthAt',
    'lastError',
    'updateAvailable',
    'needsConfig',
    'sourceKind',
    'autoUpdate',
    'autoRestart',
    'operation',
    'previousVersion',
    'hasUi',
    'dataVersion',
    'configReload',
    'installedAt',
    'updatedAt',
  ],
);

export const PLUGIN_HOST_STATS = obj(
  {
    installed: int({ minimum: 0 }),
    running: int({ minimum: 0 }),
    stopped: int({ minimum: 0 }),
    updatable: int({ minimum: 0 }),
    error: int({ minimum: 0 }),
    needsConfig: int({ minimum: 0 }),
  },
  ['installed', 'running', 'stopped', 'updatable', 'error', 'needsConfig'],
);

export const PLUGIN_HOST_LIST_RESPONSE = obj(
  { data: obj({ items: arr(PLUGIN_HOST_SUMMARY), stats: PLUGIN_HOST_STATS }, ['items', 'stats']) },
  ['data'],
);

export const DETAIL_SOURCE = obj(
  {
    sourceKind: str({ enum: SOURCE_KINDS }),
    repoUrl: str(),
    path: str(),
    ref: str(),
    refKind: str({ enum: REF_KINDS }),
    commit: str(),
    archiveSha256: str(),
    lockfileSha256: str(),
  },
  ['sourceKind'],
);

export const CONFIG_FIELD_SUMMARY = obj(
  { key: str(), label: str(), type: str({ enum: CONFIG_TYPES }), required: bool() },
  ['key', 'label', 'type', 'required'],
);

export const PLUGIN_HOST_DETAIL = obj(
  {
    ...(PLUGIN_HOST_SUMMARY.properties as Schema),
    source: DETAIL_SOURCE,
    currentVersion: str(),
    uiEntry: nullable(str()),
    permissionsFull: PLUGIN_HOST_PERMISSIONS,
    configFields: arr(CONFIG_FIELD_SUMMARY),
    configComplete: bool(),
    missingConfig: arr(str()),
    dataBytes: nullable(int({ minimum: 0 })),
    logBytes: nullable(int({ minimum: 0 })),
    startedAt: nullable(str()),
    uptimeSeconds: nullable(int({ minimum: 0 })),
    lockedVersion: bool(),
  },
  [
    ...(PLUGIN_HOST_SUMMARY.required as string[]),
    'source',
    'currentVersion',
    'uiEntry',
    'permissionsFull',
    'configFields',
    'configComplete',
    'missingConfig',
    'dataBytes',
    'logBytes',
    'startedAt',
    'uptimeSeconds',
    'lockedVersion',
  ],
);

export const PLUGIN_HOST_DETAIL_RESPONSE = obj({ data: PLUGIN_HOST_DETAIL }, ['data']);
