/* L2 插件宿主共享常量与类型（纯类型/常量，无副作用）。 */

export const HOST_API_VERSION = 'host.v1';
export const PLUGIN_MAX_COUNT = 50;
export const PLUGIN_JSON_MAX_BYTES = 64 * 1024;
export const PACKAGE_ARCHIVE_MAX_BYTES = 20 * 1024 * 1024;
export const PACKAGE_EXTRACT_MAX_BYTES = 100 * 1024 * 1024;
export const PACKAGE_EXTRACT_MAX_FILES = 2000;
export const VERSION_MAX_BYTES = 300 * 1024 * 1024;
export const VERSION_MAX_FILES = 20000;
export const START_TIMEOUT_MS = 10_000;
export const HEALTH_INTERVAL_MS = 30_000;
export const HEALTH_TIMEOUT_MS = 3_000;
export const STOP_GRACE_MS = 5_000;
export const PLUGIN_HEAP_LIMIT_MB = 128;
export const PLUGIN_RSS_LIMIT_BYTES = 256 * 1024 * 1024;
export const IPC_MAX_PAYLOAD_BYTES = 1024 * 1024;
export const SUBSCRIPTIONS_IPC_MAX_PAYLOAD_BYTES = 12 * 1024 * 1024;
export const SUBSCRIPTIONS_LARGE_CONCURRENCY = 2;
export const IPC_MAX_CONCURRENT = 8;
export const HOST_API_CALL_TIMEOUT_MS = 10_000;
export const SUBSCRIPTIONS_READ_TIMEOUT_MS = HOST_API_CALL_TIMEOUT_MS;
export const HTTP_REQUEST_TIMEOUT_MS = 10_000;
export const HTTP_REQUEST_MAX_TIMEOUT_MS = 30_000;
export const HTTP_REQUEST_MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
export const HTTP_REQUEST_MAX_REDIRECTS = 3;
export const PLUGIN_API_TIMEOUT_MS = 30_000;
export const PLUGIN_API_MAX_BODY_BYTES = 1024 * 1024;
export const PLUGIN_API_MAX_RESPONSE_BYTES = 1024 * 1024;
export const SUBSCRIPTIONS_WRITE_TIMEOUT_MS = 30_000;
export const TRIGGER_SYNC_TIMEOUT_MS = SUBSCRIPTIONS_WRITE_TIMEOUT_MS;
export const TOKEN_TTL_MS = 300_000;
export const LOG_ENTRY_MAX_BYTES = 8 * 1024;
export const LOG_RATE_BYTES_PER_MIN = 2 * 1024 * 1024;
export const LOG_FILE_MAX_BYTES = 5 * 1024 * 1024;
export const LOG_ROTATE_MAX_FILES = 4;
export const LOG_RETENTION_DAYS = 7;
export const LOG_DIR_MAX_BYTES = 20 * 1024 * 1024;
export const LOG_QUERY_DEFAULT = 200;
export const LOG_QUERY_MAX = 1000;
export const KV_MAX_VALUE_BYTES = 64 * 1024;
export const KV_MAX_KEYS = 1000;
export const KV_MAX_TOTAL_BYTES = 1024 * 1024;
export const SNAPSHOT_KEEP = 2;
export const STARTUP_RECOVERY_CONCURRENCY = 3;
export const AUTO_RESTART_WINDOW_MS = 10 * 60_000;
export const AUTO_RESTART_MAX = 1;
export const NPM_INSTALL_TIMEOUT_MS = 120_000;
export const DOWNLOAD_TIMEOUT_MS = 30_000;
export const DEFAULT_NPM_REGISTRY = 'https://registry.npmjs.org/';
export const GIT_ALLOWED_HOSTS = Object.freeze({
  github: Object.freeze([
    'github.com',
    'api.github.com',
    'codeload.github.com',
    'raw.githubusercontent.com',
    'objects.githubusercontent.com',
  ]),
  gitee: Object.freeze(['gitee.com', 'api.gitee.com']),
});

export const ERROR_CATEGORIES = Object.freeze([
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
] as const);

export type PluginErrorCategory = (typeof ERROR_CATEGORIES)[number];

export const ERROR_LABELS: Readonly<Record<string, string>> = Object.freeze({
  invalid_package: '插件包无效',
  manifest_invalid: '清单校验失败',
  incompatible: '版本不兼容',
  already_installed: '插件已安装',
  version_not_higher: '目标版本不高于当前版本',
  dependency_install_failed: '依赖安装失败',
  download_failed: '下载失败',
  start_timeout: '启动超时',
  health_failed: '健康检查失败',
  crash: '进程异常退出',
  memory_limit: '内存超限',
  config_required: '请先完成必填配置',
  config_invalid: '配置校验失败',
  data_migration_failed: '数据迁移失败',
  snapshot_failed: '数据快照失败',
  plugin_busy: '插件正在执行其他操作',
  invalid_state: '当前状态不允许此操作',
  not_ready: '插件尚未就绪',
  permission_denied: '权限不足',
  network_denied: '网络访问被拒绝',
  rate_limited: '请求过于频繁',
  revision_conflict: '数据已被修改，请重试',
  already_exists: '订阅名称已存在',
  engine_unavailable: '订阅引擎不可用',
  not_found: '对象不存在',
  version_missing: '版本目录缺失',
  unsupported: '不支持该操作',
  internal: '服务暂时不可用',
});

export const PLUGIN_TYPES = Object.freeze(['connector', 'ai-adapter', 'utility'] as const);
export const PLUGIN_TYPE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  connector: '连接器',
  'ai-adapter': 'AI 适配器',
  utility: '工具',
});

