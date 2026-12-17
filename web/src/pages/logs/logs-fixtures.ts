const CREATED_AT = '2026-11-11T08:30:00.000Z';

export function makeAccessLog(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 101,
    createdAt: CREATED_AT,
    kind: 'subscription',
    targetType: 'resource',
    targetId: 1,
    targetName: '主订阅',
    slug: 'main',
    variant: 'clash',
    method: 'GET',
    path: '/sub/main',
    status: 200,
    bytes: 4096,
    durationMs: 32,
    ip: '192.0.2.20',
    userAgent: 'Clash/1.18',
    model: '',
    upstreamModel: '',
    inputTokens: 0,
    outputTokens: 0,
    isStream: false,
    firstByteMs: 0,
    channelName: '',
    accessKeyMask: '',
    detail: {},
    ...overrides,
  };
}

export function makeAiAccessLog(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return makeAccessLog({
    id: 102,
    kind: 'ai',
    targetType: 'ai_model',
    targetName: 'AI 聚合',
    slug: '',
    model: 'gpt-4o-mini',
    upstreamModel: 'gpt-4o-mini-2024',
    inputTokens: 120,
    outputTokens: 80,
    isStream: true,
    firstByteMs: 240,
    channelName: '主渠道',
    detail: {
      request_type: 'chat',
      protocol: 'openai',
      request_id: 'req-1',
      mode: 'primary_backup',
      client_model: 'gpt-4o-mini',
      target_type: 'chat',
      upstream_resource: '主渠道',
      resource_slug: 'main-channel',
      resource_id: 3,
      candidate_index: 2,
      upstream_attempts: 2,
      upstream_key_id: 12,
      upstream_key_name: '主密钥',
      authorization: 'Bearer sk-should-never-render',
      apiKey: 'sk-should-never-render',
      note: '示例明细',
    },
    ...overrides,
  });
}

export function makeAccessPage(
  options: {
    items?: Record<string, unknown>[];
    total?: number;
    page?: number;
    pageSize?: number;
    totalPages?: number;
  } = {},
): Record<string, unknown> {
  const items = options.items ?? [makeAccessLog()];
  const total = options.total ?? items.length;
  const pageSize = options.pageSize ?? 50;
  const page = options.page ?? 1;
  const totalPages = options.totalPages ?? Math.max(1, Math.ceil(total / pageSize));
  return {
    data: items,
    pagination: { page, pageSize, total, totalPages, hasMore: page < totalPages },
  };
}

function makeAuditDetail(): Record<string, unknown> {
  return {
    v: 1,
    summary: '更新通知渠道',
    changes: [
      {
        field: 'apiKey',
        label: 'API 密钥',
        type: 'secret',
        secret: true,
        change: 'updated',
        from: 'sk-plain-old',
        to: 'sk-plain-new',
      },
      {
        field: 'name',
        label: '名称',
        type: 'string',
        change: 'updated',
        from: '旧渠道',
        to: '新渠道',
      },
      {
        field: 'events',
        type: 'members',
        change: 'updated',
        from: 2,
        to: 3,
        added: ['resource.update'],
        removed: [],
      },
    ],
    content: {
      bytes: 1024,
      bytesDelta: 128,
      versionNo: 3,
      previousVersionNo: 2,
      hash: 'abcdef1234567890',
      sourceHost: 'source.example.com',
      changedFields: ['name', 'apiKey'],
      added: 0,
      removed: 0,
      modified: 2,
      truncated: false,
    },
    snapshot: false,
    truncated: false,
    omitted: 0,
  };
}

export function makeAuditLog(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 201,
    createdAt: CREATED_AT,
    action: 'notification.update',
    targetType: 'notification_channel',
    targetId: 3,
    targetName: '开发通知群',
    username: 'admin',
    ip: '192.0.2.30',
    userAgent: 'Mozilla/5.0',
    detail: makeAuditDetail(),
    ...overrides,
  };
}

export function makeAuditPage(
  options: {
    items?: Record<string, unknown>[];
    total?: number;
    page?: number;
    pageSize?: number;
    totalPages?: number;
  } = {},
): Record<string, unknown> {
  const items = options.items ?? [makeAuditLog()];
  const total = options.total ?? items.length;
  const pageSize = options.pageSize ?? 50;
  const page = options.page ?? 1;
  const totalPages = options.totalPages ?? Math.max(1, Math.ceil(total / pageSize));
  return {
    data: items,
    pagination: { page, pageSize, total, totalPages, hasMore: page < totalPages },
  };
}

