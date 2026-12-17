/*
 * 3.0-B4 hosts 管理契约（纯常量；运行期 schema 与 OpenAPI/TS 生成共用）。
 * 响应只暴露白名单字段：不出现 token/cipher/hash/原始 last_sample_json。
 */

const NULLABLE_NUMBER = { type: ['number', 'null'] };
const NULLABLE_STRING = { type: ['string', 'null'] };
const NUMBER_SERIES = {
  type: 'array',
  items: { type: ['number', 'null'] },
};

export const B4_HOST_LAST = {
  type: ['object', 'null'],
  additionalProperties: false,
  required: [
    'cpuPct',
    'cpuCores',
    'memTotalBytes',
    'memUsedBytes',
    'diskTotalBytes',
    'diskUsedBytes',
    'netRxTotalBytes',
    'netTxTotalBytes',
    'load1',
    'load5',
    'load15',
    'uptimeSeconds',
    'os',
    'osVersion',
    'arch',
    'ip',
    'virt',
    'latencyMs',
    'packetLossPct',
  ],
  properties: {
    cpuPct: { type: 'number' },
    cpuCores: NULLABLE_NUMBER,
    memTotalBytes: { type: 'number' },
    memUsedBytes: { type: 'number' },
    diskTotalBytes: { type: 'number' },
    diskUsedBytes: { type: 'number' },
    netRxTotalBytes: { type: 'number' },
    netTxTotalBytes: { type: 'number' },
    load1: { type: 'number' },
    load5: { type: 'number' },
    load15: { type: 'number' },
    uptimeSeconds: { type: 'number' },
    os: { type: 'string' },
    osVersion: { type: 'string' },
    arch: { type: 'string' },
    ip: { type: 'string' },
    virt: NULLABLE_STRING,
    latencyMs: NULLABLE_NUMBER,
    packetLossPct: NULLABLE_NUMBER,
  },
};

export const B4_HOST_UPGRADE = {
  type: ['object', 'null'],
  additionalProperties: false,
  required: ['result', 'from', 'to', 'at', 'error'],
  properties: {
    result: { type: 'string', enum: ['success', 'failed'] },
    from: { type: 'string' },
    to: { type: 'string' },
    at: { type: 'string' },
    error: { type: 'string' },
  },
};

/*
 * alertLoadPerCore 的「最多 1 位小数」由后端 normalizeHostUpdate 做十进制判断；
 * 契约不用 JSON Schema multipleOf（Ajv 对 2.3 等二进制浮点会误判为非法）。
 */
export const B4_HOST_VIEW = {
  type: 'object',
  additionalProperties: false,
  required: [
    'id',
    'name',
    'group',
    'status',
    'tokenHint',
    'expiresAt',
    'tags',
    'lastSeenAt',
    'lastRotatedAt',
    'agentVersion',
    'autoUpdate',
    'alertEnabled',
    'alertCpuPct',
    'alertMemoryPct',
    'alertDiskPct',
    'alertLoadPerCore',
    'alertDurationMinutes',
    'lastUpgrade',
    'rateUp',
    'rateDown',
    'last',
    'series',
  ],
  properties: {
    id: { type: 'integer' },
    name: { type: 'string' },
    group: { type: 'string' },
    status: { type: 'string', enum: ['online', 'offline', 'pending'] },
    tokenHint: { type: 'string' },
    expiresAt: NULLABLE_STRING,
    tags: { type: 'array', items: { type: 'string' } },
    lastSeenAt: NULLABLE_STRING,
    lastRotatedAt: NULLABLE_STRING,
    agentVersion: { type: 'string' },
    autoUpdate: { type: 'boolean' },
    alertEnabled: { type: 'boolean' },
    alertCpuPct: { type: 'integer', minimum: 1, maximum: 100 },
    alertMemoryPct: { type: 'integer', minimum: 1, maximum: 100 },
    alertDiskPct: { type: 'integer', minimum: 1, maximum: 100 },
    alertLoadPerCore: { type: 'number', minimum: 0.1, maximum: 100 },
    alertDurationMinutes: { type: 'integer', minimum: 1, maximum: 60 },
    lastUpgrade: B4_HOST_UPGRADE,
    rateUp: NULLABLE_NUMBER,
    rateDown: NULLABLE_NUMBER,
    last: B4_HOST_LAST,
    series: {
      type: 'object',
      additionalProperties: false,
      required: ['down', 'up'],
      properties: { down: NUMBER_SERIES, up: NUMBER_SERIES },
    },
  },
};