export const HOST_API_TOKENS = Object.freeze([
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
] as const);

export type HostApiToken = (typeof HOST_API_TOKENS)[number];

export const MENU_ICONS = Object.freeze([
  'puzzle',
  'server',
  'terminal',
  'database',
  'cloud',
  'shield',
  'link',
  'bell',
  'globe',
  'activity',
  'plug',
  'settings',
] as const);

export const CONFIG_FIELD_TYPES = Object.freeze([
  'string',
  'password',
  'url',
  'number',
  'boolean',
  'select',
  'list',
] as const);

export type ConfigFieldType = (typeof CONFIG_FIELD_TYPES)[number];
export type RuntimeStatus = 'stopped' | 'starting' | 'running' | 'stopping' | 'error' | 'updating';

export type OperationStage =
  | 'download'
  | 'verify'
  | 'dependencies'
  | 'start'
  | 'stop_old'
  | 'switch'
  | 'health'
  | 'migrate'
  | 'rollback'
  | 'cleanup';

export interface ConfigFieldOption {
  value: string;
  label: string;
}

export interface ConfigField {
  key: string;
  label: string;
  type: ConfigFieldType;
  required?: boolean;
  default?: unknown;
  placeholder?: string;
  help?: string;
  pattern?: string;
  min?: number;
  max?: number;
  options?: ConfigFieldOption[];
}

export interface PluginPermissions {
  network: string[];
  allowPrivateNetwork: boolean;
  hostApi: HostApiToken[];
  publicHttp: boolean;
}

export interface PluginUi {
  entry: string;
}

export interface PluginMenu {
  label: string;
  icon?: string;
  path?: string;
}

export interface PluginManifest {
  apiVersion: string;
  id: string;
  name: string;
  version: string;
  type: 'connector' | 'ai-adapter' | 'utility';
  entry: string;
  description: string;
  compatibility: { subdeck: string };
  permissions: PluginPermissions;
  ui?: PluginUi;
  menu?: PluginMenu;
  dataVersion: number;
  configSchema: ConfigField[];
  configReload: 'restart' | 'live';
}

export interface SourceSummary {
  sourceKind: 'git' | 'upload';
  repoUrl?: string;
  path?: string;
  ref?: string;
  refKind?: 'branch' | 'tag' | 'commit' | 'default';
  commit?: string;
  archiveSha256?: string;
  lockfileSha256?: string;
}

export interface LastErrorView {
  category: string;
  at: string;
  message: string;
}

export interface PluginSummaryView {
  id: string;
  name: string;
  displayName: string | null;
  version: string;
  type: string;
  description: string;
  menu: PluginMenu | null;
  permissions: PluginPermissions;
  enabled: boolean;
  status: RuntimeStatus;
  healthAt: string | null;
  lastError: LastErrorView | null;
  updateAvailable: boolean;
  updateTargetVersion?: string;
  needsConfig: boolean;
  sourceKind: 'git' | 'upload';
  autoUpdate: boolean;
  autoRestart: boolean;
  operation: OperationStage | null;
  previousVersion: string | null;
  hasUi: boolean;
  dataVersion: number;
  configReload: 'restart' | 'live';
  installedAt: string;
  updatedAt: string;
}

export interface PluginListStats {
  installed: number;
  running: number;
  stopped: number;
  updatable: number;
  error: number;
  needsConfig: number;
}

export interface PluginListResult {
  items: PluginSummaryView[];
  stats: PluginListStats;
}

export interface PluginDetailView extends PluginSummaryView {
  source: SourceSummary;
  currentVersion: string;
  previousVersion: string | null;
  uiEntry: string | null;
  permissionsFull: PluginPermissions;
  configFields: Array<{ key: string; label: string; type: string; required: boolean }>;
  configComplete: boolean;
  missingConfig: string[];
  dataBytes: number | null;
  logBytes: number | null;
  startedAt: string | null;
  uptimeSeconds: number | null;
  lockedVersion: boolean;
}

export interface HostSubscriptionProjection {
  id: string;
  name: string;
  displayName: string;
  remark: string;
  tag: string[];
  enabled: boolean;
  source: 'local' | 'remote';
  mergeSources: '' | 'localFirst' | 'remoteFirst';
  host: string;
  urlCount: number;
  processCount: number;
  noCache: boolean;
  noFlow: boolean;
  revision: string;
  updatedAt: string | null;
}

export interface HostSubscriptionCallOptions {
  timeoutMs?: number;
  deadline?: number;
  signal?: AbortSignal;
}

export interface HostSubscriptionsPort {
  list(options?: HostSubscriptionCallOptions): Promise<HostSubscriptionProjection[]>;
  get(id: unknown, options?: HostSubscriptionCallOptions): Promise<HostSubscriptionProjection>;
  create(
    input: unknown,
    options?: HostSubscriptionCallOptions,
  ): Promise<HostSubscriptionProjection>;
  update(
    id: unknown,
    input: unknown,
    expectedRevision: unknown,
    options?: HostSubscriptionCallOptions,
  ): Promise<HostSubscriptionProjection>;
  remove(
    id: unknown,
    expectedRevision: unknown,
    options?: HostSubscriptionCallOptions,
  ): Promise<{ deleted: true; id: string; warnings?: string[] }>;
  triggerSync(
    id: unknown,
    options?: HostSubscriptionCallOptions,
  ): Promise<{ ok: true; id: string; synced: true }>;
}
