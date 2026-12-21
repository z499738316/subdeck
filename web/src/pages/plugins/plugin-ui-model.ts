import type {
  PluginHostConfigField,
  PluginHostDetail,
  PluginHostPreview,
  PluginHostSummary,
} from '@/lib/contracts/generated';

export const PLUGIN_TYPE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  connector: '连接器',
  'ai-adapter': 'AI 适配器',
  utility: '工具',
});

export const PLUGIN_STATUS_LABELS: Readonly<Record<string, string>> = Object.freeze({
  running: '运行中',
  stopped: '已停止',
  starting: '启动中',
  stopping: '停止中',
  updating: '更新中',
  error: '异常',
});

export type PluginStatusTone = 'success' | 'neutral' | 'info' | 'danger';

export function statusTone(status: string): PluginStatusTone {
  if (status === 'running') return 'success';
  if (status === 'error') return 'danger';
  if (status === 'stopped') return 'neutral';
  return 'info';
}

export function statusLabel(status: string): string {
  return PLUGIN_STATUS_LABELS[status] || '已停止';
}

export function typeLabel(type: string): string {
  return PLUGIN_TYPE_LABELS[type] || type;
}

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
  confirmation_required: '需要确认',
  data_loss_confirmation: '需要确认数据丢失风险',
  validation_failed: '请求参数校验未通过',
  invalid_params: '参数不合法',
});

export function errorLabel(code: string): string {
  return ERROR_LABELS[code] || '操作失败';
}

export const STAGE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  download: '下载',
  verify: '校验',
  dependencies: '依赖安装',
  start: '启动',
  stop_old: '停止旧版本',
  switch: '切换版本',
  health: '健康检查',
  migrate: '数据迁移',
  rollback: '回滚',
  cleanup: '清理',
});

export function stageLabel(stage: string | null | undefined): string {
  if (!stage) return '处理中';
  return STAGE_LABELS[stage] || '处理中';
}

export const HOST_API_LABELS: Readonly<Record<string, string>> = Object.freeze({
  'config.read': '读取配置',
  'storage.kv': '读写存储',
  'http.request': '出站请求',
  'subscriptions.read': '读取代理订阅',
  'subscriptions.write': '写入代理订阅元数据',
  'subscriptions.content.write': '写入代理订阅内容与来源',
  'aggregates.read': '读取聚合',
  'aggregates.write': '更新聚合',
  'resources.read': '资源只读',
  'notifications.emit': '发送通知',
  'log.write': '写日志',
});

export const PUBLIC_HTTP_SUMMARY = Object.freeze({
  key: 'publicHttp',
  label: '公共 HTTP 路由',
  shortLabel: '公共路由',
  detail: '允许通过 /plugin-http/<id>/* 对外提供 HTTP 接口，请确认插件自管鉴权',
  warn: true,
});

export const PUBLIC_HTTP_RISK_TEXT =
  '包含公共 HTTP 路由权限，插件将对外暴露 /plugin-http/<id>/*，请确认插件自管认证与限流。';

export interface PermissionView {
  key: string;
  label: string;
  shortLabel: string;
  detail?: string;
  warn?: boolean;
}

type Permissions = PluginHostSummary['permissions'];