function makeDelivery(index: number): Record<string, unknown> {
  return {
    id: index,
    createdAt: CREATED_AT,
    eventType: 'resource.update',
    eventLabel: `事件 ${index}`,
    objectName: `对象 ${index}`,
    channelId: 1,
    channelName: '主渠道',
    result: index % 3 === 0 ? 'failed' : 'success',
    reason: index % 3 === 0 ? '连接超时' : '',
    attempts: 1,
    durationMs: 120,
  };
}

export function makeDeliveries(count: number): Record<string, unknown>[] {
  return Array.from({ length: count }, (_, index) => makeDelivery(index + 1));
}

/** 通知投递分页响应：按 page/pageSize 从全量夹具切页。 */
export function makeDeliveriesPage(
  count: number,
  page = 1,
  pageSize = 20,
): Record<string, unknown> {
  const items = makeDeliveries(count);
  const start = (page - 1) * pageSize;
  const slice = items.slice(start, start + pageSize);
  const totalPages = Math.max(1, Math.ceil(count / pageSize));
  return {
    data: slice,
    pagination: {
      page,
      pageSize,
      total: count,
      totalPages,
      hasMore: page < totalPages,
    },
    meta: { retentionDays: 30 },
  };
}

export function makeSettingsResponse(days = '90'): Record<string, unknown> {
  return {
    data: {
      settings: { logRetentionDays: days },
      publicBase: {
        baseUrl: 'https://subdeck.example.com',
        urlSource: 'configured',
        publicUrlAvailable: true,
        warning: null,
        configuredInvalid: false,
      },
    },
  };
}

export function makeAiKeyUsageRow(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    aggregateId: 1,
    aggregateName: '主聚合',
    keyId: 7,
    keyName: '手机',
    keyMask: '****abcd',
    keyStatus: 'enabled',
    requests: 10,
    billableRequests: 8,
    failures: 1,
    inputTokens: 1200,
    outputTokens: 500,
    cacheReadTokens: 300,
    cacheWriteTokens: 100,
    characters: 0,
    audioSeconds: 0,
    images: 0,
    videoSeconds: 0,
    estimatedRequests: 0,
    cost: 0.02,
    costUnknown: 0,
    costStatus: 'known',
    ...overrides,
  };
}

export function makeAiKeyUsage(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const items = Array.isArray(overrides.data)
    ? (overrides.data as Record<string, unknown>[])
    : [makeAiKeyUsageRow()];
  const totalRequests = items.reduce((sum, item) => sum + (Number(item.requests) || 0), 0);
  const unattributedRequests = items
    .filter((item) => item.keyStatus === 'unattributed')
    .reduce((sum, item) => sum + (Number(item.requests) || 0), 0);
  return {
    data: items,
    pagination: { page: 1, pageSize: 20, total: items.length, totalPages: 1, hasMore: false },
    meta: {
      range: '24h',
      since: '2026-11-11T00:00:00.000Z',
      totalRequests,
      attributedRequests: totalRequests - unattributedRequests,
      unattributedRequests,
    },
    ...overrides,
  };
}

export function makeAiUsage(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    data: [
      {
        scopeId: 0,
        name: '全部渠道',
        period: 'day',
        enabled: true,
        active: true,
        hardAction: 'block',
        softPercent: 80,
        limits: { tokens: 1000000, cost: 5 },
        tokenBudgetApplicable: true,
        tokensIn: 400,
        tokensOut: 200,
        tokens: 600,
        requests: 5,
        billableRequests: 4,
        characters: 0,
        audioSeconds: 0,
        images: 0,
        videoSeconds: 0,
        estimatedRequests: 0,
        cost: 0.01,
        costUnknown: 0,
        percent: 60,
        status: 'ok',
        lastAlertAt: '',
        prediction: {
          status: 'ok',
          percent: 62.5,
          projectedTokens: 1200,
          projectedCost: 6.4,
          limitAt: '',
          elapsedPercent: 96,
        },
      },
    ],
    pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1, hasMore: false },
    meta: {
      scope: 'aggregate',
      period: 'day',
      periodKey: '2026-11-11',
      resetAt: '2026-11-12T00:00:00.000Z',
      enforcement: true,
    },
    ...overrides,
  };
}

const AI_SERIES = [
  { label: '00:00', input: 100, output: 50, cacheRead: 10, cacheWrite: 5, total: 165 },
  { label: '01:00', input: 200, output: 80, cacheRead: 20, cacheWrite: 5, total: 305 },
];

function makeTrafficAiChannel(): Record<string, unknown> {
  return {
    channel: '主渠道',
    model: 'gpt-4o-mini',
    modelType: 'chat',
    requests: 8,
    billableRequests: 7,
    inputTokens: 200,
    billableInputTokens: 180,
    outputTokens: 90,
    cacheReadTokens: 20,
    cacheWriteTokens: 5,
    errors: 1,
    avgFirstByteMs: 280,
    streamRequests: 5,
    billingMode: 'token',
    estimatedCost: 0.02,
    costStatus: 'configured',
    costMessage: '',
    costPartial: false,
  };
}

