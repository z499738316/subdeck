/* L2 插件宿主契约请求/响应 schema（除 preview/check-updates）。 */
import {
  CONFIG_RELOAD,
  PLUGIN_HOST_CONFIG_FIELD,
  PLUGIN_HOST_ERROR,
  arr,
  bool,
  obj,
  str,
} from './plugin-host-schema-core.js';
import type { Schema } from './plugin-host-schema-core.js';

export const PLUGIN_HOST_CONFIG_RESPONSE = obj(
  {
    data: obj(
      {
        schema: arr(PLUGIN_HOST_CONFIG_FIELD, { maxItems: 50 }),
        values: { type: 'object', additionalProperties: true },
        secrets: {
          type: 'object',
          additionalProperties: obj({ isSet: bool() }, ['isSet']),
        },
        configReload: str({ enum: CONFIG_RELOAD }),
        restartError: PLUGIN_HOST_ERROR,
      },
      ['schema', 'values', 'secrets', 'configReload'],
    ),
  },
  ['data'],
);

export const PLUGIN_HOST_TOKEN_RESPONSE = obj(
  { data: obj({ token: str(), expiresAt: str() }, ['token', 'expiresAt']) },
  ['data'],
);

export const PLUGIN_HOST_LOG_ENTRY = obj(
  {
    time: str(),
    level: str({ enum: ['debug', 'info', 'warn', 'error'] }),
    source: str({ enum: ['stdout', 'stderr', 'log.write'] }),
    message: str(),
  },
  ['time', 'level', 'source', 'message'],
);

export const PLUGIN_HOST_LOGS_RESPONSE = obj(
  { data: obj({ items: arr(PLUGIN_HOST_LOG_ENTRY) }, ['items']) },
  ['data'],
);

export const PLUGIN_HOST_ID_PARAMS = obj(
  { id: str({ pattern: '^[a-z][a-z0-9-]{0,38}[a-z0-9]$', minLength: 2, maxLength: 40 }) },
  ['id'],
);

export const PLUGIN_HOST_GIT_SOURCE = obj(
  {
    sourceKind: str({ enum: ['git'] }),
    repoUrl: str({ minLength: 1, maxLength: 300 }),
    path: str({ maxLength: 200 }),
    ref: str({ maxLength: 100 }),
  },
  ['sourceKind', 'repoUrl'],
);

export const PLUGIN_HOST_PREVIEW_REQUEST = PLUGIN_HOST_GIT_SOURCE;

export const PLUGIN_HOST_INSTALL_REQUEST = obj(
  {
    ...(PLUGIN_HOST_GIT_SOURCE.properties as Schema),
    expectedCommit: str({ pattern: '^[0-9a-f]{40}$' }),
    expectedSha256: str({ pattern: '^[0-9a-f]{64}$' }),
    acknowledgeRisk: bool(),
  },
  ['sourceKind', 'acknowledgeRisk'],
);

export const PLUGIN_HOST_UPGRADE_REQUEST = obj(
  {
    ...(PLUGIN_HOST_GIT_SOURCE.properties as Schema),
    expectedCommit: str({ pattern: '^[0-9a-f]{40}$' }),
    expectedSha256: str({ pattern: '^[0-9a-f]{64}$' }),
    acknowledgeRisk: bool(),
    acknowledgePermissions: bool(),
    preUpgradeBackup: bool(),
  },
  ['acknowledgeRisk'],
);

export const PLUGIN_HOST_ROLLBACK_REQUEST = obj(
  { acknowledgeRisk: bool(), acknowledgeDataLoss: bool() },
  [],
);

export const PLUGIN_HOST_SETTINGS_REQUEST = obj({ autoUpdate: bool(), autoRestart: bool() }, []);

/** 显示名请求（01 §2.1）：null 或去空白空串 = 清空恢复默认；服务端按码点校验 1–60。 */
export const PLUGIN_HOST_DISPLAY_NAME_REQUEST = obj(
  { displayName: { type: ['string', 'null'], minLength: 0, maxLength: 120 } },
  ['displayName'],
);

export const PLUGIN_HOST_CONFIG_REQUEST = obj(
  {
    values: { type: 'object', additionalProperties: true },
    restart: bool(),
  },
  ['values'],
);

export const PLUGIN_HOST_CHECK_UPDATES_REQUEST = obj({ autoApply: bool() }, []);

export const PLUGIN_HOST_LOGS_QUERY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    level: { type: 'string', enum: ['debug', 'info', 'warn', 'error'] },
    limit: { type: 'integer', minimum: 1, maximum: 1000 },
    before: { type: 'string', maxLength: 64 },
  },
};