export function permissionViews(permissions: Permissions): PermissionView[] {
  const out: PermissionView[] = [];
  if (permissions.publicHttp) out.push({ ...PUBLIC_HTTP_SUMMARY });
  if (permissions.network.length) {
    out.push({
      key: 'network',
      label: '出站网络',
      shortLabel: '网络',
      detail: permissions.network.join(', '),
      warn: permissions.network.some((rule) => rule === '*' || rule.startsWith('*.')),
    });
  }
  if (permissions.allowPrivateNetwork) {
    out.push({ key: 'allowPrivateNetwork', label: '访问内网面板', shortLabel: '内网', warn: true });
  }
  const has = (token: string) => (permissions.hostApi as string[]).includes(token);
  if (has('config.read')) out.push({ key: 'config.read', label: '读取配置', shortLabel: '配置' });
  if (has('storage.kv')) out.push({ key: 'storage.kv', label: '读写存储', shortLabel: '存储' });
  if (has('http.request')) out.push({ key: 'http.request', label: '出站请求', shortLabel: '出站' });
  if (has('subscriptions.read') && has('subscriptions.write')) {
    out.push({
      key: 'subscriptions',
      label: '代理订阅读写（元数据）',
      shortLabel: '订阅',
    });
  } else if (has('subscriptions.read')) {
    out.push({ key: 'subscriptions.read', label: '读取代理订阅', shortLabel: '订阅' });
  } else if (has('subscriptions.write')) {
    out.push({
      key: 'subscriptions.write',
      label: '写入代理订阅元数据',
      shortLabel: '订阅元数据',
    });
  }
  if (has('subscriptions.content.write')) {
    out.push({
      key: 'subscriptions.content.write',
      label: '写入代理订阅内容与来源',
      shortLabel: '订阅内容',
      detail: '可修改公开订阅输出，请确认插件可信',
      warn: true,
    });
  }
  if (has('aggregates.read') && has('aggregates.write')) {
    out.push({ key: 'aggregates', label: '聚合读写', shortLabel: '聚合' });
  } else if (has('aggregates.read')) {
    out.push({ key: 'aggregates.read', label: '读取聚合', shortLabel: '聚合' });
  } else if (has('aggregates.write')) {
    out.push({ key: 'aggregates.write', label: '更新聚合', shortLabel: '聚合' });
  }
  if (has('resources.read'))
    out.push({ key: 'resources.read', label: '资源只读', shortLabel: '资源' });
  if (has('notifications.emit')) {
    out.push({ key: 'notifications.emit', label: '发送通知', shortLabel: '通知' });
  }
  if (has('log.write')) out.push({ key: 'log.write', label: '写日志', shortLabel: '日志' });
  return out;
}

export function shortPermissionSummary(permissions: Permissions): string {
  const views = permissionViews(permissions);
  if (!views.length) return '无';
  const head = views
    .slice(0, 2)
    .map((item) => item.shortLabel)
    .join(' · ');
  return views.length > 2 ? `${head} +${views.length - 2}` : head;
}

export function fullPermissionSummary(permissions: Permissions): string {
  const views = permissionViews(permissions);
  return views.length ? views.map((item) => item.label).join('、') : '无';
}

export function filterPlugins(
  items: PluginHostSummary[],
  status: string,
  query: string,
): PluginHostSummary[] {
  const keyword = query.trim().toLowerCase();
  return items.filter((item) => {
    if (status === 'running' && item.status !== 'running') return false;
    if (status === 'stopped' && item.status !== 'stopped') return false;
    if (status === 'updatable' && !item.updateAvailable) return false;
    if (status === 'error' && item.status !== 'error') return false;
    if (status !== 'all' && ['starting', 'stopping', 'updating'].includes(item.status))
      return false;
    if (!keyword) return true;
    return (
      (item.displayName || '').toLowerCase().includes(keyword) ||
      item.name.toLowerCase().includes(keyword) ||
      (item.description || '').toLowerCase().includes(keyword)
    );
  });
}

export function pluginCounts(items: PluginHostSummary[]) {
  return {
    all: items.length,
    running: items.filter((item) => item.status === 'running').length,
    stopped: items.filter((item) => item.status === 'stopped').length,
    updatable: items.filter((item) => item.updateAvailable).length,
    error: items.filter((item) => item.status === 'error').length,
  };
}

export function needsConfigFieldLabels(fields: PluginHostConfigField[]): string[] {
  return fields.filter((field) => field.required).map((field) => field.label);
}

export function previewCompatibilityText(preview: PluginHostPreview): string {
  const constraint = preview.compatibility.constraint;
  return constraint.includes(String(preview.compatibility.currentVersion))
    ? '兼容当前 Subdeck'
    : `兼容 Subdeck ${constraint}`;
}

export function detailSourceText(detail: PluginHostDetail): string {
  const source = detail.source;
  if (source.sourceKind === 'upload') {
    return `包 SHA-256 ${source.archiveSha256 || '—'}`;
  }
  const path = source.path || '/';
  const ref = source.ref || '默认分支';
  return `路径 ${path} @ ${ref} · commit ${source.commit || '—'}`;
}

export function iframeTheme(): 'dark' | 'light' {
  if (typeof document === 'undefined') return 'light';
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}