/* 聚合行工厂：totalTokens 与 tokens.total 对齐；unattributedAggregateRequests 与渠道侧取不同值防串。 */
export function makeAiAggregateRow(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    aggregateKey: 'id:1',
    aggregate: '主聚合',
    aggregateId: 1,
    requests: 8,
    errors: 1,
    totalTokens: 470,
    estimatedCost: 0.02,
    costStatus: 'known',
    costPartial: false,
    costEvaluatedRequests: 7,
    costUnknownRequests: 0,
    lastAt: CREATED_AT,
    ...overrides,
  };
}

export function makeTrafficAi(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    requests: 10,
    billableRequests: 8,
    countRequests: 1,
    errors: 1,
    tokens: {
      input: 300,
      billableInput: 240,
      output: 130,
      cacheRead: 30,
      cacheWrite: 10,
      total: 470,
    },
    streamRequests: 6,
    streamRatio: 0.6,
    units: {
      characters: 0,
      audioSeconds: 0,
      images: 2,
      videoSeconds: 0,
      requests: 10,
      estimatedRequests: 1,
      costUnknownRequests: 0,
    },
    avgFirstByteMs: 320,
    channels: [makeTrafficAiChannel()],
    accessChannels: [{ channelKey: 'id:1', channel: '主渠道', model: 'gpt-4o-mini', requests: 8 }],
    unattributedRequests: 2,
    aggregates: [makeAiAggregateRow()],
    unattributedAggregateRequests: 1,
    costStatus: 'partial',
    estimatedCost: 0.02,
    costPartial: true,
    holidayData: [],
    series: AI_SERIES,
    ...overrides,
  };
}

export function makeTraffic(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    data: {
      range: '24h',
      totals: { requests: 1200, bytes: 409600, errors: 12, targets: 2, aiRequests: 10 },
      series: [
        { bucket: '00:00', label: '00:00', requests: 400, bytes: 204800, errors: 2 },
        { bucket: '01:00', label: '01:00', requests: 800, bytes: 204800, errors: 10 },
      ],
      kinds: [{ kind: 'subscription', requests: 1000, bytes: 307200, errors: 10 }],
      targets: [
        {
          kind: 'subscription',
          targetType: 'resource',
          targetId: 1,
          targetName: '主订阅',
          slug: 'main',
          requests: 900,
          bytes: 307200,
          errors: 9,
          lastAt: CREATED_AT,
        },
      ],
      variants: [{ kind: 'subscription', variant: 'clash', requests: 800, bytes: 204800 }],
      ai: makeTrafficAi(),
      ...overrides,
    },
  };
}

export function makeSamplingConfig(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    data: {
      enabled: false,
      ratioPercent: 10,
      maxPerHour: 100,
      retentionHours: 24,
      maxTotal: 20_000,
      ...overrides,
    },
  };
}

export function makeSamplingSample(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: 1,
    createdAt: '2026-12-08T04:00:00.000Z',
    requestId: 'req-sample-1',
    aggregateId: 1,
    aggregateName: '聚合 A',
    resourceId: 1,
    resourceName: '资源 A',
    clientModel: 'model-a',
    upstreamModel: 'up-model-a',
    protocol: 'openai',
    endpointType: 'chat',
    isStream: false,
    candidateIndex: 1,
    attempts: 1,
    upstreamStatus: 200,
    clientStatus: 200,
    responseType: 'json',
    usageSource: 'upstream',
    firstByteMs: 30,
    durationMs: 120,
    inputTokens: 12,
    outputTokens: 7,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    messageCount: 1,
    hasSystem: false,
    toolCount: 0,
    maxTokens: 0,
    stopReason: 'stop',
    errorCategory: 'none',
    upstreamErrorStatus: 0,
    streamError: false,
    abortStage: '',
    ...overrides,
  };
}

export function makeSamplingPage(count = 0, overrides: Record<string, unknown> = {}) {
  const items = Array.from({ length: count }, (_, index) =>
    makeSamplingSample({
      id: index + 1,
      requestId: `req-sample-${index + 1}`,
      createdAt: new Date(Date.parse('2026-12-08T04:00:00.000Z') - index * 60_000).toISOString(),
    }),
  );
  return {
    data: items,
    pagination: { page: 1, pageSize: 50, total: count, totalPages: 1, hasMore: false },
    meta: {
      total: count,
      earliest: items.at(-1)?.createdAt ?? '',
      retentionHours: 24,
      maxTotal: 20_000,
      facets: { aggregates: ['聚合 A'], models: ['model-a'] },
    },
    ...overrides,
  };
}

export * from './attribution-fixtures';
