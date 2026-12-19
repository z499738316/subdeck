/* L2 权限摘要、风险与差异比较（预览/详情/升级确认共用）。 */
import { parseNetworkRule } from './manifest.js';
import type { PluginPermissions } from './types.js';

export interface PermissionSummaryItem {
  key: string;
  label: string;
  detail?: string;
  warn?: boolean;
}

const HOST_API_LABELS: Readonly<Record<string, string>> = Object.freeze({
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

export interface PermissionRisk {
  allowPrivateNetwork: boolean;
  wildcardNetwork: boolean;
  broadNetwork: boolean;
  risks: string[];
}

export function networkIsWildcard(rule: string): boolean {
  const parsed = parseNetworkRule(rule);
  return Boolean(parsed.ok && parsed.wildcard);
}

export const PUBLIC_HTTP_SUMMARY = Object.freeze({
  key: 'publicHttp',
  label: '公共 HTTP 路由',
  detail: '允许通过 /plugin-http/<id>/* 对外提供 HTTP 接口，请确认插件自管鉴权',
  warn: true,
});

export const PUBLIC_HTTP_RISK =
  '包含公共 HTTP 路由权限，插件将对外暴露 /plugin-http/<id>/*，请确认插件自管认证与限流。';

export function permissionSummary(permissions: PluginPermissions): PermissionSummaryItem[] {
  const items: PermissionSummaryItem[] = [];
  if (permissions.publicHttp) items.push({ ...PUBLIC_HTTP_SUMMARY });
  if (permissions.network.length > 0) {
    items.push({
      key: 'network',
      label: '出站网络',
      detail: permissions.network.join(', '),
      warn: permissions.network.some((rule) => networkIsWildcard(rule)),
    });
  }
  if (permissions.allowPrivateNetwork) {
    items.push({ key: 'allowPrivateNetwork', label: '访问内网面板', warn: true });
  }
  const has = (token: string) => permissions.hostApi.includes(token as never);
  if (has('config.read')) items.push({ key: 'config.read', label: HOST_API_LABELS['config.read'] });
  if (has('storage.kv')) items.push({ key: 'storage.kv', label: HOST_API_LABELS['storage.kv'] });
  if (has('http.request')) {
    items.push({ key: 'http.request', label: HOST_API_LABELS['http.request'] });
  }
  addPairedPermissions(
    items,
    has,
    'subscriptions',
    '代理订阅读写（元数据）',
    '读取代理订阅',
    '写入代理订阅元数据',
  );
  if (has('subscriptions.content.write')) {
    items.push({
      key: 'subscriptions.content.write',
      label: HOST_API_LABELS['subscriptions.content.write'],
      detail: '可修改公开订阅输出，请确认插件可信',
      warn: true,
    });
  }
  addPairedPermissions(items, has, 'aggregates', '聚合读写', '读取聚合', '更新聚合');
  if (has('resources.read')) {
    items.push({ key: 'resources.read', label: HOST_API_LABELS['resources.read'] });
  }
  if (has('notifications.emit')) {
    items.push({ key: 'notifications.emit', label: HOST_API_LABELS['notifications.emit'] });
  }
  if (has('log.write')) items.push({ key: 'log.write', label: HOST_API_LABELS['log.write'] });
  return items;
}

function addPairedPermissions(
  items: PermissionSummaryItem[],
  has: (token: string) => boolean,
  base: string,
  bothLabel: string,
  readLabel: string,
  writeLabel: string,
): void {
  const read = has(`${base}.read`);
  const write = has(`${base}.write`);
  if (read && write) items.push({ key: `${base}.readwrite`, label: bothLabel });
  else if (read) items.push({ key: `${base}.read`, label: readLabel });
  else if (write) items.push({ key: `${base}.write`, label: writeLabel });
}

export function permissionRisk(permissions: PluginPermissions): PermissionRisk {
  const wildcardNetwork = permissions.network.some((rule) => networkIsWildcard(rule));
  const broadNetwork = permissions.network.includes('*');
  const risks: string[] = [
    '插件运行在 Subdeck 容器内的独立 Node 子进程，不创建新容器；仅安装可信来源插件。',
  ];
  if (permissions.allowPrivateNetwork) {
    risks.push('包含访问内网面板权限，请确认插件可信。');
  }
  if (wildcardNetwork) risks.push('出站网络使用通配域名，可访问范围较大。');
  if (permissions.publicHttp) risks.push(PUBLIC_HTTP_RISK);
  if (permissions.hostApi.includes('subscriptions.content.write')) {
    risks.push('包含写入代理订阅内容与来源权限，可修改公开订阅输出，请确认插件可信。');
  }
  return {
    allowPrivateNetwork: permissions.allowPrivateNetwork,
    wildcardNetwork,
    broadNetwork,
    risks,
  };
}

export interface PermissionDiff {
  networkAdded: string[];
  hostApiAdded: string[];
  allowPrivateNetworkAdded: boolean;
  publicHttpAdded: boolean;
  hasAdded: boolean;
}

export function diffPermissions(
  previous: PluginPermissions,
  next: PluginPermissions,
): PermissionDiff {
  const networkAdded = next.network.filter((item) => !previous.network.includes(item));
  const hostApiAdded = next.hostApi.filter((item) => !previous.hostApi.includes(item));
  const allowPrivateNetworkAdded = next.allowPrivateNetwork && !previous.allowPrivateNetwork;
  const publicHttpAdded = next.publicHttp === true && previous.publicHttp !== true;
  return {
    networkAdded,
    hostApiAdded,
    allowPrivateNetworkAdded,
    publicHttpAdded,
    hasAdded:
      networkAdded.length > 0 ||
      hostApiAdded.length > 0 ||
      allowPrivateNetworkAdded ||
      publicHttpAdded,
  };
}

/** host API 方法 → 所需权限 token（白名单，供 runner 与宿主二次校验）。 */
export const HOST_METHOD_PERMISSIONS: Readonly<Record<string, string>> = Object.freeze({
  'config.get': 'config.read',
  'storage.kv.get': 'storage.kv',
  'storage.kv.set': 'storage.kv',
  'storage.kv.delete': 'storage.kv',
  'storage.kv.list': 'storage.kv',
  'http.request': 'http.request',
  'http.stream': 'http.request',
  'subscriptions.list': 'subscriptions.read',
  'subscriptions.get': 'subscriptions.read',
  'subscriptions.create': 'subscriptions.write',
  'subscriptions.update': 'subscriptions.write',
  'subscriptions.delete': 'subscriptions.write',
  'subscriptions.triggerSync': 'subscriptions.write',
  'aggregates.list': 'aggregates.read',
  'aggregates.get': 'aggregates.read',
  'aggregates.update': 'aggregates.write',
  'resources.list': 'resources.read',
  'resources.get': 'resources.read',
  'notifications.emit': 'notifications.emit',
  'log.write': 'log.write',
});

export function methodAllowedByManifest(permissions: PluginPermissions, method: string): boolean {
  const required = HOST_METHOD_PERMISSIONS[method];
  if (!required) return false;
  if (method === 'subscriptions.update') {
    const hasWrite = permissions.hostApi.includes('subscriptions.write');
    const hasContent = permissions.hostApi.includes('subscriptions.content.write');
    return hasWrite || hasContent;
  }
  if (!permissions.hostApi.includes(required as never)) return false;
  if (method === 'http.request' || method === 'http.stream') return permissions.network.length > 0;
  return true;
}

export function permissionCategories(permissions: PluginPermissions): string[] {
  const categories: string[] = [];
  if (permissions.network.length > 0) categories.push('network');
  if (permissions.allowPrivateNetwork) categories.push('private_network');
  if (permissions.publicHttp) categories.push('public_http');
  for (const token of permissions.hostApi) categories.push(token);
  return categories;
}

export function permissionCount(permissions: PluginPermissions): number {
  return (
    (permissions.network.length > 0 ? 1 : 0) +
    (permissions.allowPrivateNetwork ? 1 : 0) +
    (permissions.publicHttp ? 1 : 0) +
    permissions.hostApi.length
  );
}

export function shortPermissionSummary(permissions: PluginPermissions): string[] {
  const labels: string[] = [];
  if (permissions.publicHttp) labels.push('公共路由');
  if (permissions.network.length > 0) labels.push('网络');
  if (permissions.allowPrivateNetwork) labels.push('内网');
  const has = (token: string) => permissions.hostApi.includes(token as never);
  if (has('config.read')) labels.push('配置');
  if (has('storage.kv')) labels.push('存储');
  if (has('http.request')) labels.push('出站');
  if (has('subscriptions.read') || has('subscriptions.write')) {
    labels.push(has('subscriptions.write') && !has('subscriptions.read') ? '订阅元数据' : '订阅');
  }
  if (has('subscriptions.content.write')) labels.push('订阅内容');
  if (has('aggregates.read') || has('aggregates.write')) labels.push('聚合');
  if (has('resources.read')) labels.push('资源');
  if (has('notifications.emit')) labels.push('通知');
  if (has('log.write')) labels.push('日志');
  return labels;
}