export const B4_HOST_SUMMARY = {
  type: 'object',
  additionalProperties: false,
  required: ['total', 'online', 'offline', 'pending', 'avgCpu', 'avgMemory', 'netUp', 'netDown'],
  properties: {
    total: { type: 'integer' },
    online: { type: 'integer' },
    offline: { type: 'integer' },
    pending: { type: 'integer' },
    avgCpu: NULLABLE_NUMBER,
    avgMemory: NULLABLE_NUMBER,
    netUp: NULLABLE_NUMBER,
    netDown: NULLABLE_NUMBER,
  },
};

export const B4_HOST_LIST_RESPONSE = {
  type: 'object',
  additionalProperties: false,
  required: ['data', 'pagination', 'meta'],
  properties: {
    data: { type: 'array', items: { $ref: '#/components/schemas/B4HostView' } },
    pagination: { $ref: '#/components/schemas/Pagination' },
    meta: {
      type: 'object',
      additionalProperties: false,
      required: ['summary', 'agentLatestVersion'],
      properties: {
        summary: { $ref: '#/components/schemas/B4HostSummary' },
        agentLatestVersion: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        groups: { type: 'array', items: { type: 'string' } },
      },
    },
  },
};

export const B4_HOST_RESPONSE = {
  type: 'object',
  additionalProperties: false,
  required: ['data'],
  properties: { data: { $ref: '#/components/schemas/B4HostView' } },
};

export const B4_HOST_CREATE = {
  type: 'object',
  additionalProperties: false,
  required: ['name'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 32 },
    group: { type: 'string', maxLength: 20 },
    expiresAt: { type: ['string', 'null'], maxLength: 10 },
    tags: { type: 'array', maxItems: 3, items: { type: 'string', minLength: 1, maxLength: 16 } },
  },
};

export const B4_HOST_UPDATE = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 32 },
    group: { type: 'string', maxLength: 20 },
    expiresAt: { type: ['string', 'null'], maxLength: 10 },
    tags: { type: 'array', maxItems: 3, items: { type: 'string', minLength: 1, maxLength: 16 } },
    autoUpdate: { type: 'boolean' },
    alertEnabled: { type: 'boolean' },
    alertCpuPct: { type: 'integer', minimum: 1, maximum: 100 },
    alertMemoryPct: { type: 'integer', minimum: 1, maximum: 100 },
    alertDiskPct: { type: 'integer', minimum: 1, maximum: 100 },
    alertLoadPerCore: { type: 'number', minimum: 0.1, maximum: 100 },
    alertDurationMinutes: { type: 'integer', minimum: 1, maximum: 60 },
  },
};

export const B4_HOST_DELETE_QUERY = {
  type: 'object',
  additionalProperties: false,
  required: ['confirmName'],
  properties: { confirmName: { type: 'string', maxLength: 32 } },
};

export const B4_HOST_ROTATE_RESPONSE = {
  type: 'object',
  additionalProperties: false,
  required: ['data'],
  properties: {
    data: {
      type: 'object',
      additionalProperties: false,
      required: ['lastRotatedAt'],
      properties: { lastRotatedAt: { type: 'string' } },
    },
  },
};

export const B4_HOST_TOKEN_REVEAL_RESPONSE = {
  type: 'object',
  additionalProperties: false,
  required: ['data'],
  properties: {
    data: {
      type: 'object',
      additionalProperties: false,
      required: ['token'],
      properties: { token: { type: 'string' } },
    },
  },
};

export const B4_HOST_INSTALL_COMMAND_REQUEST = {
  type: 'object',
  additionalProperties: false,
  required: ['base'],
  properties: { base: { type: 'string', minLength: 1, maxLength: 255 } },
};

