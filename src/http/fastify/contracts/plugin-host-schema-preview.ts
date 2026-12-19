/* L2 插件宿主契约 preview / check-updates schema。 */
import {
  CONFIG_FIELD_SUMMARY,
  CONFIG_RELOAD,
  PLUGIN_HOST_ERROR,
  PLUGIN_HOST_MANIFEST,
  PLUGIN_HOST_PERMISSIONS,
  PLUGIN_HOST_SOURCE,
  PLUGIN_TYPES,
  SOURCE_KINDS,
  arr,
  bool,
  int,
  nullable,
  obj,
  str,
} from './plugin-host-schema-core.js';

const PERMISSION_SUMMARY_ITEM = obj({ key: str(), label: str(), detail: str(), warn: bool() }, [
  'key',
  'label',
]);
const PERMISSION_RISK = obj(
  { allowPrivateNetwork: bool(), wildcardNetwork: bool(), broadNetwork: bool(), risks: arr(str()) },
  ['allowPrivateNetwork', 'wildcardNetwork', 'broadNetwork', 'risks'],
);
const PERMISSION_ADDED = obj(
  {
    networkAdded: arr(str()),
    hostApiAdded: arr(str()),
    allowPrivateNetworkAdded: bool(),
    publicHttpAdded: bool(),
    hasAdded: bool(),
  },
  ['networkAdded', 'hostApiAdded', 'allowPrivateNetworkAdded', 'publicHttpAdded', 'hasAdded'],
);
const DATA_VERSION_CHANGE = nullable(
  obj({ from: int({ minimum: 1 }), to: int({ minimum: 1 }), needsMigrate: bool() }, [
    'from',
    'to',
    'needsMigrate',
  ]),
);
const EXISTING_BRIEF = nullable(
  obj({ id: str(), name: str(), version: str(), dataVersion: int({ minimum: 1 }) }, [
    'id',
    'name',
    'version',
    'dataVersion',
  ]),
);

export const PLUGIN_HOST_PREVIEW = obj(
  {
    sourceKind: str({ enum: SOURCE_KINDS }),
    action: str({ enum: ['install', 'upgrade', 'error'] }),
    error: PLUGIN_HOST_ERROR,
    manifest: PLUGIN_HOST_MANIFEST,
    compatibility: obj({ constraint: str(), currentVersion: str(), ok: bool() }, [
      'constraint',
      'currentVersion',
      'ok',
    ]),
    source: PLUGIN_HOST_SOURCE,
    resolvedCommit: nullable(str()),
    archiveSha256: nullable(str()),
    lockfileSha256: nullable(str()),
    permissions: PLUGIN_HOST_PERMISSIONS,
    permissionSummary: arr(PERMISSION_SUMMARY_ITEM),
    permissionCategories: arr(str()),
    permissionCount: int({ minimum: 0 }),
    risk: PERMISSION_RISK,
    configFields: arr(CONFIG_FIELD_SUMMARY),
    configReload: str({ enum: CONFIG_RELOAD }),
    dataVersion: int({ minimum: 1 }),
    existing: EXISTING_BRIEF,
    permissionAdded: PERMISSION_ADDED,
    dataVersionChange: DATA_VERSION_CHANGE,
    needsMigrate: bool(),
    needsConfig: bool(),
    description: str(),
    name: str(),
    type: str({ enum: PLUGIN_TYPES }),
  },
  [
    'sourceKind',
    'action',
    'manifest',
    'compatibility',
    'source',
    'resolvedCommit',
    'archiveSha256',
    'lockfileSha256',
    'permissions',
    'permissionSummary',
    'permissionCategories',
    'permissionCount',
    'risk',
    'configFields',
    'configReload',
    'dataVersion',
    'existing',
    'permissionAdded',
    'dataVersionChange',
    'needsMigrate',
    'needsConfig',
    'description',
    'name',
    'type',
  ],
);

export const PLUGIN_HOST_PREVIEW_RESPONSE = obj({ data: PLUGIN_HOST_PREVIEW }, ['data']);

const CHECK_RESULT = obj(
  {
    pluginId: str(),
    sourceKind: str({ enum: SOURCE_KINDS }),
    updateAvailable: bool(),
    currentVersion: str(),
    targetVersion: str(),
    targetCommit: str(),
    targetRef: str(),
    permissionAdded: PERMISSION_ADDED,
    dataVersionChange: DATA_VERSION_CHANGE,
    needsMigrate: bool(),
    checkedAt: str(),
    reason: str(),
    error: PLUGIN_HOST_ERROR,
    rolledBack: bool(),
    autoApplied: bool(),
  },
  ['pluginId', 'sourceKind', 'updateAvailable', 'currentVersion', 'checkedAt'],
);

export const PLUGIN_HOST_CHECK_UPDATES_RESPONSE = obj(
  { data: obj({ results: arr(CHECK_RESULT), checkedAt: str() }, ['results', 'checkedAt']) },
  ['data'],
);
