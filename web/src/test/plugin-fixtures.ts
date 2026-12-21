import type {
  PluginHostDetail,
  PluginHostPreview,
  PluginHostSummary,
} from '@/lib/contracts/generated';

export function makeSummary(overrides: Partial<PluginHostSummary> = {}): PluginHostSummary {
  const id = overrides.id || 'demo-plugin';
  return {
    id,
    name: '演示插件',
    displayName: null,
    version: '1.0.0',
    type: 'utility',
    description: '演示描述',
    menu: null,
    permissions: { network: [], allowPrivateNetwork: false, hostApi: [], publicHttp: false },
    enabled: false,
    status: 'stopped',
    healthAt: null,
    lastError: null,
    updateAvailable: false,
    needsConfig: false,
    sourceKind: 'upload',
    autoUpdate: false,
    autoRestart: false,
    operation: null,
    previousVersion: null,
    hasUi: false,
    dataVersion: 1,
    configReload: 'restart',
    installedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  } as PluginHostSummary;
}

export function makeDetail(overrides: Partial<PluginHostDetail> = {}): PluginHostDetail {
  const base = makeSummary(overrides);
  return {
    ...base,
    source: {
      sourceKind: 'upload',
      archiveSha256: 'a'.repeat(64),
      ...(overrides.source || {}),
    },
    currentVersion: base.version,
    uiEntry: null,
    permissionsFull: base.permissions,
    configFields: [],
    configComplete: true,
    missingConfig: [],
    dataBytes: 1024,
    logBytes: 2048,
    startedAt: null,
    uptimeSeconds: null,
    lockedVersion: false,
    ...overrides,
  } as PluginHostDetail;
}

export function makePreview(overrides: Partial<PluginHostPreview> = {}): PluginHostPreview {
  return {
    sourceKind: 'git',
    action: 'install',
    id: 'demo-plugin',
    name: '演示插件',
    version: '1.0.0',
    type: 'utility',
    description: '预览描述',
    hasUi: false,
    configFields: [{ key: 'greeting', label: '问候语', type: 'string', required: true }],
    source: { sourceKind: 'git', path: 'plugins/demo-plugin', ref: 'main', commit: 'b'.repeat(40) },
    dataVersion: 1,
    manifest: {
      apiVersion: 'host.v1',
      id: 'demo-plugin',
      name: '演示插件',
      version: '1.0.0',
      type: 'utility',
      entry: 'index.mjs',
      description: '预览描述',
      compatibility: { subdeck: '>=4.0.0' },
      permissions: {
        network: [],
        allowPrivateNetwork: false,
        hostApi: ['log.write'],
        publicHttp: false,
      },
      dataVersion: 1,
      configSchema: [],
      configReload: 'restart',
    },
    compatibility: { constraint: '>=4.0.0', currentVersion: '4.24.0', compatible: true },
    permissions: {
      network: [],
      allowPrivateNetwork: false,
      hostApi: ['log.write'],
      publicHttp: false,
    },
    risk: {
      allowPrivateNetwork: false,
      wildcardNetwork: false,
      broadNetwork: false,
      risks: ['仅安装可信插件'],
    },
    permissionAdded: {
      networkAdded: [],
      hostApiAdded: [],
      allowPrivateNetworkAdded: false,
      publicHttpAdded: false,
      hasAdded: false,
    },
    dataVersionChange: null,
    needsMigrate: false,
    resolvedCommit: 'b'.repeat(40),
    archiveSha256: null,
    ...overrides,
  } as unknown as PluginHostPreview;
}