export const B4_HOST_INSTALL_COMMAND_RESPONSE = {
  type: 'object',
  additionalProperties: false,
  required: ['data'],
  properties: {
    data: {
      type: 'object',
      additionalProperties: false,
      required: ['root', 'sudo', 'uninstall', 'version'],
      properties: {
        root: { type: 'string' },
        sudo: { type: 'string' },
        uninstall: { type: 'string' },
        version: { type: 'string' },
      },
    },
  },
};

export const B4_HOST_INSTALL_LINK_RESPONSE = {
  type: 'object',
  additionalProperties: false,
  required: ['data'],
  properties: {
    data: {
      type: 'object',
      additionalProperties: false,
      required: ['url', 'expiresAt', 'compat', 'root', 'sudo', 'version'],
      properties: {
        url: { type: 'string' },
        expiresAt: { type: 'string' },
        compat: { type: 'string' },
        root: { type: 'string' },
        sudo: { type: 'string' },
        version: { type: 'string' },
      },
    },
  },
};

export const B4_ID_PARAMS = {
  type: 'object',
  additionalProperties: false,
  required: ['id'],
  properties: { id: { type: 'string', pattern: '^[1-9][0-9]{0,11}$' } },
};

export const B4_HOST_PAGINATION_QUERY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    page: { type: 'integer', minimum: 1, maximum: 1_000_000 },
    pageSize: { type: 'integer', minimum: 1, maximum: 200 },
  },
};

export const B4_HOST_LIST_QUERY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    page: { type: 'integer', minimum: 1, maximum: 1_000_000 },
    pageSize: { type: 'integer', minimum: 1, maximum: 200 },
    q: { type: 'string', maxLength: 100 },
    group: { type: 'string', maxLength: 20 },
    status: { type: 'string', enum: ['online', 'offline', 'pending'] },
    tag: { type: 'string', minLength: 1, maxLength: 16 },
    expiry: { type: 'string', enum: ['all', 'expired', 'within7d', 'unset'] },
    sort: { type: 'string', enum: ['name', 'cpu', 'memory', 'lastReport'] },
  },
};

export const B4_METRICS_QUERY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    range: { type: 'string', enum: ['1h', '24h', '7d', '30d'] },
    step: { type: 'integer', minimum: 30, maximum: 86400 },
  },
};

export const B4_METRICS_RESPONSE = {
  type: 'object',
  additionalProperties: false,
  required: ['data'],
  properties: {
    data: {
      type: 'object',
      additionalProperties: false,
      required: ['enabled', 'range', 'step', 'latencyOffsetSeconds', 'series'],
      properties: {
        enabled: { type: 'boolean' },
        range: { type: 'string', enum: ['1h', '24h', '7d', '30d'] },
        step: { type: 'integer' },
        latencyOffsetSeconds: { type: 'integer' },
        series: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['metric', 'points'],
            properties: {
              metric: { type: 'string' },
              points: {
                type: 'array',
                items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
              },
            },
          },
        },
      },
    },
  },
};

export const SCHEMAS = {
  B4HostView: B4_HOST_VIEW,
  B4HostSummary: B4_HOST_SUMMARY,
  B4HostListResponse: B4_HOST_LIST_RESPONSE,
  B4HostResponse: B4_HOST_RESPONSE,
  B4HostCreate: B4_HOST_CREATE,
  B4HostUpdate: B4_HOST_UPDATE,
  B4HostDeleteQuery: B4_HOST_DELETE_QUERY,
  B4HostRotateResponse: B4_HOST_ROTATE_RESPONSE,
  B4HostTokenRevealResponse: B4_HOST_TOKEN_REVEAL_RESPONSE,
  B4HostInstallCommandRequest: B4_HOST_INSTALL_COMMAND_REQUEST,
  B4HostInstallCommandResponse: B4_HOST_INSTALL_COMMAND_RESPONSE,
  B4HostInstallLinkResponse: B4_HOST_INSTALL_LINK_RESPONSE,
  B4IdParams: B4_ID_PARAMS,
  B4PaginationQuery: B4_HOST_PAGINATION_QUERY,
  B4HostListQuery: B4_HOST_LIST_QUERY,
  B4MetricsQuery: B4_METRICS_QUERY,
  B4MetricsResponse: B4_METRICS_RESPONSE,
};
